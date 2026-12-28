import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { join, relative } from "node:path";
import type { AppSpec } from "../../shared/types";
import type { RunOpts } from "../run";
import { DEFAULT_SETTINGS, readInflight, writeInflight } from "../store";
import { realRun, tempHome } from "../testkit";
import { installBuilt, recoverTree, restoreBuilt } from "./built";
import type { KindCtx } from "./context";

// The rest of the built tests script git's answers. These ask the real one what it does with a checkout a build wrote in.

let t: ReturnType<typeof tempHome>;
let app = "";
let origin = "";
let lines: Array<string> = [];

beforeEach(async () => {
	t = tempHome("built-git");
	app = join(t.paths.home, "app");
	origin = join(t.dir, "origin");
	lines = [];
	mkdirSync(origin);
	mkdirSync(app);
	await git(origin, "init", "-q", "-b", "main");
	await release("1.0");
	await git(app, "init", "-q", "-b", "main");
	await git(app, "remote", "add", "origin", origin);
	await git(app, "fetch", "-q", "--tags", "origin", "main");
	await git(app, "reset", "-q", "--hard", "v1.0");
	mkdirSync(join(app, "out"));
	writeFileSync(join(app, "out/version"), "1.0\n");
	await release("1.1");
});

afterEach(() => t.cleanup());

async function git(dir: string, ...args: Array<string>): Promise<string> {
	const who = ["-c", "user.name=t", "-c", "user.email=t@t"];
	const r = await realRun(t.paths)(["git", "-C", dir, ...who, ...args]);
	expect([args.join(" "), r.code, r.stderr]).toEqual([args.join(" "), 0, r.stderr]);

	return r.stdout.trim();
}

/** A release in origin: its own lockfile, and one more file per version. */
async function release(version: string, extra: Record<string, string> = {}): Promise<void> {
	const files = { version, lock: `lock ${version}\n`, ".gitignore": "out\n", [`new-${version}`]: "x\n", ...extra };

	for (const [name, text] of Object.entries(files)) {
		writeFileSync(join(origin, name), text);
	}

	await git(origin, "add", "-A");
	await git(origin, "commit", "-q", "-m", version);
	await git(origin, "tag", `v${version}`);
}

const LOCK = "echo rewritten >> lock";

const spec = (extra: Partial<AppSpec> = {}): AppSpec => ({
	key: "app",
	name: "App",
	kind: "source",
	repo: "o/app",
	dir: "~/app",
	move: "ff",
	check: ["cat", join(app, "out/version")],
	keep: ["out"],
	build: [LOCK, "cp version out/version"],
	...extra,
});

const ctx = (): KindCtx => ({
	paths: t.paths,
	run: realRun(t.paths),
	fetch: async () => new Response("", { status: 500 }),
	token: null,
	settings: DEFAULT_SETTINGS,
	log: (l) => lines.push(l),
	stage: () => {},
	procRoot: join(t.dir, "proc"),
});

/** What Upkeep took out of the checkout and saved, oldest first; the log names every file. */
function saved(): Array<string> {
	const dir = join(t.paths.data, "changes/app");
	const files = existsSync(dir) ? readdirSync(dir).toSorted() : [];

	for (const f of files) {
		expect(lines.join("\n")).toContain(join(dir, f));
	}

	return files.filter((f) => f.endsWith(".patch")).map((f) => readFileSync(join(dir, f), "utf8"));
}

/** The text of every untracked file Upkeep copied out of the checkout, by its path there. */
function copied(): Record<string, string> {
	const dir = join(t.paths.data, "changes/app");
	const all = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".files")) : [];

	return Object.fromEntries(
		all.flatMap((f) => {
			expect(lines.join("\n")).toContain(join(dir, f));

			return readdirSync(join(dir, f), { recursive: true, withFileTypes: true })
				.filter((e) => !e.isDirectory())
				.map((e) => [
					relative(join(dir, f), join(e.parentPath, e.name)),
					readFileSync(join(e.parentPath, e.name), "utf8"),
				]);
		}),
	);
}

const target = { from: "1.0", version: "1.1", tag: "v1.1" };

const now = async () => ({
	at: await git(app, "describe", "--tags"),
	dirty: await git(app, "status", "--porcelain"),
	out: readFileSync(join(app, "out/version"), "utf8").trim(),
	marker: readInflight(t.paths),
});

const OLD = { at: "v1.0", dirty: "", out: "1.0", marker: null };

for (const move of ["ff", "reset", "detach"] as const) {
	test(`${move}: a build that rewrote a tracked file and failed leaves the checkout as it was`, async () => {
		const failing = spec({ move, build: [LOCK, "exit 1"] });
		expect(await installBuilt(failing, target, ctx())).toMatchObject({
			result: "failed",
			detail: "Build step failed: exit 1. Nothing was changed.",
		});
		expect(await now()).toEqual(OLD);
	});

	test(`${move}: a good build that rewrote a tracked file can be gone back from`, async () => {
		expect(await installBuilt(spec({ move }), target, ctx())).toMatchObject({ result: "done", installed: "1.1" });
		expect(await restoreBuilt(spec({ move }), "1.0", ctx())).toEqual({ ok: true });
		expect(await now()).toEqual(OLD);
	});
}

test("going back keeps a person's own edit where git can, and a copy of it where it cannot", async () => {
	expect(await installBuilt(spec({ build: ["cp version out/version"] }), target, ctx())).toMatchObject({
		result: "done",
	});
	writeFileSync(join(app, ".gitignore"), "out\nmine\n");
	expect(await restoreBuilt(spec(), "1.0", ctx())).toEqual({ ok: true });
	expect(await now()).toEqual({ ...OLD, dirty: "M .gitignore" });

	await git(app, "checkout", "-q", ".gitignore");
	expect(await installBuilt(spec({ build: ["cp version out/version"] }), target, ctx())).toMatchObject({
		result: "done",
	});
	writeFileSync(join(app, "lock"), "my own\n");
	expect(await restoreBuilt(spec(), "1.0", ctx())).toEqual({ ok: true });
	expect(await now()).toEqual(OLD);
	expect(saved()).toEqual([expect.stringContaining("+my own")]);
});

test("going back over an edit needs no program but git: it works where cmp is not installed", async () => {
	expect(await installBuilt(spec({ build: ["cp version out/version"] }), target, ctx())).toMatchObject({
		result: "done",
	});
	writeFileSync(join(app, "lock"), "my own\n");
	const { run, ...rest } = ctx();

	const without: KindCtx["run"] = async (argv, opts) =>
		argv[0] === "cmp" ? { code: 127, stdout: "", stderr: "not found", timedOut: false } : run(argv, opts);

	expect(await restoreBuilt(spec(), "1.0", { ...rest, run: without })).toEqual({ ok: true });
	expect(await now()).toEqual(OLD);
	expect(saved()).toEqual([expect.stringContaining("+my own")]);
});

