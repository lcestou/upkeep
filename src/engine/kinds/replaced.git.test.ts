/* oxlint-disable no-await-in-loop -- git works on one checkout at a time, and each step needs the one before */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import {
	chmodSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	renameSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AppSpec } from "../../shared/types";
import type { Run } from "../run";
import type { Inflight } from "../store";
import { DEFAULT_SETTINGS, readInflight, writeInflight } from "../store";
import { ok, realRun, tempHome } from "../testkit";
import { MESSAGES } from "../../shared/messages";
import { main } from "../../cli";
import { createEngine } from "../engine";
import { REASON_UNRECOVERED } from "./context";
import { installBuilt, recoverTree, restoreBuilt } from "./built";
import type { KindCtx } from "./context";

// What a person can put in place of a file or folder git tracks, against every way Upkeep goes back. Git lists none of it
// and would delete it, so going back stops with nothing of it touched. One origin serves all cells, each in its own home.

type Move = "ff" | "reset" | "detach";

/** One thing of a person's: a file with its text, or a link with its target. Paths have one character per byte. */
type Own = { path: string; text: string };

/** One thing at one path. stops: going back must refuse it; else it must work, with nothing lost. */
type Cell = { name: string; tag: "v" | "s"; recurse?: boolean; stops: boolean; mess: (app: string) => Array<Own> };

/** Who goes back: the update itself after its build failed, with the mess made during the build, or a person. */
type Role = "put-back" | "restore";

let t: ReturnType<typeof tempHome>;
let origin = "";

/** One runner for all cells: two on one folder would name their output files alike. */
let outer: Run;
let noFlush: { mockRestore(): void };

/** path under root as bytes. */
const at = (root: string, path: string) => Buffer.concat([Buffer.from(`${root}/`), Buffer.from(path, "latin1")]);

/** Where a path stands in the two releases: in both and equal, in both and different, in one of them. */
const WHERE = ["same", "diff", "old", "new"] as const;

/** The files and folders both releases have, each with where it stands as its ending: one for every row below. */
const FILES = ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "fa", "fb", "ig", "s p", "n\nl", "x\u00FF"];
const FOLDERS = ["d1", "d2"];

async function git(dir: string, ...args: Array<string>): Promise<string> {
	const set = ["user.name=t", "user.email=t@t", "protocol.file.allow=always"].flatMap((c) => ["-c", c]);
	const r = await outer(["git", "-C", dir, ...set, ...args]);
	expect([args.join(" "), r.code, r.stderr]).toEqual([args.join(" "), 0, r.stderr]);

	return r.stdout.trim();
}

/** Writes and tags one release: every name at every place it can stand in, and a file that turns into a folder and back. */
async function release(version: "1.0" | "1.1"): Promise<void> {
	const old = version === "1.0";

	for (const name of readdirSync(origin, { encoding: "buffer" })) {
		if (name.toString() !== ".git") {
			rmSync(Buffer.concat([Buffer.from(`${origin}/`), name]), { recursive: true });
		}
	}

	const put = (path: string, text: string) => writeFileSync(at(origin, path), text);
	put("version", `${version}\n`);
	put("lock", `lock ${version}\n`);
	put(".gitignore", "out\nig.*\n*.ign\n");

	for (const where of WHERE) {
		if (where === (old ? "new" : "old")) {
			continue;
		}

		const text = where === "diff" ? `${version}\n` : "x\n";

		for (const d of FOLDERS) {
			mkdirSync(join(origin, `${d}.${where}`));
			put(`${d}.${where}/a`, text);
		}

		for (const f of FILES) {
			put(`${f}.${where}`, text);
		}
	}

	const [file, folder] = old ? ["to-folder", "to-file"] : ["to-file", "to-folder"];
	put(file ?? "", "x\n");
	mkdirSync(join(origin, folder ?? ""));
	put(`${folder}/a`, "x\n");
	await git(origin, "add", "-A", "-f");
	await git(origin, "commit", "-q", "-m", version);
	await git(origin, "tag", `v${version}`);
}

/** The same two releases with submodules: one left as it is, one moved, one that turns into a file, one that was a file. */
async function withSubmodules(sub: string): Promise<void> {
	const [one, two] = [await git(sub, "rev-parse", "HEAD~1"), await git(sub, "rev-parse", "HEAD")];

	for (const version of ["1.0", "1.1"]) {
		const old = version === "1.0";
		await git(origin, "checkout", "-q", "--detach", old ? "v1.0" : "s1.0");
		await git(origin, "reset", "-q", "--hard");

		const links = old
			? { "sub.same": one, "sub.diff": one, "sub-to-file": one }
			: { "sub.same": one, "sub.diff": two, "file-to-sub": one };

		await git(origin, "rm", "-q", "-r", "--cached", "--ignore-unmatch", "sub-to-file", "file-to-sub");
		const blob = await git(origin, "rev-parse", "v1.0:version");
		await git(origin, "update-index", "--add", "--cacheinfo", `100644,${blob},${old ? "file-to-sub" : "sub-to-file"}`);

		for (const [path, id] of Object.entries(links)) {
			await git(origin, "update-index", "--add", "--cacheinfo", `160000,${id},${path}`);
		}

		const modules = Object.keys(links).map((p) => `[submodule "${p}"]\n\tpath = ${p}\n\turl = ${sub}\n`);

		const files = { ".gitmodules": modules.join(""), version: `${version}\n`, lock: `lock ${version}\n` };

		for (const [name, text] of Object.entries(files)) {
			writeFileSync(join(origin, name), text);
			await git(origin, "add", name);
		}

		await git(origin, "commit", "-q", "-m", `s${version}`);
		await git(origin, "tag", `s${version}`);
	}
}

beforeAll(async () => {
	t = tempHome("strays");
	outer = realRun(t.paths);
	// Hundreds of updates, each flushed to the disk several times, and none of it is read after a power cut.
	const h = await open(t.dir, "r");
	noFlush = spyOn(Object.getPrototypeOf(h), "sync").mockResolvedValue(undefined);
	await h.close();
	origin = join(t.dir, "origin");
	const sub = join(t.dir, "sub");
	mkdirSync(join(t.dir, "outside"));
	writeFileSync(join(t.dir, "outside/a"), "outside\n");

	for (const dir of [origin, sub, join(t.dir, "repo")]) {
		mkdirSync(dir);
		await git(dir, "init", "-q", "-b", "main");
	}

	await release("1.0");
	await release("1.1");

	for (const text of ["1\n", "2\n"]) {
		writeFileSync(join(sub, "a"), text);
		await git(sub, "add", "-A");
		await git(sub, "commit", "-q", "-m", text);
	}

	await withSubmodules(sub);

	await git(t.dir, "clone", "-q", sub, "nested");

	for (const tag of ["v", "s"]) {
		const app = join(t.dir, `app-${tag}`);
		mkdirSync(app);
		await git(app, "init", "-q", "-b", "main");
		await git(app, "remote", "add", "origin", origin);
		await git(app, "fetch", "-q", "--tags", "origin");
		await git(app, "reset", "-q", "--hard", `${tag}1.0`);
		await git(app, "submodule", "--quiet", "update", "--init");
		mkdirSync(join(app, "out"));
		writeFileSync(join(app, "out/version"), "1.0\n");
	}
}, 60_000);

afterAll(async () => {
	noFlush.mockRestore();

	for (const h of await Promise.all(updated.values())) {
		h.cleanup();
	}

	t.cleanup();
});

/** Clears what is at path, whatever it is, and makes the folders above it. */
function clear(app: string, path: string): Buffer {
	const p = at(app, path);
	rmSync(p, { recursive: true, force: true });

	return p;
}

const file = (app: string, path: string): Own => {
	const text = `mine at ${Buffer.from(path, "latin1").toString("hex")}`;
	writeFileSync(at(app, path), `${text}\n`);

	return { path, text };
};

