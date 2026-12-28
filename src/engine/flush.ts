import { isUtf8 } from "node:buffer";
import { lstatSync, realpathSync, statSync } from "node:fs";
import type { CopyOptions, Dirent, Stats } from "node:fs";
import { cp, lstat, open, readdir } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { MESSAGES } from "../shared/messages";
import type { AppSpec } from "../shared/types";
import { expandHome } from "./paths";
import type { Paths } from "./paths";
import type { Run } from "./run";

/** How many files are flushed or measured at once: a source build's kept folder can hold 100,000. */
const AT_ONCE = 32;

/** What fsync answers on a file system that does not know it; the write itself has happened. */
const NO_FSYNC = new Set(["EINVAL", "ENOSYS", "ENOTSUP", "EOPNOTSUPP"]);

/**
 * Flushes the whole file system path is on, in one call (syncfs): for many files that is a hundred times quicker than
 * asking for each, and it needs no right to read them. It waits for what every other program wrote too, so not for ever.
 * Null once it is on the disk, else why it is not known to be. With cut, Stop now ends the wait and that throws.
 */
async function syncDisk(path: string, run: Run, cut = false): Promise<string | null> {
	let stopped = false;

	try {
		const waits = MESSAGES.waitingForDisk();
		const r = await run(["sync", "-f", path], { timeoutMs: 120_000, cuttable: cut, leave: true, waits });
		stopped = r.stopped === true;

		if (stopped) {
			throw new Error("Stopped while the restore point was written to the disk.");
		}

		return r.code === 0 ? null : (r.stderr || r.stdout).trim() || `sync exited ${r.code}`;
	} catch (error) {
		if (stopped) {
			throw error;
		}

		return error instanceof Error ? error.message : String(error);
	}
}

/** Runs work on every item of list, AT_ONCE at a time; the first failure is thrown. */
async function each<T>(list: Array<T>, work: (item: T) => Promise<void>): Promise<void> {
	for (let i = 0; i < list.length; i += AT_ONCE) {
		// oxlint-disable-next-line no-await-in-loop -- only so many files are open at once
		await Promise.all(list.slice(i, i + AT_ONCE).map(work));
	}
}

/** A path as text, or as its bytes where a name on it is not UTF-8: as text such a name comes back changed. */
type Path = string | Buffer;

/** What is in the folder dir, each with its path and kind. Links are not followed. */
async function listed(dir: Path): Promise<Array<{ path: Path; st: Dirent | Stats }>> {
	// A path as bytes has such a name on it already, so every name below it is read as bytes too.
	if (!Buffer.isBuffer(dir)) {
		const names = await readdir(dir, { withFileTypes: true });

		if (!names.some((e) => e.name.includes("\uFFFD"))) {
			return names.map((st) => ({ path: join(dir, st.name), st }));
		}
	}

	const raw = await readdir(dir, { encoding: "buffer" });

	return Promise.all(
		raw.map(async (name) => {
			const path = Buffer.concat([Buffer.from(dir), Buffer.from("/"), name]);

			return { path, st: await lstat(path) };
		}),
	);
}

/** The files, the folders and the links under path, path itself included. A pipe or a socket holds nothing and is left out. */
async function entriesOf(path: string) {
	const found = { files: new Array<Path>(), folders: new Array<Path>(), links: new Array<Path>() };

	const add = (p: Path, st: Dirent | Stats) =>
		void (st.isDirectory() ? found.folders : st.isSymbolicLink() ? found.links : st.isFile() ? found.files : []).push(
			p,
		);

	add(path, await lstat(path));

	// The list grows as folders are found in it.
	for (const dir of found.folders) {
		// oxlint-disable-next-line no-await-in-loop -- one folder at a time
		for (const e of await listed(dir)) {
			add(e.path, e.st);
		}
	}

	return found;
}

/**
 * A filter for a copy that passes over what holds no data, with a line in the log: a program may leave its socket or pipe
 * in its folder, and one such entry would fail the whole copy.
 */
export function dataOnly(log: (line: string) => void): (path: string) => boolean {
	return (path) => {
		const st = lstatSync(path, { throwIfNoEntry: false });

		if (!st?.isSocket() && !st?.isFIFO()) {
			return true;
		}

		log(`Left ${path} out of the copy: a ${st.isSocket() ? "socket" : "pipe"} holds no data.`);

		return false;
	};
}

