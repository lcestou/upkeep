import { afterEach, expect, spyOn, test } from "bun:test";
import { logError, logLine } from "./log";

const out = spyOn(console, "log").mockImplementation(() => {});
const err = spyOn(console, "error").mockImplementation(() => {});

afterEach(() => {
	out.mockClear();
	err.mockClear();
});

test("a log line goes to standard output as it is", () => {
	logLine("[dev-script] step 2 settled");

	expect(out).toHaveBeenCalledWith("[dev-script] step 2 settled");
});

test("an error goes to standard error after its source, as the error itself", () => {
	const error = new Error("read-only");
	logError("login entry", error);

	expect(err).toHaveBeenCalledWith("login entry:", error);
});
