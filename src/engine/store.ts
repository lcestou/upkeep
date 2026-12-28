import { BROWSER_TOKEN } from "../shared/browser";
import {
	accessSync,
	constants,
	appendFileSync,
	chmodSync,
	closeSync,
	existsSync,
	fstatSync,
	linkSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isLanguage } from "../shared/languages";
import { MESSAGES } from "../shared/messages";
import type { AppKind, HistoryRow, LogLine, SecurityFix, Settings, Stage } from "../shared/types";
import type { RepoId } from "./github";
import { writeAtomic } from "./atomic";
import { isRecord } from "./manifest";
import type { Paths } from "./paths";
import { printable } from "./printable";
import type { Probation } from "./probation";

export type State = {
	skip: Record<string, string>;
	hold: Record<string, true>;
	/** Apps paused by the person: key to the ISO time the pause ends, after which the app is offered again by itself. */
	pause: Record<string, string>;
	auto: Record<string, boolean>;
	/** The person's pre-release switch per app, over its table's prerelease field. */
	prerelease: Record<string, boolean>;
	settings: Settings;
	notified: string;
	/** Apps replaced while they ran: key to the ISO time the install ended. Cleared once no older process remains. */
	restart: Record<string, string>;
	/** The hash of a version of Upkeep that failed its start test or was rolled back; automatic self-update skips it. "" for none. */
	selfFailed: string;
	/** The hash of the last version of Upkeep the person was told about, so each is announced once. "" for none. */
	selfNotified: string;
	/** What Upkeep last wrote at each app's dest, by key: read back when the program itself names no version. */
	installed: Record<string, Stamp>;
	/** Apps whose menu entry is on, by key: the files Upkeep wrote for it, which are all it ever deletes. */
	menu: Record<string, Array<string>>;
	/** The release file each app's last check offered, by key, so a later check can tell when the same tag's file changed. */
	seen: Record<string, Seen>;
	/** Apps held because their offered release's file changed after it was first seen: key to that tag. */
	changed: Record<string, string>;
	/** The GitHub repo each app's first check saw, by key: its ids, which a rename keeps and a new repo under the name does not. */
	origin: Record<string, Origin>;
	/** Apps held because their repo's name now answers with another repository: key to it as host/owner/name. */
	swapped: Record<string, string>;
	/** Apps Upkeep updated in the last days, watched for crashes and a failing service until the probation ends. */
	probation: Record<string, Probation>;
	/** What the last look for a security fix found, by key, for the latest version it looked at. */
	security: Record<string, SecurityLook>;
	/** What the last good source build left in its checkout's tracked files, by key, as leftOf names it. */
	left: Record<string, string>;
};

/**
 * Every map in State keyed by app, so removing an app clears all of them. A new per-app map goes here too; a test
 * fails when one of State's maps is missing. All but installed: its stamp vouches only for a file still unchanged on
 * disk, and the file stays when the app is removed, so an app added again still knows the version Upkeep wrote.
 */
export const PER_APP = [
	"skip",
	"hold",
	"pause",
	"auto",
	"prerelease",
	"restart",
	"menu",
	"seen",
	"changed",
	"origin",
	"swapped",
	"probation",
	"security",
	"left",
] as const satisfies ReadonlyArray<keyof State>;

/** A version a probation keeps: a string, or null for one a check could not read. */
const isVersion = (x: unknown) => typeof x === "string" || x === null;

/** The signs a probation may carry; anything else a hand edit left reads as none. */
const SIGNS = new Set(["crash", "service", "health"] as const);

/**
 * The entries with a readable update time, two versions (or null) and a miss count; a baseline that is not a number
 * is dropped by itself, and a sign or crash count that does not read is left out. Anything else a hand edit left is
 * dropped.
 */
function probationsOf(v: unknown): Record<string, Probation> {
	const out: Record<string, Probation> = {};

	for (const [key, p] of Object.entries(obj(v))) {
		const r = obj(p);

		if (typeof r.at !== "string" || Number.isNaN(Date.parse(r.at)) || !isVersion(r.from) || !isVersion(r.to)) {
			continue;
		}

		const restarts: Record<string, number> = {};

		for (const [u, n] of Object.entries(obj(r.restarts))) {
			if (typeof n === "number") {
				restarts[u] = n;
			}
		}

		const rec: Probation = {
			at: r.at,
			// SAFETY: isVersion() just held for both: each is a string or null.
			from: r.from,
			// SAFETY: as above.
			to: r.to,
			restarts,
			failed: Array.isArray(r.failed) ? r.failed.filter((u): u is string => typeof u === "string") : [],
			misses: typeof r.misses === "number" ? r.misses : 0,
		};

		const sign = [...SIGNS].find((s) => s === r.sign);

		if (sign) {
			rec.sign = sign;
		}

		if (typeof r.crashes === "number") {
			rec.crashes = r.crashes;
		}

		out[key] = rec;
	}

	return out;
}

/**
 * One app's security look: the latest and installed versions it was for, the fix found (null for none) and whether
 * every source answered. An incomplete look is shown but asked again at the next check; a complete one is never asked
 * again for the same pair. A look kept before installed was stored has none, so it is asked again once.
 */
export type SecurityLook = { latest: string; installed?: string; fix: SecurityFix | null; complete: boolean };

/**
 * The looks with a string latest, a complete flag and a fix of string id and https address pairs; anything else is
 * dropped. A fix keeps confirmed only when it is exactly true, so a hand edit cannot turn a notes-only flag into a
 * skip of the release wait by writing "yes".
 */
function looksOf(v: unknown): Record<string, SecurityLook> {
	const out: Record<string, SecurityLook> = {};

	for (const [key, l] of Object.entries(obj(v))) {
		const r = obj(l);

		if (typeof r.latest !== "string" || typeof r.complete !== "boolean") {
			continue;
		}

		const ids = r.fix === null ? null : obj(r.fix).ids;

		if (ids !== null && !Array.isArray(ids)) {
			continue;
		}

		const fix: SecurityFix | null =
			ids === null
				? null
				: {
						ids: ids
							.map((a) => obj(a))
							.filter((a) => typeof a.id === "string" && typeof a.url === "string" && a.url.startsWith("https://"))
							.map((a) => ({ id: String(a.id), url: String(a.url) })),
					};

		if (fix && obj(r.fix).confirmed === true) {
			fix.confirmed = true;
		}

		const look: SecurityLook = { latest: r.latest, fix, complete: r.complete };

		if (typeof r.installed === "string") {
			look.installed = r.installed;
		}

		out[key] = look;
	}

	return out;
}

