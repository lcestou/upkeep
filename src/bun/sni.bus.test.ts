// The tray item on a real bus: a private dbus-daemon in a temp dir, and a fake panel watcher written with GLib's own
// D-Bus code (python3-gi), so the wire format is checked against another implementation, not against itself. No panel
// or session bus of the person running the tests is touched. Skipped where dbus-daemon or python3-gi is missing.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startSni } from "./sni";
import type { TrayAction } from "./tray-model";

const WATCHER_PY = String.raw`import sys, json, gi
gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib

XML = '<node><interface name="org.kde.StatusNotifierWatcher"><method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method></interface></node>'
conn = Gio.bus_get_sync(Gio.BusType.SESSION, None)
item = {}

def out(x):
    print(json.dumps(x), flush=True)

def on_call(c, sender, path, iface, method, params, inv):
    item["name"] = params.unpack()[0]
    inv.return_value(None)
    out({"registered": item["name"]})

conn.register_object("/StatusNotifierWatcher", Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0], on_call, None, None)
owner = Gio.bus_own_name_on_connection(conn, "org.kde.StatusNotifierWatcher", 0, lambda *a: out({"owned": True}), None)

def call(path, iface, method, args, reply):
    r = conn.call_sync(item["name"], path, iface, method, args, GLib.VariantType(reply) if reply else None, 0, 2000, None)
    return r.unpack() if r else None

def on_line(*_):
    line = sys.stdin.readline().split()
    if not line:
        loop.quit()
        return False
    cmd = line[0]
    try:
        if cmd == "props":
            (d,) = call("/StatusNotifierItem", "org.freedesktop.DBus.Properties", "GetAll", GLib.Variant("(s)", ("org.kde.StatusNotifierItem",)), "(a{sv})")
            out({"Title": d["Title"], "ItemIsMenu": d["ItemIsMenu"], "Menu": d["Menu"], "sizes": [[w, h, len(b)] for w, h, b in d["IconPixmap"]]})
        elif cmd == "activate":
            call("/StatusNotifierItem", "org.kde.StatusNotifierItem", "Activate", GLib.Variant("(ii)", (0, 0)), None)
            out({"ok": cmd})
        elif cmd == "layout":
            out(call("/MenuBar", "com.canonical.dbusmenu", "GetLayout", GLib.Variant("(iias)", (0, -1, [])), "(u(ia{sv}av))"))
        elif cmd == "click":
            call("/MenuBar", "com.canonical.dbusmenu", "Event", GLib.Variant("(isvu)", (int(line[1]), "clicked", GLib.Variant("i", 0), 0)), None)
            out({"ok": cmd})
        elif cmd == "release":
            Gio.bus_unown_name(owner)
            out({"ok": cmd})
    except Exception as e:
        out({"error": str(e)})
    return True

GLib.io_add_watch(sys.stdin.fileno(), GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP, on_line)
loop = GLib.MainLoop()
loop.run()
`;

const haveTools =
	Bun.which("dbus-daemon") !== null &&
	Bun.spawnSync(["python3", "-c", "import gi; gi.require_version('Gio', '2.0'); from gi.repository import Gio"])
		.exitCode === 0;

const cleanup: Array<() => void> = [];

afterEach(() => {
	for (const undo of cleanup.splice(0).toReversed()) {
		undo();
	}
});

/** Reads a child's stdout a line at a time; throws when it ends first. */
function lineReader(stream: ReadableStream<Uint8Array>): () => Promise<string> {
	const reader = stream.getReader();
	let buffer = "";

	return async () => {
		while (!buffer.includes("\n")) {
			// oxlint-disable-next-line no-await-in-loop -- a line arrives in chunks, read in order
			const { value, done } = await reader.read();

			if (done) {
				throw new Error(`stream ended; had ${buffer}`);
			}

			buffer += new TextDecoder().decode(value);
		}

		const end = buffer.indexOf("\n");
		const line = buffer.slice(0, end);
		buffer = buffer.slice(end + 1);

		return line;
	};
}

test.skipIf(!haveTools)(
	"on a real bus the item registers, opens on a click, serves its menu and falls back when the watcher leaves",
	async () => {
		const dir = mkdtempSync(join(tmpdir(), "upkeep-sni-"));
		cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
		const address = `unix:path=${join(dir, "bus")}`;
		const env = { DBUS_SESSION_BUS_ADDRESS: address };

		const daemon = Bun.spawn(["dbus-daemon", "--session", `--address=${address}`, "--nofork", "--print-address=1"], {
			stdout: "pipe",
			stderr: "ignore",
		});

		cleanup.push(() => daemon.kill());
		await lineReader(daemon.stdout)();

		const actions: Array<TrayAction> = [];
		let lost = 0;

		const options = {
			env,
			pid: 4242,
			uid: process.getuid?.() ?? 0,
			iconDir: join(import.meta.dir, "../../assets/tray"),
			onAction: (a: TrayAction) => actions.push(a),
			onLost: () => lost++,
			graceMs: 50,
		};

		// No watcher yet: the framework's tray is used.
		expect(await startSni(options)).toBeUndefined();

		writeFileSync(join(dir, "watcher.py"), WATCHER_PY);

		const watcher = Bun.spawn(["python3", "-I", join(dir, "watcher.py")], {
			stdin: "pipe",
			stdout: "pipe",
			stderr: "inherit",
			env: { ...process.env, ...env },
		});

		cleanup.push(() => watcher.kill());
		const read = lineReader(watcher.stdout);
		/** Sends the watcher a command and parses its answer. */

		const say = async (command: string): Promise<string> => {
			void watcher.stdin.write(`${command}\n`);
			void watcher.stdin.flush();

			return read();
		};

		expect(JSON.parse(await read())).toEqual({ owned: true });

		const tray = await startSni(options);

		expect(tray?.visible).toBe(true);
		expect(JSON.parse(await read())).toEqual({ registered: "org.kde.StatusNotifierItem-4242-1" });

		tray?.setTitle("Upkeep: 1 update");
		tray?.setIcon("count-1");
		tray?.setMenu([
			{ type: "normal", label: "Open Upkeep", action: "open" },
			{ type: "divider" },
			{
				type: "normal",
				label: "When done: Nothing",
				submenu: [{ type: "normal", label: "Nothing", action: "then-nothing", checked: true }],
			},
			{ type: "normal", label: "Check now", action: "check" },
		]);

		expect(JSON.parse(await say("props"))).toEqual({
			Title: "Upkeep: 1 update",
			ItemIsMenu: false,
			Menu: "/MenuBar",
			sizes: [
				[22, 22, 1936],
				[44, 44, 7744],
			],
		});
		expect(JSON.parse(await say("activate"))).toEqual({ ok: "activate" });
		expect(JSON.parse(await say("layout"))).toEqual([
			2,
			[
				0,
				{ "children-display": "submenu" },
				[
					[1, { label: "Open Upkeep" }, []],
					[2, { type: "separator" }, []],
					[
						3,
						{ label: "When done: Nothing", "children-display": "submenu" },
						[[4, { label: "Nothing", "toggle-type": "radio", "toggle-state": 1 }, []]],
					],
					[5, { label: "Check now" }, []],
				],
			],
		]);
		expect(JSON.parse(await say("click 5"))).toEqual({ ok: "click" });
		expect(actions).toEqual(["open", "check"]);

		expect(JSON.parse(await say("release"))).toEqual({ ok: "release" });
		await Bun.sleep(300);

		expect(lost).toBe(1);
		expect(tray?.visible).toBe(false);
	},
	15_000,
);
