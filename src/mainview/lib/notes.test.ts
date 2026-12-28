import { expect, test } from "bun:test";
import { ZEN_NOTES } from "./fixture";
import { decodeEntities, inline, parseNotes } from "./notes";
import type { Block } from "./notes";

// The shape of a real Zen and fd release body, headings, bullets, links, code and a raw tag included.
const BODY = `# Zen Stable Release

## Security
- Fixes from [Firefox 146.0.1](https://www.mozilla.org/en-US/firefox/146.0.1/releasenotes/)
- See https://www.mozilla.org/en-US/security/advisories/mfsa2026-42/ for details.

## Bugfixes
* Fix \`--exec-batch\` when combined with **--max-results**.
<details><summary>Checksums</summary>
sha256 abc
</details>`;

test("a real release body", () => {
	const blocks = parseNotes(BODY);
	expect(blocks.map((b) => b.t)).toEqual(["heading", "heading", "list", "heading", "list", "para"]);
	expect(blocks[0]).toEqual({ t: "heading", inline: [{ t: "text", s: "Zen Stable Release" }] });
	const security = blocks[2];

	if (security?.t !== "list") {
		throw new Error("list expected");
	}

	expect(security.items[0]).toEqual([{ t: "text", s: "Fixes from Firefox 146.0.1" }]);
	expect(security.items[1]).toEqual([
		{ t: "text", s: "See " },
		{ t: "url", s: "https://www.mozilla.org/en-US/security/advisories/mfsa2026-42/" },
		{ t: "text", s: " for details." },
	]);
	const fixes = blocks[4];

	if (fixes?.t !== "list") {
		throw new Error("list expected");
	}

	expect(fixes.items[0]).toEqual([
		{ t: "text", s: "Fix " },
		{ t: "code", s: "--exec-batch" },
		{ t: "text", s: " when combined with " },
		{ t: "bold", s: "--max-results" },
		{ t: "text", s: "." },
	]);
	// Raw HTML is dropped, its text stays.
	expect(blocks[5]).toEqual({ t: "para", inline: [{ t: "text", s: "Checksums sha256 abc" }] });
});

test("a bare URL drops trailing punctuation", () => {
	expect(inline("Go to https://example.org/a.")).toEqual([
		{ t: "text", s: "Go to " },
		{ t: "url", s: "https://example.org/a" },
		{ t: "text", s: "." },
	]);
});

test("Zen's real body keeps its sections apart", () => {
	const blocks = parseNotes(ZEN_NOTES);
	expect(blocks.map((b) => b.t)).toEqual([
		"heading",
		"heading",
		"list",
		"heading",
		"list",
		"heading",
		"list",
		"heading",
		"list",
	]);
	const fixes = blocks[6];

	if (fixes?.t !== "list") {
		throw new Error("list expected");
	}

	expect(fixes.items.length).toBe(5);
});

test("a single newline joins a paragraph; a blank line starts the next", () => {
	expect(parseNotes("one\ntwo\n\nthree").map((b) => (b.t === "para" ? b.inline.map((i) => i.s).join("") : ""))).toEqual(
		["one two", "three"],
	);
});

test("character references read as their characters: a line of &nbsp; spacers is a blank line, never text", () => {
	expect(parseNotes("Sponsored by A:\n\n&nbsp;&nbsp;&nbsp;&nbsp;\n\nFree & open")).toEqual([
		{ t: "para", inline: [{ t: "text", s: "Sponsored by A:" }] },
		{ t: "para", inline: [{ t: "text", s: "Free & open" }] },
	]);
	expect(decodeEntities("Tom &amp; Jerry &lt;b&gt; &#39;x&#x27; &copy;")).toBe("Tom & Jerry <b> 'x' &copy;");
	// Read once: an escaped reference stays a reference, and a number out of range stays as written.
	expect(decodeEntities("&amp;lt; &#99999999;")).toBe("&lt; &#99999999;");
	// A decoded < is text, never a tag the parser would drop.
	expect(parseNotes("Use &lt;b&gt; here")).toEqual([{ t: "para", inline: [{ t: "text", s: "Use <b> here" }] }]);
});

/** Each block's words in one string, its kind first, as the pane would show them. */
const words = (body: string) =>
	parseNotes(body).flatMap((b) =>
		b.t === "list"
			? b.items.map((i) => `- ${i.map((p) => p.s).join("")}`)
			: [b.inline.map((p) => (p.t === "code" ? `[${p.s}]` : p.s)).join("")],
	);

test("GitHub's hidden comment is dropped, and code keeps its angle brackets", () => {
	expect(words("<!-- Release notes generated using\nconfiguration -->\n\nFix `Vec<String>` in <b>x</b>")).toEqual([
		"Fix [Vec<String>] in x",
	]);
});

