import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve as absolute } from "node:path";
import { MESSAGES } from "./shared/messages";
import type {
	AppSpec,
	AppState,
	DownloadCheck,
	EngineEvent,
	ImportAsk,
	ImportProtection,
	ImportSwitch,
	Suggestion,
} from "./shared/types";
import { SNAPSHOT_HISTORY_KEY } from "./shared/types";
import { allPacked, listBackups } from "./engine/backup";
import { COUNTDOWN_MS, powerBlocker, powerNow } from "./engine/power";
import type { PowerAction } from "./engine/power";
import { createEngine } from "./engine/engine";
import type { Engine, EngineDeps } from "./engine/engine";
import { ensureManifest, loadManifest } from "./engine/manifest";
import { realDeps } from "./engine/real";
import { CATALOGUE_URL } from "./bun/about";
import { logLine } from "./bun/log";
import { heldLine, localDay, metricsText, securityNote, statusLines, statusOf, watchLine } from "./engine/status";
import {
	claimLock,
	clearInflight,
	formatLogLine,
	loadState,
	lockHeld,
	readInflight,
	waitNote,
	releaseLock,
} from "./engine/store";
import { exportSetup, importSetup } from "./engine/transfer";
import pkg from "../package.json";

export const USAGE = [
	"Usage: upkeep <command> [--json]",
	"  check                  check every app; one line each",
	"  status [--metrics]     what the last check found, without checking; --metrics in Prometheus text format",
	"  install <key>...|--all|--auto [--then suspend|poweroff]",
	"                         an app named here skips the release wait set in Settings; --then suspends or",
	"                         powers off the PC after 60 s, only when every app updated",
	"  restore <key> [version]",
	"  history                the last 200 runs",
	"  recover                finish or undo an interrupted update; for an app of one program, how to go back",
	"  list                   the apps in apps.toml",
	"  add <name|owner/repo|link|file>",
	"  remove <key>           take an app off the list; the app stays installed",
	"  hold <key> on|off      hold an app's updates, or release a hold (also one Upkeep put on a changed release)",
	"  pause <key> <days>|off pause an app's updates for 1 to 365 days, or end the pause now",
	"  export [file]          settings and app list as one JSON file (stdout without a file)",
	"  import <file> [--yes]  replace settings and app list from an export; --yes when its apps run commands",
	"--json prints one JSON value per line instead of text.",
].join("\n");

type Out = (line: string) => void;

/** One line per app, as OK, UPDATE, HELD, BROKEN or SKIP first, so a script or a glance reads the state from the first word. */
export function checkLine(a: AppState): string {
	switch (a.status) {
		case "fresh":
		case "done":
			return a.installed ? `  OK:     ${a.name} ${a.installed}` : `  OK:     ${a.name}`;
		case "ready":
		case "manual":
			// Claude Code's plugins have no one version; their detail names the plugins that wait.
			if (a.versionless) {
				return `  UPDATE: ${a.name}${a.detail ? ` ${a.detail}` : ""}`;
			}

			return `  UPDATE: ${a.name} ${a.installed ?? "unknown"} -> ${a.latest ?? "unknown"}${securityNote(a)}`;
		// install --all passes these by, so they are not offered as updates.
		case "held":
			return heldLine(a);
		default: {
			const detail = a.detail ?? "";
			const broken = `${a.name} will not start`;

			if (detail.startsWith(broken)) {
				return `  BROKEN: ${a.name} ${detail.slice(a.name.length + 1)}`;
			}

			if (detail.startsWith("will not start")) {
				return `  BROKEN: ${a.name} ${detail}`;
			}

			return `  SKIP:   ${a.name} ${detail}`;
		}
	}
}

/** Printed for an empty list, so a first `upkeep check` or `upkeep list` says what to do instead of nothing. */
const NO_APPS = "No apps in the list yet. Add one: upkeep add <name|owner/repo|link|file>";

/** The kinds Upkeep installs from a release file, the only ones install_if_missing can install the first time. */
const RELEASE_KINDS = new Set<AppSpec["kind"]>(["appimage", "archive", "file", "deb", "rpm"]);

/** The line for an app in the list that is not on this computer: the check gives it no row, so it is said here. */
const absentLine = (a: AppSpec) =>
	`  SKIP:   ${a.name} is not installed${RELEASE_KINDS.has(a.kind) ? "; install_if_missing = true in its table lets Upkeep install it" : ""}`;

/**
 * When GitHub's hourly limit stopped a check: the time it starts over and, without a sign-in (60 requests an hour), how
 * to raise it, as the window's bar says. Null while requests are left.
 */
function rateLine(engine: Engine): string | null {
	const { rate, apps } = engine.snapshot();

	if (!rate?.resetAt || rate.remaining > 0 || !apps.some((a) => a.status === "problem")) {
		return null;
	}

	const time = new Date(rate.resetAt).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
	const raise = " Run gh auth login, or paste a GitHub token in the window's Settings, to raise it to 5,000 an hour.";

	return `GitHub's hourly limit for this network is used up until ${time}.${rate.limit > 60 ? "" : raise}`;
}

