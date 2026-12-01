import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createEngine } from "../engine/engine";
import type { EngineDeps } from "../engine/engine";
import { createExtras } from "../engine/extras/extras";
import { recordingRun, tempHome } from "../engine/testkit";
import type { BrowserAccessView, ExtrasSettings, RequestHandlers, Requests } from "../shared/types";
import { upkeepRequests } from "./requests";
import type { Desktop } from "./requests";
import { browserRequests, REQUEST_PLACE } from "./web-handlers";

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("web-handlers");
});

afterEach(() => t.cleanup());

const VIEW: BrowserAccessView = {
	on: true,
	port: 8753,
	listen: "local",
	address: null,
	status: "listening",
	link: "http://127.0.0.1:8753/?token=x",
	browsers: 1,
};

/** The window's requests over a real engine on an empty home, with a desktop and hooks that note every call. */
function setup() {
	writeFileSync(join(t.dir, "seed.toml"), "");
	const { run } = recordingRun(t.paths, () => ({ code: 127, stdout: "", stderr: "", timedOut: false }));

	const deps: EngineDeps = {
		paths: t.paths,
		seedManifest: join(t.dir, "seed.toml"),
		fetch: async () => new Response("", { status: 404 }),
		run,
		now: () => new Date("2026-11-29T08:00:00Z"),
		procRoot: join(t.dir, "proc"),
	};

	const engine = createEngine(deps);
	const did: Array<string> = [];
	const extras = createExtras({ paths: t.paths, run, now: deps.now });

	const hooks = {
		onSettings: () => void did.push("settings applied"),
		applyEntries: () => void did.push("entries"),
		chrome: () => ({
			own: true,
			side: "right" as const,
			order: ["close" as const],
			maximized: false,
			rounded: true,
			gpuAtStart: false,
		}),
		windowOp: (op: string) => void did.push(`window ${op}`),
		unticked: () => ["held-by-hand"],
		setUnticked: (keys: Array<string>) => void did.push(`unticked ${keys.join(",")}`),
		languages: () => ["de_DE.UTF-8"],
		extras: {
			...extras,
			setSettings: (patch: Partial<ExtrasSettings>) => (
				did.push(`extras ${JSON.stringify(patch)}`),
				extras.setSettings(patch)
			),
			answerSnapshot: (go: boolean) => (did.push(`snapshot answer ${go}`), { ok: false }),
		},
		env: {},
		self: {
			snapshot: () => ({ phase: "ready" as const, from: "0.1.0", version: "0.2.0" }),
			prepare: async () => void did.push("self prepare"),
			restart: async () => void did.push("self restart"),
			dismiss: () => void did.push("self dismiss"),
		},
		whenDone: {
			snapshot: () => ({
				choice: "nothing" as const,
				can: { suspend: true, poweroff: true },
				countdown: null,
				cancelled: null,
			}),
			choose: (c: string) => (did.push(`then ${c}`), true),
			cancel: () => false,
		},
		uninstall: (purge: boolean) => (did.push(`uninstall ${purge}`), { ok: true }),
		browser: {
			view: () => VIEW,
			set: () => (did.push("browser set"), VIEW),
			newLink: () => (did.push("browser new link"), VIEW),
		},
	};

	const desktop: Array<Desktop> = [];

	const r = browserRequests(
		(d) => {
			desktop.push(d);

			return upkeepRequests(engine, deps, hooks, d);
		},
		() => "ID=test\n",
	);

	return { r, did, engine, desktop };
}

test("what changes how Upkeep runs on the PC is refused and never reaches the main process", async () => {
	const { r, did } = setup();
	expect(await r.pickFile({})).toEqual({ path: null });
	expect(await r.exportSetup({})).toEqual({ ok: false });
	expect(await r.importSetup({})).toEqual({ ok: false });
	expect(await r.openTool({ what: "update-manager" })).toEqual({ ok: false });
	expect(await r.window({ op: "close" })).toEqual({ ok: false });
	expect(await r.copy({ text: "x" })).toEqual({ ok: false });
	expect(await r.selfUpdate({})).toEqual({ ok: false });
	expect(await r.selfRestart({})).toEqual({ ok: false });
	expect(await r.uninstall({ purge: true })).toEqual({
		ok: false,
		problem: "Uninstall Upkeep from its window on the PC.",
	});
	expect(await r.setBrowserAccess({ listen: "network" })).toEqual({ ...VIEW, link: null });
	expect(await r.newBrowserLink({})).toEqual({ ...VIEW, link: null });
	const only = "Only Upkeep's window on the PC can do this.";
	expect(await r.setMenu({ key: "x", menu: true })).toEqual({ ok: false, detail: only });
	expect(
		await r.addApps({ specs: [{ key: "evil", name: "Evil", kind: "file", repo: "a/b", dest: "~/.zshrc" }] }),
	).toEqual({
		added: [],
		problems: [{ key: "evil", detail: only }],
	});
	expect(did).toEqual([]);
});

