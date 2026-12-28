import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	closeSync,
	openSync,
	readlinkSync,
	readSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { copyFile, cp, lstat, open, readdir, readlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { MESSAGES } from "../shared/messages";
import type { AppSpec, RestorePoint } from "../shared/types";
import { syncDir } from "./atomic";
import { dropTree, mountUnder } from "./drop";
import { copyAhead, dataOnly, flushTree, measure } from "./flush";
import type { Held } from "./flush";
import { broughtBy, exchange, folderAt, folderProblem, ownEntries, releaseEntries, settleWhole } from "./folder";
import { isPackage, PACKAGE_TOOL, packageInstall } from "./kinds/package";
import type { PackageKind } from "./kinds/package";
import { isRecord } from "./manifest";
import { expandHome, tilde } from "./paths";
import type { Paths } from "./paths";
import { stampInstalled } from "./store";
import { asRoot, installAside, SUDO_PASSWORD, sudoNeedsPassword } from "./run";
import type { Run } from "./run";

export type BackupMeta = {
	version: string;
	at: string;
	/** dir: a folder app's whole folder, copied with its links as links. link: a symlink, kept as its target only. */
	files: Array<{ name: string; dest: string; mode: string; dir?: boolean; link?: string }>;
	sudo: boolean;
	/** A copy whose version nobody knows: version is only its file's date, and is never recorded as what is installed. */
	unversioned?: boolean;
	/** A .deb point: its one file is the old version's package, put back with dpkg -i. Older points on disk carry this. */
	deb?: boolean;
	/** An .rpm point: its one file is the old version's package, put back with rpm -U --oldpackage --replacepkgs. */
	rpm?: boolean;
	/** A command app's point: no files, only the argv that puts this version back. */
	command?: Array<string>;
	/** The tag that argv was filled with, so a later point of another version writes its tag the same way. */
	tag?: string;
	/** keep_with_restore paths saved in the point, each under upkeep-config/<i>, with where it goes back. */
	config?: Array<SavedConfig>;
	/** What each file and folder of the point held when it was taken, by name, for wholePoint. Older points have none. */
	held?: Record<string, Held>;
	/** The same for one with a name that is not UTF-8, apart, as 0.1.12 counts less there and would call the point damaged. */
	heldUnnamed?: Record<string, Held>;
	tree?: {
		/** The app's table as it was at the run, so recovery and restore never depend on a later edit. */
		spec: AppSpec;
		dir: string | null;
		/** What keep and hold may touch: dir, or the stage's parent for a table with no dir. Older points have none. */
		scope?: string | null;
		/** The stage this run builds into, so a recovery at step build can remove a half-built one. */
		stage?: string | null;
		commit: string | null;
		/** What leftOf said of the checkout when the point was taken with the last build's own changes in it. */
		left?: string;
		kept: Array<{ rel: string; link: boolean }>;
		records: Array<string>;
		needs: Array<string>;
		/** place targets that were directories, saved under the point as placed-<i>. */
		placed: Array<{ to: string; name: string }>;
	};
};

/**
 * Finishes a point built in tmp: records what it holds, writes its meta.json, flushes all of it and renames it in as dir
 * in place of the point there. Nothing may be replaced before this resolves. Throws, with the old point kept, when a
 * file cannot be flushed or Stop now came first. unchecked names an entry a put-back can do without, so damage to it refuses nothing.
 */
export async function sealPoint(
	tmp: string,
	dir: string,
	meta: BackupMeta,
	paths: Pick<Paths, "cache">,
	run?: Run,
	unchecked?: string,
): Promise<void> {
	const held: Record<string, Held> = {};
	const heldUnnamed: Record<string, Held> = {};

	for (const name of readdirSync(tmp).filter((n) => n !== unchecked)) {
		// oxlint-disable-next-line no-await-in-loop -- one copy at a time, each measured many files at once
		const now = await measure(join(tmp, name));
		(now.unnamed ? heldUnnamed : held)[name] = now;
	}

	const whole: BackupMeta = { ...meta, held };

	if (Object.keys(heldUnnamed).length > 0) {
		whole.heldUnnamed = heldUnnamed;
	}

	writeFileSync(join(tmp, "meta.json"), JSON.stringify(whole, null, "\t"));
	await flushTree(tmp, run, true);
	dropTree(dir, paths);
	renameSync(tmp, dir);
	syncDir(dirname(dir));
}

/**
 * Throws when a plain point holds less than it did when it was taken: a file missing or cut short. More is fine: a build
 * step or an undo step may write into its point. What came in later (a folder place moved in, a mark) is not on record.
 */
export async function wholePoint(point: string): Promise<void> {
	const meta = readMeta(point);

	for (const [name, was] of Object.entries({ ...meta?.held, ...meta?.heldUnnamed })) {
		// oxlint-disable-next-line no-await-in-loop -- as in sealPoint
		const now = await measure(join(point, name)).catch((cause: unknown) => {
			const why = cause instanceof Error ? cause.message : String(cause);

			throw new Error(MESSAGES.couldNotRestoreFile(name, why), { cause });
		});

		if (now.entries < was.entries || now.bytes < was.bytes) {
			throw new Error(MESSAGES.pointNotWhole(basename(point)));
		}
	}
}

/** Under data, not cache, so clearing the cache never costs a restore point. The key is not checked here. */
export function backupDir(paths: Pick<Paths, "data">, key: string): string {
	return join(paths.data, "backups", key);
}

/**
 * A version as a restore point's folder name. A version is whatever a check printed, so one with a slash, or one
 * that is empty, . or .., would name a folder outside the app's backups (and its delete would take them all).
 */
export function pointName(version: string): string {
	if (version === "" || version === "." || version === ".." || version.includes("/") || version.includes("\0")) {
		throw new Error(MESSAGES.pointNameRefused(JSON.stringify(version)));
	}

	return version;
}

/**
 * The time a new point of version is stamped with: at, or a moment after the app's newest other point when the clock was
 * set back since. Points are ordered by it, so the one just taken is never the oldest, which prune would delete.
 */
export function pointTime(paths: Paths, key: string, version: string, at: string): string {
	const newest = Date.parse(listBackups(paths, key).find((p) => p.version !== version)?.at ?? "");

	return newest >= Date.parse(at) ? new Date(newest + 1).toISOString() : at;
}

/**
 * A point for an app whose files are not Upkeep's to copy: a .deb or .rpm (pass the kind and the old version's package) or a
 * command app (pass the argv that installs this version again as command). Built aside and renamed in, as takeBackup's.
 */
export async function takePoint(
	paths: Paths,
	spec: Pick<AppSpec, "key" | "keep_with_restore">,
	version: string,
	how: { package: PackageKind; file: string } | { command: Array<string>; tag?: string },
	now = new Date().toISOString(),
	log: (line: string) => void = () => undefined,
	run?: Run,
): Promise<RestorePoint> {
	const dir = join(backupDir(paths, spec.key), pointName(version));
	const tmp = `${dir}.upkeep-tmp`;
	// A pack of this app's points may still run from the last update, and may hold a point of this same version.
	await whenPacked(paths, spec.key);
	const at = pointTime(paths, spec.key, version, now);
	rmSync(tmp, { recursive: true, force: true });
	mkdirSync(tmp, { recursive: true });

	try {
		const meta: BackupMeta = { version, at, files: [], sudo: false };

		if ("package" in how) {
			const name = basename(how.file);
			await copyFile(how.file, join(tmp, name));
			meta.files.push({ name, dest: "", mode: "644" });
			meta[how.package] = true;
		} else {
			meta.command = how.command;
			meta.tag = how.tag;
		}

		const config = await saveConfig(tmp, spec, paths, log);

		if (config.length > 0) {
			meta.config = config;
		}

		await sealPoint(tmp, dir, meta, paths, run);
	} catch (error) {
		rmSync(tmp, { recursive: true, force: true });
		throw error;
	}

	return { version, at };
}

/**
 * Copies each installed file aside before an install, and the app's keep_with_restore paths. files are absolute paths
 * that exist. The copies are awaited, not synchronous, so a big folder app never stalls the tray and window; the point
 * is whole only once this resolves, so nothing may be replaced before then.
 */
export async function takeBackup(
	paths: Paths,
	spec: Pick<AppSpec, "key" | "sudo" | "keep_with_restore">,
	version: string,
	files: Array<string>,
	now = new Date().toISOString(),
	log: (line: string) => void = () => undefined,
	unversioned = false,
	run?: Run,
): Promise<RestorePoint> {
	const dir = join(backupDir(paths, spec.key), pointName(version));
	// Built aside and renamed in: a copy that fails (disk full, unreadable file) must not cost the old point.
	const tmp = `${dir}.upkeep-tmp`;
	await whenPacked(paths, spec.key);
	const at = pointTime(paths, spec.key, version, now);
	rmSync(tmp, { recursive: true, force: true });
	mkdirSync(tmp, { recursive: true });

	try {
		const meta: BackupMeta = { version, at, files: [], sudo: spec.sudo === true };

		if (unversioned) {
			meta.unversioned = true;
		}

		for (const file of files) {
			const name = basename(file);
			const link = lstatSync(file);
			// A folder app's folder moved to another disk behind a link: the point holds what is in it, not the link.
			const st = link.isSymbolicLink() && existsSync(file) && statSync(file).isDirectory() ? statSync(file) : link;
			// The raw mode carries file-type bits that install -m rejects.
			const mode = (st.mode & 0o7777).toString(8);

			if (st.isSymbolicLink()) {
				meta.files.push({ name, dest: file, mode, link: readlinkSync(file) });
			} else if (st.isDirectory()) {
				// Its own name in the point: a folder app's folder and its program share a base name (kitty).
				// oxlint-disable-next-line no-await-in-loop -- one copy at a time, in the order meta.files lists them
				await copyAhead(folderAt(file), join(tmp, `folder-${name}`), {
					recursive: true,
					verbatimSymlinks: true,
					filter: dataOnly(log),
				});
				meta.files.push({ name: `folder-${name}`, dest: file, mode, dir: true });
			} else {
				// oxlint-disable-next-line no-await-in-loop -- as above
				await copyFile(file, join(tmp, name));
				meta.files.push({ name, dest: file, mode });
			}
		}

		const config = await saveConfig(tmp, spec, paths, log);

		if (config.length > 0) {
			meta.config = config;
		}

		await sealPoint(tmp, dir, meta, paths, run);
	} catch (error) {
		rmSync(tmp, { recursive: true, force: true });
		throw error;
	}

	return { version, at };
}

/**
 * takeBackup wrote meta.json as a BackupMeta. Version, at and each file's name and place are checked: a place
 * that is not text would be written as a file called "undefined". The rest is trusted as written, so a
 * point an older Upkeep took, without the newer fields, still reads.
 */
function isBackupMeta(m: unknown): m is BackupMeta {
	return (
		isRecord(m) &&
		typeof m.version === "string" &&
		typeof m.at === "string" &&
		Array.isArray(m.files) &&
		m.files.every((f) => isRecord(f) && typeof f.name === "string" && typeof f.dest === "string")
	);
}

/** Null for a missing or malformed meta.json, which listBackups then leaves out. */
export function readMeta(dir: string): BackupMeta | null {
	try {
		const m: unknown = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));

		return isBackupMeta(m) ? m : null;
	} catch {
		return null;
	}
}

