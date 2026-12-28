import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MESSAGES } from "../shared/messages";
import { backupDir } from "./backup";
import { createEngine, REASON_NOTHING } from "./engine";
import type { FetchLike } from "./github";
import { claimLock, loadState, releaseLock, updateState } from "./store";
import { recordingRun, script, tempHome } from "./testkit";

const MANIFEST = `
[apps.tool]
name = "Tool"
kind = "file"
repo = "o/tool"
asset = 'tool-linux$'
dest = "~/.local/bin/tool"
keep_with_restore = ["~/.config/tool"]

[apps.cmd]
name = "Cmd"
kind = "command"
check = ["~/.local/bin/cmd", "--version"]
latest = "npm:cmd-pkg"
update = ["true"]

[apps.cb]
name = "Cb"
kind = "file"
repo = "codeberg.org/o/cb"
asset = 'tool-linux$'
dest = "~/.local/bin/cb"
`;

type Rel = {
	tag: string;
	prerelease?: boolean;
	draft?: boolean;
	file?: string;
	broken?: boolean;
	prints?: string;
	notes?: string;
};

/**
 * The releases o/tool has, newest first as GitHub lists them: another product of the repo (its own file, a higher
 * version), a candidate, the latest stable one, older ones (one whose file is missing, one from before a rename) and
 * a draft. Each test starts from this list.
 */
const START: Array<Rel> = [
	{ tag: "v2.0.0", file: "cli-linux" },
	{ tag: "v1.2.0-rc.1", prerelease: true },
	{ tag: "v1.1.0" },
	{ tag: "v1.0.0" },
	{ tag: "v0.9.5", broken: true },
	{ tag: "v0.8.0", file: "Tool-x86_64" },
	{ tag: "v0.7.0", draft: true },
];

let releases: Array<Rel> = [];

/** While set, a release file sends one byte and then waits until its fetch is aborted, as a slow download does. */
let stall = false;

/** The tag releases/latest answers. */
let latestTag = "v1.1.0";

/** What the release list answers in place of releases, when set; releases/latest and tags still read releases. */
let listed: Array<Rel> | null = null;

/** The id GET /repos/o/tool answers with; the repo's name and owner never change here. */
let repoId = 7;

/** The requests the notes reader sent to its model server, and the content the fake server answers with. */
let modelCalls: Array<{ url: string; auth: string | null; body: string }> = [];
let modelContent = "";

/** While set, the fake model server holds every answer until it resolves; each answer is the content at its request. */
let modelHold: Promise<void> | null = null;

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("engine-versions");
	mkdirSync(join(t.dir, "proc"));
});

afterEach(() => t.cleanup());

/** The program a release ships: a script that prints the release's version, or what prints says. */
const program = (tag: string, prints = tag.slice(1)) => new TextEncoder().encode(`#!/bin/sh\necho "tool ${prints}"\n`);

/** A release body in GitHub's shape, its one file served from dl.test. */
function body(r: Rel) {
	const file = r.file ?? "tool-linux";

	return {
		tag_name: r.tag,
		prerelease: r.prerelease === true,
		draft: r.draft === true,
		html_url: `https://github.com/o/tool/releases/tag/${r.tag}`,
		published_at: "2026-11-09T00:00:00Z",
		body: r.notes ?? "",
		assets: [
			{
				name: file,
				browser_download_url: `https://dl.test/${r.tag}/${file}`,
				size: program(r.tag, r.prints).length,
				digest: null,
			},
		],
	};
}

/**
 * The engine over a temp home with tool 1.1.0 installed. asked lists the GitHub addresses fetched, with their etag.
 * now is the engine's clock; every release here came out 2026-11-09. extra is more tables after MANIFEST's.
 */
