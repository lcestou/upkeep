import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { main } from "../cli";
import { createEngine } from "../engine/engine";
import type { Engine, EngineDeps } from "../engine/engine";
import { createExtras } from "../engine/extras/extras";
import { updateExtras } from "../engine/extras/state";
import { updateState } from "../engine/store";
import { recordingRun, script, strictRun, tempHome } from "../engine/testkit";
import type { AppState, EngineEvent } from "../shared/types";
import { startFollow } from "./follow";

let t: ReturnType<typeof tempHome>;
let stops: Array<() => void> = [];

/** The version the fake GitHub offers of borg. */
let offered = "1.4.2";

/** While set, a question to the fake GitHub waits for it: a check that takes long. */
let hold: Promise<void> | null = null;

/** How many questions the fake GitHub got. */
let asked = 0;

/** An app's table; from makes it follow another program, at that program's own place. */
const table = (key: string, from = key) => `
[apps.${key}]
name = "${key}"
kind = "file"
repo = "o/${from}"
asset = '^${from}$'
dest = "~/.local/bin/${from}"
`;

/** What another Upkeep process would be given: the same temp home, and answers from no network. */
function deps(skewMs = 0): EngineDeps {
	const { run } = recordingRun(t.paths, (argv) =>
		["gh", "flatpak", "snap", "apt-cache", "journalctl", "busctl"].includes(argv[0] ?? "")
			? { code: 127, stdout: "", stderr: "", timedOut: false }
			: undefined,
	);

	return {
		paths: t.paths,
		seedManifest: join(t.dir, "seed.toml"),
		fetch: async (url) => {
			asked++;
			await hold;
			const key = /repos\/o\/(\w+)\/releases\/latest$/.exec(url)?.[1];
			const version = key === "borg" ? offered : "1.0.0";
			const file = new TextEncoder().encode(`#!/bin/bash\necho "borg ${offered}"\n`);

			if (url === "https://dl.test/borg") {
				return new Response(file);
			}

			return key
				? Response.json({
						tag_name: version,
						assets: [{ name: key, browser_download_url: `https://dl.test/${key}`, size: file.length, digest: null }],
					})
				: new Response("", { status: 404 });
		},
		run,
		now: () => new Date(Date.now() + skewMs),
		procRoot: join(t.dir, "proc"),
	};
}

/** Runs the command line on the same home, as a person would in a terminal beside the open window. */
async function terminal(...argv: Array<string>): Promise<void> {
	expect(await main(argv, deps(), () => {})).toBe(0);
}

/** The open window's engine, checked once and following the disk, with every event since and how often it looked. */
async function open(waitMs = 40, skewMs = 0) {
	const engine = createEngine(deps(skewMs));
	await engine.check();
	const events: Array<EngineEvent> = [];
	const seen = { looks: 0 };
	stops.push(
		engine.subscribe((e) => events.push(e)),
		startFollow(
			t.paths,
			engine,
			() => {
				seen.looks++;

				return engine.follow();
			},
			waitMs,
		).stop,
	);
	// The check's own writes are looked at once before a test begins.
	await Bun.sleep(waitMs + 160);
	events.length = 0;
	seen.looks = 0;

	return { engine, events, seen };
}

const row = (engine: Engine, key: string): AppState | undefined => engine.snapshot().apps.find((a) => a.key === key);

/** Waits up to 4 s for cond, and says whether it came. */
async function soon(cond: () => boolean): Promise<boolean> {
	const end = Date.now() + 4000;

	while (!cond() && Date.now() < end) {
		// oxlint-disable-next-line no-await-in-loop -- a wait between two looks
		await Bun.sleep(20);
	}

	return cond();
}

beforeEach(() => {
	t = tempHome("follow");
	offered = "1.4.2";
	hold = null;
	mkdirSync(join(t.dir, "proc"));
	writeFileSync(join(t.dir, "seed.toml"), table("borg") + table("bat"));
	script(join(t.paths.home, ".local/bin/borg"), 'echo "borg 1.4.1"');
	script(join(t.paths.home, ".local/bin/bat"), 'echo "bat 1.0.0"');
	script(join(t.paths.home, ".local/bin/fd"), 'echo "fd 0.9.0"');
});