test("a second list of changes that cannot be read stops going back, with the edit in place", async () => {
	expect(await installBuilt(spec({ build: ["cp version out/version"] }), target, ctx())).toMatchObject({
		result: "done",
	});
	writeFileSync(join(app, "lock"), "my own\n");
	const { run, ...rest } = ctx();
	let gone = 0;

	const losing: KindCtx["run"] = async (argv, opts) => {
		const r = await run(argv, opts);
		const again = argv.join(" ").match(/--output=(\S+\.patch\.again)/)?.[1];

		if (again) {
			gone += 1;
			rmSync(again, { force: true });
		}

		return r;
	};

	expect(await restoreBuilt(spec(), "1.0", { ...rest, run: losing })).toMatchObject({ ok: false });
	expect(gone).toBe(1);
	expect(readFileSync(join(app, "lock"), "utf8")).toBe("my own\n");
});

test("each edit taken out of the way of going back is still there after the next updates and goings back", async () => {
	const plain = spec({ build: ["cp version out/version"] });

	const editThenBack = async (edit: string) => {
		expect(await installBuilt(plain, target, ctx())).toMatchObject({ result: "done" });
		writeFileSync(join(app, "lock"), `${edit}\n`);
		expect(await restoreBuilt(plain, "1.0", ctx())).toEqual({ ok: true });
	};

	await editThenBack("first");
	await editThenBack("second");

	expect(await installBuilt(plain, target, ctx())).toMatchObject({ result: "done" });
	expect(saved()).toEqual([expect.stringContaining("+first"), expect.stringContaining("+second")]);
});

/** What a power cut leaves while git writes the release's files: some of them, the old index and its lock. */
async function cutInTheMove(): Promise<void> {
	expect(await installBuilt(spec({ build: ["exit 1"] }), target, ctx())).toMatchObject({ result: "failed" });
	writeFileSync(join(app, "lock"), "lock 1.1\n");
	writeFileSync(join(app, "new-1.1"), "x\n");
	writeFileSync(join(app, ".git/index.lock"), "");
	writeInflight(t.paths, {
		key: "app",
		dest: app,
		backupVersion: "1.0",
		tree: { step: "build", build: null, active: [], paused: [], to: "v1.1" },
	});
}

const recover = async () => {
	const m = readInflight(t.paths);

	return m !== null && (await recoverTree(m, spec(), { ...ctx(), kill: () => undefined, waitMs: 0 }));
};

test("an update cut off while git moved the checkout is put back whole, and the next one goes through", async () => {
	await cutInTheMove();
	expect(await recover()).toBe(true);
	expect(await now()).toEqual(OLD);
	expect(existsSync(join(app, "new-1.1"))).toBe(false);
	// Nobody can tell git's half-written files from a person's edit, so both are saved.
	expect(saved()).toEqual([expect.stringContaining("+lock 1.1")]);
	expect(lines.join("\n")).toContain("git was cut off");
	expect(await installBuilt(spec(), target, ctx())).toMatchObject({ result: "done", installed: "1.1" });
});

test("an edit made between a power cut and the recovery is saved before the checkout goes back", async () => {
	await cutInTheMove();
	writeFileSync(join(app, ".gitignore"), "out\nmine\n");
	expect(await recover()).toBe(true);
	expect(await now()).toEqual(OLD);
	expect(saved()).toEqual([expect.stringContaining("+mine")]);
});

/** One press on Restore, or one new start: whether it says the version is back. */
const goBack = async (how: "start" | "Restore", move: AppSpec["move"], c: KindCtx) => {
	if (how === "Restore") {
		return (await restoreBuilt(spec({ move }), "1.0", c)).ok;
	}

	const m = readInflight(t.paths);

	return m ? recoverTree(m, spec({ move }), { ...c, kill: () => undefined, waitMs: 0 }) : null;
};

/** Whether a file Upkeep saved holds this text. The log does not name one written just before a kill. */
const kept = (text: string) => Bun.spawnSync(["grep", "-rq", "--", text, join(t.paths.data, "changes")]).exitCode === 0;

for (const move of ["ff", "reset", "detach"] as const) {
	for (const late of ["a folder", "an edit"] as const) {
		for (const [first, next] of [
			["start", "Restore"],
			["Restore", "start"],
			["Restore", "Restore"],
		] as const) {
			test(`${move}: ${late} that stops a cut update's put-back late, at a ${first}: the next ${next} still ends it whole`, async () => {
				await cutInTheMove();
				const { run, ...rest } = ctx();
				let refreshed = false;
				let came = false;

				const withLate: KindCtx["run"] = (argv, opts) => {
					refreshed ||= argv.includes("--really-refresh");
					const now = late === "a folder" ? "--show-cdup" : ".patch.again";

					if (refreshed && !came && argv.some((a) => a.endsWith(now))) {
						came = true;

						if (late === "a folder") {
							rmSync(join(app, "new-1.0"));
							mkdirSync(join(app, "new-1.0"));
							writeFileSync(join(app, "new-1.0/in"), "mine\n");
						} else {
							writeFileSync(join(app, ".gitignore"), "out\nmine\n");
						}
					}

					return run(argv, opts);
				};

				expect(await goBack(first, move, { ...rest, run: withLate })).toBe(false);
				expect(came).toBe(true);

				if (late === "a folder") {
					renameSync(join(app, "new-1.0"), join(t.dir, "aside"));
				}

				expect(await goBack(next, move, ctx())).toBe(true);
				expect(await now()).toEqual(OLD);
				expect(late === "a folder" ? readFileSync(join(t.dir, "aside/in"), "utf8") : kept("+mine")).toBe(
					late === "a folder" ? "mine\n" : true,
				);
				expect(await installBuilt(spec({ move }), target, ctx())).toMatchObject({ result: "done" });
			});
		}
	}
}

/** A runner that calls then just after git was asked where its index lock is: next the marker is written and the lock goes. */
const atTheLock =
	(run: KindCtx["run"], then: () => void): KindCtx["run"] =>
	async (argv, opts) => {
		const r = await run(argv, opts);

		if (argv.includes("index.lock")) {
			then();
		}

		return r;
	};

test("a cut update stopped late twice, at a start and at a Restore, is still known for cut at the third try", async () => {
	await cutInTheMove();
	const { run, ...rest } = ctx();

	for (const how of ["start", "Restore"] as const) {
		// Closed only once the lock is asked for, so the first look finds it open and the second one does not.
		const closing = atTheLock(run, () => chmodSync(join(app, "version"), 0o000));
		// oxlint-disable-next-line no-await-in-loop -- each try starts from what the one before left
		expect([how, await goBack(how, "ff", { ...rest, run: closing })]).toEqual([how, false]);
		chmodSync(join(app, "version"), 0o644);
	}

	expect(await goBack("start", "ff", ctx())).toBe(true);
	expect(await now()).toEqual(OLD);
});

test("a marker that cannot be written leaves git's lock where it is, and the next start ends the put-back whole", async () => {
	await cutInTheMove();
	const { run, ...rest } = ctx();
	const full = atTheLock(run, () => chmodSync(t.paths.state, 0o500));
	expect(await goBack("start", "ff", { ...rest, run: full })).toBe(false);
	chmodSync(t.paths.state, 0o700);
	expect(existsSync(join(app, ".git/index.lock"))).toBe(true);
	expect(await goBack("start", "ff", ctx())).toBe(true);
	expect(await now()).toEqual(OLD);
});