async function setup(now = () => new Date(), extra = "") {
	writeFileSync(join(t.dir, "seed.toml"), MANIFEST + extra);
	const bin = join(t.paths.home, ".local/bin");
	script(join(bin, "tool"), 'echo "tool 1.1.0"');
	mkdirSync(join(t.paths.home, ".config/tool"), { recursive: true });
	writeFileSync(join(t.paths.home, ".config/tool/settings"), "as 1.1.0 left it");
	script(join(bin, "cmd"), 'echo "cmd 1.0.0"');
	script(join(bin, "cb"), 'echo "tool 1.1.0"');
	const asked: Array<{ url: string; etag?: string }> = [];
	releases = [...START];
	stall = false;
	latestTag = "v1.1.0";
	listed = null;
	repoId = 7;

	modelCalls = [];
	modelHold = null;

	const fetch: FetchLike = async (url, init) => {
		if (url.startsWith("http://127.0.0.1:9/v1/")) {
			modelCalls.push({
				url,
				auth: new Headers(init?.headers).get("authorization"),
				body: typeof init?.body === "string" ? init.body : "",
			});
			const content = modelContent;
			await modelHold;

			return Response.json({ choices: [{ message: { content } }] });
		}

		if (url === "https://api.github.com/repos/o/tool") {
			return Response.json({ id: repoId, full_name: "o/tool", owner: { id: 1 } });
		}

		if (url.includes("registry.npmjs.org")) {
			return Response.json({ version: "1.0.0" });
		}

		const dl = /^https:\/\/dl\.test\/([^/]+)\/[^/]+$/.exec(url);

		if (dl && stall) {
			return new Response(
				new ReadableStream<Uint8Array>({
					start(c) {
						c.enqueue(new Uint8Array([1]));
						init?.signal?.addEventListener("abort", () => c.error(new Error("aborted")));
					},
				}),
				{ headers: { "content-length": "100" } },
			);
		}

		if (dl) {
			const r = releases.find((x) => x.tag === dl[1]);

			return r && !r.broken ? new Response(program(r.tag, r.prints)) : new Response("missing", { status: 404 });
		}

		const etag = new Headers(init?.headers).get("If-None-Match") ?? undefined;
		asked.push({ url, etag });

		// Codeberg answers in Gitea's shape, which is GitHub's for these fields, with its list asked by limit.
		const api = url.startsWith("https://codeberg.org/")
			? "https://codeberg.org/api/v1/repos/o/cb/releases"
			: "https://api.github.com/repos/o/tool/releases";

		const tag =
			url === `${api}/latest`
				? latestTag
				: url.startsWith(`${api}/tags/`)
					? decodeURIComponent(url.slice(api.length + 6))
					: null;

		if (url === `${api}?per_page=10` || url === `${api}?limit=10`) {
			const list = listed ?? releases;
			const etagNow = `"${list.map((x) => x.tag).join()}"`;

			if (etag === etagNow) {
				return new Response(null, { status: 304 });
			}

			return Response.json(list.map(body), { headers: { etag: etagNow } });
		}

		const r = releases.find((x) => x.tag === tag);

		return r ? Response.json(body(r)) : new Response("{}", { status: 404 });
	};

	const { run, calls } = recordingRun(t.paths, (argv) =>
		argv[0] === "gh"
			? { code: 1, stdout: "", stderr: "", timedOut: false }
			: ["flatpak", "snap", "apt-cache"].includes(argv[0] ?? "")
				? { code: 127, stdout: "", stderr: "", timedOut: false }
				: undefined,
	);

	const engine = createEngine({
		paths: t.paths,
		seedManifest: join(t.dir, "seed.toml"),
		fetch,
		run,
		now,
		procRoot: join(t.dir, "proc"),
		retryMs: 1,
		pollMs: 10,
		version: "9.9.9",
		freeBytes: () => 1e12,
	});

	await engine.check();
	const row = (key = "tool") => engine.snapshot().apps.find((a) => a.key === key);

	return { engine, asked, row, calls };
}

test("a check reuses the installed version it probed while the file is unchanged, for up to a day", async () => {
	let clock = Date.parse("2026-12-01T00:00:00Z");
	const { engine, row, calls } = await setup(() => new Date(clock));
	const tool = join(t.paths.home, ".local/bin/tool");
	const probes = () => calls.filter((c) => c.argv[0] === tool).length;
	expect(probes()).toBe(1);

	await engine.check();
	expect(probes()).toBe(1);
	expect(row()).toMatchObject({ installed: "1.1.0" });

	// Updated elsewhere: a new file is probed again.
	script(tool, 'echo "tool 1.0.10"');
	await engine.check();
	expect(probes()).toBe(2);
	expect(row()).toMatchObject({ installed: "1.0.10" });

	clock += 24 * 60 * 60 * 1000;
	await engine.check();
	expect(probes()).toBe(3);
});

test("a listable app follows stable releases until the person switches pre-releases on", async () => {
	const { engine, asked, row } = await setup();
	expect(row()).toMatchObject({ latest: "1.1.0", status: "fresh", prerelease: false });
	// A command app has no release list, so it has no switch.
	expect(row("cmd")?.prerelease).toBeUndefined();
	expect(engine.setPrerelease("cmd", true)).toBe(false);
	expect(engine.setPrerelease("nope", true)).toBe(false);

	expect(engine.setPrerelease("tool", true)).toBe(true);
	await engine.idle();
	// The repo's other product, 2.0.0, has no file this table installs, so the candidate is the newest.
	expect(row()).toMatchObject({ latest: "1.2.0-rc.1", status: "ready", prerelease: true });
	expect(loadState(t.paths).prerelease).toEqual({ tool: true });
	expect(asked.some((a) => a.url.endsWith("?per_page=10"))).toBe(true);

	engine.setPrerelease("tool", false);
	await engine.idle();
	expect(row()).toMatchObject({ latest: "1.1.0", status: "fresh", prerelease: false });
});

test("a switch changed during a check is checked again once the check is over", async () => {
	const { engine, row } = await setup();
	const p = engine.check();
	engine.setPrerelease("tool", true);
	await p;
	await engine.idle();
	expect(row()).toMatchObject({ latest: "1.2.0-rc.1", prerelease: true });
});

