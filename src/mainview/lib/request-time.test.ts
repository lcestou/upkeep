import { expect, test } from "bun:test";
import { ADVICE_TIMEOUT_MS } from "../../engine/advise";
import { requestTime } from "./request-time";

const HOUR = 3_600_000;

// setTimeout reads its delay as a signed 32-bit number: a longer one, or Infinity, fires at once.
const LONGEST = 2 ** 31 - 1;

test("a file dialog the person leaves open for an hour still gives its answer", () => {
	for (const name of ["pickFile", "importSetup", "exportSetup"] as const) {
		expect(requestTime(name)).toBeGreaterThan(HOUR);
		expect(requestTime(name)).toBeLessThanOrEqual(LONGEST);
	}
});

test("the pane waits for the notes reader as long as the engine does", () => {
	expect(requestTime("notesAdvice")).toBeGreaterThan(ADVICE_TIMEOUT_MS);
});

test("Go back waits as long as a restore, since it runs one per app", () => {
	expect(requestTime("goBack")).toBeGreaterThanOrEqual(requestTime("restore"));
});