test("git cut off in the update's move and Upkeep killed while it puts that back: the next start ends it whole", async () => {
	const { run, ...rest } = ctx();
	const dead = Promise.withResolvers<null>();
	let gone = false;

	const cutThenDead: KindCtx["run"] = async (argv, opts) => {
		if (argv.includes("--ff-only")) {
			writeFileSync(join(app, "lock"), "lock 1.1\n");
			writeFileSync(join(app, "new-1.1"), "x\n");
			writeFileSync(join(app, ".git/index.lock"), "");

			return { code: 137, stdout: "", stderr: "Killed", timedOut: false };
		}

		if (gone) {
			dead.resolve(null);

			return Promise.withResolvers<never>().promise;
		}

		gone = argv.includes("index.lock");

		return run(argv, opts);
	};

	expect(await Promise.race([installBuilt(spec(), target, { ...rest, run: cutThenDead }), dead.promise])).toBe(null);
	expect(existsSync(join(app, ".git/index.lock"))).toBe(false);
	expect(await goBack("start", "ff", ctx())).toBe(true);
	expect(await now()).toEqual(OLD);
});

/** How a kill leaves the command it falls on: never begun, done, or a git that wrote some or all and left its lock. */
type Kill = { n: number; how: "before" | "after" | "half" | "locked" };

// ff and reset go back with the same commands.
for (const move of ["reset", "detach"] as const) {
	for (const first of ["start", "Restore"] as const) {
		test(`${move}: Upkeep killed at any step of a cut update's put-back, at a ${first}: the next start and one Restore end it whole`, async () => {
			const h = await open(app, "r");
			// Dozens of put-backs, and none of it is read after a power cut.
			const noFlush = spyOn(Object.getPrototypeOf(h), "sync").mockResolvedValue(undefined);
			await h.close();
			await cutInTheMove();
			writeFileSync(join(app, ".gitignore"), "out\nmine\n");
			const store = tempHome("built-git-cut");
			const outer = realRun(store.paths);
			const copy = async (from: string, to: string) => expect((await outer(["cp", "-a", "-T", from, to])).code).toBe(0);
			await copy(t.dir, join(store.dir, "as-cut"));
			const markerFile = join(t.paths.state, "inflight.json");

			/** All a kill leaves behind: the app with its git folder, the marker and the restore points and saved changes. */
			const onDisk = () =>
				[app, t.paths.state, t.paths.data]
					.flatMap((d) => readdirSync(d, { recursive: true, withFileTypes: true }))
					.map((e) => {
						const path = join(e.parentPath, e.name);

						return `${path} ${e.isFile() ? Bun.hash(readFileSync(path)) : ""}`;
					})
					.toSorted()
					.join("\n");

			const lock = join(app, ".git/index.lock");
			const calls: Array<{ argv: Array<string>; before: string; after: string }> = [];

			/** The put-back, dead at kill: nothing after it runs. Null when it was killed. */
			const until = async (kill?: Kill, each?: () => void) => {
				rmSync(t.dir, { recursive: true });
				await copy(join(store.dir, "as-cut"), t.dir);
				calls.length = 0;
				const { run, ...rest } = ctx();
				const dead = Promise.withResolvers<null>();

				const dying: KindCtx["run"] = async (argv, opts) => {
					each?.();
					const n = calls.length;
					const call = { argv, before: onDisk(), after: "" };
					calls.push(call);
					const how = n === kill?.n ? kill.how : null;

					if (how === "half") {
						writeFileSync(join(app, "lock"), "lock 1.1\n");
						writeFileSync(join(app, "new-1.1"), "x\n");
					}

					const r = how === "before" || how === "half" ? null : await run(argv, opts);
					call.after = onDisk();

					if (how === "half" || how === "locked") {
						writeFileSync(lock, "");
					}

					if (r && !how) {
						return r;
					}

					dead.resolve(null);

					return Promise.withResolvers<never>().promise;
				};

				return Promise.race([goBack(first, move, { ...rest, run: dying }), dead.promise]);
			};

			/** After the kill: no answer of "ok" on a half checkout, one press at most to the end, and the edit is saved. */
			const ends = async (what: string) => {
				const started = await goBack("start", move, ctx());

				// A start that says it is done must have done it: only one that does not gets the press.
				if (!started) {
					expect([what, await goBack("Restore", move, ctx())]).toEqual([what, true]);
				}

				expect([what, await now(), kept("+mine")]).toEqual([what, OLD, true]);
			};

			expect(await until()).toBe(true);
			const all = calls.slice();
			const taken = all.findIndex((c) => c.argv.includes("index.lock"));
			expect(taken).toBeGreaterThan(-1);
			const kills: Array<Kill> = [];
			let seen = "";

			for (const [n, c] of all.entries()) {
				if (n < taken) {
					continue;
				}

				// Most commands only read: one kill for each state of the disk, before and after what Upkeep itself writes.
				for (const how of ["before", "after"] as const) {
					if (c[how] !== seen) {
						kills.push({ n, how });
						seen = c[how];
					}
				}

				if (/ (read-tree|update-index|reset|checkout) /.test(c.argv.join(" "))) {
					kills.push({ n, how: "half" }, { n, how: "locked" });
				}
			}

			for (const kill of kills) {
				// oxlint-disable-next-line no-await-in-loop -- all kills use one checkout
				expect(await until(kill)).toBe(null);
				// oxlint-disable-next-line no-await-in-loop -- all kills use one checkout
				await ends(`${kill.how} ${all[kill.n]?.argv.slice(3).join(" ")}`);
			}

			// Between the marker and the lock there is no command: the marker says cut and the lock is still there.
			await until({ n: taken + 1, how: "before" });
			writeFileSync(lock, "");
			await ends("the lock not gone yet");
			// And with everything back, just before the marker goes.
			let last = "";
			await until(undefined, () => (last = readFileSync(markerFile, "utf8")));
			writeFileSync(markerFile, last);
			await ends("the marker not gone yet");
			store.cleanup();
			noFlush.mockRestore();
		}, 60_000);
	}
}

for (const [whose, dated] of [
	["one older than the update", true],
	["one an old marker cannot date", false],
] as const) {
	test(`a lock of HEAD that is not known to be the cut update's own stays: ${whose}`, async () => {
		await cutInTheMove();
		const lock = join(app, ".git/HEAD.lock");
		writeFileSync(lock, "");
		utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
		const m = readInflight(t.paths);

		if (m?.tree) {
			writeInflight(t.paths, { ...m, tree: { ...m.tree, began: dated ? Date.now() : undefined } });
		}

		expect(await recover()).toBe(false);
		expect(existsSync(lock)).toBe(true);
		expect(readInflight(t.paths)?.tree?.to).toBe("v1.1");
		rmSync(lock);
		expect(await recover()).toBe(true);
		expect(await now()).toEqual(OLD);
	});
}

