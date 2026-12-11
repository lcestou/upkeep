import type { Bridge, EngineEvent, Requests } from "../../shared/types";
import type { FixtureVariant } from "./fixture";
import type { SystemVariant } from "./fixture-system";
import { SIGNIN_KEY } from "../../shared/browser";
import { SIGNIN_REASONS } from "./signin";
import type { SigninReason } from "./signin";
import type { WebPage } from "./web-bridge";

// The main process binds this schema in src/bun/rpc.ts; its answers live in src/bun/requests.ts.
export type UpkeepRPC = {
	bun: { requests: Requests; messages: Record<string, never> };
	webview: { requests: Record<string, never>; messages: { event: EngineEvent } };
};

const VARIANTS: Array<FixtureVariant> = ["default", "empty", "checking", "problems", "many", "built", "none", "calm"];

const SELF_PHASES = [
	"available",
	"preparing",
	"ready",
	"restarting",
	"failed",
	"rolled-back",
	"updated",
	"managed",
] as const;

const RATES = ["out", "signed", "soon"] as const;
const BROWSER_PORTS = ["taken", "failed", "starting"] as const;

const SYSTEM_VARIANTS: Array<SystemVariant> = [
	"off",
	"show",
	"checking",
	"empty",
	"missing",
	"failed",
	"gl",
	"apt",
	"dnf",
	"pacman",
	"install",
	"refuse",
	"firmware",
	"snapshot-fail",
];

// Requests that wait on real work (a download, a restore, a scan, an icon pulled out of an AppImage) get five minutes; the engine has its own step limits.
const LONG: ReadonlySet<string> = new Set([
	"restore",
	"restartApp",
	"install",
	"suggest",
	"scan",
	"addApps",
	"appIcon",
]);

const SHORT_MS = 15_000;
const LONG_MS = 300_000;

/** Copies text in a page that may be plain http, where the clipboard API is missing; iOS copies only a selected range. */
async function copyText(text: string): Promise<boolean> {
	if (globalThis.isSecureContext && navigator.clipboard) {
		try {
			await navigator.clipboard.writeText(text);

			return true;
		} catch {
			// Refused: fall back to the selection.
		}
	}

	const ta = document.createElement("textarea");
	ta.value = text;
	ta.readOnly = true;
	ta.style.position = "fixed";
	ta.style.opacity = "0";
	document.body.append(ta);
	ta.select();
	ta.setSelectionRange(0, ta.value.length);
	const ok = document.execCommand("copy");
	ta.remove();

	return ok;
}

/** The real page, for the browser adapter. */
function realPage(): WebPage {
	return {
		fetch: (url, init) => fetch(url, init),
		socket: (url, protocols) => new WebSocket(url, protocols),
		storage: () => {
			try {
				return localStorage.getItem(SIGNIN_KEY);
			} catch {
				return null;
			}
		},
		open: () => window.open("", "_blank"),
		copy: copyText,
		languages: () => navigator.languages,
		location,
		clearHash: () => history.replaceState(null, "", location.pathname + location.search),
	};
}

/**
 * Picks the fixture bridge when the URL asks for one (a plain browser, the specs), else the real Electrobun channel.
 * Unknown fixture names fall back to the default variant. A browser served by Upkeep gets the web adapter, or the
 * sign-in reason when it is not signed in; `?signin=<reason>` shows that page directly, for the specs and the dev server.
 */
export async function getBridge(): Promise<Bridge | SigninReason> {
	// Served by Upkeep's own server to a browser: the server adds this marker; the real window's page never has it.
	// First, so the served page never runs the fixture or a ?signin page.
	if (document.querySelector('meta[name="upkeep-place"][content="browser"]')) {
		const { openWeb } = await import("./web-bridge");

		return openWeb(realPage(), (name) => (LONG.has(name) ? LONG_MS : SHORT_MS));
	}

	const query = new URLSearchParams(location.search);
	const signin = SIGNIN_REASONS.find((r) => r === query.get("signin"));

	if (signin) {
		return signin;
	}

	if (query.has("fixture")) {
		const { createFixture } = await import("./fixture");
		const asked = query.get("fixture") ?? "";
		const variant = VARIANTS.find((v) => v === asked) ?? "default";
		const buttons = query.get("buttons");
		const system = SYSTEM_VARIANTS.find((v) => v === query.get("system"));

		return createFixture({
			variant,
			speed: Number(query.get("speed")) || 1,
			fail: query.get("fail") ?? undefined,
			buttons: buttons === "right" || buttons === "left" ? buttons : undefined,
			frame: query.get("frame") === "system" ? "system" : "own",
			corners: query.get("corners") === "square" ? "square" : "rounded",
			noHistory: query.get("history") === "none",
			system,
			cleanup: query.get("cleanup") === "on" ? "on" : undefined,
			scan: query.get("scan") === "unknown" ? "unknown" : query.get("scan") === "also" ? "also" : undefined,
			self: SELF_PHASES.find((v) => v === query.get("self")),
			selfTestFails: query.get("selftest") === "fail",
			rate: RATES.find((r) => r === query.get("rate")),
			token: query.get("token") === "refused" ? "refused" : undefined,
			webhook: query.get("webhook") === "import" ? "import" : undefined,
			quiet: query.get("quiet") === "cut" ? "cut" : query.get("quiet") === "root" ? "root" : undefined,
			notes: query.get("notes") === "long" ? "long" : undefined,
			reader: (["on", "none", "fail"] as const).find((r) => r === query.get("reader")),
			power: query.get("power") === "no" ? "no" : undefined,
			browser: query.get("browser") === "on" ? true : undefined,
			browserPort: BROWSER_PORTS.find((v) => v === query.get("browserport")),
			newLink: query.get("newlink") === "fail" ? "fail" : undefined,
			unticked: query.get("unticked")?.split(",").filter(Boolean),
			icons: query.get("icons") === "none" ? "none" : undefined,
			iconSwap: query.get("iconswap") === "cursor" ? "cursor" : undefined,
		});
	}

	// Loaded only in the real window: a plain browser has no host socket to connect to.
	const { Electroview } = await import("electrobun/view");
	const listeners = new Set<(e: EngineEvent) => void>();

	const rpc = Electroview.defineRPC<UpkeepRPC>({
		maxRequestTime: SHORT_MS,
		handlers: {
			requests: {},
			messages: { event: (e) => listeners.forEach((l) => l(e)) },
		},
	});

	const electroview = new Electroview({ rpc });

	return {
		request<K extends keyof Requests>(name: K, params: Requests[K]["params"]) {
			const live = electroview.rpc ?? rpc;

			// SAFETY: the framework types each request separately; the schema in UpkeepRPC gives every key this one signature.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the framework's request types are conditionals TypeScript cannot settle for a generic K, and the calls cannot be checked at run time
			const call = live.request[name] as (
				p: Requests[K]["params"],
				options: { maxRequestTime: number },
			) => Promise<Requests[K]["response"]>;

			return call(params, { maxRequestTime: LONG.has(name) ? LONG_MS : SHORT_MS });
		},
		onEvent(listener) {
			listeners.add(listener);

			return () => {
				listeners.delete(listener);
			};
		},
	};
}
