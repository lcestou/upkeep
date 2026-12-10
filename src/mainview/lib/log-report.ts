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
	// A loop, not Math.max(...runs): a long log can hold more runs than a call takes arguments.
	let width = 3;

	for (const l of lines) {
		for (const run of l.text.match(/`+/g) ?? []) {
			width = Math.max(width, run.length + 1);
		}
	}

	const fence = "`".repeat(width);

	return [...head, "", fence, ...lines.map((l) => `${clockTime(l.at)} ${l.text}`), fence, ""].join("\n");
}