for (const move of ["ff", "reset", "detach"] as const) {
	for (const why of ["a download filter that fails", "a kill of git alone"] as const) {
		test(`${move}: ${why} in the update's move leaves nothing of the new version, and the next update goes through`, async () => {
			await release("1.2", { ".gitattributes": "zbig filter=net\n", zbig: "pointer\n", "a-first": "x\n" });
			const up = join(t.dir, "up");
			await git(app, "config", "filter.net.smudge", `test -e ${up} && cat`);
			await git(app, "config", "filter.net.clean", "cat");
			await git(app, "config", "filter.net.required", "true");
			const to = { from: "1.0", version: "1.2", tag: "v1.2" };
			const table = spec({ move, build: ["cp version out/version"] });
			const { run, ...rest } = ctx();
			let stopped = false;

			const stopping: KindCtx["run"] = async (argv, opts) => {
				const r = await run(argv, opts);

				if (argv.at(-1) === "v1.2" && /--(ff-only|keep|detach)/.test(argv.join(" "))) {
					stopped = true;
					expect(r.code).not.toBe(0);
					expect(existsSync(join(app, "a-first"))).toBe(true);

					if (why === "a kill of git alone") {
						writeFileSync(join(app, ".git/index.lock"), "");
					}
				}

				return r;
			};

			expect(await installBuilt(table, to, { ...rest, run: stopping })).toMatchObject({
				result: "failed",
				detail: expect.stringContaining("Nothing was changed."),
			});
			expect(stopped).toBe(true);
			expect(await now()).toEqual(OLD);
			writeFileSync(up, "");
			expect(await installBuilt(table, to, ctx())).toMatchObject({ result: "done", installed: "1.2" });
		});
	}
}

test("a git still at work in the checkout keeps its lock, and the update stays to be recovered", async () => {
	await cutInTheMove();
	const other = join(t.dir, "proc/4242");
	mkdirSync(other, { recursive: true });
	writeFileSync(join(other, "comm"), "git\n");
	symlinkSync(join(app, "out"), join(other, "cwd"));
	expect(await recover()).toBe(false);
	expect(existsSync(join(app, ".git/index.lock"))).toBe(true);
	expect(readInflight(t.paths)?.tree?.step).toBe("build");
});

test("reset: a person's untracked file where the release has one stops the update, and is not written over", async () => {
	writeFileSync(join(app, "new-1.1"), "mine\n");
	expect(await installBuilt(spec({ move: "reset" }), target, ctx())).toMatchObject({
		result: "failed",
		detail: "~/app has local changes. Nothing was changed.",
	});
	expect(readFileSync(join(app, "new-1.1"), "utf8")).toBe("mine\n");
	expect(lines.join("\n")).toContain("new-1.1");
	expect(await now()).toEqual({ ...OLD, dirty: "?? new-1.1" });
});

test("the log says in git's own words why the checkout could not be read or the tag not fetched", async () => {
	const index = readFileSync(join(app, ".git/index"));
	writeFileSync(join(app, ".git/index"), "damaged");
	expect(await installBuilt(spec(), target, ctx())).toMatchObject({ result: "failed" });
	expect(lines.join("\n")).toContain("index file smaller than expected");
	writeFileSync(join(app, ".git/index"), index);
	// The person fetched v1.1 before it was moved upstream.
	await git(app, "tag", "v1.1", "v1.0");
	expect(await installBuilt(spec(), target, ctx())).toMatchObject({
		result: "failed",
		detail: "Could not fetch v1.1 into ~/app. Nothing was changed.",
	});
	expect(lines.join("\n")).toContain("would clobber existing tag");
	expect(await now()).toEqual(OLD);
});

for (const move of ["ff", "reset"] as const) {
	test(`${move}: git apply puts a saved edit back, whatever the person's git settings`, async () => {
		await git(app, "config", "diff.noprefix", "true");
		await git(app, "config", "color.ui", "always");
		await git(app, "config", "diff.shout.textconv", "tr a-z A-Z <");
		writeFileSync(join(app, ".git/info/attributes"), "lock diff=shout\n");
		const plain = spec({ move, build: ["cp version out/version"] });
		expect(await installBuilt(plain, target, ctx())).toMatchObject({ result: "done" });
		writeFileSync(join(app, "lock"), "my own\n");
		expect(await restoreBuilt(plain, "1.0", ctx())).toEqual({ ok: true });
		expect(await now()).toEqual(OLD);
		expect(saved()).toHaveLength(1);
		const dir = join(t.paths.data, "changes/app");
		await git(app, "checkout", "-q", "--detach", "v1.1");
		await git(app, "apply", join(dir, readdirSync(dir)[0] ?? ""));
		expect(readFileSync(join(app, "lock"), "utf8")).toBe("my own\n");
	});
}

test("a person's edit and untracked file are on the disk before git writes over them", async () => {
	await release("1.2", { gone: "x\n" });
	await git(origin, "rm", "-q", "gone");
	await release("1.3");
	await git(app, "fetch", "-q", "--tags", "origin", "main");
	await git(app, "reset", "-q", "--hard", "v1.2");
	const plain = spec({ build: ["cp version out/version"] });
	const to = { from: "1.2", version: "1.3", tag: "v1.3" };
	expect(await installBuilt(plain, to, ctx())).toMatchObject({ result: "done" });
	writeFileSync(join(app, "lock"), "my lock\n");
	writeFileSync(join(app, "gone"), "my gone\n");
	const h = await open(t.dir, "r");
	const seen: Array<string> = [];
	const text = (f: string) => readFileSync(join(app, f), "utf8").trim();

	const flush = spyOn(Object.getPrototypeOf(h), "sync").mockImplementation(async () => {
		const kept = readdirSync(join(t.paths.data, "changes/app")).map((f) => f.replace(/.*\./, ""));
		seen.push([...kept.toSorted(), text("lock"), text("gone")].join(", "));
	});

	const r = await restoreBuilt(plain, "1.2", ctx()).finally(() => flush.mockRestore());
	await h.close();
	expect(r).toEqual({ ok: true });
	// The copied file and its folder, then the patch.
	expect(seen).toEqual(["files, my lock, my gone", "files, my lock, my gone", "files, patch, my lock, my gone"]);
	expect([copied(), text("gone")]).toEqual([{ gone: "my gone\n" }, "x"]);
});

for (const move of ["ff", "reset", "detach"] as const) {
	for (const ignored of [false, true]) {
		const what = ignored ? "goes back all the same when git ignores it" : "stops going back, and one Restore ends it";

		test(`${move}: a copied file written to again after its copy ${what}`, async () => {
			await release("1.2", { gone: "x\n" });
			await git(origin, "rm", "-q", "gone");
			await release("1.3");
			await git(app, "fetch", "-q", "--tags", "origin", "main");
			await git(app, "reset", "-q", "--hard", "v1.2");
			const plain = spec({ move, build: ["cp version out/version"] });
			const to = { from: "1.2", version: "1.3", tag: "v1.3" };
			expect(await installBuilt(plain, to, ctx())).toMatchObject({ result: "done" });
			writeFileSync(join(app, "gone"), "my first\n");

			if (ignored) {
				writeFileSync(join(app, ".git/info/exclude"), "gone\n");
			}

			const { run, ...rest } = ctx();

			const again: KindCtx["run"] = async (argv, opts) => {
				const r = await run(argv, opts);

				if (argv[0] === "cp" && argv.includes("--parents")) {
					writeFileSync(join(app, "gone"), "my other\n");
				}

				return r;
			};

			const r = await restoreBuilt(plain, "1.2", { ...rest, run: again });

			// A service that writes to such a file all the time would stop every way back.
			if (ignored) {
				expect(r).toEqual({ ok: true });

				return;
			}

			expect(r).toMatchObject({ ok: false, detail: expect.stringContaining(join(app, "gone")) });
			expect(readFileSync(join(app, "gone"), "utf8")).toBe("my other\n");
			expect(await restoreBuilt(plain, "1.2", ctx())).toEqual({ ok: true });
			expect([kept("my other"), readFileSync(join(app, "gone"), "utf8")]).toEqual([true, "x\n"]);
		});
	}
}

