import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import { failure, tempHome } from "../engine/testkit";
import type { BrowserAccessView, RequestHandlers } from "../shared/types";
import type { NetworkFacts } from "./web-access";
import { signinValue } from "./web-auth";
import { createBrowserAccess } from "./web-server";
import type { BrowserAccess } from "./web-server";

let t: ReturnType<typeof tempHome>;
let made: Array<BrowserAccess> = [];
let held: Array<{ stop: (closeActive?: boolean) => void }> = [];

beforeEach(() => {
	t = tempHome("web-server");
	made = [];
	held = [];
});

afterEach(() => {
	for (const a of made) {
		a.set({ on: false });
	}

	for (const h of held) {
		h.stop(true);
	}

	t.cleanup();
});

/** A port nothing listens on right now. */
function freePort(): number {
	const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
	const port = probe.port ?? 0;
	void probe.stop(true);

	return port;
}

/** Waits ms. */
const wait = (ms: number) =>
	new Promise((r) => {
		setTimeout(r, ms);
	});

/** One IPv4 entry as networkInterfaces() gives it. */
function v4(address: string): NetworkInterfaceInfo {
	return { address, netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: null };
}

/** Handlers that answer a few requests and throw on one; the server never looks inside them. */
function fakeHandlers(): RequestHandlers {
	// SAFETY: the server only looks names up and calls them; the test calls only these three.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a fake of three handlers stands in for all of them
	return {
		check: () => ({ started: true }),
		stopNow: () => {
			throw new Error("boom");
		},
		snapshot: () => ({ apps: [] }),
	} as unknown as RequestHandlers;
}

/** Browser access over a temp home and a temp built view, with a network the test can change. */
function make(over: { tries?: number } = {}) {
	const viewDir = join(t.dir, "view");
	mkdirSync(join(viewDir, "assets"), { recursive: true });
	writeFileSync(
		join(viewDir, "index.html"),
		'<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>Upkeep</title></head><body></body></html>',
	);
	writeFileSync(join(viewDir, "assets", "a.js"), "export {};");
	const net: NetworkFacts = { interfaces: {}, routeText: "", hostname: "desk" };
	const log: Array<string> = [];
	const seen: Array<BrowserAccessView> = [];

	const a = createBrowserAccess({
		paths: t.paths,
		viewDir,
		handlersFor: fakeHandlers,
		network: () => net,
		now: Date.now,
		log: (l) => void log.push(l),
		retry: { tries: over.tries ?? 3, ms: 20 },
	});

	a.subscribe((v) => void seen.push(v));
	made.push(a);

	return { a, net, log, seen };
}

/** On, at a free port; answers the base address and the token from the link. */
function on(a: BrowserAccess) {
	const port = freePort();
	const v = a.set({ on: true, port });
	const token = new URL(v.link ?? "http://x/").searchParams.get("token") ?? "";

	return { port, base: `http://127.0.0.1:${port}`, token, signin: signinValue(token) };
}

/** A WebSocket to /rpc with the given Origin and subprotocols, with its messages and how it closed. */
function socket(port: number, origin: string, protocols: Array<string>) {
	const messages: Array<string> = [];

	// SAFETY: Bun's WebSocket takes headers and protocols in its options object; the DOM type knows only the protocol list.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the DOM's WebSocket type shadows Bun's, which takes headers in its options
	const ws = new WebSocket(`ws://127.0.0.1:${port}/rpc`, {
		headers: { origin },
		protocols,
	} as unknown as Array<string>);

	ws.addEventListener("message", (e) => void messages.push(String(e.data)));

	const opened = new Promise<boolean>((resolve) => {
		ws.addEventListener("open", () => resolve(true));
		ws.addEventListener("error", () => resolve(false));
	});

	const closed = new Promise<number>((resolve) => {
		ws.addEventListener("close", (e) => resolve(e.code));
	});

	return { ws, messages, opened, closed };
}

