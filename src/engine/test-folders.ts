// bunfig.toml preloads this for every unit test run. A test's own cleanup is not enough: work that outlives its test
// writes its folder again after it was removed, and a run that is killed removes nothing.
import { afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NAME = /^upkeep-test-(\d+)-\w{6}$/;

/** Removes a folder with all in it, also what a test closed to its owner. */
function removeAll(dir: string): void {
	spawnSync("chmod", ["-R", "u+rwX", "--", dir], { stdio: "ignore" });
	rmSync(dir, { recursive: true, force: true });
}

/**
 * Removes the folders of test runs that were killed: those named with a process that is gone. One of a run that still
 * goes, or whose number another process has by now, stays. A folder that cannot be removed never stops a test run.
 */
function removeKilled(root: string): void {
	for (const name of readdirSync(root)) {
		const pid = NAME.exec(name)?.[1];

		if (pid && !existsSync(`/proc/${pid}`)) {
			try {
				// Never through a link: chmod would follow it and open up what it points to.
				if (lstatSync(join(root, name)).isDirectory()) {
					removeAll(join(root, name));
				}
			} catch {
				// Another person's on a shared computer, or taken by a second run that starts now.
			}
		}
	}
}

/** Makes the one folder that all temp folders of this run go into, and points this process and its children at it. */
function ownFolder(root: string): string {
	const dir = mkdtempSync(join(root, `upkeep-test-${process.pid}-`));
	process.env.TMPDIR = dir;

	return dir;
}

const root = tmpdir();

removeKilled(root);

const own = ownFolder(root);

afterAll(() => {
	process.env.TMPDIR = root;
	removeAll(own);
});
