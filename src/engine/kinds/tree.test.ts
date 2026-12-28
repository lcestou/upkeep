import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	cpSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { AppSpec } from "../../shared/types";
import type { RunOpts, ProcessResult } from "../run";
import { failure, ok, realRun, strictRun, tempHome } from "../testkit";
import { expandGlob, notePlaced, restoreTree, revertFiles, safePath, takeTree } from "./tree";
import type { TreeCtx } from "./tree";

let t: ReturnType<typeof tempHome>;
let app = "";

beforeEach(() => {
	t = tempHome("tree");
	app = join(t.paths.home, "app");
	put(join(app, "engine/bin"), "engine 1");
	put(join(app, ".venv/lib.so"), "venv 1");
	put(join(app, "cfg-a.json"), '{"port":1}');
	symlinkSync("cfg-a.json", join(app, "active.json"));
	put(join(t.paths.home, "bin/srv"), "srv 1");
	put(join(t.paths.home, "share/pkg/index.js"), "pkg 1");
});

afterEach(() => t.cleanup());

function put(file: string, text: string): void {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
}

const read = (f: string) => readFileSync(f, "utf8");

const spec = (extra: Partial<AppSpec> = {}): AppSpec => ({
	key: "app",
	name: "App",
	kind: "source",
	repo: "o/app",
	dir: "~/app",
	move: "ff",
	build: ["make"],
	check: ["v"],
	keep: ["engine", ".venv", "cfg-*.json", "active.json"],
	hold: ["engine"],
	place: [{ from: "{stage}/srv", to: "~/bin/srv" }],
	undo: ["echo undone {point}"],
	...extra,
});

const done = (stdout = ""): ProcessResult => ok(stdout);

/** The fake box: cp, ln, install, mv, rm and git act on the temp tree; anything else throws. */
function fakeBox() {
	return strictRun((argv: Array<string>, opts: RunOpts) => {
		const [cmd, ...rest] = argv;

		if (cmd === "cp" && rest[0] === "-a") {
			cpSync(rest[1] ?? "", rest[2] ?? "", { recursive: true, verbatimSymlinks: true });

			return done();
		}

		if (cmd === "ln" && rest[0] === "-sfnT") {
			rmSync(rest[2] ?? "", { force: true });
			symlinkSync(rest[1] ?? "", rest[2] ?? "");

			return done();
		}

		if (cmd === "install") {
			cpSync(rest[2] ?? "", rest[3] ?? "");

			return done();
		}

		if (cmd === "mv" && rest[0] === "-f") {
			renameSync(rest[1] ?? "", rest[2] ?? "");

			return done();
		}

		if (cmd === "rm") {
			return done();
		}

		if (cmd === "git" && rest[2] === "rev-parse") {
			return done("c0ffee\n");
		}

		if (cmd === "git") {
			return done();
		}

		if (cmd === "bash") {
			opts.onStart?.(4242);

			return done();
		}

		return undefined;
	});
}

function ctx(run: TreeCtx["run"], extra: Partial<TreeCtx> = {}): TreeCtx {
	return { paths: t.paths, run, log: () => {}, ...extra };
}

/** The state an update leaves before its rollback: hold taken, tree rebuilt, links and files changed. */
function changeEverything(): void {
	renameSync(join(app, "engine"), join(app, "engine.upkeep-live"));
	put(join(app, "engine/bin"), "engine 2");
	rmSync(join(app, ".venv"), { recursive: true });
	put(join(app, ".venv/lib.so"), "venv 2");
	writeFileSync(join(app, "cfg-a.json"), '{"port":2}');
	rmSync(join(app, "active.json"));
	symlinkSync("cfg-b.json", join(app, "active.json"));
	writeFileSync(join(t.paths.home, "bin/srv"), "srv 2");
}

function expectOld(): void {
	expect(read(join(app, "engine/bin"))).toBe("engine 1");
	expect(read(join(app, ".venv/lib.so"))).toBe("venv 1");
	expect(read(join(app, "cfg-a.json"))).toBe('{"port":1}');
	expect(readlinkSync(join(app, "active.json"))).toBe("cfg-a.json");

	for (const p of ["engine", ".venv"]) {
		for (const suffix of [".upkeep-live", ".upkeep-failed", ".upkeep-new"]) {
			expect(existsSync(join(app, p + suffix))).toBe(false);
		}
	}
}

