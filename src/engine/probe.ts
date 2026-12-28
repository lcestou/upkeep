import { MESSAGES } from "../shared/messages";
import { jsonVersion } from "./github";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Run } from "./run";
import { extractVersion } from "./version";

/** late: the program was cut off at the time limit, so no version says nothing about whether it starts. */
export type ProbeResult =
	| { version: string }
	| { state: "absent" | "broken" | "unknown"; detail?: string; late?: boolean };

export type ProbeOpts = { run: Run; timeoutMs?: number };

/**
 * How long a probed version is trusted while the file it came from is unchanged. A library the program loads can break
 * (or a missing one come back) under the same file, which only running it shows: a day bounds how long a check misses that.
 */
export const PROBE_TRUST_MS = 24 * 60 * 60 * 1000;

/** A version a probe read, with the identity of the file it ran and when. */
type Probed = { id: string; version: string; at: number };

/** Versions probes read, by app key, kept for the life of the process. Only rememberedProbe reads and writes it. */
export type ProbeCache = Map<string, Probed>;

/**
 * The identity of the file a probe runs, with how it is asked: its real path, inode, size and change time. A symlink
 * is followed, so a link moved to a new copy is a new identity. Null when the file cannot be read.
 */
function probeId(file: string, how: string): string | null {
	try {
		const real = realpathSync(file);
		const st = statSync(real);

		return JSON.stringify([real, st.ino, st.size, st.mtimeMs, how]);
	} catch {
		return null;
	}
}

/**
 * The version probe reads for key's file, from the cache while that file (and how it is asked, how) is unchanged and
 * the answer is younger than PROBE_TRUST_MS. Only a version is kept: a failed probe, a broken one or a missing file runs
 * again every time. A file that changed while the probe ran is not kept either, since the answer may be the old file's.
 */
export async function rememberedProbe(
	cache: ProbeCache,
	key: string,
	file: string,
	how: string,
	now: number,
	probe: () => Promise<ProbeResult>,
): Promise<ProbeResult> {
	const id = probeId(file, how);
	const kept = cache.get(key);

	if (id !== null && kept?.id === id && now - kept.at < PROBE_TRUST_MS) {
		return { version: kept.version };
	}

	const read = await probe();

	if ("version" in read && id !== null && probeId(file, how) === id) {
		cache.set(key, { id, version: read.version, at: now });
	} else {
		cache.delete(key);
	}

	return read;
}

// An AppImage built on the FUSE 2 runtime cannot start without libfuse2, which newer distributions leave out.
const BROKEN =
	/error while loading shared libraries|cannot open shared object file|symbol lookup error|dlopen\(\): error loading libfuse/;

// oxlint-disable no-control-regex -- terminal escapes are control characters by definition
/** Drops colour codes and title sequences a version probe prints to a terminal. An unterminated OSC eats the rest of the text. */
export function stripEscapes(text: string): string {
	return text
		.replaceAll(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.replaceAll(/\u001b[()][0-9A-Za-z]/g, "")
		.replaceAll(/\u001b\][^\u0007]*\u0007/g, "")
		.replaceAll(/\u001b\][^\u001b]*/g, "");
}
// oxlint-enable no-control-regex

