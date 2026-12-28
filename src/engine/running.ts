import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { AppSpec } from "../shared/types";

/** A /proc file's text, or null when the process is gone or the file is not ours to read. */
function textOf(file: string): string | null {
	try {
		return readFileSync(file, "utf8");
	} catch {
		return null;
	}
}

/**
 * A process's state letter and parent pid from /proc/<pid>/stat: both null when it is gone, the parent also for pid 1.
 * "D" is uninterruptible sleep: a process stuck on a dying FUSE mount, whose cmdline read can block the reader until
 * the mount gives up.
 */
function statOf(dir: string) {
	const stat = textOf(join(dir, "stat"));
	const [state = "", ppid] = stat?.slice(stat.lastIndexOf(")") + 2).split(" ", 2) ?? [];

	return { state: state || null, parent: Number(ppid) > 0 ? Number(ppid) : null };
}

/** The parent pid of one process. */
const parentOf = (pid: number, procRoot: string) => statOf(join(procRoot, String(pid))).parent;

/** One process as a listing found it: its command line, its name and where its exe link points. */
export type Proc = { pid: number; parent: number | null; args: Array<string>; comm: string | null; exe: string | null };

/**
 * Every process, read once, for a caller that asks about many apps (a check, the rows at start): reading all of /proc
 * for each row took seconds with a long list. It shows the moment it was read, so a caller about to act on one app
 * (an install, Restart now) lets isRunning read its own. A process stuck in uninterruptible sleep is listed without
 * its command line.
 */
export function listProcs(procRoot = "/proc"): Array<Proc> {
	let entries: Array<string>;

	try {
		entries = readdirSync(procRoot);
	} catch {
		return [];
	}

	return entries
		.filter((e) => /^\d+$/.test(e))
		.map((e) => {
			const dir = join(procRoot, e);
			const { state, parent } = statOf(dir);

			return {
				pid: Number(e),
				parent,
				args: state === "D" ? [] : (textOf(join(dir, "cmdline"))?.split("\0") ?? []),
				comm: textOf(join(dir, "comm"))?.trim() ?? null,
				exe: exeOf(dir),
			};
		});
}

/** Whether a process called comm has dir, or a folder below it, as its working directory. */
export function worksIn(comm: string, dir: string, procRoot = "/proc"): boolean {
	const top = real(dir) ?? dir;

	return listProcs(procRoot).some((p) => {
		if (p.comm !== comm) {
			return false;
		}

		const cwd = real(join(procRoot, String(p.pid), "cwd"));

		return cwd !== null && (cwd === top || cwd.startsWith(`${top}/`));
	});
}

/** Where /proc/<pid>/exe points, read without following it: a stat into a busy FUSE mount can block. Null when gone. */
function exeOf(dir: string): string | null {
	try {
		return readlinkSync(join(dir, "exe"));
	} catch {
		return null;
	}
}

/** True when the process's command line, its arguments joined by spaces, contains text. Gone or unreadable is false. */
function hasText(dir: string, text: string): boolean {
	try {
		return readFileSync(join(dir, "cmdline"), "utf8").split("\0").join(" ").includes(text);
	} catch {
		return false;
	}
}

/** Null when the path no longer resolves, as a deleted exe link or a vanished process does. */
function real(path: string): string | null {
	try {
		return realpathSync(path);
	} catch {
		return null;
	}
}

// Our own AppImage probes run the image with one of these; they are never the app.
const PROBE_FLAGS = new Set(["--appimage-mount", "--appimage-extract", "--appimage-version"]);

/**
 * True when the app has a live process. dest must already be expanded.
 * The current process, its ancestors and its descendants never count: our own command line,
 * and the probes we start, can name dest. procs is a listing read before, when many apps are asked about at once.
 */
export function isRunning(
	spec: Pick<AppSpec, "kind" | "dest" | "process">,
	procRoot = "/proc",
	selfPid = process.pid,
	procs = listProcs(procRoot),
): boolean {
	return matching(spec, procRoot, selfPid, procs).length > 0;
}

/** Every pid isRunning would count. */
export function runningPids(
	spec: Pick<AppSpec, "kind" | "dest" | "process">,
	procRoot = "/proc",
	selfPid = process.pid,
): Array<number> {
	return matching(spec, procRoot, selfPid, listProcs(procRoot));
}

/**
 * The app's processes whose parent is not one of them: the ones to ask to quit. An Electron app (Cursor) names every
 * renderer as it names itself, and a renderer told to quit before its main process leaves a crash dialog behind.
 */
