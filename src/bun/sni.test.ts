import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Bus, Message, Outgoing, Reply, Value } from "./dbus";
import { DBusError, METHOD_CALL, SIGNAL } from "./dbus";
import type { SniOptions } from "./sni";
import { menuEntries, startSni } from "./sni";
import type { TrayAction, TrayItem } from "./tray-model";

const ICONS = join(import.meta.dir, "../../assets/tray");
const WATCHER = "org.kde.StatusNotifierWatcher";

type Fake = { bus: Bus; calls: Array<Omit<Outgoing, "type">>; signals: Array<Array<unknown>>; closed: () => boolean };

/** A bus that records calls and signals; `watcher` is NameHasOwner's answer. */
function fakeBus(watcher = true): Fake {
	const calls: Fake["calls"] = [];
	const signals: Fake["signals"] = [];
	let closed = false;

	const bus: Bus = {
		name: ":1.9",
		call: async (m) => {
			calls.push(m);

			return m.member === "NameHasOwner" ? [watcher] : [];
		},
		emit: (...args) => signals.push(args),
		onCall: () => null,
		onSignal: () => {},
		onClose: () => {},
		close: () => {
			if (!closed) {
				closed = true;
				bus.onClose();
			}
		},
	};

	return { bus, calls, signals, closed: () => closed };
}

/** Starts the item on a fake bus; returns it with what it did. */
async function start(fake = fakeBus(), extra: Partial<SniOptions> = {}) {
	const actions: Array<TrayAction> = [];
	let lost = 0;

	const tray = await startSni({
		env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/nowhere" },
		pid: 123,
		uid: 1000,
		iconDir: ICONS,
		onAction: (a) => actions.push(a),
		onLost: () => lost++,
		connect: async () => fake.bus,
		...extra,
	});

	return { tray, actions, lost: () => lost, ...fake };
}

/** A GetAll answer's properties by name, with their values unwrapped from the variants. */
function propsOf(reply: Reply | null): Map<string, Value> {
	const out = new Map<string, Value>();
	const pairs = reply?.body[0];

	for (const pair of Array.isArray(pairs) ? pairs : []) {
		const value = Array.isArray(pair) ? pair[1] : undefined;

		if (Array.isArray(pair) && typeof pair[0] === "string" && typeof value === "object" && "value" in value) {
			out.set(pair[0], value.value);
		}
	}

	return out;
}

/** A method call from the panel. */
const ask = (bus: Bus, path: string, iface: string, member: string, body: Array<Value> = []) =>
	bus.onCall({ type: METHOD_CALL, flags: 0, serial: 1, path, interface: iface, member, signature: "", body });

const MENU: Array<TrayItem> = [
	{ type: "normal", label: "Open Upkeep", action: "open" },
	{ type: "divider" },
	{
		type: "normal",
		label: "When done: Nothing",
		submenu: [
			{ type: "normal", label: "Nothing", action: "then-nothing", checked: true },
			{ type: "normal", label: "Quit", action: "then-quit", checked: false },
		],
	},
	{ type: "normal", label: "Check my_tool", action: "check" },
];

test("UPKEEP_TRAY=legacy and a missing bus give no item, without touching a bus", async () => {
	let connects = 0;

	const connect = async () => {
		connects++;

		return fakeBus().bus;
	};

	expect(
		(await start(undefined, { env: { UPKEEP_TRAY: "legacy", XDG_RUNTIME_DIR: "/r" }, connect })).tray,
	).toBeUndefined();
	expect((await start(undefined, { env: {}, connect })).tray).toBeUndefined();
	expect(connects).toBe(0);
});

test("no watcher on the bus gives no item, closes the bus and reports no loss", async () => {
	const s = await start(fakeBus(false));

	expect(s.tray).toBeUndefined();
	expect(s.closed()).toBe(true);
	expect(s.lost()).toBe(0);
	expect(s.calls.map((c) => c.member)).toEqual(["NameHasOwner"]);
});

test("a bus that cannot be reached gives no item", async () => {
	const s = await start(undefined, {
		connect: async () => {
			throw new Error("refused");
		},
	});

	expect(s.tray).toBeUndefined();
});

test("registration past the time limit gives no item, and a bus that comes late is closed", async () => {
	const fake = fakeBus();
	let arrive: (b: Bus) => void = () => {};

	const s = await start(fake, {
		timeoutMs: 10,
		connect: async () =>
			new Promise<Bus>((resolve) => {
				arrive = resolve;
			}),
	});

	expect(s.tray).toBeUndefined();
	arrive(fake.bus);
	await Bun.sleep(5);
	expect(fake.closed()).toBe(true);
	expect(s.lost()).toBe(0);
});