test("the release list is asked only when wanted, keeps what this table installs and is revalidated with its etag", async () => {
	let clock = Date.parse("2026-12-01T00:00:00Z");
	const { engine, asked } = await setup(() => new Date(clock));
	const lists = () => asked.filter((a) => a.url.includes("per_page")).length;
	expect(asked.some((a) => a.url.includes("per_page"))).toBe(false);
	const first = await engine.versions("tool");
	// No other product's release, no release from before the file was renamed, no draft.
	expect(first.versions.map((v) => [v.tag, v.prerelease])).toEqual([
		["v1.2.0-rc.1", true],
		["v1.1.0", false],
		["v1.0.0", false],
		["v0.9.5", false],
	]);
	expect(first.versions[0]).toEqual({
		tag: "v1.2.0-rc.1",
		version: "1.2.0-rc.1",
		publishedAt: "2026-11-09T00:00:00Z",
		prerelease: true,
	});
	// Opened again within five minutes, the pane asks nothing; five minutes on, or after a check, it asks with the etag.
	clock += 4 * 60_000;
	expect((await engine.versions("tool")).versions).toEqual(first.versions);
	expect(lists()).toBe(1);
	clock += 60_000;
	expect((await engine.versions("tool")).versions).toEqual(first.versions);
	expect(lists()).toBe(2);
	expect(asked.findLast((a) => a.url.includes("per_page"))?.etag).toBe(`"${START.map((x) => x.tag).join()}"`);
	await engine.check();
	const checked = lists();
	await engine.versions("tool");
	expect(lists()).toBe(checked + 1);
	// A token saved or removed may change what GitHub shows, so the kept list goes.
	expect(await engine.setToken(null)).toBe("ok");
	await engine.versions("tool");
	expect(lists()).toBe(checked + 2);
	expect(await engine.versions("cmd")).toEqual({ versions: [], problem: MESSAGES.noApp("cmd") });
});

test("going back to an older version skips the latest, and a newer release is offered when it comes out", async () => {
	const { engine, row } = await setup();
	expect(await engine.installVersion("tool", "v1.1.0")).toEqual({ started: false, reason: REASON_NOTHING });
	expect(row()?.status).toBe("fresh");

	expect(await engine.installVersion("tool", "v1.0.0")).toEqual({ started: true });
	await engine.idle();
	expect(row()).toMatchObject({ installed: "1.0.0", status: "done", held: false });
	expect(engine.snapshot().run.results[0]).toMatchObject({ from: "1.1.0", to: "1.0.0", result: "updated" });
	expect(loadState(t.paths)).toMatchObject({ skip: { tool: "1.1.0" }, hold: {} });
	expect(row()?.restorePoints.map((p) => p.version)).toEqual(["1.1.0"]);
	// The point keeps the app's settings, as an update's does.
	expect(readFileSync(join(backupDir(t.paths, "tool"), "1.1.0", "upkeep-config", "0", "settings"), "utf8")).toBe(
		"as 1.1.0 left it",
	);

	engine.dismissSummary();
	expect(row()).toMatchObject({ installed: "1.0.0", latest: "1.1.0", status: "held", skipped: "1.1.0", held: false });
	await engine.check();
	expect(row()).toMatchObject({ installed: "1.0.0", status: "held", skipped: "1.1.0" });

	// A newer release clears the skip and is offered.
	releases = [{ tag: "v1.3.0" }, ...releases];
	latestTag = "v1.3.0";
	await engine.check();
	expect(row()).toMatchObject({ latest: "1.3.0", status: "ready" });
	expect(row()?.skipped).toBeUndefined();
	expect(loadState(t.paths).skip).toEqual({});
});

test("going back and then forward to the latest leaves nothing that hides the next release", async () => {
	const { engine, row } = await setup();
	await engine.installVersion("tool", "v1.0.0");
	await engine.idle();
	engine.dismissSummary();
	expect(await engine.installVersion("tool", "v1.1.0")).toEqual({ started: true });
	await engine.idle();
	engine.dismissSummary();
	expect(row()).toMatchObject({ installed: "1.1.0", status: "fresh", held: false });
	releases = [{ tag: "v1.3.0" }, ...releases];
	latestTag = "v1.3.0";
	await engine.check();
	expect(row()).toMatchObject({ latest: "1.3.0", status: "ready" });
});

test("installing a newer version than the latest skips nothing", async () => {
	const { engine, row } = await setup();
	expect(await engine.installVersion("tool", "v1.2.0-rc.1")).toEqual({ started: true });
	await engine.idle();
	expect(row()).toMatchObject({ installed: "1.2.0-rc.1", status: "done", held: false });
	expect(loadState(t.paths)).toMatchObject({ skip: {}, hold: {} });
	engine.dismissSummary();
	expect(row()?.status).toBe("fresh");
});

test("a release this table cannot install is refused before anything runs", async () => {
	const { engine, row } = await setup();
	expect(await engine.installVersion("tool", "v0.8.0")).toEqual({
		started: false,
		reason: MESSAGES.noAssetMatches("tool-linux$"),
	});
	expect((await engine.installVersion("tool", "v0.0.1")).started).toBe(false);
	expect(row()?.status).toBe("fresh");
	expect(engine.snapshot().run.phase).toBe("idle");
});

test("a picked install refused by the run lock puts the row and its target back", async () => {
	const { engine, row } = await setup();
	releases = [{ tag: "v1.3.0" }, ...releases];
	latestTag = "v1.3.0";
	await engine.check();
	expect(row()?.status).toBe("ready");
	const proc = join(t.dir, "proc");
	mkdirSync(join(proc, "4242"));
	writeFileSync(join(proc, "4242/stat"), "4242 (bun) S 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 5555 0 0");
	expect(claimLock(t.paths, 4242, proc)).toBe(true);
	const refused = await engine.installVersion("tool", "v1.0.0");
	expect(refused.started).toBe(false);
	expect(row()).toMatchObject({ status: "ready", installed: "1.1.0", latest: "1.3.0" });
	// The lock goes; Install now takes the latest, not the version the refused press picked.
	releaseLock(t.paths, 4242);
	expect(await engine.install(["tool"])).toEqual({ started: true });
	await engine.idle();
	expect(row()).toMatchObject({ installed: "1.3.0", status: "done" });
});