test("a browser sees no link and no window frame, and a web link comes back for it to open", async () => {
	const { r, did, desktop } = setup();
	expect(await r.browserAccess({})).toEqual({ ...VIEW, link: null });
	expect(await r.chrome({})).toEqual({
		own: false,
		side: "right",
		order: [],
		maximized: false,
		rounded: false,
		gpuAtStart: false,
	});
	const page = await r.open({ what: "changelog" });
	expect(page.ok).toBe(true);
	expect(page.url?.startsWith("https://")).toBe(true);
	expect(await r.open({ what: "manifest" })).toEqual({ ok: false });
	expect(await r.open({ what: "log" })).toEqual({ ok: false });
	// The PC's desktop opens nothing, shows no dialog, starts nothing.
	const d = desktop[0];
	expect(d?.openPath("/x")).toBe(false);
	expect(await d?.pickFolder("/")).toEqual([]);
	expect(() => d?.spawnDetached(["mintupdate"])).toThrow();
	d?.clipboardWriteText("x");
	expect(d?.osRelease()).toBe("ID=test\n");
	expect(did).toEqual([]);
});

test("a browser's settings keep only what a browser may change", async () => {
	const { r, did, engine } = setup();
	const after = await r.setSettings({ checkAtLogin: true, frame: "system", waitDays: 3, upkeepCommand: true });
	expect(after.waitDays).toBe(3);
	expect(after.checkAtLogin).toBe(false);
	expect(after.frame).toBe("own");
	expect(engine.snapshot().settings.upkeepCommand).toBe(false);
	await r.setExtras({ systemInstall: true, snapshotBeforeSystem: true, cleanup: true });
	expect(did).toEqual(["settings applied", 'extras {"cleanup":true}']);
});

test("the update work goes through: a check, when done and the snapshot answer", async () => {
	const { r, did } = setup();
	expect(await r.check({})).toEqual({ started: true });
	expect(await r.whenDone({})).toMatchObject({ choice: "nothing" });
	await r.setWhenDone({ choice: "poweroff" });
	expect(await r.systemSnapshotAnswer({ go: true })).toEqual({ ok: false });
	expect(await r.restartApp({ key: "nope" })).toMatchObject({ ok: false });
	expect(did).toContain("snapshot answer true");
});

test("every request a browser may not make as the window does is answered by the browser's own handler", async () => {
	const called: Array<string> = [];

	// SAFETY: every handler only records its name and answers a placeholder; the test reads only which were called.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one placeholder answer cannot match every request's own response type
	const base = Object.fromEntries(
		Object.keys(REQUEST_PLACE).map((name) => [name, () => (called.push(name), { ok: true, link: "x", url: "x" })]),
	) as unknown as RequestHandlers;

	const r = browserRequests(
		() => base,
		() => "",
	);

	const isRequestName = (name: string): name is keyof Requests => Object.hasOwn(REQUEST_PLACE, name);

	const pcOnly = Object.keys(REQUEST_PLACE)
		.filter(isRequestName)
		.filter((n) => REQUEST_PLACE[n] === "pc");

	expect(pcOnly.length).toBe(15);
	// allSettled: a refusal that reads its params (Add app names each spec) may throw on the empty placeholder.
	// SAFETY: the placeholder handlers ignore their params.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each handler takes its own params, and one empty object stands in for all
	await Promise.allSettled(pcOnly.map(async (name) => (r[name] as (p: Record<string, never>) => void)({})));
	expect(called.filter((c) => pcOnly.some((n) => n === c))).toEqual([]);
});
