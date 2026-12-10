import { ORIGIN_HEADER, SIGNIN_HEADER } from "../../shared/browser";
import type { Bridge } from "../../shared/types";

/** Why a browser shows the sign-in page instead of the window. Its own file, so bridge.ts reads it without the adapter. */
export const SIGNIN_REASONS = ["no-link", "wrong-link", "wait", "signed-out", "unknown-address", "lost"] as const;

export type SigninReason = (typeof SIGNIN_REASONS)[number];

/** Whether getBridge answered a reason to show the sign-in page rather than a bridge. */
export function isSigninReason(v: Bridge | SigninReason): v is SigninReason {
	return SIGNIN_REASONS.some((r) => r === v);
}

/** What the page tells /hello: its sign-in when it has one, and its own origin, which the socket would check. */
export function helloHeaders(signin: string | null, origin: string): Record<string, string> {
	return signin ? { [SIGNIN_HEADER]: signin, [ORIGIN_HEADER]: origin } : { [ORIGIN_HEADER]: origin };
}

/**
 * Where a pasted sign-in link should open, or null to refuse it. Only a link to this same Upkeep (the page's own
 * origin) that carries a token is followed: a phone can then finish signing in without retyping the address, and a
 * pasted address of some other site never becomes a navigation from Upkeep's page. Spaces a copy picked up are trimmed.
 */
export function pastedLink(pasted: string, origin: string): string | null {
	let url: URL;

	try {
		url = new URL(pasted.trim());
	} catch {
		return null;
	}

	return url.origin === origin && url.searchParams.get("token") ? url.href : null;
}
