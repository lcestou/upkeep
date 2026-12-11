import { expect, test } from "bun:test";
import { ORIGIN_HEADER, SIGNIN_HEADER } from "../../shared/browser";
import { helloHeaders, isSigninReason, pastedLink } from "./signin";

const HERE = "http://192.168.1.10:8753";

test("pastedLink follows a sign-in link to this same Upkeep, spaces trimmed", () => {
	expect(pastedLink(`  ${HERE}/?token=abc \n`, HERE)).toBe(`${HERE}/?token=abc`);
});

test("pastedLink refuses another host or port, a link without a token, and words that are not a link", () => {
	expect(pastedLink("http://evil.example/?token=abc", HERE)).toBeNull();
	expect(pastedLink("http://192.168.1.10:9000/?token=abc", HERE)).toBeNull();
	expect(pastedLink(`${HERE}/`, HERE)).toBeNull();
	expect(pastedLink(`${HERE}/?token=`, HERE)).toBeNull();
	expect(pastedLink("not a link", HERE)).toBeNull();
	expect(pastedLink("javascript:alert(1)//?token=x", HERE)).toBeNull();
});

test("helloHeaders sends the sign-in only when there is one, and the origin always", () => {
	expect(helloHeaders(null, HERE)).toEqual({ [ORIGIN_HEADER]: HERE });
	expect(helloHeaders("s", HERE)).toEqual({ [SIGNIN_HEADER]: "s", [ORIGIN_HEADER]: HERE });
});

test("isSigninReason tells a reason from a bridge", () => {
	expect(isSigninReason("lost")).toBe(true);
});