/** The line `install` prints for an event, or null for events a person has no use for (a working app, for instance). */
function eventLine(e: EngineEvent): string | null {
	if (e.type === "log") {
		return formatLogLine(e.line);
	}

	if (e.type === "app" && ["queued", "working", "done", "failed", "rolled_back", "stopped"].includes(e.app.status)) {
		// A waiting app whose file came early already has its log line ("Downloaded ahead of its turn.").
		if (e.app.status === "working" || (e.app.status === "queued" && e.app.downloaded)) {
			return null;
		}

		const to = e.app.status === "done" ? ` ${e.app.installed ?? ""}` : "";

		return `[${e.app.key}] ${e.app.status}${to}${e.app.detail ? ` ${e.app.detail}` : ""}`;
	}

	return null;
}

/**
 * Prints one line per app as its check ends, then a WATCH line for each app with a sign since its update (in JSON,
 * one {key, watch} object each). An app's problem is a line, not a failed check; a table apps.toml cannot read is
 * named last and makes it exit 1, as list does.
 */
async function check(engine: Engine, deps: EngineDeps, json: boolean, out: Out): Promise<number> {
	// A table apps.toml cannot read is skipped by the check, so it is named here and the exit says so, as list does.
	const { apps, errors } = loadManifest(ensureManifest(deps.paths, deps.seedManifest));
	const printed = new Set<string>();

	const off = engine.subscribe((e) => {
		if (e.type !== "app" || e.app.status === "checking" || printed.has(e.app.key)) {
			return;
		}

		printed.add(e.app.key);
		out(json ? JSON.stringify(e.app) : checkLine(e.app));
	});

	await engine.check();
	await engine.idle();
	off();

	if (!json) {
		for (const a of apps.filter((x) => !printed.has(x.key))) {
			out(absentLine(a));
		}

		const rate = rateLine(engine);

		if (rate) {
			out(rate);
		}

		if (apps.length === 0 && errors.length === 0) {
			out(NO_APPS);
		}
	}

	// After every row: the look at apps on probation runs once the rows are in.
	for (const a of engine.snapshot().apps) {
		if (a.watch) {
			out(json ? JSON.stringify({ key: a.key, watch: a.watch }) : watchLine({ ...a, watch: a.watch }));
		}
	}

	for (const e of errors) {
		out(json ? JSON.stringify({ problem: e }) : `apps.toml: ${e}`);
	}

	return errors.length > 0 ? 1 : 0;
}

/** The signals install turns into Stop now: Ctrl-C, a kill or systemd's stop, and the terminal closing. */
type StopSignal = "SIGINT" | "SIGTERM" | "SIGHUP";

/** Where install and restore hear Ctrl-C, SIGTERM and SIGHUP, and how it quits at once; tests pass a fake that raises them. */
export type Signals = {
	on(name: StopSignal, fn: () => void): void;
	off(name: StopSignal, fn: () => void): void;
	exit(code: number): void;
};

/** Calls fn at each Ctrl-C, SIGTERM and SIGHUP; returns the function that stops listening. */
function onStopSignals(signals: Signals, fn: () => void): () => void {
	const names: Array<StopSignal> = ["SIGINT", "SIGTERM", "SIGHUP"];

	for (const n of names) {
		signals.on(n, fn);
	}

	return () => {
		for (const n of names) {
			signals.off(n, fn);
		}
	};
}

/**
 * Between the check and the run's first app: starting is set while engine.install() recovers an earlier interrupted
 * update and claims the lock; pending records a press that came then, to be turned into Stop now once the run starts.
 */
export type Starting = { starting: boolean; pending: boolean };

/**
 * The first Ctrl-C, SIGTERM or SIGHUP during an install is Stop now: the current app is put back and the rest do not
 * start. A second one ends the step in progress (TERM, then KILL after 5 s) and quits, which can leave that app
 * half-installed; a step that runs as root cannot be ended from here, so it keeps running and the line says so. During
 * the check before the install nothing is being changed, so the first one quits at once. While the install starts (it
 * may be finishing an earlier interrupted update) the first one waits for that, then stops before any app; a second
 * one quits mid-recovery. Returns the function that stops listening.
 */
export function stopOnSignal(
	engine: Pick<Engine, "snapshot" | "stopNow" | "endStep">,
	signals: Signals,
	out: Out,
	gate: Starting,
): () => void {
	let quitting = false;

	const onSignal = () => {
		const run = engine.snapshot().run;
		const name = engine.snapshot().apps.find((a) => a.key === run.currentKey)?.name ?? "the current app";

		if (gate.starting && run.phase !== "installing") {
			if (gate.pending) {
				out("Quit while an earlier interrupted update was being finished or undone. Run upkeep recover.");

				signals.exit(130);

				return;
			}

			gate.pending = true;
			out("Stopping: no app will be installed. Press Ctrl-C again to quit at once.");

			return;
		}

		if (run.phase !== "installing") {
			signals.exit(130);

			return;
		}

		if (run.stoppingNow) {
			// Children run in their own process groups, so the terminal's Ctrl-C never reached the step: end it here.
			if (quitting) {
				return;
			}

			quitting = true;
			void engine.endStep().then((left) => {
				// With no step left to end, the put-back may already have finished: say so rather than assume it did not.
				out(
					left === null
						? `Quit while ${name} was being stopped. Run upkeep recover to make sure it is back in place.`
						: left.root
							? `Quit before ${name} was put back. ${left.step} runs as root and is still running; run upkeep recover once it ends.`
							: `Quit before ${name} was put back. Run upkeep recover.`,
				);

				signals.exit(130);

				return;
			});

			return;
		}

		out(`Stopping: putting ${name} back. Press Ctrl-C again to quit at once, which can leave ${name} half-installed.`);
		engine.stopNow();
	};

	return onStopSignals(signals, onSignal);
}

