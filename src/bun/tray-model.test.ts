import { expect, test } from "bun:test";
import type { AppState, EngineEvent, RunState, Snapshot, WhenDoneState } from "../shared/types";
import { appState } from "../engine/testkit";
import {
	afterEvent,
	createSettleWatch,
	failedNotice,
	noticeBody,
	readyFingerprint,
	readyNotice,
	runNotices,
	trayIcon,
	trayMenu,
	trayTitle,
	updatedNotice,
	webhookBody,
} from "./tray-model";

const idle: RunState = {
	id: null,
	phase: "idle",
	index: 0,
	total: 0,
	currentKey: null,
	stopping: false,
	results: [],
	retry: false,
};

function snap(ready: number, run: RunState = idle): Snapshot {
	const apps = Array.from({ length: ready + 2 }, (_, i) =>
		appState({ key: `app${i}`, name: `App ${i}`, latest: `1.${i}`, status: i < ready ? "ready" : "fresh" }),
	);

	return {
		apps,
		run,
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
		rate: null,
		checkedAt: null,
		version: "0.1.0",
	};
}

test("menu without updates has no install item", () => {
	expect(trayMenu(snap(0)).map((i) => (i.type === "normal" ? i.label : "-"))).toEqual([
		"Open Upkeep",
		"Check now",
		"-",
		"Quit",
	]);
});

test("menu with updates offers them by count", () => {
	expect(trayMenu(snap(3)).map((i) => (i.type === "normal" ? i.label : "-"))).toEqual([
		"Open Upkeep",
		"Check now",
		"Install 3 ready",
		"-",
		"Quit",
	]);
});

test("during a run the menu cannot start another and quitting waits", () => {
	const labels = trayMenu(snap(3, { ...idle, phase: "installing" })).map((i) => (i.type === "normal" ? i.label : "-"));
	expect(labels).toEqual(["Open Upkeep", "Check now", "-", "When done: Nothing"]);
});

test("during a run Quit grows into the when-done choices, with only the power actions logind allows", () => {
	const state: WhenDoneState = {
		choice: "poweroff",
		can: { suspend: false, poweroff: true },
		countdown: null,
		cancelled: null,
	};

	const menu = trayMenu(snap(3, { ...idle, phase: "installing" }), undefined, "en", undefined, state).at(-1);
	expect(menu).toEqual({
		type: "normal",
		label: "When done: Shut down",
		submenu: [
			{ type: "normal", label: "Nothing", action: "then-nothing", checked: false },
			{ type: "normal", label: "Quit Upkeep", action: "then-quit", checked: false },
			{ type: "normal", label: "Shut down", action: "then-poweroff", checked: true },
		],
	});

	const de = trayMenu(snap(3, { ...idle, phase: "installing" }), undefined, "de", undefined, {
		...state,
		can: { suspend: true, poweroff: true },
		choice: "suspend",
	}).at(-1);

	expect(
		de?.type === "normal" && "submenu" in de ? de.submenu.map((i) => (i.type === "normal" ? i.label : "-")) : [],
	).toEqual(["Nichts", "Upkeep beenden", "Bereitschaft", "Herunterfahren"]);
});

test("a countdown after the run adds its Cancel, and the menu offers Quit again", () => {
	const state: WhenDoneState = {
		choice: "nothing",
		can: { suspend: true, poweroff: true },
		countdown: { action: "suspend", at: 0 },
		cancelled: null,
	};

	const labels = (s: WhenDoneState) =>
		trayMenu(snap(0, { ...idle, phase: "summary" }), undefined, "en", undefined, s).map((i) =>
			i.type === "normal" ? i.label : "-",
		);

	expect(labels(state)).toEqual(["Open Upkeep", "Check now", "Cancel suspend", "-", "Quit"]);
	expect(labels({ ...state, countdown: { action: "poweroff", at: 0 } })).toContain("Cancel shut down");
});

test("during a check the menu offers no install, because the engine would refuse it", () => {
	const labels = trayMenu(snap(3, { ...idle, phase: "checking" })).map((i) => (i.type === "normal" ? i.label : "-"));
	expect(labels).toEqual(["Open Upkeep", "Check now", "-", "Quit"]);
});