/** A person's folder at path with one file in it. */
const folder = (app: string, path: string): Own => {
	mkdirSync(clear(app, path));

	return file(app, `${path}/in`);
};

const link = (app: string, path: string, target: string): Own => {
	symlinkSync(target, clear(app, path));

	return { path, text: target };
};

/** Gives a tracked file one of git's marks; where the release has no such file git refuses, and nothing is marked. */
const told = (app: string, path: string, mark: string) =>
	Bun.spawnSync(["git", "-C", app, "update-index", `--${mark}`, path], { stderr: "ignore" });

const ROWS: Array<[string, string, (app: string, path: string) => Array<Own>]> = [
	["a folder for a file", "f1", (app, p) => [folder(app, p)]],
	["a file", "f2", (app, p) => [file(app, p)]],
	["a link for a file", "f3", (app, p) => [link(app, p, join(t.dir, "outside/a"))]],
	[
		"a repo for a file",
		"f4",
		(app, p) => {
			cpSync(join(t.dir, "repo"), clear(app, p).toString(), { recursive: true });

			return [file(app, `${p}/in`), { path: `${p}/.git/HEAD`, text: "ref: refs/heads/main" }];
		},
	],
	[
		"a folder with an unreadable file",
		"f5",
		(app, p) => {
			const own = [folder(app, p), file(app, `${p}/closed`)];
			chmodSync(at(app, `${p}/closed`), 0);

			return own;
		},
	],
	[
		"an unreadable file",
		"f8",
		(app, p) => {
			const own = [file(app, p)];
			chmodSync(at(app, p), 0);

			return own;
		},
	],
	[
		"a repo of one's own added to the index",
		"f9",
		(app, p) => {
			clear(app, p);
			Bun.spawnSync(["cp", "-a", join(t.dir, "nested"), join(app, p)]);
			Bun.spawnSync(["git", "-C", app, "add", "-f", p], { stderr: "ignore" });

			return [file(app, `${p}/in`)];
		},
	],
	[
		"a file taken out of git and kept",
		"fa",
		(app, p) => {
			const own = [file(app, p)];
			Bun.spawnSync(["git", "-C", app, "rm", "-q", "--cached", "-f", "--ignore-unmatch", p]);

			return own;
		},
	],
	[
		"a folder of one's own, one file of it added to git",
		"fb",
		(app, p) => {
			const own = [folder(app, p)];
			writeFileSync(at(app, `${p}/added`), "added\n");
			Bun.spawnSync(["git", "-C", app, "add", "-f", `${p}/added`]);

			return own;
		},
	],
	["a folder for a skipped file", "f6", (app, p) => (told(app, p, "skip-worktree"), [folder(app, p)])],
	["a folder for a file assumed unchanged", "f7", (app, p) => (told(app, p, "assume-unchanged"), [folder(app, p)])],
	["an ignored file", "ig", (app, p) => [file(app, p)]],
	["a name with a space", "s p", (app, p) => [folder(app, p)]],
	["a name with a line end", "n\nl", (app, p) => [folder(app, p)]],
	["a name that is not UTF-8", "x\u00FF", (app, p) => [folder(app, p)]],
	["a file for a folder", "d1", (app, p) => (clear(app, p), [file(app, p)])],
	["a link for a folder", "d2", (app, p) => [link(app, p, join(t.dir, "outside"))]],
];

/** What a person writes over a file git tracks, or beside them: the patch or the copy holds it. */
const PLAIN = new Set(["a file", "an ignored file"]);

/** Where only 1.0 has something, these are plain files git does not know, and are copied. */
const UNTRACKED_IN_OLD = new Set(["a file for a folder", "a file taken out of git and kept"]);

/** Every row at every place its path can stand in. The two releases have no path "old" and "new" together. */
const CELLS: Array<Cell> = [
	...ROWS.flatMap(([name, stem, mess]) =>
		WHERE.map((where): Cell => {
			return {
				name: `${name}, ${where}`,
				tag: "v",
				stops: !PLAIN.has(name) && !(where === "old" && UNTRACKED_IN_OLD.has(name)),
				mess: (app) => mess(app, `${stem}.${where}`),
			};
		}),
	),
	{ name: "a folder at to-file", tag: "v", stops: false, mess: (app) => [folder(app, "to-file")] },
	{
		name: "a file at to-folder",
		tag: "v",
		stops: false,
		mess: (app) => (clear(app, "to-folder"), [file(app, "to-folder")]),
	},
	{ name: "a file in to-folder", tag: "v", stops: false, mess: (app) => [file(app, "to-folder/in")] },
	{
		name: "a closed file in to-folder",
		tag: "v",
		stops: true,
		mess: (app) => {
			const own = [file(app, "to-folder/in")];
			chmodSync(join(app, "to-folder/in"), 0);

			return own;
		},
	},
	{
		name: "a file added to git in to-folder",
		tag: "v",
		stops: true,
		mess: (app) => {
			const own = [file(app, "to-folder/in")];
			expect(Bun.spawnSync(["git", "-C", app, "add", "to-folder/in"]).success).toBe(true);

			return own;
		},
	},
	...["a file", "an edit", "an ignored file"].map((what): Cell => ({
		name: `${what} in a submodule that was a file`,
		tag: "s",
		stops: true,
		mess: (app) => {
			const set = ["-c", "protocol.file.allow=always", "-C", app];
			const init = Bun.spawnSync(["git", ...set, "submodule", "--quiet", "update", "--init", "file-to-sub"]);
			expect(init.success).toBe(true);

			if (what === "an ignored file") {
				writeFileSync(join(app, ".git/modules/file-to-sub/info/exclude"), "in\n");
			}

			return [file(app, `file-to-sub/${what === "an edit" ? "a" : "in"}`)];
		},
	})),
	...["sub.same", "sub.diff"].map((p): Cell => ({
		name: `a file for ${p}`,
		tag: "s",
		stops: true,
		mess: (app) => (clear(app, p), [file(app, p)]),
	})),
	{
		name: "tracked files and a folder deleted",
		tag: "v",
		stops: false,
		mess: (app) => {
			for (const p of [
				"f1.same",
				"f1.diff",
				"f1.new",
				"x\u00FF.same",
				"x\u00FF.diff",
				"d1.same",
				"d1.diff",
				"to-folder",
			]) {
				clear(app, p);
			}

			return [];
		},
	},
	{
		name: "a sparse checkout",
		tag: "v",
		stops: false,
		mess: (app) => {
			expect(Bun.spawnSync(["git", "-C", app, "sparse-checkout", "set", "d1.same", "d1.diff"]).success).toBe(true);

			return [file(app, "d1.same/in")];
		},
	},
	...[false, true].flatMap((recurse) =>
		["sub.same", "sub.diff"].flatMap((p) =>
			["in", "a"].map((name): Cell => ({
				name: `${name === "a" ? "an edit" : "a file"} in ${p}${recurse ? ", submodule.recurse" : ""}`,
				tag: "s",
				recurse,
				stops: false,
				mess: (app) => [file(app, `${p}/${name}`)],
			})),
		),
	),
];

/** Whether text is what stands at p. */
function holds(p: Buffer, text: string): boolean {
	try {
		const st = lstatSync(p);

		if (!st.isFile()) {
			return st.isSymbolicLink() && readlinkSync(p) === text;
		}

		chmodSync(p, 0o600);

		return readFileSync(p, "utf8") === `${text}\n`;
	} catch {
		return false;
	}
}

/** One cell and the way it is run. */
type How = { cell: Cell; role: Role; move: Move; forced: boolean };