test("off binds nothing; on binds, makes a 0600 token and tells the window the link", async () => {
	const { a, seen } = make();
	expect(a.view()).toMatchObject({ on: false, status: "off", link: null, browsers: 0 });
	const { base, token } = on(a);
	expect(token).toHaveLength(43);
	expect(statSync(join(t.paths.state, "browser-token")).mode & 0o777).toBe(0o600);
	expect(a.view().status).toBe("listening");
	expect(seen.at(-1)?.link).toContain("?token=");
	expect((await fetch(`${base}/hello`)).status).toBe(200);
});

test("a port or address that does not read as one changes nothing; newLink while off changes nothing", () => {
	const { a } = make();
	expect(a.set({ port: 80 })).toMatchObject({ problem: "port", port: 8753 });
	expect(a.set({ address: "ftp://x" })).toMatchObject({ problem: "address", address: null });
	expect(a.set({ address: "https://upkeep.example.com/" }).address).toBe("https://upkeep.example.com");
	expect(a.set({ address: "" }).address).toBeNull();
	expect(a.newLink()).toMatchObject({ on: false, link: null });
});

test("a taken port retries, then says taken; off during the retries leaves nothing listening", async () => {
	const port = freePort();
	const holder = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("other") });
	held.push(holder);
	const { a, log } = make({ tries: 3 });
	expect(a.set({ on: true, port }).status).toBe("starting");
	await wait(120);
	expect(a.view().status).toBe("taken");
	expect(log).toContain(`browser access: port ${port} is taken`);
	const b = make({ tries: 5 }).a;
	b.set({ on: true, port });
	b.set({ on: false });
	void holder.stop(true);
	await wait(150);
	await failure(fetch(`http://127.0.0.1:${port}/hello`));
});

test("a state folder that cannot be written is failed, never a throw", () => {
	const { a } = make();
	mkdirSync(t.paths.state, { recursive: true });
	chmodSync(t.paths.state, 0o500);

	try {
		const v = a.set({ on: true, port: freePort() });
		expect(v.status).toBe("failed");
		expect(v.detail).toBe("EACCES");
	} finally {
		chmodSync(t.paths.state, 0o700);
	}
});

test("the view is served to anyone with the marker, the CSP and no framing; other methods and paths are refused", async () => {
	const { a } = make();
	const { base } = on(a);
	const page = await fetch(`${base}/`);
	expect(page.status).toBe(200);
	const html = await page.text();
	expect(html.split('<meta name="upkeep-place" content="browser">').length).toBe(2);
	expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
	expect(page.headers.get("x-frame-options")).toBe("DENY");
	// The view's own viewport line passes through: the view lays itself out for a phone's width.
	expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1.0" />');
	expect(html).not.toContain("width=760");
	expect(await (await fetch(`${base}/index.html`)).text()).toBe(html);
	expect((await fetch(`${base}/`, { method: "POST" })).status).toBe(405);
	expect((await fetch(`${base}/assets/a.js`)).status).toBe(200);
	expect((await fetch(`${base}/assets/..%2fx`)).status).toBe(404);
	expect((await fetch(`${base}/assets/.env`)).status).toBe(404);
	expect((await fetch(`${base}/assets/none.js`)).status).toBe(404);
	expect((await fetch(`${base}/elsewhere`)).status).toBe(404);
});