test("icon names", () => {
	expect(trayIcon(snap(0))).toBe("idle");
	expect(trayIcon(snap(1))).toBe("count-1");
	expect(trayIcon(snap(9))).toBe("count-9");
	expect(trayIcon(snap(10))).toBe("count-9plus");
	expect(trayIcon(snap(4, { ...idle, phase: "installing" }))).toBe("working");

	const failed: RunState = {
		...idle,
		phase: "summary",
		results: [{ key: "a", name: "A", from: "1", to: "2", result: "failed", ms: 1 }],
	};

	expect(trayIcon(snap(0, failed))).toBe("failed");

	// An app the person stopped is not a failure.
	const stopped: RunState = {
		...failed,
		results: [{ ...failed.results[0], key: "a", name: "A", from: "1", to: "2", result: "stopped", ms: 1 }],
	};

	expect(trayIcon(snap(0, stopped))).toBe("idle");
});

test("titles and notices read as sentences", () => {
	expect(trayTitle(snap(0))).toBe("Upkeep");
	expect(trayTitle(snap(1))).toBe("Upkeep, 1 update ready");
	expect(trayTitle(snap(7))).toBe("Upkeep, 7 updates ready");
	expect(readyNotice(["fd"])).toBe("1 update ready: fd");
	expect(readyNotice(["fd"], "en", "metered")).toBe(
		"1 update ready: fd\nAutomatic updates wait for an unmetered connection.",
	);
	expect(readyNotice(["fd"], "de", "battery")).toBe(
		"1 Aktualisierung bereit: fd\nAutomatische Aktualisierungen warten auf Netzstrom.",
	);
	expect(readyNotice(["fd", "Zen Browser", "Cursor", "wrangler"])).toBe(
		"4 updates ready: fd, Zen Browser, Cursor, wrangler",
	);
	expect(readyNotice(["a", "b", "c", "d", "e", "f", "g"])).toBe("7 updates ready: a, b, c, d and 3 more");
	expect(updatedNotice(["omp", "headroom"])).toBe("Updated omp, headroom");
	expect(failedNotice("wrangler")).toBe("wrangler failed to update. Open Upkeep for the log.");
});

test("the fingerprint changes when the ready set or a version changes, and only then", () => {
	const a = snap(2);
	const b = snap(2);
	expect(readyFingerprint(a)).toBe(readyFingerprint(b));
	expect(readyFingerprint(a)).toBe("app0@1.0,app1@1.1");
	// The same set held back for a reason is a new notice; nothing ready stays nothing, whatever the wait.
	expect(readyFingerprint(a, "metered")).toBe("app0@1.0,app1@1.1;wait=metered");
	expect(readyFingerprint(snap(0), "battery")).toBe("");
	b.apps[1]!.latest = "9.9";
	expect(readyFingerprint(a)).not.toBe(readyFingerprint(b));
	expect(readyFingerprint(snap(0))).toBe("");
});

test("the menu and the icon's title speak the language given", () => {
	const labels = trayMenu(snap(2), undefined, "es").flatMap((i) => (i.type === "normal" ? [i.label] : []));
	expect(labels).toEqual(["Abrir Upkeep", "Buscar ahora", "Instalar 2 listas", "Salir"]);
	expect(trayTitle(snap(2), "ru")).toBe("Upkeep, 2 обновления готовы");
	expect(trayTitle(snap(1), "en")).toBe("Upkeep, 1 update ready");
});

test("after a run, notices say what updated and each failure, and nothing for an app the person stopped", () => {
	expect(
		runNotices([
			{ name: "A", result: "updated" },
			{ name: "B", result: "failed" },
			{ name: "C", result: "stopped" },
		]),
	).toEqual([updatedNotice(["A"]), failedNotice("B")]);
	expect(runNotices([{ name: "C", result: "stopped" }])).toEqual([]);
});

test("the settle watch fires once when a waiting row turns Ready, and owes the notice to idle when it is quiet", () => {
	const watch = createSettleWatch();
	const row = (over: Partial<AppState>) => appState({ key: "zen", status: "held", ...over });
	const waiting = row({ settles: "2026-11-27T00:00:00.000Z" });
	expect(watch.row(row({ status: "ready" }), false)).toBe(false);
	expect(watch.row(waiting, false)).toBe(false);
	expect(watch.row(row({ status: "ready" }), false)).toBe(true);
	expect(watch.row(row({ status: "ready" }), false)).toBe(false);
	expect(watch.idle()).toBe(false);
	// During a run or its summary: nothing now, one notice when Upkeep is idle again.
	watch.row(waiting, true);
	expect(watch.row(row({ status: "ready" }), true)).toBe(false);
	expect(watch.idle()).toBe(true);
	expect(watch.idle()).toBe(false);
	// A pause that ends is a release that was waiting too.
	watch.row(row({ paused: "2026-12-09T00:00:00.000Z" }), false);
	expect(watch.row(row({ status: "ready" }), false)).toBe(true);
	// A waiting row that went to a check, not Ready, is forgotten.
	watch.row(waiting, false);
	expect(watch.row(row({ status: "checking" }), false)).toBe(false);
	expect(watch.row(row({ status: "ready" }), false)).toBe(false);
});