const next = { from: "1.1", version: "1.2", tag: "v1.2" };
const lock = () => readFileSync(join(app, "lock"), "utf8");
const OLD_LEFT = { at: "v1.1", dirty: "M lock", out: "1.1", marker: null };
const DIRTY = "~/app has local changes. Nothing was changed.";

/** The app at 1.1 by a good update whose build rewrote lock, with 1.2 out. */
async function leftBehind(extra: Partial<AppSpec> = {}): Promise<void> {
	expect(await installBuilt(spec(extra), target, ctx())).toMatchObject({ result: "done", installed: "1.1" });
	expect(await now()).toEqual(OLD_LEFT);
	await release("1.2");
}

for (const move of ["ff", "reset", "detach"] as const) {
	test(`${move}: what a good build left in a tracked file does not stop the next update, or going back`, async () => {
		await leftBehind({ move });
		expect(await installBuilt(spec({ move }), next, ctx())).toMatchObject({ result: "done", installed: "1.2" });
		expect(await now()).toEqual({ ...OLD_LEFT, at: "v1.2", out: "1.2" });
		expect(lock()).toBe("lock 1.2\nrewritten\n");

		// The old version comes back with what its own build had written, and can be updated again.
		expect(await restoreBuilt(spec({ move }), "1.1", ctx())).toEqual({ ok: true });
		expect(await now()).toEqual(OLD_LEFT);
		expect(lock()).toBe("lock 1.1\nrewritten\n");
		expect(await installBuilt(spec({ move }), next, ctx())).toMatchObject({ result: "done", installed: "1.2" });
	});

	test(`${move}: a failed build over what the last one left puts that back too, and the next try goes through`, async () => {
		await leftBehind({ move });
		const failing = spec({ move, build: [LOCK, "exit 1"] });
		expect(await installBuilt(failing, next, ctx())).toMatchObject({ result: "failed" });
		expect(await now()).toEqual(OLD_LEFT);
		expect(lock()).toBe("lock 1.1\nrewritten\n");
		expect(await installBuilt(spec({ move }), next, ctx())).toMatchObject({ result: "done", installed: "1.2" });
	});

	test(`${move}: a person's untracked file in the way stops the update, and both changes stay`, async () => {
		await leftBehind({ move });
		writeFileSync(join(app, "new-1.2"), "mine\n");
		expect(await installBuilt(spec({ move }), next, ctx())).toMatchObject({ result: "failed" });
		expect(await now()).toEqual({ ...OLD_LEFT, dirty: "M lock\n?? new-1.2" });
		expect(readFileSync(join(app, "new-1.2"), "utf8")).toBe("mine\n");
		expect(lock()).toBe("lock 1.1\nrewritten\n");
	});
}

const PERSON: Record<string, () => Promise<void> | void> = {
	"one byte more in the same file": () => writeFileSync(join(app, "lock"), `${lock()}\n`),
	"an edit in another file": () => writeFileSync(join(app, "new-1.0"), "mine\n"),
	"the build's own change staged": async () => {
		await git(app, "add", "lock");
	},
	"another mode": () => chmodSync(join(app, "lock"), 0o755),
	"a link in the file's place": () => {
		writeFileSync(join(t.dir, "elsewhere"), lock());
		rmSync(join(app, "lock"));
		symlinkSync(join(t.dir, "elsewhere"), join(app, "lock"));
	},
	"the file taken away": () => rmSync(join(app, "lock")),
	"a commit on top": async () => {
		writeFileSync(join(app, "mine"), "mine\n");
		await git(app, "add", "mine");
		await git(app, "commit", "-q", "-m", "mine");
	},
};

for (const [what, edit] of Object.entries(PERSON)) {
	test(`after a build that rewrote a tracked file, ${what} is a person's and refuses the update`, async () => {
		await leftBehind({ move: "detach" });
		await edit();
		const before = [await now(), existsSync(join(app, "lock")) && lock()];
		expect(await installBuilt(spec({ move: "detach" }), next, ctx())).toMatchObject({
			result: "failed",
			detail: DIRTY,
		});
		expect([await now(), existsSync(join(app, "lock")) && lock()]).toEqual(before);
	});
}

test("an edit made while the update was fetching refuses it, and stays", async () => {
	await leftBehind();
	const { run } = ctx();

	const editing: KindCtx["run"] = async (argv, opts) => {
		if (argv.includes("fetch")) {
			writeFileSync(join(app, "lock"), "mine\n");
		}

		return run(argv, opts);
	};

	expect(await installBuilt(spec(), next, { ...ctx(), run: editing })).toMatchObject({
		result: "failed",
		detail: DIRTY,
	});
	expect(lock()).toBe("mine\n");
	expect(await now()).toEqual(OLD_LEFT);
});

test("an update over what the last build left, cut off while git moved the checkout, is put back with it", async () => {
	await leftBehind();
	expect(await installBuilt(spec({ build: ["exit 1"] }), next, ctx())).toMatchObject({ result: "failed" });
	writeFileSync(join(app, "lock"), "lock 1.2\n");
	writeFileSync(join(app, "new-1.2"), "x\n");
	writeFileSync(join(app, ".git/index.lock"), "");
	writeInflight(t.paths, {
		key: "app",
		dest: app,
		backupVersion: "1.1",
		tree: { step: "build", build: null, active: [], paused: [], to: "v1.2" },
	});
	expect(await recover()).toBe(true);
	expect(await now()).toEqual(OLD_LEFT);
	expect(lock()).toBe("lock 1.1\nrewritten\n");
	expect(await installBuilt(spec(), next, ctx())).toMatchObject({ result: "done", installed: "1.2" });
});

test("a binary file and odd line ends come back as the build left them, whatever the person's git settings", async () => {
	await release("1.0.1", { bin: "a\0b" });
	await git(app, "fetch", "-q", "origin", "main");
	await git(app, "config", "diff.noprefix", "true");
	await git(app, "config", "color.ui", "always");
	await git(app, "config", "apply.whitespace", "fix");
	const build = [String.raw`printf 'c\0d  ' > bin; printf 'end  \r\n' >> lock`, "cp version out/version"];
	const first = { from: "1.0", version: "1.0.1", tag: "v1.0.1" };
	expect(await installBuilt(spec({ build }), first, ctx())).toMatchObject({ result: "done" });
	await release("1.2");
	const second = { from: "1.0.1", version: "1.2", tag: "v1.2" };
	expect(await installBuilt(spec({ build: ["exit 1"] }), second, ctx())).toMatchObject({ result: "failed" });
	expect(readFileSync(join(app, "bin"), "utf8")).toBe("c\0d  ");
	expect(lock()).toBe("lock 1.0.1\nend  \r\n");
	expect(await installBuilt(spec({ build }), second, ctx())).toMatchObject({ result: "done", installed: "1.2" });
});

