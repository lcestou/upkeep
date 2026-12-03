// A small D-Bus client for the session bus: the address, EXTERNAL auth, the wire format, method calls, replies, errors
// and signals. Upkeep has no runtime dependencies, so the tray's StatusNotifierItem (sni.ts) speaks D-Bus through this
// rather than a library. Only what the tray needs is here: no file descriptors, no server side, no introspection parser.
import { join } from "node:path";

export type Value = number | bigint | boolean | string | Uint8Array | Variant | Array<Value>;

/** A variant: the value with the single complete type it is sent as. */
export type Variant = { type: string; value: Value };

export const METHOD_CALL = 1;
export const METHOD_RETURN = 2;
export const ERROR = 3;
export const SIGNAL = 4;

/** The NO_REPLY_EXPECTED header flag: the caller wants no reply. */
const NO_REPLY = 1;

export type Message = {
	type: number;
	flags: number;
	serial: number;
	path?: string;
	interface?: string;
	member?: string;
	errorName?: string;
	replySerial?: number;
	destination?: string;
	sender?: string;
	signature: string;
	body: Array<Value>;
};

/** A message to send: the serial is the connection's to give. */
export type Outgoing = Omit<Message, "serial" | "flags" | "signature" | "body"> & {
	flags?: number;
	signature?: string;
	body?: Array<Value>;
};

/** An error a method handler throws to answer with that D-Bus error name, and the error a failed call rejects with. */
export class DBusError extends Error {
	/** `errorName` is the D-Bus name, such as org.freedesktop.DBus.Error.Failed; `message` is the text sent with it. */
	constructor(
		readonly errorName: string,
		message: string,
	) {
		super(message);
	}
}

// The header field codes, in the spec's order.
const FIELDS = [
	[1, "path", "o"],
	[2, "interface", "s"],
	[3, "member", "s"],
	[4, "errorName", "s"],
	[5, "replySerial", "u"],
	[6, "destination", "s"],
	[7, "sender", "s"],
	[8, "signature", "g"],
] as const;

/**
 * The index just past the single complete type that starts at `at` in a signature. Throws on a signature that ends
 * inside a container, so a bad signature from the bus fails the message rather than reading past it.
 */
function typeEnd(sig: string, at: number): number {
	const c = sig[at];

	if (c === "a") {
		return typeEnd(sig, at + 1);
	}

	if (c === "(" || c === "{") {
		const close = c === "(" ? ")" : "}";
		let i = at + 1;

		while (sig[i] !== close) {
			if (i >= sig.length) {
				throw new Error(`unterminated signature ${sig}`);
			}

			i = typeEnd(sig, i);
		}

		return i + 1;
	}

	if (c === undefined) {
		throw new Error(`signature ${sig} ends early`);
	}

	return at + 1;
}

/** A signature cut into its single complete types: "sa{sv}i" is ["s", "a{sv}", "i"]. */
export function splitTypes(sig: string): Array<string> {
	const out: Array<string> = [];

	for (let i = 0; i < sig.length;) {
		const end = typeEnd(sig, i);
		out.push(sig.slice(i, end));
		i = end;
	}

	return out;
}

/** The boundary a value of this type starts on, counted from the start of the message. */
function alignOf(type: string): number {
	switch (type[0]) {
		case "n":
		case "q": {
			return 2;
		}

		case "b":
		case "i":
		case "u":
		case "h":
		case "s":
		case "o":
		case "a": {
			return 4;
		}

		case "x":
		case "t":
		case "d":
		case "(":
		case "{": {
			return 8;
		}

		default: {
			return 1;
		}
	}
}

/** A growing little-endian byte buffer. Offsets count from its start, which is where the alignment is reckoned from. */
class Writer {
	bytes = new Uint8Array(256);
	view = new DataView(this.bytes.buffer);
	length = 0;

