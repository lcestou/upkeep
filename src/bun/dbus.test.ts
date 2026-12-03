import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Value } from "./dbus";
import {
	connectBus,
	DBusError,
	decodeMessage,
	encodeMessage,
	ERROR,
	marshal,
	METHOD_CALL,
	METHOD_RETURN,
	sessionSocket,
	SIGNAL,
	splitTypes,
	unmarshal,
} from "./dbus";

/** What a promise rejects with; throws when it resolves instead. */
async function rejection(promise: Promise<unknown>): Promise<Error> {
	try {
		await promise;
	} catch (cause) {
		if (cause instanceof Error) {
			return cause;
		}
	}

	throw new Error("the promise did not reject with an Error");
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
// Expected bytes written field by field, so each value's padding shows.

const joined = (...parts: Array<string>) => parts.join("");

test("splitTypes cuts a signature into complete types", () => {
	expect(splitTypes("sa{sv}i(ia{sv}av)")).toEqual(["s", "a{sv}", "i", "(ia{sv}av)"]);
	expect(splitTypes("")).toEqual([]);
	expect(() => splitTypes("(i")).toThrow("unterminated");
	expect(() => splitTypes("a")).toThrow("ends early");
});

test("marshal writes each basic type little-endian, aligned from the body start", () => {
	expect(hex(marshal("y", [7]))).toBe("07");
	expect(hex(marshal("yb", [1, true]))).toBe(joined("01000000", "01000000"));
	expect(hex(marshal("yn", [1, -2]))).toBe(joined("0100", "feff"));
	expect(hex(marshal("yq", [1, 2]))).toBe(joined("0100", "0200"));
	expect(hex(marshal("yi", [1, -1]))).toBe(joined("01000000", "ffffffff"));
	expect(hex(marshal("yu", [1, 5]))).toBe(joined("01000000", "05000000"));
	expect(hex(marshal("yx", [1, -1n]))).toBe(joined("0100000000000000", "ffffffffffffffff"));
	expect(hex(marshal("t", [258]))).toBe("0201000000000000");
	expect(hex(marshal("d", [1]))).toBe("000000000000f03f");
	expect(hex(marshal("s", ["hi"]))).toBe(joined("02000000", "686900"));
	expect(hex(marshal("o", ["/a"]))).toBe(joined("02000000", "2f6100"));
	expect(hex(marshal("g", ["s"]))).toBe(joined("01", "7300"));
	expect(hex(marshal("v", [{ type: "i", value: -1 }]))).toBe(joined("01690000", "ffffffff"));
});

test("marshal pads arrays to their element, without counting the padding in the length", () => {
	// An array of 8-aligned structs: its length 4, then 4 bytes of padding before the first element.
	expect(hex(marshal("a(i)", [[[3]]]))).toBe(joined("04000000", "00000000", "03000000"));
	expect(hex(marshal("a{sv}", [[["k", { type: "b", value: false }]]]))).toBe(
		joined("10000000", "00000000", "01000000", "6b00", "01", "6200", "000000", "00000000"),
	);
	expect(hex(marshal("ay", [Uint8Array.of(1, 2)]))).toBe(joined("02000000", "0102"));
	expect(hex(marshal("ay", [[1, 2]]))).toBe(joined("02000000", "0102"));
	expect(hex(marshal("as", [[]]))).toBe("00000000");
});

test("marshal refuses values that do not fit the signature", () => {
	expect(() => marshal("i", ["x"])).toThrow("wants a number");
	expect(() => marshal("x", ["x"])).toThrow("wants an integer");
	expect(() => marshal("s", [1])).toThrow("wants a string");
	expect(() => marshal("ai", [1])).toThrow("wants an array");
	expect(() => marshal("v", [[1]])).toThrow("v wants");
	expect(() => marshal("(ii)", [[1]])).toThrow("wants 2 values");
	expect(() => marshal("ii", [1])).toThrow("wants 2 values");
	expect(() => marshal("h", [{ type: "i", value: 1 }])).toThrow("wants a number");
	expect(() => marshal("z", [1])).toThrow("unsupported type");
});

test("unmarshal reads back every type marshal writes", () => {
	const sig = "ybnqiuxtdsogva{sv}(ia{sv}av)ay";

	const body: Array<Value> = [
		255,
		true,
		-3,
		65_535,
		-70_000,
		4_000_000_000,
		-5n,
		6n,
		1.5,
		"héllo",
		"/x/y",
		"a{sv}",
		{ type: "as", value: ["a", "b"] },
		[["label", { type: "s", value: "Open" }]],
		[1, [], [{ type: "(ia{sv}av)", value: [2, [], []] }]],
		Uint8Array.of(9, 8, 7),
	];

	expect(unmarshal(sig, marshal(sig, body))).toEqual(body);
});

test("unmarshal reads big-endian bodies and refuses a short or a long one", () => {
	expect(unmarshal("u", Uint8Array.of(0, 0, 1, 2), false)).toEqual([258]);
	expect(unmarshal("n", Uint8Array.of(0xff, 0xfe), false)).toEqual([-2]);
	expect(() => unmarshal("u", Uint8Array.of(1, 2))).toThrow("ends early");
	expect(() => unmarshal("y", Uint8Array.of(1, 2))).toThrow("longer");
	expect(() => unmarshal("v", marshal("g", ["ii"]))).toThrow("single type");
	expect(() => unmarshal("z", Uint8Array.of(1))).toThrow("unsupported type");
});

test("a message survives encode and decode, and a partial one waits for more bytes", () => {
	const bytes = encodeMessage(
		{
			type: METHOD_CALL,
			path: "/StatusNotifierItem",
			interface: "org.kde.StatusNotifierItem",
			member: "Activate",
			destination: ":1.2",
			signature: "ii",
			body: [3, 4],
		},
		9,
	);

	// Little-endian, method call, no flags, version 1, an 8-byte body, serial 9.
	expect(hex(bytes.subarray(0, 12))).toBe(joined("6c010001", "08000000", "09000000"));
	expect(decodeMessage(bytes.subarray(0, 15))).toBeUndefined();
	expect(decodeMessage(bytes.subarray(0, bytes.length - 1))).toBeUndefined();

	const got = decodeMessage(bytes);

	expect(got?.size).toBe(bytes.length);
	expect(got?.message).toEqual({
		type: METHOD_CALL,
		flags: 0,
		serial: 9,
		path: "/StatusNotifierItem",
		interface: "org.kde.StatusNotifierItem",
		member: "Activate",
		destination: ":1.2",
		signature: "ii",
		body: [3, 4],
	});
	expect(() => decodeMessage(new Uint8Array(16).fill(0x41))).toThrow("not a D-Bus message");
});

test("decodeMessage reads a big-endian message as the bus passes it on", () => {
	// A signal from a big-endian sender: header fields PATH "/" and MEMBER "X", body "u" 1.
	const fields = [
		[1, 1, 0x6f, 0, 0, 0, 0, 1, 0x2f, 0],
		[0, 0, 0, 0, 0, 0],
		[3, 1, 0x73, 0, 0, 0, 0, 1, 0x58, 0],
		[0, 0, 0, 0, 0, 0],
		[8, 1, 0x67, 0, 1, 0x75, 0],
	].flat();

	const head = [0x42, SIGNAL, 0, 1, 0, 0, 0, 4, 0, 0, 0, 7, 0, 0, 0, fields.length];
	const pad = (8 - ((head.length + fields.length) % 8)) % 8;
	const bytes = Uint8Array.from([...head, ...fields, ...Array.from({ length: pad }, () => 0), 0, 0, 0, 1]);

	expect(decodeMessage(bytes)?.message).toMatchObject({ type: SIGNAL, serial: 7, path: "/", member: "X", body: [1] });
});

test("sessionSocket finds the socket in the address, the runtime folder, or nowhere", () => {
	expect(sessionSocket({ DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" })).toBe("/run/user/1000/bus");
	expect(sessionSocket({ DBUS_SESSION_BUS_ADDRESS: "unix:abstract=/tmp/dbus-AbC,guid=12" })).toBe("\0/tmp/dbus-AbC");
	expect(sessionSocket({ DBUS_SESSION_BUS_ADDRESS: "tcp:host=x,port=1;unix:path=/a%2cb" })).toBe("/a,b");
	expect(sessionSocket({ DBUS_SESSION_BUS_ADDRESS: "unix:runtime=yes", XDG_RUNTIME_DIR: "/run/user/7" })).toBe(
		"/run/user/7/bus",
	);
	expect(sessionSocket({ DBUS_SESSION_BUS_ADDRESS: "unix:path=%zz,abstract=ok" })).toBe("\0ok");
	expect(sessionSocket({ DBUS_SESSION_BUS_ADDRESS: "tcp:host=x" })).toBeUndefined();
	expect(sessionSocket({ XDG_RUNTIME_DIR: "/run/user/7" })).toBe("/run/user/7/bus");
	expect(sessionSocket({})).toBeUndefined();
});

// A fake bus daemon on a unix socket in a temp dir: it takes the login, answers Hello, and hands every later message
// to the test, which can send its own.
type FakeDaemon = {
	path: string;
	got: Array<Message>;
	send: (m: Parameters<typeof encodeMessage>[0]) => void;
	raw: (bytes: Uint8Array) => void;
	next: () => Promise<Message>;
	stop: () => void;
};

let dir = "";

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
		dir = "";
	}
});

/** Starts the fake daemon; `login` is its answer to the AUTH line. */
function fakeDaemon(login = "OK 0123456789abcdef\r\n"): FakeDaemon {
	dir = mkdtempSync(join(tmpdir(), "upkeep-dbus-"));
	const path = join(dir, "bus");
	const got: Array<Message> = [];
	const waiters: Array<(m: Message) => void> = [];
	let serial = 100;
	let inbox = new Uint8Array(0);
	let authed = false;
	let answered = false;
	let client: { write: (b: Uint8Array) => number; end: () => void } | undefined;

	const server = Bun.listen({
		unix: path,
		socket: {
			open: (s) => {
				client = s;
			},
			data: (s, data) => {
				inbox = Uint8Array.from([...inbox, ...data]);

				if (!authed) {
					const text = Buffer.from(inbox).toString("latin1");
					const auth = /^\0AUTH EXTERNAL ([0-9a-f]+)\r\n/.exec(text);

					if (auth && !answered) {
						answered = true;
						expect(Buffer.from(auth[1] ?? "", "hex").toString()).toBe(String(process.getuid?.()));
						s.write(login);
					}

					const begin = text.indexOf("BEGIN\r\n");

					if (begin < 0) {
						return;
					}

					authed = true;
					inbox = inbox.slice(begin + 7);
				}

				for (let m = decodeMessage(inbox); m; m = decodeMessage(inbox)) {
					inbox = inbox.slice(m.size);

					if (m.message.member === "Hello") {
						s.write(
							encodeMessage(
								{ type: METHOD_RETURN, replySerial: m.message.serial, signature: "s", body: [":1.42"] },
								serial++,
							),
						);
					} else {
						const w = waiters.shift();

						if (w) {
							w(m.message);
						} else {
							got.push(m.message);
						}
					}
				}
			},
		},
	});

	return {
		path,
		got,
		send: (m) => client?.write(encodeMessage(m, serial++)),
		raw: (bytes) => client?.write(bytes),
		next: async () => {
			const m = got.shift();

			return (
				m ??
				new Promise((resolve) => {
					waiters.push(resolve);
				})
			);
		},
		stop: () => {
			client?.end();
			server.stop(true);
		},
	};
}

test("connectBus logs in with the uid, says Hello, and calls methods", async () => {
	const daemon = fakeDaemon();
	const bus = await connectBus(daemon.path, process.getuid?.() ?? 0);

	expect(bus.name).toBe(":1.42");

	const reply = bus.call({
		destination: "a.b",
		path: "/",
		interface: "a.b",
		member: "Echo",
		signature: "s",
		body: ["x"],
	});

	const call = await daemon.next();

	expect(call).toMatchObject({ type: METHOD_CALL, member: "Echo", body: ["x"] });

	daemon.send({ type: METHOD_RETURN, replySerial: call.serial, signature: "s", body: ["y"] });

	expect(await reply).toEqual(["y"]);

	const failing = bus.call({ destination: "a.b", path: "/", member: "Fail" });
	const second = await daemon.next();
	daemon.send({ type: ERROR, replySerial: second.serial, errorName: "a.b.Nope", signature: "s", body: ["no"] });

	expect(await rejection(failing)).toMatchObject({ errorName: "a.b.Nope", message: "no" });

	bus.close();
	daemon.stop();
});

test("connectBus answers method calls through its handler and passes signals on", async () => {
	const daemon = fakeDaemon();
	const bus = await connectBus(daemon.path, process.getuid?.() ?? 0);
	const signals: Array<Message> = [];

	bus.onSignal = (m) => signals.push(m);
	bus.onCall = (m) => {
		if (m.member === "Ok") {
			return { signature: "i", body: [1] };
		}

		if (m.member === "Empty") {
			return undefined;
		}

		if (m.member === "Named") {
			throw new DBusError("a.b.Named", "named");
		}

		if (m.member === "Plain") {
			throw new Error("plain");
		}

		return null;
	};

	const ask = (member: string, flags = 0) =>
		daemon.send({ type: METHOD_CALL, path: "/", interface: "a.b", member, sender: ":1.1", flags });

	ask("Ok");
	expect(await daemon.next()).toMatchObject({ type: METHOD_RETURN, destination: ":1.1", body: [1] });
	ask("Empty");
	expect(await daemon.next()).toMatchObject({ type: METHOD_RETURN, signature: "", body: [] });
	ask("Named");
	expect(await daemon.next()).toMatchObject({ type: ERROR, errorName: "a.b.Named", body: ["named"] });
	ask("Plain");
	expect(await daemon.next()).toMatchObject({ type: ERROR, errorName: "org.freedesktop.DBus.Error.Failed" });
	ask("Missing");
	expect(await daemon.next()).toMatchObject({ type: ERROR, errorName: "org.freedesktop.DBus.Error.UnknownMethod" });
	// No reply wanted: the next thing the daemon sees is the signal sent after it.
	ask("Ok", 1);
	bus.emit("/", "a.b", "Changed", "u", [2]);
	expect(await daemon.next()).toMatchObject({ type: SIGNAL, member: "Changed", body: [2] });

	daemon.send({ type: SIGNAL, path: "/", interface: "a.b", member: "Ping" });
	await Bun.sleep(20);
	expect(signals.map((s) => s.member)).toEqual(["Ping"]);

	bus.close();
	daemon.stop();
});

test("a closed connection fails waiting calls, tells the owner once, and refuses new calls", async () => {
	const daemon = fakeDaemon();
	const bus = await connectBus(daemon.path, process.getuid?.() ?? 0);
	let closes = 0;
	bus.onClose = () => closes++;

	const waiting = bus.call({ destination: "a.b", path: "/", member: "Slow" });
	await daemon.next();
	daemon.stop();

	expect(await rejection(waiting)).toHaveProperty("message", "bus closed");
	await Bun.sleep(20);
	expect(closes).toBe(1);
	expect(await rejection(bus.call({ destination: "a.b", path: "/", member: "Late" }))).toHaveProperty(
		"message",
		"bus closed",
	);
	bus.emit("/", "a.b", "Ignored");
});

test("connectBus rejects when the bus refuses the login or is not there", async () => {
	const daemon = fakeDaemon("REJECTED EXTERNAL\r\n");

	expect((await rejection(connectBus(daemon.path, process.getuid?.() ?? 0))).message).toContain("refused the login");
	daemon.stop();

	expect((await rejection(connectBus(join(dir, "none"), 0))).message).not.toBe("");
});

test("a message the codec cannot read drops the connection", async () => {
	const daemon = fakeDaemon();
	const bus = await connectBus(daemon.path, process.getuid?.() ?? 0);
	let closed = false;
	bus.onClose = () => {
		closed = true;
	};

	// A signal whose body signature names a type D-Bus does not have ("y" changed to "z" on the wire).
	const bytes = encodeMessage({ type: SIGNAL, path: "/", member: "Bad", signature: "y", body: [1] }, 1);
	const at = Buffer.from(bytes).indexOf(Uint8Array.of(0x67, 0, 1, 0x79, 0));
	bytes[at + 3] = 0x7a;
	daemon.raw(bytes);
	await Bun.sleep(50);

	expect(closed).toBe(true);
	daemon.stop();
});
