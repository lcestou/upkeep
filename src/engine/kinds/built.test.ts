import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AppSpec } from "../../shared/types";
import type { RunOpts, ProcessResult } from "../run";
import { DEFAULT_SETTINGS, readInflight } from "../store";
import type { Inflight } from "../store";
import { ok, strictRun, tempHome } from "../testkit";
import { prepareBuilt, rootArgvs, SUDO_REFUSED } from "./built";
import type { KindCtx } from "./context";

let t: ReturnType<typeof tempHome>;
let srv = "";
let proc = "";

beforeEach(() => {
	t = tempHome("built");
	srv = join(t.paths.home, "srv");
	proc = join(t.dir, "proc");
	mkdirSync(proc);
	put(join(srv, "bin/srv"), "srv 1");
});

afterEach(() => t.cleanup());

function put(file: string, text: string): void {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
}

const fail = (stderr = "no"): ProcessResult => ({
	code: 1,
	stdout: "",
	stderr,
	timedOut: false,
});

const SERVE = {
	name: "srv",
	active: ["is-active", "srv"],
	stop: ["sudo", "stop", "srv"],
	start: ["sudo", "start", "srv"],
	since: ["since", "srv"],
	health: "http://127.0.0.1:1/health",
};

const PAUSE = {
	name: "api",
	active: ["is-active", "api"],
	stop: ["stop", "api"],
	start: ["start", "api"],
};

const spec = (extra: Partial<AppSpec> = {}): AppSpec => ({
	key: "srv",
	name: "Server",
	kind: "source",
	repo: "o/srv",
	dir: "~/srv",
	move: "ff",
	check: ["v"],
	keep: ["bin"],
	record: [{ file: "freeze.txt", run: ["freeze"] }],
	build: ["make all"],
	check_built: ["test -x out"],
	busy: [{ run: ["queue-busy"], say: "The queue has a job waiting." }],
	pause: [PAUSE],
	serve: [SERVE],
	...extra,
});

const target = { from: "1.0", version: "1.1", tag: "v1.1" };

type Answer = ProcessResult | undefined | ((argv: Array<string>, opts: RunOpts) => ProcessResult | undefined);

/** A box where everything succeeds unless a test overrides a command by its joined argv. */
function box(over: Record<string, Answer> = {}) {
	const pids: Record<string, number> = { git: 101, freeze: 102, bash: 103 };
	const markers: Array<{ argv: string; marker: Inflight | null }> = [];

	const rec = strictRun((argv, opts) => {
		const key = argv.join(" ");
		markers.push({ argv: key, marker: readInflight(t.paths) });
		const o = over[key];

		if (o !== undefined) {
			return typeof o === "function" ? o(argv, opts) : o;
		}

		const [cmd, ...rest] = argv;

		if (cmd === "sudo" && rest[1] === "-l") {
			return ok();
		}

		if (cmd === "queue-busy") {
			return fail();
		}

		if (cmd === "is-active") {
			return ok();
		}

		if (cmd === "stop" || cmd === "start" || (cmd === "sudo" && rest[1] !== "-l")) {
			return ok();
		}

		if (cmd === "since") {
			return ok("100\n");
		}

		if (cmd === "cp") {
			cpSync(rest[1] ?? "", rest[2] ?? "", {
				recursive: true,
				verbatimSymlinks: true,
			});

			return ok();
		}

		if (cmd === "git" && rest[2] === "rev-parse") {
			return ok("c0ffee\n");
		}

		if (cmd === "git" && rest[2] === "status") {
			return ok("");
		}

		if (cmd === "git" || cmd === "freeze" || cmd === "bash") {
			opts.onStart?.(pids[cmd] ?? 1);
			markers.push({ argv: `${key} (started)`, marker: readInflight(t.paths) });

			return ok(cmd === "freeze" ? "pkg==1\n" : "");
		}

		return undefined;
	});

	return { ...rec, markers };
}

function ctx(run: KindCtx["run"]): KindCtx {
	return {
		paths: t.paths,
		run,
		fetch: async () => new Response("", { status: 404 }),
		token: null,
		settings: DEFAULT_SETTINGS,
		log: () => {},
		stage: () => {},
		procRoot: proc,
	};
}

const clock = { start: () => {} };

/** A process in the fake /proc with the start tick recovery compares. */
function liveProc(pid: number, started: number): void {
	mkdirSync(join(proc, String(pid)), { recursive: true });
	writeFileSync(join(proc, String(pid), "stat"), `${pid} (x) S 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${started} 0 0`);
}

const argvs = (calls: Array<{ argv: Array<string> }>) => calls.map((c) => c.argv.join(" "));