	/** Makes room for n more bytes, doubling so a big icon costs few copies. */
	room(n: number): void {
		if (this.length + n <= this.bytes.length) {
			return;
		}

		const next = new Uint8Array(Math.max(this.bytes.length * 2, this.length + n));
		next.set(this.bytes);
		this.bytes = next;
		this.view = new DataView(next.buffer);
	}

	/** Pads with zeros to the next multiple of n, as the spec requires before every aligned value. */
	align(n: number): void {
		const pad = (n - (this.length % n)) % n;
		this.room(pad);
		this.bytes.fill(0, this.length, this.length + pad);
		this.length += pad;
	}

	/** Appends raw bytes with no alignment. */
	raw(data: Uint8Array): void {
		this.room(data.length);
		this.bytes.set(data, this.length);
		this.length += data.length;
	}

	/** Appends one value of a single complete type, aligned first. Throws when the value does not fit the type. */
	value(type: string, value: Value): void {
		this.align(alignOf(type));
		const c = type[0];

		switch (c) {
			case "y": {
				this.room(1);
				this.view.setUint8(this.length, num(value, type));
				this.length += 1;

				return;
			}

			case "b": {
				this.uint32(value === true ? 1 : 0);

				return;
			}

			case "n":
			case "q": {
				this.room(2);

				if (c === "n") {
					this.view.setInt16(this.length, num(value, type), true);
				} else {
					this.view.setUint16(this.length, num(value, type), true);
				}

				this.length += 2;

				return;
			}

			case "i": {
				this.room(4);
				this.view.setInt32(this.length, num(value, type), true);
				this.length += 4;

				return;
			}

			case "u":
			case "h": {
				this.uint32(num(value, type));

				return;
			}

			case "x":
			case "t":
			case "d": {
				this.room(8);

				if (c === "d") {
					this.view.setFloat64(this.length, num(value, type), true);
				} else if (c === "x") {
					this.view.setBigInt64(this.length, BigInt(big(value, type)), true);
				} else {
					this.view.setBigUint64(this.length, BigInt(big(value, type)), true);
				}

				this.length += 8;

				return;
			}

			case "s":
			case "o": {
				const data = new TextEncoder().encode(str(value, type));
				this.uint32(data.length);
				this.raw(data);
				this.raw(new Uint8Array(1));

				return;
			}

			case "g": {
				const data = new TextEncoder().encode(str(value, type));
				this.raw(Uint8Array.of(data.length));
				this.raw(data);
				this.raw(new Uint8Array(1));

				return;
			}

			case "v": {
				const v = variant(value);
				this.value("g", v.type);
				this.value(v.type, v.value);

				return;
			}

			case "a": {
				this.array(type.slice(1), value);

				return;
			}

			case "(":
			case "{": {
				const types = splitTypes(type.slice(1, -1));
				const items = list(value, type);

				if (items.length !== types.length) {
					throw new Error(`${type} wants ${types.length} values, got ${items.length}`);
				}

				types.forEach((t, i) => this.value(t, nth(items, i)));

				return;
			}

			default: {
				throw new Error(`unsupported type ${type}`);
			}
		}
	}

	/** Appends an array: its byte length, the padding to the first element (not counted), then the elements. */
	array(element: string, value: Value): void {
		const at = this.length;
		this.uint32(0);
		this.align(alignOf(element));
		const start = this.length;

		if (element === "y" && ArrayBuffer.isView(value)) {
			this.raw(value);
		} else {
			for (const item of list(value, `a${element}`)) {
				this.value(element, item);
			}
		}

		this.view.setUint32(at, this.length - start, true);
	}

	/** Appends a uint32 at the current (already aligned) offset. */
	uint32(n: number): void {
		this.room(4);
		this.view.setUint32(this.length, n, true);
		this.length += 4;
	}

	/** The bytes written so far. */
	done(): Uint8Array {
		return this.bytes.slice(0, this.length);
	}
}

/** The value at index i, or a throw when a signature wants more values than were given. */
function nth(values: Array<Value>, i: number): Value {
	const value = values[i];

	if (value === undefined) {
		throw new Error(`no value at ${i}`);
	}

	return value;
}

