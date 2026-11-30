/**
 * Shows an engine sentence in the language shown. The engine writes English through the templates in
 * src/shared/messages.ts, and the window gets only the finished text, so this reads it back: it finds the template
 * the text came from, takes the values out, and words the same template from engine-text.ts, which wuchale
 * translates. A value that is itself an engine sentence (a probe's message inside "Version probe failed: …") is shown
 * the same way. Text that matches no template, such as a tool's own output, comes back unchanged.
 */
import { MESSAGES } from "../../shared/messages";
import type { MessageId } from "../../shared/messages";
import { ENGINE_COPY } from "./engine-text";

/** Marks where a value goes when a template is drawn to learn its shape; never in real text. */
const MARK = (i: number) => `\u{E000}${i}\u{E001}`;

/** A template as a pattern, with the fixed text between its values for a quick check before the pattern runs. */
type Pattern = { id: MessageId; re: RegExp; order: Array<number>; pieces: Array<string>; fixed: number };

/** A RegExp source that matches the text literally. */
const literal = (s: string) => s.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/** True for a key of MESSAGES itself; Object.keys of the literal lists only these, but its type says string. */
function isMessageId(key: string): key is MessageId {
	return Object.hasOwn(MESSAGES, key);
}

/** The patterns, once built. */
let built: Array<Pattern> | null = null;

/**
 * Every template as a pattern, the most specific first (the most fixed letters), so a short template such as
 * "{0} exited {1}." never takes a sentence a longer one fits. Built once, on first use.
 */
function patterns(): Array<Pattern> {
	if (built) {
		return built;
	}

	const ids: Array<MessageId> = Object.keys(MESSAGES).filter(isMessageId);

	const all = ids.map((id) => {
		// Every template takes its values as strings or numbers and reads only the ones it names.
		const fn: (...v: Array<string>) => string = MESSAGES[id];
		const drawn = fn(...Array.from({ length: fn.length }, (_, i) => MARK(i)));
		const order: Array<number> = [];
		const split = drawn.split(/(\u{E000}\d+\u{E001})/u);

		const source = split
			.map((part) => {
				const at = /^\u{E000}(\d+)\u{E001}$/u.exec(part);

				if (!at) {
					return literal(part);
				}

				order.push(Number(at[1]));

				return String.raw`([\s\S]*?)`;
			})
			.join("");

		const fixed = drawn.replaceAll(/\u{E000}\d+\u{E001}/gu, "").replaceAll(/[^\p{L}]/gu, "").length;
		// split alternates fixed text and marks, so the even entries are the fixed text, "" at an end that is a value.
		const pieces = split.filter((_, i) => i % 2 === 0);

		return { id, re: new RegExp(`^${source}$`, "u"), order, pieces, fixed };
	});

	all.sort((a, b) => b.fixed - a.fixed);
	built = all;

	return built;
}

/**
 * Whether the text starts with the first piece, ends with the last, and has the ones between in order. A pattern of
 * several values backtracks over every place its separators occur, which took seconds on a long tool output; this
 * check is linear and turns away nearly every template before the pattern runs.
 */
function couldBe(text: string, pieces: Array<string>): boolean {
	if (pieces.length === 1) {
		return text === pieces[0];
	}

	const first = pieces[0] ?? "";
	const last = pieces.at(-1) ?? "";

	if (!text.startsWith(first) || !text.endsWith(last) || text.length < first.length + last.length) {
		return false;
	}

	let at = first.length;

	for (const piece of pieces.slice(1, -1)) {
		at = text.indexOf(piece, at);

		if (at < 0) {
			return false;
		}

		at += piece.length;
	}

	return at <= text.length - last.length;
}

/**
 * The template a text was written from, with its values in the template's own order; null when none fits. Two
 * templates can fit with the same fixed letters, such as "{0}. Nothing was changed." and "{0} Nothing was changed.":
 * the one that reads more of its values back as engine sentences wins, so a wrapped sentence keeps its full stop and
 * is worded too. That look goes two values deep at most, so a text that nests over and over costs no more.
 */