test("a registration that finishes past the time limit never reports a lost tray", async () => {
	const fake = fakeBus();
	const call = fake.bus.call;
	let closed = false;
	// A real socket reports its close a moment after close(); the watcher answers Register just before that.
	fake.bus.call = async (m) =>
		m.member === "RegisterStatusNotifierItem" ? Bun.sleep(20).then(() => call(m)) : call(m);
	fake.bus.close = () => {
		if (!closed) {
			closed = true;
			setTimeout(() => fake.bus.onClose(), 30);
		}
	};

	const s = await start(fake, { timeoutMs: 10 });

	expect(s.tray).toBeUndefined();
	await Bun.sleep(50);
	expect(closed).toBe(true);
	expect(s.lost()).toBe(0);
});

test("the item registers with the watcher under its pid name and is not a menu", async () => {
	const s = await start();
	const name = "org.kde.StatusNotifierItem-123-1";

	expect(s.tray?.visible).toBe(true);
	expect(s.calls.map((c) => [c.member, c.body])).toEqual([
		["NameHasOwner", [WATCHER]],
		[
			"AddMatch",
			[
				"type='signal',sender='org.freedesktop.DBus',interface='org.freedesktop.DBus',member='NameOwnerChanged',arg0='org.kde.StatusNotifierWatcher'",
			],
		],
		["RequestName", [name, 4]],
		["RegisterStatusNotifierItem", [name]],
	]);

	const all = ask(s.bus, "/StatusNotifierItem", "org.freedesktop.DBus.Properties", "GetAll", [
		"org.kde.StatusNotifierItem",
	]);

	const props = propsOf(all);

	expect(props.get("ItemIsMenu")).toBe(false);
	expect(props.get("Menu")).toBe("/MenuBar");
	expect(props.get("Category")).toBe("ApplicationStatus");
});

test("title and icon changes are read back and signalled", async () => {
	const s = await start();
	s.tray?.setTitle("Upkeep: 2 updates");
	s.tray?.setIcon("count-2");

	const get = (prop: string) =>
		ask(s.bus, "/StatusNotifierItem", "org.freedesktop.DBus.Properties", "Get", ["org.kde.StatusNotifierItem", prop]);

	expect(get("Title")?.body).toEqual([{ type: "s", value: "Upkeep: 2 updates" }]);
	expect(get("ToolTip")?.body).toEqual([{ type: "(sa(iiay)ss)", value: ["", [], "Upkeep: 2 updates", ""] }]);

	// The pictures handed over are the rendered ARGB32 files, one 4-byte pixel each.
	const sizes = (picture: string) => Bun.file(join(ICONS, `${picture}.argb`)).size;

	expect(get("IconPixmap")?.body).toEqual([
		{
			type: "a(iiay)",
			value: [
				[22, 22, expect.any(Uint8Array)],
				[44, 44, expect.any(Uint8Array)],
			],
		},
	]);
	expect([sizes("count-2-22"), sizes("count-2")]).toEqual([22 * 22 * 4, 44 * 44 * 4]);
	expect(s.signals.map((x) => x[2])).toEqual(["NewTitle", "NewToolTip", "NewIcon"]);
	expect(() => get("Nope")).toThrow(DBusError);

	s.tray?.setIcon("not-drawn");
	expect(get("IconPixmap")?.body).toEqual([{ type: "a(iiay)", value: [] }]);
});

test("a left or middle click opens the window, and the host draws the menu itself", async () => {
	const s = await start();
	const item = (member: string) => ask(s.bus, "/StatusNotifierItem", "org.kde.StatusNotifierItem", member, [0, 0]);

	item("Activate");
	item("SecondaryActivate");
	expect(s.actions).toEqual(["open", "open"]);
	expect(() => item("ContextMenu")).toThrow("dbusmenu");
	expect(() => item("Scroll")).toThrow("dbusmenu");
	expect(item("Other")).toBeNull();
	expect(ask(s.bus, "/Elsewhere", "org.kde.StatusNotifierItem", "Activate")).toBeNull();
	expect(ask(s.bus, "/StatusNotifierItem", "org.freedesktop.DBus.Introspectable", "Introspect")?.body).toEqual([
		expect.stringContaining("ItemIsMenu"),
	]);
	expect(ask(s.bus, "/MenuBar", "org.freedesktop.DBus.Introspectable", "Introspect")?.body).toEqual([
		expect.stringContaining("GetLayout"),
	]);
	expect(ask(s.bus, "/", "org.freedesktop.DBus.Peer", "Ping")).toBeUndefined();
});