/** A number value, or a throw naming the type it was meant for. */
function num(value: Value, type: string): number {
	if (typeof value !== "number") {
		throw new TypeError(`${type} wants a number`);
	}

	return value;
}

/** A 64-bit value as a bigint or a plain number. */
function big(value: Value, type: string): bigint | number {
	if (typeof value !== "bigint" && typeof value !== "number") {
		throw new TypeError(`${type} wants an integer`);
	}

	return value;
}

/** A string value for s, o and g. */
function str(value: Value, type: string): string {
	if (typeof value !== "string") {
		throw new TypeError(`${type} wants a string`);
	}

	return value;
}

/** An array value for arrays, structs and dict entries. */
function list(value: Value, type: string): Array<Value> {
	if (!Array.isArray(value)) {
		throw new TypeError(`${type} wants an array`);
	}

	return value;
}

/** A variant value: an object with a type and a value. */
function variant(value: Value): Variant {
	if (typeof value !== "object" || ArrayBuffer.isView(value) || Array.isArray(value)) {
		throw new TypeError("v wants { type, value }");
	}

	return value;
}

/** Reads values from a message in either byte order. Offsets count from the start of the buffer given. */
class Reader {
	view: DataView;
	pos: number;

	/** Reads `bytes` from `start`; `little` is the byte order the message's first byte names. */
	constructor(
		readonly bytes: Uint8Array,
		readonly little: boolean,
		start = 0,
	) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		this.pos = start;
	}

	/** Moves past the padding to the next multiple of n. */
	align(n: number): void {
		this.pos += (n - (this.pos % n)) % n;
	}

	/** Throws when n more bytes would run past the end, so a truncated message fails instead of reading garbage. */
	need(n: number): void {
		if (this.pos + n > this.bytes.length) {
			throw new Error("message ends early");
		}
	}

	/** Reads one value of a single complete type. Dict entries come back as [key, value] pairs. */
	value(type: string): Value {
		this.align(alignOf(type));
		const c = type[0];
		const v = this.view;
		const le = this.little;

		switch (c) {
			case "y": {
				this.need(1);

				return v.getUint8(this.pos++);
			}

			case "b": {
				return this.uint32() !== 0;
			}

			case "n":
			case "q": {
				this.need(2);
				const n = c === "n" ? v.getInt16(this.pos, le) : v.getUint16(this.pos, le);
				this.pos += 2;

				return n;
			}

			case "i": {
				this.need(4);
				const n = v.getInt32(this.pos, le);
				this.pos += 4;

				return n;
			}

			case "u":
			case "h": {
				return this.uint32();
			}

			case "x":
			case "t":
			case "d": {
				this.need(8);

				const n =
					c === "d"
						? v.getFloat64(this.pos, le)
						: c === "x"
							? v.getBigInt64(this.pos, le)
							: v.getBigUint64(this.pos, le);

				this.pos += 8;

				return n;
			}

			case "s":
			case "o": {
				return this.text(this.uint32());
			}

			case "g": {
				this.need(1);

				return this.text(v.getUint8(this.pos++));
			}

			case "v": {
				const inner = this.value("g");

				if (typeof inner !== "string" || splitTypes(inner).length !== 1) {
					throw new Error("variant signature is not a single type");
				}

				return { type: inner, value: this.value(inner) };
			}

			case "a": {
				const length = this.uint32();
				const element = type.slice(1);
				this.align(alignOf(element));
				const end = this.pos + length;
				this.need(length);

				if (element === "y") {
					this.pos = end;

					return this.bytes.slice(end - length, end);
				}

				const out: Array<Value> = [];

				while (this.pos < end) {
					out.push(this.value(element));
				}

				return out;
			}

			case "(":
			case "{": {
				return splitTypes(type.slice(1, -1)).map((t) => this.value(t));
			}

			default: {
				throw new Error(`unsupported type ${type}`);
			}
		}
	}

	/** Reads a uint32 at the current (already aligned) offset. */
	uint32(): number {
		this.need(4);
		const n = this.view.getUint32(this.pos, this.little);
		this.pos += 4;

		return n;
	}

	/** Reads a UTF-8 string of n bytes and its closing nul. */
	text(n: number): string {
		this.need(n + 1);
		const s = new TextDecoder().decode(this.bytes.subarray(this.pos, this.pos + n));
		this.pos += n + 1;

		return s;
	}
}

