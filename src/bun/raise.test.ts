import { expect, test } from "bun:test";
import { ptr } from "bun:ffi";
import { activateEvent, createRaiser, openX11 } from "./raise";
import type { X11 } from "./raise";

const CLIENT_LIST = 101n;
const WM_PID = 102n;
const ACTIVE_WINDOW = 103n;

const ATOMS = new Map([
	["_NET_CLIENT_LIST", CLIENT_LIST],
	["_NET_WM_PID", WM_PID],
	["_NET_ACTIVE_WINDOW", ACTIVE_WINDOW],
]);

const ROOT = 1n;

/** Xlib's calls as plain functions: X11 without the brand dlopen puts on each symbol. */
type XCalls = { [K in keyof X11]: (...a: Parameters<X11[K]>) => ReturnType<X11[K]> };

/**
 * The memory behind a pointer argument raise.ts hands Xlib, which is always a typed array; the fake reads and writes
 * through it as Xlib would write through the pointer.
 */
function memory(arg: unknown): ArrayBufferView {
	if (!ArrayBuffer.isView(arg)) {
		throw new Error("the fake Xlib was handed a pointer that is not a typed array");
	}

	return arg;
}

/** The 64-bit words at a pointer argument, `n` of them, sharing its memory. */
const longs = (arg: unknown, n = 1) => new BigUint64Array(memory(arg).buffer, memory(arg).byteOffset, n);

/** A fake Xlib: windows and their 32-bit properties, served from real memory the way Xlib hands them back. */
function fakeX(props: Map<string, Array<bigint>>, display = true) {
	const kept: Array<BigUint64Array> = [];
	const sent: Array<{ win: bigint; mask: number; ev: BigUint64Array }> = [];
	const freed: Array<bigint> = [];

	const x: XCalls = {
		XOpenDisplay: () => (display ? 7n : 0n),
		XDefaultRootWindow: () => ROOT,
		XInternAtom: (_d, name) =>
			ATOMS.get(
				Buffer.from(memory(name).buffer, memory(name).byteOffset, memory(name).byteLength).toString().replace("\0", ""),
			) ?? 0n,
		XGetWindowProperty: (_d, win, prop, _o, _l, _del, _type, _typeOut, format, count, _after, data) => {
			const items = props.get(`${win}:${prop}`);

			if (!items) {
				return 1;
			}

			const buf = new BigUint64Array(items);
			kept.push(buf);
			new Int32Array(memory(format).buffer, memory(format).byteOffset, 1)[0] = 32;
			longs(count)[0] = BigInt(items.length);
			longs(data)[0] = BigInt(ptr(buf));

			return 0;
		},
		XFree: (p) => (freed.push(BigInt(p)), 1),
		XSendEvent: (_d, win, _p, mask, ev) => (
			sent.push({ win: BigInt(win), mask: Number(mask), ev: longs(ev, memory(ev).byteLength / 8) }),
			1
		),
		XFlush: () => 1,
	};

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an FFI symbol's type carries a brand only dlopen can give
	return { x: x as unknown as X11, sent, freed };
}

const props = (pids: Array<[bigint, number]>) =>
	new Map<string, Array<bigint>>([
		[`${ROOT}:${CLIENT_LIST}`, pids.map(([w]) => w)],
		...pids.map(([w, pid]): [string, Array<bigint>] => [`${w}:${WM_PID}`, [BigInt(pid)]]),
	]);

test("the event is a pager's _NET_ACTIVE_WINDOW request for the window", () => {
	const ev = activateEvent(0xe0_00_03n, 103n);
	const view = new DataView(ev.buffer);
	expect(ev.byteLength).toBe(192);
	expect(view.getInt32(0, true)).toBe(33);
	expect(ev[4]).toBe(0xe0_00_03n);
	expect(ev[5]).toBe(103n);
	expect(view.getInt32(48, true)).toBe(32);
	expect([ev[7], ev[8], ev[9]]).toEqual([2n, 0n, 0n]);
});

test("raises the managed window whose pid is this process's, through the root window", () => {
	const { x, sent, freed } = fakeX(
		props([
			[10n, 999],
			[11n, 1234],
		]),
	);

	expect(createRaiser(x)(1234)).toBe(true);
	expect(sent).toHaveLength(1);
	expect(sent[0]?.win).toBe(ROOT);
	expect(sent[0]?.mask).toBe((1 << 19) | (1 << 20));
	expect(sent[0]?.ev[4]).toBe(11n);
	expect(sent[0]?.ev[5]).toBe(ACTIVE_WINDOW);
	// The list, then window 11 (searched from the end) matches at once.
	expect(freed).toHaveLength(2);
});

test("no window of this process yet: nothing is sent, and the caller is told to try again", () => {
	const { x, sent } = fakeX(props([[10n, 999]]));
	expect(createRaiser(x)(1234)).toBe(false);
	expect(sent).toHaveLength(0);
});

test("a property Xlib cannot read counts as missing", () => {
	const { x, sent } = fakeX(new Map());
	expect(createRaiser(x)(1234)).toBe(false);
	expect(sent).toHaveLength(0);
});

test("no libX11 or no X display: false, and nothing is tried", () => {
	expect(createRaiser(null)(1234)).toBe(false);
	expect(createRaiser(fakeX(props([[11n, 1234]]), false).x)(1234)).toBe(false);
});

test("libX11 opens or is reported missing, without throwing", () => {
	const x = openX11();
	expect(x === null || typeof x.XOpenDisplay === "function").toBe(true);
});