test("a code block, numbered steps and a table keep their lines", () => {
	expect(words("Run:\n```bash\ncargo add x<T>\n\nx --version\n```\nDone")).toEqual([
		"Run:",
		"[cargo add x<T>]",
		"[x --version]",
		"Done",
	]);
	expect(words("1. First\n   goes on\n2. Second")).toEqual(["1. First goes on", "2. Second"]);
	expect(words("Out since\n2026. Then more")).toEqual(["Out since 2026. Then more"]);
	expect(words("| OS | File |\n| --- | :-: |\n| Linux | a |")).toEqual(["| OS | File |", "| Linux | a |"]);
});

test("a code block opened on an item's own line or after text ends at its closing line, and what follows is no code", () => {
	const after: Array<Block> = [
		{ t: "heading", inline: [{ t: "text", s: "Fixes" }] },
		{ t: "list", items: [[{ t: "text", s: "one" }]] },
	];

	const code = (s: string): Block => ({ t: "para", inline: [{ t: "code", s }] });
	const rest = "\n\n## Fixes\n- one <!-- hidden -->";

	expect(parseNotes(`Run this: \`\`\`sh\nfoo Vec<String>\n\`\`\`${rest}`)).toEqual([
		{ t: "para", inline: [{ t: "text", s: "Run this:" }] },
		code("foo Vec<String>"),
		...after,
	]);
	expect(parseNotes(`- \`\`\`sh\n  foo\n  \`\`\`${rest}`)).toEqual([code("  foo"), ...after]);
	expect(parseNotes(`1. \`\`\`\n   foo\n   \`\`\`${rest}`).slice(-3)).toEqual([code("   foo"), ...after]);
	expect(parseNotes(`\`\`\`foo\`\`\`${rest}`).slice(-2)).toEqual(after);
});

test("three backticks named in a sentence open no code block", () => {
	const rest = "\n\n## Fixes\n- one <b>two</b>";
	const after = ["Fixes", "- one two"];
	expect(words(`Typing \`\`\` in a note now works${rest}`)).toEqual(["Typing ``` in a note now works", ...after]);
	// Last on its line, with no block closed after it or with another block opened first.
	expect(words(`A note may end in \`\`\`${rest}`)).toEqual(["A note may end in ```", ...after]);
	expect(words(`A note may end in \`\`\`${rest}\n\n\`\`\`sh\nfoo <T>\n\`\`\`\nDone`)).toEqual([
		"A note may end in ```",
		...after,
		"[foo <T>]",
		"Done",
	]);
	// Inside a block, a line that ends in three backticks is code like the others.
	expect(words(`\`\`\`sh\necho \`\`\`\nfoo <T>\n\`\`\`${rest}`)).toEqual(["[echo ```]", "[foo <T>]", ...after]);
});

test("a wrapped item stays one item", () => {
	expect(words("- one that is\n  wrapped by hand\n  - nested\n- two\nAfter")).toEqual([
		"- one that is wrapped by hand",
		"- nested",
		"- two",
		"After",
	]);
});

test("an image and a link show their label alone, whatever their address holds", () => {
	expect(words('![shot](https://x/y.png) [wiki](https://x/a_(b)) [t](https://x "T") ![](https://x/z.png)|')).toEqual([
		"shot wiki t |",
	]);
	expect(words("[bad](javascript:alert(1))")).toEqual(["bad"]);
});

test("a link or code inside bold, and bold or code inside a link, show their words and no marks", () => {
	// btop, ActivityWatch and aube as released.
	expect(inline("**See the [Continuous Builds](https://github.com/a/b/actions).** Then")).toEqual([
		{ t: "bold", s: "See the Continuous Builds." },
		{ t: "text", s: " Then" },
	]);
	expect(inline("[**Windows**](https://a.b/c.exe) (.exe) and [`tool`](https://a.b)")).toEqual([
		{ t: "bold", s: "Windows" },
		{ t: "text", s: " (.exe) and " },
		{ t: "code", s: "tool" },
	]);
	expect(inline("**`executable`**")).toEqual([{ t: "code", s: "executable" }]);
});

test("HTML cells and line breaks on one line keep a space between their words", () => {
	expect(parseNotes("<tr><th>OS</th><th>Download</th></tr>\nx64 .7z<br>ARM64 .7z<br/>\nend")).toEqual([
		{ t: "para", inline: [{ t: "text", s: "OS Download x64 .7z ARM64 .7z end" }] },
	]);
	// Alone at the start of a line it is no indent, which would join the line to the list above.
	expect(parseNotes("- one\n<br>two")).toHaveLength(2);
});

test("notes full of brackets or tags that never close are read at once, not in seconds", () => {
	// GitHub takes 125,000 characters. The window stands still while notes are read.
	for (const part of ["[", "![", "[a ", "<b", "</a ", "<!--", "**[", "[**a", "<td>"]) {
		const started = performance.now();
		parseNotes(part.repeat(125_000 / part.length));
		expect(performance.now() - started, part).toBeLessThan(5000);
	}

	expect(words("[a [b](https://x) and <b>c</b> [d]")).toEqual(["[a b and c [d]"]);
});
