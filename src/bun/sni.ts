// Upkeep's own StatusNotifierItem with its menu over com.canonical.dbusmenu. Electrobun's tray (libayatana-appindicator)
// says ItemIsMenu, so a left click only opens the menu; this item says it is not one, so a left click opens the window
// and the menu stays on the right click. index.ts falls back to Electrobun's tray when this cannot start or stops.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Bus, Message, Reply, Value, Variant } from "./dbus";
import { connectBus, DBUS, DBusError, sessionSocket } from "./dbus";
import type { TrayAction, TrayItem } from "./tray-model";

/** What index.ts drives: Electrobun's tray and this item both answer to it, so the redraw code is the same for either. */
export type TrayLike = {
	readonly visible: boolean;
	/** Shows the picture `assets/tray/<name>` (a state and a tone, such as "count-2-dark"). */
	setIcon(name: string): void;
	setTitle(title: string): void;
	setMenu(menu: Array<TrayItem>): void;
};

const WATCHER = "org.kde.StatusNotifierWatcher";
const ITEM = "org.kde.StatusNotifierItem";
const MENU = "com.canonical.dbusmenu";
const PROPS = "org.freedesktop.DBus.Properties";
// Never under /org/ayatana/: Cinnamon treats items there as appindicators, with the menu on the left click again.

const ITEM_PATH = "/StatusNotifierItem";
const MENU_PATH = "/MenuBar";

// What a host that introspects (rather than using built-in interface data) needs to see.
const INTROSPECT = {
	[ITEM_PATH]: `<node><interface name="${ITEM}">
<property name="Category" type="s" access="read"/><property name="Id" type="s" access="read"/>
<property name="Title" type="s" access="read"/><property name="Status" type="s" access="read"/>
<property name="WindowId" type="i" access="read"/><property name="IconName" type="s" access="read"/>
<property name="IconPixmap" type="a(iiay)" access="read"/><property name="ToolTip" type="(sa(iiay)ss)" access="read"/>
<property name="ItemIsMenu" type="b" access="read"/><property name="Menu" type="o" access="read"/>
<method name="Activate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
<method name="SecondaryActivate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
<method name="ContextMenu"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
<method name="Scroll"><arg type="i" direction="in"/><arg type="s" direction="in"/></method>
<signal name="NewIcon"/><signal name="NewTitle"/><signal name="NewToolTip"/><signal name="NewStatus"><arg type="s"/></signal>
</interface></node>`,
	[MENU_PATH]: `<node><interface name="${MENU}">
<property name="Version" type="u" access="read"/><property name="TextDirection" type="s" access="read"/>
<property name="Status" type="s" access="read"/><property name="IconThemePath" type="as" access="read"/>
<method name="GetLayout"><arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="as" direction="in"/><arg type="u" direction="out"/><arg type="(ia{sv}av)" direction="out"/></method>
<method name="GetGroupProperties"><arg type="ai" direction="in"/><arg type="as" direction="in"/><arg type="a(ia{sv})" direction="out"/></method>
<method name="GetProperty"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method>
<method name="Event"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="u" direction="in"/></method>
<method name="EventGroup"><arg type="a(isvu)" direction="in"/><arg type="ai" direction="out"/></method>
<method name="AboutToShow"><arg type="i" direction="in"/><arg type="b" direction="out"/></method>
<method name="AboutToShowGroup"><arg type="ai" direction="in"/><arg type="ai" direction="out"/><arg type="ai" direction="out"/></method>
<signal name="LayoutUpdated"><arg type="u"/><arg type="i"/></signal>
<signal name="ItemsPropertiesUpdated"><arg type="a(ia{sv})"/><arg type="a(ias)"/></signal>
</interface></node>`,
};

/** One dbusmenu entry: its id, its properties and its children's ids. Id 0 is the root. */
type Entry = {
	id: number;
	props: Array<[string, { type: string; value: Value }]>;
	children: Array<number>;
	action?: TrayAction;
};

/**
 * The menu as dbusmenu entries, numbered depth first from 1 under the root 0. Underscores are doubled, since dbusmenu
 * reads one as a mnemonic and an app named "my_tool" would lose it. A checked flag becomes a radio mark, which is
 * what the when-done choice is; the parent's label also names the choice, for hosts that draw no mark.
 */