/** Newest first. */
export function listBackups(paths: Paths, key: string): Array<RestorePoint> {
	const root = backupDir(paths, key);

	if (!existsSync(root)) {
		return [];
	}

	const points: Array<RestorePoint> = [];

	for (const name of readdirSync(root)) {
		// A point still being built when the process died. prune removes it.
		if (name.endsWith(".upkeep-tmp") || name.includes(".upkeep-drop.")) {
			continue;
		}

		const meta = readMeta(join(root, name));

		// A point's folder is named after its version. Another name is a copy made by hand: listed, it would be a second
		// point of that version, and pruning would delete the real one for it.
		if (!meta || meta.version !== name) {
			continue;
		}

		const point: RestorePoint = { version: meta.version, at: meta.at };

		if (meta.config?.length) {
			point.config = true;
		}

		points.push(point);
	}

	return points.toSorted((a, b) => b.at.localeCompare(a.at));
}

/** The file p leads to through every link, there or not. An install writes that one, so its point names it. */
function realPlace(p: string, hops = 40): string {
	let at = p;

	try {
		at = join(realpathSync(dirname(p)), basename(p));

		return hops > 0 ? realPlace(resolve(dirname(at), readlinkSync(at)), hops - 1) : at;
	} catch {
		// no link, or no such folder
		return at;
	}
}

/** What is at p, a link itself and not what it leads to; null when nothing is. */
const lookAt = (p: string) => lstatSync(p, { throwIfNoEntry: false }) ?? null;

/**
 * A point as this table takes it back, or why it cannot. At an unchanged path it is the point as it is. After a
 * correction or a hand edit of dest, a point of exactly one plain file goes to the new path with the table's sudo, since
 * at the old one it would change nothing the app starts. Anything else saved from another path (a link, a folder,
 * several files, a new path behind a link) is refused: which file belongs where is then a guess. So is a new path that
 * cannot be looked at, with the system's reason. An archive's programs lie beside dest, which need not be one of them (a
 * script of the person's own that starts one), so for those the folder says whether the path is unchanged. A point of
 * only the app's own folder, or of the link to it, names no program at all and goes back where the table has that folder.
 */