test("a build that fails its check stops nothing in serve, puts the files back and starts what it paused", async () => {
	const b = box({ "bash -c test -x out": fail("missing") });
	const r = await prepareBuilt(spec(), target, ctx(b.run), clock);
	expect(r).toEqual({ failed: "The build did not pass its check: test -x out. Nothing was changed." });
	const all = argvs(b.calls);
	expect(all.filter((a) => a.startsWith("sudo stop") || a.startsWith("sudo -n stop"))).toEqual([]);
	expect(all).toContain(`git -C ${srv} reset -q --keep c0ffee`);
	expect(all.at(-1)).toBe("start api");
	expect(readInflight(t.paths)).toBeNull();
});

test("a failed check names the last line it printed, in the order the lines came, else its own text", async () => {
	/** A failing check that hands its lines to onLine one by one, the order the real runner keeps across stdout and stderr. */
	const printing =
		(lines: Array<string>, timedOut = false): Answer =>
		(_argv, opts) => {
			for (const l of lines) {
				opts.onLine?.(l);
			}

			return { code: 1, stdout: "", stderr: "", timedOut };
		};

	const reason = async (a: Answer) => {
		const r = await prepareBuilt(spec(), target, ctx(box({ "bash -c test -x out": a }).run), clock);

		return "failed" in r ? r.failed : "";
	};

	const said = "The build did not pass its check: %. Nothing was changed.";
	// The check's own reason, echoed last.
	expect(
		await reason(
			printing(["strata doctor: ok", "strata.service starts with serve/server.py, which is not there.", ""]),
		),
	).toBe(said.replace("%", "strata.service starts with serve/server.py, which is not there"));
	// Progress on stdout, then the failing command's error on stderr: the error came last.
	expect(await reason(printing(["checking the engine", "grep: CMakeLists.txt: No such file or directory"]))).toBe(
		said.replace("%", "grep: CMakeLists.txt: No such file or directory"),
	);
	// Colour codes go, and so do the dots a line ends on; a line of dots alone names the step.
	expect(await reason(printing(["\u001b[31merror:\u001b[0m engine missing"]))).toBe(
		said.replace("%", "error: engine missing"),
	);
	expect(await reason(printing(["Loading..."]))).toBe(said.replace("%", "Loading"));
	expect(await reason(printing(["..."]))).toBe(said.replace("%", "test -x out"));
	// Silent, or cut off by the time limit: the step's own text.
	expect(await reason(printing([]))).toBe(said.replace("%", "test -x out"));
	expect(await reason(printing(["half a li"], true))).toBe(said.replace("%", "test -x out"));
});

test("busy is asked before the pause and again after it", async () => {
	let n = 0;
	const b = box({ "queue-busy": () => (++n === 2 ? ok() : fail()) });
	const r = await prepareBuilt(spec(), target, ctx(b.run), clock);
	expect(r).toEqual({
		failed: "The queue has a job waiting. Nothing was changed.",
	});
	const all = argvs(b.calls);
	expect(all.indexOf("queue-busy")).toBeLessThan(all.indexOf("stop api"));
	expect(all.lastIndexOf("queue-busy")).toBeGreaterThan(all.indexOf("stop api"));
	expect(all.at(-1)).toBe("start api");
	expect(all.some((a) => a.startsWith("git"))).toBe(false);
});

test("a busy process stops the update before the pause, and a stopped-only entry waits for the pause", async () => {
	liveProc(4242, 100);
	writeFileSync(join(proc, "4242", "cmdline"), "python3\0/srv/queue/worker.py\0");

	const busy = [
		{ when: "stopped" as const, run: ["after-pause"], say: "Not asked yet." },
		{ process: "queue/worker.py", say: "The worker has a job." },
	];

	const b = box({});
	const r = await prepareBuilt(spec({ busy }), target, ctx(b.run), clock);
	expect(r).toEqual({ failed: "The worker has a job. Nothing was changed." });
	const all = argvs(b.calls);
	expect(all.some((a) => a === "after-pause" || a.startsWith("stop") || a.startsWith("git"))).toBe(false);
});

test("a refused sudo preflight changes nothing and runs no git", async () => {
	const b = box({ "sudo -n -l stop srv": fail("a password is required") });
	expect(await prepareBuilt(spec(), target, ctx(b.run), clock)).toEqual({
		failed: SUDO_REFUSED,
	});
	const all = argvs(b.calls);
	expect(all.some((a) => a.startsWith("git") || a.startsWith("stop"))).toBe(false);
	expect(readInflight(t.paths)).toBeNull();
});

test("the marker exists with step pause and names the unit before the first pause stop", async () => {
	const b = box();
	const r = await prepareBuilt(spec(), target, ctx(b.run), clock);
	expect("failed" in r).toBe(false);
	const atStop = b.markers.find((m) => m.argv === "stop api");
	expect(atStop?.marker?.tree).toMatchObject({
		step: "pause",
		paused: ["api"],
	});
	expect(readInflight(t.paths)?.tree).toMatchObject({
		step: "build",
		active: ["srv"],
		paused: ["api"],
	});
});

