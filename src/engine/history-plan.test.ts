import { expect, test } from "bun:test";
import type { HistoryRow } from "../shared/types";
import { routeOf, versionsBefore } from "./history-plan";

/** One history row; rows are listed newest first, as readHistory gives them. */
const row = (
	runId: string,
	key: string,
	from: string | null,
	to: string | null,
	result: HistoryRow["result"] = "updated",
): HistoryRow => ({
	runId,
	at: "2026-12-01T00:00:00.000Z",
	key,
	name: key.toUpperCase(),
	from,
	to,
	result,
	ms: 0,
	stages: {},
});

test("an app changed by the run and again later goes back to its version before the run", () => {
	const rows = [
		row("r3", "a", "1.2.0", "1.3.0"),
		row("r2", "b", "2.0.0", "2.1.0"),
		row("r2", "a", "1.1.0", "1.2.0"),
		row("r1", "a", "1.0.0", "1.1.0"),
	];

	expect(versionsBefore(rows, "r2")).toEqual(
		new Map([
			["a", { name: "A", version: "1.1.0" }],
			["b", { name: "B", version: "2.0.0" }],
		]),
	);
	// A later run that changed an app the run never touched still counts: the state before r2 had it at 1.2.0.
	expect(versionsBefore(rows, "r3").get("a")?.version).toBe("1.2.0");
});

test("failed, rolled back, stopped and same-version rows changed nothing and are passed over", () => {
	const rows = [
		row("r2", "a", "1.1.0", "1.2.0"),
		row("r1", "a", "1.0.0", "1.1.0", "failed"),
		row("r1", "b", "2.0.0", "2.1.0", "rolled_back"),
		row("r1", "c", "3.0.0", "3.1.0", "stopped"),
		row("r1", "d", "4.0.0", "4.0.0", "restored"),
	];

	expect([...versionsBefore(rows, "r1")]).toEqual([["a", { name: "A", version: "1.1.0" }]]);
});

test("a restore counts as a change, System and Cleanup rows are not apps, and an unknown run plans nothing", () => {
	const rows = [
		row("restore-1", "a", "1.2.0", "1.1.0", "restored"),
		row("r1", "system:apt", "1", "2"),
		row("r1", "cleanup:thumbs", null, null, "cleaned"),
		row("r1", "n", null, "1.0.0"),
	];

	expect([...versionsBefore(rows, "r1")]).toEqual([
		["n", { name: "N", version: null }],
		["a", { name: "A", version: "1.2.0" }],
	]);
	expect(versionsBefore(rows, "nope").size).toBe(0);
});

test("each app takes the best way back it has", () => {
	const file = { kind: "file", repo: "o/r" } as const;
	// A kept point first; its settings come back only when the point kept them.
	expect(routeOf(file, "1.0.0", [{ version: "1.0.0", at: "", config: true }])).toEqual({
		route: "point",
		settingsStay: false,
	});
	expect(routeOf(file, "1.0.0", [{ version: "1.0.0", at: "" }])).toEqual({ route: "point", settingsStay: true });
	// A command app with a restore argv installs any version.
	expect(routeOf({ kind: "command", restore: ["x", "{version}"] }, "1.0.0", [])).toEqual({
		route: "command",
		settingsStay: true,
	});
	// A listable release app downloads it again.
	expect(routeOf(file, "0.9.0", [{ version: "1.0.0", at: "" }])).toEqual({ route: "download", settingsStay: true });

	// No point and no list: a command app without restore argv, a source build, a release app with no repo.
	for (const spec of [{ kind: "command" }, { kind: "source", dir: "~/x" }, { kind: "file" }] as const) {
		expect(routeOf(spec, "1.0.0", [])).toEqual({ route: "none", settingsStay: false, why: "noWay" });
	}
});