afterEach(() => {
	for (const stop of stops) {
		stop();
	}

	stops = [];
	t.cleanup();
});

test("a hold and a pause set in a terminal show in the open window, and so does their end", async () => {
	const { engine } = await open();
	expect(row(engine, "borg")?.status).toBe("ready");
	await terminal("hold", "borg", "on");
	expect(await soon(() => row(engine, "borg")?.status === "held")).toBe(true);
	await terminal("hold", "borg", "off");
	expect(await soon(() => row(engine, "borg")?.status === "ready")).toBe(true);
	await terminal("pause", "borg", "3");
	expect(await soon(() => row(engine, "borg")?.status === "held")).toBe(true);
	await terminal("pause", "borg", "off");
	expect(await soon(() => row(engine, "borg")?.status === "ready")).toBe(true);
});

test("an import in a terminal brings its settings and its list to the open window", async () => {
	const { engine, events } = await open();
	const file = join(t.dir, "setup.json");
	updateState(t.paths, (s) => (s.settings.keepBackups = 4));
	await terminal("export", file);
	updateState(t.paths, (s) => (s.settings.keepBackups = 2));
	const doc = JSON.parse(readFileSync(file, "utf8"));
	writeFileSync(file, JSON.stringify({ ...doc, apps: table("borg") + table("fd") }));
	await terminal("import", file, "--yes");
	const told = () => events.findLast((e) => e.type === "meta");
	expect(await soon(() => told()?.settings.keepBackups === 4)).toBe(true);
	expect(await soon(() => row(engine, "fd")?.status === "ready" && row(engine, "bat") === undefined)).toBe(true);
	expect(row(engine, "fd")).toMatchObject({ installed: "0.9.0", latest: "1.0.0" });
});

test("an install and a restore in a terminal show in the open window with the version now in, and History follows", async () => {
	const { engine, events } = await open();
	await terminal("install", "borg");
	expect(await soon(() => row(engine, "borg")?.installed === "1.4.2")).toBe(true);
	expect(row(engine, "borg")?.status).toBe("fresh");
	expect(events.some((e) => e.type === "history")).toBe(true);
	await terminal("restore", "borg");
	expect(await soon(() => row(engine, "borg")?.installed === "1.4.1")).toBe(true);
});

test("an app added and one removed in a terminal come and go in the open window, and nothing is installed", async () => {
	const { engine, events } = await open();
	const other = createEngine(deps());
	await other.check();
	await other.addApps([
		{ key: "fd", name: "fd", kind: "file", repo: "o/fd", asset: "^fd$", dest: "~/.local/bin/fd", auto: true },
	]);
	expect(await soon(() => row(engine, "fd")?.status === "ready")).toBe(true);
	await terminal("remove", "bat");
	expect(await soon(() => row(engine, "bat") === undefined)).toBe(true);
	expect(row(engine, "fd")).toMatchObject({ status: "ready", installed: "0.9.0" });
	expect(events.some((e) => e.type === "run" && e.run.phase === "installing")).toBe(false);
});

test("a newer release a check in a terminal found can be installed from the open window", async () => {
	const { engine } = await open();
	offered = "1.4.3";
	await terminal("check");
	expect(await soon(() => row(engine, "borg")?.latest === "1.4.3")).toBe(true);
	expect(await soon(() => engine.phase() === "idle")).toBe(true);
	await engine.install(["borg"]);
	expect(await soon(() => row(engine, "borg")?.installed === "1.4.3")).toBe(true);
});

test("what this Upkeep writes itself is one quiet look: no row, no check, and no further look", async () => {
	const { engine, events, seen } = await open();
	engine.setHold("bat", true);
	await engine.check();
	events.length = 0;
	seen.looks = 0;
	await Bun.sleep(700);
	expect(seen.looks).toBeLessThanOrEqual(1);
	expect(events.filter((e) => e.type !== "meta")).toEqual([]);
	await engine.install(["borg"]);
	expect(await soon(() => engine.phase() === "summary")).toBe(true);
	await Bun.sleep(300);
	// One for the run's own row, none for reading it back.
	expect(events.filter((e) => e.type === "history")).toHaveLength(1);
});

