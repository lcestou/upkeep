import { closeSync, existsSync, fsyncSync, openSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * A reader sees the old file or the new one, never half, and a power cut right after leaves one of the two rather than
 * an empty file: the text is synced to disk before the rename, and the folder after it. The directory must exist; a
 * crash can leave a .tmp file behind, a write that fails (a full disk) takes its own away. A file that is a link (an apps.toml kept with someone's dotfiles) stays one: the
 * file it leads to is the one replaced.
 */
export function writeAtomic(path: string, text: string): void {
	const file = existsSync(path) ? realpathSync(path) : path;
	const tmp = `${file}.${process.pid}.tmp`;
	const fd = openSync(tmp, "w");

	try {
		writeFileSync(fd, text);
		fsyncSync(fd);
	} catch (error) {
		rmSync(tmp, { force: true });
		throw error;
	} finally {
		closeSync(fd);
	}

	renameSync(tmp, file);
	syncDir(dirname(file));
}

/** Syncs a folder, so a rename in it survives a power cut. A file system that cannot sync a folder is left as it is. */
export function syncDir(dir: string): void {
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