test("a restore point keeps a directory, a file and a link, with HEAD and the place target", async () => {
	const { run } = fakeBox();

	const { point, tree } = await takeTree(spec(), ctx(run), {
		version: "1.0",
		at: "2026-11-11T00:00:00Z",
		vars: { stage: "/s" },
	});

	expect(tree.kept).toEqual([
		{ rel: "engine", link: false },
		{ rel: ".venv", link: false },
		{ rel: "cfg-a.json", link: false },
		{ rel: "active.json", link: true },
	]);
	expect(tree.commit).toBe("c0ffee");
	expect(tree.placed).toEqual([{ to: join(t.paths.home, "bin/srv"), name: "placed-0" }]);
	expect(tree.dir).toBe(app);
	expect(read(join(point, "keep/engine/bin"))).toBe("engine 1");
	expect(lstatSync(join(point, "keep/active.json")).isSymbolicLink()).toBe(true);
	expect(read(join(point, "placed-0"))).toBe("srv 1");
	expect(existsSync(`${point}.upkeep-tmp`)).toBe(false);
});

test("a revert puts everything back by rename: every copy lands in .upkeep-new, never on a live path", async () => {
	const { run, calls } = fakeBox();
	const { point } = await takeTree(spec(), ctx(run), { version: "1.0", at: "x", vars: {} });
	changeEverything();
	calls.length = 0;
	await restoreTree(point, ctx(run));
	expectOld();
	expect(read(join(t.paths.home, "bin/srv"))).toBe("srv 1");
	const copies = calls.filter((c) => c.argv[0] === "cp");
	expect(copies.length).toBeGreaterThan(0);
	expect(copies.every((c) => (c.argv[3] ?? "").endsWith(".upkeep-new"))).toBe(true);
	// After the stop the kept copy is the truth: keep copies the engine even though hold renamed one back.
	expect(copies.some((c) => (c.argv[2] ?? "").endsWith("/keep/engine"))).toBe(true);
	expect(calls.some((c) => c.argv.join(" ") === `git -C ${app} reset -q --keep c0ffee`)).toBe(true);
	expect(calls.find((c) => c.argv[0] === "bash")?.argv[2]).toBe(`echo undone ${point}`);
});

test("restoreTree run twice is the same as once", async () => {
	const { run } = fakeBox();
	const { point } = await takeTree(spec(), ctx(run), { version: "1.0", at: "x", vars: {} });
	changeEverything();
	await restoreTree(point, ctx(run));
	await restoreTree(point, ctx(run));
	expectOld();
	expect(read(join(t.paths.home, "bin/srv"))).toBe("srv 1");
});

test("a revert stopped after each of its renames finishes on the next run, and nothing is ever left missing", async () => {
	const pkg = join(t.paths.home, "share/pkg");
	const placeDir = spec({ place: [{ from: "{stage}/pkg", to: "~/share/pkg" }] });

	for (let stopAt = 1; stopAt <= 8; stopAt++) {
		t.cleanup();
		t = tempHome("tree");
		app = join(t.paths.home, "app");
		put(join(app, "engine/bin"), "engine 1");
		put(join(app, ".venv/lib.so"), "venv 1");
		put(join(app, "cfg-a.json"), '{"port":1}');
		symlinkSync("cfg-a.json", join(app, "active.json"));
		put(join(t.paths.home, "bin/srv"), "srv 1");
		put(join(pkg, "index.js"), "pkg 1");
		const { run } = fakeBox();
		// oxlint-disable-next-line no-await-in-loop -- each stop point is its own scenario
		const { point } = await takeTree(placeDir, ctx(run), { version: "1.0", at: "x", vars: {} });
		changeEverything();
		// place moved the old package into the point and a new one into its place.
		renameSync(pkg, join(point, "placed-0"));
		notePlaced(point, { to: pkg, name: "placed-0" });
		put(join(pkg, "index.js"), "pkg 2");
		let n = 0;

		const failing = (a: string, b: string) => {
			n += 1;

			if (n === stopAt) {
				throw new Error("power cut");
			}

			renameSync(a, b);
		};

		// oxlint-disable-next-line no-await-in-loop -- each stop point is its own scenario
		await restoreTree(point, ctx(run, { rename: failing })).catch(() => {});
		// oxlint-disable-next-line no-await-in-loop -- each stop point is its own scenario
		await restoreTree(point, ctx(run));
		expectOld();
		expect(read(join(pkg, "index.js"))).toBe("pkg 1");
		expect(existsSync(`${pkg}.upkeep-failed`)).toBe(false);
	}
});