/**
 * A repo's ids as GitHub gave them, with repo, the table's own repo field when they were read: a table that names
 * another repo since starts afresh instead of reading as a swap.
 */
export type Origin = RepoId & { repo: string };

/** The entries that hold a string repo and name and two numeric ids; anything else a hand edit left is dropped. */
function originsOf(v: unknown): Record<string, Origin> {
	const out: Record<string, Origin> = {};

	for (const [key, o] of Object.entries(obj(v))) {
		const r = obj(o);

		if (
			typeof r.repo === "string" &&
			typeof r.name === "string" &&
			typeof r.id === "number" &&
			typeof r.owner === "number"
		) {
			out[key] = { repo: r.repo, name: r.name, id: r.id, owner: r.owner };
		}
	}

	return out;
}

/** A release file as a check saw it: its tag, its name and its hash as "<algo>:<hex>". */
export type Seen = { tag: string; file: string; hash: string };

/** The entries that hold three strings; anything else a hand edit left is dropped. */
function seenOf(v: unknown): Record<string, Seen> {
	const out: Record<string, Seen> = {};

	for (const [key, s] of Object.entries(obj(v))) {
		const r = obj(s);

		if (typeof r.tag === "string" && typeof r.file === "string" && typeof r.hash === "string") {
			out[key] = { tag: r.tag, file: r.file, hash: r.hash };
		}
	}

	return out;
}

/**
 * A version Upkeep installed, with the size, change time and inode its dest had right after: while all three still
 * match, the file is the one Upkeep wrote. An updater that rewrites the file in place with the same size and an old
 * change time would fool it; one that writes a new file never does.
 */
export type Stamp = { version: string; size: number; mtimeMs: number; ino: number };

/** The entries that hold a string version and three numbers; anything else a hand edit left is dropped. */
function stampsOf(v: unknown): Record<string, Stamp> {
	const out: Record<string, Stamp> = {};

	for (const [key, s] of Object.entries(obj(v))) {
		const r = obj(s);

		if (
			typeof r.version === "string" &&
			typeof r.size === "number" &&
			typeof r.mtimeMs === "number" &&
			typeof r.ino === "number"
		) {
			out[key] = { version: r.version, size: r.size, mtimeMs: r.mtimeMs, ino: r.ino };
		}
	}

	return out;
}

export const DEFAULT_SETTINGS: Settings = {
	keepBackups: 1,
	notify: true,
	checkAtLogin: false,
	checkEvery: "6h",
	frame: "own",
	buttons: "auto",
	corners: "rounded",
	language: "system",
	selfAuto: false,
	upkeepCommand: false,
	waitDays: 0,
	waitExceptSecurity: true,
	waitUnmetered: false,
	webhookReady: true,
	webhookRun: false,
	watchUpdates: true,
	hardwareAcceleration: false,
	notesReader: false,
	notesReaderAddress: "",
	notesReaderModel: "",
};

/** The waits Settings offers, in days. */
const WAITS = [0, 1, 3, 7] as const;

/** A string setting trimmed, or fallback for a value that is not text or runs past 500 characters. */
const shortText = (v: unknown, fallback: string) => (typeof v === "string" && v.length <= 500 ? v.trim() : fallback);

/**
 * Lays a patch over the saved settings and clamps the result. A model name belongs to the server that listed it, so a
 * patch with a different notes reader address and no model clears the model. Settings (window, tray or browser tab)
 * and Import both save through here, so neither keeps a model for the wrong server.
 */
export function mergeSettings(now: Settings, patch: { [K in keyof Settings]?: unknown }): Settings {
	const next = clampSettings({ ...now, ...patch });

	const moved =
		typeof patch.notesReaderAddress === "string" &&
		patch.notesReaderModel === undefined &&
		next.notesReaderAddress !== now.notesReaderAddress;

	return moved ? { ...next, notesReaderModel: "" } : next;
}

/** Any missing or out-of-range field takes its default; keepBackups is rounded into 1 to 5. */
export function clampSettings(s: { [K in keyof Settings]?: unknown }): Settings {
	const keep = Number(s.keepBackups ?? DEFAULT_SETTINGS.keepBackups);

	return {
		keepBackups: Math.min(5, Math.max(1, Number.isFinite(keep) ? Math.round(keep) : 1)),
		notify: typeof s.notify === "boolean" ? s.notify : DEFAULT_SETTINGS.notify,
		checkAtLogin: typeof s.checkAtLogin === "boolean" ? s.checkAtLogin : DEFAULT_SETTINGS.checkAtLogin,
		checkEvery:
			s.checkEvery === "daily" || s.checkEvery === "ask" || s.checkEvery === "6h"
				? s.checkEvery
				: DEFAULT_SETTINGS.checkEvery,
		frame: s.frame === "system" || s.frame === "own" ? s.frame : DEFAULT_SETTINGS.frame,
		buttons:
			s.buttons === "left" || s.buttons === "right" || s.buttons === "auto" ? s.buttons : DEFAULT_SETTINGS.buttons,
		corners: s.corners === "square" || s.corners === "rounded" ? s.corners : DEFAULT_SETTINGS.corners,
		language:
			s.language === "system" || (typeof s.language === "string" && isLanguage(s.language))
				? s.language
				: DEFAULT_SETTINGS.language,
		selfAuto: typeof s.selfAuto === "boolean" ? s.selfAuto : DEFAULT_SETTINGS.selfAuto,
		upkeepCommand: typeof s.upkeepCommand === "boolean" ? s.upkeepCommand : DEFAULT_SETTINGS.upkeepCommand,
		waitDays: WAITS.find((w) => w === s.waitDays) ?? DEFAULT_SETTINGS.waitDays,
		waitExceptSecurity:
			typeof s.waitExceptSecurity === "boolean" ? s.waitExceptSecurity : DEFAULT_SETTINGS.waitExceptSecurity,
		waitUnmetered: typeof s.waitUnmetered === "boolean" ? s.waitUnmetered : DEFAULT_SETTINGS.waitUnmetered,
		webhookReady: typeof s.webhookReady === "boolean" ? s.webhookReady : DEFAULT_SETTINGS.webhookReady,
		webhookRun: typeof s.webhookRun === "boolean" ? s.webhookRun : DEFAULT_SETTINGS.webhookRun,
		watchUpdates: typeof s.watchUpdates === "boolean" ? s.watchUpdates : DEFAULT_SETTINGS.watchUpdates,
		hardwareAcceleration:
			typeof s.hardwareAcceleration === "boolean" ? s.hardwareAcceleration : DEFAULT_SETTINGS.hardwareAcceleration,
		notesReader: typeof s.notesReader === "boolean" ? s.notesReader : DEFAULT_SETTINGS.notesReader,
		notesReaderAddress: shortText(s.notesReaderAddress, DEFAULT_SETTINGS.notesReaderAddress),
		notesReaderModel: shortText(s.notesReaderModel, DEFAULT_SETTINGS.notesReaderModel),
	};
}