/**
 * `--then <action>` taken out of install's arguments. Only suspend and poweroff are taken; any other value, or none,
 * is an error, so a typo never runs the install without the action asked for.
 */
export function thenOf(args: Array<string>): { action: PowerAction | null; rest: Array<string> } | { error: string } {
	const at = args.indexOf("--then");

	if (at === -1) {
		return { action: null, rest: args };
	}

	const value = args[at + 1];

	if (value !== "suspend" && value !== "poweroff") {
		return { error: `--then takes suspend or poweroff, not ${value ?? "nothing"}.` };
	}

	const rest = args.filter((_, i) => i !== at && i !== at + 1);

	if (rest.includes("--then")) {
		return { error: "--then is given once." };
	}

	return { action: value, rest };
}

/**
 * The countdown after a clean install with --then: one line, then logind is asked after 60 s unless Ctrl-C, SIGTERM
 * or SIGHUP comes first, which cancels it and leaves the PC on. Exits 0 when cancelled or when logind took the call,
 * 1 when it refused. `wait` is the countdown's sleep; tests pass one that never ends or ends at once.
 */
export async function powerAfter(
	action: PowerAction,
	run: EngineDeps["run"],
	json: boolean,
	out: Out,
	signals: Signals,
	wait: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms),
): Promise<number> {
	const seconds = COUNTDOWN_MS / 1000;

	const say = (text: string, value: { in?: number; cancelled?: boolean; refused?: string }) =>
		out(json ? JSON.stringify({ after: action, ...value }) : text);

	say(`${action === "suspend" ? "Suspending" : "Shutting down"} in ${seconds} s. Press Ctrl-C to cancel.`, {
		in: seconds,
	});
	const { promise: cancelled, resolve } = Promise.withResolvers<boolean>();
	const cancel = () => resolve(true);
	const unlisten = onStopSignals(signals, cancel);

	let stop: boolean;

	try {
		stop = await Promise.race([wait(COUNTDOWN_MS).then(() => false), cancelled]);
	} finally {
		unlisten();
	}

	if (stop) {
		say("Cancelled. The PC stays on.", { cancelled: true });

		return 0;
	}

	const refused = await powerNow(run, action);

	if (refused === null) {
		return 0;
	}

	say(`The system refused to ${action === "suspend" ? "suspend" : "shut down"}: ${refused}`, { refused });

	return 1;
}

/**
 * Checks first, then installs the named apps, or all ready ones with `--all`, or the automatic ones with `--auto`. An
 * app named by key skips the release wait, as Install now anyway does in the window; --all and --auto keep it. Exits 0
 * only when every result is "updated". With `after`, a run where every app updated ends in a countdown to that action;
 * any other run, automatic apps that waited included, leaves the PC as it is and says so.
 */
async function install(
	engine: Engine,
	deps: EngineDeps,
	args: Array<string>,
	json: boolean,
	out: Out,
	signals: Signals,
	after: PowerAction | null,
): Promise<number> {
	const gate: Starting = { starting: false, pending: false };
	const unlisten = stopOnSignal(engine, signals, out, gate);
	let code: number;

	try {
		code = await installRun(engine, deps, args, json, out, gate);
	} finally {
		unlisten();
	}

	if (!after) {
		return code;
	}

	// Ctrl-C during the run was Stop now; from here on it cancels the countdown instead.
	if (code === 0 && powerBlocker(engine.snapshot().run, false) === null) {
		return powerAfter(after, deps.run, json, out, signals);
	}

	const not = after === "suspend" ? "suspending" : "shutting down";
	out(json ? JSON.stringify({ after, cancelled: true }) : `Not ${not}: not every app updated.`);

	return code;
}

