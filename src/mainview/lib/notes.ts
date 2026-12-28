// A small reader for the markdown GitHub release bodies use. It returns plain data, never HTML, so nothing in a body can run.

export type Inline =
	| { t: "text"; s: string }
	| { t: "bold"; s: string }
	| { t: "code"; s: string }
	| { t: "url"; s: string };

export type Block =
	| { t: "heading"; inline: Array<Inline> }
	| { t: "list"; items: Array<Array<Inline>> }
	| { t: "para"; inline: Array<Inline> };

// A fenced block, from the line that opens it, or a code span (kept whole: Vec<String> in one is not HTML), else a comment or a tag.
// Each stops early (a comment at 10,000 characters, a tag at the next "<"), so thousands that never close are read at once.
const CODE_OR_HTML =
	/(^[ \t]*```[^`\n]*$[\s\S]*?(?:^[ \t]*```|$(?![\s\S]))|`[^`\n]+`)|<!--[\s\S]{0,10000}?-->|<\/?[a-zA-Z][^<>]*>/gm;

// A tag that ends a cell, a line or a block, right after a word: the word after it is another one.
const ENDS_WORD = /^<(?:br\s*\/?|\/(?:td|th|li|p|div|summary|h[1-6]))>$/i;

const NAMED = new Map([
	["nbsp", " "],
	["lt", "<"],
	["gt", ">"],
	["quot", '"'],
	["apos", "'"],
	["amp", "&"],
]);

/**
 * Turns HTML character references into their characters (a body's "&nbsp;" spacer, "&amp;" in a name), after the tags
 * are gone so a decoded "<" is never read as one. Each reference is read once, so "&amp;lt;" stays "&lt;"; an unknown
 * name or a code point out of range is left as written. The result is text, never HTML.
 */
export function decodeEntities(text: string): string {
	return text.replaceAll(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
		if (!ref.startsWith("#")) {
			return NAMED.get(ref.toLowerCase()) ?? whole;
		}

		const code = ref[1] === "x" || ref[1] === "X" ? Number.parseInt(ref.slice(2), 16) : Number(ref.slice(1));

		return code > 0 && code <= 0x10_ff_ff ? String.fromCodePoint(code) : whole;
	});
}

// Order matters: code first so nothing inside backticks is read as bold or a link. A label stops at the next "[":
// running on to the end of the text from each of thousands of them took half a minute.
const INLINE =
	/`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|(?:!\[([^[\]]*)\]|\[([^[\]]+)\])\((?:[^()\s]|\([^()\s]*\))+(?:\s+"[^"]*")?\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

/**
 * Splits one line into text, bold, code and url runs. Link and image syntax keeps only its label, and a bare link ends
 * before trailing punctuation. Bold text and a link's label are read the same way, since makers write one inside the other.
 */
export function inline(text: string): Array<Inline> {
	const out: Array<Inline> = [];

	const push = (part: Inline) => {
		const last = out.at(-1);

		if ((part.t === "text" || part.t === "bold") && last?.t === part.t) {
			last.s += part.s;
		} else if (part.s) {
			out.push(part);
		}
	};

	let at = 0;

	for (const m of text.matchAll(INLINE)) {
		const i = m.index ?? 0;
		push({ t: "text", s: text.slice(at, i) });

		if (m[1] !== undefined) {
			push({ t: "code", s: m[1] });
		} else if (m[2] !== undefined || m[3] !== undefined) {
			for (const part of inline(m[2] ?? m[3] ?? "")) {
				push(part.t === "text" ? { t: "bold", s: part.s } : part);
			}
		} else if (m[4] !== undefined || m[5] !== undefined) {
			for (const part of inline(m[4] ?? m[5] ?? "")) {
				push(part);
			}
		} else if (m[6] !== undefined) {
			push({ t: "url", s: m[6] });
		}

		at = i + m[0].length;
	}

	push({ t: "text", s: text.slice(at) });

	return out;
}

const FENCE = /^\s*```[^`]*$/;

// Backticks last on a line, with at most a language after them: what is before them, then the fence.
const AFTER_TEXT = /^([^`]*[^`\s])[ \t]*(```[ \t]*[\w+#.-]*)\s*$/;

// The same on an item's own line ("- ```sh"), where anything may follow them, as on a line of their own.
const ON_ITEM = /^\s*(?:[-*+]|\d+[.)])[ \t]+(```[^`]*)$/;

