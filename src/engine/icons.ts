/**
 * The app's own icon, found on the machine with no network: the `icon` override in its table, else the icon of a menu
 * entry that starts the installed program, else for an AppImage the icon inside it. Only the hicolor theme and the
 * pixmaps folders are read, so the answer is the app's own picture on every desktop. The answer is cached per app under
 * paths.cache with a stamp built from stat calls alone, so a repeat ask costs a few stats and no lookup.
 */
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { AppSpec } from "../shared/types";
import { writeAtomic } from "./atomic";
import { head, isAppImage } from "./discover";
import { isRecord } from "./manifest";
import { appImageParts, appsDir, execParts, imageExt, mainValue, sweep } from "./menu";
import { str } from "./github";
import type { Paths } from "./paths";
import { expandHome } from "./paths";
import type { Run } from "./run";

export type IconDeps = { paths: Paths; run: Run };

/** One app's found icon, cached so a lookup runs once per installed file and menu state. */
type IconCache = {
	/** What the answer depends on, from stat calls only; see stampOf. */
	stamp: string;
	/** The icon as a data URI, or null when none was found for this stamp. */
	dataUrl: string | null;
};

/** A menu entry reduced to what the match needs: the program it starts, the words after it, its Icon= value. */
type Entry = { program: string; rest: Array<string>; icon: string };

/** A key that is safe as a file name, as writeMenu checks it. */
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Larger files are refused before they are read: GPU memory and the RPC frame both stay small. */
const MAX_BYTES = 65_536;

/** hicolor sizes in the order tried: the ones nearest a 16 to 20 px slot at 2x first, the giant ones late. */
const SIZES = [48, 64, 32, 128, 256, 24];

/** The desktop entry spec's field codes: an Exec= word that is one of these passes no argument of its own. */
const FIELD_CODES = new Set(["%f", "%F", "%u", "%U", "%d", "%D", "%n", "%N", "%i", "%c", "%k", "%v", "%m"]);

/** Lookups under way, by cache folder and key, so the window and a browser tab asking at once share one. */
const inFlight = new Map<string, Promise<string | null>>();

/** The menu entries last read, with the folder stamp they were read at. */
let index: { stamp: string; entries: Array<Entry> } | null = null;

/**
 * The app's icon as a data URI, or null. Looks once per stamp, caches in paths.cache/icons/<key>.json, and shares one
 * lookup between callers asking at once. An invalid key, or an app with neither an override nor a dest, gets null
 * with nothing read. A failed cache write still answers; the next ask looks again.
 */
export async function appIcon(spec: AppSpec, dest: string | null, deps: IconDeps): Promise<string | null> {
	if (!KEY.test(spec.key) || (!spec.icon && !dest)) {
		return null;
	}

	const id = `${deps.paths.cache}\u0000${spec.key}`;
	const running = inFlight.get(id);

	if (running) {
		return running;
	}

	const work = lookup(spec, dest, deps).finally(() => inFlight.delete(id));
	inFlight.set(id, work);

	return work;
}

/**
 * What the app's icon depends on, built from the table and the installed version with no I/O:
 * `<icon override>|<dest>|<installed>`, or null when the app has neither an override nor a dest, so a row with
 * nothing to look up never asks. A menu entry added later is not part of it: the stamp in the cache catches that.
 */
export function iconKey(spec: Pick<AppSpec, "icon" | "dest">, installed: string | null): string | null {
	return spec.icon || spec.dest ? `${spec.icon ?? ""}|${spec.dest ?? ""}|${installed ?? ""}` : null;
}

/**
 * Deletes the app's cached icon, so a key added again starts with a fresh lookup. A key that is not a safe file name
 * deletes nothing (no path is built from it); a missing file is not an error.
 */
export function forgetIcon(key: string, paths: Paths): void {
	if (KEY.test(key)) {
		rmSync(join(paths.cache, "icons", `${key}.json`), { force: true });
	}
}

