import type { Attachment } from "svelte/attachments";
import { isHtmlElement } from "./dom";

/**
 * Shows as many whole words of text as fit the node's width, then an ellipsis; cuts inside a word only when the first
 * word alone is wider than the node, and then through the node's own CSS text-overflow (give it one). The count is
 * found by halving (a few layout reads, not one per word); pass a text that changes only when the words do, or the
 * attachment is set up again for nothing.
 */
export function fitWords(text: string): Attachment<HTMLElement> {
	return (node) => {
		const fits = () => node.scrollWidth <= node.clientWidth;

		const fit = () => {
			node.textContent = text;

			if (fits()) {
				return;
			}

			const words = text.split(" ");

			// One word: an added "…" would claim more words follow; the node's text-overflow cuts it instead.
			if (words.length < 2) {
				return;
			}

			// The most words that fit, at least one.
			let lo = 1;
			let hi = words.length - 1;

			while (lo < hi) {
				const mid = Math.ceil((lo + hi) / 2);
				node.textContent = `${words.slice(0, mid).join(" ")}…`;

				if (fits()) {
					lo = mid;
				} else {
					hi = mid - 1;
				}
			}

			// The first word and its "…" may still overrun: the node's text-overflow cuts it, never a bare clip.
			node.textContent = `${words.slice(0, lo).join(" ")}…`;
		};

		const ro = new ResizeObserver(fit);
		ro.observe(node);
		fit();

		return () => ro.disconnect();
	};
}

/** Every name line on screen, for the shared observers to find the line a change landed in. */
const lines = new Set<HTMLElement>();

/** True when a line's words run past its box. */
const over = (node: HTMLElement) => node.scrollWidth > node.clientWidth + 0.5;

/**
 * Fits many name lines in one go: all class removals, then all width reads, then all writes. Fitting row by
 * row instead read layout after each write, one forced layout per row. A line no longer in the page is skipped.
 */
function fitLines(nodes: Iterable<HTMLElement>): void {
	const shown = [...nodes].filter((node) => lines.has(node));

	for (const node of shown) {
		node.classList.remove("compact");
	}

	for (const node of shown.filter(over)) {
		node.classList.add("compact");
	}
}

/** One observer for every line's box; it also gives each new line its first fit, before the frame is painted. */
let sized: ResizeObserver | null = null;

/** One observer for every line's words (a language switch or a chip's text changes them in place, box unchanged). */
let worded: MutationObserver | null = null;

/** True while a start-over of the words observer waits for the removals of this task to end. */
let rewatch = false;

/** What the words observer watches in a line: its text, wherever it changes. */
const WORDS: MutationObserverInit = {
	childList: true,
	subtree: true,
	characterData: true,
};

/** The name line a changed node sits in, or null for a change outside every line. */
function lineOf(target: Node): HTMLElement | null {
	for (let at: Node | null = target; at; at = at.parentNode) {
		if (isHtmlElement(at) && lines.has(at)) {
			return at;
		}
	}

	return null;
}

/** A row's name line: shrink its chips to their glyphs when the line overflows, In use excepted. */
export const fitLine: Attachment<HTMLElement> = (node) => {
	sized ??= new ResizeObserver((entries) => fitLines(entries.map((e) => e.target).filter(isHtmlElement)));
	worded ??= new MutationObserver((records) => {
		fitLines(new Set(records.map((r) => lineOf(r.target)).filter((line) => line !== null)));
	});
	lines.add(node);
	sized.observe(node);
	worded.observe(node, WORDS);

	return () => {
		lines.delete(node);
		sized?.unobserve(node);

		// A MutationObserver cannot drop one node and would keep a removed row alive: it starts over on the lines left,
		// once for all the rows a filter or a reload removes together.
		if (rewatch) {
			return;
		}

		rewatch = true;
		queueMicrotask(() => {
			rewatch = false;
			worded?.disconnect();

			for (const line of lines) {
				worded?.observe(line, WORDS);
			}
		});
	};
};