test("a picked version that fails leaves the latest as the target once the summary is dismissed", async () => {
	const { engine, row } = await setup();
	releases = [{ tag: "v1.3.0" }, ...releases];
	latestTag = "v1.3.0";
	await engine.check();
	expect(await engine.installVersion("tool", "v0.9.5")).toEqual({ started: true });
	await engine.idle();
	expect(row()).toMatchObject({ status: "failed", installed: "1.1.0" });
	expect(loadState(t.paths).skip).toEqual({});
	engine.dismissSummary();
	expect(row()?.status).toBe("ready");
	expect(await engine.install(["tool"])).toEqual({ started: true });
	await engine.idle();
	expect(row()).toMatchObject({ installed: "1.3.0", status: "done" });
});

test("Stop now ends a picked install like any other: nothing is skipped and the latest is the target again", async () => {
	const { engine, row } = await setup();
	stall = true;
	engine.subscribe((e) => {
		if (e.type === "app" && e.app.key === "tool" && e.app.status === "working") {
			engine.stopNow();
		}
	});
	expect(await engine.installVersion("tool", "v1.0.0")).toEqual({ started: true });
	await engine.idle();
	expect(row()).toMatchObject({ status: "stopped", installed: "1.1.0" });
	expect(engine.snapshot().run.results.map((r) => [r.result, r.to])).toEqual([["stopped", "1.0.0"]]);
	expect(loadState(t.paths).skip).toEqual({});
	stall = false;
	engine.dismissSummary();
	expect(row()?.status).toBe("fresh");
	expect(await engine.install(["tool"])).toMatchObject({ started: false });
}, 15_000);

test("a list of only rolling tags falls back to the forge's latest release; one with no fitting release says why", async () => {
	const { engine, row } = await setup();
	listed = [{ tag: "nightly" }, { tag: "continuous" }];
	engine.setPrerelease("tool", true);
	await engine.idle();
	expect(row()).toMatchObject({ latest: "1.1.0", status: "fresh" });
	listed = [{ tag: "v3.0.0", file: "cli-linux" }];
	await engine.check(["tool"]);
	expect(row()).toMatchObject({ latest: "3.0.0", status: "problem", detail: MESSAGES.noAssetMatches("tool-linux$") });
});

test("skipping a release with no file for this machine rests the row until a newer one, and undoing it brings the problem back", async () => {
	const { engine, row } = await setup();
	const detail = MESSAGES.noAssetMatches("tool-linux$");
	engine.setPrerelease("tool", true);
	await engine.idle();
	listed = [{ tag: "v3.0.0", file: "cli-linux" }];
	await engine.check(["tool"]);
	expect(row()).toMatchObject({ latest: "3.0.0", status: "problem", detail });
	engine.setSkip("tool", "3.0.0");
	expect(row()).toMatchObject({ status: "held", skipped: "3.0.0", detail });
	await engine.check(["tool"]);
	expect(row()).toMatchObject({ status: "held", skipped: "3.0.0" });
	engine.setSkip("tool", null);
	expect(row()).toMatchObject({ status: "problem", detail });
	expect(row()?.skipped).toBeUndefined();
	// A newer release with the same trouble is news again.
	engine.setSkip("tool", "3.0.0");
	listed = [{ tag: "v3.1.0", file: "cli-linux" }];
	await engine.check(["tool"]);
	expect(row()).toMatchObject({ latest: "3.1.0", status: "problem" });
	expect(loadState(t.paths).skip).toEqual({});
});

test("skipping still works after another version was tried on the row and failed", async () => {
	const { engine, row } = await setup();
	engine.setPrerelease("tool", true);
	await engine.idle();
	listed = [{ tag: "v3.0.0", file: "cli-linux" }];
	await engine.check(["tool"]);
	expect(await engine.installVersion("tool", "v0.9.5")).toEqual({ started: true });
	await engine.idle();
	engine.dismissSummary();
	const failed = row()?.detail;
	expect(failed).not.toBe(MESSAGES.noAssetMatches("tool-linux$"));
	// A hold keeps the line that says the last try failed; the skip rests the row.
	engine.setHold("tool", true);
	expect(row()).toMatchObject({ status: "problem", held: true, detail: failed });
	engine.setHold("tool", false);
	engine.setSkip("tool", "3.0.0");
	expect(row()).toMatchObject({ status: "held", skipped: "3.0.0" });
});

test("a skip never hides an installed copy that cannot be read", async () => {
	const { engine, row } = await setup();
	script(join(t.paths.home, ".local/bin/tool"), "exit 1");
	await engine.check(["tool"]);
	expect(row()).toMatchObject({ installed: null, latest: "1.1.0", status: "problem" });
	engine.setSkip("tool", "1.1.0");
	expect(row()?.status).toBe("problem");
	await engine.check(["tool"]);
	expect(row()?.status).toBe("problem");
});