/** An array, null or a scalar reads as an empty table. The values are left unchecked, for the caller to read. */
function obj(v: unknown): Record<string, unknown> {
	return isRecord(v) ? v : {};
}

/**
 * Only the entries whose value passes keep. writeAtomic writes every table with the right types, so what is dropped is a
 * hand edit's value that no reader would have taken as meaningful.
 */
function only<T>(v: unknown, keep: (x: unknown) => x is T): Record<string, T> {
	const out: Record<string, T> = {};

	for (const [k, x] of Object.entries(obj(v))) {
		if (keep(x)) {
			out[k] = x;
		}
	}

	return out;
}

/** The guard only needs for a table of strings. */
const isString = (x: unknown): x is string => typeof x === "string";

/** The guard only needs for a table of flags. */
const isBoolean = (x: unknown): x is boolean => typeof x === "boolean";

/** The code a Node file call throws with (ENOENT, EEXIST), or undefined for an error that carries none, such as a SyntaxError. */
function errnoCode(error: unknown): unknown {
	return isRecord(error) ? error.code : undefined;
}

/** The entries that hold a list of strings; any other value a hand edit left is dropped. */
function filesOf(v: unknown): Record<string, Array<string>> {
	const out: Record<string, Array<string>> = {};

	for (const [key, files] of Object.entries(obj(v))) {
		if (Array.isArray(files) && files.every((f) => typeof f === "string")) {
			out[key] = files;
		}
	}

	return out;
}

/**
 * Copies a file nothing can be made of beside itself, as <file>.unreadable-<hash of its bytes>, before a write replaces
 * it. The same bad file is kept once, and a different one never takes its place. Never throws.
 */
export function keepUnreadable(file: string): void {
	try {
		// One read, so the copy holds the very bytes its name was made from, even if the file changes meanwhile.
		const bytes = readFileSync(file);
		const keep = `${file}.unreadable-${new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 12)}`;

		if (!existsSync(keep)) {
			writeFileSync(keep, bytes);
		}
	} catch {
		// nothing to keep, or nowhere to keep it
	}
}

/** Skips, holds, auto and pre-release flags and settings, in the state directory beside run.lock rather than with apps.toml. */
const stateFile = (paths: Paths) => join(paths.state, "state.json");

/** Changes not written yet, by state file; see updateStateSoon. */
const soon = new Map<string, Array<(s: State) => void>>();

/**
 * Never throws. The file as it is now, with the changes of updateStateSoon still waiting made on top.
 * A missing or unreadable file gives defaults, and an unreadable one is first copied beside it as
 * state.json.unreadable-<hash of its bytes>. It is read on almost every request, so the same bad file is kept once,
 * and a different bad file never replaces it.
 */
export function loadState(paths: Paths): State {
	let raw: Record<string, unknown> = {};
	const file = stateFile(paths);

	try {
		const v: unknown = JSON.parse(readFileSync(file, "utf8"));

		if (!isRecord(v)) {
			throw new SyntaxError("not a table");
		}

		raw = v;
	} catch (error) {
		// Absent: defaults. Unreadable: defaults too, but the next write would replace the file, so keep what was there beside it.
		// JSON.parse's SyntaxError has no code, which reads as not ENOENT.
		if (errnoCode(error) !== "ENOENT") {
			keepUnreadable(file);
		}
	}

	const state: State = {
		skip: only(raw.skip, isString),
		hold: only(raw.hold, (x): x is true => x === true),
		pause: only(raw.pause, isString),
		auto: only(raw.auto, isBoolean),
		prerelease: only(raw.prerelease, isBoolean),
		settings: clampSettings(obj(raw.settings)),
		notified: typeof raw.notified === "string" ? raw.notified : "",
		restart: only(raw.restart, isString),
		selfFailed: typeof raw.selfFailed === "string" ? raw.selfFailed : "",
		selfNotified: typeof raw.selfNotified === "string" ? raw.selfNotified : "",
		installed: stampsOf(raw.installed),
		menu: filesOf(raw.menu),
		seen: seenOf(raw.seen),
		changed: only(raw.changed, isString),
		origin: originsOf(raw.origin),
		swapped: only(raw.swapped, isString),
		probation: probationsOf(raw.probation),
		security: looksOf(raw.security),
		left: only(raw.left, isString),
	};

	for (const change of soon.get(file) ?? []) {
		change(state);
	}

	return state;
}

/** Whether this file of the state folder holds a table, or is not there yet: a damaged one reads as defaults nobody chose. */
export function stateReadable(paths: Paths, name = "state.json"): boolean {
	try {
		return isRecord(JSON.parse(readFileSync(join(paths.state, name), "utf8")));
	} catch (error) {
		return errnoCode(error) === "ENOENT";
	}
}

/** How long a writer waits for one holder's lock, and how old a lock is before it counts as left behind whatever its pid. */
const STATE_LOCK_WAIT_MS = 5000;
const STATE_LOCK_STALE_MS = 10_000;

/** The pid a lock file holds, or null when it is gone or holds none. */
function lockPid(lock: string): number | null {
	try {
		const pid = readFileSync(lock, "utf8").trim();

		return /^\d+$/.test(pid) ? Number(pid) : null;
	} catch {
		return null;
	}
}

/**
 * True when the lock was left behind: its holder's pid has no /proc entry, or the lock is older than
 * STATE_LOCK_STALE_MS whatever its pid. The change it guards takes milliseconds, so a holder that old is gone, and a
 * pid reused since a crash cannot keep a dead lock alive. A lock that vanished is not abandoned: the next try makes one.
 */