/** install's body, with Ctrl-C already turned into Stop now; a press while the install starts stops it once started. */
async function installRun(
	engine: Engine,
	deps: EngineDeps,
	args: Array<string>,
	json: boolean,
	out: Out,
	gate: Starting,
): Promise<number> {
	await engine.check();
	await engine.idle();
	const auto = args.includes("--auto");
	// An app named by key skips the release wait; --all and --auto keep it.
	const named = !args.includes("--all") && !auto;
	const keys = args.includes("--all") ? engine.readyKeys(false) : args;

	const off = engine.subscribe((e) => {
		if (json) {
			out(JSON.stringify(e));
		} else {
			const line = eventLine(e);

			if (line) {
				out(line);
			}
		}
	});

	const unknown = named ? sayNotReady(engine, deps, keys, json, out) : false;
	const rate = json ? null : rateLine(engine);

	if (rate) {
		out(rate);
	}

	gate.starting = true;

	const r: Awaited<ReturnType<Engine["installAuto"]>> = auto
		? await engine.installAuto()
		: await engine.install(keys, named);

	gate.starting = false;

	// Waiting for an unmetered connection or mains power is the setting working, not a failure.
	if (r.wait) {
		off();
		const reason = `Automatic updates wait: ${r.wait === "metered" ? "the connection is metered" : "on battery"}.`;
		out(json ? JSON.stringify({ started: false, wait: r.wait, reason }) : reason);

		return 0;
	}

	// Pressed during the recovery or setup: the run stops before its first app.
	if (r.started && gate.pending) {
		engine.stopNow();
	}

	if (!r.started) {
		off();
		const reason = r.reason ?? "Nothing to install.";
		const wait = waiting(deps.paths);
		out(json ? JSON.stringify({ started: false, reason }) : wait ? `${reason}\n${wait}` : reason);

		return 1;
	}

	await engine.idle();
	off();
	const results = engine.snapshot().run.results;

	return !unknown && results.length > 0 && results.every((x) => x.result === "updated") ? 0 : 1;
}

/**
 * Before an install of named apps: says why each one that has no update to install will not run, so "Nothing to
 * install." never stands alone: its row as check prints it, that it is not installed, or that the list has no such key.
 * Returns true when a key is not in the list, which makes the install exit 1 though the other apps still install.
 */
function sayNotReady(engine: Engine, deps: EngineDeps, keys: Array<string>, json: boolean, out: Out): boolean {
	const { apps } = loadManifest(ensureManifest(deps.paths, deps.seedManifest));
	const rows = engine.snapshot().apps;
	let unknown = false;

	for (const key of keys) {
		const spec = apps.find((a) => a.key === key);
		const row = rows.find((a) => a.key === key);

		if (!spec) {
			unknown = true;
			out(json ? JSON.stringify({ key, ok: false, detail: MESSAGES.noAppInList(key) }) : MESSAGES.noAppInList(key));
		} else if (!json && (!row || row.status === "missing")) {
			// Asked to install, a missing app reads as any app that is not here: the line says what would install it.
			out(absentLine(spec));
		} else if (!json && row && row.status !== "ready" && !row.settles) {
			out(checkLine(row));
		}
	}

	return unknown;
}

/** Puts back a named version, or the newest restore point when none is named. Exits 1 when there is none or the restore fails, after the lines that say why: no file keeps a restore's log. */
async function restore(
	engine: Engine,
	deps: EngineDeps,
	key: string,
	version: string | undefined,
	json: boolean,
	out: Out,
	signals: Signals,
): Promise<number> {
	const v = version ?? listBackups(deps.paths, key)[0]?.version;

	if (!v) {
		out(
			json
				? JSON.stringify({ key, ok: false, detail: `No restore point for ${key}.` })
				: `No restore point for ${key}.`,
		);

		return 1;
	}

	const said: Array<string> = [];

	const off = engine.subscribe((e) => {
		if (e.type === "log") {
			said.push(formatLogLine(e.line));
		}
	});

	let pressed = false;

	// Stopped half way the app is of two versions, so the first Ctrl-C lets the restore end.
	const unlisten = onStopSignals(signals, () => {
		const quits = pressed;
		pressed = true;

		if (!json) {
			out(
				quits
					? `Quit before ${v} was back in place. Run upkeep recover.`
					: `Putting ${v} back first. Press Ctrl-C again to quit at once, which can leave ${key} between two versions.`,
			);
		}

		if (quits) {
			signals.exit(130);
		}
	});

	const r = await engine.restore(key, v);
	unlisten();
	off();

	if (!json && !r.ok) {
		said.forEach(out);
	}

	if (json) {
		out(JSON.stringify({ key, version: v, ...r }));
	} else {
		out(r.ok ? `Restored ${v}.` : (r.detail ?? "Restore failed."));
	}

	return r.ok ? 0 : 1;
}

const RESULT_TEXT = {
	updated: "Updated",
	failed: "Failed",
	rolled_back: "Put back",
	stopped: "Stopped",
	restored: "Restored",
	cleaned: "Cleaned",
	skipped: "Skipped",
} as const;

/** What a put-back waits for, as its row says it, and the command that goes on; null when none waits for a person. */
function waiting(paths: EngineDeps["paths"]): string | null {
	const note = waitNote(readInflight(paths));

	return note && `${note} Or run upkeep recover.`;
}

/**
 * Finishes or undoes an update an interrupted run left behind, one line per app: a built one, or one of several
 * programs that may be of two versions. Exits 0 when every app was put back or there was nothing to do, 1 when one could
 * not be put back or another Upkeep's run holds the lock. Any other app's update is not undone here: it is named with
 * the command that puts the old version back.
 */