test("a skipped pre-release is cleared when Follow pre-releases goes off; a skipped release stays", async () => {
	const { engine } = await setup();
	engine.setPrerelease("tool", true);
	await engine.idle();
	engine.setSkip("tool", "1.2.0-rc.1");
	engine.setPrerelease("tool", false);
	await engine.idle();
	expect(loadState(t.paths).skip).toEqual({});
	engine.setSkip("tool", "1.3.0");
	engine.setPrerelease("tool", true);
	await engine.idle();
	engine.setPrerelease("tool", false);
	await engine.idle();
	expect(loadState(t.paths).skip).toEqual({ tool: "1.3.0" });
});

test("an update whose program reads 1.3 for the tag's 1.3.0 still rests fresh after the summary", async () => {
	const { engine, row } = await setup();
	releases = [{ tag: "v1.3.0", prints: "1.3" }, ...releases];
	latestTag = "v1.3.0";
	await engine.check();
	expect(await engine.install(["tool"])).toEqual({ started: true });
	await engine.idle();
	expect(row()).toMatchObject({ installed: "1.3", status: "done" });
	engine.dismissSummary();
	expect(row()?.status).toBe("fresh");
	expect(loadState(t.paths).skip).toEqual({});
});

test("a pick from the summary waits for the check a switch changed in the run was waiting for", async () => {
	const { engine, row } = await setup();
	expect(await engine.installVersion("tool", "v1.0.0")).toEqual({ started: true });
	engine.setPrerelease("tool", true);
	await engine.idle();
	expect(engine.snapshot().run.phase).toBe("summary");
	expect(await engine.installVersion("tool", "v1.1.0")).toEqual({ started: true });
	await engine.idle();
	expect(row()).toMatchObject({ installed: "1.1.0", status: "done", prerelease: true });
});

test("a Codeberg app lists its releases through versions and installs one", async () => {
	const { engine, row, asked } = await setup();
	const list = await engine.versions("cb");
	expect(list.versions.map((v) => v.tag)).toEqual(["v1.2.0-rc.1", "v1.1.0", "v1.0.0", "v0.9.5"]);
	expect(asked.some((a) => a.url === "https://codeberg.org/api/v1/repos/o/cb/releases?limit=10")).toBe(true);
	expect(await engine.installVersion("cb", "v1.0.0")).toEqual({ started: true });
	await engine.idle();
	expect(row("cb")).toMatchObject({ installed: "1.0.0", status: "done" });
});

test("a picked release whose file changed since it was first seen is refused until the hold is released", async () => {
	const { engine } = await setup();
	updateState(t.paths, (s) => {
		s.changed.tool = "v1.0.0";
	});
	expect(await engine.installVersion("tool", "v1.0.0")).toEqual({
		started: false,
		reason: MESSAGES.releaseChanged("v1.0.0"),
	});
	expect(engine.snapshot().run.phase).toBe("idle");
});

test("a pick between what is installed and the latest skips nothing, and the latest stays on offer", async () => {
	const { engine, row } = await setup();
	releases = [{ tag: "v1.3.0" }, ...releases];
	latestTag = "v1.3.0";
	await engine.check();
	expect(await engine.installVersion("tool", "v1.2.0-rc.1")).toEqual({ started: true });
	await engine.idle();
	expect(row()).toMatchObject({ installed: "1.2.0-rc.1", status: "done" });
	expect(loadState(t.paths).skip).toEqual({});
	engine.dismissSummary();
	expect(row()).toMatchObject({ installed: "1.2.0-rc.1", latest: "1.3.0", status: "ready" });
});

test("a pick pressed while a check runs waits for it, then installs", async () => {
	const { engine, row } = await setup();
	const p = engine.check();
	expect(engine.snapshot().run.phase).toBe("checking");
	expect(await engine.installVersion("tool", "v1.0.0")).toEqual({ started: true });
	await p;
	await engine.idle();
	expect(row()).toMatchObject({ installed: "1.0.0", status: "done" });
});

test("a pre-release followed by the switch waits like any release, and a version the person picks never waits", async () => {
	const { engine, row } = await setup(() => new Date("2026-11-10T00:00:00Z"));
	engine.setSettings({ waitDays: 3 });
	expect(engine.setPrerelease("tool", true)).toBe(true);
	await engine.idle();
	expect(row()).toMatchObject({ latest: "1.2.0-rc.1", status: "held", settles: "2026-11-12T00:00:00.000Z" });
	// Picking it from Other versions is the person's own choice: it installs at once.
	expect(await engine.installVersion("tool", "v1.2.0-rc.1")).toEqual({ started: true });
	await engine.idle();
	expect(row()).toMatchObject({ installed: "1.2.0-rc.1", status: "done", settles: undefined });
});