/** appIcon's work for one key: the cache when its stamp still holds, else the lookup, written back. */
async function lookup(spec: AppSpec, dest: string | null, deps: IconDeps): Promise<string | null> {
	const { paths } = deps;
	const file = join(paths.cache, "icons", `${spec.key}.json`);
	// Taken before any lookup: a file swapped during an extract is cached under the old stamp, which then misses.
	const stamp = stampOf(spec, dest, paths);
	const cached = readCache(file);

	if (cached?.stamp === stamp) {
		return cached.dataUrl;
	}

	const found =
		(spec.icon ? firstLoaded(candidates(expandHome(spec.icon, paths.home), paths)) : null) ??
		(dest ? (menuIcon(dest, spec.bins ?? [], paths) ?? (await imageIcon(dest, deps))) : null);

	// undefined: an AppImage whose extraction gave nothing, maybe a timeout under load; not cached, so the next ask tries.
	if (found === undefined) {
		return null;
	}

	try {
		mkdirSync(dirname(file), { recursive: true });
		writeAtomic(file, JSON.stringify({ stamp, dataUrl: found } satisfies IconCache));
	} catch {
		// A cache that cannot be written costs a lookup next time, nothing more.
	}

	return found;
}

/**
 * What the answer depends on, all from stat calls: `override:<value>:<size>:<mtimeMs>` of the first file the
 * override names that exists (0:0 when none), and with a dest `dest:<realpath>:<size>:<mtimeMs>|apps:<mtimeMs of each
 * applications folder>`. A menu entry added or removed changes its folder's mtime, so a cached "none" is looked at
 * again; an entry edited in place, or a theme icon changed under the same name, is not seen until something else moves.
 */
function stampOf(spec: AppSpec, dest: string | null, paths: Paths): string {
	const parts: Array<string> = [];

	if (spec.icon) {
		const found = candidates(expandHome(spec.icon, paths.home), paths)
			.map((c) => statSync(c, { throwIfNoEntry: false }))
			.find(Boolean);

		parts.push(`override:${spec.icon}:${found?.size ?? 0}:${found?.mtimeMs ?? 0}`);
	}

	if (dest) {
		const s = statSync(dest, { throwIfNoEntry: false });
		parts.push(`dest:${real(dest)}:${s?.size ?? 0}:${s?.mtimeMs ?? 0}`, `apps:${folderStamp(paths)}`);
	}

	return parts.join("|");
}

/** The cache file's content when it reads as one, else null (missing, cut short, or edited into something else). */
function readCache(file: string): IconCache | null {
	try {
		const v: unknown = JSON.parse(readFileSync(file, "utf8"));

		if (!isRecord(v) || !("stamp" in v) || !("dataUrl" in v)) {
			return null;
		}

		const url = v.dataUrl === null ? null : str(v.dataUrl);

		return url === null || /^data:image\/(png|svg\+xml);base64,/.test(url)
			? { stamp: str(v.stamp), dataUrl: url }
			: null;
	} catch {
		return null;
	}
}

/** The applications folders in the spec's order: the person's own first, then each of $XDG_DATA_DIRS. */
const appFolders = (paths: Paths) => [appsDir(paths), ...paths.dataDirs.map((d) => join(d, "applications"))];

/** Each applications folder's mtime, 0 for a missing one. A change inside a subfolder is not seen. */
const folderStamp = (paths: Paths) =>
	appFolders(paths)
		.map((f) => statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0)
		.join(",");

/**
 * The menu entries by desktop file ID, read again only when a folder's mtime moves. The first file of an ID across the
 * folders wins; when it is NoDisplay or Hidden the ID is skipped everywhere, as the spec says, so a person's hidden
 * copy hides the system entry. An entry with no Exec= or no Icon= is left out.
 */
function entries(paths: Paths): Array<Entry> {
	const folders = appFolders(paths);
	const stamp = `${folders.join(":")}\u0000${folderStamp(paths)}`;

	if (index?.stamp === stamp) {
		return index.entries;
	}

	const byId = new Map<string, Entry | null>();

	for (const folder of folders) {
		let names: Array<string>;

		try {
			names = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((n) => n.endsWith(".desktop"));
		} catch {
			continue;
		}

		for (const n of names) {
			const id = n.replaceAll("/", "-");

			if (!byId.has(id)) {
				const entry = readEntry(join(folder, n));

				if (entry !== undefined) {
					byId.set(id, entry);
				}
			}
		}
	}

	index = { stamp, entries: [...byId.values()].filter((e) => e !== null) };

	return index.entries;
}

/** One file as an Entry, null when it hides itself or has nothing to match, undefined when it cannot be read. */
function readEntry(file: string): Entry | null | undefined {
	let text: string;

	try {
		text = readFileSync(file, "utf8");
	} catch {
		return undefined;
	}

	const is = (k: string) => mainValue(text, k)?.toLowerCase() === "true";

	if (is("NoDisplay") || is("Hidden")) {
		return null;
	}

	const exec = execParts(mainValue(text, "Exec") ?? "");
	const icon = mainValue(text, "Icon");

	return exec && icon ? { ...exec, icon } : null;
}