async function recover(deps: EngineDeps, json: boolean, out: Out): Promise<number> {
	const { paths } = deps;
	const cut = readInflight(paths);
	const engine = createEngine(deps);
	const done = await engine.recover(true);
	const left = readInflight(paths);

	// The marker of one program is still there, for the note; said here, it has served. A lock refused is another run's.
	if (cut && !cut.tree && done.length === 0 && (!left || claimLock(paths, process.pid, deps.procRoot))) {
		if (left) {
			// A check keeps the row of a tool that is gone by its marker (one that names no file), and ends it itself.
			if (left.dest) {
				clearInflight(paths);
			}

			releaseLock(paths);
		}

		const name = engine.snapshot().apps.find((a) => a.key === cut.key)?.name ?? cut.key;

		const back = cut.backupVersion
			? ` To go back to ${cut.backupVersion}, run upkeep restore ${cut.key} ${cut.backupVersion}.`
			: "";

		out(
			json
				? JSON.stringify({ busy: false, apps: [{ key: cut.key, name, version: cut.backupVersion, ok: false }] })
				: `${name}: its update was interrupted. Check that it still starts.${back}`,
		);

		return 1;
	}

	if (json) {
		const busy = done.length === 0 && left;
		out(JSON.stringify({ busy: Boolean(busy), apps: done }));

		return busy || !done.every((r) => r.ok) ? 1 : 0;
	}

	// recover() answers nothing both when there is nothing to do and when another process's run holds the lock.
	if (done.length === 0 && left) {
		out("Another Upkeep run is in progress. Try again when it ends.");

		return 1;
	}

	if (done.length === 0) {
		out("Nothing to recover.");
	}

	for (const r of done) {
		const back = r.version ? `put back ${r.version}` : MESSAGES.interruptedCheckStarts(r.name);
		out(`${r.name}: ${r.ok ? back : (waiting(paths) ?? "could not be put back. See the log.")}`);
	}

	return done.every((r) => r.ok) ? 0 : 1;
}

/**
 * What the last check found, read from the rows the engine saved, and whether a run holds the lock: no network, no
 * check, nothing installed. Text, one JSON object with --json, or Prometheus's text format with --metrics. Exits 0,
 * and 1 when no check has run yet, so a script can tell "nothing ready" from "nothing known"; --metrics always exits
 * 0, since its check time of 0 says the same and a collector's file is written with `&&`.
 */
function status(
	engine: Engine,
	paths: EngineDeps["paths"],
	seed: string,
	json: boolean,
	metrics: boolean,
	out: Out,
): number {
	const s = statusOf(engine.snapshot(), lockHeld(paths), loadManifest(ensureManifest(paths, seed)).apps);

	if (metrics) {
		out(metricsText(s).trimEnd());

		return 0;
	}

	if (json) {
		out(JSON.stringify(s));
	} else {
		for (const line of statusLines(s)) {
			out(line);
		}
	}

	return s.checkedAt === null ? 1 : 0;
}

/** Prints the last 200 runs, in the order the engine returns them. Always exits 0. */
function history(engine: Engine, json: boolean, out: Out): number {
	const rows = engine.history(200);

	if (json) {
		for (const r of rows) {
			out(JSON.stringify(r));
		}

		return 0;
	}

	if (rows.length === 0) {
		out("No runs yet.");
	}

	for (const r of rows) {
		// A Cleanup row has no versions: what it freed stands in their place, and nothing when that went unmeasured
		// (apt does not say what autoremove freed). The snapshot before a System install has none either, and one
		// taken reads as Taken.
		const snapshot = r.key === SNAPSHOT_HISTORY_KEY;

		const what =
			r.freed !== undefined
				? r.freed > 0
					? ` freed ${r.freed} bytes`
					: ""
				: snapshot
					? ""
					: ` ${r.from ?? "?"} to ${r.to ?? "?"}`;

		const result = snapshot && r.result === "updated" ? "Taken" : RESULT_TEXT[r.result];
		const checked = r.checked ? ` (${CHECKED_TEXT[r.checked]})` : "";
		out(`${r.at} ${r.name}${what} ${result}${r.detail ? ` ${r.detail}` : ""}${checked}`);
	}

	return 0;
}

/** The apps in apps.toml, read without a check: one line each, or one JSON object each. Problems in the file are named. */
function list(deps: EngineDeps, json: boolean, out: Out): number {
	const { apps, errors } = loadManifest(ensureManifest(deps.paths, deps.seedManifest));

	for (const a of apps) {
		out(json ? JSON.stringify(a) : `${a.key}  ${a.name}  ${a.kind}${a.repo ? `  ${a.repo}` : ""}`);
	}

	for (const e of errors) {
		out(json ? JSON.stringify({ problem: e }) : `apps.toml: ${e}`);
	}

	if (!json && apps.length === 0 && errors.length === 0) {
		out(NO_APPS);
	}

	return errors.length > 0 ? 1 : 0;
}

/** Whether path, from the folder the command runs in, is a file. */
const isFile = (path: string) => statSync(absolute(path), { throwIfNoEntry: false })?.isFile() ?? false;

/**
 * What add looks up for input. The engine takes a file by its full path only, since the window has no folder of its
 * own, so ./tool and Downloads/tool are completed here from the folder the command runs in. A path to a file wins over
 * a repo of the same spelling; a bare name stays a name (see add).
 */
function addInput(input: string): string {
	return /^\.{1,2}\//.test(input) || (input.includes("/") && isFile(input)) ? absolute(input) : input;
}

/**
 * The suggestion `add` may write without asking: suggest() answers at most one, and it counts when it is sure (a
 * repo, a link, a file that names its source) or comes from the catalogue. A repo guessed from a file's name is not.
 */