test("a repo whose name now answers with another repository holds its update until the person releases the hold", async () => {
	const { engine, row } = await setup();
	expect(loadState(t.paths).origin.tool).toEqual({ repo: "o/tool", name: "o/tool", id: 7, owner: 1 });
	repoId = 9;
	// Fresh: nothing on offer, so the repo is not asked again and nothing is held.
	await engine.check();
	expect(loadState(t.paths).swapped).toEqual({});
	engine.setPrerelease("tool", true);
	await engine.idle();
	const reason = MESSAGES.repoReplaced("github.com/o/tool");
	expect(row()).toMatchObject({ latest: "1.2.0-rc.1", status: "held", held: true, detail: reason });
	expect(await engine.installVersion("tool", "v1.0.0")).toEqual({ started: false, reason });
	// The newcomer repository's release notes are not shown for this app.
	expect(await engine.releaseNotes("tool")).toEqual({ releases: [], breaking: [], older: 0, more: false });
	// Held by the person as well: releasing that hold leaves the swap, which needs a press of its own.
	engine.setHold("tool", true);
	engine.setHold("tool", false);
	expect(loadState(t.paths).swapped).toEqual({ tool: "github.com/o/tool" });
	expect(row()).toMatchObject({ status: "held", held: true, detail: reason });
	// Releasing it takes the repository now under the name: the next check learns its id and offers the update.
	engine.setHold("tool", false);
	expect(loadState(t.paths).swapped).toEqual({});
	expect(row()).toMatchObject({ status: "ready", held: false });
	expect((await engine.releaseNotes("tool")).releases.length).toBeGreaterThan(0);
	await engine.check();
	expect(loadState(t.paths).origin.tool?.id).toBe(9);
	expect(row()).toMatchObject({ status: "ready" });
	// Removing the app forgets the repo it saw.
	updateState(t.paths, (st) => {
		st.swapped.tool = "github.com/o/tool";
	});
	expect((await engine.removeApp("tool")).ok).toBe(true);
	expect(loadState(t.paths)).toMatchObject({ origin: {}, swapped: {} });
});

test("the notes of every release skipped over come newest first, with the lines that read as breaking", async () => {
	const { engine, asked } = await setup();
	// Nothing newer: no release list is asked for.
	expect(await engine.releaseNotes("tool")).toEqual({ releases: [], breaking: [], older: 0, more: false });
	expect(asked.some((a) => a.url.includes("per_page"))).toBe(false);
	releases = [
		{ tag: "v1.3.0", notes: "## Breaking changes\n- The config file moved to ~/.config/tool/tool.toml.\n" },
		{ tag: "v1.2.0", notes: "- Migrate old settings by hand.\n- Faster start." },
		...START,
	];
	latestTag = "v1.3.0";
	await engine.check();
	// The check's own security look read the list: the pane takes it from there and asks nothing.
	const lists = asked.filter((a) => a.url.includes("per_page")).length;
	const span = await engine.releaseNotes("tool");
	expect(asked.filter((a) => a.url.includes("per_page")).length).toBe(lists);
	// The candidate is left out (the app follows stable releases), as is the repo's other product.
	expect(span.releases.map((r) => r.version)).toEqual(["1.3.0", "1.2.0"]);
	expect(span.releases[0]?.notes).toBe("## Breaking changes\n- The config file moved to ~/.config/tool/tool.toml.");
	expect(span.breaking).toEqual([
		{ version: "1.3.0", line: "The config file moved to ~/.config/tool/tool.toml." },
		{ version: "1.2.0", line: "Migrate old settings by hand." },
	]);
	expect(span).toMatchObject({ older: 0, more: false });
	// A list that holds none of them (the forge answered with nothing) shows nothing more than the latest's notes.
	// The next check reads the list again.
	listed = [];
	await engine.check();
	expect(await engine.releaseNotes("tool")).toEqual({ releases: [], breaking: [], older: 0, more: false });
});

test("the notes read every release, with or without a file for this machine", async () => {
	const { engine } = await setup();
	// 1.2.0 shipped no file this table installs, and the installed 1.1.0's file was renamed: both still count.
	releases = [
		{ tag: "v1.3.0", notes: "Faster." },
		{ tag: "v1.2.0", file: "cli-linux", notes: "- **Breaking:** the `--old` flag is gone." },
		{ tag: "v1.1.0", file: "Tool-x86_64" },
	];
	latestTag = "v1.3.0";
	await engine.check();
	const span = await engine.releaseNotes("tool");
	expect(span.releases.map((r) => r.version)).toEqual(["1.3.0", "1.2.0"]);
	expect(span.breaking).toEqual([{ version: "1.2.0", line: "Breaking: the --old flag is gone." }]);
	// The list reaches the installed version, so nothing is said about older ones.
	expect(span).toMatchObject({ older: 0, more: false });
	// A command app whose latest version has no notes (npm) answers with no span and no problem.
	expect(await engine.releaseNotes("cmd")).toEqual({ releases: [], breaking: [], older: 0, more: false });
	expect(await engine.releaseNotes("nope")).toMatchObject({ problem: MESSAGES.noApp("nope") });
});