test("an undo step reports its pid, and paths and globs stay under the engine's home", async () => {
	const pids: Array<number> = [];
	const { run } = fakeBox();
	const { point } = await takeTree(spec(), ctx(run), { version: "1.0", at: "x", vars: {} });
	await revertFiles(point, ctx(run, { onStart: (pid) => pids.push(pid) }));
	expect(pids).toEqual([4242]);
	expect(expandGlob("cfg-*.json", t.paths, app)).toEqual([join(app, "cfg-a.json")]);
	expect(expandGlob("~/app/*.json", t.paths, null)).toEqual([join(app, "active.json"), join(app, "cfg-a.json")]);
	expect(expandGlob("~/app/missing", t.paths, null)).toEqual([]);
});

test("a copy that fails takes no restore point and leaves no half-written one", async () => {
	const { run } = strictRun((argv) =>
		argv[0] === "cp" ? { code: 1, stdout: "", stderr: "No space left on device", timedOut: false } : undefined,
	);

	expect(await failure(takeTree(spec(), ctx(run), { version: "1.0", at: "x", vars: {} }))).toContain(
		"cp engine: No space left on device",
	);
	expect(existsSync(join(t.paths.data, "backups/app/1.0"))).toBe(false);
	expect(existsSync(join(t.paths.data, "backups/app/1.0.upkeep-tmp"))).toBe(false);
});

/** The engine's four files as read now, null where one is missing. */
const engineFiles = () =>
	["a", "b", "c", "bin"].map((f) => (existsSync(join(app, "engine", f)) ? read(join(app, "engine", f)) : null));

test("a cut while .upkeep-live was being deleted: restoreTree puts back the kept copy, and a second run changes nothing", async () => {
	for (const f of ["a", "b", "c"]) {
		put(join(app, "engine", f), `${f} 1`);
	}

	const { run } = fakeBox();
	const { point } = await takeTree(spec(), ctx(run), { version: "1.0", at: "x", vars: {} });
	changeEverything();

	// The delete of the held copy ran at step starting and was cut after removing two of its files.
	for (const f of ["a", "b"]) {
		rmSync(join(app, "engine.upkeep-live", f));
	}

	await restoreTree(point, ctx(run));
	expect(engineFiles()).toEqual(["a 1", "b 1", "c 1", "engine 1"]);
	await restoreTree(point, ctx(run));
	expect(engineFiles()).toEqual(["a 1", "b 1", "c 1", "engine 1"]);
	expectOld();
	expect(readdirSync(point).filter((f) => f.startsWith("hold-done"))).toEqual([]);
});

test("before the stop, revertFiles renames the held copy back and keep skips it; no marks or .upkeep-gone stay", async () => {
	const { run, calls } = fakeBox();
	const { point } = await takeTree(spec(), ctx(run), { version: "1.0", at: "x", vars: {} });
	changeEverything();
	put(join(app, "engine.upkeep-gone/half"), "x");
	calls.length = 0;
	await revertFiles(point, ctx(run));
	expectOld();
	expect(calls.some((c) => c.argv[0] === "cp" && (c.argv[2] ?? "").endsWith("/keep/engine"))).toBe(false);
	expect(existsSync(join(app, "engine.upkeep-gone"))).toBe(false);
	expect(readdirSync(point).filter((f) => f.startsWith("hold-done"))).toEqual([]);
});

test("a put-back stopped just before its last delete leaves a stale .upkeep-failed, and the next run still finishes", async () => {
	const pkg = join(t.paths.home, "share/pkg");
	const { run } = fakeBox();

	const { point } = await takeTree(spec({ place: [{ from: "{stage}/pkg", to: "~/share/pkg" }] }), ctx(run), {
		version: "1.0",
		at: "x",
		vars: {},
	});

	changeEverything();
	renameSync(pkg, join(point, "placed-0"));
	notePlaced(point, { to: pkg, name: "placed-0" });
	put(join(pkg, "index.js"), "pkg 2");

	// The state a cut leaves after a rename put the path back but before the moved-aside copy was deleted.
	for (const p of [join(app, ".venv"), join(app, "engine"), pkg]) {
		put(join(`${p}.upkeep-failed`, "stale"), "x");
	}

	await restoreTree(point, ctx(run));
	expectOld();
	expect(read(join(pkg, "index.js"))).toBe("pkg 1");

	for (const p of [join(app, ".venv"), join(app, "engine"), pkg]) {
		expect(existsSync(`${p}.upkeep-failed`)).toBe(false);
	}
});