export function pickSure(suggestions: Array<Suggestion>): Suggestion | null {
	const [found] = suggestions;

	return found && (found.confidence === "sure" || found.source === "catalogue") ? found : null;
}

/**
 * Adds one app the way Add app does, from a catalogue name, a repo, a link or a file. Only a sure match is added: a
 * file whose repo was only guessed from its name is named and not added, so an agent never adds the wrong app. What
 * else already keeps it up to date (a Flatpak, a Snap, another table) is printed after, as a note.
 */
async function add(engine: Engine, input: string, json: boolean, out: Out): Promise<number> {
	let answer = await engine.suggest(addInput(input));

	// A bare name nobody knows may be a file in this folder (tool.AppImage).
	if (answer.suggestions.length === 0 && !input.includes("/") && isFile(input)) {
		answer = await engine.suggest(absolute(input));
	}

	const { suggestions, problem } = answer;
	const [found] = suggestions;
	// A moved app's file is told as that, also when its name leaves a doubt: nothing is added for it.
	const pick = found?.moved ? found : pickSure(suggestions);

	if (!pick) {
		const reason =
			problem ??
			// A file whose source could not be told, or not now (GitHub's limit): there is no repo to call a guess.
			(found && !found.spec.repo ? found.problem : undefined) ??
			(found?.spec.kind === "source"
				? `${input} has no release file for this machine. Upkeep drafted a source build, which is a guess: read its steps (--json shows the table) and add it from the window's Add app.`
				: found
					? `${input} looks like ${found.spec.repo ?? found.spec.name}, but that is a guess; add the repo by name.`
					: `Nothing found for ${input}.`);

		if (json) {
			out(JSON.stringify({ added: [], problem: reason, candidate: found?.spec ?? null }));
		} else {
			out(reason);
		}

		return 1;
	}

	// A sure match Add app refuses (a script or another tool at its install path, already in the list) is refused here too.
	if (pick.problem) {
		if (json) {
			out(JSON.stringify({ added: [], problem: pick.problem, candidate: pick.spec }));
		} else {
			out(pick.problem);
		}

		return 1;
	}

	// The app is in the list and only its path is out of date: correcting it is asked for in the window, never done here.
	if (pick.moved) {
		if (json) {
			out(JSON.stringify({ added: [], problem: pick.why, candidate: pick.spec, moved: pick.moved }));
		} else {
			out(`${pick.why} Give the file to Add app in the window to correct it.`);
		}

		return 1;
	}

	const r = await engine.addApps([pick.spec]);

	// What else already keeps the app up to date, as Add app's card says it: a note, never a refusal.
	if (json) {
		out(JSON.stringify(pick.also ? { ...r, also: pick.also } : r));
	} else {
		for (const k of r.added) {
			out(`Added ${k}.`);
		}

		for (const line of pick.also ?? []) {
			out(`Note: ${line}`);
		}

		for (const p of r.problems) {
			out(`${p.key}: ${p.detail}`);
		}
	}

	return r.added.length > 0 ? 0 : 1;
}

/** How history's text line says a download was checked. */
const CHECKED_TEXT = {
	digest: "SHA-256 matches the forge",
	sums: "matches the checksum file",
	size: "size checked only",
	none: "download not checked",
} satisfies Record<DownloadCheck, string>;

/** Holds an app's updates or releases its hold, as the window's button does; on or off is required, and an unknown key fails. */
function hold(engine: Engine, key: string, to: string, json: boolean, out: Out): number {
	const ok = engine.setHold(key, to === "on");

	if (json) {
		out(JSON.stringify({ key, held: to === "on", ok }));
	} else {
		out(ok ? (to === "on" ? `Holding ${key}.` : `Released the hold on ${key}.`) : MESSAGES.noAppInList(key));
	}

	return ok ? 0 : 1;
}

/**
 * Pauses an app's updates for a whole number of days, or ends the pause with off, as the window's Pause for and
 * Resume now do. Only plain digits from 1 to 365 count (never 0x7, 1e1 or " 7 "); a held app is refused, as a hold
 * wins over a pause. A refusal or an unknown key writes nothing.
 */
function pause(engine: Engine, paths: EngineDeps["paths"], key: string, to: string, json: boolean, out: Out): number {
	const days = to === "off" ? null : /^\d+$/.test(to) ? Number(to) : Number.NaN;

	if (days !== null && !(days >= 1 && days <= 365)) {
		out(json ? JSON.stringify({ key, ok: false }) : "pause takes a number of days from 1 to 365, or off.");

		return 2;
	}

	const ok = engine.setPause(key, days);
	const until = ok && days !== null ? (loadState(paths).pause[key] ?? null) : null;

	if (json) {
		out(JSON.stringify({ key, until, ok }));
	} else if (!ok) {
		out(engine.isHeld(key) ? `${key} is held. Release the hold first, then pause it.` : MESSAGES.noAppInList(key));
	} else {
		out(until ? `Paused ${key} until ${localDay(until)}.` : `Resumed ${key}.`);
	}

	return ok ? 0 : 1;
}

