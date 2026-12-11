/**
 * The footer's action slot for a view other than Updates: the view that owns the main action (Cleanup's Review) lends
 * a snippet here while it is on screen, and the footer draws it where Install sits on Updates. Updates keeps its own
 * controls in the footer and never uses this.
 */
import type { Snippet } from "svelte";
import type { Attachment } from "svelte/attachments";

export const footer = $state<{ action: Snippet | null }>({ action: null });

/**
 * An attachment that puts a view's action in the footer while the element it sits on is mounted. Taking it back
 * clears the slot only if it still holds this snippet, so a view mounting before the last one's teardown keeps its own.
 */
export function lendAction(action: Snippet): Attachment {
	return () => {
		footer.action = action;

		return () => {
			if (footer.action === action) {
				footer.action = null;
			}
		};
	};
}