test("a burst of changes is one look", async () => {
	const { engine, seen } = await open(250);

	for (let i = 1; i <= 20; i++) {
		updateState(t.paths, (s) => (s.settings.keepBackups = i));
	}

	updateState(t.paths, (s) => (s.hold = { borg: true }));
	expect(await soon(() => row(engine, "borg")?.status === "held")).toBe(true);
	await Bun.sleep(500);
	expect(seen.looks).toBe(1);
});

test("an app taken off the list during an update keeps its row until the update is over", async () => {
	const { engine, seen } = await open();
	let go = () => {};

	hold = new Promise((resolve) => {
		go = resolve;
	});

	asked = 0;
	await engine.install(["borg"]);
	expect(await soon(() => asked > 0)).toBe(true);
	seen.looks = 0;
	writeFileSync(join(t.paths.config, "apps.toml"), table("borg"));
	expect(await soon(() => seen.looks > 0)).toBe(true);
	await Bun.sleep(100);
	expect(row(engine, "bat")).toBeDefined();
	hold = null;
	go();
	expect(await soon(() => engine.phase() === "summary")).toBe(true);
	engine.dismissSummary();
	expect(await soon(() => row(engine, "bat") === undefined)).toBe(true);
	expect(row(engine, "borg")?.installed).toBe("1.4.2");
});

test("a list or a state file cut short changes nothing, and the whole one after it counts", async () => {
	const { engine, events, seen } = await open();
	const list = join(t.paths.config, "apps.toml");
	const state = join(t.paths.state, "state.json");
	await terminal("hold", "borg", "on");
	expect(await soon(() => row(engine, "borg")?.status === "held")).toBe(true);

	for (const [file, text] of [
		[state, '{"hold": {'],
		[list, '[apps.borg]\nname = "bo'],
	] as const) {
		const whole = readFileSync(file, "utf8");
		seen.looks = 0;
		events.length = 0;
		writeFileSync(file, text);
		// oxlint-disable-next-line no-await-in-loop -- one file at a time
		expect(await soon(() => seen.looks > 0)).toBe(true);
		// oxlint-disable-next-line no-await-in-loop -- one file at a time
		await Bun.sleep(100);
		expect(events).toEqual([]);
		expect(engine.snapshot().apps.map((a) => a.status)).toEqual(["held", "fresh"]);
		writeFileSync(file, whole);
	}

	rmSync(list);
	await Bun.sleep(200);
	expect(engine.snapshot().apps).toHaveLength(2);
});

test("a folder that cannot be watched stops nothing: the others are still followed", async () => {
	mkdirSync(dirname(t.paths.cache), { recursive: true });
	writeFileSync(t.paths.cache, "a file where the folder should be");
	let looks = 0;
	const engine = { subscribe: () => () => {} };
	stops.push(
		startFollow(
			t.paths,
			engine,
			async () => {
				looks++;

				throw new Error("a look that fails is only logged");
			},
			20,
		).stop,
	);
	updateState(t.paths, (s) => (s.hold = { borg: true }));
	expect(await soon(() => looks === 1)).toBe(true);
	updateState(t.paths, (s) => (s.hold = {}));
	expect(await soon(() => looks === 2)).toBe(true);
});

test("the extras another process set are taken in once, and a damaged file leaves them as they are", () => {
	const never = strictRun(() => undefined);
	const extras = createExtras({ ...deps(), run: never.run });
	let told = 0;
	stops.push(extras.subscribe(() => told++));
	updateExtras(t.paths, { cleanup: true });
	extras.follow();
	expect(extras.snapshot().settings.cleanup).toBe(true);
	expect(told).toBeGreaterThan(0);
	told = 0;
	extras.follow();
	expect(told).toBe(0);
	const file = join(t.paths.state, "extras.json");
	writeFileSync(file, '{"clean');
	extras.follow();
	expect(extras.snapshot().settings.cleanup).toBe(true);
	expect(readFileSync(file, "utf8")).toBe('{"clean');
});