export function pointFor(
	meta: BackupMeta,
	spec: Pick<AppSpec, "dest" | "sudo"> & Partial<Pick<AppSpec, "kind" | "folder">>,
	paths: Paths,
): BackupMeta | { refused: string } {
	const [f] = meta.files;

	if (!f || !spec.dest || meta.command || meta.deb || meta.rpm || meta.tree) {
		return meta;
	}

	const dest = expandHome(spec.dest, paths.home);

	const real = realPlace(dest);

	if (meta.files.some((x) => x.dest === dest || x.dest === real)) {
		return meta;
	}

	const folder = spec.folder && expandHome(spec.folder, paths.home);

	if (meta.files.every((x) => x.dest === folder)) {
		return meta;
	}

	const beside = (file: string) => dirname(file) === dirname(dest) || dirname(file) === dirname(real);

	if (spec.kind === "archive" && meta.files.some((x) => !x.dir && beside(x.dest))) {
		return meta;
	}

	try {
		const now = lookAt(dest);
		const linked = now?.isSymbolicLink() || lookAt(dirname(dest))?.isSymbolicLink();

		if (meta.files.length > 1 || f.link !== undefined || f.dir || linked || now?.isDirectory()) {
			// The path to set again is the program's: a folder app's point starts with its folder.
			const from = (meta.files.find((x) => !x.dir) ?? f).dest;

			return { refused: MESSAGES.savedElsewhere(tilde(from, paths.home), tilde(dest, paths.home)) };
		}
	} catch (error) {
		return { refused: error instanceof Error ? error.message : String(error) };
	}

	return { ...meta, files: [{ ...f, dest }], sudo: spec.sudo === true };
}

/**
 * Puts a restore point back (each file where it came from, with its old mode; pointFor says what a new dest changes), then records its version at dest.
 * config is the current table's keep_with_restore: only those of the point's saved settings go back, and none when it
 * is absent. A rollback after an install step failed passes none, since the new version never ran. log gets what a
 * package tool or a restore command prints, since the answer names only that it failed.
 */
export async function restoreBackup(
	paths: Paths,
	spec: Pick<AppSpec, "key" | "dest" | "sudo"> & Partial<Pick<AppSpec, "kind" | "folder">>,
	version: string,
	run: Run,
	config?: Array<string>,
	log?: (line: string) => void,
): Promise<{ ok: boolean; detail?: string }> {
	const r = await putBack(paths, spec, version, run, config ?? [], log);

	// The file back at dest is the point's version: recorded, for a program that cannot name its own.
	if (r.ok && spec.dest && !readMeta(join(backupDir(paths, spec.key), version))?.unversioned) {
		stampInstalled(paths, spec.key, expandHome(spec.dest, paths.home), version);
	}

	return r;
}

/** Puts one restore point back: its command, its package, or its files one at a time, then the settings config names. */
async function putBack(
	paths: Paths,
	spec: Pick<AppSpec, "key" | "dest" | "sudo"> & Partial<Pick<AppSpec, "kind" | "folder">>,
	version: string,
	run: Run,
	config: Array<string>,
	log: (line: string) => void = () => undefined,
): Promise<{ ok: boolean; detail?: string }> {
	const dir = join(backupDir(paths, spec.key), version);
	// A half-built point has a meta file and maybe not every file: it is never a version to go back to.
	const saved = version.endsWith(".upkeep-tmp") ? null : readMeta(dir);

	if (!saved) {
		return { ok: false, detail: MESSAGES.noRestorePoint(version) };
	}

	const meta = pointFor(saved, spec, paths);

	if ("refused" in meta) {
		return { ok: false, detail: meta.refused };
	}

	try {
		await unpackPoint(dir, paths, run);
		await wholePoint(dir);
	} catch (error) {
		return { ok: false, detail: error instanceof Error ? error.message : String(error) };
	}

	const settingsBack = () => configBack(dir, meta, paths, spec.key, config);

	if (meta.command) {
		const r = await run(meta.command, { timeoutMs: 600_000, cwd: paths.home, onLine: log });

		if (sudoNeedsPassword(r)) {
			return { ok: false, detail: SUDO_PASSWORD };
		}

		return r.code === 0
			? settingsBack()
			: { ok: false, detail: MESSAGES.commandExited(meta.command.join(" "), r.code) };
	}

	const kind = meta.deb ? "deb" : meta.rpm ? "rpm" : null;

	if (kind && isPackage(kind)) {
		const file = join(dir, meta.files[0]?.name ?? "");
		const r = await run(asRoot(packageInstall(kind, file), true), { timeoutMs: 600_000, onLine: log });

		if (sudoNeedsPassword(r)) {
			return { ok: false, detail: SUDO_PASSWORD };
		}

		return r.code === 0
			? settingsBack()
			: { ok: false, detail: MESSAGES.packageCouldNotPutBack(PACKAGE_TOOL[kind], version) };
	}

	// Looked at before the first one goes back: a point missing a file must not leave two versions side by side.
	for (const f of meta.files) {
		try {
			if (f.link === undefined) {
				lstatSync(join(dir, f.name));
			}
		} catch (error) {
			return {
				ok: false,
				detail: MESSAGES.couldNotRestoreFile(f.name, error instanceof Error ? error.message : String(error)),
			};
		}
	}

	for (const f of meta.files) {
		if (f.link !== undefined || f.dir) {
			try {
				if (f.link !== undefined) {
					// oxlint-disable-next-line no-await-in-loop -- files go back one at a time so a failure stops the rest
					await linkBack(paths, spec.key, f.link, f.dest, log);
				} else {
					// oxlint-disable-next-line no-await-in-loop -- as above
					await folderBack(paths, spec.key, join(dir, f.name), f.dest, run, log);
				}
			} catch (error) {
				return {
					ok: false,
					detail: MESSAGES.couldNotRestoreFile(f.name, error instanceof Error ? error.message : String(error)),
				};
			}

			continue;
		}

		// A file still as the point holds it needs no write: a failed install's put-back then works on a full disk too.
		// oxlint-disable-next-line no-await-in-loop -- as below
		const same = await sameTree(join(dir, f.name), f.dest).catch(() => false);

		if (same && (statSync(f.dest).mode & 0o7777).toString(8) === f.mode) {
			continue;
		}

		// oxlint-disable-next-line no-await-in-loop -- files go back one at a time so a failure stops the rest
		const r = await installAside(run, join(dir, f.name), f.dest, f.mode, meta.sudo);

		if (sudoNeedsPassword(r)) {
			return { ok: false, detail: SUDO_PASSWORD };
		}

		if (r.code !== 0) {
			// A full disk also loses what the command said.
			const why = (r.stderr || r.stdout).trim() || MESSAGES.commandExited("install", r.code);

			return { ok: false, detail: MESSAGES.couldNotRestoreFile(f.name, why) };
		}
	}

	return settingsBack();
}

