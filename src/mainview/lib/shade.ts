import type { Attachment } from "svelte/attachments";

/**
 * Marks a scroller with data-more-top / data-more-bottom while content lies past that edge. Scrolls, resizes and new
 * content (a log line each) ask at most once a frame, so a pouring log reads the scroller's height once per frame,
 * not once per line; the marks can trail a change by that one frame.
 */
export const shade: Attachment<HTMLElement> = (node) => {
	let frame = 0;

	const update = () => {
		frame = 0;
		node.toggleAttribute("data-more-top", node.scrollTop > 1);
		node.toggleAttribute("data-more-bottom", node.scrollHeight - node.scrollTop - node.clientHeight > 1);
	};

	const ask = () => {
		frame ||= requestAnimationFrame(update);
	};

	const ro = new ResizeObserver(ask);
	ro.observe(node);
	const mo = new MutationObserver(ask);
	mo.observe(node, { childList: true, subtree: true, characterData: true });
	node.addEventListener("scroll", ask, { passive: true });
	update();

	return () => {
		cancelAnimationFrame(frame);
		ro.disconnect();
		mo.disconnect();
		node.removeEventListener("scroll", ask);
	};
};