test("a command app with no release list reads its newest release's notes, and the reader reads them too", async () => {
	const { engine } = await setup(
		undefined,
		`
[apps.gcmd]
name = "Gcmd"
kind = "command"
check = ["~/.local/bin/gcmd", "--version"]
latest = "github:o/tool"
update = ["true"]
`,
	);

	script(join(t.paths.home, ".local/bin/gcmd"), 'echo "gcmd 1.1.0"');
	releases = [{ tag: "v1.3.0", notes: "- The --old flag was removed.\n- Faster start." }, ...START];
	latestTag = "v1.3.0";
	await engine.check();
	// No list to walk: the span is the one release the check saw, notes and all.
	const span = await engine.releaseNotes("gcmd");
	expect(span.releases.map((r) => [r.version, r.notes])).toEqual([
		["1.3.0", "- The --old flag was removed.\n- Faster start."],
	]);
	expect(span).toMatchObject({ older: 0, more: false });
	modelContent = JSON.stringify({
		items: [{ quote: "The --old flag was removed.", why: "Scripts using it stop working." }],
	});
	engine.setSettings({ notesReader: true, notesReaderAddress: "http://127.0.0.1:9/v1", notesReaderModel: "m" });
	expect(await engine.notesAdvice("gcmd", "en")).toMatchObject({
		read: 1,
		items: [{ version: "1.3.0", quote: "The --old flag was removed." }],
	});
	expect(modelCalls[0]?.body).toContain("Gcmd, updating from 1.1.0 to 1.3.0.");
});

test("a first ask that fails after Ask again started leaves Ask again's answer kept", async () => {
	const { engine } = await setup();
	releases = [{ tag: "v1.3.0", notes: "- The --old flag was removed." }, ...START];
	latestTag = "v1.3.0";
	await engine.check();
	engine.setSettings({ notesReader: true, notesReaderAddress: "http://127.0.0.1:9/v1", notesReaderModel: "m" });
	let release = () => {};

	modelHold = new Promise((r) => {
		release = r;
	});

	/** Until the fake server has seen n requests. */
	const sent = async (n: number) => {
		while (modelCalls.length < n) {
			// oxlint-disable-next-line no-await-in-loop -- polls until the fake server holds the request
			await Bun.sleep(1);
		}
	};

	// The first ask gets an answer that is not JSON; Ask again, sent while it runs, gets a good one.
	modelContent = "not json";
	const first = engine.notesAdvice("tool", "en");
	await sent(1);
	modelContent = JSON.stringify({ items: [{ quote: "The --old flag was removed.", why: "Scripts stop." }] });
	const again = engine.notesAdvice("tool", "en", true);
	await sent(2);
	release();
	expect(await first).toBeNull();
	expect(await again).toMatchObject({ items: [{ quote: "The --old flag was removed." }] });
	// The next open is answered from memory: the failed first ask did not drop Ask again's answer.
	expect(await engine.notesAdvice("tool", "en")).toMatchObject({ items: [{ quote: "The --old flag was removed." }] });
	expect(modelCalls).toHaveLength(2);
});