/** The app's table and the context for a run of it in the home h. */
function setup(h: ReturnType<typeof tempHome>, { cell, role, move, forced }: How, run: Run, lines: Array<string>) {
	const spec: AppSpec = {
		key: "app",
		name: "App",
		kind: "source",
		repo: "o/app",
		dir: "~/app",
		move,
		check: ["cat", join(h.paths.home, "app/out/version")],
		keep: ["out"],
		build: [
			...(forced ? ["echo rewritten >> lock"] : []),
			...(cell.tag === "s" ? ["git submodule --quiet update"] : []),
			"cp version out/version",
			...(role === "put-back" ? ["exit 7"] : []),
		],
	};

	const ctx: KindCtx = {
		paths: h.paths,
		// Flushes the whole disk, twice in every cell.
		run: (argv, opts) => (argv[0] === "sync" ? Promise.resolve(ok()) : run(argv, opts)),
		fetch: async () => new Response("", { status: 500 }),
		token: null,
		settings: DEFAULT_SETTINGS,
		log: (l) => lines.push(l),
		stage: () => {},
		procRoot: join(h.dir, "proc"),
	};

	return { spec, ctx, target: { from: "1.0", version: "1.1", tag: `${cell.tag}1.1` } };
}

/** The app at 1.0 in the home h. */
async function atOld(h: ReturnType<typeof tempHome>, cell: Cell): Promise<void> {
	const app = join(h.paths.home, "app");
	await outer(["cp", "-a", join(t.dir, `app-${cell.tag}`), app]);

	if (cell.recurse) {
		await git(app, "config", "submodule.recurse", "true");
	}
}

/** One home per kind of restore with the update done, for its cells to copy. */
const updated = new Map<string, Promise<ReturnType<typeof tempHome>>>();

/** The app at 1.1 in the home h, with the restore point its update took: a copy, with its own paths written in. */
async function atNew(h: ReturnType<typeof tempHome>, how: How): Promise<void> {
	const key = [how.cell.tag, how.cell.recurse, how.move, how.forced].join(" ");

	const make = async () => {
		const first = tempHome("strays-updated");
		await atOld(first, how.cell);
		const { spec, ctx, target } = setup(first, how, realRun(first.paths), []);
		expect(await installBuilt(spec, target, ctx)).toMatchObject({ result: "done" });

		return first;
	};

	const from = updated.get(key) ?? make();
	updated.set(key, from);
	const { dir } = await from;
	await outer(["cp", "-a", "-T", dir, h.dir]);
	const meta = join(h.paths.data, "backups/app/1.0/meta.json");
	writeFileSync(meta, readFileSync(meta, "utf8").replaceAll(dir, h.dir));
}

/** Runs one cell in a new home and says what is wrong with how it ended, null for nothing. */
async function wrong(how: How): Promise<string | null> {
	const { cell, role } = how;
	const h = tempHome("replaced");
	const { paths } = h;
	const app = join(paths.home, "app");
	const real = realRun(paths);
	const lines: Array<string> = [];
	let own: Array<Own> = [];

	const run: Run = (argv, opts) => {
		if (role === "put-back" && argv.join(" ").includes("exit 7")) {
			own = cell.mess(app);
		}

		return real(argv, opts);
	};

	const { spec, ctx, target } = setup(h, how, run, lines);
	const back = role === "restore";
	let detail: string;

	if (back) {
		await atNew(h, how);
		own = cell.mess(app);
		detail = (await restoreBuilt(spec, "1.0", ctx)).detail ?? "";
	} else {
		await atOld(h, cell);
		detail = (await installBuilt(spec, target, ctx)).detail ?? "";
	}

	const changes = join(paths.data, "changes/app");
	const saved = existsSync(changes) ? readdirSync(changes) : [];

	const patches = saved
		.filter((f) => f.endsWith(".patch"))
		.map((f) => readFileSync(join(changes, f), "latin1"))
		.join("\n");

	const copies = saved.filter((f) => f.endsWith(".files")).map((f) => join(changes, f));
	const moved = own.filter((o) => !holds(at(app, o.path), o.text));

	const lost = moved.filter(
		(o) => !copies.some((dir) => holds(at(dir, o.path), o.text)) && !patches.includes(`\n+${o.text}\n`),
	);

	const place = async () => ({
		head: await git(app, "describe", "--tags", "--match", `${cell.tag}*`),
		out: readFileSync(join(app, "out/version"), "utf8").trim(),
		marker: readInflight(paths) !== null,
	});

	const old = { head: `${cell.tag}1.0`, out: "1.0", marker: false };

	// Both stop before anything is moved; a put-back goes on at the next start.
	const stopped = { head: `${cell.tag}1.1`, out: "1.1", marker: !back };

	const top = Buffer.from(own[0]?.path.replace(/\/(in|a)$/, "") ?? "", "latin1").toString();
	const now = await place();

	const faults = [
		lost.length > 0 && `lost ${lost.map((o) => JSON.stringify(o.path)).join(", ")}`,
		cell.stops && moved.length > 0 && "something moved",
		cell.stops && !detail.includes(join(app, top)) && "not refused by name",
		!Bun.deepEquals(now, cell.stops ? stopped : old) && JSON.stringify(now),
		readFileSync(join(t.dir, "outside/a"), "utf8") !== "outside\n" && "wrote through a link",
	].filter(Boolean);

	// Once the person has moved the thing away, the next start or the next Restore goes through.
	if (cell.stops && faults.length === 0) {
		clear(app, own[0]?.path.replace(/\/(in|a)$/, "") ?? "");
		const m = readInflight(paths);

		if (m) {
			await recoverTree(m, spec, { ...ctx, kill: () => undefined, waitMs: 0 });
		} else {
			await restoreBuilt(spec, "1.0", ctx);
		}

		const end = await place();

		if (!Bun.deepEquals(end, old)) {
			faults.push(`after it was moved away: ${JSON.stringify(end)}`);
		}
	}

	h.cleanup();

	return faults.length > 0 ? `${cell.name}: ${faults.join("; ")} (${detail || "ok"})` : null;
}

/** Going back is one git command for ff and reset. What stops it does so before the way of moving matters. */
const RUNS = (["put-back", "restore"] as const).flatMap((role) => [
	{ role, move: "reset" as const, forced: false, cells: CELLS },
	{ role, move: "detach" as const, forced: true, cells: CELLS },
	{ role, move: "ff" as const, forced: true, cells: CELLS.filter((c) => !c.stops) },
	{ role, move: "detach" as const, forced: false, cells: CELLS.filter((c) => !c.stops) },
]);

for (const { role, move, forced, cells } of RUNS) {
	test(`${role}, ${move}${forced ? ", a rewritten lock file" : ""}: goes back or stops, and nothing is lost`, async () => {
		const todo = [...cells];
		const found: Array<string> = [];

		const worker = async () => {
			for (let cell = todo.pop(); cell; cell = todo.pop()) {
				const fault = await wrong({ cell, role, move, forced });

				if (fault) {
					found.push(fault);
				}
			}
		};

		await Promise.all(Array.from({ length: 8 }, worker));
		expect(found.toSorted()).toEqual([]);
	}, 240_000);
}

for (const kind of ["a linked worktree", "a link to the checkout"]) {
	test(`${kind} goes back, and stops at what stands in place of a file`, async () => {
		const cell: Cell = { name: kind, tag: "v", stops: false, mess: () => [] };
		const h = tempHome("replaced");
		const app = join(h.paths.home, "app");
		const away = join(h.dir, "away");
		await outer(["cp", "-a", join(t.dir, "app-v"), away]);

		if (kind === "a link to the checkout") {
			symlinkSync(away, app);
		} else {
			await git(away, "worktree", "add", "-q", "--detach", app, "v1.0");
			mkdirSync(join(app, "out"));
			writeFileSync(join(app, "out/version"), "1.0\n");
		}

		const { spec, ctx, target } = setup(
			h,
			{ cell, role: "restore", move: "detach", forced: true },
			realRun(h.paths),
			[],
		);

		for (const stands of [false, true]) {
			expect(await installBuilt(spec, target, ctx)).toMatchObject({ result: "done" });
			const own = stands ? [folder(app, "f1.same")] : [];
			expect((await restoreBuilt(spec, "1.0", ctx)).ok).toBe(!stands);
			expect(own.every((o) => holds(at(app, o.path), o.text))).toBe(true);
			expect(await git(app, "describe", "--tags", "--match", "v*")).toBe(stands ? "v1.1" : "v1.0");
		}

		h.cleanup();
	});
}

