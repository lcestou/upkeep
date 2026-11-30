/**
 * A real browser-access server over the built view (dist/), for e2e/web-server.spec.ts. Its requests go through the
 * browser's own handlers to the fixture, and the fixture's events go out to every browser. It also serves a page on
 * another site that links to the sign-in link, and a second service on the same host that records what it was sent.
 * Prints one JSON line: { port, link, lure, other }. Stops when its stdin closes.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paths } from "../src/engine/paths";
import { networkFacts } from "../src/bun/web-access";
import { browserRequests, REQUEST_PLACE } from "../src/bun/web-handlers";
import { createBrowserAccess } from "../src/bun/web-server";
import { createFixture } from "../src/mainview/lib/fixture";
import type { RequestHandlers, Requests } from "../src/shared/types";

const home = mkdtempSync(join(tmpdir(), "upkeep-web-"));
const fx = createFixture({ speed: 20 });

/** True for a key of REQUEST_PLACE, which lists every request name and no other. */
const isRequestName = (name: string): name is keyof Requests => Object.hasOwn(REQUEST_PLACE, name);

// SAFETY: every request name in REQUEST_PLACE is answered by the fixture's bridge under the same name.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.fromEntries cannot carry a mapped type, and the fixture answers every name
const handlers = Object.fromEntries(
	Object.keys(REQUEST_PLACE)
		.filter(isRequestName)
		.map((name) => [name, (params: Requests[keyof Requests]["params"]) => fx.request(name, params)]),
) as unknown as RequestHandlers;

const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
const port = probe.port ?? 0;

void probe.stop(true);

const access = createBrowserAccess({
	paths: paths({ HOME: home }),
	viewDir: join(import.meta.dir, "../dist"),
	handlersFor: () =>
		browserRequests(
			() => handlers,
			() => "",
		),
	network: networkFacts,
	now: Date.now,
	log: () => {},
	retry: { tries: 3, ms: 100 },
});

fx.onEvent((e) => access.broadcast(e));

const link = access.set({ on: true, port }).link ?? "";

const seen: Array<Record<string, string>> = [];

const other = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch: (req) => {
		if (new URL(req.url).pathname === "/seen") {
			return Response.json(seen);
		}

		seen.push(Object.fromEntries(req.headers));

		return new Response("<!doctype html><title>other</title><p>another service</p>", {
			headers: { "content-type": "text/html" },
		});
	},
});

const lure = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch: () =>
		new Response(`<!doctype html><title>chat</title><a id="go" href="${link}">open Upkeep</a>`, {
			headers: { "content-type": "text/html" },
		}),
});

process.stdout.write(`${JSON.stringify({ port, link, lure: lure.port, other: other.port })}\n`);

process.stdin.resume();

process.stdin.on("end", () => {
	access.set({ on: false });
	void other.stop(true);
	void lure.stop(true);
	rmSync(home, { recursive: true, force: true });
	process.exit(0);
});
