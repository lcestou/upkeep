// What the person last used: a key, or a pointer (mouse, finger or pen). Focus that Upkeep moves by script shows its
// ring only after a key. A tap on a phone leaves focus nowhere (Safari focuses no button on a tap), and the browsers
// draw the ring on a scripted focus from nowhere, so without this the sheet's Back to list and the row after it lit up.

let byKey = false;

/**
 * Follows the last input on `events` and marks `root` with `data-input="key"` or `"pointer"`, which app.css reads to
 * hide the ring after a pointer. Listens in the capture phase, so a key handler that moves focus already sees the key.
 * It starts as a pointer, so the first row's quiet focus at start draws no ring even where `focusVisible` is ignored;
 * the first key switches it.
 */
export function watchInput(root: Pick<HTMLElement, "dataset">, events: EventTarget): void {
	const mark = (key: boolean) => {
		byKey = key;
		root.dataset.input = key ? "key" : "pointer";
	};

	mark(false);

	events.addEventListener("keydown", () => mark(true), { capture: true });
	events.addEventListener("pointerdown", () => mark(false), { capture: true });
}

/**
 * The options for a focus Upkeep moves by script: a ring only when the last input was a key. A caller that must not
 * scroll adds `preventScroll`. Where `focusVisible` is ignored (an older Safari), the pointer
 * mark in app.css hides the ring.
 */
export function focusOptions(): FocusOptions {
	return { focusVisible: byKey };
}