/** What is said of a disk in the way: a put-back waits for the person, a restore a person asked for is only refused. */
const stopsAt = (role: Role, path: string) =>
	role === "restore" ? `${path} is a mount point` : MESSAGES.putBackWaits(path, "1.0");

for (const role of ["put-back", "restore"] as const) {
	for (const [where, below] of [
		["f1.old", ""],
		["f1.old", "/deep"],
		["f1.same", ""],
	]) {
		test(`${role}: a disk mounted at ${where}${below} is not touched, and nothing of it is copied`, async () => {
			const cell: Cell = { name: "a disk", tag: "v", stops: true, mess: () => [] };
			const h = tempHome("replaced");
			const app = join(h.paths.home, "app");
			const table = join(h.dir, "proc/self/mountinfo");
			const disk = `${where}${below}`;
			let own: Array<Own> = [];

			const mount = () => {
				clear(app, where ?? "");
				mkdirSync(join(app, disk), { recursive: true });
				own = [file(app, `${disk}/in`)];
				mkdirSync(join(h.dir, "proc/self"), { recursive: true });
				writeFileSync(table, `36 35 8:16 / ${join(app, disk)} rw - ext4 /dev/sdb rw\n`);
			};

			const real = realRun(h.paths);

			const run: Run = (argv, opts) => {
				if (role === "put-back" && argv.join(" ").includes("exit 7")) {
					mount();
				}

				return real(argv, opts);
			};

			const { spec, ctx, target } = setup(h, { cell, role, move: "reset", forced: true }, run, []);
			await atOld(h, cell);
			let { detail } = await installBuilt(spec, target, ctx);

			if (role === "restore") {
				mount();
				({ detail } = await restoreBuilt(spec, "1.0", ctx));
			}

			expect(detail).toContain(stopsAt(role, join(app, disk)));
			expect(own.every((o) => holds(at(app, o.path), o.text))).toBe(true);
			expect(existsSync(join(h.paths.data, "changes"))).toBe(false);
			expect(await git(app, "describe", "--tags", "--match", "v*")).toBe("v1.1");
			expect(readInflight(h.paths) !== null).toBe(role === "put-back");
			h.cleanup();
		});
	}
}

test("a disk mounted beside git's files, or holding the whole checkout, does not stop going back", async () => {
	const cell: Cell = { name: "a disk", tag: "v", stops: false, mess: () => [] };
	const h = tempHome("replaced");
	const app = join(h.paths.home, "app");
	await atOld(h, cell);
	mkdirSync(join(app, "models"));
	mkdirSync(join(h.dir, "proc/self"), { recursive: true });
	const table = ["", "/models", "/d1.same"].map((p) => `36 35 8:16 / ${app}${p} rw - ext4 /dev/sdb rw\n`);
	writeFileSync(join(h.dir, "proc/self/mountinfo"), table.join(""));
	const { spec, ctx, target } = setup(h, { cell, role: "restore", move: "ff", forced: true }, realRun(h.paths), []);
	expect(await installBuilt(spec, target, ctx)).toMatchObject({ result: "done" });
	expect(await restoreBuilt(spec, "1.0", ctx)).toEqual({ ok: true });
	h.cleanup();
});

/** A disk mounted at a path of the checkout, as the mount table has it. */
function mountAt(h: ReturnType<typeof tempHome>, path: string): void {
	mkdirSync(join(h.dir, "proc/self"), { recursive: true });
	const line = `36 35 8:16 / ${join(h.paths.home, "app", path)} rw - ext4 /dev/sdb rw\n`;
	writeFileSync(join(h.dir, "proc/self/mountinfo"), line);
}

// What stands on a disk mounted over a folder both releases have, one has, or that has nothing to do with the move.
const MOUNTED: Array<[string, string, boolean, (app: string) => Array<Own>]> = [
	["a folder whose files change", "d1.diff", true, (app) => [file(app, "d1.diff/a")]],
	["a folder only 1.0 has", "d1.old", true, (app) => (mkdirSync(join(app, "d1.old")), [file(app, "d1.old/a")])],
	["a folder only 1.1 has", "d1.new", true, (app) => [file(app, "d1.new/in")]],
	["an edited file of a folder that stays", "d1.same", true, (app) => [file(app, "d1.same/a")]],
	[
		"an edit git was told not to show",
		"d1.same",
		true,
		(app) => (told(app, "d1.same/a", "assume-unchanged"), [file(app, "d1.same/a")]),
	],
	[
		"a hidden placeholder that is missing",
		"d1.same",
		false,
		(app) => (told(app, "d1.same/a", "assume-unchanged"), clear(app, "d1.same/a"), [file(app, "d1.same/in")]),
	],
	["a folder that stays", "d1.same", false, (app) => [file(app, "d1.same/in")]],
	["a folder of a person's", "models", false, (app) => [folder(app, "models")]],
];

for (const role of ["put-back", "restore"] as const) {
	for (const move of ["ff", "reset", "detach"] as const) {
		test(`${role}, ${move}: git writes on no disk mounted inside the checkout`, async () => {
			for (const [name, where, stops, mess] of MOUNTED) {
				const cell: Cell = { name, tag: "v", stops, mess };
				const h = tempHome("replaced");
				const app = join(h.paths.home, "app");
				let own: Array<Own> = [];
				const real = realRun(h.paths);

				const mount = () => {
					own = mess(app);
					mountAt(h, where);
				};

				const run: Run = (argv, opts) => {
					if (role === "put-back" && argv.join(" ").includes("exit 7")) {
						mount();
					}

					return real(argv, opts);
				};

				const how: How = { cell, role, move, forced: true };
				const { spec, ctx, target } = setup(h, how, run, []);
				let detail: string | undefined;

				if (role === "restore") {
					await atNew(h, how);
					mount();
					({ detail } = await restoreBuilt(spec, "1.0", ctx));
				} else {
					await atOld(h, cell);
					({ detail } = await installBuilt(spec, target, ctx));
				}

				const tag = await git(app, "describe", "--tags", "--match", "v*");
				const whole = own.every((o) => holds(at(app, o.path), o.text));
				const said = detail?.includes(stopsAt(role, join(app, where))) ?? false;
				expect([name, whole, tag, said, detail]).toEqual([name, true, stops ? "v1.1" : "v1.0", stops, detail]);
				expect(existsSync(join(h.paths.data, "changes/app")) && stops).toBe(false);
				h.cleanup();
			}
		}, 120_000);
	}
}

for (const move of ["ff", "reset", "detach"] as const) {
	test(`an update, ${move}: writes on no disk mounted inside the checkout`, async () => {
		for (const [where, stops] of [
			["d1.diff", true],
			["d1.old", true],
			["d1.new", true],
			["f1.new", true],
			["d1.same", false],
			["models", false],
			["", false],
		] as const) {
			const cell: Cell = { name: where, tag: "v", stops, mess: () => [] };
			const h = tempHome("replaced");
			const app = join(h.paths.home, "app");
			await atOld(h, cell);
			mkdirSync(join(app, where), { recursive: true });
			mountAt(h, where);
			const { spec, ctx, target } = setup(h, { cell, role: "restore", move, forced: true }, realRun(h.paths), []);
			const r = await installBuilt(spec, target, ctx);
			const said = `${join(app, where)} is a mount point. Nothing was changed.`;
			expect([where, r.result, r.detail]).toEqual([where, stops ? "failed" : "done", stops ? said : r.detail]);
			expect(await git(app, "describe", "--tags", "--match", "v*")).toBe(stops ? "v1.0" : "v1.1");
			expect(readInflight(h.paths)).toBe(null);
			h.cleanup();
		}
	}, 120_000);
}