/** Takes an app off the list. The app itself, its files and its restore points stay. */
async function remove(engine: Engine, key: string, json: boolean, out: Out): Promise<number> {
	const r = await engine.removeApp(key);

	if (json) {
		out(JSON.stringify({ key, ...r }));
	} else {
		out(r.ok ? `Removed ${key}.` : (r.detail ?? `Could not remove ${key}.`));
	}

	return r.ok ? 0 : 1;
}

/**
 * Writes the setup as one JSON file, or prints it when no file is named: indented for a person, on one line with
 * --json. With a file and --json, the answer is {"ok", "file"} or {"ok": false, "problem"}.
 */
function exportTo(deps: EngineDeps, file: string | undefined, json: boolean, out: Out): number {
	const setup = exportSetup(deps.paths, deps.seedManifest, deps.now());

	if (file === undefined) {
		out(json ? JSON.stringify(setup) : JSON.stringify(setup, null, "\t"));

		return 0;
	}

	try {
		writeFileSync(file, `${JSON.stringify(setup, null, "\t")}\n`);
	} catch (error) {
		const problem = `Could not write ${file}: ${error instanceof Error ? error.message : String(error)}`;
		out(json ? JSON.stringify({ ok: false, problem }) : problem);

		return 1;
	}

	out(json ? JSON.stringify({ ok: true, file }) : `Exported to ${file}.`);

	return 0;
}

/** Says why a command did nothing, as text or as {"ok": false, "problems"} under --json. Always exit code 1. */
function refuse(problem: string, json: boolean, out: Out): number {
	out(json ? JSON.stringify({ ok: false, problems: [problem] }) : problem);

	return 1;
}

/** The window's names for what an import may turn on, in the English the command line prints. */
const SWITCH_NAME = {
	notify: "Notify when updates are ready",
	checkAtLogin: "Start at login",
	selfAuto: "Update Upkeep automatically",
	upkeepCommand: "Add the upkeep command",
	waitExceptSecurity: "Wait before offering a new release: except security fixes",
	notesReader: "Read release notes with a model",
	system: "Show system updates",
	systemInstall: "Install system updates from Upkeep",
	snapshotBeforeSystem: "Take a snapshot before system updates",
	cleanup: "Show Cleanup",
	devCaches: "Include developer caches",
} satisfies Record<ImportSwitch, string>;

const PROTECTION_NAME = {
	waitUnmetered: "Hold automatic app updates on mobile data or battery",
} satisfies Record<ImportProtection, string>;

/**
 * The ask as text: each app that runs commands with every command it runs, how many plain apps come with it, then
 * each setting the file turns on that is off here, a release wait it shortens, and a notice address it sets. A file that only turns settings on prints no app header.
 */
function printAsk(file: string, ask: ImportAsk, out: Out): void {
	if (ask.apps.length > 0) {
		out(`${file} has apps that run these commands on this computer:`);
	}

	for (const a of ask.apps) {
		out(`  ${a.name} (${a.key})`);

		for (const c of a.commands) {
			out(`    ${c}`);
		}
	}

	if (ask.apps.length > 0 && ask.plain > 0) {
		out(
			ask.plain === 1
				? "and 1 app that only installs its release files, without root."
				: `and ${ask.plain} apps that only install their release files, without root.`,
		);
	}

	if (ask.turnsOn.length > 0) {
		out(`${file} turns on these settings on this computer:`);
	}

	for (const k of ask.turnsOn) {
		out(`  ${SWITCH_NAME[k]}`);
	}

	if (ask.turnsOff.length > 0) {
		out(`${file} turns off these settings on this computer:`);
	}

	for (const k of ask.turnsOff) {
		out(`  ${PROTECTION_NAME[k]}`);
	}

	if (ask.waitDays) {
		out(`${file} shortens this setting on this computer:`);
	}

	if (ask.waitDays) {
		out(`  Wait before offering a new release: ${waitWords(ask.waitDays.from)} -> ${waitWords(ask.waitDays.to)}`);
	}

	if (ask.webhook) {
		out(`${file} sends Upkeep's notices, with the app list, to this address:`);
	}

	if (ask.webhook) {
		out(`  ${ask.webhook}`);
	}
}

/** A release wait as Settings words it, in English: "Off", "1 day", "3 days". */
const waitWords = (d: number) => (d === 0 ? "Off" : d === 1 ? "1 day" : `${d} days`);

/**
 * Replaces the setup from an export, holding the run lock so no install runs while the files change. A list with apps
 * that run commands writes nothing without sure (--yes): it prints every such app with its commands, or the ask as
 * {"ok": false, "ask"} under --json, and exits 1, so a script that did not read the list never runs what it carries.
 * With --yes the same list is printed before the result, so a log records what came in, and the result names the
 * apps whose automatic installs came in off.
 */
