import type { Bridge } from "../../shared/types";

/** Why a browser shows the sign-in page instead of the window. Its own file, so bridge.ts reads it without the adapter. */
export const SIGNIN_REASONS = ["no-link", "wrong-link", "wait", "signed-out", "unknown-address", "lost"] as const;
export type SigninReason = (typeof SIGNIN_REASONS)[number];

/** Whether getBridge answered a reason to show the sign-in page rather than a bridge. */
export function isSigninReason(v: Bridge | SigninReason): v is SigninReason {
	return SIGNIN_REASONS.some((r) => r === v);
}