test("text assets go gzipped to a browser that takes gzip, plain to one that does not; fonts never", async () => {
	const { a } = make();
	const { base } = on(a);
	const script = "export const words = '".concat("upkeep ".repeat(400), "';\n");
	writeFileSync(join(t.dir, "view", "assets", "big.js"), script);
	writeFileSync(join(t.dir, "view", "assets", "f.woff2"), "wOF2 not really");

	/** The asset as the server sends it, undecoded, with the given Accept-Encoding. */
	const raw = (name: string, accept: string) =>
		fetch(`${base}/assets/${name}`, { headers: { "Accept-Encoding": accept }, decompress: false });

	const packed = await raw("big.js", "gzip, deflate, br");
	expect(packed.headers.get("content-encoding")).toBe("gzip");
	expect(packed.headers.get("vary")).toBe("Accept-Encoding");
	expect(packed.headers.get("content-type")).toContain("javascript");
	expect(packed.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
	expect(packed.headers.get("x-content-type-options")).toBe("nosniff");
	const bytes = new Uint8Array(await packed.arrayBuffer());
	expect(bytes.length).toBeLessThan(script.length);
	expect(new TextDecoder().decode(Bun.gunzipSync(bytes))).toBe(script);
	// The second ask is served from the copy already made.
	expect(new Uint8Array(await (await raw("big.js", "gzip")).arrayBuffer())).toEqual(bytes);

	const plain = await Promise.all(["identity", "br", "gzip;q=0, *"].map((accept) => raw("big.js", accept)));
	expect(plain.map((r) => [r.headers.get("content-encoding"), r.headers.get("vary")])).toEqual(
		Array.from({ length: 3 }, () => [null, "Accept-Encoding"]),
	);
	expect(await Promise.all(plain.map((r) => r.text()))).toEqual([script, script, script]);

	const font = await raw("f.woff2", "gzip");
	expect(font.headers.get("content-encoding")).toBeNull();
	expect(await font.text()).toBe("wOF2 not really");
});

test("/hello says whether the sign-in is current, stale or missing, and refuses a host it does not know", async () => {
	const { a, net } = make();
	const { base, port, signin } = on(a);
	expect(await (await fetch(`${base}/hello`)).json()).toEqual({ signedIn: false, stale: false });
	expect(await (await fetch(`${base}/hello`, { headers: { "x-upkeep-signin": signin } })).json()).toEqual({
		signedIn: true,
		stale: false,
	});
	expect(await (await fetch(`${base}/hello`, { headers: { "x-upkeep-signin": "old" } })).json()).toEqual({
		signedIn: false,
		stale: true,
	});
	expect((await fetch(`${base}/hello`, { headers: { host: "evil.test" } })).status).toBe(421);
	// An address the PC gets after the start is known at once with the network setting.
	a.set({ listen: "network" });
	await wait(30);
	const host = { host: `192.168.7.7:${port}` };
	expect((await fetch(`http://127.0.0.1:${port}/hello`, { headers: host })).status).toBe(421);
	net.interfaces = { eth0: [v4("192.168.7.7")] };
	expect((await fetch(`http://127.0.0.1:${port}/hello`, { headers: host })).status).toBe(200);
});

test("a sign-in link writes the sign-in only for the current token, counts only page loads, and pauses after ten wrong", async () => {
	const { a } = make();
	const { base, token, signin } = on(a);
	const wrong = await (await fetch(`${base}/?token=wrong`)).text();
	expect(wrong).toContain('location.replace("/#wrong-link")');
	expect(wrong).not.toContain("localStorage");
	// A token of the right shape that is not the current one: only the comparison refuses it.
	expect(await (await fetch(`${base}/?token=${"A".repeat(43)}`)).text()).toContain('location.replace("/#wrong-link")');
	const image = { "sec-fetch-dest": "image" };

	const images = await Promise.all(
		Array.from({ length: 10 }, (_, i) => fetch(`${base}/?token=bad${i}`, { headers: image })),
	);

	expect(images.map((r) => r.status)).toEqual(Array.from({ length: 10 }, () => 400));
	const good = await (await fetch(`${base}/?token=${token}`)).text();
	expect(good).toContain(`localStorage.setItem("upkeep-signin",${JSON.stringify(signin)})`);
	expect(good).toContain('location.replace("/")');
	expect((await fetch(`${base}/?token=${token}`, { headers: { host: "evil.test" } })).status).toBe(200);
	expect(await (await fetch(`${base}/?token=${token}`, { headers: { host: "evil.test" } })).text()).not.toContain(
		"localStorage",
	);
	await Promise.all(Array.from({ length: 10 }, (_, i) => fetch(`${base}/?token=bad${i}`)));
	expect(await (await fetch(`${base}/?token=${token}`)).text()).toContain('location.replace("/#wait")');
	const fresh = new URL(a.newLink().link ?? "http://x/").searchParams.get("token");
	expect(await (await fetch(`${base}/?token=${fresh}`)).text()).toContain("localStorage.setItem");
	// The old link after New link is a wrong link.
	expect(await (await fetch(`${base}/?token=${token}`)).text()).toContain('location.replace("/#wrong-link")');
});

test("wrong links a page on another site opens by script are not counted; one a person opens is", async () => {
	const { a } = make();
	const { base, token } = on(a);
	const scripted = { "sec-fetch-site": "cross-site", "sec-fetch-dest": "document" };
	await Promise.all(Array.from({ length: 12 }, (_, i) => fetch(`${base}/?token=bad${i}`, { headers: scripted })));
	expect(await (await fetch(`${base}/?token=${token}`)).text()).toContain("localStorage.setItem");
	const clicked = { ...scripted, "sec-fetch-user": "?1" };
	await Promise.all(Array.from({ length: 10 }, (_, i) => fetch(`${base}/?token=bad${i}`, { headers: clicked })));
	expect(await (await fetch(`${base}/?token=${token}`)).text()).toContain('location.replace("/#wait")');
});

test("/hello refuses a page whose own origin the socket would refuse, so it shows the address page, not a reload loop", async () => {
	const { a } = make();
	const { base, port, signin } = on(a);
	a.set({ address: "https://x.example.com" });

	const ask = (origin: string, host = `127.0.0.1:${port}`) =>
		fetch(`${base}/hello`, { headers: { "x-upkeep-signin": signin, "x-upkeep-origin": origin, host } });

	expect((await ask(base)).status).toBe(200);
	expect((await ask("https://x.example.com", "x.example.com")).status).toBe(200);
	const plain = await ask("http://x.example.com", "x.example.com");
	expect(plain.status).toBe(421);
	expect(await plain.json()).toEqual({ unknownAddress: true });
});

test("a new link that cannot be saved says so and leaves the old link working", async () => {
	const { a } = make();
	const { base, token } = on(a);
	chmodSync(t.paths.state, 0o500);

	try {
		const v = a.newLink();
		expect(v.problem).toBe("write");
		expect(v.link).toContain(token);
	} finally {
		chmodSync(t.paths.state, 0o700);
	}

	expect(await (await fetch(`${base}/?token=${token}`)).text()).toContain("localStorage.setItem");
});

test("a token whose delete failed at Off never comes back as a live link", async () => {
	const first = make();
	const { token } = on(first.a);
	chmodSync(t.paths.state, 0o500);

	try {
		first.a.set({ on: false });
	} finally {
		chmodSync(t.paths.state, 0o700);
	}

	// The file is still there, and the settings say off (the write before the delete also failed, so force it).
	writeFileSync(join(t.paths.state, "browser-access.json"), JSON.stringify({ on: false }));
	writeFileSync(join(t.paths.state, "browser-token"), token, { mode: 0o600 });
	const again = make().a;
	expect(again.view().link).toBeNull();
	// Starting with access off tried the delete again.
	expect(existsSync(join(t.paths.state, "browser-token"))).toBe(false);
	writeFileSync(join(t.paths.state, "browser-token"), token, { mode: 0o600 });
	const third = make().a;
	const port = freePort();
	writeFileSync(join(t.paths.state, "browser-token"), token, { mode: 0o600 });
	const link = third.set({ on: true, port }).link ?? "";
	expect(link).not.toContain(token);
});

test("a port another Bun server holds is taken, never shared; Try again binds once it is free", async () => {
	const port = freePort();

	// Another program's Bun server; development false is what makes Bun share a port unless told not to.
	const hog = Bun.serve({
		hostname: "127.0.0.1",
		port,
		development: false,
		fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("other")),
		websocket: { message() {} },
	});

	held.push(hog);
	const { a } = make({ tries: 2 });
	a.set({ on: true, port });
	await wait(80);
	expect(a.view().status).toBe("taken");
	void hog.stop(true);
	expect(a.set({}).status).toBe("listening");
	expect((await fetch(`http://127.0.0.1:${port}/hello`)).status).toBe(200);
});