/** Flushes one file or folder. */
async function fsync(path: Path): Promise<void> {
	const h = await open(path, "r");

	try {
		await h.sync();
	} catch (error) {
		if (!(error instanceof Error && "code" in error && NO_FSYNC.has(String(error.code)))) {
			throw error;
		}
	} finally {
		await h.close();
	}
}

/**
 * Returns once everything under path is on the disk, so a rename after it never names an empty file after a power cut.
 * Without a runner, or when sync fails (it also reports an error of a file that is not Upkeep's), each file is asked
 * for on its own, and one that cannot be flushed throws. cut: nothing has been replaced yet, so Stop now ends the wait.
 */
export async function flushTree(path: string, run?: Run, cut = false): Promise<void> {
	if (run && (await syncDisk(path, run, cut)) === null) {
		return;
	}

	const { files, folders } = await entriesOf(path);
	await each(files, fsync);
	await each(folders, fsync);
}

/** A file up to this size is read ahead whole; the system reads a bigger one ahead by itself. */
const SMALL = 1_048_576;

/**
 * Reads the small files under path many at once and keeps nothing, so a copy finds them in memory. A copy asks the disk
 * for one file after the other, and with other programs at work each waits its turn: 15,000 files took 10 to 45
 * seconds. Never throws: what cannot be read is the copy's to report.
 */
export async function readAhead(path: string): Promise<void> {
	try {
		await each((await entriesOf(path)).files, async (f) => {
			try {
				const { size } = await lstat(f);

				if (size > 0 && size <= SMALL) {
					const h = await open(f, "r");

					try {
						await h.read(Buffer.allocUnsafe(size), 0, size, 0);
					} finally {
						await h.close();
					}
				}
			} catch {
				// The copy says it.
			}
		});
	} catch {
		// As above.
	}
}

/** Copies a folder as cp does, with its small files read ahead beside it. */
export async function copyAhead(from: string, to: string, options: CopyOptions): Promise<void> {
	const ahead = readAhead(from);

	try {
		await cp(from, to, options);
	} finally {
		await ahead;
	}
}

/** What one entry of a restore point holds: its files, folders and links, and the bytes in its files. */
export type Held = {
	entries: number;
	bytes: number;
	/** A name in it is not UTF-8. 0.1.12 and earlier count such a file as empty and do not look in such a folder. */
	unnamed?: true;
};

/**
 * Counts what is under path. Sizes, not a hash: a power cut leaves a file short or missing, which its size shows, and a
 * hash would read the whole copy again at every update.
 */
export async function measure(path: string): Promise<Held> {
	const { files, folders, links } = await entriesOf(path);
	let bytes = 0;

	await each(files, async (f) => {
		// Read first: a sum taken across the await would lose what the others added meanwhile.
		const { size } = await lstat(f);
		bytes += size;
	});

	const all = [...files, ...folders, ...links];
	const held: Held = { entries: all.length, bytes };

	if (all.some((p) => Buffer.isBuffer(p) && !isUtf8(p))) {
		held.unnamed = true;
	}

	return held;
}

/** The folder path is really in, links followed; for a path that is not there, its nearest folder that is. */
function folderOf(path: string): string {
	try {
		const real = realpathSync(path);

		return statSync(real).isDirectory() ? real : dirname(real);
	} catch {
		return path === dirname(path) ? path : folderOf(dirname(path));
	}
}

/**
 * Flushes the file systems an app's files are on, before the marker of its install or restore goes: a power cut then
 * finds the new files whole, or the marker still there. The program may be root's, which one flush of its file system
 * covers. A flush that fails is logged and never makes a good install a failed one.
 */
export async function flushApp(spec: AppSpec, paths: Paths, run: Run, log: (line: string) => void): Promise<void> {
	const dir = spec.dir ? expandHome(spec.dir, paths.home) : null;
	const places = [spec.dest, spec.folder, spec.dir, ...(spec.place ?? []).map((p) => p.to)];
	const disks = new Map<number, string>();

	for (const p of [...places, ...(spec.keep_with_restore ?? [])]) {
		if (p) {
			const e = expandHome(p, paths.home);
			const folder = folderOf(isAbsolute(e) || !dir ? e : join(dir, e));
			disks.set(statSync(folder).dev, folder);
		}
	}

	for (const folder of disks.values()) {
		// oxlint-disable-next-line no-await-in-loop -- nearly always one
		const failed = await syncDisk(folder, run);

		if (failed) {
			log(`Could not flush ${folder} to the disk: ${failed}`);
		}
	}
}