test("keep or hold outside dir, a record path and a version that names a folder are refused before anything is copied", async () => {
	const { run, calls } = fakeBox();
	const o = { at: "x", vars: {} };
	expect(await failure(takeTree(spec({ keep: [".."] }), ctx(run), { ...o, version: "1.0" }))).toContain("Refused");
	expect(await failure(takeTree(spec({ keep: ["~/bin"] }), ctx(run), { ...o, version: "1.0" }))).toContain("Refused");
	expect(await failure(takeTree(spec({ keep: ["."] }), ctx(run), { ...o, version: "1.0" }))).toContain("Refused");
	expect(calls.filter((c) => c.argv[0] === "cp")).toEqual([]);
	expect(
		await failure(
			takeTree(spec({ keep: [], record: [{ file: "../../x", run: ["v"] }] }), ctx(run), { ...o, version: "1.0" }),
		),
	).toContain("not a plain file name");
	expect(existsSync(join(t.paths.home, "x"))).toBe(false);

	for (const version of ["..", ".", "", "a/b"]) {
		// oxlint-disable-next-line no-await-in-loop -- one version at a time
		expect(await failure(takeTree(spec(), ctx(run), { ...o, version }))).toContain("cannot name a restore point");
	}

	expect(readdirSync(join(t.paths.data, "backups/app"))).toEqual([]);
	expect(() => safePath(t.paths.home, t.paths, { dir: null })).toThrow("Refused");
	expect(() => safePath(dirname(t.paths.home), t.paths, { dir: null })).toThrow("Refused");
	expect(() => safePath(`${app}/../x`, t.paths, { dir: null })).toThrow("Refused");
	expect(safePath(join(app, "engine"), t.paths, { dir: app, under: [app] })).toBe(join(app, "engine"));
});

test("a path through a link that leads outside dir is refused, and a link named itself is kept as a link", () => {
	const outside = join(t.paths.home, "outside");
	mkdirSync(join(outside, "victim"), { recursive: true });
	mkdirSync(app, { recursive: true });
	symlinkSync(outside, join(app, "link"));
	const inApp = { dir: app, under: [app], not: [app] };
	expect(() => safePath(join(app, "link/victim"), t.paths, inApp)).toThrow("a link inside it leads outside");

	for (const found of expandGlob("link/*", t.paths, app)) {
		expect(() => safePath(found, t.paths, inApp)).toThrow("Refused");
	}

	expect(safePath(join(app, "link"), t.paths, inApp)).toBe(join(app, "link"));
	expect(safePath(join(app, "new/sub"), t.paths, inApp)).toBe(join(app, "new/sub"));
	symlinkSync(join(t.paths.home, "nothing-here"), join(app, "dangling"));
	expect(() => safePath(join(app, "dangling/x"), t.paths, inApp)).toThrow("a link in it leads nowhere");
});

test("the copy of a kept directory into .upkeep-new reports its pid and is killed as a tree", async () => {
	const { run, calls } = fakeBox();
	const { point } = await takeTree(spec(), ctx(run), { version: "1.0", at: "x", vars: {} });
	changeEverything();
	calls.length = 0;
	await restoreTree(point, ctx(run, { onStart: () => {} }));
	const copies = calls.filter((c) => c.argv[0] === "cp" && (c.argv[3] ?? "").endsWith(".upkeep-new"));
	expect(copies.length).toBeGreaterThan(0);
	expect(copies.every((c) => c.opts.onStart !== undefined && c.opts.killTree === true)).toBe(true);
});

test("a source point carries keep_with_restore: revertFiles leaves settings alone, restoreTree puts them back", async () => {
	const cfg = join(t.paths.home, ".config/app/app.toml");
	put(cfg, "port = 1");
	const { run } = fakeBox();

	const { point } = await takeTree(spec({ keep_with_restore: ["~/.config/app"] }), ctx(run), {
		version: "1.0",
		at: "x",
		vars: {},
	});

	expect(read(join(point, "upkeep-config/0/app.toml"))).toBe("port = 1");
	changeEverything();
	writeFileSync(cfg, "port = 2");
	// Before the stop the new version never ran, so its settings are as the point saved them: left as they are.
	await revertFiles(point, ctx(run));
	expect(read(cfg)).toBe("port = 2");
	changeEverything();
	// Without the current table's list nothing of the settings goes back.
	await restoreTree(point, ctx(run));
	expect(read(cfg)).toBe("port = 2");
	changeEverything();
	await restoreTree(point, ctx(run, { config: ["~/.config/app"] }));
	expectOld();
	expect(read(cfg)).toBe("port = 1");
	const aside = join(t.paths.data, "config-aside/app");
	const first = readdirSync(aside);
	expect(first).toHaveLength(1);
	expect(read(join(aside, first[0] ?? "", "0/app.toml"))).toBe("port = 2");
	// A recovery rerun after the services started finds the point's copy live: no new aside, the first one kept.
	await restoreTree(point, ctx(run, { config: ["~/.config/app"] }));
	expect(readdirSync(aside)).toEqual(first);
	expect(read(join(aside, first[0] ?? "", "0/app.toml"))).toBe("port = 2");
	// A record may not take the folder the settings live in.
	expect(
		await failure(
			takeTree(spec({ record: [{ file: "upkeep-config", run: ["v"] }] }), ctx(run), {
				version: "2.0",
				at: "x",
				vars: {},
			}),
		),
	).toContain("record upkeep-config: not a plain file name");
});

