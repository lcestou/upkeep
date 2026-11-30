import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import type { NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import type { Paths } from "../engine/paths";
import type { BrowserAccessSettings } from "../shared/types";

/**
 * Off, this PC only, on Upkeep's own port. The one place the default port is written: it belongs to Upkeep, not to an
 * app. A port someone else holds shows as taken in Settings, never as a silent move to another.
 */
export const DEFAULT_BROWSER_ACCESS: BrowserAccessSettings = { on: false, port: 8753, listen: "local", address: null };

/** browser-access.json, in the state directory beside state.json but never inside it, so no export carries it. */
const file = (paths: Paths) => join(paths.state, "browser-access.json");

/** The origin of an http(s) address with no path, query, hash or user, or null. A trailing "/" is not a path. */
export function addressOrigin(text: string): string | null {
	try {
		const u = new URL(text.trim());

		if (u.protocol !== "http:" && u.protocol !== "https:") {
			return null;
		}

		if (u.username !== "" || u.password !== "" || u.search !== "" || u.hash !== "" || u.pathname !== "/") {
			return null;
		}

		return u.origin;
	} catch {
		return null;
	}
}

/**
 * Any field that does not read as its kind takes its default: on only for exactly true, a port only as an integer in
 * 1024..65535, "network" only exactly, an address only as a whole http(s) origin. A file from a later version reads as
 * off rather than as something wider.
 */
export function clampBrowserAccess(raw: unknown): BrowserAccessSettings {
	// SAFETY: raw is a non-null object, so any key reads as a value or undefined; every key read is compared, not trusted.
	const r = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
	const port = r.port;

	return {
		on: r.on === true,
		port:
			typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65_535
				? port
				: DEFAULT_BROWSER_ACCESS.port,
		listen: r.listen === "network" ? "network" : "local",
		address: typeof r.address === "string" ? addressOrigin(r.address) : null,
	};
}

/** An absent or unreadable file is the defaults: browser access off. */
export function loadBrowserAccess(paths: Paths): BrowserAccessSettings {
	try {
		return clampBrowserAccess(JSON.parse(readFileSync(file(paths), "utf8")));
	} catch {
		return { ...DEFAULT_BROWSER_ACCESS };
	}
}

/** Merges patch into what is on disk, clamps it and writes it by rename. Returns what was written. */
export function updateBrowserAccess(paths: Paths, patch: Partial<BrowserAccessSettings>): BrowserAccessSettings {
	const next = clampBrowserAccess({ ...loadBrowserAccess(paths), ...patch });
	mkdirSync(paths.state, { recursive: true });
	// 0600 like the token beside it: whether this PC opens a port, and where, is no one else's to read.
	const tmp = `${file(paths)}.${process.pid}.tmp`;
	rmSync(tmp, { force: true });
	writeFileSync(tmp, JSON.stringify(next, null, "\t"), { mode: 0o600, flag: "wx" });
	renameSync(tmp, file(paths));

	return next;
}

/** The interface of the default route in /proc/net/route's text (Destination 00000000), or null when there is none. */
export function defaultInterface(routeText: string): string | null {
	for (const line of routeText.split("\n").slice(1)) {
		const cols = line.trim().split(/\s+/);

		if (cols[1] === "00000000" && cols[0]) {
			return cols[0];
		}
	}

	return null;
}

/** The kernel's route table as text, for the default route's interface; "" where it cannot be read. Never throws. */
export function readRoute(): string {
	try {
		return readFileSync("/proc/net/route", "utf8");
	} catch {
		return "";
	}
}

/** What the Host check and the link need to know about the network, read fresh each time it is asked for. */
export type NetworkFacts = {
	interfaces: NodeJS.Dict<Array<NetworkInterfaceInfo>>;
	routeText: string;
	hostname: string;
};

/** The network as it is now. Called at each request that checks a host, so an address that came after the start is known. */
export function networkFacts(): NetworkFacts {
	return { interfaces: networkInterfaces(), routeText: readRoute(), hostname: hostname() };
}

/** Every non-internal IPv4 address of the interfaces, in their order. */
function ipv4s(entries: Array<NetworkInterfaceInfo> | undefined): Array<string> {
	return (entries ?? []).filter((e) => e.family === "IPv4" && !e.internal).map((e) => e.address);
}

/** The hosts that come from the PC itself: loopback, and with "network" its addresses and names, each with the port. */
function ownHosts(a: BrowserAccessSettings, net: NetworkFacts): Array<string> {
	const hosts = [`127.0.0.1:${a.port}`, `localhost:${a.port}`];

	if (a.listen === "network") {
		for (const entries of Object.values(net.interfaces)) {
			for (const ip of ipv4s(entries)) {
				hosts.push(`${ip}:${a.port}`);
			}
		}

		const name = net.hostname.toLowerCase();
		hosts.push(`${name}:${a.port}`, `${name}.local:${a.port}`);
	}

	return hosts;
}

/**
 * The Host headers Upkeep answers to: its own hosts, and the address's host both with its port and without it, since
 * some proxies drop a non-default port. A name the router gives the PC is not here until the person sets it as the address.
 */
export function allowedHosts(a: BrowserAccessSettings, net: NetworkFacts): Set<string> {
	const hosts = ownHosts(a, net);

	if (a.address) {
		const u = new URL(a.address);
		hosts.push(u.host.toLowerCase(), u.hostname.toLowerCase());
	}

	return new Set(hosts);
}

/** The Origin headers a page may send: http:// before each of the PC's own hosts, and the address's own origin. */
export function allowedOrigins(a: BrowserAccessSettings, net: NetworkFacts): Set<string> {
	const origins = ownHosts(a, net).map((h) => `http://${h}`);

	if (a.address) {
		origins.push(a.address.toLowerCase());
	}

	return new Set(origins);
}

/**
 * The sign-in link: through the address when one is kept; else with "network" the default route's IPv4 address (so a
 * Docker or Incus bridge is not picked), then any IPv4 address, then the hostname; else 127.0.0.1.
 */
export function signinLink(a: BrowserAccessSettings, token: string, net: NetworkFacts): string {
	if (a.address) {
		return `${a.address}/?token=${token}`;
	}

	if (a.listen === "local") {
		return `http://127.0.0.1:${a.port}/?token=${token}`;
	}

	const iface = defaultInterface(net.routeText);

	const ip =
		(iface ? ipv4s(net.interfaces[iface])[0] : undefined) ??
		Object.values(net.interfaces).flatMap((e) => ipv4s(e))[0] ??
		net.hostname;

	return `http://${ip}:${a.port}/?token=${token}`;
}