test("what the last build left, and an edit made while it ran, is copied out once the next update has taken its place", async () => {
	const build = [LOCK, "echo mine > new-1.0", "cp version out/version"];
	expect(await installBuilt(spec({ build }), target, ctx())).toMatchObject({ result: "done" });
	await release("1.2");
	expect(await installBuilt(spec({ build: ["exit 1"] }), next, ctx())).toMatchObject({ result: "failed" });
	expect(saved()).toEqual([]);
	expect(await installBuilt(spec(), next, ctx())).toMatchObject({ result: "done", installed: "1.2" });
	expect(saved()).toEqual([expect.stringContaining("+mine")]);
	expect(saved()[0]).toContain("+rewritten");
});

test("a kept change that no longer goes on top does not stop the old version from coming back", async () => {
	await leftBehind();
	expect(await installBuilt(spec(), next, ctx())).toMatchObject({ result: "done" });
	const patch = join(t.paths.data, "backups/app/1.1/left.patch");
	writeFileSync(patch, "damaged\n");
	expect(await restoreBuilt(spec(), "1.1", ctx())).toEqual({ ok: true });
	expect(await now()).toEqual({ ...OLD_LEFT, dirty: "" });
	expect(lines.join("\n")).toContain(patch);
});

for (const move of ["ff", "reset", "detach"] as const) {
	test(`${move}: a restore takes an edit git was told to skip out of the way, saves it, and brings files and checkout back together`, async () => {
		await leftBehind({ move });
		expect(await installBuilt(spec({ move }), next, ctx())).toMatchObject({ result: "done", installed: "1.2" });
		await git(app, "update-index", "--skip-worktree", "version");
		writeFileSync(join(app, "version"), "mine\n");
		expect(await restoreBuilt(spec({ move }), "1.1", ctx())).toEqual({ ok: true });
		expect(await now()).toEqual(OLD_LEFT);
		expect(saved().join("\n")).toContain("+mine");
		expect(lines.join("\n")).toContain("were in the way of going back. They are saved in");
	});
}

for (const move of ["ff", "reset", "detach"] as const) {
	test(`${move}: a person's folder in the place of a skipped file stops going back, with nothing moved`, async () => {
		await leftBehind({ move });
		expect(await installBuilt(spec({ move }), next, ctx())).toMatchObject({ result: "done", installed: "1.2" });
		await git(app, "update-index", "--skip-worktree", "version");
		rmSync(join(app, "version"));
		mkdirSync(join(app, "version"));
		writeFileSync(join(app, "version/in"), "mine");
		expect(await restoreBuilt(spec({ move }), "1.1", ctx())).toMatchObject({
			ok: false,
			detail: expect.stringContaining(join(app, "version")),
		});
		expect(readFileSync(join(app, "version/in"), "utf8")).toBe("mine");
		expect(await git(app, "describe", "--tags")).toBe("v1.2");
	});

	test(`${move}: an edit in a file with both of git's marks is saved and out of the way at the first restore`, async () => {
		await leftBehind({ move });
		expect(await installBuilt(spec({ move }), next, ctx())).toMatchObject({ result: "done", installed: "1.2" });
		await git(app, "update-index", "--skip-worktree", "version");
		await git(app, "update-index", "--assume-unchanged", "version");
		writeFileSync(join(app, "version"), "mine\n");
		expect(await restoreBuilt(spec({ move }), "1.1", ctx())).toEqual({ ok: true });
		expect(await now()).toEqual(OLD_LEFT);
		expect(saved().join("\n")).toContain("+mine");
	});
}

test("a skipped file no move of the checkout touches keeps its edit and its mark", async () => {
	await leftBehind();
	expect(await installBuilt(spec(), next, ctx())).toMatchObject({ result: "done" });
	await git(app, "update-index", "--skip-worktree", "new-1.0");
	writeFileSync(join(app, "new-1.0"), "mine\n");
	expect(await restoreBuilt(spec(), "1.1", ctx())).toEqual({ ok: true });
	expect(readFileSync(join(app, "new-1.0"), "utf8")).toBe("mine\n");
	expect(await git(app, "ls-files", "-v", "new-1.0")).toBe("S new-1.0");
});

/** A person's edit to a file they told git not to look at. */
async function hiddenEdit(): Promise<void> {
	await git(app, "update-index", "--assume-unchanged", "new-1.0");
	writeFileSync(join(app, "new-1.0"), "mine\n");
}

const own = (file = "new-1.0") => readFileSync(join(app, file), "utf8");

/** ctx() whose run calls edit as the first command that holds word starts. */
function during(word: string, edit: () => void): KindCtx {
	const base = ctx();
	let done = false;

	return {
		...base,
		run: async (argv, opts) => {
			if (!done && argv.includes(word)) {
				done = true;
				edit();
			}

			return base.run(argv, opts);
		},
	};
}

