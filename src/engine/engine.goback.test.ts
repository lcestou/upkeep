import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HistoryRow } from "../shared/types";
import { createEngine, REASON_BUSY, REASON_CHECKING } from "./engine";
import type { FetchLike } from "./github";
import { appendHistory, readHistory } from "./store";
import { recordingRun, script, tempHome } from "./testkit";

// tool: a release app with a list; cmd: a command app whose restore argv sets any version; plain: a command app
// with no restore argv, so it has no way back.
const MANIFEST = `
[apps.tool]
name = "Tool"
kind = "file"
repo = "o/tool"
asset = 'tool-linux$'
dest = "~/.local/bin/tool"

[apps.cmd]
name = "Cmd"
kind = "command"
check = ["~/.local/bin/cmd", "--version"]
latest = "npm:cmd-pkg"
update = ["true"]
restore = ["~/.local/bin/cmd-set", "{version}"]

[apps.plain]
name = "Plain"
kind = "command"
check = ["~/.local/bin/plain", "--version"]
latest = "npm:plain-pkg"
update = ["true"]
`;

/** The tags o/tool has; v0.5.0 is not among them. */
const TAGS = ["v1.1.0", "v1.0.0"];

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("engine-goback");
	mkdirSync(join(t.dir, "proc"));
});

afterEach(() => t.cleanup());

/** The program a release ships: a script that prints the release's version. */
const program = (tag: string) => new TextEncoder().encode(`#!/bin/sh\necho "tool ${tag.slice(1)}"\n`);

/** A release body in GitHub's shape, its one file served from dl.test. */
const body = (tag: string) => ({
	tag_name: tag,
	prerelease: false,
	draft: false,
	html_url: `https://github.com/o/tool/releases/tag/${tag}`,
	published_at: "2026-11-09T00:00:00Z",
	body: "",
	assets: [
		{
			name: "tool-linux",
			browser_download_url: `https://dl.test/${tag}/tool-linux`,
			size: program(tag).length,
			digest: null,
		},
	],
});

/** One history row of a run, oldest first as appendHistory writes them. */
const row = (runId: string, key: string, from: string | null, to: string): HistoryRow => ({
	runId,
	at: "2026-11-20T00:00:00.000Z",
	key,
	name: key,
	from,
	to,
	result: "updated",
	ms: 0,
	stages: {},
});

/**
 * The engine over a temp home with tool 1.1.0, cmd 2.0.0 and plain 3.0.0 installed, checked once. Run r1 took tool
 * from 1.0.0, cmd from 1.5.0 and plain from 2.9.0, and changed an app since removed; run r2 later took cmd on again.
 * cmdExtra adds lines to cmd's table.
 */
async function setup(cmdExtra = "") {
	writeFileSync(join(t.dir, "seed.toml"), MANIFEST.replace('"{version}"]\n', `"{version}"]\n${cmdExtra}`));
	const bin = join(t.paths.home, ".local/bin");
	script(join(bin, "tool"), 'echo "tool 1.1.0"');
	script(join(bin, "cmd"), 'echo "cmd 2.0.0"');
	script(join(bin, "cmd-set"), `printf '#!/bin/sh\\necho "cmd %s"\\n' "$1" > "${join(bin, "cmd")}"`);
	script(join(bin, "plain"), 'echo "plain 3.0.0"');
	appendHistory(t.paths, [
		row("r1", "tool", "1.0.0", "1.1.0"),
		row("r1", "cmd", "1.5.0", "1.8.0"),
		row("r1", "plain", "2.9.0", "3.0.0"),
		row("r1", "gone", "1.0", "2.0"),
		row("r2", "cmd", "1.8.0", "2.0.0"),
	]);

	const fetch: FetchLike = async (url) => {
		if (url === "https://api.github.com/repos/o/tool") {
			return Response.json({ id: 7, full_name: "o/tool", owner: { id: 1 } });
		}

		if (url.includes("registry.npmjs.org")) {
			return Response.json({ version: url.includes("plain") ? "3.0.0" : "2.0.0" });
		}

		const dl = /^https:\/\/dl\.test\/([^/]+)\/tool-linux$/.exec(url);

		if (dl?.[1] && TAGS.includes(dl[1])) {
			return new Response(program(dl[1]));
		}

		const api = "https://api.github.com/repos/o/tool/releases";

		if (url === `${api}?per_page=10`) {
			return Response.json(TAGS.map(body));
		}

		const tag = url === `${api}/latest` ? "v1.1.0" : url.startsWith(`${api}/tags/`) ? url.slice(api.length + 6) : "";

		return TAGS.includes(tag) ? Response.json(body(tag)) : new Response("{}", { status: 404 });
	};

	const { run } = recordingRun(t.paths, (argv) =>
		["gh", "flatpak", "snap", "apt-cache"].includes(argv[0] ?? "")
			? { code: 127, stdout: "", stderr: "", timedOut: false }
			: undefined,
	);

	const engine = createEngine({
		paths: t.paths,
		seedManifest: join(t.dir, "seed.toml"),
		fetch,
		run,
		now: () => new Date(),
		procRoot: join(t.dir, "proc"),
		retryMs: 1,
		pollMs: 10,
		version: "9.9.9",
		freeBytes: () => 1e12,
	});

	await engine.check();
	const installed = (key: string) => engine.snapshot().apps.find((a) => a.key === key)?.installed;

	return { engine, installed };
}

