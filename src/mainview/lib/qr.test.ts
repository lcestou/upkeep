import { expect, test } from "bun:test";
import { qrPath } from "./qr";

/** The dark modules of a path, as "x,y". */
const dark = (path: string) => new Set([...path.matchAll(/M(\d+) (\d+)/g)].map((m) => `${m[1]},${m[2]}`));

test("a sign-in link's QR code has the size its length needs, its three finder squares, and is the same each time", () => {
	const link = `http://192.168.1.194:8753/?token=${"A".repeat(43)}`;
	const { size, path } = qrPath(link);
	// 76 bytes at medium error correction need version 5: 17 + 4 × 5 modules.
	expect(size).toBe(37);
	const on = dark(path);

	// Each finder square: a dark ring 7 modules wide around a light ring and a dark 3 × 3 core.
	for (const [ox, oy] of [
		[0, 0],
		[size - 7, 0],
		[0, size - 7],
	] as const) {
		expect(on.has(`${ox},${oy}`)).toBe(true);
		expect(on.has(`${ox + 6},${oy + 6}`)).toBe(true);
		expect(on.has(`${ox + 1},${oy + 1}`)).toBe(false);
		expect(on.has(`${ox + 3},${oy + 3}`)).toBe(true);
	}

	expect(qrPath(link).path).toBe(path);
	expect(qrPath(`${link}x`).path).not.toBe(path);
});