/**
 * The body's lines, with a code block opened after text or on its item's line ("Run this: ```sh") given a line of its
 * own to open on. After text, three backticks open a block only when the next fence is a bare closing one: in "a note
 * may end in ```" they are words, and a block opened there would take the rest of the notes for code.
 */
function fencesApart(body: string): string {
	const lines = body.split(/\r?\n/);
	const closedAfter: Array<boolean> = [];
	let closes = false;

	for (const [i, line] of [...lines.entries()].toReversed()) {
		closedAfter[i] = closes;

		if (FENCE.test(line)) {
			closes = line.trim() === "```";
		}
	}

	let fenced = false;

	const apart = lines.map((line, i) => {
		const item = fenced ? undefined : ON_ITEM.exec(line)?.[1];
		const text = fenced || !closedAfter[i] ? null : AFTER_TEXT.exec(line);

		if (FENCE.test(line) || item !== undefined || text) {
			fenced = !fenced;
		}

		// A bullet or number with nothing else on its line says nothing.
		return item === undefined ? (text ? `${text[1]}\n${text[2]}` : line) : `\n${item}`;
	});

	return apart.join("\n");
}

const ORDERED = /^\d+[.)]\s/;

/**
 * Reads a release body into headings, lists and paragraphs. HTML tags and comments are dropped, not rendered, and
 * character references decoded, except in code. A list ends at the next blank line or non-item line; an indented line
 * goes on with the item above it. A line of a code block, a numbered step and a table row are each a paragraph of their
 * own, so they never run together.
 */
export function parseNotes(body: string): Array<Block> {
	const blocks: Array<Block> = [];
	let para: Array<string> = [];
	let list: Array<string> = [];
	let fenced = false;

	const flush = () => {
		if (para.length > 0) {
			blocks.push({ t: "para", inline: inline(para.join(" ")) });
		}

		para = [];

		if (list.length > 0) {
			blocks.push({ t: "list", items: list.map((item) => inline(item)) });
		}

		list = [];
	};

	for (const raw of fencesApart(body)
		.replaceAll(
			CODE_OR_HTML,
			(tag, code: string | undefined, at: number, all: string) =>
				code ?? (ENDS_WORD.test(tag) && /\S/.test(all[at - 1] ?? "") ? " " : ""),
		)
		.split("\n")) {
		if (FENCE.test(raw)) {
			flush();
			fenced = !fenced;
			continue;
		}

		if (fenced) {
			if (raw.trim()) {
				blocks.push({ t: "para", inline: [{ t: "code", s: raw.trimEnd() }] });
			}

			continue;
		}

		const line = decodeEntities(raw).trim();
		const heading = /^#{1,6}\s+(.*)$/.exec(line);
		const item = /^[-*+]\s+(.*)$/.exec(line);

		if (!line) {
			flush();
		} else if (heading) {
			flush();
			blocks.push({ t: "heading", inline: inline(heading[1] ?? "") });
		} else if (item) {
			if (para.length > 0) {
				flush();
			}

			list.push(item[1] ?? "");
		} else if (line.startsWith("|")) {
			flush();

			// The rule under a table's head says nothing.
			if (/[^|:\s-]/.test(line)) {
				blocks.push({ t: "para", inline: inline(line) });
			}
		} else if (list.length > 0 && /^\s/.test(raw)) {
			list.push(`${list.pop() ?? ""} ${line}`);
		} else {
			// As in Markdown, only a first step breaks into a paragraph: "in\n2026. Then" is a wrapped sentence.
			if (list.length > 0 || (ORDERED.test(line) && (/^1[.)]/.test(line) || ORDERED.test(para[0] ?? "")))) {
				flush();
			}

			para.push(line);
		}
	}

	flush();

	return blocks;
}