test("a look refused because a run has the rows is made again when that run ends, with nothing written since", async () => {
	const engine = createEngine(deps());
	let looks = 0;
	let tell: (e: EngineEvent) => void = () => {};

	stops.push(
		startFollow(
			t.paths,
			{
				subscribe: (listener) => {
					tell = listener;

					return () => {};
				},
			},
			async () => ++looks > 1,
			20,
		).stop,
	);
	const { run } = engine.snapshot();
	updateState(t.paths, (s) => (s.hold = { borg: true }));
	expect(await soon(() => looks === 1)).toBe(true);
	await Bun.sleep(80);
	tell({ type: "run", run: { ...run, phase: "installing" } });
	await Bun.sleep(80);
	expect(looks).toBe(1);
	tell({ type: "run", run: { ...run, phase: "summary" } });
	await Bun.sleep(80);
	expect(looks).toBe(1);
	tell({ type: "run", run: { ...run, phase: "idle" } });
	expect(await soon(() => looks === 2)).toBe(true);
});

test("a table changed while a summary is up is not used before its app is checked again", async () => {
	const { engine, seen } = await open();
	await engine.install(["borg"]);
	expect(await soon(() => engine.phase() === "summary")).toBe(true);
	await Bun.sleep(200);
	seen.looks = 0;
	// bat's table now follows fd: the release found for bat must never go where fd is.
	writeFileSync(join(t.paths.config, "apps.toml"), table("borg") + table("bat", "fd"));
	expect(await soon(() => seen.looks > 0)).toBe(true);
	await Bun.sleep(100);
	expect(engine.snapshot().apps.find((a) => a.key === "bat")?.dest).toBe("~/.local/bin/bat");
	engine.dismissSummary();
	expect(await soon(() => row(engine, "bat")?.installed === "0.9.0")).toBe(true);
	expect(row(engine, "bat")).toMatchObject({ status: "ready", dest: "~/.local/bin/fd" });
});

test("a restore made in a terminal while a summary is up shows once the summary is dismissed", async () => {
	const { engine } = await open();
	await engine.install(["borg"]);
	expect(await soon(() => engine.phase() === "summary")).toBe(true);
	await terminal("restore", "borg");
	await Bun.sleep(200);
	engine.dismissSummary();
	expect(await soon(() => row(engine, "borg")?.installed === "1.4.1")).toBe(true);
});

test("an interrupted update that a terminal finished is no longer said on its row", async () => {
	const dest = join(t.paths.home, ".local/bin/borg");
	mkdirSync(t.paths.state, { recursive: true });
	writeFileSync(join(t.paths.state, "inflight.json"), JSON.stringify({ key: "borg", dest, files: [dest] }));
	const { engine } = await open();
	expect(row(engine, "borg")?.status).toBe("problem");
	await terminal("install", "borg");
	expect(await soon(() => row(engine, "borg")?.installed === "1.4.2")).toBe(true);
	expect(row(engine, "borg")?.status).toBe("fresh");
});

test("an install in a terminal is seen after the clock was set back", async () => {
	// This engine's own row is an hour ahead of the terminal's.
	const { engine } = await open(400, 3_600_000);
	await engine.install(["borg"]);
	expect(await soon(() => engine.phase() === "summary")).toBe(true);
	engine.dismissSummary();
	await Bun.sleep(900);
	await terminal("restore", "borg");
	expect(await soon(() => row(engine, "borg")?.installed === "1.4.1")).toBe(true);
});

test("a second look during the check a first one asked for leaves that check known as asked for", async () => {
	const engine = createEngine(deps());
	const follow = startFollow(t.paths, engine, () => engine.follow(), 30);
	stops.push(follow.stop);
	await engine.check();
	await Bun.sleep(200);
	const ends: Array<boolean> = [];
	let go = () => {};

	hold = new Promise((resolve) => {
		go = resolve;
	});

	writeFileSync(join(t.paths.config, "apps.toml"), table("borg") + table("bat") + table("fd"));
	expect(await soon(() => engine.phase() === "checking")).toBe(true);
	stops.push(engine.subscribe((e) => e.type === "run" && e.run.phase === "idle" && ends.push(follow.looking())));
	updateState(t.paths, (s) => (s.hold = { bat: true }));
	await Bun.sleep(150);
	hold = null;
	go();
	expect(await soon(() => ends.length > 0)).toBe(true);
	expect(ends[0]).toBe(true);
	expect(await soon(() => !follow.looking())).toBe(true);
});
