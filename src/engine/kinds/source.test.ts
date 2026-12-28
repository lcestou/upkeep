import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AppSpec } from "../../shared/types";
import type { FetchLike } from "../github";
import type { Run } from "../run";
import { readInflight } from "../store";
import { ok, recordingRun, script, tempHome, withCancel } from "../testkit";
import { nonInteractive } from "./context";
import type { KindCtx } from "./context";
import { checkSource, installSource } from "./source";

let t: ReturnType<typeof tempHome>;
let lines: Array<string> = [];

beforeEach(() => {
	t = tempHome("source");
	lines = [];
});

afterEach(() => t.cleanup());

const fakeFetch: FetchLike = async () =>
	Response.json({ tag_name: "3.6a", html_url: "", published_at: "", body: "", assets: [] });

function ctx(run: Run): KindCtx {
	return {
		paths: t.paths,
		run,
		fetch: fakeFetch,
		token: null,
		settings: {
			keepBackups: 1,
			notify: true,
			checkAtLogin: false,
			checkEvery: "6h",
			frame: "own",
			buttons: "auto",
			corners: "rounded",
			language: "system",
			selfAuto: false,
			upkeepCommand: false,
			waitDays: 0,
			waitExceptSecurity: true,
			waitUnmetered: false,
			webhookReady: true,
			webhookRun: false,
			watchUpdates: true,
			hardwareAcceleration: false,
			notesReader: false,
			notesReaderAddress: "",
			notesReaderModel: "",
		},
		log: (l) => lines.push(l),
		stage: () => {},
		procRoot: join(t.dir, "proc"),
	};
}

const tmux = (dest: string, build: Array<string>): AppSpec => ({
	key: "tmux",
	name: "tmux",
	kind: "source",
	repo: "tmux/tmux",
	dest,
	version_args: ["-V"],
	build,
	sudo: true,
});

/** git answered as a remote with tag 3.6a at commit, and a clone that checks out head (commit unless told). */
function cloneFake(t2: typeof t, commit = "", head = commit) {
	return recordingRun(t2.paths, (argv) => {
		if (argv[0] !== "git") {
			return undefined;
		}

		if (argv[1] === "ls-remote") {
			return ok(commit ? `${commit}\trefs/tags/3.6a\n` : "");
		}

		if (argv.includes("rev-parse")) {
			return ok(`${head}\n`);
		}

		mkdirSync(argv.at(-1) ?? "", { recursive: true });

		return ok();
	});
}

test("a broken build is offered as a rebuild at the current tag", async () => {
	const dest = script(
		join(t.dir, "tmux"),
		'echo "tmux: error while loading shared libraries: libtinfow.so.6" >&2; exit 127',
	);

	const { run } = cloneFake(t);
	expect(await checkSource(tmux(dest, []), ctx(run))).toMatchObject({
		status: "ready",
		installed: "3.6a",
		latest: "3.6a",
		detail: "Will not start. A rebuild against the current libraries fixes it.",
		target: { tag: "3.6a", version: "3.6a" },
	});
});

test("install clones the tag, runs each step in the clone, and verifies", async () => {
	const dest = script(join(t.dir, "tmux"), 'echo "tmux 3.6"');
	const { run, calls } = cloneFake(t);
	const c = ctx(run);

	const checked = await checkSource(
		tmux(dest, [`printf '#!/bin/bash\\necho tmux 3.6a\\n' > ${dest}`, "pwd > built-here"]),
		c,
	);

	expect(checked?.status).toBe("ready");

	if (!checked?.target) {
		throw new Error("no target");
	}

	const outcome = await installSource(
		tmux(dest, [`printf '#!/bin/bash\\necho tmux 3.6a\\n' > ${dest}`]),
		checked.target,
		c,
	);

	expect(outcome).toMatchObject({ result: "done", installed: "3.6a" });
	const dir = join(t.paths.cache, "build/tmux");
	expect(calls[1]?.argv).toEqual([
		"git",
		"ls-remote",
		"https://github.com/tmux/tmux.git",
		"refs/tags/3.6a",
		"refs/tags/3.6a^{}",
	]);
	expect(calls[2]?.argv).toEqual([
		"git",
		"clone",
		"--branch",
		"3.6a",
		"--depth",
		"1",
		"https://github.com/tmux/tmux.git",
		dir,
	]);
	expect(calls[3]?.opts.cwd).toBe(dir);
	expect(Object.keys(outcome.stages)).toEqual(["download", "install", "verify"]);
});

const A = "a".repeat(40);
const B = "b".repeat(40);

