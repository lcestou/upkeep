import { tick } from "svelte";
import type { Attachment } from "svelte/attachments";
import { focusOptions } from "./input";

/**
 * For a control that leaves the page when it is pressed: once the page is redrawn, focus goes to what `find` answers.
 * Only when focus fell to the page, so a person who has moved on is not pulled back.
 */
export async function giveFocus(find: () => HTMLElement | null | undefined): Promise<void> {
	await tick();

	if (document.activeElement === document.body || document.activeElement === null) {
		find()?.focus(focusOptions());
	}
}

/** giveFocus to the first of these test ids that is on the page and not disabled. */
export function keepFocus(...ids: Array<string>): Promise<void> {
	return giveFocus(() =>
		ids
			.map((id) => document.querySelector<HTMLElement>(`[data-testid="${CSS.escape(id)}"]:not(:disabled)`))
			.find((el) => el !== null),
	);
}

/** Escape inside a question answers it with its safe choice, and goes no further, so an open pane or log stays. */
export function escapes(cancel: () => void): Attachment<HTMLElement> {
	const onkeydown = (e: KeyboardEvent) => {
		if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			cancel();
		}
	};

	return (node) => {
		node.addEventListener("keydown", onkeydown);

		return () => node.removeEventListener("keydown", onkeydown);
	};
}
