import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../engine/manifest";
import type { Paths } from "../engine/paths";
import { readBrowserToken, writeBrowserToken } from "../engine/store";
import {
	BROWSER_TOKEN,
	JUMP_WAIT,
	JUMP_WRONG_LINK,
	ORIGIN_HEADER,
	SIGNED_OUT_CODE,
	SIGNIN_HEADER,
	SIGNIN_KEY,
} from "../shared/browser";
import type { BrowserAccessSettings, BrowserAccessView, EngineEvent, RequestHandlers, Requests } from "../shared/types";
import {
	addressOrigin,
	allowedHosts,
	allowedOrigins,
	loadBrowserAccess,
	signinLink,
	updateBrowserAccess,
} from "./web-access";
import type { NetworkFacts } from "./web-access";
import {
	createThrottle,
	hostAllowed,
	newToken,
	originAllowed,
	sameSecret,
	signinFromProtocols,
	signinValue,
	SUBPROTOCOL,
} from "./web-auth";

export type BrowserAccessDeps = {
	paths: Paths;
	/** The built view: join(import.meta.dir, "../views/mainview") in the app. */
	viewDir: string;
	/** A fresh set of handlers for one connection (each keeps its own import ask). */
	handlersFor: () => RequestHandlers;
	/** Called at each request that checks a host: networkFacts in the app, a fake in tests. */
	network: () => NetworkFacts;
	now: () => number;
	log: (line: string) => void;
	/** Tries and wait while the port is taken; 10 and 1000 ms in the app, fewer in tests. */
	retry: { tries: number; ms: number };
};

export type BrowserAccess = {
	view(): BrowserAccessView;
	set(patch: Partial<BrowserAccessSettings>): BrowserAccessView & { problem?: "port" | "address" };
	/** A new token; problem "write" when it could not be saved, and then the old link still works. */
	newLink(): BrowserAccessView & { problem?: "write" };
	/** To every connected browser; "browser" and "chrome" events are dropped here. */
	broadcast(event: EngineEvent): void;
	/** The window hears each change of view(): status, link, browsers. */
	subscribe(fn: (v: BrowserAccessView) => void): void;
};

/**
 * A handler as the socket calls it, with the params as the browser sent them; the handler reads them as it reads the
 * window's. Method syntax compares params both ways, so every request's handler fits.
 */
// SAFETY: method syntax, not a function property, on purpose: it is what lets every request's handler fit (see its use).
type FrameHandler = { answer(params: Record<string, unknown>): unknown };

/** What each connection keeps: its own handlers, so one browser's import ask is never another's. */
type Conn = { handlers: RequestHandlers };

/** The CSP of the view: its own files only, no inline script, never framed by another site. */
const VIEW_CSP =
	"default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** The close code for a restart on a new port or listen choice; the view reads it, like any code but SIGNED_OUT_CODE, as lost. */
const RESTARTING = 1012;

/** The headers every answer carries: no sniffing, no referrer, never framed. */
function guarded(extra: Record<string, string> = {}): Headers {
	return new Headers({
		"X-Content-Type-Options": "nosniff",
		"Referrer-Policy": "no-referrer",
		"X-Frame-Options": "DENY",
		...extra,
	});
}

/**
 * Built assets worth gzipping: text. Images and woff2 are compressed already. The socket at /rpc never is: its frames
 * carry the sign-in near text a page can choose, which compression would leak by size (BREACH).
 */
const COMPRESSIBLE = /\.(?:js|mjs|css|html|json|svg|txt|po|map)$/;

/**
 * Whether an Accept-Encoding header takes gzip: gzip named decides by its own q (q=0 refuses it even beside "*"), else
 * "*" does. A missing header takes nothing.
 */
function takesGzip(accept: string | null): boolean {
	let star = false;

	for (const part of (accept ?? "").toLowerCase().split(",")) {
		const [coding = "", ...params] = part.split(";").map((p) => p.trim());
		const q = params.find((p) => p.startsWith("q="));
		const ok = q === undefined || Number(q.slice(2)) > 0;

		if (coding === "gzip") {
			return ok;
		}

		if (coding === "*") {
			star = ok;
		}
	}

	return star;
}

