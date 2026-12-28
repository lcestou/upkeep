import type { LanguageCode } from "../shared/languages";
import type {
	AppState,
	EngineEvent,
	RunResult,
	SelfState,
	Snapshot,
	SystemState,
	WhenDone,
	WhenDoneState,
} from "../shared/types";
import { countsOf } from "../engine/status";
import type { NoticeApp, NoticeBody } from "../engine/webhook";
import { count, TRAY_TEXT } from "./tray-text";
import { WHEN_DONE } from "./when-done";

export type TrayAction = "open" | "check" | "install" | "quit" | `then-${WhenDone}` | "cancel-power";

export type TrayItem =
	| { type: "normal"; label: string; action: TrayAction; checked?: boolean }
	| { type: "normal"; label: string; submenu: Array<TrayItem> }
	| { type: "divider" };

/** The tray's when-done choices, in the window's order; suspend and power-off only where logind allows them. */
function whenDoneMenu(state: WhenDoneState, code: LanguageCode): TrayItem {
	const t = TRAY_TEXT[code];

	const label = {
		nothing: t.thenNothing,
		quit: t.thenQuit,
		suspend: t.thenSuspend,
		poweroff: t.thenPowerOff,
	} satisfies Record<WhenDone, string>;

	const choices = WHEN_DONE.filter((c) => (c !== "suspend" && c !== "poweroff") || state.can[c]);

	return {
		type: "normal",
		// The current choice is in the menu's own name: not every panel draws a check mark.
		label: `${t.whenDone}: ${label[state.choice]}`,
		submenu: choices.map((c) => ({
			type: "normal",
			label: label[c],
			action: `then-${c}`,
			checked: c === state.choice,
		})),
	};
}

/**
 * The unticked list after one engine event: an app that stops being ready (installed by the schedule, or by hand
 * elsewhere) leaves it, so its next release is ticked like any newly ready app, as an open window would tick it. A
 * removed app leaves it too, so one added back under the same key comes in ticked. A row being checked keeps its
 * place. Returns the same set when nothing changed.
 */
export function afterEvent(unticked: ReadonlySet<string>, event: EngineEvent): ReadonlySet<string> {
	const key = event.type === "removed" ? event.key : event.type === "app" ? event.app.key : null;

	if (key === null || !unticked.has(key)) {
		return unticked;
	}

	if (event.type === "app" && (event.app.status === "ready" || event.app.status === "checking")) {
		return unticked;
	}

	return new Set([...unticked].filter((k) => k !== key));
}

/** Names of the apps an Install press would update right now, in list order. */
export function readyNames(snapshot: Snapshot): Array<string> {
	return snapshot.apps.filter((app) => app.status === "ready").map((app) => app.name);
}

/**
 * The tray menu, top to bottom, in the language shown. Install appears only when something it would install is ready,
 * and counts those: the ready apps minus `unticked`, the ones the person left unticked in the window, which the
 * tray's Install leaves out. The icon and its title still count every ready app.
 */
export function trayMenu(
	snapshot: Snapshot,
	system?: SystemState,
	code: LanguageCode = "en",
	self?: SelfState,
	whenDone?: WhenDoneState,
	unticked: ReadonlySet<string> = new Set(),
): Array<TrayItem> {
	const t = TRAY_TEXT[code];
	const ready = snapshot.apps.filter((app) => app.status === "ready" && !unticked.has(app.key)).length;
	const installing = snapshot.run.phase === "installing";
	// During a check the engine would refuse an install, and the ready count is in flux.
	const busy = installing || snapshot.run.phase === "checking";

	const items: Array<TrayItem> = [
		{ type: "normal", label: t.open, action: "open" },
		{ type: "normal", label: t.check, action: "check" },
	];

	if (ready > 0 && !busy) {
		items.push({ type: "normal", label: count(ready, t.installReady, code), action: "install" });
	}

	// System updates are listed, never counted in the icon: they arrive almost daily and would drown the app count.
	if (system && system.mode === "show" && system.rows.length > 0) {
		items.push({ type: "normal", label: `${t.systemUpdates}: ${system.rows.length}`, action: "open" });
	}

	// Upkeep's own update is named, never counted: it opens the window, where the row is.
	if (self && (self.phase === "available" || self.phase === "ready")) {
		items.push({ type: "normal", label: selfNotice(self.version, code), action: "open" });
	}

	const countdown = whenDone?.countdown;

	if (countdown) {
		items.push({
			type: "normal",
			label: countdown.action === "suspend" ? t.cancelSuspend : t.cancelPowerOff,
			action: "cancel-power",
		});
	}

	items.push({ type: "divider" });

	// During a run Quit waits for its end, as one of the when-done choices; a quit in the middle would cut an app off.
	if (installing) {
		items.push(
			whenDoneMenu(
				whenDone ?? { choice: "nothing", can: { suspend: false, poweroff: false }, countdown: null, cancelled: null },
				code,
			),
		);
	} else {
		items.push({ type: "normal", label: t.quit, action: "quit" });
	}

	return items;
}