function importFrom(deps: EngineDeps, file: string, sure: boolean, json: boolean, out: Out): number {
	let text: string;

	try {
		text = readFileSync(file, "utf8");
	} catch (error) {
		return refuse(`Could not read ${file}: ${error instanceof Error ? error.message : String(error)}`, json, out);
	}

	let mine: boolean;

	try {
		mine = claimLock(deps.paths);
	} catch (error) {
		return refuse(`Could not take the run lock: ${error instanceof Error ? error.message : String(error)}`, json, out);
	}

	if (!mine) {
		return refuse(MESSAGES.importDuringRun(), json, out);
	}

	try {
		let r = importSetup(deps.paths, deps.seedManifest, text, deps.now());

		if ("ask" in r && sure) {
			if (!json) {
				printAsk(file, r.ask, out);
			}

			r = importSetup(deps.paths, deps.seedManifest, text, deps.now(), true);
		}

		if (json) {
			out(JSON.stringify(r));
		} else if (r.ok) {
			out(`Imported ${r.apps} apps. The files it replaced are kept beside them as .pre-import-<time>.`);

			if (r.autoOff.length > 0) {
				out(
					`Automatic installs came in off for ${r.autoOff.join(", ")}: new here or changed from this computer's table.`,
				);
			}
		} else if ("ask" in r) {
			printAsk(file, r.ask, out);
			out("Nothing was changed. Read the list, then run it again with --yes to import.");
			out("Automatic installs come in off for every app that is new here or differs from this computer's table.");
		} else {
			for (const p of r.problems) {
				out(p);
			}
		}

		return r.ok ? 0 : 1;
	} finally {
		releaseLock(deps.paths);
	}
}

/** The options each command takes beside --json. Any other word that starts with a dash is refused, never a key or a file. */
const OPTIONS = new Map([
	["install", ["--all", "--auto", "--then"]],
	["status", ["--metrics"]],
	["import", ["--yes"]],
]);

/** Runs one command line. Returns the exit code. An error no command answers itself (a full disk under a setting) is said in its own words. */
export async function main(
	argv: Array<string>,
	deps: EngineDeps,
	out: Out = logLine,
	signals: Signals = process,
): Promise<number> {
	try {
		return await dispatch(argv, deps, out, signals);
	} catch (error) {
		return refuse(error instanceof Error ? error.message : String(error), argv.includes("--json"), out);
	}
}

/**
 * Hands one command line to its command. An option the command does not take is a usage error before anything
 * runs, so `install fd --dry-run` installs nothing and `export --help` writes no file of that name.
 */
async function dispatch(argv: Array<string>, deps: EngineDeps, out: Out, signals: Signals): Promise<number> {
	const [cmd, ...rest] = argv;
	const json = rest.includes("--json");
	const args = rest.filter((a) => a !== "--json");

	if (cmd === "help" || argv.includes("--help") || argv.includes("-h")) {
		out(USAGE);

		return 0;
	}

	const odd = args.find((a) => a.startsWith("-") && !OPTIONS.get(cmd ?? "")?.includes(a));

	if (odd) {
		out(`${cmd} has no option ${odd}.`);
		out(USAGE);

		return 2;
	}

	if (cmd === "check" && args.length === 0) {
		return check(createEngine(deps), deps, json, out);
	}

	if (cmd === "install") {
		const t = thenOf(args);

		if ("error" in t) {
			out(t.error);
			out(USAGE);

			return 2;
		}

		if (t.rest.length > 0) {
			return install(createEngine(deps), deps, t.rest, json, out, signals, t.action);
		}
	}

	if (cmd === "restore" && (args.length === 1 || args.length === 2) && args[0]) {
		return restore(createEngine(deps), deps, args[0], args[1], json, out, signals);
	}

	if (cmd === "status" && args.filter((a) => a !== "--metrics").length === 0) {
		return status(createEngine(deps), deps.paths, deps.seedManifest, json, args.includes("--metrics"), out);
	}

	if (cmd === "history" && args.length === 0) {
		return history(createEngine(deps), json, out);
	}

	if (cmd === "recover" && args.length === 0) {
		return recover(deps, json, out);
	}

	if (cmd === "list" && args.length === 0) {
		return list(deps, json, out);
	}

	if (cmd === "add" && args.length === 1 && args[0]) {
		return add(createEngine(deps), args[0], json, out);
	}

	if (cmd === "remove" && args.length === 1 && args[0]) {
		return remove(createEngine(deps), args[0], json, out);
	}

	if (cmd === "hold" && args.length === 2 && args[0] && (args[1] === "on" || args[1] === "off")) {
		return hold(createEngine(deps), args[0], args[1], json, out);
	}

	if (cmd === "pause" && args.length === 2 && args[0] && args[1]) {
		return pause(createEngine(deps), deps.paths, args[0], args[1], json, out);
	}

	if (cmd === "export" && args.length <= 1) {
		return exportTo(deps, args[0], json, out);
	}

	if (cmd === "import") {
		const files = args.filter((a) => a !== "--yes");

		if (files.length === 1 && files[0]) {
			return importFrom(deps, files[0], args.includes("--yes"), json, out);
		}
	}

	out(USAGE);

	return 2;
}

if (import.meta.main) {
	const code = await main(process.argv.slice(2), {
		...realDeps(
			process.env,
			join(import.meta.dir, "../manifest/apps.toml"),
			join(import.meta.dir, "../catalogue"),
			CATALOGUE_URL,
		),
		version: pkg.version,
	});

	// An update packs the older restore points after it reports; exiting first would leave them plain until the next one.
	await allPacked();
	process.exit(code);
}
