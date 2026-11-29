import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** What a browser-access token is made of: 32 random bytes in base64url, 43 characters. */
export const BROWSER_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The subprotocol every browser offers and the server answers; the sign-in rides beside it as "s.<value>". */
export const SUBPROTOCOL = "upkeep";

/** A new token from the system's random source. Two calls never give the same one in practice (256 bits). */
export function newToken(): string {
	return randomBytes(32).toString("base64url");
}

/**
 * The value a signed-in browser keeps: an HMAC of the token, so the browser never holds the token itself and a new
 * token signs every browser out. It cannot sign one browser out alone.
 */
export function signinValue(token: string): string {
	return createHmac("sha256", token).update("upkeep-signin").digest("base64url");
}

/** Compares two secrets in constant time for equal lengths; a length mismatch is false at once. */
export function sameSecret(a: string, b: string): boolean {
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
}

/** The sign-in a WebSocket offered in Sec-WebSocket-Protocol, or null when it did not also offer SUBPROTOCOL. */
export function signinFromProtocols(header: string | null): string | null {
	const offered = (header ?? "").split(",").map((p) => p.trim());
	if (!offered.includes(SUBPROTOCOL)) return null;
	return offered.find((p) => p.startsWith("s."))?.slice(2) ?? null;
}

/** Whether the Host header names a host this Upkeep answers to. Absent is false. Compared lower-cased. */
export function hostAllowed(host: string | null, allowed: ReadonlySet<string>): boolean {
	return host !== null && allowed.has(host.toLowerCase());
}

/** Whether the Origin header is exactly one of the allowed origins. Absent, "null" and anything that is not an origin are false. */
export function originAllowed(origin: string | null, allowed: ReadonlySet<string>): boolean {
	if (origin === null) return false;
	try {
		return new URL(origin).origin === origin && allowed.has(origin.toLowerCase());
	} catch {
		return false;
	}
}

/**
 * Counts wrong tokens: max of them within windowMs pauses every token sign-in for pauseMs. Global, not per address,
 * because behind a proxy every request has the proxy's address; so one person's wrong links pause everyone's.
 */
export function createThrottle(max: number, windowMs: number, pauseMs: number, now: () => number) {
	let fails: number[] = [];
	let until = 0;
	return {
		/** True while sign-ins are paused; a paused try is not counted again. */
		paused: () => now() < until,
		/** Counts one wrong token; the max-th within windowMs starts the pause and clears the count. */
		fail(): void {
			const t = now();
			fails = [...fails.filter((f) => t - f < windowMs), t];
			if (fails.length >= max) {
				until = t + pauseMs;
				fails = [];
			}
		},
		/** Ends a pause and forgets the count: New link makes old guesses moot. */
		reset(): void {
			fails = [];
			until = 0;
		},
	};
}