test("a hidden asset, a request named like an object's own method and an oversized frame are all refused", async () => {
	const { a } = make();
	const { port, base, signin } = on(a);
	writeFileSync(join(t.dir, "view", "assets", ".hidden"), "secret");
	expect((await fetch(`${base}/assets/.hidden`)).status).toBe(404);
	const s = socket(port, base, ["upkeep", `s.${signin}`]);
	expect(await s.opened).toBe(true);
	s.ws.send(JSON.stringify({ id: 1, name: "toString", params: {} }));
	await wait(40);
	expect(s.messages).toEqual([JSON.stringify({ id: 1, ok: false, error: "unknown request" })]);
	s.ws.send(JSON.stringify({ id: 2, name: "check", params: { pad: "x".repeat(1_572_864) } }));
	expect(await s.closed).toBe(1009);
});

test("the socket needs a known host, its own origin and the current sign-in", async () => {
	const { a } = make();
	const { base, port, signin } = on(a);

	const upgrade = {
		upgrade: "websocket",
		connection: "Upgrade",
		"sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
		"sec-websocket-version": "13",
	};

	const ask = (headers: Record<string, string>) => fetch(`${base}/rpc`, { headers: { ...upgrade, ...headers } });
	const good = { origin: base, "sec-websocket-protocol": `upkeep, s.${signin}` };
	expect((await ask({ ...good, host: "evil.test" })).status).toBe(421);
	expect((await ask({ ...good, origin: "http://evil.test" })).status).toBe(403);
	expect((await ask({ origin: base })).status).toBe(401);
	expect((await ask({ origin: base, "sec-websocket-protocol": "upkeep, s.wrong" })).status).toBe(401);
	const s = socket(port, base, ["upkeep", `s.${signin}`]);
	expect(await s.opened).toBe(true);
	expect(s.ws.protocol).toBe("upkeep");
	s.ws.close();
});