test("a git that fails while an update asks for mounts changes nothing, and leaves no marker", async () => {
	const h = tempHome("replaced");
	const app = join(h.paths.home, "app");
	const cell: Cell = { name: "", tag: "v", stops: true, mess: () => [] };
	await atOld(h, cell);
	mkdirSync(join(app, "models"));
	mountAt(h, "models");
	const real = realRun(h.paths);

	const run: Run = async (argv, opts) =>
		argv.includes("--ignore-submodules=all") && argv.includes("--name-only")
			? { ...ok(), code: 128, stderr: "fatal: no memory\n" }
			: real(argv, opts);

	const { spec, ctx, target } = setup(h, { cell, role: "restore", move: "ff", forced: false }, run, []);
	const r = await installBuilt(spec, target, ctx);
	expect([r.result, r.detail]).toEqual(["failed", "Error: git: fatal: no memory. Nothing was changed."]);
	expect(readInflight(h.paths)).toBe(null);
	expect(await git(app, "describe", "--tags", "--match", "v*")).toBe("v1.0");
	h.cleanup();
});

test("a version that does not start and cannot be put back names what is in the way, on the row and after a press", async () => {
	const h = tempHome("replaced");
	const { home } = h.paths;
	await atOld(h, { name: "", tag: "v", stops: true, mess: () => [] });
	const way = join(home, "app/f1.diff");
	const up = join(home, "up");
	writeFileSync(up, "");
	const seedManifest = join(h.dir, "seed.toml");
	writeFileSync(
		seedManifest,
		`[apps.app]
name = "app"
kind = "source"
repo = "o/app"
dir = "~/app"
move = "ff"
check = ["cat", "${home}/app/out/version"]
keep = ["out"]
build = ["cp version out/version"]

[[apps.app.serve]]
name = "svc"
active = ["test", "-e", "${up}"]
stop = ["rm", "-f", "${up}"]
start = ["touch", "${up}"]
health = "http://127.0.0.1:1/health"
wait_s = 1
`,
	);
	const real = realRun(h.paths);

	const engine = createEngine({
		paths: h.paths,
		seedManifest,
		fetch: async (url: string) => {
			if (url.endsWith("/health")) {
				// The new version is being tried: a person's folder takes the place of a file.
				if (!existsSync(join(way, "in"))) {
					rmSync(way);
					mkdirSync(way);
					writeFileSync(join(way, "in"), "mine");
				}

				return new Response("", { status: 500 });
			}

			return url.endsWith("/releases/latest")
				? Response.json({ tag_name: "v1.1" })
				: new Response("[]", { status: 404 });
		},
		run: ((argv, opts) => (argv[0] === "sync" ? Promise.resolve(ok()) : real(argv, opts))) satisfies Run,
		now: () => new Date("2026-11-11T12:00:00Z"),
		procRoot: join(h.dir, "proc"),
		recoverWaitMs: 0,
	});

	const waits = MESSAGES.putBackWaits(way, "1.0");
	const row = () => engine.snapshot().apps.find((a) => a.key === "app");
	await engine.check();
	expect(await engine.install(["app"])).toEqual({ started: true });
	await engine.idle();
	// The row and the top of the pane both show this detail.
	expect(row()).toMatchObject({ status: "problem", detail: waits });
	expect(await engine.restore("app", "1.0")).toEqual({ ok: false, detail: waits });
	expect(row()).toMatchObject({ status: "problem", detail: waits });
	expect(readFileSync(join(way, "in"), "utf8")).toBe("mine");
	h.cleanup();
}, 60_000);

test("a put-back that waits for a person says so on the row, holds up the other apps, and one Restore ends it", async () => {
	const h = tempHome("replaced");
	const { home } = h.paths;
	const cell: Cell = { name: "", tag: "v", stops: true, mess: () => [] };
	await atOld(h, cell);
	await outer(["cp", "-a", join(home, "app"), join(home, "other")]);
	const way = join(home, "app/f1.diff");

	const table = (key: string, build: string) => `[apps.${key}]
name = "${key}"
kind = "source"
repo = "o/${key}"
dir = "~/${key}"
move = "ff"
check = ["cat", "${home}/${key}/out/version"]
keep = ["out"]
build = ["${build}"]
`;

	const seedManifest = join(h.dir, "seed.toml");
	const broken = "rm f1.diff; mkdir f1.diff; echo mine > f1.diff/in; exit 7";
	writeFileSync(seedManifest, `${table("app", broken)}\n${table("other", "cp version out/version")}`);
	const real = realRun(h.paths);

	const deps = {
		paths: h.paths,
		seedManifest,
		fetch: async (url: string) =>
			url.endsWith("/releases/latest") ? Response.json({ tag_name: "v1.1" }) : new Response("[]", { status: 404 }),
		run: ((argv, opts) => (argv[0] === "sync" ? Promise.resolve(ok()) : real(argv, opts))) satisfies Run,
		now: () => new Date("2026-11-11T12:00:00Z"),
		procRoot: join(h.dir, "proc"),
		recoverWaitMs: 0,
	};

	const waits = MESSAGES.putBackWaits(way, "1.0");
	let engine = createEngine(deps);
	const row = (key = "app") => engine.snapshot().apps.find((a) => a.key === key);
	await engine.check();
	expect(await engine.install(["app"])).toEqual({ started: true });
	await engine.idle();
	expect(row()?.detail).toBe(waits);
	expect(row()?.restorePoints.map((p) => p.version)).toEqual(["1.0"]);

	// The other app is refused, and the row goes on saying why: after that press, a check and a new start.
	expect(await engine.install(["other"])).toEqual({ started: false, reason: REASON_UNRECOVERED });
	expect(row()).toMatchObject({ status: "problem", detail: waits });
	await engine.check();
	expect(row()).toMatchObject({ status: "problem", detail: waits });
	engine = createEngine(deps);
	expect((await engine.recover()).map((r) => r.ok)).toEqual([false]);
	await engine.check();
	expect(row()).toMatchObject({ status: "problem", detail: waits });
	expect(await engine.restore("app", "1.0")).toEqual({ ok: false, detail: waits });
	expect(row()).toMatchObject({ status: "problem", detail: waits });
	expect(readFileSync(join(way, "in"), "utf8")).toBe("mine\n");

	const said = async (...args: Array<string>) => {
		const out: Array<string> = [];
		expect([args[0], await main(args, deps, (l) => out.push(l))]).toEqual([args[0], args[0] === "status" ? 0 : 1]);

		return out.join("\n");
	};

	expect(await said("status")).toContain(waits);
	expect(await said("recover")).toBe(`app: ${waits} Or run upkeep recover.`);
	expect(await said("install", "other")).toContain(`${REASON_UNRECOVERED}\n${waits} Or run upkeep recover.`);

	// That one is moved away and another stands there now: the row names the new one after the press.
	await outer(["mv", way, join(home, "mine")]);
	const next = join(home, "app/f2.diff");
	await outer(["mv", next, join(home, "next")]);
	mkdirSync(next);
	writeFileSync(join(next, "in"), "mine");
	const waitsNext = MESSAGES.putBackWaits(next, "1.0");
	expect(await engine.restore("app", "1.0")).toEqual({ ok: false, detail: waitsNext });
	expect(row()).toMatchObject({ status: "problem", detail: waitsNext });
	rmSync(next, { recursive: true });
	await outer(["mv", join(home, "next"), next]);
	expect(await engine.restore("app", "1.0")).toEqual({ ok: true });
	expect(row()?.detail).not.toBe(waits);
	expect(row()?.status).not.toBe("problem");
	expect(readInflight(h.paths)).toBe(null);
	expect(await git(join(home, "app"), "describe", "--tags", "--match", "v*")).toBe("v1.0");
	expect(await engine.install(["other"])).toEqual({ started: true });
	await engine.idle();
	expect(row("other")).toMatchObject({ status: "done", installed: "1.1" });
	await engine.check();
	expect(row()?.status).toBe("ready");

	// The same after an update cut in git's move: recover names what is in the way, or closed, and then ends it.
	const app = join(home, "app");
	const closed = join(app, "f1.same");
	await cutMove(app, "v1.1");
	const tree = { step: "build" as const, build: null, active: [], paused: [], to: "v1.1" };
	writeInflight(h.paths, { key: "app", dest: app, backupVersion: "1.0", tree });
	const own = folder(app, "f1.diff");
	expect(await said("recover")).toBe(`app: ${waits} Or run upkeep recover.`);
	expect(holds(at(app, own.path), own.text)).toBe(true);
	clear(app, "f1.diff");
	chmodSync(closed, 0);
	expect(await said("recover")).toBe(`app: ${MESSAGES.putBackWaits(closed, "1.0")} Or run upkeep recover.`);
	chmodSync(closed, 0o644);
	expect(await main(["recover"], deps, () => {})).toBe(0);
	expect(readInflight(h.paths)).toBe(null);
	expect(await git(app, "describe", "--tags", "--match", "v*")).toBe("v1.0");
	expect(await git(app, "status", "--porcelain")).toBe("");
	h.cleanup();
}, 60_000);