test("a clone whose tag still points at the commit the check saw builds; one that moved fails before any step", async () => {
	const dest = script(join(t.dir, "tmux"), 'echo "tmux 3.6"');
	const steps = [`printf '#!/bin/bash\\necho tmux 3.6a\\n' > ${dest}`];
	const same = cloneFake(t, A);
	const c = ctx(same.run);
	const checked = await checkSource(tmux(dest, steps), c);
	expect(checked?.target?.commit).toBe(A);

	if (!checked?.target) {
		throw new Error("no target");
	}

	expect(await installSource(tmux(dest, steps), checked.target, c)).toMatchObject({ result: "done" });
	expect(same.calls.some((x) => x.argv.join(" ").endsWith("rev-parse --verify HEAD"))).toBe(true);

	const moved = cloneFake(t, A, B);
	const out = await installSource(tmux(dest, ["touch built"]), checked.target, ctx(moved.run));
	expect(out).toMatchObject({
		result: "failed",
		installed: "3.6",
		detail:
			"The tag 3.6a points at another commit than the one the check saw, so nothing was built. Check again before you install.",
	});
	expect(moved.calls.some((x) => x.argv[0] === "bash")).toBe(false);
	expect(lines).toContain(`3.6a pointed at ${A} at check time, and at ${B} now.`);
});

test("a failing step stops the build, and sudo in a step never prompts", async () => {
	const dest = script(join(t.dir, "tmux"), 'echo "tmux 3.6"');

	const { run, calls } = recordingRun(t.paths, (argv) => {
		if (argv[0] === "git") {
			mkdirSync(argv.at(-1) ?? "", { recursive: true });

			return ok();
		}

		if (argv[2] === "sudo -n make install") {
			return { code: 1, stdout: "", stderr: "sudo: a password is required", timedOut: false };
		}

		return undefined;
	});

	const target = { from: "3.6", version: "3.6a", tag: "3.6a" };
	expect(await installSource(tmux(dest, ["exit 3", "true"]), target, ctx(run))).toMatchObject({
		result: "failed",
		detail: "Build step failed: exit 3",
	});
	expect(await installSource(tmux(dest, ["true", "sudo make install"]), target, ctx(run))).toMatchObject({
		result: "failed",
		detail: "sudo needs a password here. Let it run this step without one, or install this update yourself.",
	});
	expect(calls.some((x) => x.argv[2] === "sudo -n make install")).toBe(true);
});

test("nonInteractive adds -n to every sudo", () => {
	expect(nonInteractive("sudo make install")).toBe("sudo -n make install");
	expect(nonInteractive("make && sudo make install")).toBe("make && sudo -n make install");
	expect(nonInteractive("sudo -n true")).toBe("sudo -n true");
	expect(nonInteractive("./configure")).toBe("./configure");
	expect(nonInteractive("make\n  sudo make install")).toBe("make\n  sudo -n make install");
	expect(nonInteractive("if true; then sudo make install; fi")).toBe("if true; then sudo -n make install; fi");
	expect(nonInteractive("v=$(sudo cat f) `sudo id`")).toBe("v=$(sudo -n cat f) `sudo -n id`");
	expect(nonInteractive("for u in a; do sudo systemctl stop $u; done")).toBe(
		"for u in a; do sudo -n systemctl stop $u; done",
	);
	expect(nonInteractive("echo pseudo sudo-ish")).toBe("echo pseudo sudo-ish");
});

test("a tag with shell syntax or a leading dash is refused before any command, for a clone and for a checkout", async () => {
	const { run, calls } = recordingRun(t.paths, () => ok());
	const spec = tmux(join(t.dir, "tmux"), ["make"]);

	for (const tag of ["v1$(touch x)", "v1`id`", "1;rm -rf x", "-oops", "v1 2", "v'1"]) {
		for (const s of [spec, { ...spec, dir: "~/tmux" }]) {
			// oxlint-disable-next-line no-await-in-loop -- one tag at a time
			const o = await installSource(s, { from: "3.6", version: "3.7", tag }, ctx(run));
			expect(o).toMatchObject({
				result: "failed",
				detail: `Refused ${tag}: not a plain version name. Nothing was changed.`,
			});
		}
	}

	expect(calls).toEqual([]);
	expect(
		await installSource(spec, { from: "3.6", version: "3.7", tag: "v3.7-rc.1+build_2" }, ctx(run)),
	).not.toMatchObject({
		detail: expect.stringContaining("not a plain version name"),
	});
});