test("the notes reader asks its model only when switched on, once per update and model, and never for an app with no notes", async () => {
	let clock = Date.parse("2026-12-01T10:00:00Z");
	const { engine, asked } = await setup(() => new Date(clock));
	releases = [{ tag: "v1.3.0", notes: "- The --old flag was removed.\n- Faster start." }, ...START];
	latestTag = "v1.3.0";
	await engine.check();
	modelContent = JSON.stringify({
		items: [{ quote: "The --old flag was removed.", why: "Scripts using it stop working." }],
	});
	// Off by default: nothing is sent.
	expect(await engine.notesAdvice("tool", "en")).toBeNull();
	expect(modelCalls).toEqual([]);
	engine.setSettings({ notesReader: true, notesReaderAddress: "http://127.0.0.1:9/v1", notesReaderModel: "m" });
	// The pane asks for the notes first; the reader reuses that span instead of asking the forge again.
	await engine.releaseNotes("tool");
	const lists = asked.filter((a) => a.url.includes("per_page")).length;
	const advice = await engine.notesAdvice("tool", "de");
	expect(advice).toEqual({
		model: "m",
		at: "2026-12-01T10:00:00.000Z",
		read: 1,
		of: 1,
		items: [{ version: "1.3.0", quote: "The --old flag was removed.", why: "Scripts using it stop working." }],
	});
	expect(asked.filter((a) => a.url.includes("per_page")).length).toBe(lists);
	expect(modelCalls.map((c) => c.url)).toEqual(["http://127.0.0.1:9/v1/chat/completions"]);
	// The reasons come in the window's language, named as the language names itself.
	expect(modelCalls[0]?.body).toContain("in Deutsch.");
	// The model is told which app the notes are for and between which versions.
	expect(modelCalls[0]?.body).toContain("Tool, updating from 1.1.0 to 1.3.0.");
	expect(modelCalls[0]?.auth).toBeNull();
	// A second open is answered from memory, with the time the model answered, not the time it was shown again.
	clock += 5 * 60_000;
	expect(await engine.notesAdvice("tool", "de")).toEqual(advice);
	expect(modelCalls).toHaveLength(1);
	// A command app has no notes, so nothing is sent; nor for a code the window does not know an app for.
	expect(await engine.notesAdvice("cmd", "en")).toBeNull();
	expect(await engine.notesAdvice("nope", "en")).toBeNull();
	expect(modelCalls).toHaveLength(1);
	// Ask again asks anew, so its answer carries the new time.
	expect(await engine.notesAdvice("tool", "de", true)).toMatchObject({ at: "2026-12-01T10:05:00.000Z" });
	expect(modelCalls).toHaveLength(2);
	// A kept key goes as a bearer token, and a new key asks again; a meta event tells open windows the key changed.
	const metas: Array<string> = [];
	engine.subscribe((e) => {
		if (e.type === "meta") {
			metas.push(e.type);
		}
	});
	expect(engine.setModelKey("sk-test")).toBe(true);
	expect(metas).toHaveLength(1);
	expect(await engine.readerState()).toEqual({ keyKept: true, where: "computer", host: "127.0.0.1:9" });
	await engine.notesAdvice("tool", "de");
	expect(modelCalls.map((c) => c.auth)).toEqual([null, null, "Bearer sk-test"]);
	expect(engine.setModelKey("two words")).toBe(false);
	expect(metas).toHaveLength(1);
	// A refused key changes nothing, so the kept answer still stands.
	await engine.notesAdvice("tool", "de");
	expect(modelCalls).toHaveLength(3);
	expect(engine.setModelKey(null)).toBe(true);
	expect(metas).toHaveLength(2);
	expect((await engine.readerState()).keyKept).toBe(false);
	// An answer that flags nothing is an answer: kept like any other, so the next open does not ask again.
	modelContent = '{"items": []}';
	engine.setSettings({ notesReaderModel: "other" });
	expect(await engine.notesAdvice("tool", "de")).toMatchObject({ model: "other", items: [] });
	expect(await engine.notesAdvice("tool", "de")).toMatchObject({ items: [] });
	expect(modelCalls).toHaveLength(4);
	// No usable answer is not kept: the next open asks again.
	modelContent = "no list here";
	engine.setSettings({ notesReaderModel: "third" });
	expect(await engine.notesAdvice("tool", "de")).toBeNull();
	const once = modelCalls.length;
	expect(await engine.notesAdvice("tool", "de")).toBeNull();
	expect(modelCalls.length).toBeGreaterThan(once);
	engine.setSettings({ notesReaderModel: "other" });
	// The kept answer for "other" stands; Ask again drops it and asks the model anew.
	const kept = modelCalls.length;
	expect(await engine.notesAdvice("tool", "de")).toMatchObject({ items: [] });
	expect(modelCalls).toHaveLength(kept);
	await engine.notesAdvice("tool", "de", true);
	expect(modelCalls.length).toBeGreaterThan(kept);
	// Test lists the server's models with the kept key.
	modelContent = "";
	expect(await engine.modelTest("http://127.0.0.1:9/v1")).toEqual({ ok: true, models: [] });
	expect(await engine.modelTest("http://user:pw@127.0.0.1:9/v1")).toEqual({ ok: false, problem: "key" });
	// Switched off again: nothing is sent, even with an answer in memory.
	const beforeOff = modelCalls.length;
	engine.setSettings({ notesReader: false });
	expect(await engine.notesAdvice("tool", "de")).toBeNull();
	expect(modelCalls).toHaveLength(beforeOff);
	// Off keeps the address and model, so on again is one click; the same address saved again keeps the model too.
	expect(engine.snapshot().settings.notesReaderModel).toBe("other");
	engine.setSettings({ notesReaderAddress: " http://127.0.0.1:9/v1 " });
	expect(engine.snapshot().settings.notesReaderModel).toBe("other");
	// A new or cleared address clears the model, which named something on the old server.
	engine.setSettings({ notesReaderAddress: "" });
	expect(engine.snapshot().settings.notesReaderModel).toBe("");
	engine.setSettings({ notesReaderAddress: "https://llm.example.com/v1", notesReaderModel: "kept" });
	expect(engine.snapshot().settings.notesReaderModel).toBe("kept");
});

test("the notes reader reads the span again when the pre-release switch changes the releases it covers", async () => {
	const { engine } = await setup();
	releases = [
		{ tag: "v1.3.0", notes: "- Faster start." },
		{ tag: "v1.2.0-rc.1", prerelease: true, notes: "- The --old flag was removed." },
		...START.filter((r) => r.tag !== "v1.2.0-rc.1"),
	];
	latestTag = "v1.3.0";
	await engine.check();
	modelContent = '{"items": [{"quote": "Faster start.", "why": "Nothing to do."}]}';
	engine.setSettings({ notesReader: true, notesReaderAddress: "http://127.0.0.1:9/v1", notesReaderModel: "m" });
	await engine.releaseNotes("tool");
	await engine.notesAdvice("tool", "en");
	expect(modelCalls).toHaveLength(1);
	expect(modelCalls[0]?.body).not.toContain("--old");
	// Same installed and latest versions, but the candidate now counts: the kept span and answer are not reused.
	expect(engine.setPrerelease("tool", true)).toBe(true);
	await engine.idle();
	expect(engine.snapshot().apps.find((a) => a.key === "tool")?.latest).toBe("1.3.0");
	await engine.notesAdvice("tool", "en");
	expect(modelCalls).toHaveLength(2);
	expect(modelCalls[1]?.body).toContain("--old");
	// A table changed under the same key (here by hand; removed and added again or imported alike) reads again too.
	const file = join(t.paths.config, "apps.toml");
	writeFileSync(file, readFileSync(file, "utf8").replace('name = "Tool"', 'name = "Tool CLI"'));
	await engine.check();
	await engine.notesAdvice("tool", "en");
	expect(modelCalls).toHaveLength(3);
});
