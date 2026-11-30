import { expect, test } from "bun:test";
import { refuse, trayAction } from "./framework-event";

test("refusing goes through the event's response setter", () => {
	// Shaped like the framework's event: the setter also marks the response as set.
	const event = {
		set: false,
		stored: undefined as unknown,
		get response() {
			return this.stored;
		},
		set response(value: unknown) {
			this.stored = value;
			this.set = true;
		},
	};

	refuse(event);

	expect(event.response).toEqual({ allow: false });
	expect(event.set).toBe(true);
	expect(() => refuse(undefined)).not.toThrow();
});

test("a tray click reads its action only as a string inside data", () => {
	expect(trayAction({ data: { action: "check" } })).toBe("check");
	expect(trayAction({ data: { action: 3 } })).toBeUndefined();
	expect(trayAction({ data: null })).toBeUndefined();
	expect(trayAction({})).toBeUndefined();
	expect(trayAction(null)).toBeUndefined();
});
