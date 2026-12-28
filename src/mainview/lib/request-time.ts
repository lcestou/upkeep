import type { Requests } from "../../shared/types";

// Requests that wait on real work (a download, a restore, a scan, a model reading notes, an icon pulled out of an
// AppImage) get five minutes; the engine has its own step limits.
const LONG: ReadonlySet<keyof Requests> = new Set([
	"restore",
	"restartApp",
	"install",
	"installVersion",
	"goBackPlan",
	"goBack",
	"notesAdvice",
	"setMenu",
	"suggest",
	"scan",
	"addApps",
	"moveApp",
	"appIcon",
] as const);

// Requests that wait on the person in a file dialog get a day: whoever looks around, or walks away, still gets the answer.
const DIALOG: ReadonlySet<keyof Requests> = new Set(["pickFile", "importSetup", "exportSetup"] as const);

export const SHORT_MS = 15_000;
const LONG_MS = 300_000;
const DIALOG_MS = 86_400_000;

/** How long the view waits for a request's answer before it gives up. The work itself goes on in the main process, so a limit shorter than the work loses its result. */
export function requestTime(name: keyof Requests): number {
	return DIALOG.has(name) ? DIALOG_MS : LONG.has(name) ? LONG_MS : SHORT_MS;
}
