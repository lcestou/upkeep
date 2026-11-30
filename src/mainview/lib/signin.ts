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
