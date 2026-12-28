import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type {
	AppSpec,
	AppState,
	EngineEvent,
	GoBackItem,
	HistoryRow,
	LogLine,
	NotesAdvice,
	NotesSpan,
	ReaderState,
	Requests,
	RunPhase,
	RunResult,
	RunState,
	SecurityFix,
	Settings,
	Snapshot,
	Stage,
	Suggestion,
	TokenState,
} from "../shared/types";
import { MESSAGES } from "../shared/messages";
import { LANGUAGES } from "../shared/languages";
import type { Arch } from "./arch";
import {
	backupDir,
	configPath,
	listBackups,
	packLater,
	prune,
	readMeta,
	mixedWith,
	keepChanged,
	spoiltFolder,
	pointFor,
	restoreBackup,
	takeBackup,
	takePoint,
} from "./backup";
import {
	alsoOf,
	fileAt,
	fileSource,
	fromFile,
	isGone,
	sameSource,
	scan as scanFor,
	suggest as suggestFor,
} from "./discover";
import type { DiscoverCtx } from "./discover";
import { readCopies } from "./extras/system";
import { managedSpecs } from "./managers";
import { GITHUB_API, githubToken, isFailure, isoAt } from "./github";
import type { Failure, FetchLike, Rate, Release } from "./github";
import { checkClaudePlugins, installClaudePlugins } from "./kinds/plugins";
import { checkCommand, installCommand, tagOf } from "./kinds/command";
import { isPackage } from "./kinds/package";
import { fill } from "./kinds/tree";
import { cuttableRun, REASON_UNRECOVERED, readInstalled } from "./kinds/context";
import type { Checked, KindCtx, Outcome, Target } from "./kinds/context";
import {
	canList,
	canRestore,
	checkRelease,
	destOf,
	dlPath,
	installRelease,
	allReleases,
	fitting,
	probeInstalled,
	startsUntested,
	undatedName,
	versionTarget,
} from "./kinds/release";
import { installedFiles } from "./kinds/files";
import { canFetchEarly, createAhead } from "./ahead";
import type { Ahead } from "./ahead";
import { gpuMismatch } from "./preflight";
import { recoverTree, restoreBuilt } from "./kinds/built";
import { routeOf, versionsBefore } from "./history-plan";
import { guardRepo } from "./repoid";
import { checkSource, installSource, judgeBuilt } from "./kinds/source";
import {
	cutTable,
	ensureManifest,
	loadCatalogue,
	loadManifest,
	relift,
	replaceManifest,
	tomlTable,
	withDest,
} from "./manifest";
import { dropTree, sweepTrash } from "./drop";
import { flushApp } from "./flush";
import { folderAt, settleSwap } from "./folder";
import { entryOwners, foreignEntry, removeMenu, writeMenu } from "./menu";
import { appIcon, forgetIcon, iconKey } from "./icons";
import { expandHome, tilde } from "./paths";
import type { Paths } from "./paths";
import { canHoldSleep, holdSleep, LOCK_LINES, waitReason } from "./power";
import { endGroup, killTree, runsAsRoot, stepName } from "./run";
import type { Run, RunOpts } from "./run";
import type { ProbeCache, ProbeResult } from "./probe";
import { earliestStart, isRunning, listProcs } from "./running";
import type { Proc } from "./running";
import {
	appendHistory,
	loadRows,
	saveRows,
	claimLock,
	lockHeld,
	clearInflight,
	loadState,
	mergeSettings,
	isTokenText,
	readModelKey,
	readToken,
	writeModelKey,
	readWebhook,
	writeWebhook,
	writeToken,
	openRunLog,
	PER_APP,
	pruneLogs,
	readHistory,
	readInflight,
	waitNote,
	readRunLog,
	releaseLock,
	stageWeights,
	flushState,
	stateReadable,
	updateState,
	updateStateSoon,
	writeInflight,
} from "./store";
import type { Inflight, KnownRow, RunLog, State } from "./store";
import { addressProblem, maskAddress } from "./webhook";
import { launchDetached, restartApp, terminate } from "./restart";
import { isNewer, isPrerelease } from "./version";
import { latestOnlySpan, notesSpan } from "./notes";
import { askModel, leavesServer, listModels, readerWhereResolved, sameServer, systemResolve } from "./advise";
import type { Resolve } from "./advise";
import { expired, look as lookProbation, readCrashes, restartBaseline, watchOf } from "./probation";
import { lookSecurity } from "./security";

export type EngineDeps = {
	/** Ends a process tree during recovery. Default killTree; tests pass a recorder so no real pid is signalled. */
	kill?: (pid: number, procRoot: string) => void;
	/** The pause after that kill. Default 2 s. */
	recoverWaitMs?: number;
	/** Asks a process to quit for Restart now. Default SIGTERM; tests pass a recorder. */
	signal?: (pid: number) => void;
	/** Starts an app again for Restart now, detached; null once started, else why not. Tests pass a recorder so nothing real starts. */
	launch?: (argv: Array<string>) => Promise<string | null>;
	paths: Paths;
	seedManifest: string;
	/** The folder of tested tables Add app looks in first, one file per app. Without it Add app only guesses. */
	catalogueDir?: string;
	/** Where Add app asks for a catalogue table the shipped copy lacks: <url>/<key>.toml. Without it, the shipped copy only. */
	catalogueUrl?: string;
	fetch: FetchLike;
	/** Looks up a host name, for where the notes reader's server is. Default the system resolver; tests pass a table. */
	resolve?: Resolve;
	run: Run;
	/**
	 * Runs the sleep lock during an install and the metered and battery questions. Without it no lock is taken and
	 * nothing waits; realDeps passes the real runner, and tests a fake so no real lock is ever held.
	 */
	power?: Run;
	/** How long a started sleep lock must stay up before it counts as held. Default 300 ms; tests pass less. */
	lockConfirmMs?: number;
	now: () => Date;
	/** The app's version, shown in Settings. */
	version?: string;
	procRoot?: string;
	/** Where / is for the pre-flight's reads (/dev/kfd, the loader's cache). Default /; tests pass a temp dir. */
	sysRoot?: string;
	/** Tests point GitHub lookups at a local server. */
	api?: string;
	/** The machine's architecture, which decides each release file. Default x86_64; realDeps reads the real one. */
	arch?: Arch;
	/** Test overrides for waits inside kinds. */
	stallMs?: number;
	retryMs?: number;
	/** How long a step waits before the row says what for. Default WAIT_SAID_MS. */
	waitSaidMs?: number;
	/** How long a pasted token's check at GitHub may take before it counts as no answer. Default 10 s. */
	tokenWaitMs?: number;
	/** How often Restart now looks whether the app has quit. Default 200 ms. */
	pollMs?: number;
	/** Bytes free on a folder's disk, which early downloads keep room on. Default statfs; tests pass a number. */
	freeBytes?: (dir: string) => number;
};

export type Engine = {
	snapshot(): Snapshot;
	subscribe(listener: (e: EngineEvent) => void): () => void;
	/** quietOffline: an app whose check found no network keeps the row it had, so a start before the network is up shows nothing failed. */
	check(keys?: Array<string>, opts?: { quietOffline?: boolean }): Promise<void>;
	/** Whether the last check found the network down: some app could not reach its forge and none that asks one got an answer. */
	offline(): boolean;
	/** Takes in what another process changed on disk; false, with nothing read into rows, unless idle. */
	follow(): Promise<boolean>;
	/**
	 * The run's phase alone, for a caller that asks often (a window resize, the quit guard): snapshot() clones every row
	 * and reads state.json for this one word.
	 */
	phase(): RunPhase;
	/** The restore in progress, for a quit that waits for it: ends with it and never rejects. Null when none runs. */
	restoring(): Promise<void> | null;
	/**
	 * now: a row held only because its release is still settling goes too, as Install now anyway asks. auto: an
	 * automatic run, set only by installAuto, which never takes a versionless row the person held, paused or skipped,
	 * even one held after readyKeys listed it. Without it (Run now, the person's press) a versionless row always runs.
	 */
	install(keys: Array<string>, now?: boolean, auto?: boolean): Promise<{ started: boolean; reason?: string }>;
	stopAfterCurrent(): void;
	/**
	 * Ends the run now: a cuttable step of the current app is cut and the app put back; a step that is never cut (a
	 * root package install, an undo) is waited out first, and the row says what it waits for. The rest stay ready.
	 */
	stopNow(): void;
	/**
	 * For quitting at once (a second Ctrl-C): ends the step in progress, TERM to its process group and KILL after 5 s,
	 * and resolves once it is gone. A step that runs as root cannot be ended from here and is left running; the answer
	 * names it then. Null when no step runs.
	 */
	endStep(): Promise<{ step: string; root: boolean } | null>;
	dismissSummary(): void;
	restore(key: string, version: string): Promise<{ ok: boolean; detail?: string }>;
	/** Restarts an app whose table says how, and drops its waiting restart once that worked. Refused during a run. */
	restartApp(key: string): Promise<{ ok: boolean; detail?: string }>;
	/** False, and nothing written, for a key not in the list. */
	setSkip(key: string, version: string | null): boolean;
	/** False, and nothing written, for a key not in the list. */
	setHold(key: string, held: boolean): boolean;
	/** Pauses for a whole number of days from now, or ends the pause with null. False, and nothing written, for a key not in the list or a count that is not 1 to 365. */
	setPause(key: string, days: number | null): boolean;
	/** Whether an app is held, by the person or by Upkeep for a changed release or a swapped repo: a pause is refused then. */
	isHeld(key: string): boolean;
	/** False, and nothing written, for a key not in the list. */
	setAuto(key: string, auto: boolean): boolean;
	/** It's fine: ends the app's probation and takes its sign down. False for a key not in the list. */
	endWatch(key: string): boolean;
	/** Writes the person's pre-release switch, then checks the app again when nothing else runs. False for an app whose releases cannot be listed. */
	setPrerelease(key: string, prerelease: boolean): boolean;
	/** The newest releases of an app whose releases can be listed, asked of its forge only now. */
	versions(key: string): Promise<Requests["versions"]["response"]>;
	/**
	 * The notes of every release after the installed version up to the latest, asked of the forge only now (its etag
	 * cache keeps a repeat cheap). Empty for an app with nothing newer or whose releases cannot be listed.
	 */
	releaseNotes(key: string): Promise<Requests["releaseNotes"]["response"]>;
	/**
	 * With the notes reader on, what its model finds in the notes of key's pending update, or null. Uses the span the
	 * pane's releaseNotes just fetched, so the forge is not asked twice. One answer per app, versions, address, model and
	 * language is kept in memory for the session; a null is not kept, so the next open asks again. again (the pane's Ask
	 * again) drops the kept answer and asks the model anew.
	 */
	notesAdvice(key: string, language: string, again?: boolean): Promise<NotesAdvice | null>;
	/** The models a server lists at address, asked with the kept key, for Settings' Test. */
	modelTest(address: string): Promise<Requests["modelTest"]["response"]>;
	/** Whether a model-server key is kept, and where the saved address sends notes. */
	readerState(): Promise<ReaderState>;
	/** Keeps or forgets the model-server key; false, and nothing written, for empty text or text with white space. */
	setModelKey(key: string | null): boolean;
	/** Installs one release by its tag through the usual run; one older than the latest skips the latest once it is in. */
	installVersion(key: string, tag: string): Promise<{ started: boolean; reason?: string }>;
	/**
	 * What going back to just before a run would put back: each app whose version changed in that run or since, with the
	 * version it had then and how it gets it back. Asks the forge for the apps that would download a release again.
	 */
	goBackPlan(runId: string): Promise<Requests["goBackPlan"]["response"]>;
	/**
	 * Goes back for the ticked apps of the plan, worked out again here: restore points (a command app's written now for
	 * that version) one by one, then one usual run for the releases downloaded again. Refused during a check or a run.
	 */
	goBack(runId: string, keys: Array<string>): Promise<Requests["goBack"]["response"]>;
	/**
	 * Writes or deletes an AppImage's menu entry. Refused for another kind, during a run, and when another tool already
	 * has an entry for the same file; detail says why when there is a sentence for it.
	 */
	setMenu(key: string, menu: boolean): Promise<{ ok: boolean; detail?: string }>;
	/** Saves settings. A new notes-reader address clears the model unless the same patch names one: it was the old server's. */
	setSettings(patch: Partial<Settings>): Settings;
	/**
	 * After an import replaced apps.toml and state.json: rows re-derive from the imported settings, the meta goes out,
	 * and every listed app is checked, once the check or run under way is over when there is one (that one read the
	 * old list). Dropped apps leave at the load.
	 */
	imported(): void;
	/**
	 * Keeps the notice address, or forgets it with null or blank text, and sends the masked one out in a meta event.
	 * Returns why an address was refused (not a web address, or plain http off the home network), writing nothing then.
	 */
	setWebhook(address: string | null): "address" | "plain" | null;
	/** The pasted token's last four characters, and what the last check did when GitHub refused it (see TokenState). */
	tokenState(): TokenState;
	/**
	 * Keeps or forgets the pasted token. "shape": not a token's characters; "refused": GitHub answered it 401 when asked
	 * once now. Either way nothing is written. A network fault on that ask keeps the token. The next request uses it.
	 */
	setToken(token: string | null): Promise<"ok" | "shape" | "refused">;
	history(limit: number): Array<HistoryRow>;
	runLog(runId: string): Array<LogLine>;
	readyKeys(autoOnly: boolean): Array<string>;
	/**
	 * Installs the ready apps marked automatic. With "wait for an unmetered connection" on, nothing starts while the
	 * connection is metered or the machine is on battery, and wait says which; a pressed Install never comes here.
	 */
	installAuto(): Promise<{ started: boolean; reason?: string; wait?: "metered" | "battery" }>;
	/** Resolves when no check or run is in progress. */
	idle(): Promise<void>;
	suggest(input: string, asset?: string): Promise<{ suggestions: Array<Suggestion>; problem?: string }>;
	scan(): Promise<{ suggestions: Array<Suggestion>; note?: string }>;
	addApps(specs: Array<AppSpec>): Promise<{ added: Array<string>; problems: Array<{ key: string; detail: string }> }>;
	removeApp(key: string): Promise<{ ok: boolean; detail?: string }>;
	/** Corrects the dest of a listed app whose file is gone from it to path, a file that names the same source. */
	moveApp(key: string, path: string): Promise<{ ok: boolean; detail?: string }>;
	/** The app's own icon as a data URI (see icons.ts), or null for an unknown key or when none is found. */
	appIcon(key: string): Promise<{ url: string | null }>;
	/**
	 * Finishes or undoes a built update that was interrupted. Install and restore call it first; check never does. An
	 * app of several programs cut between two of them is put back only when a person asked (an install, a restore, the
	 * recover command); otherwise it is named as not put back, its files are left alone and its row keeps saying so.
	 */
	recover(asked?: boolean): Promise<Array<{ key: string; name: string; version: string | null; ok: boolean }>>;
};

/** The kinds an owner can add from the window. */
const ADDABLE = new Set(["appimage", "archive", "file", "deb", "rpm"]);

/** How long a running old copy is believed before /proc is read again for the restart reminder. */
export const RESTART_LOOK_MS = 30_000;

/** How often a working row's unchanged download stage is sent again, so its last activity stays current. */
export const STAGE_BEAT_MS = 5000;

export const REASON_CHECKING = MESSAGES.reasonChecking();
export const REASON_BUSY = MESSAGES.reasonBusy();
export const REASON_NOTHING = MESSAGES.reasonNothing();
export const REASON_STOPPING = MESSAGES.reasonStopping();

/**
 * Whether a copy still running after an update is worth a restart prompt. A desktop app, a package or a service is;
 * an app whose table can do nothing about it is not: an archive, a single file or a command app (a tool run by its
 * own update command) with no restart command and no relaunch. Its running copy keeps the old version until it exits,
 * every new run already uses the new one, and there is nothing to press. A command app's note still says so in its
 * pane.
 */
function restartWanted(spec: AppSpec): boolean {
	return (
		!(spec.kind === "archive" || spec.kind === "file" || spec.kind === "command") ||
		(spec.restart?.length ?? 0) > 0 ||
		spec.relaunch === true
	);
}

/** The kinds whose check answers from the disk alone, so a good answer says nothing about the network. */
const LOCAL_CHECKS = new Set(["claude-plugins"]);

/**
 * Whether a check's results say the network is down: some app failed before its source answered, and no app whose
 * check fetches got an answer. Command and manual apps fetch their latest version too, so their answer counts. A
 * partial outage (one host down, another up) is not offline.
 */
function offlineIn(list: Array<AppSpec>, found: Map<string, Checked | null>): boolean {
	const rows = list.flatMap((s) => {
		const c = found.get(s.key);

		// A missing app's check stopped at the disk, so it says nothing about the network.
		return c && c.status !== "missing" ? [{ c, local: LOCAL_CHECKS.has(s.kind) }] : [];
	});

	return rows.some((r) => r.c.offline) && !rows.some((r) => !r.local && r.c.status !== "problem");
}

/** Runs fn with at most n in flight at once. */
function limiter(n: number): <T>(fn: () => Promise<T>) => Promise<T> {
	let active = 0;
	const waiting: Array<() => void> = [];

	return async (fn) => {
		if (active >= n) {
			await new Promise<void>((r) => {
				waiting.push(r);
			});
		}

		active++;

		try {
			return await fn();
		} finally {
			active--;
			waiting.shift()?.();
		}
	};
}

/** Two digits, so a stamp sorts by time as plain text. */
const pad = (n: number) => String(n).padStart(2, "0");