export function menuEntries(menu: Array<TrayItem>): Map<number, Entry> {
	const out = new Map<number, Entry>();
	out.set(0, { id: 0, props: [["children-display", { type: "s", value: "submenu" }]], children: [] });
	let next = 1;

	/** Adds the items under a parent and returns their ids. */
	const add = (items: Array<TrayItem>): Array<number> =>
		items.map((item) => {
			const id = next++;
			const entry: Entry = { id, props: [], children: [] };
			out.set(id, entry);

			if (item.type === "divider") {
				entry.props.push(["type", { type: "s", value: "separator" }]);

				return id;
			}

			entry.props.push(["label", { type: "s", value: item.label.replaceAll("_", "__") }]);

			if ("submenu" in item) {
				entry.props.push(["children-display", { type: "s", value: "submenu" }]);
				entry.children = add(item.submenu);
			} else {
				entry.action = item.action;

				if (item.checked !== undefined) {
					entry.props.push(
						["toggle-type", { type: "s", value: "radio" }],
						["toggle-state", { type: "i", value: item.checked ? 1 : 0 }],
					);
				}
			}

			return id;
		});

	const root = out.get(0);

	if (root) {
		root.children = add(menu);
	}

	return out;
}

/** A layout node (ia{sv}av) for GetLayout, `depth` levels down (-1 for all), with only the named properties (all when none). */
function layout(entries: Map<number, Entry>, id: number, depth: number, names: Array<string>): Value {
	const entry = entries.get(id);

	if (!entry) {
		throw new DBusError("org.freedesktop.DBus.Error.InvalidArgs", `no menu item ${id}`);
	}

	const children =
		depth === 0
			? []
			: entry.children.map((child) => ({ type: "(ia{sv}av)", value: layout(entries, child, depth - 1, names) }));

	return [id, pick(entry, names), children];
}

/** An entry's properties as a{sv} pairs, only the named ones when names are given. */
function pick(entry: Entry, names: Array<string>): Value {
	return entry.props.filter(([key]) => names.length === 0 || names.includes(key));
}

/** A tray picture's ARGB32 pixmaps from `<dir>/<name>-22.argb` and `<dir>/<name>.argb`; the host picks the size. */
function pixmaps(dir: string, name: string): Value {
	const out: Array<Value> = [];

	for (const [suffix, px] of [
		["-22", 22],
		["", 44],
	] as const) {
		try {
			out.push([px, px, new Uint8Array(readFileSync(join(dir, `${name}${suffix}.argb`)))]);
		} catch {
			// shortcut: a picture missing from the build leaves that size out, and the host draws what remains.
		}
	}

	return out;
}

/** The host's argument at index i, undefined when it sent fewer. */
function arg(m: Message, i: number): Value | undefined {
	return m.body[i];
}

// The menu object's own properties.
const MENU_PROPS: Array<[string, Variant]> = [
	["Version", { type: "u", value: 3 }],
	["TextDirection", { type: "s", value: "ltr" }],
	["Status", { type: "s", value: "normal" }],
	["IconThemePath", { type: "as", value: [] }],
];

/** The host's argument at index i as a string, "" when it sent none or another type. */
function text(m: Message, i: number): string {
	const value = m.body[i];

	return typeof value === "string" ? value : "";
}

/** Properties.Get and GetAll over an object's property pairs; Set is refused as an unknown method by the caller. */
function properties(m: Message, all: Array<[string, Variant]>): Reply {
	if (m.member === "GetAll") {
		return { signature: "a{sv}", body: [all] };
	}

	const found = all.find(([key]) => key === text(m, 1));

	if (!found) {
		throw new DBusError("org.freedesktop.DBus.Error.UnknownProperty", `no property ${text(m, 1)}`);
	}

	return { signature: "v", body: [found[1]] };
}

export type SniOptions = {
	env: Record<string, string | undefined>;
	pid: number;
	uid: number;
	/** The folder with the `.argb` tray pictures. */
	iconDir: string;
	/** A menu item or a left click (always "open"). */
	onAction: (action: TrayAction) => void;
	/** The item stopped: the bus closed, or the watcher left and did not come back. Called once. */
	onLost: () => void;
	/** How long registration may take before Electrobun's tray is used instead. */
	timeoutMs?: number;
	/** How long the watcher may be gone (a panel restarting) before the item gives up. */
	graceMs?: number;
	/** The bus connection; tests pass a fake. */
	connect?: (socketPath: string, uid: number) => Promise<Bus>;
};