/** An empty answer with the guarded headers. */
function empty(status: number): Response {
	return new Response(null, { status, headers: guarded() });
}

/**
 * The page a sign-in link answers: a script that, on a good token only, writes the sign-in into this origin's storage,
 * then replaces the address so the token leaves the address bar. A page and not a redirect, since a redirect cannot
 * write the browser's storage.
 */
function jumpPage(target: string, signin: string | null): Response {
	const save =
		signin === null ? "" : `try{localStorage.setItem(${JSON.stringify(SIGNIN_KEY)},${JSON.stringify(signin)})}catch{}`;

	const body = `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><script>${save}location.replace(${JSON.stringify(target)})</script>`;

	return new Response(body, {
		headers: guarded({
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "no-store",
			"Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; frame-ancestors 'none'",
		}),
	});
}

/** The error code a failed bind or write carries (EADDRINUSE, EACCES, EROFS), else its message. */
function codeOf(err: unknown): string {
	if (typeof err === "object" && err !== null && "code" in err && typeof err.code === "string") {
		return err.code;
	}

	return err instanceof Error ? err.message : String(err);
}

/** True when name is one of the handlers' own requests; a name the object only inherits, such as toString, is not. */
function isRequestName(handlers: RequestHandlers, name: string): name is keyof Requests {
	return Object.hasOwn(handlers, name);
}

/** A frame a browser sent, read as a request, or null when it is not one. Params are the browser's claim, as the window's are. */
function readFrame(raw: string | Buffer): { id: number; name: string; params: Record<string, unknown> } | null {
	if (typeof raw !== "string") {
		return null;
	}

	let v: unknown;

	try {
		v = JSON.parse(raw);
	} catch {
		return null;
	}

	if (typeof v !== "object" || v === null) {
		return null;
	}

	// SAFETY: v is a non-null object; each field is checked before it is used.
	const f = v as { id?: unknown; name?: unknown; params?: unknown };

	if (typeof f.id !== "number" || !Number.isInteger(f.id) || typeof f.name !== "string") {
		return null;
	}

	if (!isRecord(f.params)) {
		return null;
	}

	return { id: f.id, name: f.name, params: f.params };
}

/**
 * Reads browser-access.json and starts the server when it is on. Never throws: a failure is status "failed". The
 * server serves the built view, a sign-in page per link, /hello and the WebSocket at /rpc; everything a browser may
 * do goes through deps.handlersFor().
 */