function lockAbandoned(lock: string): boolean {
	let age: number;

	try {
		age = Date.now() - statSync(lock).mtimeMs;
	} catch {
		return false;
	}

	const pid = lockPid(lock);

	return age > STATE_LOCK_STALE_MS || (pid !== null && !existsSync(join("/proc", String(pid))));
}

/**
 * Runs fn holding state.json.lock, created exclusively with this process's pid, so the window and the command line
 * never read, change and write the file at the same time and lose each other's change. A lock whose holder died is
 * taken over. The wait is 5 s for each holder (one save on a busy disk took over 2) and 10 s in all: on a slow disk a busy writer takes the lock again and
 * again. When the lock cannot be made at all (a full disk, a read-only folder) or the wait runs out, fn runs anyway:
 * a lost race costs one setting, and a refused write would cost it too. Two processes taking over the same
 * dead holder's lock in the same instant can both run; that needs a crash and a race together.
 */
export function withStateLock<T>(paths: Paths, fn: () => T): T {
	const lock = `${stateFile(paths)}.lock`;
	const last = Date.now() + STATE_LOCK_STALE_MS;
	let until = Date.now() + STATE_LOCK_WAIT_MS;
	let seen: number | null = null;
	let held = false;

	for (;;) {
		try {
			const fd = openSync(lock, "wx");

			try {
				writeFileSync(fd, String(process.pid));
				held = true;
			} catch {
				// Made, but no room for the pid: an empty lock would hold up every writer until it is old.
				rmSync(lock, { force: true });
			} finally {
				closeSync(fd);
			}

			break;
		} catch (error) {
			if (errnoCode(error) !== "EEXIST") {
				break;
			}

			const made = statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? null;

			// Freed, or another holder's turn: the lock is in use, not stuck, so the wait for it starts again.
			if (made !== seen) {
				seen = made;
				until = Math.min(Date.now() + STATE_LOCK_WAIT_MS, last);
			}

			if (Date.now() > until) {
				break;
			}

			if (lockAbandoned(lock)) {
				try {
					rmSync(lock, { force: true });
				} catch {
					// Not ours to remove (a directory, a permission): go on without the lock.
					break;
				}
			} else {
				Bun.sleepSync(10);
			}
		}
	}

	try {
		return fn();
	} finally {
		// Only our own: a lock another process holds now is never removed here.
		if (held && lockPid(lock) === process.pid) {
			rmSync(lock, { force: true });
		}
	}
}

/** Moves aside a file this user may not read, which cannot be copied, so the write that follows does not replace it. */
function setAsideUnreadable(file: string): void {
	try {
		accessSync(file, constants.R_OK);
	} catch (error) {
		if (errnoCode(error) === "EACCES") {
			renameSync(file, `${file}.unreadable-${Date.now()}`);
		}
	}
}

/** Re-reads the file, applies one change, writes it back by rename, under the state lock: the window and the command line may both be running. */
export function updateState(paths: Paths, change: (s: State) => void): State {
	mkdirSync(paths.state, { recursive: true });

	return withStateLock(paths, () => {
		const s = loadState(paths);
		change(s);
		s.settings = clampSettings(s.settings);
		setAsideUnreadable(stateFile(paths));
		writeAtomic(stateFile(paths), JSON.stringify(s, null, "\t"));
		soon.delete(stateFile(paths));

		return s;
	});
}

/**
 * Keeps a change for the next updateState or flushState, so what a check learns about one app is one write: each waits
 * for the disk twice, and several per app froze a first check of a long list for seconds. Every loadState of this
 * process has the change at once. Never for a hold: a crash before the write loses it. A change must give the same result when made again: it runs on each fresh read of the file until it is written.
 */
export function updateStateSoon(paths: Paths, change: (s: State) => void): void {
	const file = stateFile(paths);
	soon.set(file, [...(soon.get(file) ?? []), change]);
}

/** Writes what updateStateSoon kept, in one write. When it cannot be written this throws, and it waits for the next. */
export function flushState(paths: Paths): void {
	if (soon.has(stateFile(paths))) {
		updateState(paths, () => {});
	}
}

/** The pasted GitHub token, kept apart from state.json so that an export, a log or an event never carries it. */
const tokenFile = (paths: Paths) => join(paths.state, "github-token");

/** What a GitHub token is made of: letters, digits and underscores (ghp_…, github_pat_…, or 40 hex digits). */
const GITHUB_TOKEN = /^\w{20,255}$/;

/** Whether text is made only of a GitHub token's characters, at a token's length. */
export const isTokenText = (t: string) => GITHUB_TOKEN.test(t);

/**
 * A secret file's trimmed text when it passes valid, else null; a missing file is null too. A file copied in readable
 * by others is made 0600 before its text is used. Never throws.
 */
function readSecret(file: string, valid: (t: string) => boolean): string | null {
	try {
		const t = readFileSync(file, "utf8").trim();

		if (!valid(t)) {
			return null;
		}

		if (statSync(file).mode & 0o077) {
			chmodSync(file, 0o600);
		}

		return t;
	} catch {
		return null;
	}
}

