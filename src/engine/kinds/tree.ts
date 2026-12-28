import { isUtf8 } from "node:buffer";
import {
	accessSync,
	constants,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { MESSAGES } from "../../shared/messages";
import type { AppSpec } from "../../shared/types";
import { writeAtomic } from "../atomic";
import { mountsOf, mountsUnder, mountUnder } from "../drop";
import { flushTree } from "../flush";
import {
	backupDir,
	CONFIG_DIR,
	pointName,
	pointTime,
	putConfigBack,
	readMeta,
	sameTree,
	saveConfig,
	sealPoint,
	whenPacked,
	wholePoint,
} from "../backup";
import type { BackupMeta } from "../backup";
import { expandHome } from "../paths";
import type { Paths } from "../paths";
import { installAside } from "../run";
import type { Run } from "../run";
import { worksIn } from "../running";
import { nonInteractive } from "./context";

export type Tree = NonNullable<BackupMeta["tree"]>;

export type TreeCtx = {
	paths: Paths;
	run: Run;
	log: (line: string) => void;
	/** Every step that writes the tree reports its pid here, so recovery can end it first. */
	onStart?: (pid: number) => void;
	/** The rename every put-back uses. Tests pass one that fails once, to stop a put-back midway. */
	rename?: (from: string, to: string) => void;
	/** The current table's keep_with_restore: the saved settings restoreTree may put back. None when absent. */
	config?: Array<string>;
	/** The checkout had no local change when this run began, so one in it now is the build's and goes with the update. */
	clean?: boolean;
	/** What leftOf says of the checkout's local changes, when they are the last build's own: the point keeps them. */
	left?: string;
	/** The tag the update was moving the checkout to, for a recovery: git may have been cut off with half its files written. */
	to?: string;
	/** When that move began: only locks of HEAD and the branch made since are its own. */
	began?: number;
	/** An earlier try found that git was cut off and took its lock away, and did not finish. */
	cut?: boolean;
	/** Told that git was cut off, before its lock goes: the next try has only the marker to know it by. */
	wasCut?: () => void;
	procRoot?: string;
	/** Told the path that stops a put-back, for the marker and the row; half when only the checkout is still to go back. */
	waitsFor?: (path: string, half: boolean) => void;
};

/** The placeholders a table may use; anything else was refused when apps.toml was read. */
export type Vars = Partial<Record<"stage" | "tag" | "version" | "needs" | "point", string>>;

/** Fills {stage}, {tag}, {version}, {needs} and {point}. ${var} belongs to the shell and is left alone. */
export function fill(text: string, vars: Vars): string {
	return text.replaceAll(/(?<!\$)\{(stage|tag|version|needs|point)\}/g, (m, k: keyof Vars) => vars[k] ?? m);
}

/** A table path: ~ expanded under the engine's home, a relative path taken inside dir. */
export function resolvePath(p: string, paths: Paths, dir: string | null): string {
	const e = expandHome(p, paths.home);

	return isAbsolute(e) || !dir ? e : join(dir, e);
}

/**
 * Refuses a table path before anything removes, renames or copies over it. Refused: a path that is not absolute or
 * has a .. segment; the root, the home directory or any directory above it; dir or any directory above it; anything
 * in not or above it; and, when under is given, a path outside every root in under (a root itself counts as inside,
 * so pass it in not too when it must not be touched whole). With under, the path's parent is also resolved through
 * its links and must still land inside a root, so dir/link/x with link pointing elsewhere is refused; the last segment
 * is not followed, so a link in keep is kept as a link. apps.toml was checked when it was read; this holds when a
 * placeholder, a glob or an edited table names something else. Returns the path normalized.
 */
export function safePath(
	p: string,
	paths: Paths,
	o: { dir: string | null; under?: Array<string>; not?: Array<string> },
): string {
	if (!isAbsolute(p) || p.split("/").includes("..")) {
		throw new Error(MESSAGES.refusedNotPlain(p));
	}

	const n = normalize(p).replace(/(.)\/+$/, "$1");
	const covers = (q: string) => q === n || q.startsWith(n === "/" ? "/" : `${n}/`);

	for (const q of [paths.home, o.dir, ...(o.not ?? [])]) {
		if (q && covers(normalize(q))) {
			throw new Error(MESSAGES.refusedHoldsMore(p));
		}
	}

	if (o.under && !o.under.some((u) => n === u || n.startsWith(`${u}/`))) {
		throw new Error(MESSAGES.refusedOutside(p));
	}

	if (o.under) {
		const real = join(realOf(dirname(n)), basename(n));

		if (!o.under.map(realOf).some((u) => real === u || real.startsWith(`${u}/`))) {
			throw new Error(MESSAGES.refusedLinkOutside(p));
		}
	}

	return n;
}

/** p with its links resolved; the part that does not exist yet is joined as written onto its nearest real parent. */
function realOf(p: string): string {
	const rest: Array<string> = [];
	let at = p;

	while (!exists(at) && at !== dirname(at)) {
		rest.unshift(basename(at));
		at = dirname(at);
	}

	try {
		return join(realpathSync(at), ...rest);
	} catch {
		// A dangling link or a loop: nothing safe can be said about where it leads.
		throw new Error(MESSAGES.refusedLinkNowhere(p));
	}
}

/** What keep, hold and prune may touch: dir, or the stage's parent for a table that builds only into a stage. */
export const scopeOf = (dir: string | null, stage: string | null | undefined): string | null =>
	dir ?? (stage ? dirname(stage) : null);

/** safePath for keep, hold and prune: strictly inside the scope. With no scope, nothing passes. */
export const inScope = (p: string, paths: Paths, dir: string | null, scope: string | null): string =>
	safePath(p, paths, { dir, under: scope ? [scope] : [], not: scope ? [scope] : [] });

/** True when anything is at p, a dangling link included; false on any stat error. */
const exists = (p: string) => {
	try {
		lstatSync(p);

		return true;
	} catch {
		return false;
	}
};

/** The paths a pattern names, links not followed. A pattern with no glob character names itself when it exists. */
export function expandGlob(pattern: string, paths: Paths, dir: string | null): Array<string> {
	const full = resolvePath(pattern, paths, dir);
	const parts = full.split("/");
	const at = parts.findIndex((s) => /[*?[]/.test(s));

	if (at < 0) {
		return exists(full) ? [full] : [];
	}

	const base = parts.slice(0, at).join("/") || "/";
	const glob = new Bun.Glob(parts.slice(at).join("/"));

	try {
		return [...glob.scanSync({ cwd: base, onlyFiles: false, dot: true, followSymlinks: false })]
			.map((m) => join(base, m))
			.toSorted();
	} catch {
		return [];
	}
}

const LONG = 30 * 60_000;

/** The first line of s after trimming, or an empty string; the short form of a failed command's output for an error message. */
const firstLine = (s: string) => s.trim().split("\n")[0] ?? "";

/** The file in a restore point with the last build's own change to tracked files, which goes back with its version. */
const LEFT = "left.patch";

/** Every change to a checkout's tracked files as a patch git apply can read, whatever the person's git settings. */
const DIFF = [
	"-c",
	"diff.noprefix=false",
	"-c",
	"diff.mnemonicPrefix=false",
	"diff",
	"--binary",
	"--full-index",
	"--no-ext-diff",
	"--no-textconv",
	"--no-color",
	"-U3",
	"--submodule=short",
];

/** Writes that patch into file. */
const saveDiff = (dir: string, file: string, ctx: TreeCtx) =>
	ctx.run(["git", "-C", dir, ...DIFF, `--output=${file}`, "HEAD"], { timeoutMs: 120_000 });

/**
 * A hash of a checkout's local changes: the folder, HEAD, and the patch with git's own hash of each changed file, so one
 * byte more, a commit on top or another folder gives another. Null with no change, and for one not to be taken for a
 * build's: anything staged, a submodule, or a deleted file, in whose place a person may have put something git ignores.
 * Null too where git was told not to look at a file (assume-unchanged): an edit there shows in none of these.
 */
export async function leftOf(dir: string, run: Run): Promise<string | null> {
	const git = (...args: Array<string>) => run(["git", "-C", dir, ...args], { timeoutMs: 120_000 });
	const head = await git("rev-parse", "HEAD", "--show-prefix");
	const status = await git("status", "--porcelain", "-z", "--untracked-files=no");
	const diff = await git(...DIFF, "HEAD");
	const marks = await git("ls-files", "-v", "-z");
	const files = status.stdout.split("\0").filter(Boolean);

	const plain =
		[head, status, diff, marks].every((r) => r.code === 0) &&
		// Below the checkout's root git also prints the folder, and git apply would leave out what is above it.
		/^[0-9a-f]+$/.test(head.stdout.trim()) &&
		files.length > 0 &&
		files.every((f) => /^ [MT] /.test(f)) &&
		!/(?:^|\0)[a-z] /.test(marks.stdout) &&
		!/^[+-]Subproject commit /m.test(diff.stdout);

	const all = [dir, head.stdout, status.stdout, diff.stdout].join("\0");

	return plain ? new Bun.CryptoHasher("sha256").update(all).digest("hex") : null;
}

/**
 * The untracked files, ignored ones too, that a move of the checkout from one commit to another would write over: git gives no word of an
 * ignored one, nor of any when forced. A file can stand where commit has a folder, and a folder where it has a file.
 * Null when git cannot say. Paths are from root, the checkout's top.
 */
export async function inTheWay(
	dir: string,
	commit: string,
	run: Run,
	from = "HEAD",
): Promise<{ root: string; files: Array<string> } | null> {
	const git = (...args: Array<string>) => run(["git", "-C", dir, ...args], { timeoutMs: 120_000 });
	const top = await git("rev-parse", "--show-cdup");
	const added = await git("diff-tree", "-r", "-z", "--no-renames", "--diff-filter=A", from, commit);

	if (top.code !== 0 || added.code !== 0) {
		return null;
	}

	const root = resolve(dir, top.stdout.trim());
	const spots = new Set<string>();
	// Pairs: ":<old mode> <new mode> ...", then the path.
	const parts = added.stdout.split("\0");

	for (let i = 0; i + 1 < parts.length; i += 2) {
		const spot = standsAt(root, parts[i + 1] ?? "");

		// Git leaves what is in a submodule's folder alone.
		if (spot && !(parts[i]?.startsWith(":000000 160000") && lstatSync(join(root, spot)).isDirectory())) {
			spots.add(spot);
		}
	}

	const files: Array<string> = [];

	for (const some of chunks([...spots])) {
		// oxlint-disable-next-line no-await-in-loop -- one command line holds only so many paths
		const r = await run(["git", "-C", root, "--literal-pathspecs", "ls-files", "-z", "--others", "--", ...some], {
			timeoutMs: 120_000,
		});

		if (r.code !== 0) {
			return null;
		}

		files.push(...r.stdout.split("\0").filter(Boolean));
	}

	return { root, files };
}

/**
 * True when git is set to move submodules with the checkout and one has an edit in it: git writes over that edit even
 * with reset --keep. The status Upkeep refuses an update on hides it where .gitmodules says ignore = dirty.
 */
export async function movesSubmoduleEdit(dir: string, run: Run): Promise<boolean> {
	const git = (...args: Array<string>) => run(["git", "-C", dir, ...args], { timeoutMs: 120_000 });
	const recurse = await git("config", "--bool", "submodule.recurse");

	if (recurse.stdout.trim() !== "true") {
		return false;
	}

	const status = await git("status", "--porcelain=v2", "--untracked-files=no", "--ignore-submodules=untracked");

	return status.code !== 0 || /^[12u] .. S.M/m.test(status.stdout);
}

/** What stands on disk at path under root: path itself, the first part of it that is no folder, or null for nothing. */
function standsAt(root: string, path: string): string | null {
	const parts = path.split("/");

	for (let n = 1; n <= parts.length; n++) {
		const part = parts.slice(0, n).join("/");
		const there = lstatSync(join(root, part), { throwIfNoEntry: false });

		if (!there?.isDirectory()) {
			return there ? part : null;
		}
	}

	return path;
}

/** Paths in lists short enough for one command line. */
const chunks = (paths: Array<string>) =>
	Array.from({ length: Math.ceil(paths.length / 200) }, (_, i) => paths.slice(i * 200, (i + 1) * 200));

/** The point a version's restore files live in. */
export const pointOf = (paths: Paths, key: string, version: string) => join(backupDir(paths, key), pointName(version));

/**
 * Takes the restore point of a built app before its build: the kept paths (cp -a, so links and modes
 * survive), each record's output, what needs prints, the files place will replace, and HEAD. Built aside and
 * renamed in, as every restore point is.
 */
export async function takeTree(
	spec: AppSpec,
	ctx: TreeCtx,
	o: { version: string; at: string; vars: Vars },
): Promise<{ point: string; tree: Tree }> {
	const dir = spec.dir ? resolvePath(spec.dir, ctx.paths, null) : null;
	const scope = scopeOf(dir, o.vars.stage);
	const point = pointOf(ctx.paths, spec.key, o.version);
	const tmp = `${point}.upkeep-tmp`;
	// A pack of this app's points may still run from the last update, and may hold a point of this same version.
	await whenPacked(ctx.paths, spec.key);
	const at = pointTime(ctx.paths, spec.key, o.version, o.at);
	rmSync(tmp, { recursive: true, force: true });
	mkdirSync(tmp, { recursive: true });

	try {
		const tree: Tree = {
			spec,
			dir,
			scope,
			stage: o.vars.stage ?? null,
			commit: null,
			kept: [],
			records: [],
			needs: [],
			placed: [],
		};

		for (const pattern of spec.keep ?? []) {
			for (const p of expandGlob(pattern, ctx.paths, dir).map((x) => inScope(x, ctx.paths, dir, scope))) {
				const rel = relative(dir ?? "/", p);
				const into = join(tmp, "keep", rel);
				mkdirSync(dirname(into), { recursive: true });
				// oxlint-disable-next-line no-await-in-loop -- one copy at a time, each a big tree
				const r = await ctx.run(["cp", "-a", p, into], { timeoutMs: LONG });

				if (r.code !== 0) {
					throw new Error(`cp ${rel}: ${firstLine(r.stderr || r.stdout)}`);
				}

				tree.kept.push({ rel, link: lstatSync(p).isSymbolicLink() });
			}
		}

		for (const rec of spec.record ?? []) {
			// A record is a file in the point itself: never a path, and never a name the point already uses.
			if (/[/\0]/.test(rec.file) || [".", "..", "", "meta.json", "keep", CONFIG_DIR, LEFT].includes(rec.file)) {
				throw new Error(MESSAGES.recordNotPlainName(rec.file));
			}

			const argv = rec.run.map((a) => fill(a, { ...o.vars, point: tmp }));
			// oxlint-disable-next-line no-await-in-loop -- a record may read the one before it
			const r = await ctx.run(argv, { cwd: dir ?? undefined, timeoutMs: LONG, killTree: true, onStart: ctx.onStart });

			if (r.code !== 0) {
				throw new Error(`${rec.file}: ${firstLine(r.stderr || r.stdout)}`);
			}

			writeFileSync(join(tmp, rec.file), r.stdout);
			tree.records.push(rec.file);
		}

		if (spec.needs) {
			const r = await ctx.run(spec.needs, { timeoutMs: 60_000 });
			tree.needs =
				r.code === 0
					? r.stdout
							.split("\n")
							.map((l) => l.trim())
							.filter(Boolean)
					: [];

			if (tree.needs.length === 0) {
				throw new Error(MESSAGES.needsPrintedNothing(firstLine(r.stderr || r.stdout)));
			}
		}

		for (const [i, pl] of (spec.place ?? []).entries()) {
			const to = resolvePath(fill(pl.to, o.vars), ctx.paths, dir);

			// A directory target is moved into the point when place runs; a file is copied now.
			if (!exists(to) || !lstatSync(to).isFile()) {
				continue;
			}

			const name = `placed-${i}`;
			// oxlint-disable-next-line no-await-in-loop -- one copy at a time
			const r = await ctx.run(["cp", "-a", to, join(tmp, name)], { timeoutMs: LONG });

			if (r.code !== 0) {
				throw new Error(`cp ${to}: ${firstLine(r.stderr || r.stdout)}`);
			}

			tree.placed.push({ to, name });
		}

		if (dir) {
			const r = await ctx.run(["git", "-C", dir, "rev-parse", "HEAD"], { timeoutMs: 60_000 });

			if (r.code !== 0) {
				throw new Error(`git rev-parse: ${firstLine(r.stderr || r.stdout)}`);
			}

			tree.commit = firstLine(r.stdout);

			if (ctx.left) {
				const saved = await saveDiff(dir, join(tmp, LEFT), ctx);

				if (saved.code !== 0) {
					throw new Error(`git diff: ${firstLine(saved.stderr || saved.stdout)}`);
				}

				tree.left = ctx.left;
			}
		}

		const meta: BackupMeta = { version: o.version, at, files: [], sudo: false, tree };
		const config = await saveConfig(tmp, spec, ctx.paths, ctx.log);

		if (config.length > 0) {
			meta.config = config;
		}

		await sealPoint(tmp, point, meta, ctx.paths, ctx.run, LEFT);

		return { point, tree };
	} catch (error) {
		rmSync(tmp, { recursive: true, force: true });
		throw error;
	}
}

/** Adds a directory place moved into the point, so a rollback can rename it back. */
export function notePlaced(point: string, entry: { to: string; name: string }): void {
	const meta = readMeta(point);

	if (!meta?.tree) {
		throw new Error(`No restore point at ${point}.`);
	}

	meta.tree.placed.push(entry);
	writeAtomic(join(point, "meta.json"), JSON.stringify(meta, null, "\t"));
}

/**
 * Puts one directory back by rename: delete a stale <p>.upkeep-failed, move <p> aside, rename the old copy in,
 * delete what was moved aside. Safe to run again from the top after a stop at any point. Throws, with nothing moved,
 * when a disk is mounted in what would be deleted.
 */
function swapIn(src: string, p: string, rename: (a: string, b: string) => void, table: string): void {
	const failed = `${p}.upkeep-failed`;
	const mount = mountUnder(p, table) ?? mountUnder(failed, table);

	if (mount) {
		throw new Error(`${mount} is a mount point`);
	}

	rmSync(failed, { recursive: true, force: true });

	if (exists(p)) {
		rename(p, failed);
	}

	rename(src, p);
	rmSync(failed, { recursive: true, force: true });
}

/** The permission bits of p in octal, setuid and sticky included; throws when p is missing. */
const modeOf = (p: string) => (statSync(p).mode & 0o7777).toString(8);

/**
 * Takes away the locks of a git that was killed; true when there was one. Every later git refuses to run beside them, so
 * nothing could be put back. All stay while any git works in the checkout: they may be that one's. The lock of the index
 * always goes. Those of HEAD and of the branch it names go only when an update's own marker names the move and they were
 * made since it began: git takes them once the files are written, so they too mean a move that was cut off.
 */
async function freeLock(dir: string, ctx: TreeCtx): Promise<boolean> {
	const git = (...args: Array<string>) => ctx.run(["git", "-C", dir, ...args], { timeoutMs: 60_000 });
	const { to, began } = ctx;
	const names = ["index.lock"];

	if (to !== undefined && began !== undefined) {
		// Says nothing when HEAD is detached.
		const branch = firstLine((await git("symbolic-ref", "-q", "HEAD")).stdout);
		names.push("HEAD.lock", ...(branch ? [`${branch}.lock`] : []));
	}

	const r = await git("rev-parse", ...names.flatMap((n) => ["--git-path", n]));
	const paths = r.code === 0 ? r.stdout.split("\n").map((p) => resolve(dir, p)) : [];

	const locks = paths.filter((p, i) => {
		const made = p.endsWith(`/${names[i]}`) ? statSync(p, { throwIfNoEntry: false })?.mtimeMs : undefined;

		return made !== undefined && (i === 0 || made >= (began ?? Infinity));
	});

	if (locks.length === 0 || worksIn("git", dir, ctx.procRoot)) {
		return false;
	}

	ctx.wasCut?.();

	for (const lock of locks) {
		rmSync(lock);
		ctx.log(`Removed ${lock}: the git that made it was cut off.`);
	}

	return true;
}

/**
 * A new name for what Upkeep takes out of a checkout: a patch of its tracked files, or a folder of untracked ones.
 * Outside the restore points, which the next update or a prune deletes; nothing of Upkeep's deletes this one, and no two
 * share a name.
 */
function changesFile(paths: Paths, key: string, version: string, ext = "patch"): string {
	const dir = join(paths.data, "changes", key);
	mkdirSync(dir, { recursive: true });
	const stem = join(dir, `${new Date().toISOString().replaceAll(":", "")}-${version}`);
	let file = `${stem}.${ext}`;

	for (let i = 2; existsSync(file); i++) {
		file = `${stem}-${i}.${ext}`;
	}

	return file;
}

/**
 * Copies what the last build left out of the point, which is pruned one day: a person may have edited a file while that
 * build ran, and the two cannot be told apart.
 */
export function copyLeft(point: string, ctx: TreeCtx): void {
	const from = join(point, LEFT);

	if (existsSync(from)) {
		const file = changesFile(ctx.paths, basename(dirname(point)), basename(point));
		copyFileSync(from, file);
		ctx.log(`The changes the last build left in the checkout are saved in ${file}`);
	}
}

/** A path as git prints it with core.quotePath, one character per byte: a name on disk need not be UTF-8. */
const unquoted = (p: string) =>
	p.replaceAll(/^"|"$/g, "").replaceAll(/\\(\d{3}|.)/g, (_, c: string) => {
		const at = "abtnvfr".indexOf(c);

		return c.length === 3 ? String.fromCodePoint(Number.parseInt(c, 8)) : at < 0 ? c : String.fromCodePoint(7 + at);
	});

/** An unquoted path under root as its bytes. */
const bytesOf = (root: string, path: string) => Buffer.concat([Buffer.from(`${root}/`), Buffer.from(path, "latin1")]);

/** Runs git in a checkout and gives what it printed; throws when it fails. Names are quoted, for unquoted to read. */
const gitIn =
	(dir: string, run: Run) =>
	async (...args: Array<string>) => {
		const r = await run(["git", "-C", dir, "-c", "core.quotePath=true", ...args], { timeoutMs: 120_000 });

		return r.code === 0 ? r.stdout : Promise.reject(new Error(`git: ${firstLine(r.stderr || r.stdout)}`));
	};

/** The top of the checkout dir is in, links followed, as the mount table has it. */
const topOf = async (git: ReturnType<typeof gitIn>, dir: string) =>
	realpathSync(resolve(dir, (await git("rev-parse", "--show-cdup")).trim()));

/** Asks git for the paths that differ, one a line and from the top of the checkout. */
const NAMES = ["diff", "--name-only", "--no-renames", "--no-relative"];

/**
 * The disk mounted inside a checkout that a move to these commits writes on, or null: git writes what differs between
 * the versions, and a forced move also what differs on disk. A disk no such file is on, or that holds the whole checkout,
 * is not in the way. With back, a file git was told to assume unchanged counts when it is there: a forced move takes that
 * mark off. One that is missing does not, or a disk mounted over git's placeholder files would stop every way back.
 */
export async function mountInTheWay(dir: string, to: Array<string>, ctx: TreeCtx, back = false) {
	const git = gitIn(dir, ctx.run);
	const root = await topOf(git, dir);
	const mounts = mountsUnder(root, mountsOf(ctx.procRoot)).filter((m) => m !== root);

	if (mounts.length === 0) {
		return null;
	}

	const names = [...NAMES, "--ignore-submodules=all"];
	const lists = to.flatMap((c) => [git(...names, c, "--"), git(...names, "HEAD", c, "--")]);
	const marked = back ? await git("ls-files", "-v", "--full-name", ":/") : "";
	const hidden = [...marked.matchAll(/^[a-z] (.+)$/gm)].map((m) => unquoted(m[1] ?? ""));
	const written = (await Promise.all(lists)).flatMap((l) => l.split("\n").map(unquoted));
	written.push(...hidden.filter((p) => existsSync(bytesOf(root, p))));

	const mount = mounts.find((m) => {
		const at = Buffer.from(`${relative(root, m)}/`).toString("latin1");

		return written.some((p) => `${p}/`.startsWith(at) || at.startsWith(`${p}/`));
	});

	return mount ?? null;
}

/**
 * The untracked files copied away before git moves, from the top of the checkout, and the commits it goes through. Each
 * file has its stampOf from before its copy, or null when git ignores it: a service may write to such a file all the
 * time, and that would stop every way back.
 */
type Copied = { files: Map<string, string | null>; stops: Array<string> };

/** A file as it stands: another one at its path, or one written to again, has another. */
const stampOf = (path: string) => {
	const { ino, size, ctimeMs } = lstatSync(path);

	return [ino, size, ctimeMs].join(" ");
};

/** Why going back must not begin. Nothing has moved yet; path is what a person has to move away, when one thing is. */
export type InTheWay = { why: string; path?: string };

/** The reason that names a path where git has a file or folder and a person has something else. */
const replaced = (path: string): InTheWay => ({
	why: `git has something else at ${path}. Move what is there away and try again`,
	path,
});

/**
 * Why going back must not begin, or null: something of a person's stands in the way that no patch or copy holds. Git
 * does not list a folder, a repo or a link in place of a file it tracks, and deletes it, so each path either release has
 * is looked at on disk. What is there must be of the kind one of them has there (a git cut off in its move leaves both),
 * or nothing (an empty folder is nothing), and open to this user. The index has no say: a person can add to it, and a
 * file taken out of it is in no patch. A plain file where only the old release has something
 * passes too: copyInTheWay copies it. Nor may git write on a disk mounted inside.
 * Inside submodules nothing is looked at, but for one in the place of a file of the old release; nor inside the folders
 * the point keeps.
 */
export async function inTheWayOfBack(point: string, ctx: TreeCtx, copied?: Copied): Promise<InTheWay | null> {
	const tree = readMeta(point)?.tree;

	if (!tree?.dir || !tree.commit) {
		return null;
	}

	const { dir, commit } = tree;

	const git = gitIn(dir, ctx.run);

	try {
		const root = await topOf(git, dir);
		const stops = [...(ctx.to ? [ctx.to] : []), commit];
		const mount = await mountInTheWay(dir, stops, ctx, true);

		if (mount) {
			return { why: `${mount} is a mount point`, path: mount };
		}

		// What may stand at each path: d a folder, f a file, l a link. At a path only the commit going back
		// to has, a file is fine too: inTheWay finds it and it is copied first. Not when it cannot read the name.
		const kinds = new Map<string, string>();
		// The files and links of the commit going back to, and the submodules of the others: git deletes a folder that is
		// in the place of such a file whole, with what git ls-files --others does not list in it.
		const files = new Set<string>();
		const subs = new Set<string>();

		for (const c of ["HEAD", ...stops]) {
			// oxlint-disable-next-line no-await-in-loop -- one git at a time in a checkout
			const list = await git("ls-tree", "-r", "--full-tree", c);

			for (const [, mode = "", quoted = ""] of list.matchAll(/^(\d\d)\d{4} [^\t]*\t(.+)$/gm)) {
				const path = unquoted(quoted);
				// inTheWay reads names as text, so no copy is made at any other.
				const readable = c === commit && isUtf8(Buffer.from(path, "latin1"));

				if (mode === "16") {
					subs.add(path);
				} else if (c === commit) {
					files.add(path);
				}

				for (let p = path, kind = { 10: "f", 12: "lf", 16: "d" }[mode] ?? ""; p !== "."; p = dirname(p), kind = "d") {
					const known = kinds.get(p);
					const fresh = readable || kind === "d" ? kind + (readable ? "f" : "") : c === commit ? "" : kind;
					const more = (c === commit && !readable) || known?.includes(kind) ? "" : kind;
					// Where the commit going back to has a file, nobody could list what a person put in a folder of such a name.
					const unlisted = c === commit && !readable && kind !== "d";
					kinds.set(p, known === undefined ? fresh : unlisted ? known.replace("d", "") : known + more);
				}
			}
		}

		// Taken out of the index and kept on disk: the patch says it is deleted, and holds nothing of it.
		const out = await git(...NAMES, "--cached", "--diff-filter=D", "HEAD");

		const untracked = new Set(out.split("\n").map(unquoted));

		// Added to git by a person: no release has it.
		const added = (await git(...NAMES, "--diff-filter=A", "HEAD")).split("\n").map(unquoted);

		for (const p of added.filter((a) => !kinds.has(a))) {
			for (let up = dirname(p); up !== "."; up = dirname(up)) {
				if (files.has(up)) {
					return replaced(bytesOf(root, p).toString());
				}
			}
		}

		const kept = tree.kept.map((k) => Buffer.from(relative(root, join(realpathSync(dir), k.rel))).toString("latin1"));

		for (const [p, kind] of kinds) {
			const path = bytesOf(root, p);
			let st: Stats;

			try {
				st = lstatSync(path);
			} catch {
				continue;
			}

			const is = st.isDirectory() ? "d" : st.isSymbolicLink() ? "l" : st.isFile() ? "f" : "other";

			const empty = is === "d" && !kind.includes("d") && readdirSync(path).length === 0;

			const held = kind.includes(is) && (is === "d" || !untracked.has(p));

			if (!empty && !held && !kept.some((k) => p === k || p.startsWith(`${k}/`))) {
				return replaced(path.toString());
			}

			if (is === "d" && files.has(p) && subs.has(p)) {
				// oxlint-disable-next-line no-await-in-loop -- one git at a time in a checkout
				if (await holdsOwn(path.toString(), ctx.run)) {
					return replaced(path.toString());
				}
			}

			// The patch or the copy must read a file, and git a folder; they fail only when the built files are back already.
			if (is === "f" || is === "d") {
				accessSync(path, is === "f" ? constants.R_OK : constants.X_OK);
			}
		}

		const steps = copied?.stops ?? ["HEAD", commit];

		for (const [i, next] of steps.slice(1).entries()) {
			// oxlint-disable-next-line no-await-in-loop -- one git at a time in a checkout
			const way = await inTheWay(dir, next, ctx.run, steps[i]);

			for (const f of way?.files ?? []) {
				const path = join(way?.root ?? "", f);

				const stamp = copied?.files.get(f);

				// A repo of its own is listed as a folder. Once the copies are made, a file not among them has come since,
				// and one with another stamp is newer than its copy.
				if (f.endsWith("/") || (copied && (stamp === undefined || (stamp && stamp !== stampOf(path))))) {
					return replaced(path);
				}

				if (lstatSync(path).isFile()) {
					accessSync(path, constants.R_OK);
				}
			}
		}

		return null;
	} catch (error) {
		// A file or folder closed to this user names itself in its error.
		const path = error instanceof Error && "path" in error ? String(error.path) : undefined;

		return path
			? { why: `${path} is closed to your user. Open it or move it away and try again`, path }
			: { why: error instanceof Error ? error.message : String(error) };
	}
}

/**
 * Whether a submodule's folder holds anything its commit does not, ignored files too. Empty is how git leaves one nobody
 * set up; with files and no .git file of git's own, nothing can say whose they are.
 */
async function holdsOwn(dir: string, run: Run): Promise<boolean> {
	if (readdirSync(dir).length === 0) {
		return false;
	}

	if (!statSync(join(dir, ".git"), { throwIfNoEntry: false })?.isFile()) {
		return true;
	}

	const own = await gitIn(dir, run)("status", "--porcelain", "--ignored", "--ignore-submodules=none");

	return own !== "";
}

/** Throws when something of a person's is in the way of going back, and tells who asked what it is. */
async function clearWay(point: string, ctx: TreeCtx, copied?: Copied): Promise<void> {
	const inWay = await inTheWayOfBack(point, ctx, copied);

	if (inWay?.path) {
		ctx.waitsFor?.(inWay.path, copied !== undefined);
	}

	if (inWay) {
		throw new Error(inWay.why);
	}
}

/**
 * Copies the untracked files a move to commit would write over, under their own paths, and adds them to all; throws
 * when one stays uncopied.
 */
async function copyInTheWay(point: string, dir: string, from: string, commit: string, ctx: TreeCtx, all: Copied) {
	const way = await inTheWay(dir, commit, ctx.run, from);

	if (!way) {
		throw new Error(`git: cannot compare ${dir} with ${commit}`);
	}

	if (way.files.length === 0) {
		return;
	}

	const to = changesFile(ctx.paths, basename(dirname(point)), basename(point), "files");
	mkdirSync(to);

	for (const some of chunks(way.files)) {
		// oxlint-disable-next-line no-await-in-loop -- one git at a time in a checkout
		const r = await ctx.run(
			[
				"git",
				"-C",
				way.root,
				"--literal-pathspecs",
				"ls-files",
				"-z",
				"--others",
				"--ignored",
				"--exclude-standard",
				"--",
				...some,
			],
			{ timeoutMs: 120_000 },
		);

		if (r.code !== 0) {
			throw new Error(`git: ${firstLine(r.stderr || r.stdout)}`);
		}

		const ignored = new Set(r.stdout.split("\0"));

		for (const f of some) {
			all.files.set(f, ignored.has(f) ? null : stampOf(join(way.root, f)));
		}
	}

	for (const some of chunks(way.files)) {
		// oxlint-disable-next-line no-await-in-loop -- one command line holds only so many paths
		const r = await ctx.run(["cp", "-a", "--parents", "-t", to, "--", ...some], {
			cwd: way.root,
			timeoutMs: LONG,
			killTree: true,
			onStart: ctx.onStart,
		});

		if (r.code !== 0) {
			throw new Error(`cp ${dir}: ${firstLine(r.stderr || r.stdout)}`);
		}
	}

	const late = (await inTheWay(dir, commit, ctx.run, from))?.files.find((f) => !all.files.has(f));

	if (late !== undefined) {
		throw new Error(`${join(way.root, late)} is new since the files in the way were copied`);
	}

	// Git writes over the originals next.
	await flushTree(to);
	ctx.log(`Untracked files in ${dir} were in the way of going back. They are saved in ${to}`);
}

/**
 * Takes the skip-worktree mark off the files on disk that a move to commit would change. Git will not write over an edit
 * in one of them even when forced, and shows it nowhere, so the built files would go back and the checkout would not. A
 * file a sparse checkout leaves out is not on disk and keeps its mark.
 */
async function showSkipped(dir: string, commit: string, run: Run): Promise<void> {
	const git = (from: string, ...args: Array<string>) =>
		run(["git", "-C", from, "--literal-pathspecs", ...args], { timeoutMs: 120_000 });

	const root = resolve(dir, (await git(dir, "rev-parse", "--show-cdup")).stdout.trim());
	const marks = await git(root, "ls-files", "-v", "-z");
	const skipped = new Set(marks.stdout.split("\0").flatMap((l) => (/^S /i.test(l) ? [l.slice(2)] : [])));

	if (skipped.size === 0) {
		return;
	}

	const moved = await git(root, "diff-tree", "-r", "-z", "--no-renames", "--name-only", "HEAD", commit);
	const files = moved.stdout.split("\0").filter((f) => skipped.has(f) && standsAt(root, f) === f);

	for (const some of chunks(files)) {
		// oxlint-disable-next-line no-await-in-loop -- one command line holds only so many paths
		await git(root, "update-index", "--no-skip-worktree", "--", ...some);
	}
}

/**
 * Moves the checkout back to commit. A build may rewrite a tracked file (npm its lockfile), and git then refuses to
 * move: the old build would stay beside the new source. So a change in the way is saved in a file of its own, one git
 * was told not to show too, any untracked file in the way is copied, and the move is forced. Unless ctx.clean says the changes
 * are the build's, git is asked first, which carries a person's edit over where it can. What the build of the version
 * going back had itself left in the checkout is put on top at the end: it may be that version's own settings. A move
 * that was cut off is finished first, or the new files git had written would stay as untracked ones and stop the next
 * update.
 */
async function gitBack(point: string, dir: string, commit: string, move: AppSpec["move"], ctx: TreeCtx) {
	// No patch or copy holds an edit inside a submodule, so the submodules stay as they are.
	const alone = (await movesSubmoduleEdit(dir, ctx.run)) ? ["-c", "submodule.recurse=false"] : [];

	const git = (...args: Array<string>) => ctx.run(["git", "-C", dir, ...alone, ...args], { timeoutMs: 120_000 });

	const [gentle, forced] =
		move === "detach"
			? [
					["checkout", "-q", "--detach", commit],
					["checkout", "-q", "-f", "--detach", commit],
				]
			: [
					["reset", "-q", "--keep", commit],
					["reset", "-q", "--hard", commit],
				];

	const locked = await freeLock(dir, ctx);
	let cut = (locked || ctx.cut === true) && ctx.to !== undefined;

	// A git that stops by itself (a download filter that fails) takes its lock along and leaves the files it had written.
	if (!cut && ctx.to !== undefined && (await inTheWay(dir, ctx.to, ctx.run))?.files.length) {
		ctx.wasCut?.();
		cut = true;
	}

	const stops = ["HEAD", ...(cut ? [String(ctx.to)] : []), commit];
	const copied: Copied = { files: new Map(), stops };

	// Also from ctx.to to commit: what a person put in a folder only that one has goes with the folder.
	for (const [i, to] of stops.slice(1).entries()) {
		// oxlint-disable-next-line no-await-in-loop -- one git at a time in a checkout
		await copyInTheWay(point, dir, stops[i] ?? "HEAD", to, ctx, copied);
	}

	const left = existsSync(join(point, LEFT));
	const changed = async () => (await git("diff", "--quiet", "HEAD")).code !== 0;
	const skip = cut || ((ctx.clean || left) && (await changed()));

	// Asked again before each move: the copies took their time, and what came since would be deleted.
	if (!skip) {
		await clearWay(point, ctx, copied);
	}

	let r = skip ? null : await git(...gentle);
	const force = r?.code !== 0;

	if (force) {
		for (const to of stops.slice(1)) {
			// oxlint-disable-next-line no-await-in-loop -- one git at a time in a checkout
			await showSkipped(dir, to, ctx.run);
		}

		// Takes the assume-unchanged mark off each edited file, and off no other. Last: a file with both marks is not looked at before.
		await git("update-index", "-q", "--really-refresh");
	}

	let patch = "";

	if (force && (await changed())) {
		patch = changesFile(ctx.paths, basename(dirname(point)), basename(point));
		const saved = await saveDiff(dir, patch, ctx);

		if (saved.code !== 0) {
			throw new Error(`git: ${firstLine(saved.stderr || saved.stdout)}`);
		}

		await flushTree(patch);
		ctx.log(
			cut
				? `${patch} holds every change in ${dir} before it goes back: what git had half written when git was cut off, and any edit made there.`
				: `Changes in ${dir} were in the way of going back. They are saved in ${patch}`,
		);
	}

	if (force) {
		await clearWay(point, ctx, copied);
		// Asked again, and after the look: what changed since the patch was written is in no copy.
		let same = !patch && !(await changed());

		if (patch) {
			const again = `${patch}.again`;
			const second = await saveDiff(dir, again, ctx);
			same = second.code === 0 && (await sameTree(patch, again).catch(() => false));
			rmSync(again, { force: true });
		}

		if (!same) {
			throw new Error(`something changed in ${dir} while it was saved. Try again`);
		}
	}

	if (cut) {
		// Only the index: git then knows the new version's files and takes them away, with none of them written once more.
		await git("read-tree", "--reset", String(ctx.to));
	}

	if (force) {
		r = await git(...forced);
	}

	if (r && r.code !== 0) {
		throw new Error(`git: ${firstLine(r.stderr || r.stdout)}`);
	}

	if (left) {
		const file = join(point, LEFT);
		const put = await git("apply", "--whitespace=nowarn", file);

		// The version is back either way; failing here would leave its service down.
		if (put.code !== 0) {
			ctx.log(`${file} did not go back on top of ${dir}: ${firstLine(put.stderr || put.stdout)}`);

			// The next update of this version takes a new point over this one.
			try {
				copyLeft(point, ctx);
			} catch (error) {
				ctx.log(error instanceof Error ? error.message : String(error));
			}
		}
	}
}

/**
 * Puts a built tree back from its point, in a fixed order: hold, keep, placed (after a stop only), git, undo.
 * Every step reads the filesystem first, so a run cut off anywhere finishes on the next one. It throws on the
 * first step that fails; the caller decides what that means for the services.
 */
async function putBack(point: string, ctx: TreeCtx, withPlaced: boolean): Promise<void> {
	const meta = readMeta(point);

	if (!meta?.tree) {
		throw new Error(MESSAGES.noRestorePointAt(point));
	}

	await wholePoint(point);
	await clearWay(point, ctx);

	const tree = meta.tree;
	const rename = ctx.rename ?? renameSync;
	const dir = tree.dir;
	const scope = tree.scope ?? dir;

	// hold: the running process's own old tree goes back by rename, never by a copy.
	const holds = (tree.spec.hold ?? []).map((h) => inScope(resolvePath(h, ctx.paths, dir), ctx.paths, dir, scope));

	for (const [i, p] of holds.entries()) {
		// A held copy being deleted after a verified update is renamed first; a cut delete leaves only this.
		rmSync(`${p}.upkeep-gone`, { recursive: true, force: true });
		const live = `${p}.upkeep-live`;

		if (exists(live)) {
			swapIn(live, p, rename, mountsOf(ctx.procRoot));

			// Before the stop the held copy is whole, so keep need not copy it again. After the stop the kept copy is
			// the truth, so restoreTree never marks a hold done.
			if (!withPlaced) {
				writeFileSync(join(point, `hold-done-${i}`), "");
			}
		} else {
			rmSync(`${p}.upkeep-failed`, { recursive: true, force: true });
		}
	}

	const heldBack = new Set(withPlaced ? [] : holds.filter((_, i) => existsSync(join(point, `hold-done-${i}`))));

	for (const k of tree.kept) {
		const p = inScope(join(dir ?? "/", k.rel), ctx.paths, dir, scope);
		const src = join(point, "keep", k.rel);

		if (heldBack.has(p)) {
			continue;
		}

		if (k.link) {
			const failed = `${p}.upkeep-failed`;

			const mount = mountUnder(p, mountsOf(ctx.procRoot)) ?? mountUnder(failed, mountsOf(ctx.procRoot));

			if (mount) {
				throw new Error(`${mount} is a mount point`);
			}

			// The new version made a real folder there, and ln would put the link inside it and call that done.
			if (exists(p) && lstatSync(p).isDirectory()) {
				rmSync(failed, { recursive: true, force: true });
				rename(p, failed);
			}

			// oxlint-disable-next-line no-await-in-loop -- one path at a time
			const r = await ctx.run(["ln", "-sfnT", readlinkSync(src), p]);

			if (r.code !== 0) {
				if (!exists(p) && exists(failed)) {
					rename(failed, p);
				}

				throw new Error(`ln ${k.rel}: ${firstLine(r.stderr || r.stdout)}`);
			}

			rmSync(failed, { recursive: true, force: true });
		} else if (lstatSync(src).isDirectory()) {
			const next = `${p}.upkeep-new`;
			rmSync(next, { recursive: true, force: true });
			// The copy lands beside the live path; only renames touch the live name.
			// oxlint-disable-next-line no-await-in-loop -- one path at a time
			const r = await ctx.run(["cp", "-a", src, next], { timeoutMs: LONG, killTree: true, onStart: ctx.onStart });

			if (r.code !== 0) {
				throw new Error(`cp ${k.rel}: ${firstLine(r.stderr || r.stdout)}`);
			}

			swapIn(next, p, rename, mountsOf(ctx.procRoot));
		} else {
			// oxlint-disable-next-line no-await-in-loop -- one path at a time
			const r = await installAside(ctx.run, src, p, modeOf(src), false);

			if (r.code !== 0) {
				throw new Error(`install ${k.rel}: ${firstLine(r.stderr || r.stdout)}`);
			}
		}
	}

	if (withPlaced) {
		for (const pl of tree.placed) {
			safePath(pl.to, ctx.paths, { dir });
			const src = join(point, pl.name);

			// Gone from the point: already put back by rename (only a leftover move-aside may remain), or place never ran.
			if (!exists(src)) {
				rmSync(`${pl.to}.upkeep-failed`, { recursive: true, force: true });
				continue;
			}

			if (lstatSync(src).isDirectory()) {
				// Copied, so the point can be gone back to again: a restore of another version deletes what is live. With
				// no room for a copy the only one goes back by rename, which needs none.
				const next = `${pl.to}.upkeep-new`;
				rmSync(next, { recursive: true, force: true });
				// oxlint-disable-next-line no-await-in-loop -- one path at a time
				const r = await ctx.run(["cp", "-a", src, next], { timeoutMs: LONG, killTree: true, onStart: ctx.onStart });

				if (r.code !== 0) {
					rmSync(next, { recursive: true, force: true });
					ctx.log(`${firstLine(r.stderr || r.stdout)}: ${pl.to} is moved out of its restore point instead of copied.`);
				}

				swapIn(r.code === 0 ? next : src, pl.to, rename, mountsOf(ctx.procRoot));
			} else {
				// oxlint-disable-next-line no-await-in-loop -- one path at a time
				const r = await installAside(ctx.run, src, pl.to, modeOf(src), false);

				if (r.code !== 0) {
					throw new Error(`install ${pl.to}: ${firstLine(r.stderr || r.stdout)}`);
				}
			}
		}
	}

	if (dir && tree.commit) {
		await gitBack(point, dir, tree.commit, tree.spec.move, ctx);
	}

	for (const step of tree.spec.undo ?? []) {
		// oxlint-disable-next-line no-await-in-loop -- undo steps run in order
		const r = await ctx.run(["bash", "-c", nonInteractive(fill(step, { point }))], {
			cwd: dir ?? undefined,
			timeoutMs: LONG,
			killTree: true,
			onStart: ctx.onStart,
		});

		if (r.code !== 0) {
			throw new Error(MESSAGES.undoStepFailed(step));
		}
	}

	// Settings only after the stop: before it the new version never ran, so they are as the point saved them.
	if (withPlaced) {
		await putConfigBack(point, meta.config ?? [], ctx.paths, tree.spec.key, ctx.config ?? []);
	}

	// A finished put-back leaves no marks, so a later restore from this point copies every kept path again.
	for (const f of readdirSync(point)) {
		if (f.startsWith("hold-done-")) {
			rmSync(join(point, f), { force: true });
		}
	}
}

/** Before anything was stopped: hold, keep, git and undo go back. place never ran. */
export function revertFiles(point: string, ctx: TreeCtx): Promise<void> {
	return putBack(point, ctx, false);
}

/** After the stop: everything revertFiles does, plus the files and directories place replaced. */
export function restoreTree(point: string, ctx: TreeCtx): Promise<void> {
	return putBack(point, ctx, true);
}
