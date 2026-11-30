import { isIP } from "node:net";
import type { SecurityFix } from "../shared/types";
import type { FetchLike } from "./github";
import type { Counts } from "./status";
import type { Paths } from "./paths";
import { readWebhook } from "./store";

/** How long one notice may take before it is given up: a slow receiver never holds anything else back. */
export const NOTICE_TIMEOUT_MS = 10_000;

/** The IPv4 ranges a home network or this computer uses: loopback, the private ranges, link-local and CGNAT (Tailscale). */
const LOCAL_V4: Array<[number, number]> = [
	[0x7f_00_00_00, 8],
	[0x0a_00_00_00, 8],
	[0xac_10_00_00, 12],
	[0xc0_a8_00_00, 16],
	[0xa9_fe_00_00, 16],
	[0x64_40_00_00, 10],
];

/** Name endings that only resolve inside a home network (RFC 6762, RFC 8375 and the common router suffixes). */
const LOCAL_SUFFIXES = [".localhost", ".local", ".lan", ".home", ".home.arpa", ".internal"];

/**
 * Whether a URL's hostname is this computer or a home network: a private, loopback, link-local or CGNAT address, a
 * name with no dot (a LAN name such as "nas"), or a name ending in a home-only suffix. A public name that a person's
 * own DNS points inward reads as public: only the address itself is judged, never what it resolves to.
 */
export function onHomeNetwork(hostname: string): boolean {
	const host = hostname.toLowerCase().replaceAll(/^\[|\]$/g, "");

	if (isIP(host) === 4) {
		const n = host.split(".").reduce((a, p) => a * 256 + Number(p), 0);

		return LOCAL_V4.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits)));
	}

	if (isIP(host) === 6) {
		return host === "::1" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host);
	}

	return host === "localhost" || !host.includes(".") || LOCAL_SUFFIXES.some((s) => host.endsWith(s));
}

/**
 * Why text cannot take notices: "address" when it is not an http or https URL with a host, "plain" when it is http to
 * a host off the home network, where every hop would read the app list and any token in the address. null when it
 * can. Credentials in the URL (user:pass@) are allowed: some receivers take them there.
 */
export function addressProblem(text: string): "address" | "plain" | null {
	let url: URL;

	try {
		url = new URL(text.trim());
	} catch {
		return "address";
	}

	if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname || /\s/.test(text.trim())) {
		return "address";
	}

	return url.protocol === "http:" && !onHomeNetwork(url.hostname) ? "plain" : null;
}

/**
 * The address wherever Upkeep shows it (Settings, the log, an import's ask and its refusal, the command line):
 * scheme, host and port, which is what a person needs to judge where notices go, then "/…" when a path, query or
 * fragment follows, and "…@" for user info. Each of those can hold the secret: an ntfy topic works as a password,
 * a Discord or Slack webhook keeps its token in the path, and a token may sit in the query. Text that is not a URL
 * shows as "…".
 */
export function maskAddress(text: string): string {
	try {
		const url = new URL(text.trim());
		const user = url.username || url.password ? "…@" : "";
		const rest = url.pathname !== "/" || url.search !== "" || url.hash !== "";

		return `${url.protocol}//${user}${url.host}${rest ? "/…" : "/"}`;
	} catch {
		return "…";
	}
}

/** One app in a notice: a ready one's versions, or a run's result for it. */
export type NoticeApp = {
	key: string;
	name: string;
	installed?: string | null;
	latest?: string | null;
	from?: string | null;
	to?: string | null;
	result?: string;
	detail?: string;
	/** A ready app's update fixes a security problem. */
	security?: SecurityFix;
};

/** The JSON a notice address gets: title and message for a person, the rest for a program. */
export type NoticeBody = {
	title: string;
	message: string;
	event: "ready" | "run";
	host: string;
	version: string;
	counts: Counts;
	apps: Array<NoticeApp>;
	/** "high" on a ready notice when an update in it fixes a security problem; absent on every other notice. */
	priority?: "high";
};

/** What createNoticeSender hands back: one send per notice, true when the receiver took it. */
export type NoticeSender = { send(body: NoticeBody): Promise<boolean> };

/**
 * Text with every spelling of address replaced by its mask: as written, as the URL parser normalises it, and that
 * form without its scheme, so an error that quotes the request's URL cannot carry the query or path into a log.
 */
function scrub(text: string, address: string): string {
	const masked = maskAddress(address);
	let spellings = [address.trim()];

	try {
		const url = new URL(address.trim());
		spellings = [...spellings, url.href, url.href.slice(url.protocol.length + 2)];
	} catch {
		// not a URL: only the text as written can appear
	}

	return spellings
		.filter((s) => s !== "")
		.toSorted((a, b) => b.length - a.length)
		.reduce((out, s) => out.replaceAll(s, masked), text);
}

/** What createNoticeSender needs: where the address is kept, the network, and where a failure is written. */
export type NoticeDeps = { paths: Paths; fetch: FetchLike; log: (line: string) => void; timeoutMs?: number };

/**
 * Posts notices to the kept address, one try each. A failure (no answer in timeoutMs, a refused connection, an answer
 * other than 2xx, a redirect, which is refused so an https address can never be sent on to http) is logged once with
 * the masked address; later failures to the same address stay quiet until a notice goes through again, and a
 * new address's first failure is logged. send never throws, and the
 * callers do not await it, so a check or run never waits on the receiver. No address kept, or one that no longer
 * passes addressProblem (a hand-edited file), sends nothing.
 */
export function createNoticeSender(deps: NoticeDeps): NoticeSender {
	// The addresses whose last notice failed: a new address's first failure is always logged.
	const failing = new Set<string>();

	return {
		async send(body) {
			const address = readWebhook(deps.paths);

			// A removed or replaced address leaves its streak behind, so its failures are logged again if it comes back.
			for (const a of failing) {
				if (a !== address) {
					failing.delete(a);
				}
			}

			if (!address || addressProblem(address)) {
				return false;
			}

			let why: string | null = null;

			try {
				// ntfy reads its priority from this header, which the message template leaves alone; others ignore it.
				const priority: Record<string, string> = body.priority ? { "X-Priority": body.priority } : {};

				const res = await deps.fetch(address, {
					method: "POST",
					headers: { "Content-Type": "application/json", ...priority },
					body: JSON.stringify(body),
					redirect: "error",
					signal: AbortSignal.timeout(deps.timeoutMs ?? NOTICE_TIMEOUT_MS),
				});

				if (!res.ok) {
					why = `it answered HTTP ${res.status}`;
				}
			} catch (error) {
				why = error instanceof Error ? error.message : String(error);
			}

			if (why === null) {
				failing.delete(address);

				return true;
			}

			// An error that quotes the address must not put its secret in the log.
			if (!failing.has(address)) {
				deps.log(`Could not send the notice to ${maskAddress(address)}: ${scrub(why, address)}`);
			}

			failing.add(address);

			return false;
		},
	};
}