/**
 * Starts the tray item on the session bus and registers it with the watcher, or resolves undefined, with nothing left
 * on the bus, when there is no bus, no watcher, or registration takes over `timeoutMs` (2 s). `UPKEEP_TRAY=legacy`
 * also resolves undefined, so a person whose panel misbehaves gets Electrobun's tray back (docs/window.md).
 */
export async function startSni(o: SniOptions): Promise<TrayLike | undefined> {
	const socketPath = sessionSocket(o.env);

	if (o.env.UPKEEP_TRAY === "legacy" || !socketPath) {
		return undefined;
	}

	let bus: Bus | undefined;
	let timedOut = false;

	// Connects and registers; resolves undefined when the time limit passed first.
	const attempt = (async () => {
		bus = await (o.connect ?? connectBus)(socketPath, o.uid);

		if (timedOut) {
			bus.close();

			return undefined;
		}

		// A registration that finishes after the time limit belongs to a start already given up: its close is no loss.
		return register(bus, {
			...o,
			onLost: () => {
				if (!timedOut) {
					o.onLost();
				}
			},
		});
	})().catch(() => {
		bus?.close();

		return undefined;
	});

	let timer: ReturnType<typeof setTimeout> | undefined;

	const late = new Promise<undefined>((resolve) => {
		timer = setTimeout(() => {
			timedOut = true;
			bus?.close();
			resolve(undefined);
		}, o.timeoutMs ?? 2000);
	});

	const tray = await Promise.race([attempt, late]);
	clearTimeout(timer);

	return tray;
}