export function match(text: string, depth = 0): { id: MessageId; values: Array<string> } | null {
	let best: { id: MessageId; values: Array<string>; fixed: number; nested: number } | null = null;

	for (const s of patterns()) {
		if (best && s.fixed < best.fixed) {
			break;
		}

		if (!couldBe(text, s.pieces)) {
			continue;
		}

		const m = s.re.exec(text);

		if (!m) {
			continue;
		}

		const values: Array<string> = [];
		s.order.forEach((slot, k) => {
			values[slot] = m[k + 1] ?? "";
		});
		const nested = depth < 2 ? values.filter((v) => v && v !== text && match(v, depth + 1)).length : 0;

		if (!best || nested > best.nested) {
			best = { id: s.id, values, fixed: s.fixed, nested };
		}
	}

	return best && { id: best.id, values: best.values };
}

/** The sentences Stop now writes about the app it put back or waits on. */
const STOP_NOTES: ReadonlySet<MessageId> = new Set([
	"stoppedPutBack",
	"stoppedStillAt",
	"waitingThenPutBack",
	"waitingFor",
] satisfies Array<MessageId>);

/**
 * True for a sentence Stop now wrote about the app it put back or waits on: a plain note, drawn in the neutral text
 * colour, since stopping is the person's choice and not a failure. "Does not start now" is left out: that one is a
 * problem to look at.
 */
export function isStopNote(text: string | null | undefined): boolean {
	const m = text ? match(text) : null;

	return m !== null && STOP_NOTES.has(m.id);
}

/**
 * An engine sentence in the language shown, or the text unchanged when it is not one. Values that are engine
 * sentences themselves are worded too, three deep at most.
 */
export function say(text: string | null | undefined, depth = 0): string {
	if (!text) {
		return text ?? "";
	}

	// A whole line of several sentences is cut first: a template ending in "{0}." would otherwise swallow the rest.
	const parts = depth === 0 ? sentencesOf(text) : [text];

	// Each piece is shorter than the line, so this ends, and each keeps the full depth for its own values.
	if (parts.length > 1) {
		return parts.map((p) => say(p)).join(" ");
	}

	const found = depth < 3 ? match(text) : null;

	if (!found) {
		return text;
	}

	// ENGINE_COPY has a function for every id, taking as many string values as the template matched.
	const fn: (...v: Array<string>) => string = ENGINE_COPY[found.id];

	return fn(...found.values.map((v) => say(v, depth + 1)));
}

/**
 * A line of several engine sentences joined by spaces, as Add app's "why" is, cut into the sentences it was built from.
 * A cut where every piece is a template wins over reading the whole line as one, since a template ending in "{0}."
 * would otherwise swallow the sentences after it. A line no such cut covers stays one piece, so a tool's own output is
 * never cut up.
 */
export function sentencesOf(text: string): Array<string> {
	// shortcut: the cut tries a template at every full stop, so its cost grows with the square of the sentences; a
	// long line (a history detail with many) is read whole instead. Upgrade to a single left-to-right pass if one matters.
	if (text.length > 4000 || (text.match(/\. /g)?.length ?? 0) > 40) {
		return [text];
	}

	return cover(text, new Map()) ?? [text];
}

/** The shortest-first cut of text into templates at ". ", or null when none covers it; memo holds tails already tried. */
function cover(text: string, memo: Map<string, Array<string> | null>): Array<string> | null {
	const known = memo.get(text);

	if (known !== undefined) {
		return known;
	}

	let found: Array<string> | null = null;

	for (const m of text.matchAll(/\. /g)) {
		const end = m.index + 1;
		const head = text.slice(0, end);
		const rest = match(head) ? cover(text.slice(end + 1), memo) : null;

		if (rest) {
			found = [head, ...rest];
			break;
		}
	}

	found ??= match(text) ? [text] : null;
	memo.set(text, found);

	return found;
}
