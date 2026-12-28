import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import type { Paths } from "./paths";

let seq = 0;

/** Names this process's trash entries; random, so a later process that reuses the pid never mistakes them for its own. */
const OWN = randomUUID().slice(0, 8);
const pending = new Set<Promise<void>>();

/** The table of mounts under a proc folder, which a test stands in for. */
export const mountsOf = (procRoot = "/proc") => join(procRoot, "self/mountinfo");

/**
 * The mount points at or under path. A recursive delete walks into a mount and empties the disk or the
 * folder behind it, and a rename takes the mount along. A device number does not show one: a bind mount from the same
 * disk has the same number. A path whose folder is missing, or a system with no mountinfo, has none.
 */
export function mountsUnder(path: string, table = "/proc/self/mountinfo"): Array<string> {
	try {
		const real = join(realpathSync(dirname(path)), basename(path));

		return readFileSync(table, "utf8")
			.split("\n")
			// The fifth field, where a space, a tab, a line break and a backslash are written in octal.
			.map((l) =>
				(l.split(" ")[4] ?? "").replaceAll(/\\([0-7]{3})/g, (_, o: string) =>
					String.fromCharCode(Number.parseInt(o, 8)),
				),
			)
			.filter((m) => m === real || m.startsWith(`${real}/`));
	} catch {
		return [];
	}
}

/** The first of them, or null. */
export const mountUnder = (path: string, table?: string) => mountsUnder(path, table)[0] ?? null;

/** The folder trees wait in while they are deleted. */
const trashOf = (paths: Pick<Paths, "cache">) => join(paths.cache, "trash");

/**
 * Removes path without stopping the event loop, which a synchronous delete of a gigabyte build tree does for
 * seconds. The tree is renamed into the cache's trash at once, so path is gone when this returns, and is deleted on
 * the thread pool after. Across file systems the rename fails, and it is renamed beside itself instead; when even
 * that fails (a root-owned parent), it is deleted here and now. A missing path is fine.
 * One with a mount in it is left whole: what is mounted is not Upkeep's to delete.
 */
export function dropTree(path: string, paths: Pick<Paths, "cache">, table?: string): void {
	try {
		lstatSync(path);
	} catch {
		return;
	}

	if (mountUnder(path, table)) {
		return;
	}

	seq += 1;
	const name = `${basename(path)}.${OWN}.${seq}`;
	let aside = join(trashOf(paths), name);

	try {
		mkdirSync(trashOf(paths), { recursive: true });
		renameSync(path, aside);
	} catch {
		aside = `${path}.upkeep-drop.${OWN}.${seq}`;

		try {
			renameSync(path, aside);
		} catch {
			rmSync(path, { recursive: true, force: true });

			return;
		}
	}

	const done: Promise<void> = rm(aside, { recursive: true, force: true })
		.catch(() => {
			// left for sweepTrash on the next start
		})
		.finally(() => pending.delete(done));

	pending.add(done);
}

/** Resolves once every delete dropTree started has finished. */
export async function dropsSettled(): Promise<void> {
	await Promise.all(pending);
}

/** Deletes, in the background, what an earlier process left in the trash when it quit or died mid-delete. */
export function sweepTrash(paths: Pick<Paths, "cache">): void {
	const trash = trashOf(paths);

	if (!existsSync(trash)) {
		return;
	}

	for (const name of readdirSync(trash)) {
		if (!name.includes(`.${OWN}.`)) {
			dropTree(join(trash, name), paths);
		}
	}
}