/** Puts the item and its menu on a connected bus and registers them; throws when there is no watcher. */
async function register(bus: Bus, o: SniOptions): Promise<TrayLike> {
	const name = `${ITEM}-${o.pid}-1`;
	let title = "Upkeep";
	let icon: Value = [];
	let entries = menuEntries([]);
	let revision = 1;
	// Set once registered: a close before then is a failed start (startSni falls back), not a lost tray.
	let live = false;
	let lost = false;
	let grace: ReturnType<typeof setTimeout> | undefined;

	/** Gives up once: closes the bus so the item leaves the panel, and tells index.ts to put Electrobun's tray up. */
	const giveUp = () => {
		if (lost) {
			return;
		}

		lost = true;
		clearTimeout(grace);
		bus.close();

		if (live) {
			o.onLost();
		}
	};

	/** Asks the watcher to show the item; the panel then reads it back through the handlers below. */
	const registerItem = () =>
		bus.call({
			destination: WATCHER,
			path: "/StatusNotifierWatcher",
			interface: WATCHER,
			member: "RegisterStatusNotifierItem",
			signature: "s",
			body: [name],
		});

	/** The item's properties as a{sv} pairs, read fresh for each Get. */
	const itemProps = (): Array<[string, Variant]> => [
		["Category", { type: "s", value: "ApplicationStatus" }],
		["Id", { type: "s", value: "upkeep" }],
		["Title", { type: "s", value: title }],
		["Status", { type: "s", value: "Active" }],
		["WindowId", { type: "i", value: 0 }],
		["IconName", { type: "s", value: "" }],
		["IconPixmap", { type: "a(iiay)", value: icon }],
		["ToolTip", { type: "(sa(iiay)ss)", value: ["", [], title, ""] }],
		["ItemIsMenu", { type: "b", value: false }],
		["Menu", { type: "o", value: MENU_PATH }],
	];

	/** Runs a clicked menu item's action. */
	const clicked = (id: Value | undefined, event: Value | undefined) => {
		const action = typeof id === "number" ? entries.get(id)?.action : undefined;

		if (event === "clicked" && action) {
			o.onAction(action);
		}
	};

	/** The dbusmenu methods. */
	const menuCall = (m: Message): Reply | null => {
		switch (m.member) {
			case "GetLayout": {
				const names = arg(m, 2);

				return {
					signature: "u(ia{sv}av)",
					body: [
						revision,
						layout(entries, Number(arg(m, 0)), Number(arg(m, 1)), Array.isArray(names) ? names.map(String) : []),
					],
				};
			}

			case "GetGroupProperties": {
				const ids = arg(m, 0);
				const names = arg(m, 1);
				const wanted = Array.isArray(ids) && ids.length > 0 ? ids.map(Number) : [...entries.keys()];

				return {
					signature: "a(ia{sv})",
					body: [
						wanted.flatMap((id) => {
							const entry = entries.get(id);

							return entry ? [[id, pick(entry, Array.isArray(names) ? names.map(String) : [])]] : [];
						}),
					],
				};
			}

			case "GetProperty": {
				const prop = entries.get(Number(arg(m, 0)))?.props.find(([key]) => key === arg(m, 1));

				if (!prop) {
					throw new DBusError("org.freedesktop.DBus.Error.InvalidArgs", "no such menu property");
				}

				return { signature: "v", body: [prop[1]] };
			}

			case "Event": {
				clicked(arg(m, 0), arg(m, 1));

				return undefined;
			}

			case "EventGroup": {
				const events = arg(m, 0);

				for (const e of Array.isArray(events) ? events : []) {
					if (Array.isArray(e)) {
						clicked(e[0], e[1]);
					}
				}

				return { signature: "ai", body: [[]] };
			}

			case "AboutToShow": {
				return { signature: "b", body: [false] };
			}

			case "AboutToShowGroup": {
				return { signature: "aiai", body: [[], []] };
			}

			default: {
				return null;
			}
		}
	};

	bus.onCall = (m) => {
		if (m.interface === "org.freedesktop.DBus.Introspectable" && (m.path === ITEM_PATH || m.path === MENU_PATH)) {
			return { signature: "s", body: [INTROSPECT[m.path]] };
		}

		if (m.interface === "org.freedesktop.DBus.Peer" && m.member === "Ping") {
			return undefined;
		}

		if (m.path === ITEM_PATH && m.interface === PROPS) {
			return properties(m, itemProps());
		}

		if (m.path === MENU_PATH && m.interface === PROPS) {
			return properties(m, MENU_PROPS);
		}

		if (m.path === ITEM_PATH && (m.interface === ITEM || m.interface === undefined)) {
			if (m.member === "Activate" || m.member === "SecondaryActivate") {
				o.onAction("open");

				return undefined;
			}

			// The host shows the dbusmenu itself.
			if (m.member === "ContextMenu" || m.member === "Scroll") {
				throw new DBusError("org.freedesktop.DBus.Error.NotSupported", "the menu is the dbusmenu at /MenuBar");
			}
		}

		if (m.path === MENU_PATH && (m.interface === MENU || m.interface === undefined)) {
			return menuCall(m);
		}

		return null;
	};

	bus.onSignal = (m) => {
		if (m.member !== "NameOwnerChanged" || m.body[0] !== WATCHER) {
			return;
		}

		clearTimeout(grace);

		// A panel restarting drops the watcher for a moment: register with the new one, or give up if none comes.
		if (m.body[2]) {
			registerItem().catch(giveUp);
		} else {
			grace = setTimeout(giveUp, o.graceMs ?? 10_000);
		}
	};

	bus.onClose = giveUp;

	const [hasWatcher] = await bus.call({ ...DBUS, member: "NameHasOwner", signature: "s", body: [WATCHER] });

	if (hasWatcher !== true) {
		throw new Error("no StatusNotifierWatcher on the session bus");
	}

	await bus.call({
		...DBUS,
		member: "AddMatch",
		signature: "s",
		body: [
			`type='signal',sender='${DBUS.destination}',interface='${DBUS.interface}',member='NameOwnerChanged',arg0='${WATCHER}'`,
		],
	});
	// DO_NOT_QUEUE: the name carries the pid, so nobody else holds it.
	await bus.call({ ...DBUS, member: "RequestName", signature: "su", body: [name, 4] });
	await registerItem();
	live = true;

	return {
		get visible() {
			return !lost;
		},
		setIcon: (next) => {
			icon = pixmaps(o.iconDir, next);
			bus.emit(ITEM_PATH, ITEM, "NewIcon");
		},
		setTitle: (next) => {
			title = next;
			bus.emit(ITEM_PATH, ITEM, "NewTitle");
			bus.emit(ITEM_PATH, ITEM, "NewToolTip");
		},
		setMenu: (menu) => {
			entries = menuEntries(menu);
			revision += 1;
			bus.emit(MENU_PATH, MENU, "LayoutUpdated", "ui", [revision, 0]);
		},
	};
}
