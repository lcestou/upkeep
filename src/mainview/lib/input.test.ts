import { expect, test } from "bun:test";
import { focusOptions, watchInput } from "./input";

test("it starts as a pointer; a pointer hides the ring on scripted focus and marks the root; a key brings both back", () => {
	const root: { dataset: DOMStringMap } = { dataset: {} };
	const events = new EventTarget();
	watchInput(root, events);

	expect(root.dataset.input).toBe("pointer");
	expect(focusOptions()).toEqual({ focusVisible: false });

	events.dispatchEvent(new Event("keydown"));
	expect(root.dataset.input).toBe("key");
	expect(focusOptions()).toEqual({ focusVisible: true });

	events.dispatchEvent(new Event("pointerdown"));
	expect(root.dataset.input).toBe("pointer");
	expect(focusOptions()).toEqual({ focusVisible: false });
});
