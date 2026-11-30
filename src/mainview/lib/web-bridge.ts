import { JUMP_WAIT, JUMP_WRONG_LINK, SIGNED_OUT_CODE } from "../../shared/browser";
import type { Bridge, EngineEvent, Requests } from "../../shared/types";
import { helloHeaders } from "./signin";
import type { SigninReason } from "./signin";

/** What the adapter needs from the page, so tests pass fakes: fetch, the socket, storage, a new tab and the clipboard. */
export type WebPage = {
	fetch: (url: string, init: RequestInit) => Promise<Response>;
	socket: (url: string, protocols: Array<string>) => WebSocket;
	/** The sign-in this browser keeps, or null. */
	storage: () => string | null;
	/** A new tab, opened inside the click that asked for it. */
	open: () => Window | null;
	copy: (text: string) => Promise<boolean>;
	languages: () => ReadonlyArray<string>;
	location: { hash: string; host: string; protocol: string; origin: string };
	/** Drops the hash the sign-in page jumped to, so a reload does not show it again. */
	clearHash: () => void;
};

/** Any request's params and response, as they travel over the socket. */
type AnyParams = Requests[keyof Requests]["params"];

type AnyResponse = Requests[keyof Requests]["response"];

/** A reply or a push from the server, as it sends them. */
type Frame = { id?: number; ok?: boolean; value?: AnyResponse; error?: string; event?: EngineEvent };

/** One request waiting for its reply. */
type Waiting = { resolve: (v: AnyResponse) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

/** The reason the sign-in page jumped here with, if any. */
function hashReason(hash: string): SigninReason | null {
	if (hash === JUMP_WAIT) {
		return "wait";
	}

	if (hash === JUMP_WRONG_LINK) {
		return "wrong-link";
	}

	return null;
}

/**
 * Asks /hello, then opens the WebSocket. A browser that is not signed in gets the reason to show instead of a bridge:
 * the reason the sign-in page jumped with first, then "signed-out" for a sign-in that no longer matches, else "no-link".
 */
export async function openWeb(
	page: WebPage,
	timeoutFor: (name: keyof Requests) => number,
): Promise<Bridge | SigninReason> {
	const fromHash = hashReason(page.location.hash);

	if (page.location.hash !== "") {
		page.clearHash();
	}

	const value = page.storage();
	let hello: Response;

	try {
		hello = await page.fetch("/hello", { cache: "no-store", headers: helloHeaders(value, page.location.origin) });
	} catch {
		return "lost";
	}

	if (hello.status === 421) {
		return "unknown-address";
	}

	if (!hello.ok) {
		return "lost";
	}

	// SAFETY: /hello is Upkeep's own server; it answers this shape, and anything else reads as not signed in.
	const said = (await hello.json().catch(() => ({}))) as { signedIn?: boolean; stale?: boolean };

	if (fromHash) {
		return fromHash;
	}

	if (said.signedIn !== true || value === null) {
		return said.stale === true ? "signed-out" : "no-link";
	}

	return connect(page, value, timeoutFor);
}

/**
 * The bridge over the WebSocket. Requests sent before it opens wait their turn; copy, languages and the window buttons
 * are answered in the page and never sent; a web link opens in a tab taken inside the click, which Safari requires.
 */
function connect(page: WebPage, value: string, timeoutFor: (name: keyof Requests) => number): Bridge {
	const scheme = page.location.protocol === "https:" ? "wss" : "ws";
	const ws = page.socket(`${scheme}://${page.location.host}/rpc`, ["upkeep", `s.${value}`]);
	const queue: Array<string> = [];
	const waiting = new Map<number, Waiting>();
	const listeners = new Set<(e: EngineEvent) => void>();
	const closers: Array<(why: "signed-out" | "lost") => void> = [];
	let isOpen = false;
	let closed: "signed-out" | "lost" | null = null;
	let next = 1;

	ws.addEventListener("open", () => {
		isOpen = true;

		for (const frame of queue.splice(0)) {
			ws.send(frame);
		}
	});
	ws.addEventListener("message", (e) => {
		let f: Frame;

		try {
			// SAFETY: Upkeep's own server sends only replies and pushes of this shape.
			f = JSON.parse(String(e.data)) as Frame;
		} catch {
			return;
		}

		if (f.event) {
			for (const l of listeners) {
				l(f.event);
			}

			return;
		}

		const w = f.id === undefined ? undefined : waiting.get(f.id);

		if (!w || f.id === undefined) {
			return;
		}

		waiting.delete(f.id);
		clearTimeout(w.timer);

		if (f.ok && f.value !== undefined) {
			w.resolve(f.value);
		} else {
			w.reject(new Error(f.error ?? "failed"));
		}
	});
	ws.addEventListener("close", (e) => {
		if (closed) {
			return;
		}

		closed = e.code === SIGNED_OUT_CODE ? "signed-out" : "lost";

		for (const [, w] of waiting) {
			clearTimeout(w.timer);
			w.reject(new Error("connection closed"));
		}

		waiting.clear();

		for (const fn of closers) {
			fn(closed);
		}
	});

	/** Sends one request and waits for its own reply, or its time limit. */
	function send(name: keyof Requests, params: AnyParams): Promise<AnyResponse> {
		const id = next++;

		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				waiting.delete(id);
				reject(new Error(`${name} timed out`));
			}, timeoutFor(name));

			waiting.set(id, { resolve, reject, timer });
			const frame = JSON.stringify({ id, name, params });

			if (isOpen) {
				ws.send(frame);
			} else {
				queue.push(frame);
			}
		});
	}

	/** A web link: the tab opens now, inside the click, and goes to the page the reply names, or closes. */
	async function openLink(params: Requests["open"]["params"]): Promise<Requests["open"]["response"]> {
		const tab = page.open();
		// SAFETY: the server answers open with open's response.
		const r = (await send("open", params).catch(() => ({ ok: false }))) as Requests["open"]["response"];

		if (r.url && tab) {
			tab.opener = null;
			tab.location.href = r.url;
		} else {
			tab?.close();
		}

		return r;
	}

	/** One request, answered in the page or sent. */
	async function answer(name: keyof Requests, params: AnyParams): Promise<AnyResponse> {
		if (name === "copy") {
			// SAFETY: the name is copy, so the params are copy's.
			const { text } = params as Requests["copy"]["params"];

			return { ok: await page.copy(text) };
		}

		if (name === "languages") {
			return [...page.languages()];
		}

		if (name === "window") {
			return { ok: false };
		}

		if (name === "open") {
			// SAFETY: the name is open, so the params are open's.
			const link = params as Requests["open"]["params"];

			return openLink(link);
		}

		return send(name, params);
	}

	return {
		browser: true,
		request<K extends keyof Requests>(name: K, params: Requests[K]["params"]): Promise<Requests[K]["response"]> {
			// SAFETY: answer gives each name its own response: the server answers by name, and the page's answers match.
			return answer(name, params);
		},
		onEvent(listener) {
			listeners.add(listener);

			return () => {
				listeners.delete(listener);
			};
		},
		onClosed(listener) {
			closers.push(listener);
		},
	};
}