export function createBrowserAccess(deps: BrowserAccessDeps): BrowserAccess {
	let settings = loadBrowserAccess(deps.paths);
	// A token is read only while on. One left behind by an Off whose delete failed is never a live link: the next on
	// writes a new one over it, and an Upkeep that starts with access off tries the delete again.
	let token = settings.on ? readBrowserToken(deps.paths) : null;
	let server: Bun.Server<Conn> | null = null;
	let status: BrowserAccessView["status"] = "off";
	let detail: string | null = null;
	// Raised by every start, stop and port change, so a retry timer of an older start does nothing.
	let generation = 0;
	const sockets = new Set<Bun.ServerWebSocket<Conn>>();
	const throttle = createThrottle(10, 600_000, 600_000, deps.now);
	const subscribers: Array<(v: BrowserAccessView) => void> = [];
	// Gzipped text assets by name, made at the first ask for each.
	const gzipped = new Map<string, Uint8Array<ArrayBuffer>>();

	/** Browser access as the window sees it now, with the link while on. */
	function view(): BrowserAccessView {
		const v: BrowserAccessView = {
			...settings,
			status,
			link: settings.on && token ? signinLink(settings, token, deps.network()) : null,
			browsers: sockets.size,
		};

		if (detail !== null) {
			v.detail = detail;
		}

		return v;
	}

	/** Tells every subscriber the view changed. A subscriber that throws does not stop the others. */
	function tell(): void {
		const v = view();

		for (const fn of subscribers) {
			try {
				fn(v);
			} catch (error) {
				deps.log(`browser access: ${codeOf(error)}`);
			}
		}
	}

	/** Moves to a status and says so. */
	function become(next: BrowserAccessView["status"], why: string | null = null): void {
		status = next;
		detail = why;
		tell();
	}

	/** Closes every connection with code, so each page shows signed out (4401) or not answering (anything else). */
	function closeAll(code: number): void {
		for (const ws of sockets) {
			ws.close(code, code === SIGNED_OUT_CODE ? "signed out" : "restarting");
		}
	}

	/** Stops listening. The settings keep the port; Bun reports 0 after a stop. */
	function stopServer(): void {
		void server?.stop(true);
		server = null;
	}

	/** Whether the request names a host this Upkeep answers to, read against the network as it is now. */
	function hostOk(req: Request): boolean {
		return hostAllowed(req.headers.get("host"), allowedHosts(settings, deps.network()));
	}

	/** Whether a sign-in value is the current one. */
	function signedIn(value: string | null): boolean {
		return token !== null && value !== null && sameSecret(value, signinValue(token));
	}

	/** The view's page, with the marker that tells the view it runs in a browser. */
	function indexPage(): Response {
		let html: string;

		try {
			html = readFileSync(join(deps.viewDir, "index.html"), "utf8");
		} catch {
			return empty(404);
		}

		// The page keeps the view's own viewport line (device width): under the window's narrowest, 760 px, the view
		// lays itself out for a phone (app.css), so a phone shows it at its own size instead of scaled down.
		const marked = html.replace("<head>", '<head><meta name="upkeep-place" content="browser">');

		return new Response(marked, {
			headers: guarded({
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
				"Content-Security-Policy": VIEW_CSP,
			}),
		});
	}

	/**
	 * A built asset by its plain file name; anything with a slash, a dot first or an escape is 404. Text assets go
	 * gzipped to a browser that takes it, packed once per name and kept: built names carry their content hash, so a
	 * name never changes content while Upkeep runs. accept is the request's Accept-Encoding.
	 */
	async function asset(name: string, accept: string | null): Promise<Response> {
		if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith(".")) {
			return empty(404);
		}

		const file = Bun.file(join(deps.viewDir, "assets", name));

		if (!(await file.exists())) {
			return empty(404);
		}

		const cache = "public, max-age=31536000, immutable";

		if (!COMPRESSIBLE.test(name)) {
			return new Response(file, { headers: guarded({ "Cache-Control": cache }) });
		}

		if (!takesGzip(accept)) {
			return new Response(file, { headers: guarded({ "Cache-Control": cache, Vary: "Accept-Encoding" }) });
		}

		let packed = gzipped.get(name);

		if (!packed) {
			packed = Bun.gzipSync(await file.bytes());
			gzipped.set(name, packed);
		}

		return new Response(packed, {
			headers: guarded({
				"Cache-Control": cache,
				"Content-Type": file.type,
				"Content-Encoding": "gzip",
				Vary: "Accept-Encoding",
			}),
		});
	}

	/** A token link: the jump page, signing in on a good token, counting a wrong one only for a page load. */
	function tokenLink(req: Request, t: string): Response {
		const dest = req.headers.get("sec-fetch-dest");

		if (dest !== null && dest !== "document") {
			return empty(400);
		}

		if (!hostOk(req)) {
			return jumpPage("/", null);
		}

		if (throttle.paused()) {
			return jumpPage(`/${JUMP_WAIT}`, null);
		}

		if (token === null || !BROWSER_TOKEN.test(t) || !sameSecret(signinValue(t), signinValue(token))) {
			// Counted only when a person opened it: typed, pasted, scanned or clicked. A page on another site that
			// navigates a window to wrong links by script is not counted, so it cannot pause everyone's sign-in.
			const site = req.headers.get("sec-fetch-site");

			const person =
				site === null || site === "none" || site === "same-origin" || req.headers.get("sec-fetch-user") === "?1";

			if (person) {
				throttle.fail();
			}

			return jumpPage(`/${JUMP_WRONG_LINK}`, null);
		}

		return jumpPage("/", signinValue(token));
	}

	/** Every HTTP request, in the order the checks must run. */
	async function fetch(req: Request, srv: Bun.Server<Conn>): Promise<Response | undefined> {
		if (req.method !== "GET") {
			return empty(405);
		}

		// A Host or path that makes no URL would throw, and Bun prints a stack for each: anyone on the network could fill the log.
		if (!URL.canParse(req.url)) {
			return empty(400);
		}

		const url = new URL(req.url);

		if (url.pathname === "/hello") {
			if (!hostOk(req)) {
				return Response.json({ unknownAddress: true }, { status: 421, headers: guarded() });
			}

			// The page states its own origin: the socket would refuse one that is not allowed (an https address opened
			// as http), so /hello says so first, and the page shows the address page instead of reloading forever.
			const stated = req.headers.get(ORIGIN_HEADER);

			if (stated !== null && !originAllowed(stated, allowedOrigins(settings, deps.network()))) {
				return Response.json({ unknownAddress: true }, { status: 421, headers: guarded() });
			}

			const value = req.headers.get(SIGNIN_HEADER);
			const ok = signedIn(value);

			return Response.json(
				{ signedIn: ok, stale: value !== null && !ok },
				{ headers: guarded({ "Cache-Control": "no-store" }) },
			);
		}

		const t = url.searchParams.get("token");

		if (t !== null) {
			return tokenLink(req, t);
		}

		if (url.pathname === "/rpc") {
			if (!hostOk(req)) {
				return empty(421);
			}

			if (!originAllowed(req.headers.get("origin"), allowedOrigins(settings, deps.network()))) {
				return empty(403);
			}

			if (!signedIn(signinFromProtocols(req.headers.get("sec-websocket-protocol")))) {
				return empty(401);
			}

			const data: Conn = { handlers: deps.handlersFor() };

			return srv.upgrade(req, { headers: { "Sec-WebSocket-Protocol": SUBPROTOCOL }, data }) ? undefined : empty(400);
		}

		if (url.pathname === "/" || url.pathname === "/index.html") {
			return indexPage();
		}

		if (url.pathname.startsWith("/assets/")) {
			return asset(url.pathname.slice("/assets/".length), req.headers.get("accept-encoding"));
		}

		return empty(404);
	}

	/** Answers one frame on its own socket; a reply to a socket already closed is dropped by Bun. */
	async function answer(ws: Bun.ServerWebSocket<Conn>, raw: string | Buffer): Promise<void> {
		const frame = readFrame(raw);

		if (!frame) {
			ws.close(1003, "not a request");

			return;
		}

		const { handlers } = ws.data;

		if (!isRequestName(handlers, frame.name)) {
			ws.send(JSON.stringify({ id: frame.id, ok: false, error: "unknown request" }));

			return;
		}

		try {
			// SAFETY: FrameHandler's method syntax lets a handler typed for its own params stand where any record is
			// passed (bivariance), so the compiler does not check the frame's params. Each handler must take a missing
			// or wrong field safely: most throw into the catch below and are answered as an error, the rest answer
			// ok false (open) or never run for a browser (copy is answered in the page).
			const handler: FrameHandler = { answer: handlers[frame.name] };
			const value = await handler.answer(frame.params);
			ws.send(JSON.stringify({ id: frame.id, ok: true, value }));
		} catch (error) {
			ws.send(JSON.stringify({ id: frame.id, ok: false, error: codeOf(error) }));
		}
	}

	/** One try at the port; a taken port tries again on a timer until the tries run out, unless a newer start began. */
	function bind(gen: number, left: number): void {
		if (gen !== generation || !settings.on) {
			return;
		}

		const hostname = settings.listen === "network" ? "0.0.0.0" : "127.0.0.1";

		try {
			server = Bun.serve<Conn>({
				hostname,
				port: settings.port,
				// Bun 1.4 shares the port with another Bun server that has development off unless told not to; Settings
				// would then say listening while a phone may reach the other program.
				reusePort: false,
				development: false,
				fetch,
				websocket: {
					maxPayloadLength: 1_048_576,
					backpressureLimit: 1_048_576,
					closeOnBackpressureLimit: true,
					/** A new browser: it hears every event from now on. */
					open(ws) {
						ws.subscribe("events");
						sockets.add(ws);
						tell();
					},
					/** A request from a browser. */
					message(ws, raw) {
						void answer(ws, raw);
					},
					/** A browser gone, by its close, a sign-out or falling behind. */
					close(ws) {
						sockets.delete(ws);
						tell();
					},
				},
			});
			deps.log(`browser access: listening on ${hostname}:${settings.port}`);
			become("listening");
		} catch (error) {
			const code = codeOf(error);

			if (code === "EADDRINUSE" && left > 1) {
				if (status !== "starting") {
					become("starting");
				}

				setTimeout(() => bind(gen, left - 1), deps.retry.ms);

				return;
			}

			if (code === "EADDRINUSE") {
				deps.log(`browser access: port ${settings.port} is taken`);
				become("taken");

				return;
			}

			deps.log(`browser access: ${code}`);
			become("failed", code);
		}
	}

	/** Starts listening with a token, making one when none is kept. A token that cannot be written is "failed". */
	function start(): void {
		generation++;

		if (token === null) {
			const fresh = newToken();

			try {
				writeBrowserToken(deps.paths, fresh);
			} catch (error) {
				deps.log(`browser access: ${codeOf(error)}`);
				become("failed", codeOf(error));

				return;
			}

			token = fresh;
		}

		bind(generation, deps.retry.tries);
	}

	/** Deletes the token file; a failure is logged and tried again at the next start with access off. */
	function forgetToken(): void {
		try {
			writeBrowserToken(deps.paths, null);
		} catch (error) {
			deps.log(`browser access: ${codeOf(error)}`);
		}
	}

	/** Stops listening, signs every browser out and forgets the token, so the next on makes a new link. */
	function turnOff(): void {
		generation++;
		closeAll(SIGNED_OUT_CODE);
		stopServer();
		token = null;
		forgetToken();
		// The failures counted against the old link must not make the next one wait.
		throttle.reset();
		deps.log("browser access: off");
		become("off");
	}

	if (settings.on) {
		start();
	} else {
		forgetToken();
	}

	return {
		view,
		set(patch) {
			const port = patch.port;

			if (port !== undefined && !(Number.isInteger(port) && port >= 1024 && port <= 65_535)) {
				return { ...view(), problem: "port" };
			}

			const address = patch.address;

			if (typeof address === "string" && address.trim() !== "" && addressOrigin(address) === null) {
				return { ...view(), problem: "address" };
			}

			const before = settings;
			const clean = address === "" ? { ...patch, address: null } : patch;

			try {
				settings = updateBrowserAccess(deps.paths, clean);
			} catch (error) {
				deps.log(`browser access: ${codeOf(error)}`);
				become("failed", codeOf(error));

				return view();
			}

			if (!settings.on) {
				if (before.on) {
					turnOff();
				}

				return view();
			}

			if (!before.on) {
				start();
			}
			// A new port or listen choice binds again; so does any set while the port is taken or failed (Try again).
			else if (
				before.port !== settings.port ||
				before.listen !== settings.listen ||
				status === "taken" ||
				status === "failed"
			) {
				closeAll(RESTARTING);
				stopServer();
				start();
			} else {
				// A tab let in through the old public address must not keep control: it reconnects, and is let in again
				// only if its origin is still allowed.
				if (before.address !== settings.address) {
					closeAll(RESTARTING);
				}

				tell();
			}

			return view();
		},
		newLink() {
			if (!settings.on) {
				return view();
			}

			const fresh = newToken();

			try {
				writeBrowserToken(deps.paths, fresh);
			} catch (error) {
				deps.log(`browser access: ${codeOf(error)}`);

				return { ...view(), problem: "write" };
			}

			token = fresh;
			throttle.reset();
			closeAll(SIGNED_OUT_CODE);
			tell();

			return view();
		},
		broadcast(event) {
			// With no browser connected there is nobody to stringify a row for (a row with its notes runs to 36 KB).
			if (event.type === "browser" || event.type === "chrome" || server === null || sockets.size === 0) {
				return;
			}

			server.publish("events", JSON.stringify({ event }));
		},
		subscribe(fn) {
			subscribers.push(fn);
		},
	};
}
