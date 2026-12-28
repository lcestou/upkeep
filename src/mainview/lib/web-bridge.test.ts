import { expect, test } from "bun:test";
import type { Bridge, EngineEvent, Requests } from "../../shared/types";
import { helloHeaders, isSigninReason } from "./signin";
import { openWeb } from "./web-bridge";
import type { WebPage } from "./web-bridge";
import { failure, nth } from "../../engine/testkit";

/** A socket the test drives: it records what is sent and fires what the test says the server did. */
class FakeSocket {
	sent: Array<string> = [];
	url: string;
	protocols: Array<string>;
	handlers: Record<string, Array<(e: { data: unknown; code: number }) => void>> = {};
	constructor(url: string, protocols: Array<string>) {
		this.url = url;
		this.protocols = protocols;
	}
	addEventListener(type: string, fn: (e: { data: unknown; code: number }) => void) {
		(this.handlers[type] ??= []).push(fn);
	}
	send(frame: string) {
		this.sent.push(frame);
	}
	close() {
		this.fire("close", { code: 1006 });
	}
	fire(type: string, e: { data?: string; code?: number } = {}) {
		for (const fn of this.handlers[type] ?? []) {
			fn({ data: e.data, code: e.code ?? 1000 });
		}
	}
	reply(id: number, value: Requests[keyof Requests]["response"]) {
		this.fire("message", { data: JSON.stringify({ id, ok: true, value }) });
	}
}

/** A page with a stored sign-in, a /hello answer and a fake socket; what it did is in `did`. */
function page(over: { hello?: Response | "throw"; stored?: string | null; hash?: string; copied?: boolean } = {}) {
	const did: Array<string> = [];
	const sockets: Array<FakeSocket> = [];
	const shown: Array<() => void> = [];
	const tab = { opener: {}, location: { href: "" }, closed: false, close: () => void did.push("tab closed") };

	const p: WebPage = {
		fetch: async (url, init) => {
			did.push(`fetch ${url} ${JSON.stringify(init.headers)}`);

			if (over.hello === "throw") {
				throw new Error("offline");
			}

			return over.hello ?? Response.json({ signedIn: true, stale: false });
		},
		socket: (url, protocols) => {
			const s = new FakeSocket(url, protocols);
			sockets.push(s);

			return s;
		},
		storage: () => (over.stored === undefined ? "SIGNIN" : over.stored),
		open: () => (did.push("tab opened"), tab),
		copy: async (text) => (did.push(`copy ${text}`), over.copied ?? true),
		languages: () => ["pl-PL", "en"],
		location: {
			hash: over.hash ?? "",
			host: "192.168.1.194:8753",
			protocol: "http:",
			origin: "http://192.168.1.194:8753",
		},
		clearHash: () => void did.push("hash cleared"),
		onShown: (fn) => void shown.push(fn),
	};

	return { p, did, sockets, tab, shown };
}

const limit = () => 50;

/** The bridge openWeb answered, failing the test when it answered a reason. */
async function bridgeOf(p: WebPage): Promise<Bridge> {
	const b = await openWeb(p, limit);

	if (typeof b === "string") {
		throw new Error(`signed out: ${b}`);
	}

	return b;
}

test("the reason comes from the jump's hash first, then from /hello", async () => {
	expect(await openWeb(page({ hello: new Response("", { status: 421 }) }).p, limit)).toBe("unknown-address");
	expect(await openWeb(page({ hello: "throw" }).p, limit)).toBe("lost");
	expect(await openWeb(page({ hello: new Response("", { status: 500 }) }).p, limit)).toBe("lost");
	expect(await openWeb(page({ hello: Response.json({ signedIn: false, stale: true }) }).p, limit)).toBe("signed-out");
	expect(await openWeb(page({ hello: Response.json({ signedIn: false, stale: false }) }).p, limit)).toBe("no-link");
	expect(await openWeb(page({ stored: null }).p, limit)).toBe("no-link");
	const wait = page({ hash: "#wait", hello: Response.json({ signedIn: false, stale: true }) });
	expect(await openWeb(wait.p, limit)).toBe("wait");
	expect(wait.did).toContain("hash cleared");
	expect(await openWeb(page({ hash: "#wrong-link" }).p, limit)).toBe("wrong-link");
	expect(await openWeb(page({ hello: new Response("not json") }).p, limit)).toBe("no-link");
});

test("the stored sign-in goes out as a header to /hello and as the subprotocol beside upkeep", async () => {
	const { p, did, sockets } = page();
	await bridgeOf(p);
	expect(did[0]).toBe('fetch /hello {"X-Upkeep-Signin":"SIGNIN","X-Upkeep-Origin":"http://192.168.1.194:8753"}');
	expect(sockets[0]?.url).toBe("ws://192.168.1.194:8753/rpc");
	expect(sockets[0]?.protocols).toEqual(["upkeep", "s.SIGNIN"]);
	const https = page();
	https.p.location.protocol = "https:";
	await bridgeOf(https.p);
	expect(https.sockets[0]?.url.startsWith("wss://")).toBe(true);
});