/** Marshals a body of values in a signature, little-endian, on its own: the body starts on an 8-byte boundary. */
export function marshal(signature: string, body: Array<Value>): Uint8Array {
	const w = new Writer();
	const types = splitTypes(signature);

	if (types.length !== body.length) {
		throw new Error(`signature ${signature} wants ${types.length} values, got ${body.length}`);
	}

	types.forEach((t, i) => w.value(t, nth(body, i)));

	return w.done();
}

/** Reads a body in a signature, in the byte order given. Throws on a body that does not hold exactly that. */
export function unmarshal(signature: string, bytes: Uint8Array, little = true): Array<Value> {
	const r = new Reader(bytes, little);
	const out = splitTypes(signature).map((t) => r.value(t));

	if (r.pos !== bytes.length) {
		throw new Error("body is longer than its signature");
	}

	return out;
}

/** One whole message on the wire, little-endian, with the serial given. */
export function encodeMessage(m: Outgoing, serial: number): Uint8Array {
	const signature = m.signature ?? "";
	const body = marshal(signature, m.body ?? []);
	const fields: Array<Value> = [];

	for (const [code, key, type] of FIELDS) {
		const value = key === "signature" ? signature || undefined : m[key];

		if (value !== undefined) {
			fields.push([code, { type, value }]);
		}
	}

	const w = new Writer();
	w.raw(Uint8Array.of(0x6c, m.type, m.flags ?? 0, 1));
	w.uint32(body.length);
	w.uint32(serial);
	w.value("a(yv)", fields);
	w.align(8);
	w.raw(body);

	return w.done();
}

/**
 * The first whole message in a buffer and its size, or undefined while the buffer holds only part of one. Reads
 * either byte order, since the bus passes on a big-endian sender's messages as they were sent.
 */
export function decodeMessage(bytes: Uint8Array): { message: Message; size: number } | undefined {
	if (bytes.length < 16) {
		return undefined;
	}

	const little = bytes[0] === 0x6c;

	if (!little && bytes[0] !== 0x42) {
		throw new Error("not a D-Bus message");
	}

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const bodyLength = view.getUint32(4, little);
	const fieldsLength = view.getUint32(12, little);
	const bodyStart = 16 + fieldsLength + ((8 - ((16 + fieldsLength) % 8)) % 8);
	const size = bodyStart + bodyLength;

	if (bytes.length < size) {
		return undefined;
	}

	const r = new Reader(bytes.subarray(0, bodyStart), little, 12);

	const message: Message = {
		type: bytes[1] ?? 0,
		flags: bytes[2] ?? 0,
		serial: view.getUint32(8, little),
		signature: "",
		body: [],
	};

	for (const field of list(r.value("a(yv)"), "a(yv)")) {
		const pair = list(field, "(yv)");
		const known = FIELDS.find(([c]) => c === pair[0]);

		if (known) {
			Object.assign(message, { [known[1]]: variant(nth(pair, 1)).value });
		}
	}

	message.body = unmarshal(message.signature, bytes.subarray(bodyStart, size), little);

	return { message, size };
}

/**
 * The session bus socket from the environment: the first `unix:` address with a `path=` or an `abstract=` key (a
 * Linux abstract socket, given to Bun with a leading nul), or `$XDG_RUNTIME_DIR/bus` for `runtime=yes` and when the
 * variable is unset, as systemd sessions put it there. Undefined when nothing names a socket a client can open.
 */