/** The half done move of a git that was cut off: files of the other release, a few still as they were, and the lock. */
async function cutMove(app: string, other: string): Promise<void> {
	const env = { ...process.env, GIT_INDEX_FILE: join(app, ".git/half") };
	await outer(["cp", join(app, ".git/index"), env.GIT_INDEX_FILE]);
	const half = Bun.spawnSync(["git", "-C", app, "read-tree", "-m", "-u", "HEAD", other], { env });
	expect(half.stderr.toString()).toBe("");
	rmSync(env.GIT_INDEX_FILE);
	await git(app, "checkout-index", "-q", "-f", "version", "f1.diff");
	// Git had not come to this one: nothing may stand at a name inTheWay cannot read, so it would have to be moved away.
	clear(app, "x\u00FF.old");
	writeFileSync(join(app, ".git/index.lock"), "");
}

for (const move of ["ff", "reset", "detach"] as const) {
	const how: How = { cell: { name: "", tag: "v", stops: true, mess: () => [] }, role: "restore", move, forced: true };

	for (const blocked of [false, true]) {
		test(`an update cut in the middle of git's move, ${move}${blocked ? ", something in the way" : ""}: Restore ends it`, async () => {
			const h = tempHome("replaced");
			const app = join(h.paths.home, "app");
			await atOld(h, how.cell);
			const { spec, ctx, target } = setup(h, { ...how, role: "put-back" }, realRun(h.paths), []);
			expect(await installBuilt(spec, target, ctx)).toMatchObject({ result: "failed" });
			await cutMove(app, "v1.1");
			const tree = { step: "build" as const, build: null, active: [], paused: [], to: "v1.1" };
			writeInflight(h.paths, { key: "app", dest: app, backupVersion: "1.0", tree });

			if (blocked) {
				const own = folder(app, "f1.same");
				const said = MESSAGES.putBackWaits(join(app, "f1.same"), "1.0");
				// A marker that names another path, for this version and for another: only the first is this restore's to change.
				const old = { ...tree, inWay: join(app, "gone") };
				writeInflight(h.paths, { key: "app", dest: app, backupVersion: "0.9", tree: old });
				expect((await restoreBuilt(spec, "1.0", ctx)).ok).toBe(false);
				expect(readInflight(h.paths)?.tree?.inWay).toBe(old.inWay);
				writeInflight(h.paths, { key: "app", dest: app, backupVersion: "1.0", tree: old });
				expect(await restoreBuilt(spec, "1.0", ctx)).toEqual({ ok: false, detail: said });
				expect(readInflight(h.paths)?.tree?.inWay).toBe(join(app, "f1.same"));
				expect(holds(at(app, own.path), own.text)).toBe(true);
				clear(app, "f1.same");
			}

			expect(await restoreBuilt(spec, "1.0", ctx)).toEqual({ ok: true });
			expect(await git(app, "describe", "--tags", "--match", "v*")).toBe("v1.0");
			expect(await git(app, "status", "--porcelain")).toBe("");
			expect(readInflight(h.paths)).toBe(null);
			h.cleanup();
		}, 60_000);
	}

	for (const [name, path, forced, mess] of [
		["a folder for a file", "f1.diff", false, (app: string) => folder(app, "f1.diff")],
		["a folder for a file, a rewritten lock file", "f1.same", true, (app: string) => folder(app, "f1.same")],
		["an ignored folder for a file", "ig.diff", false, (app: string) => folder(app, "ig.diff")],
		["a file for a folder", "d1.diff", false, (app: string) => (clear(app, "d1.diff"), file(app, "d1.diff"))],
	] as const) {
		test(`${name}, put there just before git moves, ${move}: kept, said, and one Restore ends it`, async () => {
			const h = tempHome("replaced");
			const app = join(h.paths.home, "app");
			await atNew(h, { ...how, forced });
			const real = realRun(h.paths);
			let own: Own | undefined;

			const run: Run = (argv, opts) => {
				if (!own && (argv.includes("--keep") || argv.includes("--detach"))) {
					own = mess(app);
				}

				return real(argv, opts);
			};

			const { spec, ctx } = setup(h, { ...how, forced }, run, []);
			const said = MESSAGES.putBackHalf(join(app, path), "1.0");
			expect(await restoreBuilt(spec, "1.0", ctx)).toEqual({ ok: false, detail: said });
			expect(own && holds(at(app, own.path), own.text)).toBe(true);
			expect(readFileSync(join(app, "out/version"), "utf8")).toBe("1.0\n");
			// The next try is stopped at once, and does not say that nothing was moved.
			expect(await restoreBuilt(spec, "1.0", ctx)).toEqual({ ok: false, detail: said });
			const m = readInflight(h.paths);
			expect(m && (await recoverTree(m, spec, { ...ctx, kill: () => undefined, waitMs: 0 }))).toBe(false);
			expect(await restoreBuilt(spec, "1.0", ctx)).toEqual({ ok: false, detail: said });
			clear(app, path);
			expect(await restoreBuilt(spec, "1.0", ctx)).toEqual({ ok: true });
			expect(await git(app, "describe", "--tags", "--match", "v*")).toBe("v1.0");
			expect(readInflight(h.paths)).toBe(null);
			h.cleanup();
		}, 60_000);
	}

	test(`a file made while going back copies another, ${move}: kept and named`, async () => {
		const h = tempHome("replaced");
		const app = join(h.paths.home, "app");
		await atNew(h, how);
		const real = realRun(h.paths);
		file(app, "f1.old");

		const run: Run = async (argv, opts) => {
			const r = await real(argv, opts);

			if (argv[0] === "cp" && argv.includes("--parents")) {
				file(app, "f2.old");
			}

			return r;
		};

		const { spec, ctx } = setup(h, how, run, []);
		const { ok: went, detail } = await restoreBuilt(spec, "1.0", ctx);
		expect([went, detail]).toEqual([false, expect.stringContaining(`${join(app, "f2.old")} is new since`)]);
		expect(readFileSync(join(app, "f2.old"), "utf8")).toStartWith("mine at");
		h.cleanup();
	}, 60_000);

	for (const [where, to] of [
		["an update", "v1.1"],
		["the put-back", "v1.1"],
		["a restore", undefined],
	] as const) {
		test(`${where} cut in the middle of git's move, ${move}: what git wrote does not block the next start`, async () => {
			const cell: Cell = { name: "", tag: "v", stops: false, mess: () => [] };
			const h = tempHome("replaced");
			const app = join(h.paths.home, "app");
			await atOld(h, cell);
			const { spec, ctx, target } = setup(h, { cell, role: "put-back", move, forced: true }, realRun(h.paths), []);
			expect(await installBuilt(spec, target, ctx)).toMatchObject({ result: "failed" });

			if (where !== "an update") {
				await git(app, "reset", "-q", "--hard", "v1.1");
			}

			await cutMove(app, where === "an update" ? "v1.1" : "v1.0");
			const own = where === "an update" ? [file(app, "to-folder/mine")] : [];

			const m: Inflight = {
				key: "app",
				dest: app,
				backupVersion: "1.0",
				tree: { step: where === "a restore" ? "placing" : "build", build: null, active: [], paused: [], to },
			};

			writeInflight(h.paths, m);
			expect(await recoverTree(m, spec, { ...ctx, kill: () => undefined, waitMs: 0 })).toBe(true);
			expect(await git(app, "describe", "--tags", "--match", "v*")).toBe("v1.0");
			expect(await git(app, "status", "--porcelain")).toBe("");
			expect(readInflight(h.paths)).toBe(null);

			const saved = Bun.spawnSync([
				"grep",
				"-rlx",
				own[0]?.text ?? "-",
				join(h.paths.data, "changes"),
			]).stdout.toString();

			expect(saved.trim().split("\n").filter(Boolean)).toHaveLength(own.length);
			h.cleanup();
		});
	}
}

