// The framework hands its event handlers an event object whose fields the types leave out. These read and write the
// two fields Upkeep uses, without trusting the shape.

import { isRecord } from "../engine/manifest";

/**
 * Refuses a close or a quit: sets the event's `response` to `{ allow: false }`, which the framework reads back after
 * the handlers run. The write goes through the event's own setter, which also marks the response as set. Anything
 * that is not an object is left alone.
 */
export function refuse(event: unknown): void {
	if (typeof event === "object" && event !== null) {
		Object.assign(event, { response: { allow: false } });
	}
}

/** The clicked tray item's `action`, from the event's `data`; undefined for a click with no data or no string action. */
export function trayAction(event: unknown): string | undefined {
	const data = isRecord(event) ? event.data : undefined;

	return isRecord(data) && typeof data.action === "string" ? data.action : undefined;
}