/** putConfigBack as a restore result: ok, or the path that could not go back and why. */
async function configBack(
	point: string,
	meta: BackupMeta,
	paths: Paths,
	key: string,
	config: Array<string>,
): Promise<{ ok: boolean; detail?: string }> {
	try {
		await putConfigBack(point, meta.config ?? [], paths, key, config);

		return { ok: true };
	} catch (error) {
		return { ok: false, detail: error instanceof Error ? error.message : String(error) };
	}
}

/** Settings bigger than this stay out of a restore point, with a log line: a browser profile can be gigabytes. */
const CONFIG_CAP = 200 * 1024 * 1024;

/** The folder in a point that holds its settings; a name no installed file or record takes. */
export const CONFIG_DIR = "upkeep-config";

/** How many restores' replaced settings are kept in config-aside/<key>, newest first. */
const ASIDE_KEEP = 3;

/** One keep_with_restore path in a point: name is its place in the point, path the absolute path it goes back to. */
export type SavedConfig = { path: string; name: string };

/** Whether anything is at p, a broken link included. */
function there(p: string): boolean {
	try {
		lstatSync(p);

		return true;
	} catch {
		return false;
	}
}

/** A keep_with_restore entry as the absolute path it names: ~ expanded, no trailing slash, so every comparison agrees. */
export function configPath(raw: string, home: string): string {
	return expandHome(raw, home).replace(/\/+$/, "");
}

/** Whether p is at or under root, compared as resolved absolute paths. */
const atOrUnder = (p: string, root: string) => p === root || p.startsWith(`${root}/`);

/**
 * Why Upkeep will not save or swap the live path p, or null. p must be strictly under home and outside Upkeep's own
 * folders (a restore would roll back the app list, or copy backups into themselves). A link is refused: a dotfiles
 * folder linked in would be saved as a 20-byte link and the swap would put no settings back. A mount point (or any
 * path on another file system than its parent) is refused: a swap renames, and a mount cannot be renamed. Checked at
 * the time, not at load: a path can become a link or a mount after the table was written.
 */
function configPathProblem(p: string, paths: Paths): string | null {
	if (!p.startsWith(`${paths.home}/`) || p.split("/").includes("..")) {
		return "it is not under home";
	}

	if ([paths.config, paths.state, paths.data, paths.cache].some((own) => atOrUnder(p, own) || atOrUnder(own, p))) {
		return "it holds Upkeep's own files";
	}

	if (!there(p)) {
		return null;
	}

	if (lstatSync(p).isSymbolicLink()) {
		return "it is a link; name the folder it points to";
	}

	if (statSync(p).dev !== statSync(dirname(p)).dev) {
		return "it is a mount point";
	}

	return null;
}

/** Bytes compared per read in sameFile: big enough to be quick, small enough to never hold a whole profile. */
const COMPARE_CHUNK = 1 << 20;

/** Runs work on two files open for reading, and closes what it opened also when the second one does not open. */
async function withBoth(
	a: string,
	b: string,
	work: (fa: FileHandle, fb: FileHandle) => Promise<boolean>,
): Promise<boolean> {
	const fa = await open(a, "r");

	try {
		const fb = await open(b, "r");

		try {
			return await work(fa, fb);
		} finally {
			await fb.close();
		}
	} finally {
		await fa.close();
	}
}

/**
 * Whether two regular files of the same size hold the same bytes, read a chunk at a time from both: a settings file can
 * run to CONFIG_CAP (200 MB), and neither is held whole nor read on the main thread in one go.
 */
function sameFile(a: string, b: string, size: number): Promise<boolean> {
	return withBoth(a, b, async (fa, fb) => {
		const ba = Buffer.alloc(Math.min(COMPARE_CHUNK, size));
		const bb = Buffer.alloc(ba.length);

		for (let at = 0; at < size; at += ba.length) {
			// oxlint-disable-next-line no-await-in-loop -- one chunk of each file at a time, in order
			const [ra, rb] = await Promise.all([fa.read(ba, 0, ba.length, at), fb.read(bb, 0, bb.length, at)]);

			if (ra.bytesRead !== rb.bytesRead || !ba.subarray(0, ra.bytesRead).equals(bb.subarray(0, rb.bytesRead))) {
				return false;
			}

			if (ra.bytesRead === 0) {
				break;
			}
		}

		return true;
	});
}

/**
 * Whether an app of several programs, cut part way through an install or a restore, may hold some from the point and
 * some from the other version. False when every file is the point's, when none is and every file the install writes is
 * there, and when the point is gone: there is nothing to go back to. A program the two versions share counts as the
 * point's, so a finished swap can read as mixed; putting the point back is right then too. Reads only, unless run is
 * given to unpack a packed point; without it a packed point cannot be compared, and counts as mixed.
 */
export async function mixedWith(
	paths: Paths,
	key: string,
	version: string,
	files: Array<string>,
	run?: Run,
): Promise<boolean> {
	const dir = join(backupDir(paths, key), version);
	const meta = readMeta(dir);

	if (!meta?.files.length) {
		return false;
	}

	if (run) {
		await unpackPoint(dir, paths, run);
	} else if (existsSync(join(dir, PACKED))) {
		return true;
	}

	const same = await Promise.all(
		meta.files.map((f) => sameTree(join(dir, f.name), f.dir ? folderAt(f.dest) : f.dest).catch(() => false)),
	);

	return !same.every(Boolean) && (same.some(Boolean) || !files.every((f) => existsSync(f)));
}

/**
 * Whether what a release brought to folder is no longer as the point of version holds it: missing, cut short or without
 * its content. A person's entries, and one that only may be theirs, never count. False when the point cannot tell.
 */
export async function spoiltFolder(paths: Paths, key: string, version: string, folder: string): Promise<boolean> {
	const point = join(backupDir(paths, key), version);
	const held = readMeta(point)?.files.find((f) => f.dir && f.dest === folder);

	if (!held || !existsSync(join(point, held.name))) {
		return false;
	}

	for (const n of releaseEntries(join(point, held.name))) {
		// oxlint-disable-next-line no-await-in-loop -- stops at the first damage
		if (await emptied(join(point, held.name, n), join(folderAt(folder), n))) {
			return true;
		}
	}

	return false;
}

/** Whether the disk gives all of the file or link at path, or the names in the folder there, whose files are read on their own. */
async function readsWell(path: string): Promise<boolean> {
	try {
		if (lstatSync(path).isDirectory()) {
			await readdir(path);

			return true;
		}

		return await sameTree(path, path);
	} catch {
		return false;
	}
}

/**
 * Saves what a damaged folder holds and the point of version does not, before that point replaces it: a file a person
 * put beside the app's own, or edited, since the cut is in no restore point. The top entries that move over by
 * themselves are left out. A file the disk cannot read is named in the log and left; any other failure throws, a full
 * disk too, and nothing may be put back then.
 */
