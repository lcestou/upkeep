import { expect, test } from "bun:test";
import { refuse, trayAction } from "./framework-event";

/** Shaped like the framework's event: `response` is an accessor on the prototype, and setting it marks it as set. */
class FakeEvent {
	set = false;
	stored: { allow: boolean } | undefined = undefined;
	get response(): { allow: boolean } | undefined {
		return this.stored;
	}
	set response(value: { allow: boolean } | undefined) {
		this.stored = value;
		this.set = true;
	}
}

test("refusing goes through the event's response setter", () => {
	const event = new FakeEvent();

	refuse(event);

	expect(event.response).toEqual({ allow: false });
	expect(event.set).toBe(true);
	// The write went through the inherited setter, not onto the event as a field of its own that would hide it.
	expect(Object.hasOwn(event, "response")).toBe(false);
	expect(() => refuse(undefined)).not.toThrow();
});

test("a tray click reads its action only as a string inside data", () => {
	expect(trayAction({ data: { action: "check" } })).toBe("check");
	expect(trayAction({ data: { action: 3 } })).toBeUndefined();
	expect(trayAction({ data: null })).toBeUndefined();
	expect(trayAction({})).toBeUndefined();
	expect(trayAction(null)).toBeUndefined();
});