/**
 * The icon of the first menu entry that starts dest or one of its bins with nothing after the program but field
 * codes. An absolute program matches by real path; a bare name matches dest's or a bin's base name, with no PATH
 * lookup. A launcher that passes its own arguments (`godot --path game`) never matches, nor does an app whose only
 * entry passes a flag.
 */
function menuIcon(dest: string, bins: Array<string>, paths: Paths): string | null {
	// A bin whose base name holds * installs under dest's own name.
	const targets = [dest, ...bins.flatMap((b) => (basename(b).includes("*") ? [] : [join(dirname(dest), basename(b))]))];

	const reals = new Set(targets.map(real));
	const names = new Set(targets.map((t) => basename(t)));

	for (const e of entries(paths)) {
		const program = e.program.startsWith("/") ? reals.has(real(e.program)) : names.has(e.program);

		if (program && e.rest.every((w) => FIELD_CODES.has(w))) {
			const url = firstLoaded(candidates(e.icon, paths));

			if (url) {
				return url;
			}
		}
	}

	return null;
}

/**
 * The files an Icon= value or override may name, in the order tried: an absolute path alone; for a name, the hicolor
 * theme in each icon folder (scalable SVG, then PNG by size), then each pixmaps folder. A name written with .png or
 * .svg loses it first. A relative path with a slash names nothing.
 */
function candidates(value: string, paths: Paths): Array<string> {
	if (value.startsWith("/")) {
		return [value];
	}

	if (value.includes("/") || value === "") {
		return [];
	}

	const n = value.replace(/\.(png|svg)$/, "");

	const bases = [
		join(dirname(paths.data), "icons"),
		join(paths.home, ".icons"),
		...paths.dataDirs.map((d) => join(d, "icons")),
	];

	const out: Array<string> = [];

	for (const b of bases) {
		out.push(join(b, "hicolor/scalable/apps", `${n}.svg`));

		for (const sz of SIZES) {
			out.push(join(b, `hicolor/${sz}x${sz}/apps`, `${n}.png`));
		}
	}

	for (const d of paths.dataDirs) {
		out.push(join(d, "pixmaps", `${n}.svg`), join(d, "pixmaps", `${n}.png`));
	}

	return out;
}

/** The first candidate that loads, as a data URI. */
function firstLoaded(files: Array<string>): string | null {
	for (const f of files) {
		const url = load(f);

		if (url) {
			return url;
		}
	}

	return null;
}

/**
 * A PNG or SVG file as a data URI, typed by its bytes whatever its name. Links are followed to the real file, which
 * must be a regular file of at most 64 KB by lstat before a byte is read. Anything else is null.
 */
function load(file: string): string | null {
	try {
		const target = realpathSync(file);
		const st = lstatSync(target);

		if (!st.isFile() || st.size > MAX_BYTES) {
			return null;
		}

		const bytes = readFileSync(target);
		const ext = imageExt(bytes);

		return ext ? `data:image/${ext === ".png" ? "png" : "svg+xml"};base64,${bytes.toString("base64")}` : null;
	} catch {
		return null;
	}
}

/**
 * For a type-2 AppImage, the icon inside it, extracted with the image's runtime into a temp folder under the cache
 * (menu's sweep clears one a crash leaves). Anything else gets null with nothing run: appImageParts checks the type
 * first. AppRun never runs. An AppImage that yields no menu entry at all (every one carries one at its top) counts as a
 * failed extraction and gets undefined, so the answer is not cached, as does one whose icon extraction ran out of time;
 * one that is truly broken is extracted on each ask. The window asks again at its next start or when the app changes.
 */
async function imageIcon(dest: string, deps: IconDeps): Promise<string | null | undefined> {
	const cache = deps.paths.cache;
	mkdirSync(cache, { recursive: true });
	sweep(cache);
	const tmp = mkdtempSync(join(cache, "menu-"));

	try {
		const parts = await appImageParts(dest, tmp, deps.run);

		if (!parts) {
			return isAppImage(head(dest, 16)) ? undefined : null;
		}

		if (!parts.icon) {
			return parts.timedOut ? undefined : null;
		}

		return load(parts.icon);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

/** A path with its links resolved, or as given when it does not exist. */
function real(p: string): string {
	try {
		return realpathSync(p);
	} catch {
		return resolve(p);
	}
}