// How a crash report starts in Python, Go, Rust and Node (its file and line, then the stack): the numbers in it are line
// numbers and library versions, never the program's own.
const CRASH =
	/^(?:Traceback \(most recent call last\):|panic: |thread '.*panicked at |.+:\d+\n(?:.*\n){1,8}?\s+at .+:\d+:\d+)/m;

// A program that will not start on this runtime or C library: the versions on that line are never its own.
const REQUIRES = /^.*\b(?:requires?|required by|needs)\b.*$/gim;

/** The line of a Python or Node crash report that says what went wrong. */
const THROWN = /^[\w.]*(?:Error|Exception)\b.*:.*$/m;

/** Reads a version out of probe output, after the broken rule: a failed run whose output matches `BROKEN` is a broken install, not a version, and one that crashed, or asks for a newer runtime, has only the version it printed besides that. */
export function readProbe(code: number, output: string): ProbeResult {
	const text = stripEscapes(output);

	// The failing line is shown in the window and the command line, so it goes without terminal escapes.
	if (code !== 0 && BROKEN.test(text)) {
		return { state: "broken", detail: text.split("\n")[0]?.trim() ?? "" };
	}

	if (!text.trim()) {
		return { state: "unknown", detail: MESSAGES.versionProbePrintedNothing() };
	}

	const crash = code === 0 ? null : CRASH.exec(text);
	const own = crash ? text.slice(0, crash.index) : text;
	const version = extractVersion(code === 0 ? own : own.replaceAll(REQUIRES, ""));

	if (version) {
		return { version };
	}

	const thrown = crash ? THROWN.exec(text)?.[0] : undefined;

	return { state: "unknown", detail: (thrown ?? text.split("\n")[0] ?? "").trim() };
}

// A Qt program with no display to open aborts before it prints its version (DB Browser for SQLite in a background
// check): "qt.qpa.xcb: could not connect to display".
const NO_DISPLAY = /qt\.qpa\.|could not connect to display|platform plugin/i;

// Go's flag library, word for word: the program started and has no --version (argocd). Most such tools have a version command.
const NO_VERSION_FLAG = /unknown flag: --version\b/;

// What counts as its answer: a dotted number that is no IP address. A program without that command takes the word as a
// file or an address, and says so with a date or an address.
const DOTTED = /^(?!\d+(?:\.\d+){3}$)\d+\.\d/;

/**
 * Runs file with args and reads its version. Output goes through a temp file: an AppImage's FUSE daemon would hold a
 * pipe open. A Qt program that failed for want of a display is asked once more in Qt's offscreen mode, which needs
 * none; a program that answered the first time is never run that way, since an AppImage may not carry the plugin.
 * One that refuses the --version flag itself is asked once with the version command.
 */
export async function probeVersion(file: string, args: Array<string>, opts: ProbeOpts): Promise<ProbeResult> {
	if (!existsSync(file)) {
		return { state: "absent" };
	}

	const first = await opts.run([file, ...args], { timeoutMs: opts.timeoutMs ?? 10_000, merge: true });
	const read = markLate(readProbe(first.code, first.stdout), first.timedOut);

	if (args.join(" ") === "--version" && !("version" in read) && NO_VERSION_FLAG.test(first.stdout)) {
		const asked = await opts.run([file, "version"], { timeoutMs: opts.timeoutMs ?? 10_000, merge: true });
		const answer = readProbe(asked.code, asked.stdout);

		return !asked.timedOut && "version" in answer && DOTTED.test(answer.version) ? answer : read;
	}

	if ("version" in read || !NO_DISPLAY.test(first.stdout)) {
		return read;
	}

	const again = await opts.run([file, ...args], {
		timeoutMs: opts.timeoutMs ?? 10_000,
		merge: true,
		env: { QT_QPA_PLATFORM: "offscreen" },
	});

	return markLate(readProbe(again.code, again.stdout), again.timedOut);
}

/** What a probe read, noted as late when it read no version from a program that ran into the time limit. */
export function markLate(read: ProbeResult, timedOut: boolean): ProbeResult {
	return timedOut && !("version" in read) ? { ...read, late: true } : read;
}

/** The same capture for a command found on PATH. A command that is not there is absent. */
export async function probeCommand(argv: Array<string>, opts: ProbeOpts): Promise<ProbeResult> {
	const r = await opts.run(argv, { timeoutMs: opts.timeoutMs ?? 10_000, merge: true });

	if (r.code === 127) {
		return { state: "absent" };
	}

	return readProbe(r.code, r.stdout + r.stderr);
}

export type MetaOpts = ProbeOpts & { pollMs?: number; polls?: number; stopMs?: number };

/**
 * For an AppImage with no version flag: mount it, read the metainfo, unmount that exact path (old lines 394 to 429).
 * A .desktop path reads X-AppImage-Version, a .json path its "version" key, anything else the first metainfo
 * `<release>` element's version, whichever attribute comes first (Zeal writes `date` before `version`).
 */
export function probeAppImageMeta(file: string, metaPath: string, opts: MetaOpts): Promise<ProbeResult> {
	if (!existsSync(file)) {
		return Promise.resolve({ state: "absent" });
	}

	// A mount holds one of the runner's places from start to unmount, so a check never has more up than it runs probes.
	return opts.run.slot
		? opts.run.slot((run) => readMounted(file, metaPath, { ...opts, run }))
		: readMounted(file, metaPath, opts);
}

/** probeAppImageMeta's mount, read and unmount, for a file that is there. The unmount runs whatever the read found. */
async function readMounted(file: string, metaPath: string, opts: MetaOpts): Promise<ProbeResult> {
	const proc = opts.run.start?.([file, "--appimage-mount"], { stopMs: opts.stopMs });
	let mountDir = "";

	try {
		// Cursor's ~300 MB image can take 8 s to mount cold (old lines 1933 to 1936).
		const polls = opts.polls ?? 16;

		for (let i = 0; i < polls; i++) {
			// The mount point is the first line of the runtime's own stdout, never a glob of /tmp/.mount_*.
			const first = (proc?.output().split("\n")[0] ?? "").trim();

			if (first && existsSync(first) && statSync(first).isDirectory()) {
				mountDir = first;
				break;
			}

			if (!proc) {
				break;
			}

			// oxlint-disable-next-line no-await-in-loop -- polling for the mount point
			await Bun.sleep(opts.pollMs ?? 500);
		}

		if (!proc || !mountDir) {
			return { state: "unknown", detail: MESSAGES.neverReportedMount(file) };
		}

		const meta = findCaseless(join(mountDir, metaPath));

		if (!meta) {
			return { state: "unknown", detail: MESSAGES.metaMissing(metaPath, file) };
		}

		const text = readFileSync(meta, "utf8");

		const version = metaPath.endsWith(".json")
			? jsonVersion(text)
			: (metaPath.endsWith(".desktop")
					? /^X-AppImage-Version=(.*)$/m.exec(text)
					: /<release\b[^>]*?\sversion="([^"]+)"/.exec(text)
				)?.[1]?.trim();

		return version ? { version } : { state: "unknown", detail: MESSAGES.metaNoVersion(metaPath) };
	} catch (error) {
		return { state: "unknown", detail: error instanceof Error ? error.message : String(error) };
	} finally {
		await proc?.stop();

		// Killing the runtime does not reliably tear the mount down.
		if (mountDir) {
			await opts.run(["fusermount", "-u", mountDir], { timeoutMs: 10_000 });
		}
	}
}

/** The exact path, or a file in the same directory whose name differs only in case. */
function findCaseless(p: string): string | null {
	if (existsSync(p)) {
		return p;
	}

	const want = basename(p).toLowerCase();

	try {
		const hit = readdirSync(dirname(p)).find((n) => n.toLowerCase() === want);

		return hit ? join(dirname(p), hit) : null;
	} catch {
		return null;
	}
}
