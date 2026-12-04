import { expect, test } from "bun:test";
import type { Release } from "./github";
import { BREAKING_MAX, breakingLines, latestOnlySpan, NOTES_BUDGET, notesSpan } from "./notes";

/** A release of version v with notes, as a forge list holds it. */
const rel = (v: string, notes = "", prerelease = false): Release => ({
	tag: `v${v}`,
	version: v,
	url: "",
	publishedAt: "2026-11-01T00:00:00Z",
	notes,
	assets: [],
	prerelease,
});

test("the span holds the releases after installed up to latest, newest by version first", () => {
	// A backport published after a newer release still sorts by version.
	const list = [rel("1.1.1"), rel("2.0.0"), rel("1.2.0"), rel("1.1.0"), rel("1.0.0")];
	const span = notesSpan(list, "1.1.0", "1.2.0", false);
	expect(span.releases.map((r) => r.version)).toEqual(["1.2.0", "1.1.1"]);
	expect(span).toMatchObject({ older: 0, more: false });
});

test("pre-releases count only when the app follows them or one is the latest", () => {
	const list = [rel("2.0.0"), rel("2.0.0-rc.1", "", true), rel("1.0.0")];
	expect(notesSpan(list, "1.0.0", "2.0.0", false).releases.map((r) => r.version)).toEqual(["2.0.0"]);
	expect(notesSpan(list, "1.0.0", "2.0.0", true).releases.map((r) => r.version)).toEqual(["2.0.0", "2.0.0-rc.1"]);
	expect(notesSpan(list, "1.0.0", "2.0.0-rc.1", false).releases.map((r) => r.version)).toEqual(["2.0.0-rc.1"]);
});

test("a list that never reaches the installed version says older ones may be missing", () => {
	expect(notesSpan([rel("3.0.0"), rel("2.9.0")], "1.0.0", "3.0.0", false).more).toBe(true);
	// No release in the span: nothing to say.
	expect(notesSpan([], "1.0.0", "3.0.0", false).more).toBe(false);
});

test("notes past the size budget are counted, never cut, and the newest always shows", () => {
	const big = "x".repeat(NOTES_BUDGET);

	const span = notesSpan(
		[rel("4.0.0", big), rel("3.0.0", "small"), rel("2.0.0"), rel("1.0.0")],
		"1.0.0",
		"4.0.0",
		false,
	);

	expect(span.releases.map((r) => r.version)).toEqual(["4.0.0"]);
	expect(span.older).toBe(2);
});

test("breaking lines are matched by the marker list, trimmed, deduplicated and capped", () => {
	const lines = breakingLines([
		{
			version: "2.0.0",
			tag: "v2.0.0",
			publishedAt: "",
			notes: [
				"## BREAKING CHANGE",
				"- Removed the old flag (deprecated in 1.4, now removed).",
				"* Fixes a crash",
				"1. The plugin API is incompatible with 1.x.",
			].join("\n"),
		},
		{ version: "1.9.0", tag: "v1.9.0", publishedAt: "", notes: "## BREAKING CHANGE\nRequires manual steps." },
	]);

	// The heading is not quoted: the line under it is.
	expect(lines).toEqual([
		{ version: "2.0.0", line: "Removed the old flag (deprecated in 1.4, now removed)." },
		{ version: "2.0.0", line: "The plugin API is incompatible with 1.x." },
		{ version: "1.9.0", line: "Requires manual steps." },
	]);
	expect(lines.length).toBe(BREAKING_MAX);
	expect(
		breakingLines([
			{
				version: "1.9.0",
				tag: "",
				publishedAt: "",
				notes: "BREAKING CHANGE\nbreaking change\nRequires manual steps.\nBREAKING CHANGE",
			},
			// A matching heading with nothing under it is quoted itself.
			{ version: "1.8.0", tag: "", publishedAt: "", notes: "## Migration\n## Fixes\n- A fix\n# Breaking" },
		]),
	).toEqual([
		{ version: "1.9.0", line: "BREAKING CHANGE" },
		{ version: "1.9.0", line: "breaking change" },
		{ version: "1.9.0", line: "Requires manual steps." },
	]);
	expect(
		breakingLines([
			{ version: "1.8.0", tag: "", publishedAt: "", notes: "## Migration\n## Fixes\n- A fix\n# Breaking" },
		]),
	).toEqual([
		{ version: "1.8.0", line: "Migration" },
		{ version: "1.8.0", line: "Breaking" },
	]);
});

test("words that only look like a marker do not match, and a long line is cut", () => {
	const notes = ["Deprecated the --old flag.", "Migratory birds.", "Non-breaking fix", `Breaking: ${"y".repeat(300)}`];
	const lines = breakingLines([{ version: "1.0.0", tag: "", publishedAt: "", notes: notes.join("\n") }]);
	expect(lines.map((l) => l.line.slice(0, 12))).toEqual(["Breaking: yy"]);
	expect(lines[0]?.line.length).toBe(200);
	expect(lines[0]?.line.endsWith("…")).toBe(true);
});

test("a quoted line loses its markdown marks and stays plain text", () => {
	const notes = "- **Breaking:** `config.toml` moved, __migrate__ by hand\n* Requires manual [steps](https://x.test)";
	expect(breakingLines([{ version: "1.0.0", tag: "", publishedAt: "", notes }]).map((l) => l.line)).toEqual([
		"Breaking: config.toml moved, migrate by hand",
		"Requires manual [steps](https://x.test)",
	]);
});

test("numbers, issue refs and a bold start survive the marks being dropped, and #42 is not a heading", () => {
	const notes =
		"2.0 is breaking for old configs\n#123 requires manual steps\n**Breaking:** removes X\n#42 breaking: drops Y\nUnrelated fix line";

	expect(breakingLines([{ version: "1.0.0", tag: "", publishedAt: "", notes }]).map((l) => l.line)).toEqual([
		"2.0 is breaking for old configs",
		"#123 requires manual steps",
		"Breaking: removes X",
	]);

	const issue = breakingLines([
		{ version: "1.0.0", tag: "", publishedAt: "", notes: "#42 breaking: drops Y\nUnrelated fix line" },
	]);

	expect(issue.map((l) => l.line)).toEqual(["#42 breaking: drops Y"]);
});

test("an app with no release list (a source build) has its newest release's notes as the span, with its breaking lines", () => {
	const span = latestOnlySpan(
		"0.2.26",
		"\n## What's new\n- **Breaking:** the --old flag is gone.\n- Faster start.\n",
		"2026-12-04T10:00:00Z",
	);

	expect(span.releases).toEqual([
		{
			version: "0.2.26",
			tag: "0.2.26",
			publishedAt: "2026-12-04T10:00:00Z",
			notes: "## What's new\n- **Breaking:** the --old flag is gone.\n- Faster start.",
		},
	]);
	expect(span.breaking.map((b) => b.version)).toEqual(["0.2.26"]);
	expect({ ...span, releases: [], breaking: [] }).toEqual({ releases: [], breaking: [], older: 0, more: false });
	expect(latestOnlySpan("1.0", "  \n", undefined)).toEqual({ releases: [], breaking: [], older: 0, more: false });
	expect(latestOnlySpan("1.0", undefined, undefined).releases).toEqual([]);
});