/**
 * Which tray picture to show. The count is drawn into the icon because an AppIndicator title is
 * the accessible name on Linux and is not painted beside the icon.
 */
export function trayIcon(snapshot: Snapshot): string {
	if (snapshot.run.phase === "installing") {
		return "working";
	}

	// A stopped app is not a failure: the run ended on the person's press.
	if (snapshot.run.phase === "summary" && snapshot.run.results.some(failedResult)) {
		return "failed";
	}

	const ready = readyNames(snapshot).length;

	if (ready === 0) {
		return "idle";
	}

	return ready > 9 ? "count-9plus" : `count-${ready}`;
}

/** The text a screen reader gets for the tray icon, in the language shown. */
export function trayTitle(snapshot: Snapshot, code: LanguageCode = "en"): string {
	const ready = readyNames(snapshot).length;

	if (ready === 0) {
		return "Upkeep";
	}

	return count(ready, TRAY_TEXT[code].titleReady, code);
}

/** "a, b, c, d and 3 more". Four names is what fits a notification's second line. */
export function nameList(names: Array<string>, code: LanguageCode = "en"): string {
	if (names.length <= 4) {
		return names.join(", ");
	}

	return `${names.slice(0, 4).join(", ")} ${count(names.length - 4, TRAY_TEXT[code].more, code)}`;
}

/**
 * The notification text for a ready set; the count takes the language's plural form ("1 update", "3 updates"). When
 * the automatic apps wait, a second line says what for, so a ready notice for them does not read as a failure.
 */
export function readyNotice(names: Array<string>, code: LanguageCode = "en", wait?: "metered" | "battery"): string {
	const t = TRAY_TEXT[code];
	const head = [count(names.length, t.readyCount, code), t.ready].filter(Boolean).join(" ");
	const why = wait === "metered" ? t.waitsMetered : wait === "battery" ? t.waitsBattery : "";

	return [`${head}: ${nameList(names, code)}`, why].filter(Boolean).join("\n");
}

/** The notification text after an install, naming at most four apps. */
export function updatedNotice(names: Array<string>, code: LanguageCode = "en"): string {
	return `${TRAY_TEXT[code].updated} ${nameList(names, code)}`;
}

/** "Upkeep 0.1.1 is ready": the tray line and the notification for a new version of Upkeep itself. */
export function selfNotice(version: string, code: LanguageCode = "en"): string {
	return TRAY_TEXT[code].selfReady.replace("{version}", version);
}

/** The notification text for one failed app; it points at the log, which holds the cause. */
export function failedNotice(name: string, code: LanguageCode = "en"): string {
	return TRAY_TEXT[code].failed.replace("{name}", name);
}

/**
 * A notification's text for the desktop, which reads its body as markup, so a name shows as written. Only for the
 * body; the tray's lines and a sent notice are plain text.
 */
export const noticeBody = (text: string): string =>
	text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** A result that counts as a failure for the tray and the notices: neither updated nor stopped by the person. */