test("requests wait for the socket, go out in order, and each reply resolves its own request", async () => {
	const { p, sockets } = page();
	const b = await bridgeOf(p);
	const s = nth(sockets, 0);
	const check = b.request("check", {});
	const snap = b.request("history", { limit: 5 });
	expect(s.sent).toEqual([]);
	s.fire("open");
	expect(s.sent).toEqual([
		JSON.stringify({ id: 1, name: "check", params: {} }),
		JSON.stringify({ id: 2, name: "history", params: { limit: 5 } }),
	]);
	s.reply(2, []);
	s.reply(1, { started: true });
	expect(await check).toEqual({ started: true });
	expect(await snap).toEqual([]);
	const failing = b.request("stopNow", {});
	s.fire("message", { data: JSON.stringify({ id: 3, ok: false, error: "boom" }) });
	expect(await failure(failing)).toContain("boom");
	s.fire("message", { data: "not json" });
	s.fire("message", { data: JSON.stringify({ id: 99, ok: true, value: {} }) });
	expect(await failure(b.request("scan", {}))).toContain("scan timed out");
});

test("events reach every listener until it unsubscribes", async () => {
	const { p, sockets } = page();
	const b = await bridgeOf(p);
	const got: Array<EngineEvent> = [];
	const off = b.onEvent((e) => void got.push(e));
	const s = nth(sockets, 0);
	s.fire("message", { data: JSON.stringify({ event: { type: "removed", key: "a" } }) });
	off();
	s.fire("message", { data: JSON.stringify({ event: { type: "removed", key: "b" } }) });
	expect(got).toEqual([{ type: "removed", key: "a" }]);
});

test("copy, languages and the window buttons are answered in the page and never sent", async () => {
	const { p, did, sockets } = page({ copied: false });
	const b = await bridgeOf(p);
	const s = nth(sockets, 0);
	s.fire("open");
	expect(await b.request("copy", { text: "link" })).toEqual({ ok: false });
	expect(await b.request("languages", {})).toEqual(["pl-PL", "en"]);
	expect(await b.request("window", { op: "close" })).toEqual({ ok: false });
	expect(did).toContain("copy link");
	expect(s.sent).toEqual([]);
});

test("a web link opens its tab before the reply, then goes to the reply's page, or closes without one", async () => {
	const { p, did, sockets, tab } = page();
	const b = await bridgeOf(p);
	const s = nth(sockets, 0);
	s.fire("open");
	const opening = b.request("open", { what: "release", key: "fd" });
	expect(did.at(-1)).toBe("tab opened");
	s.reply(1, { ok: true, url: "https://github.com/x/releases/tag/v1" });
	expect(await opening).toEqual({ ok: true, url: "https://github.com/x/releases/tag/v1" });
	expect(tab.location.href).toBe("https://github.com/x/releases/tag/v1");
	expect(tab.opener).toBeNull();
	const none = b.request("open", { what: "manifest" });
	s.reply(2, { ok: false });
	expect(await none).toEqual({ ok: false });
	expect(did.at(-1)).toBe("tab closed");
	const failed = b.request("open", { what: "repo" });
	s.fire("message", { data: JSON.stringify({ id: 3, ok: false, error: "no" }) });
	expect(await failed).toEqual({ ok: false });
});

test("a close says signed out for 4401 and lost for anything else, once, and ends what was waiting", async () => {
	const out = page();
	const b = await bridgeOf(out.p);
	const why: Array<string> = [];
	b.onClosed?.((w) => void why.push(w));
	const waiting = b.request("check", {});
	out.sockets[0]?.fire("close", { code: 4401 });
	out.sockets[0]?.fire("close", { code: 1006 });
	expect(why).toEqual(["signed-out"]);
	expect(await failure(waiting)).toContain("connection closed");
	const lost = page();
	const b2 = await bridgeOf(lost.p);
	const why2: Array<string> = [];
	b2.onClosed?.((w) => void why2.push(w));
	lost.sockets[0]?.fire("close", { code: 1006 });
	expect(why2).toEqual(["lost"]);
});

test("a sign-in reason is told apart from a bridge, and /hello is told the page's origin even with no sign-in", async () => {
	const { p } = page();
	expect(isSigninReason("wait")).toBe(true);
	expect(isSigninReason(await bridgeOf(p))).toBe(false);
	expect(helloHeaders(null, "http://x:1")).toEqual({ "X-Upkeep-Origin": "http://x:1" });
});

test("a tab shown again asks whether its line still lives: an answer keeps it, silence reads as lost", async () => {
	const { p, sockets, shown } = page();
	const b = await bridgeOf(p);
	const s = nth(sockets, 0);
	const why: Array<string> = [];
	b.onClosed?.((w) => void why.push(w));
	s.fire("open");
	const wake = nth(shown, 0);

	wake();
	expect(s.sent.length).toBe(1);
	s.reply(1, { phase: "none" });
	await Bun.sleep(80);
	expect(why).toEqual([]);

	wake();
	await Bun.sleep(80);
	expect(why).toEqual(["lost"]);
});