export function sessionSocket(env: Record<string, string | undefined>): string | undefined {
	const runtime = env.XDG_RUNTIME_DIR ? join(env.XDG_RUNTIME_DIR, "bus") : undefined;
	const address = env.DBUS_SESSION_BUS_ADDRESS;

	if (!address) {
		return runtime;
	}

	for (const entry of address.split(";")) {
		const colon = entry.indexOf(":");

		if (entry.slice(0, colon) !== "unix") {
			continue;
		}

		const keys = new Map<string, string>();

		for (const pair of entry.slice(colon + 1).split(",")) {
			const eq = pair.indexOf("=");

			try {
				keys.set(pair.slice(0, eq), decodeURIComponent(pair.slice(eq + 1)));
			} catch {
				// A malformed escape: this key is unusable, the entry may still have another.
			}
		}

		const path = keys.get("path");
		const abstract = keys.get("abstract");

		if (path) {
			return path;
		}

		if (abstract) {
			return `\0${abstract}`;
		}

		if (keys.get("runtime") === "yes" && runtime) {
			return runtime;
		}
	}

	return undefined;
}

/** What a method handler answers: a body in a signature, or nothing for an empty reply. */
export type Reply = { signature: string; body: Array<Value> } | undefined;

/** Answers a method call. Returns null for "no such method", throws DBusError to answer with that error. */
export type CallHandler = (m: Message) => Reply | null;

export type Bus = {
	/** The unique name the bus gave this connection in Hello. */
	name: string;
	/** Calls a method and waits for its reply body; rejects with DBusError on an error reply or a closed connection. */
	call(m: Omit<Outgoing, "type">): Promise<Array<Value>>;
	/** Sends a signal from an object. */
	emit(path: string, iface: string, member: string, signature?: string, body?: Array<Value>): void;
	/** Who answers method calls to this connection. */
	onCall: CallHandler;
	/** Who hears the signals that match the rules this connection added. */
	onSignal: (m: Message) => void;
	/** Called once, when the socket closes for any reason. */
	onClose: () => void;
	/** Closes the socket. */
	close(): void;
};

/** The bus object's own name, path and interface. */
export const DBUS = {
	destination: "org.freedesktop.DBus",
	path: "/org/freedesktop/DBus",
	interface: "org.freedesktop.DBus",
};

/**
 * Connects to a bus socket, authenticates as `uid` with EXTERNAL and says Hello. Rejects when the bus refuses the
 * login or the socket closes first. Writes the socket accepts only in part are finished on its drain.
 */