/** Writes text to a fresh 0600 file by rename, or deletes the file for null. The state directory is made first. */
function writeSecret(paths: Paths, file: string, text: string | null): void {
	if (text === null) {
		rmSync(file, { force: true });

		return;
	}

	mkdirSync(paths.state, { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	// A fresh file made 0600 as it is written (a crash's leftover goes first); rename keeps the mode.
	rmSync(tmp, { force: true });
	writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
	renameSync(tmp, file);
}

/** The token pasted in Settings, or null when none is kept or the file no longer holds one. A file others can read is made 0600 first. Never throws. */
export function readToken(paths: Paths): string | null {
	return readSecret(tokenFile(paths), (t) => GITHUB_TOKEN.test(t));
}

/**
 * Keeps a token in a file only its owner can read (0600), or deletes the file for null. False, and nothing written, for
 * text that is not a token's shape, so a stray paste never reaches a request header.
 */
export function writeToken(paths: Paths, token: string | null): boolean {
	const t = token?.trim() ?? null;

	if (t !== null && !GITHUB_TOKEN.test(t)) {
		return false;
	}

	writeSecret(paths, tokenFile(paths), t);

	return true;
}

/**
 * The web address Upkeep sends its notices to, kept apart from state.json like the token: an ntfy topic works as a
 * password and an address may carry a token, so an export, a log or an event never carries it.
 */
const webhookFile = (paths: Paths) => join(paths.state, "webhook");

/** The kept notice address, or null when none is kept. Only the address's shape is read here; webhook.ts judges it. Never throws. */
export function readWebhook(paths: Paths): string | null {
	return readSecret(webhookFile(paths), (t) => t !== "" && !/\s/.test(t));
}

/** Keeps the notice address in a 0600 file, or deletes it for null. The caller has checked the address. */
export function writeWebhook(paths: Paths, address: string | null): void {
	writeSecret(paths, webhookFile(paths), address);
}

/** Browser access's token, kept apart from state.json like the GitHub token: an export, a log or an event never carries it. */
const browserTokenFile = (paths: Paths) => join(paths.state, "browser-token");

/** The browser-access token, or null when none is kept or the file holds something else. A file others can read is made 0600 first. Never throws. */
export function readBrowserToken(paths: Paths): string | null {
	return readSecret(browserTokenFile(paths), (t) => BROWSER_TOKEN.test(t));
}

/** The model server's key, kept apart from state.json like the token: an export, a log or an event never carries it. */
const modelKeyFile = (paths: Paths) => join(paths.state, "model-key");

/** Whether text can be a model-server key: not empty, no white space, at most 1000 characters. */
const isModelKey = (t: string) => t !== "" && t.length <= 1000 && !/\s/.test(t);

/** The kept model-server key, or null when none is kept. A file others can read is made 0600 first. Never throws. */
export function readModelKey(paths: Paths): string | null {
	return readSecret(modelKeyFile(paths), isModelKey);
}

/** Keeps the model-server key in a 0600 file, or deletes it for null. False, and nothing written, for text isModelKey refuses. */
export function writeModelKey(paths: Paths, key: string | null): boolean {
	const k = key?.trim() ?? null;

	if (k !== null && !isModelKey(k)) {
		return false;
	}

	writeSecret(paths, modelKeyFile(paths), k);

	return true;
}

/** Keeps the browser-access token in a 0600 file, or deletes it for null. The caller made it with newToken. */
export function writeBrowserToken(paths: Paths, token: string | null): void {
	writeSecret(paths, browserTokenFile(paths), token);
}

/**
 * Records that file holds version, as Upkeep just wrote it. A file that is not there drops the record instead. Never
 * throws: a record that cannot be written (a full disk) must not fail an install or a put-back that already happened, and
 * without it only an app that never names its own version reads as unknown.
 */
export function stampInstalled(paths: Paths, key: string, file: string, version: string): void {
	let st: { size: number; mtimeMs: number; ino: number } | null = null;

	try {
		st = statSync(file);
	} catch {
		// nothing there to vouch for
	}

	try {
		updateState(paths, (s) => {
			if (st) {
				s.installed[key] = { version, size: st.size, mtimeMs: st.mtimeMs, ino: st.ino };
			} else {
				delete s.installed[key];
			}
		});
	} catch {
		// The old record no longer matches the file, so it vouches for nothing.
	}
}

/** The version recorded for key while file is still the one Upkeep wrote there, else null. A symlink is followed. */
export function stampedVersion(paths: Paths, key: string, file: string): string | null {
	const s = loadState(paths).installed[key];

	if (!s) {
		return null;
	}

	try {
		const st = statSync(file);

		return st.size === s.size && st.mtimeMs === s.mtimeMs && st.ino === s.ino ? s.version : null;
	} catch {
		return null;
	}
}

/** Field 22 of /proc/<pid>/stat, the start time in clock ticks, or null when the pid is gone. */
export function startTime(pid: number, procRoot = "/proc"): string | null {
	try {
		const stat = readFileSync(join(procRoot, String(pid), "stat"), "utf8");

		// Fields after the comm's closing paren start at field 3.
		return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
	} catch {
		return null;
	}
}

/** A small file's trimmed text, null when it is gone or cannot be read. */
function textOf(file: string): string | null {
	try {
		return readFileSync(file, "utf8").trim();
	} catch {
		return null;
	}
}

/** Holds "<pid> <start time>", so a lock left by a dead process can be told from a live one. */
const lockFile = (paths: Paths) => join(paths.state, "run.lock");

/**
 * False when the file already exists. Any other error, a missing directory or a full disk, is thrown. The text is in the
 * file from its first moment (written beside it, then linked in): a lock seen empty would read as a dead holder's.
 */
function createExclusive(file: string, text: string): boolean {
	const own = `${file}.${process.pid}.new`;

	try {
		writeFileSync(own, text);

		try {
			linkSync(own, file);
		} catch (error) {
			if (errnoCode(error) === "EEXIST") {
				return false;
			}

			// A file system with no hard links: created and then filled, the moment between them a small risk there.
			writeFileSync(file, text, { flag: "wx" });
		}

		return true;
	} catch (error) {
		if (errnoCode(error) === "EEXIST") {
			return false;
		}

		throw error;
	} finally {
		rmSync(own, { force: true });
	}
}

/**
 * Claims the run lock. A lock whose pid is gone or started at another time is stale and taken over. owner names the
 * holder inside one process: the engine and the System install share a pid, so a pid alone cannot tell whose lock it is.
 */
export function claimLock(paths: Paths, pid = process.pid, procRoot = "/proc", owner = ""): boolean {
	mkdirSync(paths.state, { recursive: true });
	const file = lockFile(paths);
	const mine = `${pid} ${startTime(pid, procRoot) ?? "0"}${owner ? ` ${owner}` : ""}`;

	if (createExclusive(file, mine)) {
		return true;
	}

	// Null when it was released between our create and read: then nothing is taken away below, only made.
	const held = textOf(file);
	const [holder, started] = held?.split(" ") ?? [];
	const live = holder !== undefined && /^\d+$/.test(holder) && startTime(Number(holder), procRoot) === started;

	if (live) {
		return false;
	}

	// One claimer at a time takes a stale lock away, and only while it still is the one judged stale: another may have
	// replaced it with its own live lock since the read above.
	return withStateLock(paths, () => {
		if (held !== null && textOf(file) === held) {
			rmSync(file, { force: true });
		}

		return createExclusive(file, mine);
	});
}

/**
 * True while a live process holds the run lock, this one included: an install, a restore, an import or an add is
 * under way somewhere. Reads only; a stale lock (its pid gone or started at another time) reads as not held.
 */
export function lockHeld(paths: Paths, procRoot = "/proc"): boolean {
	let held: string;

	try {
		held = readFileSync(lockFile(paths), "utf8").trim();
	} catch {
		return false;
	}

	const [holder, started] = held.split(" ");

	return holder !== undefined && /^\d+$/.test(holder) && startTime(Number(holder), procRoot) === started;
}

/**
 * Leaves a lock another process holds, and one the same process holds under another owner: a refused System install
 * never frees the engine's lock, nor the engine a System install's. A missing lock is not an error.
 */
export function releaseLock(paths: Paths, pid = process.pid, owner = ""): void {
	const file = lockFile(paths);

	try {
		const [holder, , held = ""] = readFileSync(file, "utf8").trim().split(" ");

		if (holder === String(pid) && held === owner) {
			rmSync(file, { force: true });
		}
	} catch {
		// not held
	}
}

export type Inflight = {
	key: string;
	/** The file or folder the install swaps in; "" when the tool's manager or its build steps do that. */
	dest: string;
	backupVersion: string | null;
	/** Every file the install writes beside (an archive's bins), so recovery finds each temp copy even after the app left the list. */
	files?: Array<string>;
	/** A restore that was putting the point's settings back too. Never an install's: its old settings may be long out of use. */
	settings?: true;
	tree?: {
		step: (typeof TREE_STEPS)[number];
		/** The build step running now, so recovery can end its tree first. */
		build: { pid: number; started: number } | null;
		/** serve entries that were active when the run began, and pause entries that were held. */
		active: Array<string>;
		paused: Array<string>;
		/** The tag an update moves the checkout to; a restore's marker has none. */
		to?: string;
		/** When that move was about to begin, in ms: a lock on HEAD or the branch older than this is somebody else's. */
		began?: number;
		/** What stands in the way of the put-back, for the person to move away. The next try finds it again, or goes on. */
		inWay?: string;
		/** The app's files went back and the checkout did not: that came in the way in between. */
		half?: boolean;
		/** Git was cut off in the move to that tag. Written before its lock goes, the only other sign of it. */
		cut?: boolean;
	};
};

const TREE_STEPS = ["pause", "build", "stopping", "placing", "starting", "verify"] as const;

/** One of the step names a marker's tree may hold. */
const isTreeStep = (v: unknown): v is (typeof TREE_STEPS)[number] => TREE_STEPS.some((step) => step === v);

/** An empty array counts. */
const strings = (v: unknown): v is Array<string> => Array.isArray(v) && v.every((x) => typeof x === "string");

/** A marker's tree, only when every field has the right type. */
function treeOf(v: unknown): Inflight["tree"] | undefined {
	const t = obj(v);

	if (!isTreeStep(t.step) || !strings(t.active) || !strings(t.paused)) {
		return undefined;
	}

	let build: { pid: number; started: number } | null = null;

	if (t.build !== null) {
		const b = obj(t.build);

		if (typeof b.pid !== "number" || typeof b.started !== "number") {
			return undefined;
		}

		build = { pid: b.pid, started: b.started };
	}

	const to = typeof t.to === "string" ? { to: t.to } : {};
	const began = typeof t.began === "number" ? { began: t.began } : {};
	const inWay = typeof t.inWay === "string" ? { inWay: t.inWay } : {};

	const half = t.half === true ? { half: t.half } : {};
	const cut = t.cut === true ? { cut: t.cut } : {};

	return { step: t.step, build, active: t.active, paused: t.paused, ...to, ...began, ...inWay, ...half, ...cut };
}

/** What a marker's put-back waits for a person to move away, as every place says it; null when it waits for nobody. */
export function waitNote(m: Pick<Inflight, "backupVersion" | "tree"> | null | undefined): string | null {
	const { inWay, half } = m?.tree ?? {};

	return inWay ? MESSAGES[half ? "putBackHalf" : "putBackWaits"](inWay, m?.backupVersion ?? "") : null;
}

/** The marker of an install in progress; recover reads it after a crash. */
const inflightFile = (paths: Paths) => join(paths.state, "inflight.json");

/** Replaces any earlier marker: one install runs at a time. */
export function writeInflight(paths: Paths, inflight: Inflight): void {
	mkdirSync(paths.state, { recursive: true });
	writeAtomic(inflightFile(paths), JSON.stringify(inflight));
}

/** Null when there is no marker or it lacks a string key and dest. A malformed tree is dropped, not the marker. */
export function readInflight(paths: Paths): Inflight | null {
	try {
		const v = obj(JSON.parse(readFileSync(inflightFile(paths), "utf8")));

		if (typeof v.key !== "string" || typeof v.dest !== "string") {
			return null;
		}

		const marker: Inflight = {
			key: v.key,
			dest: v.dest,
			backupVersion: typeof v.backupVersion === "string" ? v.backupVersion : null,
		};

		// A list with no path left in it says nothing, so recovery falls back to the table.
		const files = Array.isArray(v.files) ? v.files.filter((f): f is string => typeof f === "string") : [];

		if (files.length > 0) {
			marker.files = files;
		}

		if (v.settings === true) {
			marker.settings = true;
		}

		// A tree that does not read cleanly is dropped; the rest of the marker still counts.
		const tree = v.tree === undefined ? undefined : treeOf(v.tree);

		if (tree) {
			marker.tree = tree;
		}

		return marker;
	} catch {
		return null;
	}
}

/** A missing marker is not an error. */
export function clearInflight(paths: Paths): void {
	rmSync(inflightFile(paths), { force: true });
}

/** One JSON row per line, under data, so it outlives a cleared cache. */
const historyFile = (paths: Paths) => join(paths.data, "history.jsonl");

/** True when the file's last byte is not a newline: a write that was cut short by a crash. Reads that one byte only, so a long history costs nothing here. */
function endsMidLine(file: string): boolean {
	let fd: number;

	try {
		fd = openSync(file, "r");
	} catch {
		return false;
	}

	try {
		const size = fstatSync(fd).size;
		const last = Buffer.alloc(1);

		return size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
	} catch {
		return false;
	} finally {
		closeSync(fd);
	}
}

/** Appends whole lines. After a line cut short by a crash it starts on a fresh one, or the next row would be joined to the torn line and lost with it. */
export function appendHistory(paths: Paths, rows: Array<HistoryRow>): void {
	if (rows.length === 0) {
		return;
	}

	mkdirSync(paths.data, { recursive: true });
	const file = historyFile(paths);
	const lead = endsMidLine(file) ? "\n" : "";
	appendFileSync(file, lead + rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
}

/** Every result a row may carry, as a table so a new one does not type-check until it is here. */
const RESULTS: Record<HistoryRow["result"], true> = {
	updated: true,
	failed: true,
	rolled_back: true,
	stopped: true,
	restored: true,
	cleaned: true,
	skipped: true,
};

/** The same for how a download was checked. */
const CHECKS: Record<NonNullable<HistoryRow["checked"]>, true> = { digest: true, sums: true, size: true, none: true };

/** Whether v is one of table's own names; "constructor" is not. */
const named = <K extends string>(table: Record<K, true>, v: unknown): v is K =>
	typeof v === "string" && Object.hasOwn(table, v);

/** A number of milliseconds or bytes, never below 0; undefined for anything else. */
const amount = (v: unknown) => (typeof v === "number" && v >= 0 ? v : undefined);

/**
 * The row a parsed history line holds, or null when it lacks the run, the time or the app's key, or names a result this
 * version has no words for. Any other field that is missing or of the wrong type (a hand edit, a later Upkeep's file)
 * reads as absent: a check reads the stage times and the window the texts, and one bad row must not end either.
 */
function historyRowOf(v: unknown): HistoryRow | null {
	const r = obj(v);

	if (
		typeof r.runId !== "string" ||
		typeof r.at !== "string" ||
		typeof r.key !== "string" ||
		!named(RESULTS, r.result)
	) {
		return null;
	}

	const row: HistoryRow = {
		runId: r.runId,
		at: r.at,
		key: r.key,
		name: str(r.name) ?? r.key,
		from: str(r.from) ?? null,
		to: str(r.to) ?? null,
		result: r.result,
		ms: amount(r.ms) ?? 0,
		stages: only(r.stages, (x): x is number => amount(x) !== undefined),
	};

	const detail = str(r.detail);
	const freed = amount(r.freed);

	if (detail !== undefined) {
		row.detail = detail;
	}

	if (named(CHECKS, r.checked)) {
		row.checked = r.checked;
	}

	if (freed !== undefined) {
		row.freed = freed;
	}

	if (r.retry === true) {
		row.retry = true;
	}

	return row;
}

// How much of the history file one read takes from its end.
const HISTORY_CHUNK = 64 * 1024;

/**
 * The last limit rows, newest first. A line that is not a row (torn by a crash, or not an object) is skipped. The file
 * is read backwards in chunks until limit rows are found, so a long history costs only what is shown; Infinity reads it all.
 */
export function readHistory(paths: Paths, limit: number): Array<HistoryRow> {
	const want = Math.max(0, limit);

	// The whole file in one read: chunks joined from the end would copy it again at every step.
	if (want === Infinity) {
		let text: string;

		try {
			text = readFileSync(historyFile(paths), "utf8");
		} catch {
			return [];
		}

		return text
			.split("\n")
			.toReversed()
			.map(historyRow)
			.filter((r) => r !== null);
	}

	let fd: number;

	try {
		fd = openSync(historyFile(paths), "r");
	} catch {
		return [];
	}

	const rows: Array<HistoryRow> = [];

	try {
		let pos = fstatSync(fd).size;
		// Bytes before the lines already read: the start of a line whose beginning is still further back.
		let head = Buffer.alloc(0);

		while (rows.length < want && pos > 0) {
			const n = Math.min(HISTORY_CHUNK, pos);
			pos -= n;
			const chunk = Buffer.alloc(n);
			readSync(fd, chunk, 0, n, pos);
			head = Buffer.concat([chunk, head]);
			// Only whole lines are read: before the first newline may be the end of a line not read yet.
			const cut = pos === 0 ? 0 : head.indexOf(0x0a) + 1;

			if (cut === 0 && pos > 0) {
				continue;
			}

			const lines = head.subarray(cut).toString("utf8").split("\n");
			head = head.subarray(0, cut);

			for (const line of lines.toReversed()) {
				const row = historyRow(line);

				if (row) {
					rows.push(row);
				}

				if (rows.length >= want) {
					break;
				}
			}
		}
	} catch {
		// a file that went away or could not be read part way gives the rows read so far
	} finally {
		closeSync(fd);
	}

	return rows;
}

/** The row a history line holds, or null for a blank line, a torn one or one that is not a row. */
function historyRow(line: string): HistoryRow | null {
	if (!line.trim()) {
		return null;
	}

	try {
		return historyRowOf(JSON.parse(line));
	} catch {
		// a torn last line from a crash
		return null;
	}
}

/** One file per run, named by the run id. */
const logsDir = (paths: Paths) => join(paths.state, "logs");

/** HH:MM:SS in local time. A string that is not a date is returned as given. */
function clock(at: string): string {
	const d = new Date(at);

	if (Number.isNaN(d.getTime())) {
		return at;
	}

	return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

/** Keeps newlines in the text; the run log writer flattens them, readRunLog relies on one line per entry. */
export function formatLogLine(line: LogLine): string {
	return line.key ? `[${clock(line.at)}] [${line.key}] ${line.text}` : `[${clock(line.at)}] ${line.text}`;
}

export type RunLog = { write(line: LogLine): void; close(): void; file: string };

/** Writes after close() are dropped, not thrown. The file is created by the first write, not here. */
export function openRunLog(paths: Paths, runId: string): RunLog {
	mkdirSync(logsDir(paths), { recursive: true });
	const file = join(logsDir(paths), `${runId}.log`);
	let open = true;

	return {
		file,
		write(line) {
			// One append per line: a crash loses at most the line being written.
			if (open) {
				appendFileSync(file, `${printable(formatLogLine(line)).replaceAll("\n", " ")}\n`);
			}
		},
		close() {
			open = false;
		},
	};
}

/** The run's log as lines. at is the HH:MM:SS the file holds. */
export function readRunLog(paths: Paths, runId: string): Array<LogLine> {
	if (!/^[\w.-]+$/.test(runId)) {
		return [];
	}

	let text: string;

	try {
		text = readFileSync(join(logsDir(paths), `${runId}.log`), "utf8");
	} catch {
		return [];
	}

	const lines: Array<LogLine> = [];

	for (const raw of text.split("\n")) {
		const m = /^\[([^\]]+)\] (?:\[([^\]]+)\] )?(.*)$/.exec(raw);

		if (m) {
			lines.push({ at: m[1] ?? "", key: m[2] ?? null, text: m[3] ?? "" });
		}
	}

	return lines;
}

/** Deletes the oldest run logs beyond keep. */
export function pruneLogs(paths: Paths, keep = 50): void {
	const dir = logsDir(paths);

	if (!existsSync(dir)) {
		return;
	}

	const files = readdirSync(dir)
		.filter((f) => f.endsWith(".log"))
		.map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
		.toSorted((a, b) => b.t - a.t || b.f.localeCompare(a.f));

	for (const { f } of files.slice(keep)) {
		rmSync(join(dir, f), { force: true });
	}
}

const DEFAULT_WEIGHTS: Record<AppKind, Array<[Stage, number]>> = {
	appimage: [
		["download", 60],
		["backup", 10],
		["install", 20],
		["verify", 10],
	],
	archive: [
		["download", 60],
		["backup", 10],
		["install", 20],
		["verify", 10],
	],
	file: [
		["download", 60],
		["backup", 10],
		["install", 20],
		["verify", 10],
	],
	deb: [
		["download", 50],
		["install", 40],
		["verify", 10],
	],
	rpm: [
		["download", 50],
		["install", 40],
		["verify", 10],
	],
	source: [
		["download", 10],
		["install", 80],
		["verify", 10],
	],
	command: [
		["install", 85],
		["verify", 15],
	],
	"claude-plugins": [["install", 100]],
	manual: [],
};

/** Stage widths from the last update's timings, each at least 8, summing to 100; the kind's default when there is none. */
export function stageWeights(
	history: Array<HistoryRow>,
	key: string,
	kind: AppKind,
	given?: Array<[Stage, number]>,
): Array<{ id: Stage; weight: number }> {
	const defaults = given ?? DEFAULT_WEIGHTS[kind];
	const fallback = defaults.map(([id, weight]) => ({ id, weight }));
	// history is newest first, as readHistory returns it.
	const last = history.find((r) => r.key === key && r.result === "updated");

	if (!last || defaults.length === 0) {
		return fallback;
	}

	const ms = defaults.map(([id]) => last.stages[id]);

	if (!ms.every((v): v is number => typeof v === "number" && v >= 0)) {
		return fallback;
	}

	const times = ms;
	const total = times.reduce((a, b) => a + b, 0);

	if (total <= 0) {
		return fallback;
	}

	const floored = times.map((t) => Math.max(8, (t / total) * 100));
	const sum = floored.reduce((a, b) => a + b, 0);
	const weights = floored.map((w) => Math.round((w / sum) * 100));
	// Rounding can leave the sum at 99 or 101; the widest stage absorbs it.
	const widest = weights.indexOf(Math.max(...weights));
	weights[widest] = (weights[widest] ?? 0) + 100 - weights.reduce((a, b) => a + b, 0);

	return defaults.map(([id], i) => ({ id, weight: weights[i] ?? 0 }));
}

/** What the last check learned about one app, kept so the next start shows the list at once. */
export type KnownRow = {
	installed: string | null;
	latest: string | null;
	status: "fresh" | "ready" | "problem";
	detail?: string;
	size?: number;
	notes?: string;
	releaseUrl?: string;
	publishedAt?: string;
	/** A built row's newest commits (at most 30) and how far the release is ahead, so the pane has them at start. */
	commits?: Array<{ sha: string; title: string }>;
	ahead?: number;
	/** The tag the check offered, so a hold on a release whose file changed holds again at the next start. */
	tag?: string;
	checkedAt: string;
};

/** The cached commit list, only entries with a sha and a title, at most 30; an empty list reads as none. */
function commitsOf(v: unknown): KnownRow["commits"] {
	if (!Array.isArray(v)) {
		return undefined;
	}

	const out = v
		.filter(
			(c): c is { sha: string; title: string } =>
				isRecord(c) && typeof c.sha === "string" && typeof c.title === "string",
		)
		.slice(0, 30)
		.map((c) => ({ sha: c.sha, title: c.title }));

	return out.length > 0 ? out : undefined;
}

/** Anything that is not a string reads as undefined, so a wrong-typed field is treated as missing. */
const str = (x: unknown) => (typeof x === "string" ? x : undefined);

/** Under cache: losing it only means the next start shows no rows until a check. */
const rowsFile = (paths: Paths) => join(paths.cache, "rows.json");

/** Writes the rows file by rename, so a reader never sees half of it. */
export function saveRows(paths: Paths, rows: Record<string, KnownRow>): void {
	mkdirSync(paths.cache, { recursive: true });
	writeAtomic(rowsFile(paths), JSON.stringify(rows));
}

/** The rows of the last check. A missing or unreadable file is no rows. */
export function loadRows(paths: Paths): Record<string, KnownRow> {
	try {
		const raw = obj(JSON.parse(readFileSync(rowsFile(paths), "utf8")));
		const out: Record<string, KnownRow> = {};

		for (const [key, v] of Object.entries(raw)) {
			const r = obj(v);
			const status = r.status;

			if (status !== "fresh" && status !== "ready" && status !== "problem") {
				continue;
			}

			out[key] = {
				installed: str(r.installed) ?? null,
				latest: str(r.latest) ?? null,
				status,
				detail: str(r.detail),
				// A row cached before a 0 meant "not listed" would show "0 B" until the next check.
				size: typeof r.size === "number" && r.size > 0 ? r.size : undefined,
				notes: str(r.notes),
				releaseUrl: str(r.releaseUrl),
				publishedAt: str(r.publishedAt),
				checkedAt: str(r.checkedAt) ?? "",
			};
			const commits = commitsOf(r.commits);

			if (commits) {
				out[key].commits = commits;
			}

			if (typeof r.ahead === "number") {
				out[key].ahead = r.ahead;
			}

			if (typeof r.tag === "string") {
				out[key].tag = r.tag;
			}
		}

		return out;
	} catch {
		return {};
	}
}