test("the fetch, a record step and a build step each put their pid in the marker while they run", async () => {
	for (const pid of [101, 102, 103]) {
		liveProc(pid, 500 + pid);
	}

	const b = box();
	const r = await prepareBuilt(spec(), target, ctx(b.run), clock);

	if ("failed" in r) {
		throw new Error(r.failed);
	}

	const seen = (prefix: string) =>
		b.markers.find((m) => m.argv.startsWith(prefix) && m.argv.endsWith("(started)"))?.marker?.tree?.build?.pid;

	expect(seen("git -C")).toBe(101);
	expect(seen("freeze")).toBe(102);
	expect(seen("bash -c make all")).toBe(103);
	expect(r.active.map((a) => [a.svc.name, a.since])).toEqual([["srv", "100"]]);
	expect(readFileSync(join(r.point, "freeze.txt"), "utf8")).toBe("pkg==1\n");
	expect(argvs(b.calls)).toContain(`git -C ${srv} fetch --no-tags origin tag v1.1`);
	expect(argvs(b.calls)).toContain(`git -C ${srv} merge -q --ff-only v1.1`);
});

test("local changes, commits off the remote and a failed fetch each refuse with nothing changed", async () => {
	expect(
		await prepareBuilt(
			spec(),
			target,
			ctx(
				box({
					[`git -C ${srv} status --porcelain --untracked-files=no`]: ok(" M x.c\n"),
				}).run,
			),
			clock,
		),
	).toEqual({
		failed: "~/srv has local changes. Nothing was changed.",
	});

	const unpushed = box({
		[`git -C ${srv} merge-base --is-ancestor HEAD v1.1`]: fail(""),
		[`git -C ${srv} branch -r --contains HEAD`]: ok(""),
	});

	expect(await prepareBuilt(spec({ move: "reset" }), target, ctx(unpushed.run), clock)).toEqual({
		failed: "~/srv has commits that are not on GitHub. Nothing was changed.",
	});
	expect(argvs(unpushed.calls).some((a) => a.includes(" reset ") || a.startsWith("bash"))).toBe(false);
	expect(argvs(unpushed.calls).at(-1)).toBe("start api");
	expect(existsSync(join(t.paths.data, "backups/srv/1.0"))).toBe(false);
	const b = box({ [`git -C ${srv} fetch --no-tags origin tag v1.1`]: fail() });
	expect(await prepareBuilt(spec(), target, ctx(b.run), clock)).toEqual({
		failed: "Could not fetch v1.1 into ~/srv. Nothing was changed.",
	});
	expect(argvs(b.calls).at(-1)).toBe("start api");
	expect(existsSync(join(t.paths.data, "backups/srv/1.0"))).toBe(false);
});

test("reset: HEAD on an older tag goes through when origin/<branch> is stale, checked after the tag is fetched", async () => {
	// HEAD sits on the last release tag; origin/master was last fetched before it, so no remote branch holds HEAD.
	const b = box({
		[`git -C ${srv} merge-base --is-ancestor HEAD v1.1`]: ok(),
		[`git -C ${srv} branch -r --contains HEAD`]: ok(""),
	});

	const r = await prepareBuilt(spec({ move: "reset" }), target, ctx(b.run), clock);
	expect("failed" in r).toBe(false);
	const all = argvs(b.calls);
	expect(all.indexOf(`git -C ${srv} fetch --no-tags origin tag v1.1`)).toBeLessThan(
		all.indexOf(`git -C ${srv} merge-base --is-ancestor HEAD v1.1`),
	);
	expect(all).toContain(`git -C ${srv} reset -q --hard v1.1`);
	expect(all).not.toContain(`git -C ${srv} branch -r --contains HEAD`);
});

test("reset: HEAD outside the tag but on a remote branch still goes through", async () => {
	const b = box({
		[`git -C ${srv} merge-base --is-ancestor HEAD v1.1`]: fail(""),
		[`git -C ${srv} branch -r --contains HEAD`]: ok("  origin/master\n"),
	});

	expect("failed" in (await prepareBuilt(spec({ move: "reset" }), target, ctx(b.run), clock))).toBe(false);
});

test("a hold that is not there is skipped; the one that is gets moved aside", async () => {
	put(join(srv, "engine/x"), "engine 1");
	const logs: Array<string> = [];
	const b = box();

	const r = await prepareBuilt(
		spec({
			hold: ["engine", "terminal/engine"],
			keep: ["bin", "engine", "terminal/engine"],
		}),
		target,
		{ ...ctx(b.run), log: (l) => logs.push(l) },
		clock,
	);

	expect("failed" in r).toBe(false);
	expect(existsSync(join(srv, "engine.upkeep-live/x"))).toBe(true);
	expect(existsSync(join(srv, "terminal"))).toBe(false);
	expect(logs).toContain("hold terminal/engine: not there, so nothing runs from it.");
});