test("requests answer on their own socket, events reach every browser, and New link and off sign them out", async () => {
	const { a } = make();
	const { port, base, signin } = on(a);
	const one = socket(port, base, ["upkeep", `s.${signin}`]);
	const two = socket(port, base, ["upkeep", `s.${signin}`]);
	expect(await Promise.all([one.opened, two.opened])).toEqual([true, true]);
	expect(a.view().browsers).toBe(2);
	one.ws.send(JSON.stringify({ id: 1, name: "check", params: {} }));
	one.ws.send(JSON.stringify({ id: 2, name: "nope", params: {} }));
	one.ws.send(JSON.stringify({ id: 3, name: "stopNow", params: {} }));
	await wait(60);
	expect(one.messages).toEqual([
		JSON.stringify({ id: 1, ok: true, value: { started: true } }),
		JSON.stringify({ id: 2, ok: false, error: "unknown request" }),
		JSON.stringify({ id: 3, ok: false, error: "boom" }),
	]);
	expect(two.messages).toEqual([]);
	a.broadcast({ type: "removed", key: "x" });
	a.broadcast({ type: "browser", browser: a.view() });
	await wait(60);
	expect(one.messages.at(-1)).toBe(JSON.stringify({ event: { type: "removed", key: "x" } }));
	expect(two.messages).toEqual([JSON.stringify({ event: { type: "removed", key: "x" } })]);
	a.newLink();
	expect(await Promise.all([one.closed, two.closed])).toEqual([4401, 4401]);
	const fresh = signinValue(new URL(a.view().link ?? "http://x/").searchParams.get("token") ?? "");
	const three = socket(port, base, ["upkeep", `s.${fresh}`]);
	expect(await three.opened).toBe(true);
	a.set({ on: false });
	expect(await three.closed).toBe(4401);
	await failure(fetch(`${base}/hello`));
	expect(a.view()).toMatchObject({ status: "off", link: null });
});

