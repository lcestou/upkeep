import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { keepFile, putConfigBack, restoreBackup, swapFolder, takeBackup, takePoint } from "./backup";
import { noteBrought, settleWhole } from "./folder";
import { installAside } from "./run";
import { ok, realRun, recordingRun, tempHome } from "./testkit";

// A copy that takes a live name is on the disk before the rename: a power cut must not leave a name with no content.

let t: ReturnType<typeof tempHome>;
let folder = "";
const log = () => undefined;
const text = (p: string) => readFileSync(p, "utf8");

beforeEach(() => {
	t = tempHome("copied");
	folder = join(t.paths.home, ".local/share/app");
});

afterEach(() => t.cleanup());

/** A folder of a release: one program and Upkeep's list. */
function release(dir: string, prog: string): string {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "prog"), prog);
	noteBrought(dir);

	return dir;
}

/** What look sees at each flush of a single file while work runs. */
async function atFlush(look: () => string, work: () => Promise<object | void>): Promise<Array<string>> {
	const seen: Array<string> = [];
	const h = await open(t.dir, "r");
	const flush = spyOn(Object.getPrototypeOf(h), "sync").mockImplementation(async () => void seen.push(look()));

	try {
		await work();
	} finally {
		flush.mockRestore();
		await h.close();
	}

	return seen;
}

test("a restored folder is flushed beside the live one, and one that cannot be flushed changes nothing", async () => {
	release(folder, "1");
	await takeBackup(t.paths, { key: "app" }, "1.0", [folder]);
	writeFileSync(join(folder, "prog"), "2");
	const seen: Array<string> = [];
	let shut = true;

	const { run } = recordingRun(t.paths, (argv) => {
		if (argv[0] !== "sync") {
			return undefined;
		}

		const at = argv.at(-1) ?? "";
		seen.push(`${at} ${text(join(at, "prog"))} live ${text(join(folder, "prog"))}`);

		if (shut) {
			chmodSync(join(at, "prog"), 0);
		}

		return { ...ok(), code: shut ? 1 : 0 };
	});

	const r = await restoreBackup(t.paths, { key: "app" }, "1.0", run);
	expect(r.ok).toBe(false);
	expect(r.detail).toContain("EACCES");
	expect(text(join(folder, "prog"))).toBe("2");
	expect(readdirSync(dirname(folder))).toEqual(["app"]);
	shut = false;
	expect(await restoreBackup(t.paths, { key: "app" }, "1.0", run)).toEqual({ ok: true });
	expect(seen).toEqual([`${folder}.upkeep-new 1 live 2`, `${folder}.upkeep-new 1 live 2`]);
	expect(text(join(folder, "prog"))).toBe("1");
});

test("a new version is flushed before the swap only when it had to be copied in", async () => {
	release(folder, "1");
	const seen: Array<string> = [];

	const { run } = recordingRun(t.paths, (argv) => {
		seen.push(`${argv.join(" ")} live ${text(join(folder, "prog"))}`);

		return ok();
	});

	await swapFolder(release(join(t.dir, "new"), "2"), folder, t.paths, { log, run });
	expect([seen, text(join(folder, "prog"))]).toEqual([[], "2"]);
	const src = release(join(t.dir, "locked/new"), "3");
	// No rename out of it, as from another disk.
	chmodSync(dirname(src), 0o555);

	try {
		await swapFolder(src, folder, t.paths, { log, run });
	} finally {
		chmodSync(dirname(src), 0o755);
	}

	expect(seen).toEqual([`sync -f ${folder}.upkeep-new live 2`]);
	expect(text(join(folder, "prog"))).toBe("3");
});

test("a person's entry that had to be copied over is flushed while the old folder still has it", async () => {
	const old = release(`${folder}.upkeep-old`, "1");
	release(folder, "2");
	mkdirSync(join(old, "mine"));
	writeFileSync(join(old, "mine/f"), "mine");
	chmodSync(join(old, "mine"), 0o555);

	try {
		const seen = await atFlush(
			() => `${existsSync(join(old, "mine/f"))} ${existsSync(join(folder, "mine"))}`,
			() => settleWhole(folder, t.paths, log),
		);

		expect(seen).toEqual(["true false", "true false"]);
		expect(text(join(folder, "mine/f"))).toBe("mine");
	} finally {
		await realRun(t.paths)(["chmod", "-R", "u+rwX", t.dir]);
	}
});

test("a file a link is about to replace is flushed where it is kept", async () => {
	const file = join(t.dir, "tool");
	writeFileSync(file, "mine");
	const saved = join(t.paths.data, "changes/app");

	const seen = await atFlush(
		() =>
			readdirSync(saved)
				.map((n) => text(join(saved, n)))
				.join(),
		() => keepFile(t.paths, "app", file, log),
	);

	expect(seen).toEqual(["mine"]);
});

test("settings are flushed before they take the live name, and a copy set aside before the live one goes", async () => {
	const live = join(t.paths.home, ".config/app/conf");
	mkdirSync(dirname(live), { recursive: true });
	writeFileSync(live, "old");
	await takePoint(t.paths, { key: "app", keep_with_restore: ["~/.config/app/conf"] }, "1.0", { command: ["true"] });
	const point = join(t.paths.data, "backups/app/1.0");
	const { config } = JSON.parse(text(join(point, "meta.json")));
	const back = () => putConfigBack(point, config, t.paths, "app", ["~/.config/app/conf"]);
	writeFileSync(live, "new");
	expect(await atFlush(() => text(live), back)).toEqual(["new"]);
	expect(text(live)).toBe("old");
	writeFileSync(live, "new");
	// The aside cannot be reached by a rename, as with data on another disk.
	chmodSync(dirname(live), 0o755);
	const { renameSync } = await import("node:fs");

	const far = (from: string, to: string) => {
		if (to.includes("config-aside")) {
			throw new Error("EXDEV");
		}

		renameSync(from, to);
	};

	const seen = await atFlush(
		() => text(live),
		() => putConfigBack(point, config, t.paths, "app", ["~/.config/app/conf"], undefined, far),
	);

	expect(seen).toEqual(["new", "new"]);
	expect(text(live)).toBe("old");
});

test("a program is flushed beside the old one, one nobody may read is left to its file system, and a failure stops there", async () => {
	const src = join(t.dir, "src");
	const to = join(t.dir, "prog");
	writeFileSync(src, "2");
	writeFileSync(to, "1");
	const place = (mode: string) => installAside(realRun(t.paths), src, to, mode, false);
	expect(
		await atFlush(
			() => text(to),
			() => place("755"),
		),
	).toEqual(["1"]);
	expect(text(to)).toBe("2");
	expect((await place("311")).code).toBe(0);
	writeFileSync(src, "3");
	const h = await open(t.dir, "r");
	const flush = spyOn(Object.getPrototypeOf(h), "sync").mockRejectedValue(new Error("EIO: i/o error, fsync"));
	const r = await place("755").finally(() => flush.mockRestore());
	await h.close();
	expect(r).toMatchObject({ code: 1, stderr: "EIO: i/o error, fsync" });
	chmodSync(to, 0o755);
	expect(text(to)).toBe("2");
	expect(readdirSync(t.dir)).not.toContain("prog.upkeep-new");
});
