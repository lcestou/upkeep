import type { Attachment } from "svelte/attachments";
import { isElement } from "./dom";

/** A desktop's usual double-click time. */
const DOUBLE_MS = 400;

/** How far the pointer may drift between the clicks of a double click; further is a press aimed at another button. */
const DRIFT_PX = 5;

/**
 * One press acts once in a group whose buttons take each other's place: the second click of a double click, or Enter
 * held down or pressed twice, never reaches the button that came up under it (Stop after Install, Install after Done).
 * Pressing the same button again is that button's own matter.
 */
export const onePress: Attachment<HTMLElement> = (node) => {
	let last: Element | null = null;
	let at = Number.NEGATIVE_INFINITY;
	let x = 0;
	let y = 0;
	let byKey = false;

	/** Enter held down repeats: only its first press counts. A key that presses nothing, such as Tab, aims the next press. */
	const onkeydown = (e: KeyboardEvent) => {
		if (e.key === "Enter" && e.repeat) {
			e.preventDefault();
		} else if (e.key !== "Enter" && e.key !== " ") {
			at = Number.NEGATIVE_INFINITY;
		}
	};

	const onclick = (e: MouseEvent) => {
		const button = isElement(e.target) ? e.target.closest("button") : null;

		if (!button) {
			return;
		}

		// A click from Enter or Space has no count of its own (detail 0), and its place differs between browsers: only the key counts.
		const key = e.detail === 0;
		const same = key === byKey && (key || (Math.abs(e.clientX - x) <= DRIFT_PX && Math.abs(e.clientY - y) <= DRIFT_PX));
		const again = same && e.timeStamp - at < DOUBLE_MS;

		at = e.timeStamp;
		x = e.clientX;
		y = e.clientY;
		byKey = key;

		if (again && button !== last) {
			e.preventDefault();
			e.stopPropagation();

			return;
		}

		last = button;
	};

	node.addEventListener("click", onclick, { capture: true });
	node.addEventListener("keydown", onkeydown, { capture: true });

	return () => {
		node.removeEventListener("click", onclick, { capture: true });
		node.removeEventListener("keydown", onkeydown, { capture: true });
	};
};