test("the plan puts back each app's version from before the run, by the best way it has", async () => {
	const { engine } = await setup();
	const plan = await engine.goBackPlan("r1");
	const by = new Map(plan.apps.map((a) => [a.key, a]));
	// cmd changed again in r2, so it goes back past both runs, to 1.5.0.
	expect(by.get("cmd")).toMatchObject({ from: "2.0.0", to: "1.5.0", route: "command", settingsStay: true });
	expect(by.get("tool")).toMatchObject({
		from: "1.1.0",
		to: "1.0.0",
		route: "download",
		tag: "v1.0.0",
		settingsStay: true,
	});
	expect(by.get("plain")).toMatchObject({ to: "2.9.0", route: "none", why: "noWay" });
	expect(by.get("gone")).toMatchObject({ route: "none", why: "gone" });
	// Planning changes nothing.
	expect(readHistory(t.paths, 100)).toHaveLength(5);
});

test("a release whose tag the forge no longer has cannot go back, and says why", async () => {
	const { engine } = await setup();
	appendHistory(t.paths, [row("r3", "tool", "0.5.0", "1.1.0")]);
	const tool = (await engine.goBackPlan("r3")).apps.find((a) => a.key === "tool");
	expect(tool).toMatchObject({ to: "0.5.0", route: "none", why: "notListed" });
	expect(tool?.detail).toBeTruthy();
});

test("an app already at its version before the run is left out", async () => {
	const { engine } = await setup();
	expect((await engine.goBackPlan("r2")).apps.map((a) => a.key)).toEqual(["cmd"]);
	expect((await engine.goBackPlan("nope")).apps).toEqual([]);
});

test("go back restores the command app by its argv and downloads the release app in one run", async () => {
	const { engine, installed } = await setup();
	const r = await engine.goBack("r1", ["tool", "cmd", "plain", "gone"]);
	// plain and gone have no way back: ticked anyway (a plan that changed since the window asked), each is named.
	expect(r).toEqual({
		started: true,
		problems: [
			{ key: "plain", detail: "No restore point 2.9.0." },
			{ key: "gone", detail: "No app gone." },
		],
	});
	await engine.idle();
	expect(installed("cmd")).toBe("1.5.0");
	expect(installed("tool")).toBe("1.0.0");
	expect(installed("plain")).toBe("3.0.0");
	// History records it as usual: a restore row for cmd, and the run's row for tool, each undoable in turn.
	const rows = readHistory(t.paths, 2);
	expect(rows.map((x) => [x.key, x.from, x.to, x.result])).toEqual([
		["tool", "1.1.0", "1.0.0", "updated"],
		["cmd", "2.0.0", "1.5.0", "restored"],
	]);
	// The version cmd had is kept as a restore point, filled with its argv, so going back is undone the same way.
	expect(
		engine
			.snapshot()
			.apps.find((a) => a.key === "cmd")
			?.restorePoints.map((p) => p.version),
	).toContain("2.0.0");
	expect(readFileSync(join(t.paths.home, ".local/bin/cmd"), "utf8")).toContain("cmd 1.5.0");
});

test("only the ticked apps go back, and nothing runs during a run", async () => {
	const { engine, installed } = await setup();
	expect(await engine.goBack("r1", ["cmd"])).toEqual({ started: false, problems: [] });
	expect(installed("cmd")).toBe("1.5.0");
	expect(installed("tool")).toBe("1.1.0");

	appendHistory(t.paths, [row("r3", "tool", "1.0.0", "1.1.0")]);
	const busy = engine.goBack("r3", ["tool"]);
	expect(await busy).toMatchObject({ started: true });
	expect(await engine.goBack("r1", ["cmd"])).toEqual({ started: false, reason: REASON_BUSY, problems: [] });
	await engine.idle();
});

test("a command app that keeps settings goes back while it runs, and its settings stay as they are", async () => {
	const conf = join(t.paths.home, ".config/cmd");
	mkdirSync(conf, { recursive: true });
	writeFileSync(join(conf, "cfg"), "today");
	const { engine, installed } = await setup('keep_with_restore = ["~/.config/cmd"]\nprocess = "cmd"\n');
	mkdirSync(join(t.dir, "proc", "4242"));
	writeFileSync(join(t.dir, "proc", "4242", "comm"), "cmd\n");
	expect((await engine.goBackPlan("r1")).apps.find((a) => a.key === "cmd")).toMatchObject({ settingsStay: true });
	expect(await engine.goBack("r1", ["cmd"])).toEqual({ started: false, problems: [] });
	expect(installed("cmd")).toBe("1.5.0");
	expect(readFileSync(join(conf, "cfg"), "utf8")).toBe("today");
});

test("go back waits while a check runs", async () => {
	const { engine } = await setup();
	const checking = engine.check();
	expect(await engine.goBack("r1", ["cmd"])).toEqual({ started: false, reason: REASON_CHECKING, problems: [] });
	await checking;
});