test("the menu layout carries labels, separators, the submenu and the radio marks", async () => {
	const s = await start();
	s.tray?.setMenu(MENU);

	expect(s.signals.at(-1)).toEqual(["/MenuBar", "com.canonical.dbusmenu", "LayoutUpdated", "ui", [2, 0]]);

	const menu = (member: string, body: Array<Value> = []) =>
		ask(s.bus, "/MenuBar", "com.canonical.dbusmenu", member, body);

	const full = menu("GetLayout", [0, -1, []]);
	const s1 = (value: string) => ({ type: "s", value });

	const node = (id: number, props: Array<Value>, children: Array<Value> = []) => ({
		type: "(ia{sv}av)",
		value: [id, props, children],
	});

	expect(full?.signature).toBe("u(ia{sv}av)");
	expect(full?.body).toEqual([
		2,
		[
			0,
			[["children-display", s1("submenu")]],
			[
				node(1, [["label", s1("Open Upkeep")]]),
				node(2, [["type", s1("separator")]]),
				node(
					3,
					[
						["label", s1("When done: Nothing")],
						["children-display", s1("submenu")],
					],
					[
						node(4, [
							["label", s1("Nothing")],
							["toggle-type", s1("radio")],
							["toggle-state", { type: "i", value: 1 }],
						]),
						node(5, [
							["label", s1("Quit")],
							["toggle-type", s1("radio")],
							["toggle-state", { type: "i", value: 0 }],
						]),
					],
				),
				node(6, [["label", s1("Check my__tool")]]),
			],
		],
	]);

	expect(menu("GetLayout", [3, 0, ["label"]])?.body[1]).toEqual([3, [["label", s1("When done: Nothing")]], []]);
	expect(() => menu("GetLayout", [99, -1, []])).toThrow("no menu item 99");
	expect(menu("GetGroupProperties", [[1, 99], ["label"]])?.body).toEqual([[[1, [["label", s1("Open Upkeep")]]]]]);
	expect(menu("GetGroupProperties", [[], []])?.body[0]).toHaveLength(7);
	expect(menu("GetProperty", [4, "toggle-state"])?.body).toEqual([{ type: "i", value: 1 }]);
	expect(() => menu("GetProperty", [4, "nope"])).toThrow(DBusError);
	expect(menu("AboutToShow", [0])?.body).toEqual([false]);
	expect(menu("AboutToShowGroup", [[0]])?.body).toEqual([[], []]);
	expect(menu("Unknown")).toBeNull();

	const props = ask(s.bus, "/MenuBar", "org.freedesktop.DBus.Properties", "GetAll", ["com.canonical.dbusmenu"]);

	expect(propsOf(props).get("Version")).toBe(3);
});

test("a clicked menu item runs its action, through Event or EventGroup", async () => {
	const s = await start();
	s.tray?.setMenu(MENU);
	const menu = (member: string, body: Array<Value>) => ask(s.bus, "/MenuBar", "com.canonical.dbusmenu", member, body);
	const zero = { type: "i", value: 0 };

	menu("Event", [6, "clicked", zero, 0]);
	menu("Event", [6, "hovered", zero, 0]);
	menu("Event", [3, "clicked", zero, 0]);
	menu("Event", [42, "clicked", zero, 0]);
	expect(menu("EventGroup", [[[5, "clicked", zero, 0], "junk"]])?.body).toEqual([[]]);
	expect(s.actions).toEqual(["check", "then-quit"]);
});

test("a watcher that comes back gets the item again; one that stays gone falls back", async () => {
	const s = await start(undefined, { graceMs: 10 });

	const owner = (body: Array<Value>) =>
		s.bus.onSignal({
			type: SIGNAL,
			flags: 0,
			serial: 1,
			member: "NameOwnerChanged",
			signature: "sss",
			body,
		} satisfies Message);

	owner(["org.example.Other", "", ":1.3"]);
	owner([WATCHER, ":1.2", ""]);
	owner([WATCHER, "", ":1.5"]);
	await Bun.sleep(20);

	expect(s.calls.filter((c) => c.member === "RegisterStatusNotifierItem").length).toBe(2);
	expect(s.lost()).toBe(0);

	owner([WATCHER, ":1.5", ""]);
	await Bun.sleep(20);

	expect(s.lost()).toBe(1);
	expect(s.closed()).toBe(true);
	expect(s.tray?.visible).toBe(false);
});

test("a bus that closes after registration falls back once", async () => {
	const s = await start();
	s.bus.close();
	s.bus.onClose();

	expect(s.lost()).toBe(1);
});

test("menuEntries numbers items depth first and doubles underscores", () => {
	const entries = menuEntries(MENU);

	expect([...entries.keys()]).toEqual([0, 1, 2, 3, 4, 5, 6]);
	expect(entries.get(3)?.children).toEqual([4, 5]);
	expect(entries.get(6)?.action).toBe("check");
});