test("a build step that runs past its limit is reported as timed out", async () => {
	const dest = script(join(t.dir, "tmux"), 'echo "tmux 3.6"');

	const { run, calls } = recordingRun(t.paths, (argv) => {
		if (argv[0] === "git") {
			mkdirSync(argv.at(-1) ?? "", { recursive: true });

			return ok();
		}

		if (argv[0] === "bash") {
			return { code: 137, stdout: "", stderr: "", timedOut: true };
		}

		return undefined;
	});

	const target = { from: "3.6", version: "3.6a", tag: "3.6a" };
	expect(await installSource(tmux(dest, ["make -j"]), target, ctx(run))).toMatchObject({
		result: "failed",
		detail: "Build step timed out: make -j",
	});
	expect(calls.find((x) => x.argv[0] === "bash")?.opts.timeoutMs).toBe(30 * 60_000);
});

test("a build that leaves the app unable to start is a failure that keeps the old version", async () => {
	const dest = script(join(t.dir, "tmux"), 'echo "tmux 3.6"');
	const fake = cloneFake(t);

	const run: Run = async (argv, opts) => {
		opts?.onLine?.(`ran ${argv[0]}`);

		return fake.run(argv, opts);
	};

	const target = { from: "3.6", version: "3.6a", tag: "3.6a" };
	expect(await installSource(tmux(dest, [`printf 'exit 3' > ${dest}`]), target, ctx(run))).toMatchObject({
		result: "failed",
		installed: "3.6",
		detail: "Would not start after the update. No restore point for this kind.",
	});
	expect(lines).toContain("ran git");
});

test("a clone that fails stops before any build step runs", async () => {
	const dest = script(join(t.dir, "tmux"), 'echo "tmux 3.6"');

	const { run, calls } = recordingRun(t.paths, (argv) =>
		argv[0] === "git" ? { code: 128, stdout: "", stderr: "fatal", timedOut: false } : undefined,
	);

	const target = { from: "3.6", version: "3.6a", tag: "3.6a" };
	expect(await installSource(tmux(dest, ["true"]), target, ctx(run))).toMatchObject({
		result: "failed",
		detail: "Could not clone tmux/tmux at 3.6a.",
	});
	expect(calls.some((x) => x.argv[0] === "bash")).toBe(false);
});

test("Stop now may cut a fresh clone, never its build steps: there is no restore point to put back", async () => {
	const dest = script(join(t.dir, "tmux"), 'echo "tmux 3.6"');
	const { run, calls } = cloneFake(t);
	const spec = tmux(dest, [`printf '#!/bin/bash\\necho tmux 3.6a\\n' > ${dest}`]);
	const outcome = await installSource(spec, { from: "3.6", version: "3.6a", tag: "3.6a" }, ctx(run));
	expect(outcome.result).toBe("done");
	expect(calls.filter((c) => c.opts.cuttable).map((c) => c.argv.slice(0, 2).join(" "))).toEqual(["git clone"]);
});

test("Stop now pressed during the clone ends the install before any build step", async () => {
	const dest = script(join(t.dir, "tmux"), 'echo "tmux 3.6"');
	const stop = new AbortController();

	const { run, calls } = recordingRun(t.paths, (argv) => {
		if (argv[0] !== "git") {
			return undefined;
		}

		stop.abort();

		return { code: 143, stdout: "", stderr: "", timedOut: false, stopped: true };
	});

	const spec = tmux(dest, ["touch never"]);

	const outcome = await installSource(
		spec,
		{ from: "3.6", version: "3.6a", tag: "3.6a" },
		{
			...ctx(withCancel(run, stop.signal)),
			cancel: stop.signal,
		},
	);

	expect(outcome).toMatchObject({ result: "stopped", installed: "3.6", detail: "Stopped. 3.6 is back in place." });
	expect(calls.map((c) => c.argv[0])).toEqual(["git"]);
});

test("a build cut off or failed after it took the old copy away leaves the marker that keeps the app's row", async () => {
	const dest = join(t.paths.home, ".local/bin/tmux");
	const seen = join(t.dir, "seen.json");
	const marker = { key: "tmux", dest: "", backupVersion: null };
	const build = [`cp "${t.paths.state}/inflight.json" "${seen}"; rm "${dest}"`, "exit 1"];
	script(dest, "echo tmux 3.5a");

	const run = () =>
		installSource(tmux(dest, build), { from: "3.5a", version: "3.6a", tag: "3.6a" }, ctx(cloneFake(t).run));

	expect(await run()).toMatchObject({ result: "failed" });
	expect(JSON.parse(readFileSync(seen, "utf8"))).toEqual(marker);
	expect(readInflight(t.paths)).toEqual(marker);
	build[0] = "true";
	script(dest, "echo tmux 3.5a");
	expect(await run()).toMatchObject({ result: "failed" });
	expect(readInflight(t.paths)).toBeNull();
});