// Git writes the files, then the branch, then HEAD, and each step has its own lock.
for (const [name, move, locks, moved] of [
	["the index lock", "ff", ["index.lock"], false],
	["the lock of HEAD, the branch moved", "ff", ["HEAD.lock"], true],
	["the lock of HEAD, the branch moved", "reset", ["HEAD.lock"], true],
	["the lock of HEAD, detached", "detach", ["HEAD.lock"], false],
	["the lock of the branch", "ff", ["refs/heads/own/line.lock"], false],
	["the locks of HEAD and the branch", "reset", ["HEAD.lock", "refs/heads/own/line.lock"], false],
	["all three locks", "ff", ["index.lock", "HEAD.lock", "refs/heads/own/line.lock"], false],
] as const) {
	test(`${name} left by a git that was cut off, ${move}: kept while a git works there, then one Restore ends it`, async () => {
		const h = tempHome("replaced");
		const app = join(h.paths.home, "app");

		const how: How = {
			cell: { name: "", tag: "v", stops: true, mess: () => [] },
			role: "put-back",
			move,
			forced: false,
		};

		await atOld(h, how.cell);
		await git(app, "checkout", "-q", ...(move === "detach" ? ["--detach"] : ["-b", "own/line"]));
		const { spec, ctx, target } = setup(h, how, realRun(h.paths), []);
		expect(await installBuilt(spec, target, ctx)).toMatchObject({ result: "failed" });
		await git(app, "read-tree", "-m", "-u", "HEAD", "v1.1");

		if (moved) {
			await git(app, "update-ref", "HEAD", "v1.1");
		}

		const own = file(app, "mine");
		// Another program's lock: only git's three names are taken away.
		const left = [...locks, "config.lock"].map((l) => join(app, ".git", l));

		for (const l of left) {
			mkdirSync(dirname(l), { recursive: true });
			writeFileSync(l, "");
		}

		const tree = {
			step: "build" as const,
			build: null,
			active: [],
			paused: [],
			to: "v1.1",
			began: Date.now() - 60_000,
		};

		writeInflight(h.paths, { key: "app", dest: app, backupVersion: "1.0", tree });
		const proc = join(h.dir, "proc/4242");
		mkdirSync(proc, { recursive: true });
		writeFileSync(join(proc, "comm"), "git\n");
		symlinkSync(app, join(proc, "cwd"));
		expect((await restoreBuilt(spec, "1.0", ctx)).ok).toBe(false);
		expect(left.map((l) => existsSync(l))).toEqual(left.map(() => true));
		rmSync(proc, { recursive: true });
		// That try wrote it, and nothing may stand at a name inTheWay cannot read.
		clear(app, "x\u00FF.old");

		expect(await restoreBuilt(spec, "1.0", ctx)).toEqual({ ok: true });
		expect(left.map((l) => existsSync(l))).toEqual([...locks.map(() => false), true]);
		expect(await git(app, "describe", "--tags", "--match", "v*")).toBe("v1.0");
		expect(await git(app, "status", "--porcelain")).toBe("?? mine");
		expect(holds(at(app, own.path), own.text)).toBe(true);
		expect(readInflight(h.paths)).toBe(null);
		h.cleanup();
	}, 60_000);
}

/** Whether a call is one of git's that writes files of the checkout. */
const moves = (argv: Array<string>) =>
	argv.includes("read-tree") || argv.includes("--hard") || (argv.includes("checkout") && argv.includes("-f"));

for (const move of ["ff", "reset", "detach"] as const) {
	for (const where of ["the checkout", "a folder of it", "a cut update"] as const) {
		test(`a file that comes after the copies, ${move}, ${where}: at every point before git's last look it is kept`, async () => {
			const how: How = {
				cell: { name: "", tag: "v", stops: true, mess: () => [] },
				role: "restore",
				move,
				forced: false,
			};

			const first = tempHome("replaced");
			const lines: Array<string> = [];
			const part = where === "a folder of it" ? "app/d1.same" : "app";

			/** The table and context in the home h; the app's own folder is part. */
			const made = (h: ReturnType<typeof tempHome>, run: Run) => {
				const s = setup(h, how, run, lines);

				if (part !== "app") {
					s.spec.dir = `~/${part}`;
					s.spec.check = ["cat", join(h.paths.home, part, "out/version")];
					s.spec.build = ["mkdir -p out; cp ../version out/version"];
				}

				return s;
			};

			await atOld(first, how.cell);
			const old = join(first.paths.home, part, "out");
			mkdirSync(old, { recursive: true });
			writeFileSync(join(old, "version"), "1.0\n");
			const { spec, ctx, target } = made(first, realRun(first.paths));

			if (where === "a cut update") {
				spec.build = ["exit 7"];
			}

			expect(await installBuilt(spec, target, ctx)).toMatchObject({
				result: where === "a cut update" ? "failed" : "done",
			});

			/** One restore with the file put there just before call number at; the calls made, and what became of it. */
			const once = async (n: number) => {
				const h = tempHome("replaced");
				const app = join(h.paths.home, "app");
				await outer(["cp", "-a", "-T", first.dir, h.dir]);
				const meta = join(h.paths.data, "backups/app/1.0/meta.json");
				writeFileSync(meta, readFileSync(meta, "utf8").replaceAll(first.dir, h.dir));
				let late = "f1.old";

				if (where === "a cut update") {
					late = "f1.new";
					// The copy has new times, which the index does not know.
					await git(app, "update-index", "-q", "--refresh");
					await cutMove(app, "v1.1");
					clear(app, late);
					const tree = { step: "build" as const, build: null, active: [], paused: [], to: "v1.1" };
					writeInflight(h.paths, { key: "app", dest: app, backupVersion: "1.0", tree });
				} else {
					// One that is copied, and makes git refuse the gentle move.
					file(app, "f2.old");
				}

				const real = realRun(h.paths);
				const calls: Array<Array<string>> = [];

				const run: Run = (argv, opts) => {
					if (calls.length === n) {
						writeFileSync(join(app, late), "MINE");
					}

					calls.push(argv);

					return real(argv, opts);
				};

				const s = made(h, run);
				const r = await restoreBuilt(s.spec, "1.0", s.ctx);
				const found = Bun.spawnSync(["grep", "-rlx", "MINE", app, join(h.paths.data, "changes")]).stdout.toString();
				h.cleanup();

				return { calls, ok: r.ok, kept: found.includes(late) };
			};

			const { calls, ok: went } = await once(-1);
			expect(went).toBe(true);
			const from = calls.findLastIndex((c) => c[0] === "cp" && c.includes("--parents"));
			const upTo = calls.findIndex((c, i) => i > from && moves(c));
			// The last look at the names the file is among; what comes after it no look can see.

			const last = calls.findLastIndex(
				(c, i) => i < upTo && c.includes("diff-tree") && (where !== "a cut update" || c.at(-1) === "v1.1"),
			);

			expect([from, last > from]).toEqual([expect.any(Number), true]);
			const lost: Array<string> = [];

			for (let n = from + 1; n <= last; n += 4) {
				const some = Array.from({ length: Math.min(4, last - n + 1) }, (_, i) => n + i);
				// oxlint-disable-next-line no-await-in-loop -- four homes at a time
				const ended = await Promise.all(some.map(once));
				lost.push(...ended.flatMap((e, i) => (e.kept ? [] : [`before ${calls[some[i] ?? 0]?.join(" ")}`])));
			}

			expect(lost).toEqual([]);
			first.cleanup();
		}, 180_000);
	}
}