test("a ready notice's body names the ready apps with their versions and the counts", () => {
	// app9 is in apps.toml with no row yet: it counts in apps and as unchecked, as status counts it.
	const body = webhookBody("ready", snap(1), "1 update ready: App 0", "box", [{ key: "app0" }, { key: "app9" }]);
	expect(body).toEqual({
		title: "Upkeep",
		message: "1 update ready: App 0",
		event: "ready",
		host: "box",
		version: "0.1.0",
		counts: { apps: 4, upToDate: 2, ready: 1, manual: 0, held: 0, failing: 0, unchecked: 1 },
		apps: [{ key: "app0", name: "App 0", installed: null, latest: "1.0" }],
	});
});

test("a ready notice with a security fix marks the app and asks for high priority", () => {
	const s = snap(1);
	const fix = { ids: [] };
	const withFix = { ...s, apps: s.apps.map((a) => (a.status === "ready" ? { ...a, security: fix } : a)) };
	const body = webhookBody("ready", withFix, "1 update ready: App 0", "box", []);
	expect(body.priority).toBe("high");
	expect(body.apps[0]?.security).toEqual(fix);
	expect(webhookBody("ready", s, "x", "box", [])).not.toHaveProperty("priority");
});

test("a run notice's body carries each result, with its detail only where there is one", () => {
	const run: RunState = {
		...idle,
		phase: "summary",
		results: [
			{ key: "a", name: "A", from: "1", to: "2", result: "updated", ms: 0 },
			{ key: "b", name: "B", from: "1", to: null, result: "failed", detail: "404", ms: 0 },
		],
	};

	expect(webhookBody("run", snap(0, run), "Updated A", "box", []).apps).toEqual([
		{ key: "a", name: "A", from: "1", to: "2", result: "updated" },
		{ key: "b", name: "B", from: "1", to: null, result: "failed", detail: "404" },
	]);
});

test("the tray's Install counts only the apps it would install: the unticked ones stay out, and the icon still counts all", () => {
	const install = (unticked: ReadonlySet<string>) =>
		trayMenu(snap(3), undefined, "en", undefined, undefined, unticked).find(
			(i) => "action" in i && i.action === "install",
		);

	expect(install(new Set(["app0"]))).toMatchObject({ label: "Install 2 ready" });
	expect(install(new Set(["app0", "app1", "app2"]))).toBeUndefined();
	expect(trayIcon(snap(3))).toBe("count-3");
});

test("an unticked app that stops being ready leaves the list; ready again or being checked, it stays", () => {
	const away: ReadonlySet<string> = new Set(["fd", "zen"]);

	const ev = (key: string, status: AppState["status"]): EngineEvent => ({
		type: "app",
		app: appState({ key, status }),
	});

	expect([...afterEvent(away, ev("fd", "fresh"))]).toEqual(["zen"]);
	expect(afterEvent(away, ev("fd", "checking"))).toBe(away);
	expect(afterEvent(away, ev("fd", "ready"))).toBe(away);
	expect(afterEvent(away, ev("other", "fresh"))).toBe(away);
	expect(afterEvent(away, { type: "log", line: { at: "", key: "fd", text: "" } })).toBe(away);
});

test("a removed app leaves the unticked list, so one added back under its key comes in ticked", () => {
	const away: ReadonlySet<string> = new Set(["fd", "zen"]);
	expect([...afterEvent(away, { type: "removed", key: "fd" })]).toEqual(["zen"]);
	expect(afterEvent(away, { type: "removed", key: "other" })).toBe(away);
});

test("a notice shows an app's name as written, never as a link or bold text of its own", () => {
	const text = updatedNotice(['<a href="http://evil.example">Files</a>', "Q&A"]);
	expect(noticeBody(text)).toBe('Updated &lt;a href="http://evil.example"&gt;Files&lt;/a&gt;, Q&amp;A');
});
