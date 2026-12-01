import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * A reader sees the old file or the new one, never half, and a power cut right after leaves one of the two rather than
 * an empty file: the text is synced to disk before the rename, and the folder after it. The directory must exist; a
 * crash can leave a .tmp file behind.
 */
export function writeAtomic(file: string, text: string): void {
	const tmp = `${file}.${process.pid}.tmp`;
	const fd = openSync(tmp, "w");

	try {
		writeFileSync(fd, text);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}

	renameSync(tmp, file);
	syncDir(dirname(file));
}

/** Syncs a folder, so a rename in it survives a power cut. A file system that cannot sync a folder is left as it is. */
function syncDir(dir: string): void {
	try {
		const fd = openSync(dir, "r");

		try {
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
	} catch {
		// Some file systems refuse fsync on a folder; the rename itself has happened.
	}
}