export function topPids(
	spec: Pick<AppSpec, "kind" | "dest" | "process">,
	procRoot = "/proc",
	selfPid = process.pid,
): Array<number> {
	const all = matching(spec, procRoot, selfPid, listProcs(procRoot));
	const set = new Set(all);

	return all.filter((p) => !set.has(parentOf(p, procRoot) ?? 0));
}

/** The pids isRunning counts, out of procs. */
function matching(
	spec: Pick<AppSpec, "kind" | "dest" | "process">,
	procRoot: string,
	selfPid: number,
	procs: Array<Proc>,
): Array<number> {
	const skip = new Set<number>();

	for (let p: number | null = selfPid; p !== null && !skip.has(p); p = parentOf(p, procRoot)) {
		skip.add(p);
	}

	const destReal = spec.dest ? real(spec.dest) : null;

	const descends = (proc: Proc): boolean => {
		const seen = new Set<number>();

		for (let p = proc.parent; p !== null && !seen.has(p); p = parentOf(p, procRoot)) {
			if (p === selfPid) {
				return true;
			}

			seen.add(p);
		}

		return false;
	};

	return procs.flatMap((proc) => {
		if (skip.has(proc.pid) || proc.args.some((a) => PROBE_FLAGS.has(a))) {
			return [];
		}

		const hit =
			(Boolean(spec.process) && proc.comm === spec.process) ||
			(Boolean(spec.dest) &&
				((destReal !== null && proc.exe === destReal) ||
					proc.args[0] === spec.dest ||
					// An AppImage re-execs from its mount; only its FUSE daemon still carries the image path.
					(spec.kind === "appimage" && proc.args.some((a) => a === spec.dest))));

		// The parent walk costs a read per ancestor, so it runs only for a process that matched.
		return hit && !descends(proc) ? [proc.pid] : [];
	});
}

/** Clock ticks per second for /proc/<pid>/stat start times; 100 on Linux. */
const TICKS = 100;

/**
 * When the earliest process isRunning would count started, in ms since the epoch, or null when none runs.
 * Field 22 of /proc/<pid>/stat is ticks since boot; /proc/stat's btime is the boot time in seconds.
 */
export function earliestStart(
	spec: Pick<AppSpec, "kind" | "dest" | "process">,
	procRoot = "/proc",
	selfPid = process.pid,
): number | null {
	const pids = matching(spec, procRoot, selfPid, listProcs(procRoot));

	if (pids.length === 0) {
		return null;
	}

	let boot = 0;

	try {
		boot = Number(/^btime (\d+)$/m.exec(readFileSync(join(procRoot, "stat"), "utf8"))?.[1] ?? 0);
	} catch {
		// no boot time: every start reads as very old, which keeps a reminder rather than dropping it
	}

	let earliest: number | null = null;

	for (const pid of pids) {
		try {
			const stat = readFileSync(join(procRoot, String(pid), "stat"), "utf8");
			const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);

			if (!Number.isFinite(ticks)) {
				continue;
			}

			const at = (boot + ticks / TICKS) * 1000;

			if (earliest === null || at < earliest) {
				earliest = at;
			}
		} catch {
			// gone
		}
	}

	return earliest ?? boot * 1000;
}

/**
 * True when a process other than this one and its descendants has text in its command line. A busy entry's
 * process is matched this way: a script path is an argument of its interpreter, not the process name. Ancestors
 * count: an update started from inside the app it replaces must read as busy, or it would swap the tree its own
 * caller runs from.
 */
export function argsRunning(text: string, procRoot = "/proc", selfPid = process.pid): boolean {
	const skip = new Set<number>([selfPid]);
	const later: Array<string> = [];
	let entries: Array<string>;

	try {
		entries = readdirSync(procRoot);
	} catch {
		return false;
	}

	for (const e of entries) {
		if (!/^\d+$/.test(e) || skip.has(Number(e))) {
			continue;
		}

		let ours = false;

		for (let p = parentOf(Number(e), procRoot), n = 0; p !== null && n < 64; p = parentOf(p, procRoot), n++) {
			if (p === selfPid) {
				ours = true;
				break;
			}
		}

		if (ours) {
			continue;
		}

		// A process in uninterruptible sleep is looked at again once the rest are read: it is usually out of it by then.
		if (statOf(join(procRoot, e)).state === "D") {
			later.push(e);
		} else if (hasText(join(procRoot, e), text)) {
			return true;
		}
	}

	return later.some((e) => statOf(join(procRoot, e)).state !== "D" && hasText(join(procRoot, e), text));
}
