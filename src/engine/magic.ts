/** What a file is by its first bytes, read without running it. */
import { closeSync, openSync, readSync } from "node:fs";

/** The first 64 kB of a file, or null when it cannot be read. */
export function head(file: string, bytes = 65_536, at = 0): Buffer | null {
	let fd: number | null = null;

	try {
		fd = openSync(file, "r");
		const buf = Buffer.alloc(bytes);
		const n = readSync(fd, buf, 0, bytes, at);

		return buf.subarray(0, n);
	} catch {
		return null;
	} finally {
		if (fd !== null) {
			closeSync(fd);
		}
	}
}

/** False for a null or short head, so an unreadable file is never taken for a program. */
export const isElf = (b: Buffer | null) =>
	b !== null && b.length >= 4 && b.subarray(0, 4).toString("latin1") === "\u007fELF";

/** Checks the AppImage type-2 magic at byte 8 as well as the ELF header; a type-1 image does not count. */
export const isAppImage = (b: Buffer | null) =>
	isElf(b) && b !== null && b.length >= 11 && b.subarray(8, 11).toString("latin1") === "AI\u0002";
