import { expect, test } from "bun:test";
import { BROWSER_TOKEN } from "../shared/browser";
import {
	createThrottle,
	hostAllowed,
	newToken,
	originAllowed,
	sameSecret,
	signinFromProtocols,
	signinValue,
} from "./web-auth";

test("a new token has the token's shape and never repeats", () => {
	const tokens = Array.from({ length: 100 }, () => newToken());

	for (const t of tokens) {
		expect(BROWSER_TOKEN.test(t)).toBe(true);
	}

	expect(new Set(tokens).size).toBe(100);
});

test("the sign-in value is not the token, stays the same for one token, and has 43 base64url characters", () => {
	const t = newToken();
	expect(signinValue(t)).not.toBe(t);
	expect(signinValue(t)).toBe(signinValue(t));
	expect(BROWSER_TOKEN.test(signinValue(t))).toBe(true);
	expect(signinValue(newToken())).not.toBe(signinValue(t));
});

test("sameSecret compares by value and refuses a length mismatch", () => {
	expect(sameSecret("abc", "abc")).toBe(true);
	expect(sameSecret("abc", "abd")).toBe(false);
	expect(sameSecret("a", "ab")).toBe(false);
});

test("the sign-in rides in the subprotocol list only beside upkeep", () => {
	expect(signinFromProtocols("upkeep, s.abc")).toBe("abc");
	expect(signinFromProtocols("s.abc,upkeep")).toBe("abc");
	expect(signinFromProtocols("s.abc")).toBeNull();
	expect(signinFromProtocols(null)).toBeNull();
	expect(signinFromProtocols("upkeep")).toBeNull();
});

test("a Host is allowed only when it is on the list, compared lower-cased", () => {
	const allowed = new Set(["127.0.0.1:8753", "localhost:8753"]);
	expect(hostAllowed("127.0.0.1:8753", allowed)).toBe(true);
	expect(hostAllowed("LOCALHOST:8753", allowed)).toBe(true);
	expect(hostAllowed("EVIL.test:8753", allowed)).toBe(false);
	expect(hostAllowed(null, allowed)).toBe(false);
});

test("an Origin is allowed only when it is exactly an allowed origin", () => {
	const allowed = new Set(["http://127.0.0.1:8753"]);
	expect(originAllowed("http://127.0.0.1:8753", allowed)).toBe(true);
	expect(originAllowed("http://127.0.0.1:8753/", allowed)).toBe(false);
	expect(originAllowed("null", allowed)).toBe(false);
	expect(originAllowed(null, allowed)).toBe(false);
	expect(originAllowed("http://evil.test", allowed)).toBe(false);
	expect(originAllowed("not a url", allowed)).toBe(false);
	// Only the origin exactly as a browser writes it: a scheme in capitals is not the same text.
	expect(originAllowed("HTTP://127.0.0.1:8753", allowed)).toBe(false);
});

test("the throttle pauses at the tenth wrong token for exactly the pause, and reset ends it", () => {
	let now = 1000;
	const th = createThrottle(10, 600_000, 600_000, () => now);

	for (let i = 0; i < 9; i++) {
		th.fail();
	}

	expect(th.paused()).toBe(false);
	th.fail();
	expect(th.paused()).toBe(true);
	now = 1000 + 600_000 - 1;
	expect(th.paused()).toBe(true);
	now = 1000 + 600_000;
	expect(th.paused()).toBe(false);

	for (let i = 0; i < 10; i++) {
		th.fail();
	}

	expect(th.paused()).toBe(true);
	th.reset();
	expect(th.paused()).toBe(false);
});

test("wrong tokens older than the window do not count", () => {
	let now = 0;
	const th = createThrottle(3, 1000, 5000, () => now);
	th.fail();
	th.fail();
	now = 1500;
	th.fail();
	expect(th.paused()).toBe(false);
});