/** A run id in local time with four random characters, so two runs in one second still get distinct logs. */
export function stamp(d: Date): string {
	const rand = Math.random().toString(36).slice(2, 6);

	return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${rand}`;
}

/** The table as a check reads it: the person's pre-release switch (switches, read once per check) over the table's own field. */
function effective(spec: AppSpec, switches: Record<string, boolean>): AppSpec {
	const pre = switches[spec.key];

	return pre === undefined ? spec : { ...spec, prerelease: pre };
}

/** Every kind not named here is checked against a GitHub release. Null when the app is not installed, which the kind has already logged as skipped. */
function checkOne(spec: AppSpec, ctx: KindCtx): Promise<Checked | null> {
	switch (spec.kind) {
		case "source":
			return checkSource(spec, ctx);
		case "claude-plugins":
			return checkClaudePlugins(ctx);
		case "command":
		case "manual":
			return checkCommand(spec, ctx);
		default:
			return checkRelease(spec, ctx);
	}
}

/** A built app's stages until its first update's timings exist: the build is most of the wait. */
const BUILT_WEIGHTS: Array<[Stage, number]> = [
	["download", 5],
	["backup", 5],
	["build", 60],
	["install", 15],
	["verify", 15],
];

/** A .deb, .rpm or a command app that keeps a restore point shows a backup stage its default stem has no room for. */
const POINT_WEIGHTS = {
	deb: [
		["download", 45],
		["backup", 10],
		["install", 35],
		["verify", 10],
	],
	rpm: [
		["download", 45],
		["backup", 10],
		["install", 35],
		["verify", 10],
	],
	command: [
		["backup", 10],
		["install", 75],
		["verify", 15],
	],
} satisfies Record<"deb" | "rpm" | "command", Array<[Stage, number]>>;

/** How long a step waits before its app's row says what for: nearly every sync is done sooner. */
const WAIT_SAID_MS = 2000;

/** A step a kind runs now: its argv, whether Stop now may cut it, and its pid once it started. */
type InStep = { argv: Array<string>; cuttable: boolean; pid?: number; waitedOn?: boolean; waits?: string };

/** A finished install is "updated" in the run's results; failures keep their own word. */
const resultOf = (r: Outcome["result"]): RunResult["result"] => (r === "done" ? "updated" : r);

const DAY_MS = 86_400_000;

/**
 * When a release published at publishedAt is offered under a wait of days, as an ISO time, or undefined when it is
 * offered now: no wait, an old enough release, or no date to count from (a links, json or command source), which
 * counts as published long ago. An unreadable date, or one past the last there is, counts as none.
 */
export function settlesAt(publishedAt: string | undefined, days: number, now: Date): string | undefined {
	const at = Date.parse(publishedAt ?? "");

	if (days <= 0 || Number.isNaN(at)) {
		return undefined;
	}

	const until = at + days * DAY_MS;

	return until > now.getTime() ? isoAt(until) : undefined;
}

/**
 * GitHub answers kept back from the security look: below this many left in the hour, the repo's advisories are not
 * asked, so the checks themselves never run out. The look is then incomplete and asked again at a later check.
 */
const SECURITY_RESERVE = 50;

/**
 * How long a release list read for a pane (Other versions, the release notes) is reused without asking the forge. A
 * check starts the lists over, so a release published since is seen at the next check, or five minutes after the last read.
 */
const RELEASE_MEMORY_MS = 5 * 60_000;

/**
 * The security fix the last look found for a row's waiting update. Undefined when the row waits for none (an app up
 * to date) or the look was for another latest: a fix found for 1.2 never marks 1.3.
 */
function fixOf(state: State, key: string, c: Pick<Checked, "installed" | "latest">): SecurityFix | undefined {
	const look = state.security[key];

	return look?.fix && look.latest === c.latest && look.installed === c.installed && isNewer(c.installed, c.latest)
		? look.fix
		: undefined;
}

/** Tells one history row from another; its time alone would not, as the clock can be set back. */
const rowId = (h: HistoryRow) => `${h.runId} ${h.key} ${h.at}`;

/**
 * The statuses refresh always re-derives from a row's check result. A problem is re-derived only when the check itself
 * found it; every other status waits for its run or check to end.
 */
const RESTING: ReadonlySet<AppState["status"]> = new Set(["ready", "held", "manual", "fresh"]);

/**
 * The moment a resting row changes by itself: its pause's end, else a held row's wait end. Only statuses refresh
 * always re-derives, so a checking or problem row's old date never fires the timer again and again.
 */
const lapse = (a: AppState) =>
	RESTING.has(a.status) ? (a.paused ?? (a.status === "held" ? a.settles : undefined)) : undefined;

/** Whether a row goes into a run: Ready, or with now (Install now anyway) still settling. A held or skipped row never. */
function takesRow(a: AppState | undefined, now: boolean): boolean {
	return a?.status === "ready" || (now && a?.settles !== undefined);
}

/** Every file the engine writes comes from deps.paths and every process it starts goes through deps.run, so a test can run it in a temp home. */
export function createEngine(deps: EngineDeps): Engine {
	const { paths } = deps;
	const listeners = new Set<(e: EngineEvent) => void>();
	const apps = new Map<string, AppState>();
	/** Release lists by repo and forge, with when each was read; see releasesOf. */
	const releaseMemory = new Map<string, { at: number; list: Array<Release> }>();
	/** The last notes span releaseNotes fetched per app, with the spanId it was read for, for notesAdvice to reuse. */
	const lastSpan = new Map<string, { id: string; span: NotesSpan }>();
	/** notesAdvice's answers (or the ask under way) by app, spanId, address, model and language. */
	const advice = new Map<string, Promise<NotesAdvice | null>>();
	const checked = new Map<string, Checked>();
	const targets = new Map<string, Target>();
	let specs: Array<AppSpec> = [];
	let rate: Rate | null = null;
	let checkedAt: string | null = null;
	let token: string | null = null;
	let busy: Promise<void> = Promise.resolve();
	let starting = false;
	/** The run's Stop now; a fresh one for each run, since an aborted signal stays aborted. */
	let stopNow = new AbortController();
	/** The step a kind waits on now, so Stop now can say what it waits for when the step is one it never cuts. */
	let inStep: InStep | null = null;
	let log: RunLog | null = null;

	let run: RunState = {
		id: null,
		phase: "idle",
		index: 0,
		total: 0,
		currentKey: null,
		stopping: false,
		results: [],
		retry: false,
	};

	const emit = (e: EngineEvent) => {
		for (const l of listeners) {
			try {
				l(e);
			} catch {
				// a listener's failure is not the engine's
			}
		}
	};

	/**
	 * Sends a copy of the row. A light one leaves out notes and commits (a long release can be 36 KB of them): progress
	 * goes out several times a second, and a check's start sends every row. Every view keeps the notes the row's earlier
	 * event carried.
	 */
	const emitApp = (a: AppState, light = false) => {
		// Every change of installed (a run, a restore, a go back) goes out here, so the icon key follows it in one place.
		const spec = specs.find((s) => s.key === a.key);

		if (spec) {
			a.iconKey = iconKey(spec, a.installed);
		}

		const app = { ...a, restorePoints: [...a.restorePoints], stages: [...a.stages] };

		if (light) {
			delete app.notes;
			delete app.commits;
		}

		emit({ type: "app", app });
	};

	const emitRun = () => emit({ type: "run", run: { ...run, results: [...run.results] } });
	/** Appends to history.jsonl and says so, so an open History shows a restore or a run's rows without a reopen. */

	const addHistory = (rows: Array<HistoryRow>) => {
		appendHistory(paths, rows);
		rows.forEach((r) => seenRows.add(rowId(r)));
		rememberUpdated(rows);
		emit({ type: "history" });
	};

	/** The token's hint and the notice address, masked, ride on every meta event so each view follows a change made elsewhere. */
	const emitMeta = () => {
		const hook = readWebhook(paths);
		emit({
			type: "meta",
			rate,
			checkedAt,
			settings: loadState(paths).settings,
			token: tokenNow(),
			webhook: hook === null ? null : maskAddress(hook),
		});
	};

	/** The history rows this engine wrote or read; follow takes any other as another process's, whatever the clock said. */
	let seenRows = new Set(readHistory(paths, 1000).map(rowId));

	const say = (key: string | null, text: string) => {
		const line: LogLine = { at: deps.now().toISOString(), key, text };
		// No event of its own: the window reads the line's time from the log event itself.
		const a = key ? apps.get(key) : undefined;

		if (a?.status === "working") {
			a.activeAt = line.at;
		}

		try {
			log?.write(line);
		} catch {
			// A full disk or a read-only log must not stop the run: the line still goes out as an event.
		}

		emit({ type: "log", line });
	};

	/** Claims the run lock: null once it is this process's, else why not (another run, a disk that takes no lock file). */
	function lockRefused(): string | null {
		try {
			return claimLock(paths, process.pid, deps.procRoot) ? null : REASON_BUSY;
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	}

	/** Whether the app a marker names may hold programs of two versions; false for one off the list or with no point. */
	async function mayBeMixed(m: Inflight, unpack?: Run): Promise<boolean> {
		const spec = specOf(m.key);

		if (!spec || !m.backupVersion) {
			return false;
		}

		return mixedWith(paths, m.key, m.backupVersion, m.files ?? installedFiles(spec, m.dest, paths.home), unpack);
	}

	/**
	 * Whether a marker is of an app in the list whose one file or folder is swapped in whole. Nothing is left to put
	 * back: the marker only keeps the note, which goes once a check has shown it.
	 */
	function onlyTells(m: Inflight): boolean {
		const spec = specOf(m.key);

		return (
			!m.tree &&
			spec !== undefined &&
			(!m.backupVersion ||
				spec.folder !== undefined ||
				(m.files ?? installedFiles(spec, m.dest, paths.home)).length < 2)
		);
	}

	/**
	 * Whether a folder app a marker names answers the point's version while its folder lacks what the point holds: a
	 * power cut left files without their content. Its note then stays, and Install puts the point back first, or the next
	 * update would save that folder over the only good copy. One that answers another version is a cut update's, or broken.
	 * ask: the program is asked its version, as the row may still say what was there before the cut run.
	 * A folder that is not there at all is a missing app, not a damaged one: its row keeps the last version it had.
	 */
	async function spoilt(m: Inflight, ask = false): Promise<boolean> {
		const spec = specOf(m.key);

		if (!spec?.folder || m.tree || !m.backupVersion || !existsSync(expandHome(spec.folder, paths.home))) {
			return false;
		}

		const probe = ask ? await probeInstalled(spec, kindCtx(m.key)).catch(() => null) : null;
		const installed = probe && "version" in probe ? probe.version : apps.get(m.key)?.installed;

		return (
			installed === m.backupVersion && spoiltFolder(paths, m.key, m.backupVersion, expandHome(spec.folder, paths.home))
		);
	}

	/** Puts the point back over a damaged folder. What came into the folder since is saved first, or nothing is put back. */
	async function repair(spec: AppSpec, version: string, m: Inflight): Promise<{ ok: boolean; detail?: string }> {
		try {
			await keepChanged(paths, m.key, version, expandHome(spec.folder ?? "", paths.home), kindCtx(m.key).log);
		} catch (error) {
			return { ok: false, detail: error instanceof Error ? error.message : String(error) };
		}

		return putPointBack(spec, version, m.settings === true);
	}

	/** Whether the marker on disk is of this app, updated by its own manager or its build's steps: it names no file. */
	function toolCut(key: string): boolean {
		const m = readInflight(paths);

		return m?.key === key && !m.dest;
	}

	/**
	 * After a check: the note of a marker that only tells has been on its app's row, or the check found the app not
	 * installed, so both go. A start that checks nothing (list, history) leaves them for the next one, and so does a check
	 * of other apps or one that kept the row back for want of a network.
	 */
	async function noteShown(list: Array<AppSpec>, kept: Set<string>): Promise<void> {
		const m = readInflight(paths);

		if (!m || !interrupted.has(m.key) || !onlyTells(m) || !list.some((s) => s.key === m.key)) {
			return;
		}

		const saved = listBackups(paths, m.key).some((p) => p.version === m.backupVersion);
		const folder = saved ? specOf(m.key)?.folder : undefined;

		// A folder that is away (its drive is not mounted) may come back damaged: without the note, the next update would
		// save that over the only good copy.
		if (folder && !existsSync(expandHome(folder, paths.home))) {
			return;
		}

		// A tool that is gone, or will not start, keeps its note until it is back.
		if ((toolCut(m.key) && apps.get(m.key)?.installed === null) || (await spoilt(m))) {
			return;
		}

		if ((!kept.has(m.key) || apps.has(m.key)) && lockRefused() === null) {
			// Another process may have run while the folder was compared: a marker it left is still to be shown.
			if (Bun.deepEquals(readInflight(paths), m)) {
				clearInflight(paths);
				interrupted.delete(m.key);
			}

			releaseLock(paths);
		}
	}

	/** Drops the marker of an app whose files are whole, and its note, from the row too when the row already says it. */
	function dropMarker(key: string): void {
		clearInflight(paths);
		const spec = specOf(key);
		const c = checked.get(key);

		if (interrupted.delete(key) && spec && c && apps.get(key)?.status === "problem") {
			const app = buildApp(spec, c, []);
			apps.set(key, app);
			emitApp(app);
		}
	}

	/**
	 * What a cut update's row says: what a person has to move away first, else the version to go back to, or no version
	 * when no restore point was taken.
	 */
	function cutNote(m: Inflight): string {
		return (
			waitNote(m) ??
			(m.backupVersion
				? MESSAGES.interruptedRestoreFromRow(m.backupVersion)
				: MESSAGES.interruptedCheckStarts(specs.find((s) => s.key === m.key)?.name ?? m.key))
		);
	}

	/**
	 * Notes the update a marker says was cut off, and clears what the swap of a file or folder left beside it. A built
	 * update's marker is only noted. Any other needs the run lock held: a live install's temps look the same.
	 */
	function takeLeftover(m: Inflight): void {
		const spec = specs.find((s) => s.key === m.key);
		interrupted.set(m.key, cutNote(m));

		// What a tool's manager or a build's own steps put in place is no file of Upkeep's.
		if (m.tree || !m.dest) {
			return;
		}

		// One temp per installed file: an archive with several programs writes one beside each. The marker names them,
		// so this holds after the app left the list; an older marker without them falls back to the table.
		// Only files beside dest: the marker is a file on disk, and recovery touches nothing anywhere else.
		const beside = m.files?.filter((f) => dirname(resolve(f)) === dirname(resolve(m.dest)));
		const files = beside?.length ? beside : spec ? installedFiles(spec, m.dest, paths.home) : [m.dest];
		// A folder app's folder is not beside dest: the table names it.
		const folder = spec?.folder ? [expandHome(spec.folder, paths.home)] : [];

		for (const f of new Set([m.dest, ...files, ...folder])) {
			try {
				// Cut between swapFolder's two renames: the old folder goes back, or the app would read as not installed.
				// With both there, what the person keeps in the old one moves over. Where the folder is a link, it is beside what the link leads to.
				if (folder.includes(f)) {
					settleSwap(f, paths, (l) => say(m.key, l));
					rmSync(`${folderAt(f)}.upkeep-new`, { recursive: true, force: true });
				}

				// A folder app's is a directory.
				rmSync(`${f}.upkeep-new`, { recursive: true, force: true });
			} catch {
				// A root-owned leftover (a sudo install) is not ours to delete; it stays, and the start goes on.
			}
		}
	}

	/**
	 * Before a check builds its rows: an update another process (the command line) left cut off while this one was open
	 * is noted as at a start. One still running holds the lock and is left alone. A note whose marker is gone was settled
	 * by another process and goes; what recover() put back here has no marker either and is still to be said.
	 */
	function followMarker(): void {
		const m = readInflight(paths);

		for (const key of interrupted.keys()) {
			if (key !== m?.key && !putBack.has(key)) {
				interrupted.delete(key);
			}
		}

		if (m && specOf(m.key) && !interrupted.has(m.key) && lockRefused() === null) {
			takeLeftover(m);
			releaseLock(paths);
		}
	}

	/** Before a check builds its rows: an interrupted app of several programs whose files are all of one version has no note. */
	async function dropWholeNote(): Promise<void> {
		const m = readInflight(paths);

		if (!m || m.tree || !specOf(m.key) || onlyTells(m) || !interrupted.has(m.key) || (await mayBeMixed(m))) {
			return;
		}

		if (lockRefused() === null) {
			dropMarker(m.key);
			releaseLock(paths);
		}
	}

	/** Says on the app's row what its put-back waits for, when it waits for a person. */
	function tellWaiting(key: string): void {
		const m = readInflight(paths);
		const note = m?.key === key ? waitNote(m) : null;

		if (note) {
			tellInterrupted(key, note);
		}
	}

	/** Says on the app's row, now and at the next check, that its update was cut off. */
	function tellInterrupted(key: string, sentence: string): void {
		interrupted.set(key, sentence);
		const app = apps.get(key);

		if (app) {
			app.status = "problem";
			app.detail = sentence;
			emitApp(app);
		}
	}

	/**
	 * Restores a point and flushes what it put in place, with what it throws (a full disk, a file that is gone) as its
	 * answer. settings: they go back too.
	 */
	async function putPointBack(
		spec: AppSpec,
		version: string,
		settings = true,
	): Promise<{ ok: boolean; detail?: string }> {
		const tell = (l: string) => say(spec.key, l);
		const slow = patient(spec.key);

		try {
			const config = settings ? spec.keep_with_restore : undefined;
			const r = await restoreBackup(paths, spec, version, slow, config, tell);

			if (r.ok) {
				await flushApp(spec, paths, slow, tell);
			}

			return r;
		} catch (error) {
			return { ok: false, detail: error instanceof Error ? error.message : String(error) };
		}
	}

	/**
	 * Asks a program just put back for its version, and one that ran into the time limit once more with a minute: a first
	 * start can be slow, and the first ask has read its files into memory by then.
	 */
	async function askPatiently<T>(
		key: string,
		ask: (ctx: KindCtx) => Promise<T>,
		late: (answer: T) => boolean,
	): Promise<T> {
		const ctx = kindCtx(key);
		const first = await ask(ctx);

		return late(first)
			? ask({
					...ctx,
					run: Object.assign<Run, Pick<Run, "start">>((a, o) => ctx.run(a, { ...o, timeoutMs: 60_000 }), {
						start: ctx.run.start,
					}),
				})
			: first;
	}

	/**
	 * What to say when the program of a point just put back gives no version, though it gave one when the point was
	 * taken; null when it answers. Null too where no answer proves nothing: a table with probe false, a point of
	 * unknown version, a package or a command app.
	 */
	function notStarting(spec: AppSpec, version: string, probe: ProbeResult): string | null {
		const asked = spec.probe !== false && !isPackage(spec.kind) && spec.kind !== "command";
		// A source build's point of unknown version has that word for its name.
		const known = version !== "unknown" && !readMeta(join(backupDir(paths, spec.key), version))?.unversioned;

		if ("version" in probe || !asked || !known) {
			return null;
		}

		if (probe.late) {
			return MESSAGES.restoredNoAnswer(version);
		}

		return MESSAGES.restoredNotStarting(version, probe.detail || MESSAGES.versionProbePrintedNothing());
	}

	/**
	 * Does what is written down after an install or a restore that already went through. A failure (a full disk) is
	 * logged, never thrown: it must not make the row say the app failed, nor end the run for the apps behind it.
	 */
	async function noted(key: string, work: () => object | void | Promise<void>): Promise<void> {
		try {
			await work();
		} catch (error) {
			say(key, `Could not save what follows the update: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Forgets one app's row and result and tells every view; nothing in state.json changes. */
	function dropRow(key: string): void {
		apps.delete(key);
		checked.delete(key);
		targets.delete(key);
		// Every way an app leaves (Remove, an import, a hand edit) drops its cached icon, so a key added back starts fresh.
		forgetIcon(key, paths);
		forgetRow(key);
		emit({ type: "removed", key });
	}

	/** Whether a run is going or about to; asked again after a wait, as one may have begun meanwhile. */
	const midRun = () => run.phase === "installing" || starting;

	/** Drops an app's saved row, the proof it was seen installed here: one put back under its key starts unseen. */
	function forgetRow(key: string): void {
		const { [key]: row, ...rest } = loadRows(paths);

		if (row) {
			keepRows(rest);
		}
	}

	/** Saves the rows. A cache that cannot be written only costs the next start its head start. */
	function keepRows(rows: Record<string, KnownRow>): void {
		try {
			saveRows(paths, rows);
		} catch {
			// nothing else depends on it
		}
	}

	/**
	 * Reads apps.toml and drops the row of every app no longer in it, so an app cut by an import, a hand edit or the
	 * command line leaves the window, browser tabs and tray at the next load. A file with any error keeps every row: a
	 * typo that hides a table, or the whole file, must not empty the window. What the owner chose for an app in
	 * state.json stays: only Remove (and import, for its own fields) forgets that.
	 */
	function loadSpecs(): Array<AppSpec> {
		const file = ensureManifest(paths, deps.seedManifest);
		const { apps: list, errors } = loadManifest(file);

		for (const e of errors) {
			say(null, `apps.toml: ${e}`);
		}

		specs = list;
		const listed = new Set(list.map((s) => s.key));

		for (const key of new Set([...apps.keys(), ...checked.keys()])) {
			if (errors.length === 0 && !listed.has(key)) {
				dropRow(key);
			}
		}

		return list;
	}

	loadSpecs();
	let catalogueApps: Array<AppSpec> | undefined;

	/**
	 * The catalogue's tables, read on first use and kept: it ships with the app and does not change while it runs, and
	 * reading it at start slowed the tray and every command line call that never adds an app. Its errors are logged then.
	 */
	const catalogue = (): Array<AppSpec> => {
		if (catalogueApps === undefined) {
			const read = deps.catalogueDir ? loadCatalogue(deps.catalogueDir) : { apps: [], errors: [] };

			for (const e of read.errors) {
				say(null, e);
			}

			catalogueApps = read.apps;
		}

		return catalogueApps;
	};

	sweepTrash(paths);

	// An install that never reached its verify: say so on that row once it is checked.
	const interrupted = new Map<string, string>();
	// The apps recover() put back whose note the next check still says.
	const putBack = new Set<string>();
	// Another process's install in progress is not a leftover.
	const leftover = lockHeld(paths, deps.procRoot) ? null : readInflight(paths);

	// A built update's marker is only reported here, so check and history stay read-only; recover() acts on it.
	if (leftover?.tree) {
		takeLeftover(leftover);
	} else if (leftover && lockRefused() === null) {
		takeLeftover(leftover);

		// An app in the list keeps its marker until a check has shown the note, or for recover() to compare its programs.
		if (!specs.some((s) => s.key === leftover.key)) {
			clearInflight(paths);
		}

		releaseLock(paths);
	}

	const specOf = (key: string) => specs.find((s) => s.key === key);

	/**
	 * Everything a notes span is read from besides the key: both versions, the pre-release switch and the app's table.
	 * A switch flipped, or a table changed under the same key (removed and added again, an import, a hand edit), never
	 * reuses the old span or its advice, by whichever path it changed.
	 */
	const spanId = (a: AppState): string =>
		JSON.stringify([a.installed, a.latest, a.prerelease === true, specOf(a.key) ?? null]);

	/**
	 * Asks the app's program for its version again and brings what an install trusts up to it: the command line, an app's
	 * own updater or a copy by hand may have changed it since the check, and a restore point named after the old version
	 * would hold the new one's files and replace the only good copy. A program there that gives no version is of an
	 * unknown one, as a check reads it, never still the old one; one that is gone, or could not be asked, stays as it was.
	 * during is asked after the wait, whether the row is still the caller's. False when an update pressed before has
	 * nothing left to do: the version is in already, or the app is no longer behind the release it was pressed for.
	 */
	async function readAgain(spec: AppSpec, during: (a: AppState) => boolean): Promise<boolean> {
		const { key } = spec;

		if (spec.kind === "manual" || spec.versionless) {
			return true;
		}

		const own = kindCtx(key, { probed: probeCache });
		// Nothing has changed yet, so Stop now need not wait for the answer. Before a run its signal is the last run's.
		const ctx = run.phase === "installing" ? { ...own, run: cuttableRun(own) } : own;

		const probe = await (
			spec.kind === "source" && spec.check
				? readInstalled(spec, ctx).then((r) => (r ? { version: r.installed } : null))
				: probeInstalled(spec, ctx)
		).catch(() => null);

		const installed = probe && "version" in probe ? probe.version : null;
		const was = checked.get(key);

		// A build is judged the way its check judges it: a commit hash is neither newer nor older than another.
		const built =
			spec.kind === "source" &&
			spec.check &&
			was?.target &&
			installed !== null &&
			installed !== apps.get(key)?.installed
				? await judgeBuilt(
						spec,
						{
							detail: was.detail === MESSAGES.divergedCommit() ? undefined : was.detail,
							notes: was.notes,
							releaseUrl: was.releaseUrl,
							publishedAt: was.publishedAt,
							size: was.size,
						},
						{ ...was.target, from: installed },
						ctx,
					)
				: null;

		const a = apps.get(key);
		const c = checked.get(key);
		let wanted = true;

		// The answer Stop now cut short says nothing about what is installed.
		if (run.stoppingNow || !a || !c || !during(a) || probe === null || ("state" in probe && probe.state === "absent")) {
			return true;
		}

		if (installed !== a.installed) {
			const status = installed === null || spec.commit ? c.status : isNewer(installed, c.latest) ? "ready" : "fresh";
			const now = built ?? { ...c, installed, status, target: c.target && { ...c.target, from: installed } };
			checked.set(key, now);
			a.installed = installed;
			a.commits = now.commits;
			a.ahead = now.ahead;
			a.restorePoints = listBackups(paths, key);
			const target = targets.get(key);

			if (target) {
				targets.set(key, { ...target, from: installed });
			}

			wanted = now.status === "ready";
		}

		return chosen.has(key) ? targets.get(key)?.version !== installed : wanted;
	}

	/**
	 * readAgain for the resting rows of keys, before an install picks from them, and a hold, pause or skip set meanwhile
	 * counts too. A picked version stays picked unless it is the one now in.
	 */
	async function reread(keys: Array<string>): Promise<void> {
		await Promise.all(
			[...new Set(keys)].map(async (key) => {
				const spec = specOf(key);
				const at = apps.get(key);

				if (!spec || !at || at.versionless || spec.kind === "manual" || !RESTING.has(at.status)) {
					return;
				}

				// A check, a run or a removal may have taken the row while the program answered.
				const wanted = await readAgain(spec, (a) => RESTING.has(a.status));

				if (!chosen.has(key) || !wanted) {
					refresh(key);
				}
			}),
		);
	}

	/**
	 * Writes a restore point of version for a command app: only its restore argv filled with that version and tag, so a
	 * point can be written for any version, not just the one installed. Nothing is copied; the argv installs it again.
	 */
	const commandPoint = (spec: AppSpec, restore: Array<string>, version: string, tag: string) =>
		takePoint(
			paths,
			spec,
			version,
			{ command: restore.map((a) => fill(a, { version, tag })), tag },
			deps.now().toISOString(),
			kindCtx(spec.key).log,
			patient(spec.key),
		);

	/**
	 * The target of one picked release, or the sentence why it cannot be installed: a row no check reached, an app whose
	 * releases cannot be listed, a tag with no file this table installs, the version already in, a release whose file
	 * changed since it was first seen (held until the person releases it), a repo name that answers as another repo.
	 */
	async function pickRelease(key: string, tag: string): Promise<{ target: Target } | { reason: string }> {
		const spec = specOf(key);
		const first = apps.get(key);

		if (!spec || !first || !checked.has(key) || !canList(spec)) {
			return { reason: MESSAGES.noApp(key) };
		}

		await reread([key]);
		token = await freshToken();
		const t = await versionTarget(spec, kindCtx(key), tag, first.installed);

		if (isFailure(t)) {
			return { reason: t.detail };
		}

		if (t.version === first.installed) {
			return { reason: REASON_NOTHING };
		}

		const state = loadState(paths);

		if (state.changed[key] === t.tag) {
			return { reason: MESSAGES.releaseChanged(t.tag) };
		}

		const swapped = state.swapped[key];

		return swapped === undefined ? { target: t } : { reason: MESSAGES.repoReplaced(swapped) };
	}

	/**
	 * Installs the picked releases as one usual run, each taking its own restore point; one older than the latest skips
	 * the latest once it is in. A summary on screen is dismissed first, since this is a new run and not its retry, and a
	 * check that dismissal starts is waited for. A row gone meanwhile is left out; when the run does not start, every
	 * row is put back as it was.
	 */
	async function startPicked(picks: Map<string, Target>): Promise<{ started: boolean; reason?: string }> {
		if (run.phase === "summary") {
			engine.dismissSummary();
			// The run that left the summary is over, so busy is that check when one started, else already settled.
			await busy;
		}

		const keys: Array<string> = [];

		for (const [key, t] of picks) {
			const a = apps.get(key);

			if (a && checked.has(key)) {
				chosen.add(key);
				targets.set(key, t);
				a.status = "ready";
				keys.push(key);
			}
		}

		if (keys.length === 0) {
			return { started: false, reason: MESSAGES.noApp([...picks.keys()].join(", ")) };
		}

		const r = await engine.install(keys);

		if (!r.started) {
			for (const key of keys) {
				const spec = specOf(key);
				const a = apps.get(key);
				const c = checked.get(key);
				chosen.delete(key);

				if (c?.target) {
					targets.set(key, c.target);
				} else {
					targets.delete(key);
				}

				if (spec && a && c) {
					Object.assign(a, resting(spec, c));
					emitApp(a);
				}
			}
		}

		return r;
	}

	/**
	 * One app's line in the plan to go back to before a run, or null when it is already at that version. A route to a
	 * release is checked with the forge now, by the tag its form gives for that version, so one whose file is gone, or
	 * whose tag is not found, says so here instead of failing in the run.
	 */
	async function goBackItem(key: string, name: string, version: string | null): Promise<GoBackItem | null> {
		const spec = specOf(key);
		const from = apps.get(key)?.installed ?? null;
		const base = { key, name: spec?.name ?? name, from, to: version, settingsStay: false };

		if (!spec) {
			return { ...base, route: "none", why: "gone" };
		}

		if (version === null) {
			return { ...base, route: "none", why: "new" };
		}

		if (from === version) {
			return null;
		}

		const r = routeOf(spec, version, apps.get(key)?.restorePoints ?? []);

		if (r.route !== "download") {
			return { ...base, ...r };
		}

		const t = await pickRelease(key, tagOf(checked.get(key)?.target, version));

		if ("reason" in t) {
			return { ...base, route: "none", why: "notListed", detail: t.reason };
		}

		return t.target.version === version
			? { ...base, ...r, tag: t.target.tag }
			: { ...base, route: "none", why: "notListed" };
	}

	// Apps whose target is a version the person picked, until that install is in or the summary is dismissed.
	const chosen = new Set<string>();
	// Apps whose pre-release switch changed while a check or run was under way: checked again once it is over.
	const stale = new Set<string>();
	// Apps a picked version went into, until the summary is dismissed: only they rest by the latest again, skipping it or not.
	const picked = new Set<string>();

	/** Whether a check, a run or its summary has the rows: Retry and Install there use the tables the run was made with. */
	const rowsOwned = () => run.phase !== "idle" || starting;

	/** Checks the apps whose switch changed during a check or run, once nothing is under way; a later change waits again. */
	function checkStale(): void {
		if (stale.size === 0 || run.phase !== "idle" || starting) {
			return;
		}

		const keys = [...stale];
		stale.clear();
		void engine.check(keys);
	}

	/**
	 * deps.run for a step of this app that says what it waits for: past WAIT_SAID_MS its log says so, and its row while the
	 * run works on it, until the step returns.
	 */
	const patient =
		(key: string): Run =>
		async (argv, opts) => {
			const line = opts?.waits;

			if (!line) {
				return deps.run(argv, opts);
			}

			const timer = setTimeout(() => {
				const a = apps.get(key);

				// Stop now has said it already.
				if (a?.waiting === line) {
					return;
				}

				say(key, line);

				if (a?.status === "working" && !a.waiting) {
					a.waiting = line;
					emitApp(a);
				}
			}, deps.waitSaidMs ?? WAIT_SAID_MS);

			try {
				return await deps.run(argv, opts);
			} finally {
				clearTimeout(timer);
				const a = apps.get(key);

				if (a?.waiting === line) {
					a.waiting = undefined;
					emitApp(a);
				}
			}
		};

	function kindCtx(key: string, overrides: Partial<KindCtx> = {}): KindCtx {
		const cancel = stopNow.signal;
		const start = deps.run.start;

		const cancellable: Run = async (argv, opts) => {
			const mine: InStep = { argv, cuttable: opts?.cuttable === true, waits: opts?.waits };
			inStep = mine;
			const a = apps.get(key);
			const working = a?.status === "working" ? a : undefined;

			if (working) {
				working.step = { at: deps.now().toISOString(), limitMs: opts?.timeoutMs ?? null };
				emitApp(working);
			}

			try {
				return await patient(key)(argv, {
					cancel,
					...opts,
					onStart: (pid) => {
						mine.pid = pid;
						opts?.onStart?.(pid);
					},
				});
			} finally {
				if (inStep === mine) {
					inStep = null;
				}

				if (working?.status === "working" && working.step) {
					working.step = undefined;

					// The step Stop now waited on has ended: the put-back that follows is not that wait.
					if (mine.waitedOn) {
						working.waiting = undefined;
					}

					emitApp(working);
				}
			}
		};

		return {
			paths,
			run: start ? Object.assign(cancellable, { start }) : cancellable,
			cancel,
			fetch: watchedFetch,
			token,
			settings: loadState(paths).settings,
			log: (text) => say(key, text),
			stage: (stage, pct) => {
				const a = apps.get(key);

				// A download reports every network chunk, thousands per file: the row goes out when its stage or percent
				// moves, and otherwise every STAGE_BEAT_MS to keep activeAt fresh for the quiet line (QUIET_MS, 2 minutes).
				const now = deps.now();

				if (
					a &&
					a.status === "working" &&
					(a.stage !== stage ||
						a.stagePct !== pct ||
						now.getTime() - (Date.parse(a.activeAt ?? "") || 0) >= STAGE_BEAT_MS)
				) {
					a.stage = stage;
					a.stagePct = pct;
					a.activeAt = now.toISOString();
					emitApp(a, true);
				}

				// The current app's own download has the line to itself; early downloads start once it moves on.
				if (key === run.currentKey) {
					ahead?.gate(stage !== "download");
				}
			},
			onRate: (r) => {
				rate = r;
			},
			api: deps.api,
			arch: deps.arch,
			procRoot: deps.procRoot,
			sysRoot: deps.sysRoot,
			now: deps.now,
			stallMs: deps.stallMs,
			retryMs: deps.retryMs,
			early: (onProgress) => ahead?.claim(key, onProgress, cancel) ?? Promise.resolve(null),
			...overrides,
		};
	}

	/** Kinds whose running process is watched for a restart; a command only gives advice. */
	const WATCHED = new Set(["appimage", "archive", "file", "deb", "rpm", "source"]);
	/** Apps whose Restart now is under way. */
	const restarting = new Set<string>();
	/** The run under way's queue, which addToRun appends to; null outside a run. */
	let runQueue: Array<AppSpec> | null = null;
	/** The run under way's early downloads; null outside a run. */
	let ahead: Ahead | null = null;
	/** A retry's first-pass order, which the order on screen keeps. */
	let runBase: Array<string> = [];

	/** The order the view shows: a retry's first pass as it was, then what this pass adds, in the order it runs. */
	const shownOrder = (queue: Array<AppSpec>) => [
		...runBase,
		...queue.flatMap((s) => (runBase.includes(s.key) ? [] : [s.key])),
	];

	/** When each app's old copy was last seen running, for the restart reminder it belongs to (restartNeeded). */
	const restartSeen = new Map<string, { at: string; t: number }>();

	/**
	 * Whether the app still runs a process from before its install. The entry goes once none does:
	 * the owner closed or restarted it.
	 */
	function restartNeeded(spec: AppSpec): boolean {
		const at = loadState(paths).restart[spec.key];

		if (!at) {
			return false;
		}

		// Every snapshot asks (the tray takes one per burst of events), and the answer scans all of /proc: a copy still
		// running is believed for RESTART_LOOK_MS, so closing it shows within that time.
		const seen = restartSeen.get(spec.key);
		const now = deps.now().getTime();

		if (seen?.at === at && now - seen.t < RESTART_LOOK_MS) {
			return true;
		}

		const dest = spec.dest ? expandHome(spec.dest, paths.home) : undefined;
		const started = earliestStart({ kind: spec.kind, dest, process: spec.process }, deps.procRoot);

		if (started !== null && started < Date.parse(at)) {
			restartSeen.set(spec.key, { at, t: now });

			return true;
		}

		restartSeen.delete(spec.key);

		updateState(paths, (s) => {
			delete s.restart[spec.key];
		});

		return false;
	}

	/** The row's restart flag at load: a running old copy, for an app whose restart is worth a prompt. */
	function restartFlag(spec: AppSpec): boolean {
		if (!restartWanted(spec)) {
			// A reminder saved before command-line tools stopped getting one: it is dropped, not shown.
			if (loadState(paths).restart[spec.key]) {
				updateState(paths, (s) => {
					delete s.restart[spec.key];
				});
			}

			return false;
		}

		if (WATCHED.has(spec.kind)) {
			return restartNeeded(spec);
		}

		return apps.get(spec.key)?.restartToApply ?? false;
	}

	/**
	 * Why a restore that puts settings back has to wait: the running app would write over them when it saves on quit. A
	 * served app is stopped first. Null when it may go on.
	 */
	function settingsInUse(spec: AppSpec, version: string): string | null {
		return !spec.serve?.length && pointPutsSettingsBack(spec, version) && runningNow(spec)
			? MESSAGES.closeBeforeSettingsRestore(spec.name)
			: null;
	}

	/** Whether restoring this point would put settings back: it saved some that the table still names. */
	function pointPutsSettingsBack(spec: AppSpec, version: string): boolean {
		const named = new Set((spec.keep_with_restore ?? []).map((c) => configPath(c, paths.home)));

		return (readMeta(join(backupDir(paths, spec.key), version))?.config ?? []).some((c) => named.has(c.path));
	}

	/**
	 * Whether the app has a live process, by dest or process name; false for an app with neither. procs is the listing
	 * a check or the start reads once for all its rows; without it /proc is read now.
	 */
	function runningNow(spec: AppSpec, procs?: Array<Proc>): boolean {
		if (!spec.dest && !spec.process) {
			return false;
		}

		const dest = spec.dest ? expandHome(spec.dest, paths.home) : undefined;

		return isRunning({ kind: spec.kind, dest, process: spec.process }, deps.procRoot, process.pid, procs);
	}

	/**
	 * The row's resting status and detail from its check result, the owner's skip and hold, and the wait in Settings. An
	 * offered release whose file changed since it was first seen, or whose repo's name now answers with another
	 * repository, is held too, with the reason as its detail, and releasing the hold lets it through. A hold (the
	 * person's or one of those) wins over a pause, and a pause or a skip over the wait; a manual app never waits and is
	 * never paused. A pause whose end has passed counts as none. A security fix skips the wait while Settings' "Except
	 * security fixes" is on, and nothing else. settles, paused and security are always present, undefined when not set,
	 * so Object.assign clears them.
	 */
	function resting(
		spec: AppSpec,
		c: Checked,
	): Pick<AppState, "status" | "held" | "skipped" | "detail" | "settles" | "paused" | "security"> {
		const state = loadState(paths);
		const security = fixOf(state, spec.key, c);
		const tag = c.target?.tag ?? c.tag;
		const changed = tag !== undefined && state.changed[spec.key] === tag;
		const swapped = state.swapped[spec.key];
		const held = state.hold[spec.key] === true || (c.status === "ready" && (changed || swapped !== undefined));
		const skip = state.skip[spec.key];

		const detail =
			c.status !== "ready"
				? c.detail
				: swapped !== undefined
					? MESSAGES.repoReplaced(swapped)
					: changed
						? MESSAGES.releaseChanged(tag)
						: c.detail;

		const until = state.pause[spec.key];

		// Shown on a Fresh row too, so pausing an app that is up to date still says until when.
		// A hold wins over a pause, so a held row never says Paused until.
		const paused =
			!held && spec.kind !== "manual" && until !== undefined && Date.parse(until) > deps.now().getTime()
				? until
				: undefined;

		// Nothing to hold, pause or fix while there is no file.
		if (c.status === "missing") {
			return { status: "missing", held: false, detail: c.detail };
		}

		const none = { settles: undefined, paused, security };

		// A release that cannot be installed (no file for this machine) can be skipped like any other. With no installed
		// version known, the trouble may be the copy itself, so a skip never hides that.
		if (c.status === "problem" && c.installed !== null && skip !== undefined && skip === c.latest) {
			return { status: "held", held, skipped: skip, detail, ...none };
		}

		if (c.status !== "ready") {
			return { status: c.status, held, detail, ...none };
		}

		if (held) {
			return { status: "held", held, skipped: skip, detail, ...none };
		}

		if (paused) {
			return { status: "held", held, skipped: skip, detail, ...none };
		}

		if (skip !== undefined && skip === c.latest) {
			return { status: "held", held, skipped: skip, detail, ...none };
		}

		// A manual app is run by the person, so it never waits: Install now anyway could not run it.
		if (spec.kind === "manual") {
			return { status: "manual", held, detail, ...none };
		}

		const skipsWait = security?.confirmed === true && state.settings.waitExceptSecurity;
		const settles = skipsWait ? undefined : settlesAt(c.publishedAt, state.settings.waitDays, deps.now());

		if (settles) {
			return { status: "held", held, detail, settles, paused, security };
		}

		return { status: "ready", held, detail, ...none };
	}

	/**
	 * Remembers the release file a check offered and marks the app changed when the same tag and file name now carry
	 * another hash of the same kind. A file added to the release later, a tag that moved on, a hash read another way
	 * (a digest after a sha512 sum) or a release the forge locks never fires. Only a row on offer is marked: an
	 * installed release has nothing left to hold.
	 */
	function noteRelease(key: string, c: Checked): void {
		const t = c.target;
		const a = t?.asset;
		const hash = a?.digest ?? (a?.sum ? `${a.sum.algo}:${a.sum.hex}` : null);

		if (!t || !a || !hash || t.locked) {
			return;
		}

		const was = loadState(paths).seen[key];

		if (was?.tag === t.tag && was.file === a.name && was.hash === hash) {
			return;
		}

		const sameKind = was?.hash.split(":")[0] === hash.split(":")[0];
		const swapped = c.status === "ready" && was?.tag === t.tag && was.file === a.name && sameKind;
		// A hold never waits: lost, the row would offer the file it is there to stop.
		const write = swapped ? updateState : updateStateSoon;
		write(paths, (s) => {
			if (s.changed[key] !== undefined && s.changed[key] !== t.tag) {
				delete s.changed[key];
			}

			if (swapped) {
				s.changed[key] = t.tag;
			}

			s.seen[key] = { tag: t.tag, file: a.name, hash };
		});
	}

	// What else keeps each app up to date, worked out once per check from the system's Flatpak and Snap lists.
	let alsoNotes = new Map<string, Array<string>>();
	// Other tools' menu entries by the program they start, read once per check rather than once per row.
	let owners = new Map<string, string>();

	function buildApp(spec: AppSpec, c: Checked, history: Array<HistoryRow>, procs?: Array<Proc>): AppState {
		const state = loadState(paths);
		const restorable = canRestore(spec);

		const app: AppState = {
			key: spec.key,
			name: spec.name,
			kind: spec.kind,
			repo: spec.repo,
			installed: c.installed,
			latest: c.latest,
			...resting(spec, c),
			size: c.size,
			notes: c.notes,
			releaseUrl: c.releaseUrl,
			publishedAt: c.publishedAt,
			commits: c.commits,
			ahead: c.ahead,
			running: runningNow(spec, procs),
			restartToApply: restartFlag(spec),
			restorePoints: restorable ? listBackups(paths, spec.key) : [],
			canRestore: restorable,
			startUntested: startsUntested(spec) || undefined,
			canRestart: Boolean(spec.restart?.length || spec.relaunch),
			closes: !spec.restart?.length && spec.relaunch === true,
			auto: state.auto[spec.key] ?? spec.auto ?? false,
			prerelease: canList(spec) ? (state.prerelease[spec.key] ?? spec.prerelease ?? false) : undefined,
			...menuOf(spec, state.menu),
			sudo: spec.sudo === true,
			versionless: spec.versionless === true,
			run: spec.run,
			note: spec.note,
			dest: spec.dest,
			iconKey: iconKey(spec, c.installed),
			also: alsoNotes.get(spec.key),
			watch: state.settings.watchUpdates ? watchOf(state.probation[spec.key], deps.now()) : undefined,
			stages: stageWeights(
				history,
				spec.key,
				spec.kind,
				restorable && spec.kind === "source"
					? BUILT_WEIGHTS
					: restorable && (isPackage(spec.kind) || spec.kind === "command")
						? POINT_WEIGHTS[spec.kind]
						: undefined,
			),
		};

		// A copy still running from the deleted file has no restart to offer, and a sign is about an update that is gone.
		if (c.status === "missing") {
			Object.assign(app, { running: false, restartToApply: false, watch: undefined, iconKey: null });
		}

		const note = interrupted.get(spec.key);

		if (note) {
			app.status = "problem";
			app.detail = note;

			// Said once, or at every check while the update is still neither finished nor undone.
			if (readInflight(paths)?.key !== spec.key) {
				interrupted.delete(spec.key);
				putBack.delete(spec.key);
			}
		}

		return app;
	}

	/**
	 * What a check says of an app this computer last saw installed whose file is gone; null when there is nothing to
	 * say. last is its saved result, and holds the version seen. Never for an app Upkeep may install the first time (its
	 * row is Ready), nor for a command, a build or a by-hand app: a tool not found there can be a PATH without its folder.
	 */
	function goneFrom(spec: AppSpec, last: Checked | undefined): Checked | null {
		if (!last?.installed || !spec.dest || spec.install_if_missing || !isGone(spec, paths.home)) {
			return null;
		}

		const folder = dirname(spec.dest);

		return {
			installed: last.installed,
			latest: null,
			status: "missing",
			detail: existsSync(expandHome(folder, paths.home))
				? MESSAGES.missingFile(spec.dest)
				: MESSAGES.missingFolder(folder),
		};
	}

	/** An AppImage row's menu switch; nothing for another kind. Reads the applications folder on every call. */
	function menuOf(spec: AppSpec, menu: Record<string, Array<string>>): Pick<AppState, "menu" | "menuDetail"> {
		if (spec.kind !== "appimage") {
			return {};
		}

		if (menu[spec.key]) {
			return { menu: "on" };
		}

		const other = foreignEntry(owners, destOf(spec, { paths }));

		return other ? { menu: "elsewhere", menuDetail: MESSAGES.menuElsewhere(other) } : { menu: "off" };
	}

	/**
	 * Writes the app's entry again from the AppImage now at dest, after an update or a restore, since a new version may
	 * change its name or icon. Files the new write did not produce again (an icon of another size) are deleted. A failed
	 * write keeps the old entry and only logs: the update itself went through. An AppImage no longer at dest has its
	 * entry removed, since it would start nothing.
	 */
	async function refreshMenu(spec: AppSpec): Promise<void> {
		const had = loadState(paths).menu[spec.key];

		if (!had || spec.kind !== "appimage") {
			return;
		}

		const ctx = { paths, run: deps.run };
		const dest = destOf(spec, { paths });

		// An entry that would start a file no longer there is worse than none.
		if (!existsSync(dest)) {
			await removeMenu(had, ctx);
			updateState(paths, (s) => {
				delete s.menu[spec.key];
			});
			say(spec.key, `Removed the menu entry: ${dest} is not there any more.`);

			return;
		}

		const r = await writeMenu(spec.key, dest, ctx);

		if ("problem" in r) {
			say(spec.key, r.problem);

			return;
		}

		await removeMenu(
			had.filter((f) => !r.files.includes(f)),
			ctx,
		);
		updateState(paths, (s) => {
			s.menu[spec.key] = r.files;
		});
	}

	function accept(spec: AppSpec, c: Checked | null, history: Array<HistoryRow>, procs: Array<Proc>): void {
		// A check holds the list it started with: an app removed or imported away meanwhile must not get its row back.
		if (!specs.some((s) => s.key === spec.key)) {
			return;
		}

		// Said to every view: the check's start showed the row as checking, and an open window would keep it that way.
		if (!c) {
			dropRow(spec.key);

			return;
		}

		// A skip clears itself once a version newer than the skipped one appears.
		const skip = loadState(paths).skip[spec.key];

		if (skip !== undefined && c.latest && isNewer(skip, c.latest)) {
			updateStateSoon(paths, (s) => {
				// Written at the check's end, so a newer skip set from the command line meanwhile stays.
				if (s.skip[spec.key] === skip) {
					delete s.skip[spec.key];
				}
			});
		}

		noteRelease(spec.key, c);
		// What later checks judge this app against is on disk before its row offers anything: the next check would take
		// whatever it finds then for the first sight. A write that fails ends the check, with the row as it was.
		flushState(paths);
		checked.set(spec.key, c);
		chosen.delete(spec.key);

		if (c.target) {
			targets.set(spec.key, c.target);
		} else {
			targets.delete(spec.key);
		}

		const app = buildApp(spec, c, history, procs);
		apps.set(spec.key, app);
		emitApp(app);
		armSettle();
	}

	/**
	 * Looks once per app and latest version for a security fix in a waiting update, and keeps the answer in the state,
	 * so a later check asks nothing for the same latest. An app with no update waiting asks nothing, and loses an old
	 * answer. The notes are the span's (one release list from the forge, revalidated with its cached etag), or the
	 * check's own notes for an app whose releases are not listed. Never throws: a failure only means no flag this time.
	 */
	async function lookFor(spec: AppSpec, c: Checked, ctx: KindCtx): Promise<void> {
		const { installed, latest } = c;

		try {
			const was = loadState(paths).security[spec.key];

			if (c.status !== "ready" || !installed || !latest || !isNewer(installed, latest)) {
				if (was) {
					updateStateSoon(paths, (s) => {
						delete s.security[spec.key];
					});
				}

				return;
			}

			// The notes and advisories run from installed to latest, so a new installed version (an in-between update,
			// a restore, an update done elsewhere) asks again even for the same latest.
			const same = was?.latest === latest && was.installed === installed;

			if (same && was.complete) {
				return;
			}

			// Read before the release list too: with the budget low, nothing more goes to GitHub and the look stays incomplete.
			const low = rate !== null && rate.remaining < SECURITY_RESERVE;

			// A low budget learns nothing new for a latest already looked at: keep that answer rather than lose its advisories.
			if (low && same) {
				return;
			}

			let notes = c.notes ? [c.notes] : [];
			let listed = !low || !canList(spec);

			if (canList(spec) && !low) {
				const list = await releasesOf(spec, async () => ctx);

				if (isFailure(list)) {
					listed = false;
				} else {
					notes = notesSpan(list, installed, latest, spec.prerelease === true).releases.map((r) => r.notes);
				}
			}

			const github = {
				cacheDir: join(paths.cache, "github"),
				token: ctx.token,
				fetch: ctx.fetch,
				onRate: ctx.onRate,
				api: ctx.api,
			};

			const r = await lookSecurity(spec, installed, latest, notes, { fetch: ctx.fetch, github: low ? null : github });
			const found = { latest, installed, fix: r.fix, complete: r.complete && listed };

			// A look that stays incomplete finds the same at every check: nothing to write.
			if (!Bun.deepEquals(was, found)) {
				updateStateSoon(paths, (s) => {
					s.security[spec.key] = found;
				});
			}
		} catch (error) {
			ctx.log(`Could not look for a security fix: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Installed versions the checks probed, for the life of the engine; see rememberedProbe. */
	const probeCache: ProbeCache = new Map();

	/** Whether the last check found the network down; see offline(). */
	let lastOffline = false;

	/** quietOffline keeps a row that found no network as it was before, and leaves it and the check time unsaved. */
	async function doCheck(keys?: Array<string>, quietOffline = false): Promise<void> {
		const list = loadSpecs().filter((s) => !keys || keys.includes(s.key));
		// A check reads every list afresh; what it reads (lookFor) is what the panes reuse after it.
		releaseMemory.clear();
		run = {
			...run,
			id: `${stamp(deps.now())}-check`,
			phase: "checking",
			index: 0,
			total: list.length,
			currentKey: null,
			retry: false,
		};
		log = openRunLog(paths, run.id ?? "check");
		emitRun();

		for (const s of list) {
			const a = apps.get(s.key);

			if (a) {
				a.status = "checking";
				emitApp(a, true);
			}
		}

		token = await freshToken(true);
		const history = readHistory(paths, 1000);
		// Read before any probe starts, so none of them can be in it.
		const procs = listProcs(deps.procRoot);
		const all = loadSpecs();
		followMarker();
		await dropWholeNote();
		// The notes are a nicety: a list that cannot be read leaves them out and never stops the check.
		const copies = await readCopies({ run: deps.run }).catch(() => ({ flatpaks: [], snaps: [] }));
		owners = entryOwners(paths);
		alsoNotes = new Map(
			all.map((s) => [s.key, alsoOf(s, all, copies, paths.home)] as const).filter(([, a]) => a.length > 0),
		);
		const fetchSlot = limiter(8);
		const probeSlot = limiter(4);
		const limitedFetch: FetchLike = (url, init) => fetchSlot(() => watchedFetch(url, init));

		// A mount keeps its process up while it reads, so it holds a place from start to unmount (Run.slot).
		const limitedRun: Run = Object.assign(
			(argv: Array<string>, opts?: RunOpts) => probeSlot(() => deps.run(argv, opts)),
			{
				start: deps.run.start,
				slot: <T>(fn: (run: Run) => Promise<T>) => probeSlot(() => fn(deps.run)),
			},
		);

		const done = () => {
			run.index += 1;
			emitRun();
		};

		const switches = loadState(paths).prerelease;
		const found = new Map<string, Checked | null>();
		const kept = new Set<string>();

		// Every app answers before the check ends, even when one of them cannot be saved: once it is over an install may
		// start, and an answer that came later would replace the row under it.
		const answers = await Promise.allSettled(
			list.map(async (spec) => {
				const before = checked.get(spec.key);
				let c: Checked | null;

				try {
					const ctx = kindCtx(spec.key, { fetch: limitedFetch, run: limitedRun, probed: probeCache });
					const eff = effective(spec, switches);
					c = await checkOne(eff, ctx);

					// Cut while the old copy was taken away: without its row nothing says so, and its restore point is out of reach.
					if (!c && interrupted.has(spec.key) && toolCut(spec.key)) {
						c = { installed: null, latest: null, status: "problem" };
					}

					if (c && !c.offline) {
						await guardRepo(
							spec,
							c.status === "ready",
							paths,
							{
								cacheDir: join(paths.cache, "github"),
								token: ctx.token,
								fetch: ctx.fetch,
								onRate: ctx.onRate,
								api: ctx.api,
							},
							ctx.log,
						);
					}

					if (c && !c.offline) {
						await lookFor(eff, c, ctx);
					}
				} catch (error) {
					c = {
						installed: null,
						latest: null,
						status: "problem",
						detail: error instanceof Error ? error.message : String(error),
					};
				}

				// The saved row is read now: another process (the command line) may have seen the app since this one started.
				c ??= goneFrom(spec, loadRows(paths)[spec.key] ?? before);
				found.set(spec.key, c);

				// A row with nothing before it (a first start, an app just added) stays out of the list until a check gets through.
				// A folder that cannot be read says nothing about the app either, so what was known of it stands.
				if ((quietOffline && c?.offline) || (c === null && before && fileAt(spec, paths.home) === "unread")) {
					kept.add(spec.key);

					if (before) {
						accept(spec, before, history, procs);
					}
				} else {
					accept(spec, c, history, procs);
				}

				// An app found not installed has no row, so it leaves the count too: "Checking N of M" ends at the rows shown.
				if (c === null && !apps.has(spec.key)) {
					run.total -= 1;
					emitRun();
				} else {
					done();
				}
			}),
		);

		const failed = answers.find((r) => r.status === "rejected");

		if (failed) {
			throw failed.reason;
		}

		await noteShown(list, kept);
		await watchApps(list);
		lastOffline = offlineIn(list, found);
		const at = deps.now().toISOString();

		if (quietOffline && lastOffline) {
			say(null, "No network yet: the rows keep what the last check found");
		} else {
			checkedAt = at;
		}

		// A row that answered is stamped now even when the check found no network; a kept row keeps its own stamp.
		rememberRows(
			list.filter((s) => !kept.has(s.key)),
			at,
		);

		try {
			flushState(paths);
		} catch (error) {
			say(null, `Could not save what the check learned: ${error instanceof Error ? error.message : String(error)}`);
		}

		log?.close();
		log = null;
		run = { ...run, id: null, phase: "idle", index: run.total, currentKey: null };
		emitRun();
		emitMeta();
	}

	/**
	 * Looks once at each app in list that is on probation: one journal read for every app's crashes, then each app's
	 * units and health address (probation.look). Nothing is read while Settings' Watch updated apps is off or no app
	 * in list is on probation, and a record that already has a sign is not read again. A probation past its three days
	 * ends here, sign or not, setting on or off, and its row's sign comes down. A sign that is new is logged and shown
	 * on the row.
	 */
	async function watchApps(list: Array<AppSpec>): Promise<void> {
		const state = loadState(paths);
		const now = deps.now();

		const on = list.flatMap((s) => {
			const p = state.probation[s.key];

			// An app whose file is gone is not watched: nothing of it runs, and its quiet row carries no sign.
			return p && apps.get(s.key)?.status !== "missing" ? [{ spec: s, p }] : [];
		});

		const over = on.flatMap(({ spec, p }) => (expired(p, now) ? [spec.key] : []));

		if (over.length > 0) {
			updateState(paths, (s) => {
				for (const key of over) {
					delete s.probation[key];
				}
			});
		}

		for (const key of over) {
			const a = apps.get(key);

			if (a?.watch) {
				a.watch = undefined;
				emitApp(a);
			}
		}

		if (!state.settings.watchUpdates) {
			return;
		}

		// A record with a sign is not read again: the sign stays as it is until the person answers or the days run out.
		const live = on.filter(({ p }) => !expired(p, now) && !p.sign);

		if (live.length === 0) {
			return;
		}

		// Back as far before the oldest update as it is ago, so each app's before and after spans are both read.
		const oldest = Math.min(...live.map(({ p }) => Date.parse(p.at)));
		const crashes = await readCrashes(deps.run, oldest - (now.getTime() - oldest));

		const seen = await Promise.all(
			live.map(async ({ spec, p }) => ({
				spec,
				was: p,
				p: await lookProbation(spec, p, crashes, { run: deps.run, fetch: deps.fetch, paths, now }),
			})),
		);

		updateState(paths, (s) => {
			// A record replaced meanwhile (an update from the command line) is not written over.
			for (const { spec, p } of seen) {
				if (s.probation[spec.key]?.at === p.at) {
					s.probation[spec.key] = p;
				}
			}
		});

		for (const { spec, was, p } of seen) {
			if (p.sign && !was.sign) {
				say(spec.key, `Watching ${spec.name}: ${p.sign} sign since ${p.to ?? "the update"}`);
			}

			const a = apps.get(spec.key);
			const w = watchOf(p, now);

			if (a && JSON.stringify(a.watch) !== JSON.stringify(w)) {
				a.watch = w;
				emitApp(a);
			}
		}
	}

	/** Ends an app's probation in state and takes its row's sign down. */
	function endProbation(key: string): void {
		updateState(paths, (s) => {
			delete s.probation[key];
		});
		const a = apps.get(key);

		if (a?.watch) {
			a.watch = undefined;
			emitApp(a);
		}
	}

	/**
	 * Starts an app's probation after an update went through, with its units' restart counts and failed states read
	 * now as the baseline. A new update always drops the record of the one before, whose versions it no longer
	 * describes; a new record is kept only while Watch updated apps is on, and nothing is read while it is off. An app
	 * with no version (Claude Code's plugins) is never watched.
	 */
	async function startProbation(spec: AppSpec, from: string | null, to: string | null): Promise<void> {
		const watching = !spec.versionless && loadState(paths).settings.watchUpdates;
		const base = watching ? await restartBaseline(deps.run, spec) : null;
		updateState(paths, (s) => {
			if (base) {
				s.probation[spec.key] = { at: deps.now().toISOString(), from, to, ...base, misses: 0 };
			} else {
				delete s.probation[spec.key];
			}
		});
	}

	function finishApp(app: AppState, o: Omit<Outcome, "stages">): void {
		app.status = o.result;
		app.installed = o.installed;
		app.detail = o.detail;
		app.checked = o.checked;
		app.restartToApply = o.result === "done" && o.restartToApply;
		app.stage = undefined;
		app.stagePct = undefined;
		app.activeAt = undefined;
		app.step = undefined;
		app.waiting = undefined;
		app.downloaded = undefined;
		app.restorePoints = app.canRestore ? listBackups(paths, app.key) : [];
		emitApp(app);
	}

	async function installOne(spec: AppSpec): Promise<Outcome> {
		const target = targets.get(spec.key);

		if (!target) {
			throw new Error(MESSAGES.noUpdateToInstall(spec.name));
		}

		const ctx = kindCtx(spec.key);

		switch (spec.kind) {
			case "source":
				return installSource(spec, target, ctx);
			case "command":
				return installCommand(spec, target, ctx);
			case "claude-plugins":
				return installClaudePlugins(ctx);
			case "manual":
				throw new Error(MESSAGES.cannotInstallHere(spec.name));
			default:
				return installRelease(spec, target, ctx);
		}
	}

	/**
	 * Takes an app out of the run at its turn, with nothing done and nothing said to have failed: its row rests again. It
	 * leaves the run's shown order too, since power-after-run takes an app there without a result for one never started.
	 */
	function leaveOut(spec: AppSpec): void {
		const app = apps.get(spec.key);
		const target = checked.get(spec.key)?.target;

		if (chosen.delete(spec.key) && target) {
			targets.set(spec.key, target);
		}

		if (app) {
			Object.assign(app, {
				stage: undefined,
				stagePct: undefined,
				activeAt: undefined,
				step: undefined,
				waiting: undefined,
			});
		}

		backToReady([spec]);
		run = { ...run, queue: run.queue?.filter((k) => k !== spec.key) };
	}

	function backToReady(rest: Array<AppSpec>): void {
		for (const s of rest) {
			const a = apps.get(s.key);
			const c = checked.get(s.key);

			if (a && c) {
				Object.assign(a, resting(s, c), { downloaded: undefined });
				emitApp(a);
			}
		}
	}

	/**
	 * After a check that threw partway (a full disk under state.json, say): each row it left on "checking" goes back
	 * to its last result, so no row spins until the next check. Every row has one; a row whose table can no longer be
	 * read shows the problem instead.
	 */
	function unstick(why: string): void {
		let listed: Array<AppSpec> = [];

		try {
			listed = loadSpecs();
		} catch {
			// An unreadable list: every stuck row shows the problem instead.
		}

		for (const a of apps.values()) {
			if (a.status !== "checking") {
				continue;
			}

			const s = listed.find((x) => x.key === a.key);
			const c = checked.get(a.key);
			Object.assign(a, s && c ? resting(s, c) : { status: "problem", detail: why });
			emitApp(a);
		}
	}

	/** Hands the apps still waiting behind the current one, in run order, to the early downloads. */
	function planAhead(): void {
		const queue = runQueue;

		if (!ahead || !queue) {
			return;
		}

		const at = queue.findIndex((s) => s.key === run.currentKey);
		ahead.plan(
			queue.slice(at + 1).flatMap((s) => {
				const target = targets.get(s.key);
				const asset = target?.asset;

				// A build its turn will refuse by name (a CUDA or ROCm build this machine cannot run) is not fetched ahead.
				const refused = (name: string) =>
					gpuMismatch(
						{ name: s.name, version: target?.version ?? "" },
						{ ...kindCtx(s.key), log: () => {} },
						{ name },
					) !== null;

				return canFetchEarly(s, asset) && !refused(asset.name)
					? [{ key: s.key, asset, file: dlPath(paths, s.key, asset.name) }]
					: [];
			}),
		);
	}

	/** Marks a waiting row whose file came down ahead of its turn. A row no longer waiting (Stop) shows nothing. */
	function fetchedAhead(key: string): void {
		const a = apps.get(key);

		if (a?.status !== "queued" || run.stopping) {
			return;
		}

		a.downloaded = true;
		say(key, "Downloaded ahead of its turn.");
		emitApp(a);
	}

	/**
	 * Adds ready apps to the run under way, as a download manager does: each goes after the apps already waiting. An
	 * app already in the run is left where it is. Refused once Stop after current is pending, since the run is about
	 * to end. Nothing is waited for between the press and the queue, so no Stop can come between them: a hold or pause
	 * from the command line is read from the state file here, and the app's version at its own turn.
	 */
	function addToRun(keys: Array<string>, now = false): Requests["install"]["response"] {
		const queue = runQueue;

		if (!queue) {
			return { started: false, reason: REASON_BUSY };
		}

		if (run.stopping) {
			return { started: false, reason: REASON_STOPPING };
		}

		const wanted = new Set(keys);

		// A picked version stays picked, whatever holds the newest one.
		for (const key of wanted) {
			if (!chosen.has(key)) {
				refresh(key);
			}
		}

		const inRun = new Set(queue.map((s) => s.key));
		const add = specs.filter((s) => wanted.has(s.key) && !inRun.has(s.key) && takesRow(apps.get(s.key), now));

		if (add.length === 0) {
			return { started: false, reason: REASON_NOTHING };
		}

		queue.push(...add);

		for (const s of add) {
			const a = apps.get(s.key);

			if (a) {
				a.status = "queued";
				a.settles = undefined;
				// A note from the check or a last try is about the row at rest; an app that never starts must not keep it.
				a.detail = undefined;
				a.restartToApply = false;
				emitApp(a);
			}
		}

		say(null, `Added ${add.map((s) => s.name).join(", ")} to the run`);
		// Added to the order shown, not worked out again from the queue: an app left out at its turn stays out.
		const shown = run.queue ?? [];
		run = { ...run, total: queue.length, queue: [...new Set([...shown, ...add.map((s) => s.key)])] };
		emitRun();
		planAhead();

		return { started: true };
	}

	/** The body of install() once its phase checks passed; install() holds `starting` around it. */
	async function startInstall(
		this: Engine,
		keys: Array<string>,
		now: boolean,
		auto: boolean,
	): Promise<{ started: boolean; reason?: string }> {
		// A run would write its own marker over the one a failed recovery kept.
		const stuck = (await this.recover(!auto)).find((r) => !r.ok);

		if (stuck) {
			// An automatic run does not put a release app back, so it does not say that it tried.
			const waits = auto && !readInflight(paths)?.tree;

			return {
				started: false,
				reason: waits
					? `${stuck.name}: ${MESSAGES.interruptedRestoreFromRow(stuck.version ?? "")}`
					: REASON_UNRECOVERED,
			};
		}

		// Retry from the summary: the failed apps go back to ready, which is what gets picked below.
		// What the first pass updated stays on screen and in the count, so the summary reads as one run.
		const retry = run.phase === "summary";
		const carried = retry ? run.results.filter((r) => r.result === "updated") : [];

		// A failed row goes back through the release wait; its retry still takes it, as Install now anyway did.
		const failed = new Set(
			[...apps.values()].flatMap((a) =>
				a.status === "failed" || a.status === "rolled_back" || a.status === "stopped" ? [a.key] : [],
			),
		);

		if (run.phase === "summary") {
			resetFailed();
		}

		await reread(keys);
		const wanted = new Set(keys);

		const pick = specs.filter((s) => {
			const a = apps.get(s.key);

			if (!wanted.has(s.key) || !a) {
				return false;
			}

			// Its row still shows what was known before; nobody is there to read why it would fail.
			if (auto && fileAt(s, paths.home) === "unread") {
				return false;
			}

			if (takesRow(a, now || (retry && failed.has(s.key)))) {
				return true;
			}

			return a.versionless && (!auto || versionlessFree(a));
		});

		const queue = [...pick];

		if (queue.length === 0) {
			return { started: false, reason: REASON_NOTHING };
		}

		const refused = lockRefused();

		if (refused !== null) {
			return { started: false, reason: refused };
		}

		runQueue = queue;
		stopNow = new AbortController();
		// A retry keeps the first pass's order on screen, so the rows it shows do not move.
		runBase = retry ? (run.queue ?? []) : [];

		try {
			dropTree(join(paths.cache, "dl"), paths);
			const id = stamp(deps.now());
			log = openRunLog(paths, id);
			run = {
				id,
				phase: "installing",
				index: 0,
				total: queue.length,
				currentKey: null,
				stopping: false,
				results: carried,
				retry,
				queue: shownOrder(queue),
			};

			for (const s of queue) {
				const a = apps.get(s.key);

				if (a) {
					a.status = "queued";
					a.settles = undefined;
					// A note from the check or a last try is about the row at rest; an app that never starts must not keep it.
					a.detail = undefined;
					a.restartToApply = false;
					emitApp(a);
				}
			}

			emitRun();
			token = await freshToken();
		} catch (error) {
			// Nothing ran yet: put the rows back and give the lock up.
			log?.close();
			log = null;
			backToReady(queue);
			releaseLock(paths);
			runQueue = null;
			run = { ...run, phase: "idle", currentKey: null, stopping: false };
			emitRun();

			return { started: false, reason: error instanceof Error ? error.message : String(error) };
		}

		const early = createAhead({
			dir: join(paths.cache, "dl"),
			fetch: watchedFetch,
			token,
			stallMs: deps.stallMs,
			retryMs: deps.retryMs,
			freeBytes: deps.freeBytes,
			onReady: fetchedAhead,
			log: say,
		});

		ahead = early;

		// The lock is taken inside the run, so busy covers it, and let go however the run ends: done, stopped or thrown.
		const attempt = (async () => {
			const release = await sleepHeld();

			try {
				await doRun(queue);
			} finally {
				await release?.().catch(() => undefined);
			}
		})().catch((cause: unknown) => {
			const reason = cause instanceof Error ? cause.message : String(cause);
			say(null, `Run failed: ${reason}`);

			try {
				log?.close();
			} catch {
				// the log is already broken
			}

			log = null;

			for (const s of queue) {
				const a = apps.get(s.key);

				if (a && (a.status === "queued" || a.status === "working")) {
					finishApp(a, {
						result: "failed",
						installed: a.installed,
						detail: MESSAGES.runStopped(reason),
						restartToApply: false,
					});
				}
			}

			run = { ...run, phase: "summary", currentKey: null, stopping: false, stoppingNow: false };
			emitRun();
		});

		const p = (async () => {
			try {
				await attempt;
			} finally {
				// What came down ahead and was never used goes before the lock does; the lock goes even if that fails.
				try {
					await early.cancel();
				} finally {
					if (ahead === early) {
						ahead = null;
					}

					runQueue = null;
					releaseLock(paths);
				}
			}
		})();

		busy = p;

		return { started: true };
	}

	/** Whether the lock tool answered, asked once per engine; null until the first run asks. */
	let lockable: Promise<boolean> | null = null;
	/** Said once per engine: a machine without the lock tool runs every install without the lock. */
	let noLockSaid = false;

	/**
	 * Takes the sleep lock for a run; null, and one log line the first time, where there is none to take. A lock that
	 * cannot be started (its output file cannot be written) is skipped with a line: the run goes on without it.
	 */
	async function sleepHeld(): Promise<(() => Promise<void>) | null> {
		const power = deps.power;

		if (!power) {
			return null;
		}

		lockable ??= canHoldSleep(power).catch(() => false);

		if (!(await lockable)) {
			if (!noLockSaid) {
				say(null, LOCK_LINES.missing);
			}

			noLockSaid = true;

			return null;
		}

		try {
			const release = await holdSleep(power, process.pid, "Installing updates", deps.lockConfirmMs);

			if (release) {
				say(null, LOCK_LINES.held);
			}

			return release;
		} catch (error) {
			say(null, LOCK_LINES.failed(error instanceof Error ? error.message : String(error)));

			return null;
		}
	}

	/**
	 * Runs the queue, then ends the run: the history of every app that finished is appended in a finally, so a stopped
	 * run or one that throws still records them; the log closes and the run moves to summary with stopping and
	 * stoppingNow cleared. A throw skips the summary here; startInstall's catch fails the open rows instead.
	 */
	async function doRun(queue: Array<AppSpec>): Promise<void> {
		const history: Array<HistoryRow> = [];

		// In a finally: a run that throws or is stopped still records the apps it finished.
		try {
			await eachApp(queue, history);
		} finally {
			addHistory(run.retry ? history.map((h) => ({ ...h, retry: true })) : history);
		}

		say(null, `Run finished: ${run.results.filter((r) => r.result === "updated").length} updated`);
		log?.close();
		log = null;
		pruneLogs(paths, 50);
		run = { ...run, phase: "summary", currentKey: null, stopping: false, stoppingNow: false };
		emitRun();
	}

	/** The run's loop, one app at a time; each finished app's row goes into history as it ends. */
	async function eachApp(queue: Array<AppSpec>, history: Array<HistoryRow>): Promise<void> {
		for (const [i, spec] of queue.entries()) {
			if (run.stopping) {
				backToReady(queue.slice(i));
				break;
			}

			const app = apps.get(spec.key);

			if (!app) {
				continue;
			}

			const cut = readInflight(paths);
			app.status = "working";
			app.stage = app.stages[0]?.id;
			app.stagePct = 0;
			app.activeAt = deps.now().toISOString();
			run = { ...run, index: i + 1, currentKey: spec.key };
			emitRun();
			emitApp(app);
			// The gate first: still open from the app before, it would let the plan start downloads beside this app's own.
			ahead?.gate(app.stage !== "download");
			planAhead();
			const started = Date.now();

			// The apps before this one took their time, so the version read when Install was pressed may be long gone.
			// oxlint-disable-next-line no-await-in-loop -- read at this app's own turn
			if (!(await readAgain(spec, (a) => a === app))) {
				say(
					spec.key,
					`${spec.name} changed since Install was pressed and is at ${app.installed ?? "another version"}: left out.`,
				);
				leaveOut(spec);
				continue;
			}

			const from = app.installed;
			const to = targets.get(spec.key)?.version ?? app.latest;
			say(spec.key, `Updating ${spec.name}${from ? ` from ${from}` : ""}${to ? ` to ${to}` : ""}`);
			let outcome: Outcome;

			try {
				// oxlint-disable-next-line no-await-in-loop -- one app at a time is the point of the queue
				outcome = await installOne(spec);
			} catch (error) {
				outcome = {
					result: "failed",
					installed: from,
					detail: error instanceof Error ? error.message : String(error),
					restartToApply: false,
					stages: {},
				};
			}

			// A command-line tool's running copy needs no restart: the row is updated, and when a running copy was seen
			// (a watched kind) it says the old copy runs on. A self-updating tool's note already says so in its pane.
			if (outcome.result === "done" && outcome.restartToApply && !restartWanted(spec)) {
				outcome = {
					...outcome,
					restartToApply: false,
					detail: outcome.detail ?? (WATCHED.has(spec.kind) ? MESSAGES.oldCopyRuns(spec.name) : undefined),
				};
			}

			// A new version starts a new probation: the old one's sign was about the version just replaced.
			if (outcome.result === "done") {
				app.watch = undefined;
			}

			finishApp(app, outcome);

			if (outcome.result === "done") {
				// oxlint-disable-next-line no-await-in-loop -- the baseline is read right after this app's own install
				await noted(spec.key, () => startProbation(spec, from, outcome.installed));
			}

			if (outcome.result === "done" && chosen.delete(spec.key)) {
				picked.add(spec.key);
				// oxlint-disable-next-line no-await-in-loop -- the skip belongs to this app's own install
				await noted(spec.key, () => skipIfBehind(spec, app, from));
			}

			// After Stop now nothing more is started, the entry's refresh included: the old entry still starts dest.
			if (outcome.result === "done" && !run.stoppingNow) {
				// oxlint-disable-next-line no-await-in-loop -- the entry follows its own app's install, before the next starts
				await noted(spec.key, () => refreshMenu(spec));
			}

			if (outcome.result === "done" && outcome.restartToApply && WATCHED.has(spec.kind)) {
				const at = deps.now().toISOString();
				// oxlint-disable-next-line no-await-in-loop -- the reminder belongs to this app's own install
				await noted(spec.key, () =>
					updateState(paths, (s) => {
						s.restart[spec.key] = at;
					}),
				);
			}

			say(spec.key, outcome.detail ? `${outcome.result}: ${outcome.detail}` : outcome.result);

			const result: RunResult = {
				key: spec.key,
				name: spec.name,
				from,
				to: outcome.result === "done" ? outcome.installed : to,
				result: resultOf(outcome.result),
				detail: outcome.detail,
				ms: Date.now() - started,
				checked: outcome.checked,
			};

			run.results.push(result);

			// An install that went through leaves nothing interrupted to report at the next check.
			if (outcome.result === "done") {
				interrupted.delete(spec.key);
			}

			history.push({ ...result, runId: run.id ?? "", at: deps.now().toISOString(), stages: outcome.stages });
			emitRun();
			// A marker this app kept is the only record of what could not be put back; the next app would erase it.
			const left = readInflight(paths);

			// Another app's note is still to be shown: this one's own marker was written over it.
			if (cut && cut.key !== spec.key && !left) {
				writeInflight(paths, cut);
			}

			if (left?.key === spec.key && !left.tree) {
				interrupted.set(spec.key, cutNote(left));
			}

			tellWaiting(spec.key);

			if (left?.key === spec.key && !onlyTells(left)) {
				if (i + 1 < queue.length) {
					say(null, REASON_UNRECOVERED);
				}

				backToReady(queue.slice(i + 1));
				break;
			}
		}

		// The loop is over: an app added from here on would never run, so the run takes no more.
		runQueue = null;
	}

	let restoring: Promise<void> | null = null;
	const restores = new Set<ReturnType<Engine["restore"]>>();

	const engine: Engine = {
		snapshot() {
			const waiting = loadState(paths).restart;

			for (const a of apps.values()) {
				const spec = specOf(a.key);

				if (spec && WATCHED.has(spec.kind) && (waiting[a.key] || a.restartToApply)) {
					a.restartToApply = restartWanted(spec) && restartNeeded(spec);
				}
			}

			const order = new Map(specs.map((s, i) => [s.key, i]));
			const list = [...apps.values()].toSorted((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));

			return {
				apps: structuredClone(list),
				run: { ...run, results: [...run.results] },
				settings: loadState(paths).settings,
				rate,
				checkedAt,
				version: deps.version ?? "0.1.0",
			};
		},
		subscribe(listener) {
			listeners.add(listener);

			return () => listeners.delete(listener);
		},
		check(keys, opts) {
			if (run.phase === "installing" || run.phase === "checking" || starting) {
				return busy;
			}

			const p = doCheck(keys, opts?.quietOffline)
				.catch((cause: unknown) => {
					const why = cause instanceof Error ? cause.message : String(cause);
					say(null, `Check failed: ${why}`);
					unstick(why);
					log?.close();
					log = null;
					run = { ...run, phase: "idle", currentKey: null };
					emitRun();
					emitMeta();
				})
				.then(checkStale);

			busy = p;

			return p;
		},
		async install(keys, now = false, auto = false) {
			if (run.phase === "installing" && runQueue) {
				return addToRun(keys, now);
			}

			if (run.phase === "checking") {
				return { started: false, reason: REASON_CHECKING };
			}

			if (run.phase === "installing" || starting) {
				return { started: false, reason: REASON_BUSY };
			}

			// Between here and the run's own "installing", recover() may wait on disk: a check started in that gap
			// (pressed, or the schedule's) would run beside the install, so check() refuses while this is set.
			starting = true;

			try {
				return await startInstall.call(this, keys, now, auto);
			} finally {
				starting = false;
			}
		},

		stopAfterCurrent() {
			if (run.phase !== "installing") {
				return;
			}

			run = { ...run, stopping: true };
			// The apps behind the current one will not run: their early downloads stop and their files go.
			void ahead?.cancel();

			for (const a of apps.values()) {
				if (a.downloaded) {
					a.downloaded = undefined;
					emitApp(a);
				}
			}

			emitRun();
		},
		offline: () => lastOffline,
		async follow() {
			if (rowsOwned()) {
				return false;
			}

			// A file with an error, half made or cut by hand, changes nothing here; a check says what is wrong with it.
			const list = join(paths.config, "apps.toml");

			if (!stateReadable(paths) || !existsSync(list) || loadManifest(list).errors.length > 0) {
				return true;
			}

			const history = readHistory(paths, 1000);
			const theirs = new Set(history.filter((h) => !seenRows.has(rowId(h))).map((h) => h.key));

			// An install, restore or go back made elsewhere: what is in now is asked of the program itself. A row not at rest
			// (an interrupted update) is checked instead, as only a check settles it.
			if (theirs.size > 0) {
				seenRows = new Set(history.map(rowId));
				emit({ type: "history" });
				await reread([...theirs]);

				if (rowsOwned()) {
					return false;
				}
			}

			// No wait from here to checkStale: an Install in between would put a new table's app in from the old release.
			const tables = new Map(specs.map((s) => [s.key, s]));
			const rows = loadRows(paths);

			// Checked, never installed: a new or changed table, and an app another process's later check found something else
			// for (its saved row carries no target, so the row alone could not be installed).
			for (const s of loadSpecs()) {
				const row = rows[s.key];
				const later = row && row.checkedAt > (checkedAt ?? "") && row.latest !== checked.get(s.key)?.latest;

				const unsettled = theirs.has(s.key) && !RESTING.has(apps.get(s.key)?.status ?? "problem");

				if (later || unsettled || !Bun.deepEquals(tables.get(s.key), s)) {
					stale.add(s.key);
				}
			}

			const procs = listProcs(deps.procRoot);

			for (const spec of specs) {
				const a = apps.get(spec.key);
				const c = checked.get(spec.key);

				if (a && c && RESTING.has(a.status) && !chosen.has(spec.key) && !interrupted.has(spec.key)) {
					const app = buildApp(spec, c, history, procs);

					if (!Bun.deepEquals(a, app)) {
						apps.set(spec.key, app);
						emitApp(app);
					}
				}
			}

			armSettle();

			emitMeta();

			checkStale();
			await busy;

			return true;
		},
		phase: () => run.phase,
		restoring: () => restoring,
		async endStep() {
			const step = inStep;

			if (!step) {
				return null;
			}

			const root = runsAsRoot(step.argv);

			if (!root && step.pid) {
				await endGroup(step.pid);
			}

			return { step: stepName(step.argv), root };
		},
		stopNow() {
			if (run.phase !== "installing" || run.stoppingNow) {
				return;
			}

			engine.stopAfterCurrent();
			run = { ...run, stopping: true, stoppingNow: true };
			stopNow.abort();
			const key = run.currentKey;
			const step = inStep;
			const app = key ? apps.get(key) : undefined;
			const spec = key ? specOf(key) : undefined;

			if (app && spec && step && !step.cuttable) {
				const back = canRestore(spec) ? app.installed : null;

				// A wait for the disk undoes nothing by itself: the new version may already be in place, and it stays.
				const line = step.waits
					? step.waits
					: back
						? MESSAGES.waitingThenPutBack(stepName(step.argv), back)
						: MESSAGES.waitingFor(stepName(step.argv));

				say(app.key, line);
				step.waitedOn = true;
				app.waiting = line;
				emitApp(app);
			}

			emitRun();
		},
		dismissSummary() {
			if (run.phase !== "summary") {
				return;
			}

			for (const a of apps.values()) {
				// Only a picked version: an update whose probe reads 1.2 for the tag's 1.2.0 still rests fresh.
				if (a.status === "done" && picked.delete(a.key) && behindLatest(a)) {
					continue;
				}

				if (a.status === "done") {
					a.status = "fresh";
					a.detail = undefined;
					const c = checked.get(a.key);

					if (c) {
						checked.set(a.key, { ...c, installed: a.installed, status: "fresh", target: undefined });
					}

					targets.delete(a.key);
					emitApp(a);
				}
			}

			resetFailed();

			// A picked version that did not go in: the row's target is the latest again, so Install all never installs it.
			for (const key of chosen) {
				const t = checked.get(key)?.target;

				if (t) {
					targets.set(key, t);
				} else {
					targets.delete(key);
				}
			}

			chosen.clear();
			run = {
				id: null,
				phase: "idle",
				index: 0,
				total: 0,
				currentKey: null,
				stopping: false,
				results: [],
				retry: false,
			};
			emitRun();
			checkStale();
		},
		async restore(key, version) {
			if (run.phase === "installing" || run.phase === "checking") {
				return { ok: false, detail: REASON_BUSY };
			}

			const spec = specOf(key);

			if (!spec) {
				return { ok: false, detail: MESSAGES.noApp(key) };
			}

			// Only the app whose recovery failed may be restored; its restore replaces the kept marker.
			if ((await this.recover(true)).some((r) => !r.ok && r.key !== key)) {
				return { ok: false, detail: REASON_UNRECOVERED };
			}

			// Only a point of this app's own, as listed: the version comes from outside and names a folder.
			if (!listBackups(paths, key).some((p) => p.version === version)) {
				return { ok: false, detail: MESSAGES.noRestorePoint(version) };
			}

			const inUse = settingsInUse(spec, version);

			if (inUse) {
				return { ok: false, detail: inUse };
			}

			// Asked before the copy that undoes a restore is taken and the marker written.
			const saved = readMeta(join(backupDir(paths, key), version));
			const point = saved ? pointFor(saved, spec, paths) : null;

			if (point && "refused" in point) {
				return { ok: false, detail: point.refused };
			}

			const refused = lockRefused();

			if (refused !== null) {
				return { ok: false, detail: refused };
			}

			// Still there when recover() could not put this app back: it stays unless this restore goes through.
			const unfinished = readInflight(paths);
			let restored = false;
			// A row that was missing knows no latest version, and would read as up to date until the next check.
			let lookAgain = false;
			// This restore's own marker, once written; left behind when the files may be of two versions.
			let mine: Inflight | null = null;
			// A built app's restore keeps its own marker (tree) when it fails. A table that lost its folder is not one.
			const built = canRestore(spec) && spec.kind === "source";

			try {
				if (built) {
					return await restoreBuiltApp(spec, version);
				}

				// A restore is a swap: what is installed now becomes a restore point first, so it can be undone.
				// What is installed is read from disk: a row can be from the last start's cache, or from before an install.
				let current = apps.get(key)?.installed ?? null;
				// Set once the files in place are in a point of their own, for a restore that fails part way.
				let undo: string | null = null;
				let unversioned = false;

				if (canRestore(spec)) {
					const now = await probeInstalled(spec, kindCtx(key));
					unversioned = !("version" in now);
					current = "version" in now ? now.version : undatedName(spec, destOf(spec, { paths }));
				}

				// Its repair failed: no point is taken of such a folder, so what the person put in it is saved by itself.
				const damaged = unfinished?.key === key && (await spoilt(unfinished, true));

				if (damaged && spec.folder && unfinished.backupVersion) {
					await keepChanged(
						paths,
						key,
						unfinished.backupVersion,
						expandHome(spec.folder, paths.home),
						kindCtx(key).log,
					);
				}

				// A .deb's undo would need its package downloaded again, so its restore keeps no point of what it replaces.
				if (canRestore(spec) && current && current !== version && spec.kind === "command" && spec.restore) {
					// The tag's form comes from this session's check, else from the point being put back, which kept its own tag.
					const back = readMeta(join(backupDir(paths, key), version));

					const tag = tagOf(
						checked.get(key)?.target ?? (back?.tag ? { tag: back.tag, version: back.version } : undefined),
						current,
					);

					await commandPoint(spec, spec.restore, current, tag);
				} else {
					const kept =
						canRestore(spec) &&
						current !== version &&
						!isPackage(spec.kind) &&
						// Programs known to be of two versions are no version: a point of them would replace a good one.
						(unfinished?.key !== key || (onlyTells(unfinished) && !damaged));

					const files =
						current && kept
							? installedFiles(spec, destOf(spec, { paths }), paths.home).filter((f) => existsSync(f))
							: [];

					// pointFor gives the point itself at an unchanged path. At another one, a file there may be anything.
					const to = point === saved ? undefined : point?.files[0]?.dest;

					if (to && existsSync(to) && !files.includes(to)) {
						return { ok: false, detail: MESSAGES.noCopyOf(tilde(to, paths.home)) };
					}

					if (current && files.length > 0) {
						const at = deps.now().toISOString();
						await takeBackup(paths, spec, current, files, at, kindCtx(key).log, unversioned, patient(key));
						undo = current;
					}
				}

				// A kill part way is told at the next start like an install's, and restoring this version again finishes it.
				if (spec.dest) {
					const dest = destOf(spec, { paths });

					const marker: Inflight = {
						key,
						dest,
						backupVersion: version,
						files: installedFiles(spec, dest, paths.home),
					};

					if (pointPutsSettingsBack(spec, version)) {
						marker.settings = true;
					}

					writeInflight(paths, marker);
					mine = marker;
				}

				const r = await putPointBack(spec, version);

				if (!r.ok) {
					const back = undo ? await putPointBack(spec, undo) : null;

					if (back && !back.ok) {
						say(key, `Putting ${undo} back failed: ${back.detail ?? ""}`);
					}

					if (back?.ok) {
						mine = null;
					}

					return r;
				}

				restored = true;
				// A restore that went through leaves nothing interrupted to report at the next check.
				interrupted.delete(key);
				// The point is back: a probe that cannot even be started (a full disk) does not undo that.

				const probe = await askPatiently(
					key,
					(ctx) => probeInstalled(spec, ctx).catch(() => ({ version })),
					(p) => "late" in p && p.late === true,
				);

				const broken = notStarting(spec, version, probe);

				// One that does not start costs no point: neither the one just put back nor the one of what it replaced. Nor
				// does one over a damaged folder: the point that folder waits for is its version's only good copy.
				if (!broken && !damaged) {
					await prune(paths, key, loadState(paths).settings.keepBackups);
				}

				await noted(key, () => refreshMenu(spec));
				packLater(paths, key, deps.run, kindCtx(key).log);
				const installed = "version" in probe ? probe.version : null;
				const app = apps.get(key);
				const c = checked.get(key);
				const at = deps.now();
				await noted(key, () =>
					addHistory([
						{
							key,
							name: spec.name,
							from: current,
							// The files are of that version, whether or not it starts.
							to: broken ? version : installed,
							result: "restored",
							detail: broken ?? undefined,
							ms: 0,
							runId: `restore-${stamp(at)}`,
							at: at.toISOString(),
							stages: {},
						},
					]),
				);

				// He stepped back from the latest on purpose: it is skipped until a newer one comes out, not offered again.
				const behind = isNewer(installed, c?.latest ?? null) || (installed === null && spec.probe === false);

				if (c?.latest && behind) {
					await noted(key, () =>
						updateState(paths, (st) => {
							st.skip[key] = c.latest ?? "";
						}),
					);
				}

				if (app && c) {
					const status = broken ? "problem" : behind ? "ready" : "fresh";

					const next: Checked = {
						...c,
						installed,
						status,
						detail: broken ?? (c.status === "problem" || c.status === "missing" ? undefined : c.detail),
						target: c.target ? { ...c.target, from: installed } : undefined,
					};

					checked.set(key, next);

					if (next.target) {
						targets.set(key, next.target);
					}

					Object.assign(app, resting(spec, next), {
						installed,
						detail: broken ?? undefined,
						restartToApply: false,
					});
					app.restorePoints = listBackups(paths, key);
					emitApp(app);
					lookAgain = c.status === "missing" && !broken;
				}

				// The restored copy is not the one a running process missed.
				await noted(key, () =>
					updateState(paths, (st) => {
						delete st.restart[key];
					}),
				);
				// Going back answers the probation: the version it watched is gone.
				await noted(key, () => endProbation(key));

				return broken ? { ok: false, detail: broken } : { ok: true };
			} catch (error) {
				// Thrown before anything was put back: the point of what is installed could not be taken.
				return { ok: false, detail: error instanceof Error ? error.message : String(error) };
			} finally {
				if (!built && !restored && mine && (await mayBeMixed(mine, deps.run).catch(() => true))) {
					// Neither version went in whole: the marker stays, and restoring this version again finishes it.
					tellInterrupted(key, MESSAGES.interruptedRestoreFromRow(version));
				} else if (!built && !restored && unfinished?.key === key) {
					await noted(key, () => writeInflight(paths, unfinished));
				} else if (!built) {
					clearInflight(paths);
				}

				// Another app's note is still to be shown: this restore's own marker was written over it.
				if (unfinished && unfinished.key !== key && !readInflight(paths)) {
					await noted(key, () => writeInflight(paths, unfinished));
				}

				releaseLock(paths);

				if (lookAgain) {
					void this.idle().then(() => this.check([key]));
				}
			}
		},
		setSkip(key, version) {
			if (!specOf(key)) {
				return false;
			}

			updateState(paths, (s) => {
				if (version === null) {
					delete s.skip[key];
				} else {
					s.skip[key] = version;
				}
			});
			refresh(key);

			return true;
		},
		async restartApp(key) {
			if (run.phase === "installing") {
				return { ok: false, detail: REASON_BUSY };
			}

			const spec = specOf(key);

			if (!spec) {
				return { ok: false, detail: MESSAGES.noApp(key) };
			}

			// The pane and the group can both ask; a second relaunch would start the app twice.
			if (restarting.has(key)) {
				return { ok: false, detail: MESSAGES.alreadyRestarting(spec.name) };
			}

			restarting.add(key);
			say(key, `Restarting ${spec.name}`);

			const r = await restartApp(spec, destOf(spec, { paths }), {
				run: deps.run,
				procRoot: deps.procRoot,
				signal: deps.signal ?? terminate,
				launch: deps.launch ?? launchDetached,
				pollMs: deps.pollMs ?? 200,
			}).finally(() => restarting.delete(key));

			say(key, r.ok ? `Restarted ${spec.name}` : (r.detail ?? ""));

			if (!r.ok) {
				return r;
			}

			updateState(paths, (s) => {
				delete s.restart[key];
			});
			const a = apps.get(key);

			if (a) {
				a.restartToApply = false;
				emitApp(a);
			}

			return r;
		},
		setHold(key, held) {
			if (!specOf(key)) {
				return false;
			}

			updateState(paths, (s) => {
				// A hold, set or released, takes the place of a pause: Release hold ends a pause too.
				delete s.pause[key];

				if (held) {
					s.hold[key] = true;
				} else {
					// A swapped repo's hold is released only on a press of its own: releasing the person's own hold
					// leaves it, so no press meant for one accepts another repository unseen.
					const own = s.hold[key] === true;
					delete s.hold[key];
					// Releasing a hold Upkeep put on a changed release lets that release through.
					delete s.changed[key];

					// Releasing a swapped repo's hold takes the repository now under the name as the one to follow.
					if (!own && s.swapped[key] !== undefined) {
						delete s.swapped[key];
						delete s.origin[key];
					}
				}
			});
			refresh(key);

			return true;
		},
		setPause(key, days) {
			if (!specOf(key)) {
				return false;
			}

			if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= 365)) {
				return false;
			}

			// A hold wins over a pause, so pausing a held app would show nothing and lapse unseen: refused.
			if (days !== null && engine.isHeld(key)) {
				return false;
			}

			const until = days === null ? undefined : new Date(deps.now().getTime() + days * DAY_MS).toISOString();
			updateState(paths, (s) => {
				if (until === undefined) {
					delete s.pause[key];
				} else {
					s.pause[key] = until;
				}
			});
			const a = apps.get(key);

			// A row refresh may leave alone (a problem, a failure, a check under way) shows the pause at once all the same.
			if (a && !RESTING.has(a.status) && specOf(key)?.kind !== "manual") {
				a.paused = until;
				emitApp(a);
			}

			refresh(key);

			return true;
		},
		isHeld(key) {
			const s = loadState(paths);

			return s.hold[key] === true || s.swapped[key] !== undefined || apps.get(key)?.held === true;
		},
		setAuto(key, auto) {
			if (!specOf(key)) {
				return false;
			}

			updateState(paths, (s) => {
				s.auto[key] = auto;
			});
			const a = apps.get(key);

			if (a) {
				a.auto = auto;
				emitApp(a);
			}

			return true;
		},
		endWatch(key) {
			if (!specOf(key)) {
				return false;
			}

			endProbation(key);

			return true;
		},
		setPrerelease(key, prerelease) {
			const spec = specOf(key);

			if (!spec || !canList(spec)) {
				return false;
			}

			updateState(paths, (s) => {
				s.prerelease[key] = prerelease;
				// A skipped pre-release can never be offered once the switch is off, and would hide nothing but itself.
				const skip = s.skip[key];

				if (!prerelease && skip !== undefined && isPrerelease(skip)) {
					delete s.skip[key];
				}
			});
			const a = apps.get(key);

			if (a) {
				a.prerelease = prerelease;
				emitApp(a);
			}

			// What counts as the latest changed: the row asks its forge again, now or once the check or run is over.
			stale.add(key);
			checkStale();

			return true;
		},
		async versions(key) {
			const spec = specOf(key);

			if (!spec || !canList(spec)) {
				return { versions: [], problem: MESSAGES.noApp(key) };
			}

			const all = await releasesOf(spec, async () => {
				token = await freshToken();

				return kindCtx(key);
			});

			if (isFailure(all)) {
				return { versions: [], problem: all.detail };
			}

			return {
				versions: fitting(all, spec, { arch: deps.arch }).flatMap((r) =>
					r.version
						? [{ tag: r.tag, version: r.version, publishedAt: r.publishedAt, prerelease: r.prerelease === true }]
						: [],
				),
			};
		},
		async releaseNotes(key) {
			const spec = specOf(key);
			const app = apps.get(key);
			const none = { releases: [], breaking: [], older: 0, more: false };

			if (!spec) {
				return { ...none, problem: MESSAGES.noApp(key) };
			}

			if (!app?.installed || !app.latest || !isNewer(app.installed, app.latest)) {
				return none;
			}

			// A source build or a command app has no release list, only the newest release's notes from its check: that
			// one release is the span, so the keyword box and the notes reader read it too. None: no span, nothing wrong.
			if (!canList(spec)) {
				const span = latestOnlySpan(app.latest, app.notes, app.publishedAt);
				lastSpan.set(key, { id: spanId(app), span });

				return span;
			}

			// A repo whose name now answers with another repository: the newcomer's notes are not this app's.
			if (loadState(paths).swapped[key] !== undefined) {
				return none;
			}

			const list = await releasesOf(spec, async () => {
				token = await freshToken();

				return kindCtx(key);
			});

			if (isFailure(list)) {
				return { ...none, problem: list.detail };
			}

			const span = notesSpan(list, app.installed, app.latest, app.prerelease === true);
			lastSpan.set(key, { id: spanId(app), span });

			return span;
		},
		async notesAdvice(key, language, again = false) {
			const settings = loadState(paths).settings;
			const app = apps.get(key);

			if (!settings.notesReader || !app?.installed || !app.latest) {
				return null;
			}

			const ask = {
				address: settings.notesReaderAddress,
				model: settings.notesReaderModel,
				key: readModelKey(paths),
				// A code the window does not know (a hand-made request) asks in English.
				language: LANGUAGES.find((l) => l.code === language)?.name ?? "English",
				update: { app: app.name, from: app.installed, to: app.latest },
			};

			const spanKey = spanId(app);
			const id = JSON.stringify([key, spanKey, ask.address, ask.model, language]);

			if (again) {
				advice.delete(id);
			}

			const kept = advice.get(id);

			if (kept) {
				return kept;
			}

			/** The span releaseNotes kept for this spanId, or a fresh one when the pane's request has not run. */
			const spanOf = async (): Promise<NotesSpan> => {
				const last = lastSpan.get(key);

				return last?.id === spanKey ? last.span : engine.releaseNotes(key);
			};

			const asking = spanOf()
				.then((span) => askModel(span, ask, deps.fetch, (line) => say(key, line)))
				.then((a) => {
					if (a === null) {
						// Only this ask's own entry: an Ask again made while it ran holds id now, and its answer stays.
						if (advice.get(id) === asking) {
							advice.delete(id);
						}

						return null;
					}

					// Stamped once, when the model answered: a kept answer shows when it was read, not when it was shown.
					return { ...a, at: deps.now().toISOString() };
				});

			advice.set(id, asking);

			return asking;
		},
		async modelTest(address) {
			// The key goes only to the server it was kept for; any other address is asked without one.
			const kept = sameServer(loadState(paths).settings.notesReaderAddress, address) ? readModelKey(paths) : null;
			const r = await listModels(address, kept, deps.fetch);

			return "models" in r ? { ok: true, models: r.models } : { ok: false, problem: r.problem };
		},
		async readerState() {
			const where = await readerWhereResolved(
				loadState(paths).settings.notesReaderAddress,
				deps.resolve ?? systemResolve,
			);

			return { keyKept: readModelKey(paths) !== null, ...where };
		},
		setModelKey(k) {
			const saved = writeModelKey(paths, k);

			// A different key can get a different answer; a refused one changes nothing. No event carries the key itself,
			// so a meta event tells every open window and tab to read the reader again.
			if (saved) {
				advice.clear();
				emitMeta();
			}

			return saved;
		},
		async installVersion(key, tag) {
			// A check under way is waited for, as one the summary's dismissal starts is below; one started meanwhile refuses.
			if (run.phase === "checking") {
				await busy;
			}

			if (run.phase === "checking") {
				return { started: false, reason: REASON_CHECKING };
			}

			if (run.phase === "installing" || starting) {
				return { started: false, reason: REASON_BUSY };
			}

			const t = await pickRelease(key, tag);

			if ("reason" in t) {
				return { started: false, reason: t.reason };
			}

			return await startPicked(new Map([[key, t.target]]));
		},
		async goBackPlan(runId) {
			// The whole file, not the 200 rows the view shows: a run's state depends on every row after it.
			const before = versionsBefore(readHistory(paths, Infinity), runId);
			const items = await Promise.all([...before].map(([key, b]) => goBackItem(key, b.name, b.version)));

			return { apps: items.filter((i) => i !== null) };
		},
		async goBack(runId, keys) {
			if (run.phase === "checking") {
				return { started: false, reason: REASON_CHECKING, problems: [] };
			}

			if (run.phase === "installing" || starting) {
				return { started: false, reason: REASON_BUSY, problems: [] };
			}

			// The plan is worked out again here: what the window sent is only which apps were ticked.
			const plan = (await engine.goBackPlan(runId)).apps.filter((a) => keys.includes(a.key) && a.to !== null);

			// A ticked app that has no way back now (its release left the forge, its table was removed since the window
			// asked) is named, not passed over: the window ticks only apps that had one.
			const problems: Array<{ key: string; detail: string }> = plan
				.filter((a) => a.route === "none")
				.map((a) => ({
					key: a.key,
					detail: a.detail ?? (a.why === "gone" ? MESSAGES.noApp(a.key) : MESSAGES.noRestorePoint(a.to ?? "")),
				}));

			for (const a of plan) {
				const spec = specOf(a.key);

				if (!a.to || !spec || (a.route !== "point" && a.route !== "command")) {
					continue;
				}

				if (a.route === "command" && spec.restore) {
					// The plan says its settings stay: this point keeps none, so restoring it swaps no settings and never asks
					// to close the app first. The restore still keeps today's settings in the point of the version it replaces.
					const bare = { ...spec, keep_with_restore: undefined };
					// oxlint-disable-next-line no-await-in-loop -- each point is taken right before its own restore
					await commandPoint(bare, spec.restore, a.to, tagOf(checked.get(a.key)?.target, a.to));
				}

				// oxlint-disable-next-line no-await-in-loop -- each restore takes the run lock, so they go one at a time
				const r = await engine.restore(a.key, a.to);

				if (!r.ok) {
					problems.push({ key: a.key, detail: r.detail ?? MESSAGES.noApp(a.key) });
				}
			}

			const picks = new Map<string, Target>();

			for (const a of plan) {
				if (a.route === "download" && a.tag) {
					// oxlint-disable-next-line no-await-in-loop -- the forge is asked one tag at a time, as a pick from the list is
					const t = await pickRelease(a.key, a.tag);

					if ("reason" in t) {
						problems.push({ key: a.key, detail: t.reason });
					} else {
						picks.set(a.key, t.target);
					}
				}
			}

			if (picks.size === 0) {
				return { started: false, problems };
			}

			return { ...(await startPicked(picks)), problems };
		},
		async setMenu(key, menu) {
			const spec = specOf(key);

			if (spec?.kind !== "appimage") {
				return { ok: false };
			}

			if (run.phase === "installing") {
				return { ok: false, detail: REASON_BUSY };
			}

			const ctx = { paths, run: deps.run };
			const had = loadState(paths).menu[key] ?? [];
			let files: Array<string> | null = null;

			if (menu) {
				const dest = destOf(spec, { paths });
				owners = entryOwners(paths);
				const other = foreignEntry(owners, dest);

				if (other) {
					return { ok: false, detail: MESSAGES.menuElsewhere(other) };
				}

				const r = await writeMenu(key, dest, ctx);

				if ("problem" in r) {
					return { ok: false, detail: r.problem };
				}

				files = r.files;
			}

			await removeMenu(
				had.filter((f) => !files?.includes(f)),
				ctx,
			);
			updateState(paths, (s) => {
				if (files) {
					s.menu[key] = files;
				} else {
					delete s.menu[key];
				}
			});
			const a = apps.get(key);

			if (a) {
				Object.assign(a, { menuDetail: undefined }, menuOf(spec, loadState(paths).menu));
				emitApp(a);
			}

			return { ok: true };
		},
		setSettings(patch) {
			const s = updateState(paths, (st) => {
				const next = mergeSettings(st.settings, patch);

				if (leavesServer(st.settings.notesReaderAddress, next.notesReaderAddress)) {
					writeModelKey(paths, null);
				}

				st.settings = next;
			});

			// A new wait moves rows between Ready and settling at once, without a check.
			if (patch.waitDays !== undefined || patch.waitExceptSecurity !== undefined) {
				for (const key of apps.keys()) {
					refresh(key);
				}
			}

			// Watch updated apps turned off hides every sign at once, and turned on shows the kept ones again.
			if (patch.watchUpdates !== undefined) {
				for (const a of apps.values()) {
					const w =
						s.settings.watchUpdates && a.status !== "missing" ? watchOf(s.probation[a.key], deps.now()) : undefined;

					if (JSON.stringify(a.watch) !== JSON.stringify(w)) {
						a.watch = w;
						emitApp(a);
					}
				}
			}

			emitMeta();

			return s.settings;
		},
		imported() {
			// Every setting may have changed: the same refresh as when each is changed by hand, then the meta.
			this.setSettings(loadState(paths).settings);
			const keys = loadSpecs().map((s) => s.key);

			// The same test check() hands the running check back on.
			if (run.phase !== "installing" && run.phase !== "checking" && !starting) {
				void this.check();

				return;
			}

			// A check under way loaded the old list: every app of the new one is checked again once it is over.
			for (const key of keys) {
				stale.add(key);
			}
		},
		setWebhook(address) {
			const a = address?.trim() || null;
			const problem = a === null ? null : addressProblem(a);

			if (problem) {
				return problem;
			}

			writeWebhook(paths, a);
			emitMeta();

			return null;
		},
		tokenState: () => tokenNow(),
		async setToken(t) {
			const trimmed = t?.trim() ?? null;

			if (trimmed !== null && !isTokenText(trimmed)) {
				return "shape";
			}

			if (trimmed !== null && (await tokenStatus(trimmed)) === 401) {
				return "refused";
			}

			if (!writeToken(paths, trimmed)) {
				return "shape";
			}

			// The next check or search reads the file again; a token from before must not linger, nor the budget it
			// was counted against (the bar would still read 60 an hour after a token is saved).
			token = null;
			tokenFallback = null;
			rate = null;
			ghKept = null;
			// A list read with the old token (or none) may lack what the new one can see: read again at the next open.
			releaseMemory.clear();
			emitMeta();

			return "ok";
		},
		history(limit) {
			return readHistory(paths, limit);
		},
		runLog(runId) {
			return readRunLog(paths, runId);
		},
		async installAuto() {
			const keys = engine.readyKeys(true);

			if (keys.length === 0) {
				return { started: false, reason: REASON_NOTHING };
			}

			const wait = deps.power && loadState(paths).settings.waitUnmetered ? await waitReason(deps.power) : null;

			// Hold, Pause or Skip may be pressed while the power check waits: install looks again with auto.
			if (!wait) {
				return engine.install(keys, false, true);
			}

			say(null, `Automatic updates wait: ${wait === "metered" ? "metered connection" : "on battery"}`);

			return { started: false, wait };
		},
		readyKeys(autoOnly) {
			const keys: Array<string> = [];

			for (const s of specs) {
				const a = apps.get(s.key);

				if (!a) {
					continue;
				}

				if (a.status === "ready" && (!autoOnly || a.auto)) {
					keys.push(s.key);
				}
				// A versionless row runs in every automatic run, unless the person held, paused or skipped it.
				else if (autoOnly && a.versionless && a.auto && versionlessFree(a)) {
					keys.push(s.key);
				}
			}

			return keys;
		},
		async suggest(input, asset) {
			return suggestFor(input, await discoverCtx(), asset);
		},
		async scan() {
			return scanFor(await discoverCtx());
		},
		async addApps(list) {
			const file = ensureManifest(paths, deps.seedManifest);
			// The list as it is on disk now: an app another process added (`upkeep add`) is refused, never written twice.
			loadSpecs();
			const added: Array<string> = [];
			const problems: Array<{ key: string; detail: string }> = [];

			// A command table that is not the catalogue's is checked against the tool managers' own records, read again here;
			// so is one whose key the catalogue has as a release (ruff), when a manager installed that tool.
			const managed = list.some(
				(s) => s.kind === "command" && !catalogue().some((c) => c.key === s.key && c.kind === "command"),
			)
				? await managedSpecs(deps.run, paths)
				: [];

			for (const s of list) {
				const detail = writeApp(file, s, managed);

				if (detail) {
					problems.push({ key: s.key, detail });
				} else {
					added.push(s.key);
				}
			}

			if (added.length > 0) {
				loadSpecs();
				void this.check(added);
			}

			return { added, problems };
		},
		async removeApp(key) {
			if (run.phase === "installing") {
				return { ok: false, detail: REASON_BUSY };
			}

			// Its table is what recovery reads to put the interrupted update back; without it Install stays blocked.
			const left = readInflight(paths);

			if (left?.tree && left.key === key) {
				return { ok: false, detail: REASON_UNRECOVERED };
			}

			// Programs of two versions go back to the old one while the list still names them. One that cannot be put back
			// leaves the list all the same, or it would block every other app's Install for good.
			if (left?.key === key) {
				await this.recover(true);
			}

			const file = ensureManifest(paths, deps.seedManifest);
			const text = readFileSync(file, "utf8");
			const cut = cutTable(text, key);

			if (cut === null) {
				return { ok: false, detail: MESSAGES.noAppInList(key) };
			}

			try {
				replaceManifest(file, cut);
			} catch {
				return { ok: false, detail: MESSAGES.couldNotWriteAppsToml(specOf(key)?.name ?? key) };
			}

			// The menu entry Upkeep wrote goes with the app; the AppImage itself stays, as removing from the list always left it.
			const menu = loadState(paths).menu[key];

			if (menu) {
				await removeMenu(menu, { paths, run: deps.run });
			}

			loadSpecs();

			// The load drops it, unless an error elsewhere in the file keeps every row.
			if (apps.has(key) || checked.has(key)) {
				dropRow(key);
			}

			// Its interrupted update goes with it, or the same app added again would say it.
			if (left?.key === key && lockRefused() === null) {
				dropMarker(key);
				releaseLock(paths);
			}

			// What the owner chose for this app goes with it: an app added again under the same key starts from the defaults, never as auto.
			updateState(paths, (s) => {
				for (const map of PER_APP) {
					delete s[map][key];
				}
			});

			return { ok: true };
		},
		async moveApp(key, path) {
			if (midRun()) {
				return { ok: false, detail: REASON_BUSY };
			}

			// A check under way still looks at the old path, and would answer for it after the correction.
			await busy;
			const file = ensureManifest(paths, deps.seedManifest);
			const spec = loadSpecs().find((s) => s.key === key);

			if (!spec) {
				return { ok: false, detail: MESSAGES.noAppInList(key) };
			}

			if (!isGone(spec, paths.home)) {
				return { ok: false, detail: MESSAGES.alreadyInList(spec.name) };
			}

			// Looked at again here: the file may have changed since the card, and a caller may name any path.
			if (!sameSource(fileSource(path, { specs, catalogue: catalogue() }), spec)) {
				return { ok: false, detail: MESSAGES.movedOther(spec.name, String(spec.dest)) };
			}

			const owner = specs.find((s) => s.dest && expandHome(s.dest, paths.home) === path);
			const dest = tilde(path, paths.home);

			if (owner) {
				return { ok: false, detail: MESSAGES.destBelongsTo(dest, owner.name) };
			}

			// The very answer the card stood on, asked again: with several apps of one source only it says which one this is.
			const told = await fromFile(path, await discoverCtx());
			const offer = "suggestion" in told ? told.suggestion : null;

			if (!offer?.moved || offer.spec.key !== key) {
				return { ok: false, detail: offer?.problem ?? MESSAGES.movedOther(spec.name, String(spec.dest)) };
			}

			// The entry first: cut off here, it starts the file where it is and the correction is offered again. The other way
			// round it would start nothing.
			await refreshMenu({ ...spec, dest });

			if (midRun()) {
				return { ok: false, detail: REASON_BUSY };
			}

			if (!correctDest(file, spec, dest)) {
				return { ok: false, detail: MESSAGES.couldNotWriteAppsToml(spec.name) };
			}

			loadSpecs();
			// After a check that began meanwhile, which looked at the old path; one asked for during it would not start.
			void this.idle().then(() => this.check([key]));

			return { ok: true };
		},
		async appIcon(key) {
			const spec = specOf(key);

			if (!spec) {
				return { url: null };
			}

			return { url: await appIcon(spec, spec.dest ? destOf(spec, { paths }) : null, { paths, run: deps.run }) };
		},
		async recover(asked = false) {
			// Another process's run in progress is not ours to undo.
			if (!readInflight(paths) || lockRefused() !== null) {
				return [];
			}

			try {
				// Read under the lock: the run that held it may have ended since.
				const m = readInflight(paths);
				const damaged = m !== null && (await spoilt(m, asked));

				// One that only tells has nothing to put back, and its note is still to be shown.
				if (!m || (onlyTells(m) && !damaged)) {
					return [];
				}

				const point = m.backupVersion ? readMeta(join(backupDir(paths, m.key), m.backupVersion)) : null;
				// The table as it was at the run, so a later edit of apps.toml never changes what is put back.
				const spec = point?.tree?.spec ?? specOf(m.key);

				const version = m.backupVersion ?? "";
				// Ended before anything was stopped or moved: what stands is not always that version, as a restore names its own.
				const back = m.tree?.step === "pause" ? null : m.backupVersion;
				let ok: boolean;

				if (m.tree) {
					if (!spec) {
						return [{ key: m.key, name: m.key, version: m.backupVersion, ok: false }];
					}

					ok = await recoverTree(m, spec, {
						...kindCtx(m.key),
						kill: deps.kill ?? killTree,
						waitMs: deps.recoverWaitMs,
					});
				} else {
					// An app off the list, or one whose programs are all of one version, needs nothing done.
					if (!spec || !(damaged || (await mayBeMixed(m, asked ? deps.run : undefined).catch(() => true)))) {
						dropMarker(m.key);

						return [];
					}

					const inUse = m.settings ? settingsInUse(spec, version) : null;

					const r = !asked
						? { ok: false, detail: "nobody asked yet" }
						: inUse
							? { ok: false, detail: inUse }
							: // Where the run was cut, also when dest was edited since: the files there may be of two versions.
								await (damaged
									? repair({ ...spec, dest: m.dest }, version, m)
									: putPointBack({ ...spec, dest: m.dest }, version, m.settings === true));

					ok = r.ok;

					if (ok) {
						clearInflight(paths);
					} else {
						say(m.key, `${version} is not put back: ${r.detail ?? ""}`);
					}
				}

				// One that failed names the Restore that gets out of it. One that put nothing back has no version to name.
				const sentence = !ok
					? cutNote(readInflight(paths) ?? m)
					: back
						? MESSAGES.interruptedPutBack(spec.name, back)
						: MESSAGES.interruptedCheckStarts(spec.name);

				tellInterrupted(m.key, sentence);

				if (ok) {
					putBack.add(m.key);
				}

				return [{ key: m.key, name: spec.name, version: back, ok }];
			} finally {
				releaseLock(paths);
			}
		},
		async idle() {
			for (;;) {
				const p = busy;
				// oxlint-disable-next-line no-await-in-loop -- a new check may start while we wait
				await p;

				if (p === busy) {
					return;
				}
			}
		},
	};

	// Kept for as long as Upkeep runs: a scan GitHub cut short goes on from here.
	const searched: NonNullable<DiscoverCtx["searched"]> = new Map();

	async function discoverCtx(): Promise<DiscoverCtx> {
		token = await freshToken();

		return {
			paths,
			run: deps.run,
			fetch: watchedFetch,
			token,
			specs,
			catalogue: catalogue(),
			catalogueUrl: deps.catalogueUrl,
			searched,
			log: (text) => say(null, text),
			api: deps.api,
			arch: deps.arch,
		};
	}

	/** Appends one app's table to apps.toml, or says why not. The written table must read back as the same spec. */
	function writeApp(file: string, s: AppSpec, managed: Array<AppSpec> = []): string | null {
		// A kind the window cannot work out (a command, a source build) is written only as the catalogue tested it, or as
		// a tool manager's records make it: the card may rename it, move its dest or mark it install_if_missing (a clone
		// build not installed yet), but its steps, check and update are the catalogue's or the manager's, never a caller's.
		const same = (e: AppSpec | undefined) => {
			if (e === undefined) {
				return false;
			}

			const want: AppSpec = { ...e, name: s.name, dest: s.dest };

			if (s.install_if_missing) {
				want.install_if_missing = true;
			}

			return Bun.deepEquals(want, s);
		};

		const tested = same(catalogue().find((c) => c.key === s.key)) || same(managed.find((m) => m.key === s.key));

		if (!ADDABLE.has(s.kind) && !tested) {
			return MESSAGES.kindNotAddable(s.key);
		}

		const { key } = s;
		const relifted = relift(s);

		if ("problem" in relifted) {
			return relifted.problem;
		}

		const lifted = relifted.spec;

		if (specs.some((x) => x.key === key)) {
			return MESSAGES.alreadyInList(key);
		}

		const dest = expandHome(lifted.dest ?? "", paths.home);
		const owner = specs.find((x) => x.dest && expandHome(x.dest, paths.home) === dest);

		if (owner) {
			return MESSAGES.destBelongsTo(String(lifted.dest), owner.name);
		}

		const before = readFileSync(file, "utf8");
		const failed = MESSAGES.couldNotWriteAppsToml(lifted.name);

		try {
			replaceManifest(file, `${before.replace(/\n*$/, "\n")}\n${tomlTable(lifted)}`);
		} catch {
			return failed;
		}

		const back = loadManifest(file).apps.find((x) => x.key === key);

		if (JSON.stringify(back) !== JSON.stringify(lifted)) {
			copyFileSync(`${file}.bak`, file);

			return failed;
		}

		specs = loadManifest(file).apps;

		return null;
	}

	/** Writes dest into the app's table and nothing else; false, with the file as it was, when that cannot be done cleanly. */
	function correctDest(file: string, spec: AppSpec, dest: string): boolean {
		const text = withDest(readFileSync(file, "utf8"), spec.key, dest);

		if (text === null) {
			return false;
		}

		const want = specs.map((s) => (s.key === spec.key ? { ...s, dest } : s));

		try {
			replaceManifest(file, text);
		} catch {
			return false;
		}

		if (Bun.deepEquals(loadManifest(file).apps, want)) {
			return true;
		}

		copyFileSync(`${file}.bak`, file);

		return false;
	}

	/**
	 * Restore of a built app: no point of the current version is taken first, so it cannot itself be undone.
	 * The history row and the row's state follow the same rules as a file restore.
	 */
	async function restoreBuiltApp(spec: AppSpec, version: string): Promise<{ ok: boolean; detail?: string }> {
		const current = apps.get(spec.key)?.installed ?? null;
		const r = await restoreBuilt(spec, version, kindCtx(spec.key));

		if (!r.ok) {
			tellWaiting(spec.key);

			return r;
		}

		interrupted.delete(spec.key);

		// As in restore: a check that cannot even be started does not undo what is back.
		const read = await askPatiently(
			spec.key,
			(ctx) => readInstalled(spec, ctx).catch(() => ({ probe: { version }, installed: version })),
			(answer) => answer !== null && "late" in answer.probe && answer.probe.late === true,
		);

		const installed = read?.installed ?? null;
		const broken = notStarting(spec, version, read?.probe ?? { state: "absent" });
		const at = deps.now();
		addHistory([
			{
				key: spec.key,
				name: spec.name,
				from: current,
				to: broken ? version : installed,
				result: "restored",
				detail: broken ?? undefined,
				ms: 0,
				runId: `restore-${stamp(at)}`,
				at: at.toISOString(),
				stages: {},
			},
		]);
		const app = apps.get(spec.key);
		const c = checked.get(spec.key);

		if (app && c) {
			const status = broken ? "problem" : isNewer(installed, c.latest) ? "ready" : "fresh";

			const next: Checked = {
				...c,
				installed,
				status,
				detail: broken ?? (c.status === "problem" ? undefined : c.detail),
			};

			checked.set(spec.key, next);
			Object.assign(app, resting(spec, next), { installed, detail: broken ?? undefined, restartToApply: false });
			app.restorePoints = listBackups(paths, spec.key);
			emitApp(app);
			armSettle();
		}

		endProbation(spec.key);

		return broken ? { ok: false, detail: broken } : { ok: true };
	}

	/**
	 * A picked version older than the latest and than what was installed before it (from) went in: the latest is
	 * skipped, as a restore point's going back skips it, so the next check does not offer it straight back and a newer
	 * release is offered when it comes out. A pick between from and the latest skips nothing.
	 */
	function skipIfBehind(spec: AppSpec, app: AppState, from: string | null): void {
		const latest = checked.get(spec.key)?.latest ?? null;

		// Only a step back from what was installed: a pick between it and the latest (1.0.5 over 1.0.0) hides nothing.
		if (latest === null || !isNewer(app.installed, latest) || !isNewer(app.installed, from)) {
			return;
		}

		updateState(paths, (s) => {
			s.skip[spec.key] = latest;
		});
		say(spec.key, `Skipping ${latest} for ${spec.name}`);
	}

	/**
	 * Settles a done row that is behind the latest (a picked version) when the summary is dismissed: it rests with the
	 * latest as its target again, held as skipping it after a step back (Stop skipping offers it), ready after a step up.
	 * False for a row at or past the latest.
	 */
	function behindLatest(a: AppState): boolean {
		const spec = specOf(a.key);
		const c = checked.get(a.key);

		if (!spec || !c?.target || !isNewer(a.installed, c.latest)) {
			return false;
		}

		const next: Checked = { ...c, installed: a.installed, status: "ready", target: { ...c.target, from: a.installed } };
		checked.set(a.key, next);
		targets.set(a.key, next.target ?? c.target);
		Object.assign(a, resting(spec, next), { detail: undefined });
		emitApp(a);

		return true;
	}

	/**
	 * Rows a run could not update, or the person stopped, go back to where the last check left them, so each can be
	 * ticked again. A stopped row keeps its own sentence ("Stopped. 1.0.0 is back in place."): it did not fail.
	 */
	function resetFailed(): void {
		for (const a of apps.values()) {
			if (a.status !== "failed" && a.status !== "rolled_back" && a.status !== "stopped") {
				continue;
			}

			const spec = specOf(a.key);
			const c = checked.get(a.key);

			if (!spec || !c) {
				continue;
			}

			// The row goes back to where it can be tried again, and says why the last try ended. The next check clears it.
			const why = a.detail;
			const stopped = a.status === "stopped";
			Object.assign(a, resting(spec, { ...c, installed: a.installed }));
			a.detail = why ? (stopped ? why : MESSAGES.lastTryFailed(why)) : c.detail;
			emitApp(a);
		}

		armSettle();
	}

	/**
	 * Whether an automatic run may take a versionless row: not held, not paused, and no skip set for it. Its check names
	 * no version, so a skip never matches one and holds it in resting; one set at all (an import, setSkip) still counts.
	 */
	function versionlessFree(a: AppState): boolean {
		return !a.held && !a.paused && a.status !== "held" && loadState(paths).skip[a.key] === undefined;
	}

	/** Re-derives a resting row after a skip or hold change. */
	function refresh(key: string): void {
		const spec = specOf(key);
		const a = apps.get(key);
		const c = checked.get(key);

		if (!spec || !a || !c) {
			return;
		}

		// A problem the check itself found is derived like a resting row. One an interrupted install left on a row that
		// checked fine is not.
		const trouble = a.status === "problem" && c.status === "problem";

		if (!RESTING.has(a.status) && !trouble) {
			return;
		}

		const next = resting(spec, c);
		// Still a problem: its line may say more than the check did (the last try failed, an install was cut short).
		const detail = trouble && next.status === "problem" ? a.detail : next.detail;
		Object.assign(a, { skipped: undefined }, next, { detail });
		emitApp(a);
		armSettle();
	}

	/** Set by the last check when GitHub refused the pasted token: whether gh's sign-in stood in. Null otherwise. */
	let tokenFallback: TokenState["refused"] = null;

	/** The kept token's last four characters, and the last check's fallback only while a token is kept. */
	function tokenNow(): TokenState {
		const hint = readToken(paths)?.slice(-4) ?? null;

		return { hint, refused: hint ? tokenFallback : null };
	}

	/**
	 * GitHub's answer status for a token at /rate_limit, which costs none of the hour's budget; null on a network fault
	 * or no answer within tokenWaitMs (10 s), so Save answers and a check never sits in checking. Asked only of the real
	 * GitHub API: the token never goes to a test server or another host.
	 */
	async function tokenStatus(t: string): Promise<number | null> {
		if ((deps.api ?? GITHUB_API) !== GITHUB_API) {
			return null;
		}

		const ms = deps.tokenWaitMs ?? 10_000;
		let timer: ReturnType<typeof setTimeout> | undefined;

		// The race ends the wait even for a fetch that ignores its signal.
		const late = new Promise<null>((done) => {
			timer = setTimeout(() => done(null), ms);
		});

		try {
			const res = await Promise.race([
				deps.fetch(`${GITHUB_API}/rate_limit`, {
					headers: { Authorization: `Bearer ${t}`, Accept: "application/vnd.github+json" },
					signal: AbortSignal.timeout(ms),
				}),
				late,
			]);

			return res?.status ?? null;
		} catch {
			return null;
		} finally {
			clearTimeout(timer);
		}
	}

	/** The last answer GitHub gave about the pasted token, and when, so requests close together ask it once. */
	let probed: { token: string; at: number; refused: boolean } | null = null;

	/**
	 * Whether GitHub refuses the pasted token now. An accepted token's answer is reused for 60 s, so Other versions and
	 * Add app do not each ask; a refusal is never reused, so a token put right is seen at once. force (a check) always asks.
	 */
	async function tokenRefused(pasted: string, force: boolean): Promise<boolean> {
		const now = deps.now().getTime();

		if (!force && probed?.token === pasted && !probed.refused && now - probed.at < 60_000) {
			return false;
		}

		const refused = (await tokenStatus(pasted)) === 401;
		probed = { token: pasted, at: now, refused };

		return refused;
	}

	/**
	 * The token for one check or search: the pasted one, unless GitHub now answers it 401 (an expired or revoked token),
	 * then gh's sign-in for this check, so a token gone stale is never worse than none. A network fault keeps the pasted one.
	 */
	async function freshToken(force = false): Promise<string | null> {
		const pasted = readToken(paths);
		const refused = pasted !== null && (await tokenRefused(pasted, force));
		const t = pasted !== null && !refused ? pasted : await ghToken(force);
		const fallback = refused ? (t ? "gh" : "none") : null;

		// Find and Other versions end with no meta of their own: a change here goes out at once.
		if (fallback !== tokenFallback) {
			tokenFallback = fallback;
			emitMeta();
		}

		return t;
	}

	/** gh's token as gh last gave it, or null when it has not been asked or gave none. See ghToken. */
	let ghKept: string | null = null;

	/**
	 * gh's sign-in token, kept between asks so a pane opening does not start gh (gh auth token takes about 55 ms). force
	 * (a check) always asks gh, so a sign-out is seen at the next check. Only a token is kept: gh missing or signed out is
	 * asked again next time. watchedFetch drops it at a 401 to a request that carried it, and saving or removing a pasted
	 * token drops it.
	 */
	async function ghToken(force: boolean): Promise<string | null> {
		if (force || ghKept === null) {
			ghKept = await githubToken(deps.run);
		}

		return ghKept;
	}

	/** deps.fetch, dropping gh's kept token when a request that carried it is answered 401 (signed out, or revoked). */
	async function watchedFetch(url: string, init?: RequestInit): Promise<Response> {
		const res = await deps.fetch(url, init);
		const kept = ghKept;

		if (res.status === 401 && kept !== null && new Headers(init?.headers).get("authorization")?.endsWith(kept)) {
			ghKept = null;
		}

		return res;
	}

	/**
	 * An app's full release list (allReleases), from memory while one read for the same repo and forge is under
	 * RELEASE_MEMORY_MS old and no check has started since; else read through the ctx that ctxFor makes (which may
	 * ask for a token first). Only a list is kept: a failure asks again next time. The forge's etag still revalidates
	 * every read that goes out.
	 */
	async function releasesOf(spec: AppSpec, ctxFor: () => Promise<KindCtx>): Promise<Array<Release> | Failure> {
		const id = JSON.stringify([spec.repo ?? "", spec.forge ?? null]);
		const now = deps.now().getTime();
		const kept = releaseMemory.get(id);

		if (kept && now - kept.at < RELEASE_MEMORY_MS && now >= kept.at) {
			return kept.list;
		}

		const list = await allReleases(spec, await ctxFor());

		if (!isFailure(list)) {
			releaseMemory.set(id, { at: now, list });
		}

		return list;
	}

	let settleTimer: ReturnType<typeof setTimeout> | null = null;

	/**
	 * Keeps one timer set to the earliest moment a settling or paused row is offered, so the row turns Ready then without
	 * a check (with "Only when I ask" there may be none for days). It re-derives those rows and sets itself again. Called
	 * after anything that can change a wait: a check's rows, a refresh, failed rows put back. The timer never keeps a
	 * process alive, so the command line still exits.
	 */
	function armSettle(): void {
		if (settleTimer) {
			clearTimeout(settleTimer);
		}

		settleTimer = null;

		// Only resting waiting rows: refresh can leave a checking or problem row alone, so its old date would fire forever.
		const next = Math.min(
			...[...apps.values()].map((a) => {
				const at = lapse(a);

				return at ? Date.parse(at) : Infinity;
			}),
		);

		if (!Number.isFinite(next)) {
			return;
		}

		// setTimeout holds at most 2^31-1 ms (about 24 days); a later moment is reached by setting it again.
		const ms = Math.min(Math.max(0, next - deps.now().getTime()) + 50, 2 ** 31 - 1);
		settleTimer = setTimeout(() => {
			settleTimer = null;
			// A pause that ran out is dropped, so the state and an export carry only pauses still running.
			const now = deps.now().getTime();

			if (Object.values(loadState(paths).pause).some((u) => !(Date.parse(u) > now))) {
				updateState(paths, (s) => {
					for (const [k, u] of Object.entries(s.pause)) {
						if (!(Date.parse(u) > now)) {
							delete s.pause[k];
						}
					}
				});
			}

			for (const a of apps.values()) {
				if (lapse(a)) {
					refresh(a.key);
				}
			}

			armSettle();
		}, ms);
		settleTimer.unref();
	}

	/** Writes what this check learned, on top of what earlier checks knew about the other apps. */
	function rememberRows(list: Array<AppSpec>, at: string): void {
		const rows = loadRows(paths);
		const listed = new Set(specs.map((s) => s.key));

		for (const key of Object.keys(rows)) {
			if (!listed.has(key)) {
				delete rows[key];
			}
		}

		for (const s of list) {
			const c = checked.get(s.key);

			if (!c) {
				delete rows[s.key];
				continue;
			}

			const { target, status, ...known } = c;

			// Its last real answer stays: it proves the app was here, and is what the row shows once the file is back.
			if (status === "missing") {
				continue;
			}

			// The target stays out (an install waits for a check), but its tag is kept for the changed-release hold.
			const tag = target?.tag ?? c.tag;
			rows[s.key] = tag === undefined ? { ...known, status, checkedAt: at } : { ...known, status, tag, checkedAt: at };
		}

		keepRows(rows);
	}

	/**
	 * Writes the new version of every app a run updated or a restore put back into the saved rows, as fresh, so `upkeep
	 * status` and the next start do not show the old one until a check. One that went to an older version than the latest
	 * (a picked one, a restore) stays ready. A row whose latest the check could not read takes the installed version as its latest, so the row
	 * never claims an unknown latest is in. A row the cache does not have is left out, and a cache that cannot be
	 * written costs nothing more.
	 */
	function rememberUpdated(done: Array<HistoryRow>): void {
		const rows = loadRows(paths);
		let changed = false;

		for (const h of done) {
			const row = rows[h.key];

			if ((h.result !== "updated" && h.result !== "restored") || !row || !h.to) {
				continue;
			}

			// The files are back and the program does not start: as a check would leave it, with the reason.
			if (h.result === "restored" && h.detail) {
				rows[h.key] = { ...row, installed: null, status: "problem", detail: h.detail };
				changed = true;
				continue;
			}

			// The version a restore put back says nothing of an unknown latest: the row stays as the check left it.
			if (h.result === "restored" && row.latest === null) {
				rows[h.key] = { ...row, installed: h.to };
				changed = true;
				continue;
			}

			const latest = row.latest ?? h.to;
			rows[h.key] = { ...row, installed: h.to, latest, status: isNewer(h.to, latest) ? "ready" : "fresh" };
			changed = true;
		}

		try {
			if (changed) {
				saveRows(paths, rows);
			}
		} catch {
			// only the next start's head start is lost
		}
	}

	// The last check's rows, so the list is there before the first check ends. No target: an install waits for a check.
	const known = loadRows(paths);
	const procsAtStart = specs.some((s) => known[s.key]) ? listProcs(deps.procRoot) : [];

	for (const spec of specs) {
		const row: KnownRow | undefined = known[spec.key];

		if (!row) {
			continue;
		}

		const { checkedAt: _at, ...last } = row;
		const c = goneFrom(spec, last) ?? last;
		checked.set(spec.key, c);
		const note = interrupted.get(spec.key);
		apps.set(spec.key, buildApp(spec, c, [], procsAtStart));

		// The row built from the cache used the interrupted install's note; the first check's row must say it too.
		if (note) {
			interrupted.set(spec.key, note);
		}
	}

	armSettle();
	checkedAt =
		Object.values(known)
			.map((r) => r.checkedAt)
			.toSorted()
			.at(-1) || null;

	const goBack = engine.restore.bind(engine);

	// One pressed beside another is refused at once. The wait ends only with the last, so a Quit that waits asks once.
	const lastEnded = async (): Promise<void> => {
		for (const r of restores) {
			// oxlint-disable-next-line no-await-in-loop -- one added meanwhile is waited for too
			await r.catch(() => null);
		}

		restores.clear();
		restoring = null;
	};

	engine.restore = (key, version) => {
		const going = goBack(key, version);
		restores.add(going);
		restoring ??= lastEnded();

		return going;
	};

	return engine;
}