const failedResult = (r: Pick<RunResult, "result">) => r.result !== "updated" && r.result !== "stopped";

/**
 * The notifications for a finished run with no window to read it: one for the updated apps, one per failure. A
 * stopped app gets none: it was the person's own press.
 */
export function runNotices(
	results: Array<Pick<RunResult, "name" | "result">>,
	code: LanguageCode = "en",
): Array<string> {
	const updated = results.flatMap((r) => (r.result === "updated" ? [r.name] : []));

	return [
		...(updated.length > 0 ? [updatedNotice(updated, code)] : []),
		...results.flatMap((r) => (failedResult(r) ? [failedNotice(r.name, code)] : [])),
	];
}

/** Identifies a ready set, so the same set is announced once and not after every check. */
export function readyFingerprint(snapshot: Snapshot, wait?: "metered" | "battery"): string {
	const ready = snapshot.apps
		.filter((app) => app.status === "ready")
		.map((app) => `${app.key}@${app.latest ?? ""}`)
		.toSorted()
		.join(",");

	// The same set waiting for a reason is a new notice, so a second metered login still says why.
	return ready && wait ? `${ready};wait=${wait}` : ready;
}

/** What createSettleWatch hands index.ts: one call per row event, one when Upkeep is idle again. */
export type SettleWatch = { row(app: AppState, quiet: boolean): boolean; idle(): boolean };

/**
 * Watches row events for a release that was waiting (it had settles or paused) and is Ready now, which the engine's own timer
 * does without a check, so the ready notice can go out then as after a check. row answers true when the notice is due
 * now: quiet is true while a run, its summary or a held check is showing, and the notice then waits for idle(), called
 * once when Upkeep is idle again, which answers whether one is owed. A row that stops waiting any other way (held, a
 * check under way) is just forgotten.
 */
export function createSettleWatch(): SettleWatch {
	const waiting = new Set<string>();
	let owed = false;

	return {
		row(app, quiet) {
			if (app.settles || app.paused) {
				waiting.add(app.key);

				return false;
			}

			if (!waiting.delete(app.key) || app.status !== "ready") {
				return false;
			}

			if (!quiet) {
				return true;
			}

			owed = true;

			return false;
		},
		idle() {
			const was = owed;
			owed = false;

			return was;
		},
	};
}

/**
 * The JSON a notice address gets: title and message for a person (the desktop notice's own text, in the window's
 * language), then the same facts for a program. For "ready" the apps are the ready ones with their versions; for
 * "run" they are the run's results. listed is every app in apps.toml, so the counts match `upkeep status`. ntfy reads
 * title and message through its template query (docs/window.md).
 */
export function webhookBody(
	event: "ready" | "run",
	snapshot: Snapshot,
	message: string,
	host: string,
	listed: Array<{ key: string }>,
): NoticeBody {
	const apps = event === "ready" ? snapshot.apps.filter((a) => a.status === "ready").map(readyApp) : null;

	const body: NoticeBody = {
		title: "Upkeep",
		message,
		event,
		host,
		version: snapshot.version,
		// The same counts `upkeep status` prints: ready is what Install takes (as apps lists), manual apart.
		counts: countsOf(snapshot.apps, listed),
		apps: apps ?? snapshot.run.results.map(resultApp),
	};

	// Only a ready notice with a security fix in it asks for more; every other notice is as it always was.
	if (apps?.some((a) => a.security)) {
		body.priority = "high";
	}

	return body;
}

/** A ready app as a notice names it, with its security fix only when it has one. */
function readyApp(a: AppState): NoticeApp {
	const out: NoticeApp = { key: a.key, name: a.name, installed: a.installed, latest: a.latest };

	if (a.security) {
		out.security = a.security;
	}

	return out;
}

/** A run's result as a notice names it, with its detail only where there is one. */
function resultApp(r: RunResult): NoticeApp {
	const out: NoticeApp = { key: r.key, name: r.name, from: r.from, to: r.to, result: r.result };

	if (r.detail) {
		out.detail = r.detail;
	}

	return out;
}