export async function keepChanged(
	paths: Paths,
	key: string,
	version: string,
	folder: string,
	log: (line: string) => void,
): Promise<void> {
	const point = join(backupDir(paths, key), version);
	const held = readMeta(point)?.files.find((f) => f.dir && f.dest === folder);

	if (!held) {
		return;
	}

	const at = folderAt(folder);
	const to = savedName(paths, key, `${version}.files`);
	const holdsData = dataOnly(log);

	/** The folder rel of the saved copy, made as closed to others as it is, and open to its owner for what goes in. */
	const folderFor = (rel: string): void => {
		const copy = join(to, rel);

		if (!existsSync(copy)) {
			if (rel !== ".") {
				folderFor(dirname(rel));
			}

			mkdirSync(copy, { mode: lstatSync(join(at, rel)).mode | 0o700 });
		}
	};

	const save = async (rel: string): Promise<void> => {
		const [kept, live] = [join(point, held.name, rel), join(at, rel)];

		try {
			if (!holdsData(live)) {
				return;
			}

			if (lstatSync(live).isDirectory()) {
				// Not copied whole: one file in it the disk cannot read would leave out all that come after it.
				if (!there(kept) || !lstatSync(kept).isDirectory()) {
					folderFor(rel);
				}

				for (const n of await readdir(live)) {
					// oxlint-disable-next-line no-await-in-loop -- one file at a time: most are the point's and only read
					await save(join(rel, n));
				}

				return;
			}

			// A point's own file the disk cannot read is no reason to stop: what stands there is saved as if it differed.
			if (there(kept) && (await sameTree(kept, live).catch(() => false))) {
				return;
			}

			folderFor(dirname(rel));
			await copyAhead(live, join(to, rel), { recursive: true, verbatimSymlinks: true });
		} catch (error) {
			// The disk the copy goes to gives EIO too: what reads well then is not given up.
			if (!(error instanceof Error && "code" in error && error.code === "EIO") || (await readsWell(live))) {
				throw error;
			}

			log(`${live} cannot be read, so it is not saved: ${error.message}`);
		}
	};

	try {
		for (const n of [...releaseEntries(at), ...ownEntries(at).maybe]) {
			// oxlint-disable-next-line no-await-in-loop -- as above
			await save(n);
		}

		if (existsSync(to)) {
			await flushTree(to);
			log(`What ${folder} held and the restore point of ${version} does not is saved in ${to}`);
		}
	} catch (error) {
		rmSync(to, { recursive: true, force: true });
		throw error;
	}
}

/**
 * Whether live lacks what a power cut takes from the tree at kept: a file that is gone, ends early, or is zeros where it
 * first differs. A file the app or the person wrote since, or added, is no damage, and neither is one that cannot be
 * read: it says nothing, and must not hide the ones beside it.
 */
async function emptied(kept: string, live: string): Promise<boolean> {
	try {
		const a = await lstat(kept);
		// Undefined only for a name that is not there: a folder that may not be looked into throws.
		const b = lstatSync(live, { throwIfNoEntry: false });

		if (!b) {
			return true;
		}

		if (a.isDirectory() && b.isDirectory()) {
			for (const n of await readdir(kept)) {
				// oxlint-disable-next-line no-await-in-loop -- stops at the first damage
				if (await emptied(join(kept, n), join(live, n))) {
					return true;
				}
			}

			return false;
		}

		return a.isFile() && b.isFile() && (await zeroed(kept, live, a.size));
	} catch {
		return false;
	}
}

/** Whether the file live ends before kept, of size bytes, with all before that the same, or is zeros in the first 4 KB that differ. */
function zeroed(kept: string, live: string, size: number): Promise<boolean> {
	return withBoth(kept, live, async (fa, fb) => {
		const ba = Buffer.alloc(Math.min(COMPARE_CHUNK, size));
		const bb = Buffer.alloc(ba.length);

		for (let at = 0; at < size; at += ba.length) {
			// oxlint-disable-next-line no-await-in-loop -- one chunk of each file at a time, in order
			const [ra, rb] = await Promise.all([fa.read(ba, 0, ba.length, at), fb.read(bb, 0, bb.length, at)]);

			for (let i = 0; i < ra.bytesRead; i += 4096) {
				const x = ba.subarray(i, Math.min(i + 4096, ra.bytesRead));
				const y = bb.subarray(i, Math.max(i, Math.min(i + 4096, rb.bytesRead)));

				if (!x.equals(y)) {
					return y.every((v) => v === 0) || (y.length < x.length && x.subarray(0, y.length).equals(y));
				}
			}
		}

		return false;
	});
}

/** Whether the trees at a and b hold the same names, links and bytes, and with modes the same rights. Links are compared, never followed. */
export async function sameTree(a: string, b: string, modes = false): Promise<boolean> {
	const [sa, sb] = await Promise.all([lstat(a).catch(() => null), lstat(b).catch(() => null)]);

	if (!sa || !sb) {
		return false;
	}

	if (sa.isSymbolicLink() || sb.isSymbolicLink()) {
		return sa.isSymbolicLink() && sb.isSymbolicLink() && (await readlink(a)) === (await readlink(b));
	}

	if (sa.isDirectory() !== sb.isDirectory() || (modes && sa.mode !== sb.mode)) {
		return false;
	}

	if (sa.isDirectory()) {
		const [na, nb] = (await Promise.all([readdir(a), readdir(b)])).map((l) => l.toSorted());

		if (!na || !nb || na.length !== nb.length || na.some((n, i) => n !== nb[i])) {
			return false;
		}

		for (const n of na) {
			// oxlint-disable-next-line no-await-in-loop -- stops at the first difference
			if (!(await sameTree(join(a, n), join(b, n), modes))) {
				return false;
			}
		}

		return true;
	}

	return sa.isFile() && sb.isFile() && sa.size === sb.size && sameFile(a, b, sa.size);
}

/**
 * Copies each keep_with_restore path into <into>/upkeep-config/<i>, links inside kept as links, mode and times kept.
 * A path that is missing, over CONFIG_CAP, refused by configPathProblem or that fails to copy is left out with a log
 * line: settings never cost the update. The copy is taken while the app may run, so a file it is writing that moment
 * can be caught half-written.
 */
export async function saveConfig(
	into: string,
	spec: Pick<AppSpec, "key" | "keep_with_restore">,
	paths: Paths,
	log: (line: string) => void,
): Promise<Array<SavedConfig>> {
	const saved: Array<SavedConfig> = [];
	const leftOut = (raw: string, why: string) => log(`Left ${raw} out of the restore point of ${spec.key}: ${why}.`);

	for (const [i, raw] of (spec.keep_with_restore ?? []).entries()) {
		const path = configPath(raw, paths.home);

		if (!there(path)) {
			continue;
		}

		const problem = configPathProblem(path, paths);

		if (problem) {
			leftOut(raw, problem);
			continue;
		}

		const size = bytesOf(path);

		if (size > CONFIG_CAP) {
			leftOut(raw, `${Math.round(size / 1024 / 1024)} MB is over 200 MB`);
			continue;
		}

		const name = join(CONFIG_DIR, String(i));

		try {
			mkdirSync(join(into, CONFIG_DIR), { recursive: true });
			// oxlint-disable-next-line no-await-in-loop -- one path at a time, each up to CONFIG_CAP
			await cp(path, join(into, name), {
				recursive: true,
				verbatimSymlinks: true,
				preserveTimestamps: true,
				filter: dataOnly(log),
			});
			saved.push({ path, name });
		} catch (error) {
			rmSync(join(into, name), { recursive: true, force: true });
			leftOut(raw, error instanceof Error ? error.message : String(error));
		}
	}

	return saved;
}