export async function connectBus(socketPath: string, uid: number): Promise<Bus> {
	let pending = new Uint8Array(0);
	let inbox = new Uint8Array(0);
	let authed = false;
	let closed = false;
	let serial = 0;
	const waiting = new Map<number, { resolve: (body: Array<Value>) => void; reject: (e: Error) => void }>();
	let authDone: { resolve: () => void; reject: (e: Error) => void } | undefined;

	/** Sends what the socket has not taken yet; the rest waits for drain. */
	const flush = () => {
		if (pending.length === 0) {
			return;
		}

		const n = sock.write(pending);
		pending = pending.slice(Math.max(n, 0));
	};

	/** Queues bytes and flushes. */
	const send = (data: Uint8Array) => {
		if (closed) {
			return;
		}

		const next = new Uint8Array(pending.length + data.length);
		next.set(pending);
		next.set(data, pending.length);
		pending = next;
		flush();
	};

	/** Sends a message and returns its serial. */
	const post = (m: Outgoing) => {
		serial += 1;
		send(encodeMessage(m, serial));

		return serial;
	};

	const bus: Bus = {
		name: "",
		call: async (m) => {
			if (closed) {
				throw new DBusError("org.freedesktop.DBus.Error.Disconnected", "bus closed");
			}

			return new Promise((resolve, reject) => {
				waiting.set(post({ ...m, type: METHOD_CALL }), { resolve, reject });
			});
		},
		emit: (path, iface, member, signature, body) => {
			post({ type: SIGNAL, path, interface: iface, member, signature, body });
		},
		onCall: () => null,
		onSignal: () => {},
		onClose: () => {},
		close: () => sock.end(),
	};

	/** Answers one method call through the handler, unless the caller asked for no reply. */
	const answer = (m: Message) => {
		let reply: Outgoing;

		try {
			const r = bus.onCall(m);
			reply =
				r === null
					? {
							type: ERROR,
							errorName: "org.freedesktop.DBus.Error.UnknownMethod",
							signature: "s",
							body: [`no method ${m.interface ?? ""}.${m.member ?? ""} on ${m.path ?? ""}`],
						}
					: { type: METHOD_RETURN, signature: r?.signature, body: r?.body };
		} catch (error) {
			reply = {
				type: ERROR,
				errorName: error instanceof DBusError ? error.errorName : "org.freedesktop.DBus.Error.Failed",
				signature: "s",
				body: [error instanceof Error ? error.message : String(error)],
			};
		}

		if (m.flags & NO_REPLY) {
			return;
		}

		post({ ...reply, replySerial: m.serial, destination: m.sender });
	};

	/** Routes one incoming message. */
	const route = (m: Message) => {
		if (m.type === METHOD_RETURN || m.type === ERROR) {
			const w = waiting.get(m.replySerial ?? -1);
			waiting.delete(m.replySerial ?? -1);

			if (m.type === ERROR) {
				w?.reject(new DBusError(m.errorName ?? "", typeof m.body[0] === "string" ? m.body[0] : ""));
			} else {
				w?.resolve(m.body);
			}
		} else if (m.type === METHOD_CALL) {
			answer(m);
		} else if (m.type === SIGNAL) {
			bus.onSignal(m);
		}
	};

	/** Takes bytes off the socket: the auth line first, then whole messages. */
	const receive = (data: Uint8Array) => {
		const next = new Uint8Array(inbox.length + data.length);
		next.set(inbox);
		next.set(data, inbox.length);
		inbox = next;

		if (!authed) {
			const end = inbox.indexOf(0x0a);

			if (end < 0) {
				return;
			}

			const line = new TextDecoder().decode(inbox.subarray(0, end)).trim();
			inbox = inbox.slice(end + 1);

			if (!line.startsWith("OK ")) {
				const refused = new Error(`bus refused the login: ${line}`);
				authDone?.reject(refused);

				throw refused;
			}

			authed = true;
			send(new TextEncoder().encode("BEGIN\r\n"));
			authDone?.resolve();
		}

		for (let got = decodeMessage(inbox); got; got = decodeMessage(inbox)) {
			inbox = inbox.slice(got.size);
			route(got.message);
		}
	};

	/** Fails every waiting call and tells the owner, once. */
	const lost = () => {
		if (closed) {
			return;
		}

		closed = true;
		authDone?.reject(new Error("bus closed during login"));

		for (const w of waiting.values()) {
			w.reject(new DBusError("org.freedesktop.DBus.Error.Disconnected", "bus closed"));
		}

		waiting.clear();
		bus.onClose();
	};

	const loggedIn = new Promise<void>((resolve, reject) => {
		authDone = { resolve, reject };
	});

	const sock = await Bun.connect({
		unix: socketPath,
		socket: {
			data: (s, data) => {
				try {
					receive(data);
				} catch {
					// A refused login, or a message this codec cannot read, which leaves the stream out of step: drop the
					// connection, and the owner falls back.
					s.end();
				}
			},
			drain: flush,
			close: lost,
			error: lost,
		},
	});

	const hex = Buffer.from(String(uid)).toString("hex");
	send(new TextEncoder().encode(`\0AUTH EXTERNAL ${hex}\r\n`));
	await loggedIn;
	const [name] = await bus.call({ ...DBUS, member: "Hello" });
	bus.name = typeof name === "string" ? name : "";

	return bus;
}
