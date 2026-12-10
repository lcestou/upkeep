import type { AppState, LogLine } from "../../shared/types";
import { clockTime } from "./format";

/**
 * One app's log as text to paste to a person or an agent: what the app is, where it stands, then every line given
 * (the pane shows only the newest 200), fenced so a paste keeps them as they are. It stays English, as the log lines
 * themselves do, whatever language is shown.
 */
export function logReport(
	app: Pick<AppState, "name" | "key" | "kind" | "installed" | "latest" | "status" | "detail" | "dest">,
	lines: ReadonlyArray<Pick<LogLine, "at" | "text">>,
	version: string,
): string {
	const head = [
		`Upkeep ${version}, log for ${app.name} (${app.key})`,
		`Kind: ${app.kind}`,
		`Installed: ${app.installed ?? "none"}`,
		`Latest: ${app.latest ?? "unknown"}`,
		`Status: ${app.status}`,
		...(app.detail ? [`Detail: ${app.detail}`] : []),
		...(app.dest ? [`Installed at: ${app.dest}`] : []),
	];

	// A fence longer than any run of backticks in the lines, so a tool's own ``` cannot close it early.
	const fence = "`".repeat(Math.max(3, ...lines.flatMap((l) => (l.text.match(/`+/g) ?? []).map((m) => m.length + 1))));

	return [...head, "", fence, ...lines.map((l) => `${clockTime(l.at)} ${l.text}`), fence, ""].join("\n");
}