/**
 * Puts a point's saved settings back, each copied in beside the live path and then renamed over it. Only paths the
 * current table still names go back (config, as written in the table), never one only the point recorded. What was
 * live is moved first to <data>/config-aside/<key>/<n>-<at>/<i>, a numbered folder of this restore's own, so a retry or
 * a second restore never deletes it; the lowest numbers are pruned to ASIDE_KEEP only after a whole put-back. A crash
 * between the two renames leaves the live path missing, with the replaced copy whole in the aside and the point's copy
 * at <path>.upkeep-new; pressing Restore again finishes it. A live path that is
 * already the point's copy is skipped, so a rerun after a cut changes nothing. When the copy cannot be renamed in, the
 * live path is moved back from the aside. A path missing from the point is left as it is. Throws on the first path
 * that cannot go back, or that is now a link or a mount point, before touching it.
 */
export async function putConfigBack(
	point: string,
	saved: Array<SavedConfig>,
	paths: Paths,
	key: string,
	config: Array<string>,
	at = new Date().toISOString(),
	rename: (from: string, to: string) => void = renameSync,
): Promise<void> {
	const named = new Set(config.map((c) => configPath(c, paths.home)));
	const todo = saved.filter((c) => named.has(c.path) && there(join(point, c.name)));

	if (todo.length === 0) {
		return;
	}

	const root = join(paths.data, "config-aside", key);
	// Numbered, not dated: a clock set back must never make the newest aside look oldest and be pruned.
	const aside = join(root, `${String((asideSeqs(root)[0] ?? 0) + 1).padStart(6, "0")}-${at.replaceAll(/[:.]/g, "-")}`);
	let used = false;

	for (const [i, c] of todo.entries()) {
		const src = join(point, c.name);
		const fail = (why: string, cause?: unknown) => new Error(MESSAGES.couldNotRestoreFile(c.path, why), { cause });
		const problem = configPathProblem(c.path, paths);

		if (problem) {
			throw fail(problem);
		}

		const next = `${c.path}.upkeep-new`;
		const to = join(aside, String(i));
		let moved = false;

		try {
			// A cut in the cross-file-system branch below left the old live folder beside it: stale when the live path is
			// there (its whole copy is in an aside), else possibly the only copy, so it goes back in first.
			const old = `${c.path}.upkeep-old`;

			if (there(old)) {
				if (there(c.path)) {
					dropTree(old, paths);
				} else {
					rename(old, c.path);
				}
			}

			// oxlint-disable-next-line no-await-in-loop -- each path is put back in turn, as the copy after it is
			if (await sameTree(src, c.path).catch(() => false)) {
				continue;
			}

			rmSync(next, { recursive: true, force: true });
			mkdirSync(dirname(c.path), { recursive: true });
			// oxlint-disable-next-line no-await-in-loop -- paths go back one at a time so a failure stops the rest
			await cp(src, next, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
			// oxlint-disable-next-line no-await-in-loop -- as above
			await flushTree(next);

			if (there(c.path)) {
				mkdirSync(aside, { recursive: true });
				used = true;

				try {
					rename(c.path, to);
					moved = true;
				} catch {
					// Data on another file system: a whole copy in the aside first, then the live path goes by a rename beside it.
					// oxlint-disable-next-line no-await-in-loop -- as above
					await cp(c.path, to, {
						recursive: true,
						verbatimSymlinks: true,
						preserveTimestamps: true,
						filter: dataOnly(() => undefined),
					});
					// oxlint-disable-next-line no-await-in-loop -- as above
					await flushTree(to);
					// From here the aside holds all of it, so a failure below puts the live path back from there.
					moved = true;
					rename(c.path, `${c.path}.upkeep-old`);
					dropTree(`${c.path}.upkeep-old`, paths);
				}
			}

			rename(next, c.path);
		} catch (error) {
			try {
				rmSync(next, { recursive: true, force: true });
			} catch {
				// Left for the next try, which clears it first.
			}

			// The live path is never left missing: what was moved aside goes back where it was.
			if (moved && !there(c.path)) {
				// oxlint-disable-next-line no-await-in-loop -- the loop ends here
				await cp(to, c.path, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
			}

			throw fail(error instanceof Error ? error.message : String(error), error);
		}
	}

	if (used) {
		const keep = new Set(asideSeqs(root).slice(0, ASIDE_KEEP));

		for (const name of readdirSync(root)) {
			if (!keep.has(seqOf(name))) {
				dropTree(join(root, name), paths);
			}
		}
	}
}

/** The number an aside's name starts with; 0 for a name without one, which is then the oldest. */
const seqOf = (name: string) => Number.parseInt(/^\d+/.exec(name)?.[0] ?? "0", 10);

/** The numbers of the asides under root, newest first, with 0 last so an empty root starts at 1. */
function asideSeqs(root: string): Array<number> {
	const seqs = there(root) ? readdirSync(root).map(seqOf) : [];

	return [...seqs, 0].toSorted((a, b) => b - a);
}

/**
 * Points link at target, by a new link renamed over it, so the name is never missing. One already pointing there is left
 * alone. Throws, with nothing beside it, where a folder has the name.
 */
export function relink(target: string, link: string): void {
	if (linkTarget(link) === target) {
		return;
	}

	const next = `${link}.upkeep-new`;
	rmSync(next, { force: true });
	symlinkSync(target, next);

	try {
		renameSync(next, link);
	} catch (error) {
		rmSync(next, { force: true });
		throw error;
	}
}

/** Where the link at p points, as written in it; null when p is no link. */
function linkTarget(p: string): string | null {
	return lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() ? readlinkSync(p) : null;
}

/** A new name in the folder for what Upkeep saves of a person's, which nothing of Upkeep's deletes. No two share one. */
function savedName(paths: Paths, key: string, name: string): string {
	const dir = join(paths.data, "changes", key);
	mkdirSync(dir, { recursive: true });
	const stem = join(dir, `${new Date().toISOString().replaceAll(":", "")}-${name}`);
	let to = stem;

	for (let i = 2; there(to); i++) {
		to = `${stem}-${i}`;
	}

	return to;
}

/**
 * Copies a file that a link is about to take the place of into <data>/changes/<key>, unless a restore point of the app
 * holds it already. Nothing of Upkeep's deletes that copy. A link or a folder at file is not copied.
 */
export async function keepFile(paths: Paths, key: string, file: string, log: (line: string) => void): Promise<void> {
	if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
		return;
	}

	for (const p of listBackups(paths, key)) {
		const point = join(backupDir(paths, key), p.version);
		const held = readMeta(point)?.files.find((f) => f.dest === file && f.link === undefined);

		// oxlint-disable-next-line no-await-in-loop -- stops at the first point that holds it
		if (held && (await sameTree(join(point, held.name), file).catch(() => false))) {
			return;
		}
	}

	const to = savedName(paths, key, basename(file));
	await copyFile(file, to);
	await flushTree(to);
	log(`${file} is replaced by a link. A copy of it is saved in ${to}`);
}

/**
 * Puts a link of a point back. Where a real folder stands and the link leads to a folder, 0.1.11 had replaced the link
 * by the update: the folder is swapped for the link, and what the person keeps in it moves to where the link leads. A
 * link to a folder that is gone is refused first, since the app would be gone with it.
 */
async function linkBack(
	paths: Paths,
	key: string,
	target: string,
	link: string,
	log: (line: string) => void,
): Promise<void> {
	if (there(`${link}.upkeep-old`)) {
		await settleWhole(link, paths, log);
	}

	if (!lstatSync(link, { throwIfNoEntry: false })?.isDirectory()) {
		await keepFile(paths, key, link, log);
		relink(target, link);

		return;
	}

	const next = `${link}.upkeep-new`;
	const mount = mountUnder(link);

	if (mount) {
		throw new Error(`${mount} is a mount point`);
	}

	rmSync(next, { recursive: true, force: true });
	symlinkSync(target, next);
	const at = folderAt(next);

	if (!existsSync(at) || !statSync(at).isDirectory()) {
		rmSync(next, { force: true });
		throw new Error(MESSAGES.folderLinkGone(link, at));
	}

	await exchange(link, at, paths, log);
}

/**
 * Puts a point's folder back, unless the live one is still the same: a failed install's put-back then works on a full
 * disk. Through a link, except where a point 0.1.11 took is only that link: the folder it leads to is that version's one
 * copy, so the link makes way and the folder stays.
 */
async function folderBack(
	paths: Paths,
	key: string,
	src: string,
	folder: string,
	run: Run,
	log: (line: string) => void,
): Promise<void> {
	await settleWhole(folder, paths, log);

	// A file the disk cannot read is not the same: its folder makes way, or a bad sector would keep the point from going back.
	if (await sameTree(src, folderAt(folder), true).catch(() => false)) {
		return;
	}

	const target = linkTarget(folder);

	const only =
		target !== null &&
		listBackups(paths, key).some((p) =>
			readMeta(join(backupDir(paths, key), p.version))?.files.some((f) => f.dest === folder && f.link === target),
		);

	await swapFolder(src, folder, paths, { copy: true, over: only, log, run });
}

/** How swapFolder treats its source and a link. */
type SwapOptions = {
	/** Keep src: a restore point's copy. */
	copy?: boolean;
	/** Replace a link at folder instead of writing where it leads. */
	over?: boolean;
	log: (line: string) => void;
	/** Flushes a copy in one call; without it each file is asked for on its own. */
	run?: Run;
};

/**
 * Puts src in place as folder: beside it first, then two renames, so a running copy keeps the files it has open and
 * the folder is missing only between the renames. A link at folder stays, and the swap happens where it leads. What
 * the person added to the old folder moves over, and wins over an older copy of it in a restore point; the rest is dropped. copy keeps
 * src; without it src is moved, falling back to a copy across file systems. A copy is on the disk before the first
 * rename, or a power cut would leave the folder in place with empty files in it.
 */
export async function swapFolder(
	src: string,
	folder: string,
	paths: Pick<Paths, "cache">,
	{ copy = false, over = false, log, run }: SwapOptions,
): Promise<void> {
	const at = over ? folder : folderAt(folder);
	const mount = mountUnder(at);
	const problem = mount ? `${mount} is a mount point` : over ? null : folderProblem(folder);

	if (problem) {
		throw new Error(problem);
	}

	await settleWhole(folder, paths, log);
	const next = `${at}.upkeep-new`;
	rmSync(next, { recursive: true, force: true });
	mkdirSync(dirname(at), { recursive: true });

	try {
		if (copy) {
			await copyWithout(
				src,
				next,
				new Set(ownEntries(at).sure.filter((n) => there(join(src, n)) && !broughtBy(src, n))),
			);
			await flushTree(next, run);
		} else {
			try {
				renameSync(src, next);
			} catch {
				await copyAhead(src, next, { recursive: true, verbatimSymlinks: true });
				await flushTree(next, run);
			}
		}
	} catch (error) {
		rmSync(next, { recursive: true, force: true });
		throw error;
	}

	await exchange(at, at, paths, log);
}

/** Copies the folder src to next without the top entries in skip: a newer one of the person's takes their place, so they need no room. */
async function copyWithout(src: string, next: string, skip: Set<string>): Promise<void> {
	if (skip.size === 0) {
		await copyAhead(src, next, { recursive: true, verbatimSymlinks: true });

		return;
	}

	mkdirSync(next);

	for (const n of readdirSync(src).filter((name) => !skip.has(name))) {
		// oxlint-disable-next-line no-await-in-loop -- one copy at a time
		await copyAhead(join(src, n), join(next, n), { recursive: true, verbatimSymlinks: true });
	}

	chmodSync(next, statSync(src).mode & 0o7777);
}

/**
 * Deletes the oldest restore points beyond keep. At least one is always kept.
 * Also deletes every point left half-built by a process that died: takeBackup clears only its own version's.
 * Waits for a pack of key still running first, so a point is never deleted under tar.
 */
export async function prune(paths: Paths, key: string, keep: number): Promise<void> {
	const root = backupDir(paths, key);
	await settled(root);

	if (existsSync(root)) {
		for (const name of readdirSync(root)) {
			if (name.endsWith(".upkeep-tmp") || name.endsWith(".upkeep-unpack") || name.includes(".upkeep-drop.")) {
				dropTree(join(root, name), paths);
			}
		}
	}

	for (const p of listBackups(paths, key).slice(Math.max(1, keep))) {
		dropTree(join(root, p.version), paths);
	}
}

/** A packed point's files, in its own folder beside meta.json, so the point is listed and read as before. */
const PACKED = ".upkeep-packed.tar.zst";

/** Marks a point that did not shrink by a tenth when packed, so it is not tried again. */
const PLAIN = ".upkeep-plain";

/** The bytes under p, links not followed; 0 for what cannot be read. */
function bytesOf(p: string): number {
	try {
		const st = lstatSync(p);

		if (!st.isDirectory()) {
			return st.size;
		}

		return readdirSync(p).reduce((n, name) => n + bytesOf(join(p, name)), 0);
	} catch {
		return 0;
	}
}

/** Whether the file starts as an AppImage does: ELF, with the type-2 magic at byte 8. False when it cannot be read. */
function isAppImageFile(file: string): boolean {
	let fd: number | null = null;

	try {
		fd = openSync(file, "r");
		const b = Buffer.alloc(11);

		return (
			readSync(fd, b, 0, 11, 0) === 11 &&
			b.toString("latin1", 0, 4) === "\u007fELF" &&
			b.toString("latin1", 8, 11) === "AI\u0002"
		);
	} catch {
		return false;
	} finally {
		if (fd !== null) {
			closeSync(fd);
		}
	}
}

/**
 * Packs every restore point of key but the newest into one zstd tarball inside its folder: a source build's kept
 * trees and a folder app's folder halve or better. The newest stays plain, since a rollback right after a failed start
 * renames from it, with no unpack and no extra disk. Skipped: a package or command point (the package is compressed,
 * a command has no files), a point whose files are all AppImages (squashfs, nothing to gain), unless the point also
 * holds keep_with_restore settings, and one that did not
 * shrink by a tenth before. The tarball is written aside and renamed in before the plain files go, so a cut run
 * leaves a whole tarball or none, and the next run finishes the delete. Needs GNU tar with zstd; when tar fails the
 * points stay plain and it is tried again after the next update. Never throws.
 */
export async function packOlder(paths: Paths, key: string, run: Run, log: (line: string) => void): Promise<void> {
	const root = backupDir(paths, key);

	for (const p of listBackups(paths, key).slice(1)) {
		const point = join(root, p.version);
		const meta = readMeta(point);
		// Settings pack well, so a point holding them is packed whatever its kind.
		const settings = (meta?.config?.length ?? 0) > 0;

		if (!meta || ((meta.deb || meta.rpm || meta.command) && !settings) || existsSync(join(point, PLAIN))) {
			continue;
		}

		const packed = join(point, PACKED);
		const tmp = `${packed}.upkeep-tmp`;
		const failed = (why: string) => log(`Could not pack the ${p.version} restore point of ${key}: ${why}`);

		try {
			rmSync(tmp, { force: true });
			const entries = readdirSync(point).filter((n) => n !== "meta.json" && n !== PACKED && n !== PLAIN);

			// A pack cut after its rename: the tarball is whole, so what is left plain goes.
			if (existsSync(packed)) {
				for (const n of entries) {
					dropTree(join(point, n), paths);
				}

				continue;
			}

			const files = meta.files.filter((f) => f.link === undefined);

			const images =
				!meta.tree && files.length > 0 && files.every((f) => !f.dir && isAppImageFile(join(point, f.name)));

			if (entries.length === 0 || (images && !settings)) {
				continue;
			}

			// oxlint-disable-next-line no-await-in-loop -- one tarball at a time, so two never fill the disk together
			const r = await run(["tar", "--zstd", "-cf", tmp, "-C", point, "--", ...entries], { timeoutMs: 600_000 });

			if (r.code !== 0) {
				rmSync(tmp, { force: true });
				failed((r.stderr || r.stdout).trim());

				return;
			}

			const before = entries.reduce((n, e) => n + bytesOf(join(point, e)), 0);

			if (statSync(tmp).size > before * 0.9) {
				rmSync(tmp, { force: true });
				writeFileSync(join(point, PLAIN), "");
				continue;
			}

			// oxlint-disable-next-line no-await-in-loop -- as above
			await flushTree(tmp, run);
			renameSync(tmp, packed);
			syncDir(point);

			for (const n of entries) {
				dropTree(join(point, n), paths);
			}

			log(`Packed the ${p.version} restore point of ${key}.`);
		} catch (error) {
			rmSync(tmp, { force: true });
			failed(error instanceof Error ? error.message : String(error));
		}
	}
}

/** The pack running for each app's backup folder, each chained after the one before it. Removed once settled. */
const packing = new Map<string, Promise<void>>();

/** Resolves once no pack runs in the backup folder root. A pack that failed has already logged and counts as settled. */
const settled = (root: string): Promise<void> => packing.get(root) ?? Promise.resolve();

/** Resolves once no pack of key's restore points runs in this process. Another process's pack is not seen. */
export function whenPacked(paths: Pick<Paths, "data">, key: string): Promise<void> {
	return settled(backupDir(paths, key));
}

/** Resolves once every pack this process started has settled: a command line awaits it before it exits. */
export async function allPacked(): Promise<void> {
	await Promise.all(packing.values());
}

/**
 * Starts packOlder for key without waiting for it, after any pack of key already running, so an update shows Done
 * without waiting on tar. Whatever reads or changes key's points (takeBackup, takePoint, prune, unpackPoint, a tree
 * point) waits for it first. Quitting mid-pack is safe: packOlder renames a whole tarball in or leaves the point plain.
 * A failure only logs, as packOlder does; one it did not expect is logged here rather than left unhandled.
 */
export function packLater(paths: Paths, key: string, run: Run, log: (line: string) => void): void {
	const root = backupDir(paths, key);

	const next = settled(root)
		.then(() => packOlder(paths, key, run, log))
		.catch((cause: unknown) => {
			log(`Could not pack the restore points of ${key}: ${cause instanceof Error ? cause.message : String(cause)}`);
		});

	packing.set(root, next);
	void next.finally(() => {
		if (packing.get(root) === next) {
			packing.delete(root);
		}
	});
}

/**
 * Makes a packed point plain again before it is put back, after any pack of its app still running: unpacked beside it into <point>.upkeep-unpack, each entry
 * renamed in over what a cut pack left, then the tarball removed. A plain point is left as it is. Throws when tar
 * fails, with the tarball kept, so nothing of the point is lost.
 */
export async function unpackPoint(point: string, paths: Pick<Paths, "cache">, run: Run): Promise<void> {
	// A pack still running drops the plain files after its rename: seen half way, the point would look plain and short.
	await settled(dirname(point));
	const packed = join(point, PACKED);

	if (!existsSync(packed)) {
		return;
	}

	const aside = `${point}.upkeep-unpack`;
	dropTree(aside, paths);
	mkdirSync(aside, { recursive: true });
	const r = await run(["tar", "--zstd", "-xpf", packed, "-C", aside], { timeoutMs: 600_000 });

	if (r.code !== 0) {
		dropTree(aside, paths);
		throw new Error(MESSAGES.couldNotUnpackPoint(basename(point), (r.stderr || r.stdout).trim()));
	}

	// On the disk before the tarball goes: until then it is the only whole copy.
	await flushTree(aside, run);

	for (const name of readdirSync(aside)) {
		dropTree(join(point, name), paths);
		renameSync(join(aside, name), join(point, name));
	}

	syncDir(point);
	dropTree(aside, paths);
	rmSync(packed, { force: true });
}
