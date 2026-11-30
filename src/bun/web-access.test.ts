import { afterEach, beforeEach, expect, test } from "bun:test";
import { statSync } from "node:fs";
import type { NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import { tempHome } from "../engine/testkit";
import {
	addressOrigin,
	allowedHosts,
	allowedOrigins,
	clampBrowserAccess,
	DEFAULT_BROWSER_ACCESS,
	defaultInterface,
	loadBrowserAccess,
	networkFacts,
	readRoute,
	signinLink,
	updateBrowserAccess,
} from "./web-access";
import type { NetworkFacts } from "./web-access";

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("web-access");
});

afterEach(() => t.cleanup());

/** One IPv4 entry as networkInterfaces() gives it. */
function v4(address: string, internal = false): NetworkInterfaceInfo {
	return { address, netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal, cidr: null };
}

const ROUTE = [
	"Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT",
	"docker0\t0011A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0",
	"enp39s0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0",
	"enp39s0\t0001A8C0\t00000000\t0001\t0\t0\t100\t00FFFFFF\t0\t0\t0",
].join("\n");

const NET: NetworkFacts = {
	interfaces: { lo: [v4("127.0.0.1", true)], docker0: [v4("172.17.0.1")], enp39s0: [v4("192.168.1.194")] },
	routeText: ROUTE,
	hostname: "Desk",
};

test("anything that does not read as its kind takes its default", () => {
	expect(clampBrowserAccess(null)).toEqual(DEFAULT_BROWSER_ACCESS);
	expect(clampBrowserAccess({ on: "true", port: 80, listen: "NETWORK", address: "https://x.test/upkeep" })).toEqual(
		DEFAULT_BROWSER_ACCESS,
	);
	expect(clampBrowserAccess({ port: "8753" }).port).toBe(8753);
	expect(clampBrowserAccess({ port: 9000.5 }).port).toBe(8753);
	expect(clampBrowserAccess({ on: true, port: 9000, listen: "network", address: "https://u.example.com/" })).toEqual({
		on: true,
		port: 9000,
		listen: "network",
		address: "https://u.example.com",
	});
});

test("an address is kept only as a whole http(s) origin", () => {
	expect(addressOrigin("https://upkeep.example.com")).toBe("https://upkeep.example.com");
	expect(addressOrigin(" https://upkeep.example.com/ ")).toBe("https://upkeep.example.com");
	expect(addressOrigin("http://desk.lan:8753")).toBe("http://desk.lan:8753");
	expect(addressOrigin("https://x.test/upkeep")).toBeNull();
	expect(addressOrigin("https://x.test/?a=1")).toBeNull();
	expect(addressOrigin("https://x.test/#a")).toBeNull();
	expect(addressOrigin("ftp://x.test")).toBeNull();
	expect(addressOrigin("https://u:p@x.test")).toBeNull();
	expect(addressOrigin("not an address")).toBeNull();
});

test("the settings file reads as off when absent and round-trips what update wrote", () => {
	expect(loadBrowserAccess(t.paths)).toEqual(DEFAULT_BROWSER_ACCESS);
	expect(updateBrowserAccess(t.paths, { on: true, port: 9000 })).toEqual({
		on: true,
		port: 9000,
		listen: "local",
		address: null,
	});
	expect(loadBrowserAccess(t.paths)).toEqual({ on: true, port: 9000, listen: "local", address: null });
	expect(statSync(join(t.paths.state, "browser-access.json")).mode & 0o777).toBe(0o600);
	expect(updateBrowserAccess(t.paths, { listen: "network" }).port).toBe(9000);
});

test("the default route's interface comes from /proc/net/route's text", () => {
	expect(defaultInterface(ROUTE)).toBe("enp39s0");
	expect(defaultInterface("Iface\tDestination\n")).toBeNull();
	expect(defaultInterface("")).toBeNull();
	expect(typeof readRoute()).toBe("string");
	const now = networkFacts();
	expect(typeof now.hostname).toBe("string");
});

test("this PC only allows loopback; the network adds the PC's addresses and names; an address adds its host with and without the port", () => {
	const local = { ...DEFAULT_BROWSER_ACCESS, on: true };
	expect([...allowedHosts(local, NET)]).toEqual(["127.0.0.1:8753", "localhost:8753"]);
	const network = { ...local, listen: "network" as const };
	const hosts = allowedHosts(network, NET);

	for (const h of ["192.168.1.194:8753", "172.17.0.1:8753", "desk:8753", "desk.local:8753"]) {
		expect(hosts.has(h)).toBe(true);
	}

	expect(hosts.has("127.0.0.1:8753")).toBe(true);
	const proxied = allowedHosts({ ...local, address: "https://upkeep.example.com:8443" }, NET);
	expect(proxied.has("upkeep.example.com:8443")).toBe(true);
	expect(proxied.has("upkeep.example.com")).toBe(true);
	const origins = allowedOrigins({ ...network, address: "https://upkeep.example.com" }, NET);
	expect(origins.has("http://192.168.1.194:8753")).toBe(true);
	expect(origins.has("https://upkeep.example.com")).toBe(true);
	expect(origins.has("http://upkeep.example.com")).toBe(false);
});

test("the link goes through the address, else the default route's address, else loopback", () => {
	const token = "T".repeat(43);
	const local = { ...DEFAULT_BROWSER_ACCESS, on: true };
	expect(signinLink(local, token, NET)).toBe(`http://127.0.0.1:8753/?token=${token}`);
	expect(signinLink({ ...local, listen: "network" }, token, NET)).toBe(`http://192.168.1.194:8753/?token=${token}`);
	expect(signinLink({ ...local, address: "https://upkeep.example.com" }, token, NET)).toBe(
		`https://upkeep.example.com/?token=${token}`,
	);
	const noRoute = { ...NET, routeText: "" };
	expect(signinLink({ ...local, listen: "network" }, token, noRoute)).toBe(`http://172.17.0.1:8753/?token=${token}`);
	const nothing = { interfaces: {}, routeText: "", hostname: "desk" };
	expect(signinLink({ ...local, listen: "network" }, token, nothing)).toBe(`http://desk:8753/?token=${token}`);
});