for (const move of ["ff", "reset", "detach"] as const) {
	// The app's folder is only known inside a test.
	const plain = () => spec({ move, build: ["cp version out/version"] });

	test(`${move}: an edit git was told not to show stops an update that would take out what the last build left`, async () => {
		await leftBehind({ move });
		await hiddenEdit();
		expect(await installBuilt(spec({ move }), next, ctx())).toMatchObject({ result: "failed", detail: DIRTY });
		expect(own()).toBe("mine\n");
		expect(await now()).toEqual(OLD_LEFT);
	});

	test(`${move}: an edit git was told not to show is there after an update of a clean checkout`, async () => {
		await hiddenEdit();
		expect(await installBuilt(plain(), target, ctx())).toMatchObject({ result: "done" });
		expect(own()).toBe("mine\n");
	});

	test(`${move}: going back saves an edit git was told not to show`, async () => {
		expect(await installBuilt(spec({ move }), target, ctx())).toMatchObject({ result: "done" });
		await hiddenEdit();
		expect(await restoreBuilt(spec({ move }), "1.0", ctx())).toEqual({ ok: true });
		expect(await now()).toEqual(OLD);
		expect(saved()).toEqual([expect.stringContaining("+mine")]);
	});

	for (const [what, build] of [
		["rewrote a tracked file", LOCK],
		["rewrote nothing", "true"],
	] as const) {
		for (const ignored of [true, false]) {
			test(`${move}: going back after a build that ${what} copies ${ignored ? "ignored" : "untracked"} files in its way`, async () => {
				// 1.1 no longer has these; "was" is a folder of the person's now, and "deep" a file.
				for (const [name, text] of Object.entries({ gone: "x\n", was: "x\n", "deep/er": "x\n" })) {
					mkdirSync(join(origin, name, ".."), { recursive: true });
					writeFileSync(join(origin, name), text);
				}

				await git(origin, "add", "-A");
				await git(origin, "commit", "-q", "-m", "1.1.1");
				await git(origin, "tag", "v1.1.1");
				await git(origin, "rm", "-q", "-r", "gone", "was", "deep");
				// A release may move a file, which git would call a rename.
				await release("1.2", { moved: "x\n", ".gitignore": ignored ? "out\ngone\nwas\ndeep\n" : "out\n" });
				await git(app, "fetch", "-q", "--tags", "origin", "main");
				await git(app, "reset", "-q", "--hard", "v1.1.1");
				const s = spec({ move, build: [build, "cp version out/version"] });
				const to = { from: "1.1.1", version: "1.2", tag: "v1.2" };
				expect(await installBuilt(s, to, ctx())).toMatchObject({ result: "done" });
				writeFileSync(join(app, "gone"), "my gone\n");
				mkdirSync(join(app, "was"));
				writeFileSync(join(app, "was/mine"), "my was\n");
				writeFileSync(join(app, "deep"), "my deep\n");
				// A folder is not copied: it may hold what git does not list.
				const refused = await restoreBuilt(s, "1.1.1", ctx());
				expect([refused.ok, refused.detail]).toEqual([false, expect.stringContaining(join(app, "was"))]);
				expect(await now()).toMatchObject({ at: "v1.2", marker: null });
				expect(copied()).toEqual({});
				rmSync(join(app, "was"), { recursive: true });
				expect(await restoreBuilt(s, "1.1.1", ctx())).toEqual({ ok: true });
				expect(await now()).toMatchObject({ at: "v1.1.1", dirty: "" });
				expect(own("gone")).toBe("x\n");
				expect(copied()).toEqual({ gone: "my gone\n", deep: "my deep\n" });
			});
		}
	}

	test(`${move}: a person's ignored file where the release has one stops the update, and is not written over`, async () => {
		writeFileSync(join(app, ".git/info/exclude"), "new-1.1\n");
		writeFileSync(join(app, "new-1.1"), "mine\n");
		expect(await installBuilt(plain(), target, ctx())).toMatchObject({ result: "failed", detail: DIRTY });
		expect(own("new-1.1")).toBe("mine\n");
		expect(lines.join("\n")).toContain("new-1.1");
		expect(await now()).toEqual(OLD);
	});

	test(`${move}: an edit made in a clean checkout while the update was fetching refuses it, and stays`, async () => {
		const edit = () => writeFileSync(join(app, "new-1.0"), "mine\n");
		expect(await installBuilt(plain(), target, during("fetch", edit))).toMatchObject({
			result: "failed",
			detail: DIRTY,
		});
		expect(await now()).toEqual({ ...OLD, dirty: "M new-1.0" });
		expect(own()).toBe("mine\n");
	});

	test(`${move}: an edit made while a held folder was copied is still there after the update`, async () => {
		const edit = () => writeFileSync(join(app, "new-1.0"), "mine\n");
		const holding = { ...plain(), hold: ["out"], keep: [] };
		expect(await installBuilt(holding, target, during(join(app, "out.upkeep-live"), edit))).toMatchObject({
			result: "done",
		});
		expect(own()).toBe("mine\n");
	});
}

test("reset: a held folder with a tracked file the release changes does not stop the update", async () => {
	mkdirSync(join(origin, "held"));
	await release("1.0.1", { "held/a": "1.0.1\n" });
	await git(app, "fetch", "-q", "--tags", "origin", "main");
	await git(app, "reset", "-q", "--hard", "v1.0.1");
	await release("1.2", { "held/a": "1.2\n" });
	const holding = spec({ move: "reset", hold: ["held"], build: ["cp version out/version"] });
	const to = { from: "1.0.1", version: "1.2", tag: "v1.2" };
	expect(await installBuilt(holding, to, ctx())).toMatchObject({ result: "done", installed: "1.2" });
	expect(own("held/a")).toBe("1.2\n");
});

test("a person's file under a name the release was writing when the power went is copied before the checkout goes back", async () => {
	await cutInTheMove();
	writeFileSync(join(app, "new-1.1"), "mine\n");
	expect(await recover()).toBe(true);
	expect(await now()).toEqual(OLD);
	expect(copied()).toEqual({ "new-1.1": "mine\n" });
});

test("a saved edit goes back with the person's git set to patches without context lines", async () => {
	await git(app, "config", "diff.context", "0");
	await leftBehind();
	expect(await installBuilt(spec({ build: ["exit 1"] }), next, ctx())).toMatchObject({ result: "failed" });
	expect(lock()).toBe("lock 1.1\nrewritten\n");
	expect(await now()).toEqual(OLD_LEFT);
});