for (const move of ["ff", "reset", "detach"] as const) {
	for (const role of ["restore", "put-back"] as const) {
		test(`an edit that comes after the patch, ${move}, ${role}: at every point before the patch is asked for again it is kept`, async () => {
			// The put-back is that of a failed update whose build rewrote a tracked file.
			const how: How = {
				cell: { name: "", tag: "v", stops: true, mess: () => [] },
				role,
				move,
				forced: role === "put-back",
			};

			/** One run with a tracked file edited just before call number n; its calls, and what became of the edit. */
			const once = async (n: number, again = false) => {
				const h = tempHome("replaced");
				const app = join(h.paths.home, "app");
				await (role === "restore" ? atNew(h, how) : atOld(h, how.cell));

				if (role === "restore") {
					writeFileSync(join(app, "lock"), "edited\n");
				}

				const real = realRun(h.paths);
				const calls: Array<Array<string>> = [];

				const run: Run = (argv, opts) => {
					if (calls.length === n) {
						writeFileSync(join(app, "f1.diff"), "MINE\n");
					}

					calls.push(argv);

					return real(argv, opts);
				};

				const { spec, ctx, target } = setup(h, how, run, []);

				if (role === "restore") {
					await restoreBuilt(spec, "1.0", ctx);
				} else {
					expect((await installBuilt(spec, target, ctx)).result).toBe("failed");
				}

				const refused = readInflight(h.paths) !== null;
				const saved = join(h.paths.data, "changes");
				const spare = readdirSync(join(saved, "app")).filter((f) => f.endsWith(".again"));

				if (again) {
					expect(await restoreBuilt(spec, "1.0", ctx)).toEqual({ ok: true });
				}

				const kept = Bun.spawnSync(["grep", "-rlE", String.raw`^\+?MINE$`, app, saved]).exitCode === 0;
				h.cleanup();

				return { calls, refused, spare, kept };
			};

			const { calls, refused } = await once(-1);
			expect(refused).toBe(false);
			const upTo = calls.findLastIndex(moves);
			const output = (c: Array<string>, i: number) => i < upTo && c.some((x) => x.startsWith("--output="));
			const second = calls.findLastIndex((c, i) => output(c, i) && c.some((x) => x.endsWith(".again")));
			const patch = calls.findLastIndex((c, i) => output(c, i) && i !== second);
			const last = second < 0 ? upTo : second;
			const lost: Array<string> = [];

			for (let n = patch + 1; n <= last; n += 4) {
				const some = Array.from({ length: Math.min(4, last - n + 1) }, (_, i) => n + i);
				// oxlint-disable-next-line no-await-in-loop -- four homes at a time
				const ended = await Promise.all(some.map((s) => once(s)));
				lost.push(...ended.flatMap((e, i) => (e.kept ? [] : [`before ${calls[some[i] ?? 0]?.join(" ")}`])));
				expect(ended.flatMap((e) => e.spare)).toEqual([]);
			}

			expect(lost).toEqual([]);
			// The next press saves the edit too, and goes through.
			expect(await once(last, true)).toMatchObject({ refused: true, kept: true });
		}, 180_000);
	}
}

for (const move of ["ff", "reset", "detach"] as const) {
	test(`a folder no list can name, where the old version has a file, ${move}: going back stops, and goes on once it is away`, async () => {
		const how: How = {
			cell: { name: "", tag: "v", stops: true, mess: () => [] },
			role: "restore",
			move,
			forced: false,
		};
		// Not UTF-8, so no copy is made at it.

		const name = "l\u00E9";

		for (const what of ["own", "own.ign", "a repo"]) {
			const h = tempHome("replaced");
			const up = join(h.dir, "up");
			const app = join(h.paths.home, "app");
			mkdirSync(up);
			await git(up, "init", "-q");
			writeFileSync(join(up, "version"), "1.0\n");
			writeFileSync(join(up, ".gitignore"), "out\n*.ign\n");
			writeFileSync(at(up, name), "x\n");
			await git(up, "add", "-A");
			await git(up, "commit", "-q", "-m", "1.0");
			await git(up, "tag", "v1.0");
			rmSync(at(up, name));
			mkdirSync(at(up, name));
			writeFileSync(at(up, `${name}/in`), "x\n");
			writeFileSync(join(up, "version"), "1.1\n");
			await git(up, "add", "-A");
			await git(up, "commit", "-q", "-m", "1.1");
			await git(up, "tag", "v1.1");
			await git(h.dir, "clone", "-q", up, app);
			await git(app, "reset", "-q", "--hard", "v1.0");
			mkdirSync(join(app, "out"));
			writeFileSync(join(app, "out/version"), "1.0\n");
			const { spec, ctx, target } = setup(h, how, realRun(h.paths), []);
			expect(await installBuilt(spec, target, ctx)).toMatchObject({ result: "done" });

			if (what === "a repo") {
				rmSync(at(app, name), { recursive: true });
				mkdirSync(at(app, name));
				mkdirSync(at(app, `${name}/.git`));
				writeFileSync(at(app, `${name}/.git/HEAD`), "ref: refs/heads/main\n");
			}

			writeFileSync(at(app, `${name}/${what}`), "mine\n");
			const r = await restoreBuilt(spec, "1.0", ctx);
			expect([what, r.ok, holds(at(app, `${name}/${what}`), "mine")]).toEqual([what, false, true]);
			expect(await git(app, "describe", "--tags")).toBe("v1.1");
			renameSync(at(app, name), join(h.dir, "aside"));
			expect(await restoreBuilt(spec, "1.0", ctx)).toEqual({ ok: true });
			expect(await git(app, "describe", "--tags")).toBe("v1.0");
			expect(await git(app, "status", "--porcelain")).toBe("");
			h.cleanup();
		}
	}, 60_000);
}

test("a folder of git's that is closed to this user stops a restore before anything moves", async () => {
	const h = tempHome("replaced");
	const app = join(h.paths.home, "app");

	const how: How = {
		cell: { name: "", tag: "v", stops: true, mess: () => [] },
		role: "restore",
		move: "detach",
		forced: true,
	};

	await atNew(h, how);
	const { spec, ctx } = setup(h, how, realRun(h.paths), []);
	chmodSync(join(app, "d1.diff"), 0);
	const r = await restoreBuilt(spec, "1.0", ctx);
	chmodSync(join(app, "d1.diff"), 0o755);

	expect([r.ok, r.detail]).toEqual([false, expect.stringContaining(`${join(app, "d1.diff")} is closed`)]);
	expect(await git(app, "describe", "--tags", "--match", "v*")).toBe("v1.1");
	expect(readFileSync(join(app, "out/version"), "utf8")).toBe("1.1\n");
	expect(readInflight(h.paths)).toBe(null);
	h.cleanup();
});