test("a config pattern that names no file fails the check, writes nothing and stops nothing", async () => {
	put(join(srv, "terminal/strata-a.json"), '{"port":1}');
	const b = box();

	const r = await prepareBuilt(
		spec({
			keep: ["bin"],
			config: [
				{ file: "terminal/strata-*.json", key: "port", value: 8092 },
				{ file: "strata-*.json", key: "host", value: "127.0.0.1" },
			],
		}),
		target,
		ctx(b.run),
		clock,
	);

	expect(r).toEqual({ failed: "The build did not pass its check: config. Nothing was changed." });
	expect(readFileSync(join(srv, "terminal/strata-a.json"), "utf8")).toBe('{"port":1}');
	expect(argvs(b.calls).some((a) => a.startsWith("sudo -n stop"))).toBe(false);
});

test("a build step that fails is named, and a hold tree goes back to the running copy", async () => {
	put(join(srv, "engine/x"), "engine 1");

	const b = box({
		"bash -c make all": () => (put(join(srv, "engine/x"), "half built"), fail("boom")),
	});

	const r = await prepareBuilt(spec({ hold: ["engine"], keep: ["bin", "engine"] }), target, ctx(b.run), clock);
	expect(r).toEqual({
		failed: "Build step failed: make all. Nothing was changed.",
	});
	expect(readFileSync(join(srv, "engine/x"), "utf8")).toBe("engine 1");
	expect(existsSync(join(srv, "engine.upkeep-live"))).toBe(false);
});

test("every sudo a table writes runs with -n: in active, in since and inside a build step", async () => {
	const b = box({
		"sudo -n is-active srv": ok(),
		"sudo -n since srv": ok("7\n"),
		"bash -c sudo -n make install": (_argv, opts) => {
			opts.onStart?.(1);

			return ok();
		},
	});

	const s = spec({
		build: ["sudo make install"],
		check_built: [],
		serve: [
			{
				...SERVE,
				active: ["sudo", "is-active", "srv"],
				since: ["sudo", "since", "srv"],
			},
		],
	});

	const r = await prepareBuilt(s, target, ctx(b.run), clock);
	expect("failed" in r).toBe(false);
	const all = argvs(b.calls);
	expect(all).toContain("sudo -n is-active srv");
	expect(all).toContain("sudo -n since srv");
	expect(all).toContain("bash -c sudo -n make install");
	expect(all.filter((a) => a.startsWith("sudo ") && !a.startsWith("sudo -n "))).toEqual([]);
});

test("the sudo preflight covers every argv field of the table, not only the services", () => {
	const s: AppSpec = {
		key: "x",
		name: "X",
		kind: "source",
		repo: "o/x",
		dir: "~/x",
		build: ["make"],
		check: ["sudo", "check"],
		commit: ["sudo", "commit"],
		needs: ["sudo", "needs"],
		busy: [{ run: ["sudo", "busy"], say: "Busy." }],
		record: [{ file: "r.txt", run: ["sudo", "record"] }],
		test: [{ name: "t", run: ["sudo", "test"] }],
		pause: [{ name: "p", active: ["is-active"], stop: ["sudo", "stop", "p"] }],
		serve: [
			{
				name: "s",
				active: ["is-active"],
				stop: ["stop"],
				start: ["sudo", "start", "s"],
				test: [{ name: "u", run: ["sudo", "serve-test"] }],
			},
		],
	};

	expect(rootArgvs(s).map((a) => a.slice(1).join(" "))).toEqual([
		"busy",
		"stop p",
		"start s",
		"record",
		"needs",
		"serve-test",
		"test",
		"check",
		"commit",
	]);
});

test("a step that already exited records no pid, and the hold copy and the git move report theirs", async () => {
	liveProc(101, 601);
	const b = box();
	const s = spec({ hold: ["bin"], record: [] });
	const r = await prepareBuilt(s, target, ctx(b.run), clock);
	expect("failed" in r).toBe(false);

	const during = (prefix: string) =>
		b.markers.find((m) => m.argv.startsWith(prefix) && m.argv.endsWith("(started)"))?.marker?.tree?.build;

	// git has a live /proc entry; the build step (pid 103) has none, so nothing is recorded for it.
	expect(during(`git -C ${srv} merge`)).toEqual({ pid: 101, started: 601 });
	expect(during("bash -c make all")).toBeNull();
	const hold = b.calls.find((c) => c.argv[0] === "cp" && (c.argv[2] ?? "").endsWith("bin.upkeep-live"));
	expect(hold?.opts.onStart).toBeDefined();
	expect(hold?.opts.killTree).toBe(true);
});
