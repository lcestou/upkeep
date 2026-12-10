import { describe, expect, test } from "bun:test";
import { logReport } from "./log-report";

describe("logReport", () => {
	const app = {
		name: "Impeccable",
		key: "impeccable",
		kind: "command",
		installed: "4.13.2",
		latest: "4.13.6",
		status: "failed",
		detail: "Still at 4.13.2 after the update command.",
	} as const;

	test("heads the lines with what the app is and where it stands, the lines fenced", () => {
		const text = logReport(app, [{ at: "09:55:39", text: "$ npx -y impeccable@latest update --global -y" }], "0.1.10");
		expect(text).toBe(
			[
				"Upkeep 0.1.10, log for Impeccable (impeccable)",
				"Kind: command",
				"Installed: 4.13.2",
				"Latest: 4.13.6",
				"Status: failed",
				"Detail: Still at 4.13.2 after the update command.",
				"",
				"```",
				"09:55:39 $ npx -y impeccable@latest update --global -y",
				"```",
				"",
			].join("\n"),
		);
	});

	test("says none and unknown for missing versions, and adds the install path when known", () => {
		const text = logReport({ ...app, installed: null, latest: null, detail: undefined, dest: "/opt/x" }, [], "1");
		expect(text).toContain("Installed: none\nLatest: unknown\nStatus: failed\nInstalled at: /opt/x\n");
		expect(text).not.toContain("Detail:");
	});

	test("a line holding a fence gets a longer one around the log, so it cannot close the block early", () => {
		const text = logReport(app, [{ at: "09:00:00", text: "printed ```js and ````" }], "1");
		expect(text).toContain("\n`````\n09:00:00 printed ```js and ````\n`````\n");
	});

	test("a log with more backtick runs than a call takes arguments still gets its fence", () => {
		const text = logReport(app, [{ at: "09:00:00", text: "` ".repeat(1_000_000) }], "1");
		expect(text).toContain("\n```\n09:00:00 ` ");
	});
});