test("a change of the public address closes every browser, so one let in through the old address must connect again", async () => {
	const { a } = make();
	const { port, base, signin } = on(a);
	a.set({ address: "https://upkeep.example.com" });
	const s = socket(port, base, ["upkeep", `s.${signin}`]);
	expect(await s.opened).toBe(true);
	// The same address again closes nothing.
	a.set({ address: "https://upkeep.example.com" });
	await wait(60);
	expect(a.view().browsers).toBe(1);
	a.set({ address: "" });
	expect(await s.closed).toBe(1012);
});

test("off forgets the wrong links counted against the old link, so the next link never starts paused", async () => {
	const { a } = make();
	const { port, base } = on(a);
	await Promise.all(Array.from({ length: 10 }, (_, i) => fetch(`${base}/?token=bad${i}`)));
	a.set({ on: false });
	const token = new URL(a.set({ on: true, port }).link ?? "http://x/").searchParams.get("token");
	expect(await (await fetch(`${base}/?token=${token}`)).text()).toContain("localStorage.setItem");
});

test("a frame that is not a request closes its socket", async () => {
	const { a } = make();
	const { port, base, signin } = on(a);
	const s = socket(port, base, ["upkeep", `s.${signin}`]);
	expect(await s.opened).toBe(true);
	s.ws.send("not json");
	expect(await s.closed).toBe(1003);
	const s2 = socket(port, base, ["upkeep", `s.${signin}`]);
	expect(await s2.opened).toBe(true);
	s2.ws.send(JSON.stringify({ id: 1.5, name: "check", params: {} }));
	expect(await s2.closed).toBe(1003);
});

test("a port change moves the server; a browser that stops reading is closed once 1 MiB waits", async () => {
	const { a } = make();
	const { port, base, signin } = on(a);
	const raw = connect(port, "127.0.0.1");
	raw.write(
		`GET /rpc HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${base}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
			`Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: upkeep, s.${signin}\r\n\r\n`,
	);
	await new Promise((r) => {
		raw.once("data", r);
	});
	raw.pause();
	await wait(30);
	expect(a.view().browsers).toBe(1);
	const chunk = "x".repeat(65_536);

	for (let i = 0; i < 400; i++) {
		a.broadcast({ type: "removed", key: chunk });
	}

	await wait(300);
	expect(a.view().browsers).toBe(0);
	raw.destroy();
	const next = freePort();
	a.set({ port: next });
	expect((await fetch(`http://127.0.0.1:${next}/hello`)).status).toBe(200);
	await failure(fetch(`${base}/hello`));
});

test("a broadcast with no server, and a subscriber that throws, do no harm", () => {
	const { a, log } = make();
	a.broadcast({ type: "removed", key: "x" });
	a.subscribe(() => {
		throw new Error("window gone");
	});
	on(a);
	expect(log).toContain("browser access: window gone");
});

test("browser access that was on at the last start comes back on with the same link", async () => {
	const first = make();
	const { port, token } = on(first.a);
	first.a.set({ on: false });
	writeFileSync(join(t.paths.state, "browser-access.json"), JSON.stringify({ on: true, port }));
	writeFileSync(join(t.paths.state, "browser-token"), token, { mode: 0o600 });
	const again = make().a;
	expect(again.view().status).toBe("listening");
	expect(again.view().link).toBe(`http://127.0.0.1:${port}/?token=${token}`);
	expect((await fetch(`http://127.0.0.1:${port}/hello`)).status).toBe(200);
});

test("a request that makes no URL is answered 400", async () => {
	const { a } = make();
	const { port } = on(a);

	/** The first line the server answers to this request, written as it is. */
	const answer = (request: string) =>
		new Promise<string>((resolve) => {
			const raw = connect(port, "127.0.0.1", () => raw.write(request));
			raw.once("data", (d) => {
				resolve(d.toString().split("\r\n")[0] ?? "");
				raw.destroy();
			});
		});

	expect(await answer("GET / HTTP/1.1\r\nHost: [::\r\n\r\n")).toBe("HTTP/1.1 400 Bad Request");
	expect(await answer("GET //x/?token=y HTTP/1.1\r\nHost: a b\r\n\r\n")).toBe("HTTP/1.1 400 Bad Request");
});