for (const ignore of ["none", "dirty"]) {
	test(`going back leaves an edit inside a submodule alone, and an update is refused, with git set to move submodules and ignore=${ignore}`, async () => {
		const sub = join(t.dir, "sub");
		mkdirSync(sub);
		await git(sub, "init", "-q", "-b", "main");
		writeFileSync(join(sub, "f"), "1\n");
		await git(sub, "add", "-A");
		await git(sub, "commit", "-q", "-m", "1");
		await git(app, "config", "protocol.file.allow", "always");
		await git(app, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", sub, "sub");
		await git(app, "commit", "-q", "-m", "sub");
		const old = await git(app, "rev-parse", "HEAD");
		await git(join(app, "sub"), "commit", "-q", "--allow-empty", "-m", "2");
		writeFileSync(join(app, "version"), "1.1\n");
		await git(app, "commit", "-q", "-a", "-m", "later");
		await git(app, "tag", "v1.1-sub");
		await git(app, "reset", "-q", "--hard", old);
		await git(join(app, "sub"), "checkout", "-q", "HEAD~1");
		await git(app, "config", "submodule.recurse", "true");
		await git(app, "config", "submodule.sub.ignore", ignore);
		await git(origin, "fetch", "-q", app, "tag", "v1.1-sub");
		const s = spec({ build: ["cp version out/version"] });
		const to = { from: "1.0", version: "1.1", tag: "v1.1-sub" };
		expect(await installBuilt(s, to, ctx())).toMatchObject({ result: "done" });
		writeFileSync(join(app, "sub/f"), "mine\n");
		await release("1.2", { "new-1.2": "x\n" });
		expect(await installBuilt(s, { from: "1.1", version: "1.2", tag: "v1.2" }, ctx())).toMatchObject({
			result: "failed",
			detail: DIRTY,
		});
		expect(own("sub/f")).toBe("mine\n");
		expect(await restoreBuilt(s, "1.0", ctx())).toEqual({ ok: true });
		expect(await git(app, "rev-parse", "HEAD")).toBe(old);
		expect(own("sub/f")).toBe("mine\n");
	});
}

test("a move git refuses for a merge left open says so in the log", async () => {
	writeFileSync(join(app, ".git/MERGE_HEAD"), `${await git(app, "rev-parse", "HEAD")}\n`);
	expect(await installBuilt(spec({ move: "reset" }), target, ctx())).toMatchObject({ result: "failed" });
	expect(lines.join("\n")).toMatch(/merge/i);
	expect(await now()).toMatchObject(OLD);
});

/** The real runner on a disk with no room left for what a put-back copies out of the restore point. look runs just before. */
function noRoom(look: () => void = () => {}): KindCtx["run"] {
	const real = realRun(t.paths);

	return Object.assign(
		async (argv: Array<string>, opts: RunOpts = {}) => {
			if (argv[0] !== "cp" || !argv[2]?.includes("/backups/") || !argv[3]?.endsWith(".upkeep-new")) {
				return real(argv, opts);
			}

			look();

			return { code: 1, stdout: "", stderr: "cp: No space left on device", timedOut: false };
		},
		{ start: real.start },
	);
}

test("a failed build whose put-back fails too keeps its marker, says so, and recovery finishes it", async () => {
	writeFileSync(join(app, "out/lib"), "good\n");
	const stage = join(t.paths.home, "next");
	const failing = spec({ stage: "~/next", build: ["mkdir {stage}", "echo half > out/lib", "exit 1"] });
	const atCopy: Array<boolean> = [];
	const trash = join(t.paths.cache, "trash");

	const full = noRoom(() => atCopy.push(existsSync(stage) || (existsSync(trash) && readdirSync(trash).length > 0)));

	expect(await installBuilt(failing, target, { ...ctx(), run: full })).toMatchObject({
		result: "failed",
		installed: "1.0",
		detail: "Could not install App. Restore failed: cp out: cp: No space left on device",
	});
	// The stage is gone, not only renamed, before the copy that needs its room.
	expect(atCopy).toEqual([false]);
	const kept = readInflight(t.paths);
	expect(kept).toMatchObject({ key: "app", backupVersion: "1.0", tree: { step: "build" } });

	if (!kept) {
		throw new Error("no marker");
	}

	// Still no room: the marker stays. With room: the old version is whole and the marker goes.
	const recovery = { ...ctx(), kill: () => {}, waitMs: 0 };
	mkdirSync(stage);
	expect(await recoverTree(kept, failing, { ...recovery, run: full })).toBe(false);
	expect(atCopy).toEqual([false, false]);
	expect(readInflight(t.paths)).toMatchObject({ key: "app" });
	expect(await recoverTree(kept, failing, recovery)).toBe(true);
	expect(await now()).toEqual(OLD);
	expect(readFileSync(join(app, "out/lib"), "utf8")).toBe("good\n");
});

test("Stop now during a build whose put-back fails does not read as stopped with the old version in place", async () => {
	const cancel = new AbortController();
	const run = noRoom();

	const stopping = Object.assign(
		async (argv: Array<string>, opts: RunOpts = {}) => {
			if (argv[2] === "exit 1") {
				cancel.abort();
			}

			return run(argv, opts);
		},
		{ start: run.start },
	);

	expect(
		await installBuilt(spec({ build: ["exit 1"] }), target, { ...ctx(), run: stopping, cancel: cancel.signal }),
	).toMatchObject({ result: "failed", detail: expect.stringContaining("Restore failed: cp out") });
	expect(readInflight(t.paths)).not.toBeNull();
});

test("Upkeep ended at any step of a Restore over a failed put-back: the next start puts the old version back whole", async () => {
	const sleep = spyOn(Bun, "sleep").mockImplementation(async () => {});
	const unit = (name: string) => join(t.dir, name);

	const service = (name: string) => ({
		name,
		active: ["test", "-e", unit(name)],
		stop: ["rm", "-f", unit(name)],
		start: ["touch", unit(name)],
	});

	const up = () => [existsSync(unit("srv")), existsSync(unit("timer"))];
	const units = spec({ build: ["cp version out/version"], pause: [service("timer")], serve: [service("srv")] });
	writeFileSync(unit("srv"), "");
	writeFileSync(unit("timer"), "");
	// The edit is made while 1.1 builds, so Upkeep takes it for the build's own.
	const edited = { ...units, build: ["echo mine >> .gitignore", "cp version out/version"] };
	expect(await installBuilt(edited, target, ctx())).toMatchObject({ result: "done" });
	const whole = { ...(await now()), up: up(), ignore: readFileSync(join(app, ".gitignore"), "utf8") };
	expect(whole).toMatchObject({ at: "v1.1", out: "1.1", marker: null, up: [true, true], ignore: "out\nmine\n" });

	// 1.2 fails its test, and there is no room to put 1.1 back.
	await release("1.2");
	const next = { from: "1.1", version: "1.2", tag: "v1.2" };
	const broken = { ...units, test: [{ name: "starts", run: ["false"] }] };
	expect(await installBuilt(broken, next, { ...ctx(), run: noRoom() })).toMatchObject({
		result: "failed",
		detail: expect.stringContaining("putting 1.1 back failed"),
	});
	expect(readInflight(t.paths)).toMatchObject({ backupVersion: "1.1", tree: { active: ["srv"] } });
	// It does not run on files of two versions: only the marker still knows that it did.
	rmSync(unit("srv"), { force: true });

	const store = tempHome("built-git-press");

	const copy = async (from: string, to: string) =>
		expect((await realRun(store.paths)(["cp", "-a", "-T", from, to])).code).toBe(0);

	await copy(t.dir, join(store.dir, "failed"));
	const marker = () => JSON.stringify(readInflight(t.paths));

	/** One press of Restore, still without room, ended by a kill or by Quit before its command n. What the marker said at each. */
	const press = async (n: number) => {
		rmSync(t.dir, { recursive: true });
		await copy(join(store.dir, "failed"), t.dir);
		const said: Array<string> = [];
		const ended = Promise.withResolvers<null>();
		const full = noRoom();

		const run: KindCtx["run"] = async (argv, opts) => {
			said.push(marker());

			if (said.length <= n) {
				return full(argv, opts);
			}

			ended.resolve(null);

			return Promise.withResolvers<never>().promise;
		};

		await Promise.race([restoreBuilt(units, "1.1", { ...ctx(), run }), ended.promise]);

		return said;
	};

	const all = await press(Number.POSITIVE_INFINITY);
	const kills = [...all.keys()].filter((n) => all[n] !== all[n - 1]);
	// The marker as it was, taken over, with the services to start, and while the files go back.
	expect(kills.length).toBeGreaterThan(3);

	for (const n of kills) {
		// oxlint-disable-next-line no-await-in-loop -- all kills use one checkout
		await press(n);
		const m = readInflight(t.paths);

		if (!m) {
			throw new Error("no marker");
		}

		// oxlint-disable-next-line no-await-in-loop -- all kills use one checkout
		expect([m, await recoverTree(m, units, { ...ctx(), kill: () => {}, waitMs: 0 })]).toEqual([m, true]);
		// oxlint-disable-next-line no-await-in-loop -- all kills use one checkout
		const after = { ...(await now()), up: up(), ignore: readFileSync(join(app, ".gitignore"), "utf8") };
		expect([m, after]).toEqual([m, whole]);
	}

	// The restore point is still the good one after the next update.
	expect(await installBuilt(units, next, ctx())).toMatchObject({ result: "done", installed: "1.2" });
	expect(await restoreBuilt(units, "1.1", ctx())).toEqual({ ok: true });
	expect({ ...(await now()), up: up(), ignore: readFileSync(join(app, ".gitignore"), "utf8") }).toEqual(whole);

	store.cleanup();
	sleep.mockRestore();
}, 30_000);