test("noting a placed folder replaces the point's record whole, so a write cut short cannot empty it", async () => {
	const { run } = fakeBox();
	const { point } = await takeTree(spec(), ctx(run), { version: "1.0", at: "x", vars: {} });
	const meta = join(point, "meta.json");
	const before = read(meta);
	// A write in place would change the file under its second name too.
	linkSync(meta, join(t.dir, "same-file"));
	notePlaced(point, { to: join(t.paths.home, "share/pkg"), name: "placed-1" });
	expect(read(join(t.dir, "same-file"))).toBe(before);
	expect(read(meta)).toContain("placed-1");
});

test("a put-back never deletes through a disk mounted in the live folder since: it stops with nothing moved", async () => {
	const pkg = join(t.paths.home, "share/pkg");
	const { run } = fakeBox();

	const { point } = await takeTree(spec({ place: [{ from: "{stage}/pkg", to: "~/share/pkg" }] }), ctx(run), {
		version: "1.0",
		at: "x",
		vars: {},
	});

	changeEverything();
	renameSync(pkg, join(point, "placed-0"));
	notePlaced(point, { to: pkg, name: "placed-0" });
	put(join(pkg, "disk/photo"), "mine");
	const procRoot = join(t.dir, "proc");
	mkdirSync(join(procRoot, "self"), { recursive: true });
	writeFileSync(join(procRoot, "self/mountinfo"), `36 35 8:16 / ${pkg}/disk rw - ext4 /dev/sdb rw\n`);
	const stopped = await restoreTree(point, ctx(run, { procRoot })).then(String, String);
	expect(stopped).toContain(`${pkg}/disk is a mount point`);
	expect(read(join(pkg, "disk/photo"))).toBe("mine");
	writeFileSync(join(procRoot, "self/mountinfo"), "");
	await restoreTree(point, ctx(run, { procRoot }));
	expect(read(join(pkg, "index.js"))).toBe("pkg 1");
});

test("a source point with a kept file cut short is refused with nothing moved, and one that grew is used", async () => {
	const box = fakeBox();
	const ctx: TreeCtx = { paths: t.paths, run: box.run, log: () => undefined };
	const { point } = await takeTree(spec(), ctx, { version: "1.0", at: "2026-11-10T00:00:00.000Z", vars: {} });
	put(join(app, "engine/bin"), "engine 2");
	const lib = join(point, "keep/.venv/lib.so");
	writeFileSync(lib, "");
	expect(await failure(restoreTree(point, ctx))).toContain("The restore point of 1.0 is damaged");
	expect(read(join(app, "engine/bin"))).toBe("engine 2");
	writeFileSync(lib, "venv 1 and more");
	await restoreTree(point, ctx);
	expect(read(join(app, "engine/bin"))).toBe("engine 1");
	expect(read(join(app, ".venv/lib.so"))).toBe("venv 1 and more");
});

test("a kept link goes back over a real folder the new version made, with the real ln, and a failed ln puts the folder back", async () => {
	const run = realRun(t.paths);
	const link = join(app, "models");
	mkdirSync(join(t.dir, "big"));
	mkdirSync(app, { recursive: true });
	symlinkSync(join(t.dir, "big"), link);
	const only = spec({ keep: ["models"], hold: undefined, place: undefined, undo: undefined, dir: undefined });
	const vars = { stage: join(app, "stage") };
	const { point } = await takeTree({ ...only, keep: [link] }, ctx(run), { version: "1", at: "x", vars });
	rmSync(link);
	put(join(link, "new"), "of the new version");

	const refuses: TreeCtx["run"] = (argv, o) =>
		argv[0] === "ln" ? Promise.resolve({ ...ok(), code: 1, stderr: "ln: refused" }) : run(argv, o);

	expect(await restoreTree(point, ctx(refuses)).then(() => "went through", String)).toContain("ln: refused");
	expect(readdirSync(link)).toEqual(["new"]);
	await restoreTree(point, ctx(run));
	expect(readlinkSync(link)).toBe(join(t.dir, "big"));
	expect(readdirSync(join(t.dir, "big"))).toEqual([]);
	expect(readdirSync(app).filter((n) => n.includes(".upkeep-"))).toEqual([]);
});
