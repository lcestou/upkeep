import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	chmodSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { keepFile, readMeta, restoreBackup, takeBackup } from "./backup";
import { exchange, folderAt, folderProblem, noteBrought, ownEntries, settleSwap, settleWhole } from "./folder";
import { realRun, tempHome } from "./testkit";

// A folder app's folder across a swap: what is the person's, where it goes, and what a kill in the middle leaves.

let t: ReturnType<typeof tempHome>;
let folder = "";
let lines: Array<string> = [];
const log = (l: string) => void lines.push(l);
const OLD = new Date("2020-01-02T00:00:00.000Z");

beforeEach(() => {
	t = tempHome("folder");
	folder = join(t.paths.home, ".local/share/app");
	lines = [];
});

afterEach(() => t.cleanup());

const text = (p: string) => readFileSync(p, "utf8");
const names = (dir: string) => readdirSync(dir).toSorted();

/** A folder as an install leaves it: files with the archive's old dates, then the mark, with the list unless 0.1.11 made it. */
function placed(dir: string, files: Record<string, string>, listed = true): string {
	mkdirSync(dir, { recursive: true });

	for (const [name, body] of Object.entries(files)) {
		writeFileSync(join(dir, name), body);
		utimesSync(join(dir, name), OLD, OLD);
	}

	writeFileSync(join(dir, ".upkeep"), "app\n");

	if (listed) {
		noteBrought(dir);
	}

	return dir;
}

test("the list tells the person's entries from the release's, and Upkeep's own files are neither", () => {
	placed(folder, { prog: "1", lib: "1" });
	writeFileSync(join(folder, "data"), "mine");
	writeFileSync(join(folder, "x.upkeep-done"), "");
	expect(ownEntries(folder)).toEqual({ sure: ["data"], maybe: [] });
	expect(ownEntries(join(t.dir, "nowhere"))).toEqual({ sure: [], maybe: [] });
	writeFileSync(join(folder, ".upkeep-files"), "{");
	expect(ownEntries(folder).sure).toEqual([]);
});

test("without a list the dates tell, and what they cannot prove may be the person's", async () => {
	placed(folder, { prog: "1", lib: "1" }, false);
	// The clock of a file system ticks a few ms at a time.
	await Bun.sleep(30);
	writeFileSync(join(folder, "data"), "mine");
	expect(ownEntries(folder)).toEqual({ sure: [], maybe: ["data"] });
	// Made long after the install, on a file system that says when.
	expect(ownEntries(folder, 0).sure).toEqual(lstatSync(folder).birthtimeMs > 0 ? ["data"] : []);
	// A file with an old date moved in later is no release's.
	writeFileSync(join(folder, "plugin"), "mine");
	utimesSync(join(folder, "plugin"), OLD, OLD);
	expect(ownEntries(folder).maybe.toSorted()).toEqual(["data", "plugin"]);
	// Copied to another disk with its dates kept, or as 0.1.11 restored it: every place on disk is new.
	await Bun.sleep(5);
	const kept = join(t.dir, "kept");
	utimesSync(join(folder, ".upkeep"), OLD, OLD);
	cpSync(folder, kept, { recursive: true, preserveTimestamps: true });
	expect(ownEntries(kept).maybe.toSorted()).toEqual(["data", "lib", "plugin", "prog"]);
	const plain = join(t.dir, "plain");
	cpSync(folder, plain, { recursive: true });
	expect(ownEntries(plain).maybe.toSorted()).toEqual(["data", "lib", "plugin", "prog"]);
});

test("a kill at any step of a swap leaves the person's entries where the next start finds them", () => {
	const old = `${folder}.upkeep-old`;

	const setUp = () => {
		rmSync(dirname(folder), { recursive: true, force: true });
		placed(folder, { prog: "1" });
		writeFileSync(join(folder, "a"), "mine a");
		writeFileSync(join(folder, "b"), "mine b");
		placed(`${folder}.upkeep-new`, { prog: "2" });
	};

	// Between the two renames: the old folder goes back whole.
	setUp();
	renameSync(folder, old);
	expect(settleSwap(folder, t.paths, log)).toEqual([]);
	expect([text(join(folder, "prog")), text(join(folder, "a")), text(join(folder, "b"))]).toEqual([
		"1",
		"mine a",
		"mine b",
	]);
	// After them, with one entry moved and one not.
	setUp();
	renameSync(folder, old);
	renameSync(`${folder}.upkeep-new`, folder);
	renameSync(join(old, "a"), join(folder, "a"));
	expect(settleSwap(folder, t.paths, log)).toEqual([]);
	expect([text(join(folder, "prog")), text(join(folder, "a")), text(join(folder, "b"))]).toEqual([
		"2",
		"mine a",
		"mine b",
	]);
	expect(names(dirname(folder))).toEqual(["app"]);
	expect(lines).toEqual([`Kept ${folder}/b, which the installed release did not bring.`]);
});

test("an entry that both folders have is never lost: the release's name stays, an older one of the person's goes beside", async () => {
	const at = placed(join(t.dir, "at"), { prog: "2", shared: "release" });
	writeFileSync(join(at, "data"), "older");
	writeFileSync(join(at, "shared.upkeep-kept"), "from before");
	placed(folder, { prog: "1" });
	writeFileSync(join(folder, "data"), "newer");
	writeFileSync(join(folder, "shared"), "mine");
	symlinkSync(at, `${folder}.upkeep-new`);
	await exchange(folder, at, t.paths, log);
	expect(readlinkSync(folder)).toBe(at);
	expect(Object.fromEntries(names(at).map((n) => [n, text(join(at, n))]))).toMatchObject({
		data: "newer",
		"data.upkeep-kept": "older",
		prog: "2",
		shared: "release",
		"shared.upkeep-kept": "from before",
		"shared.upkeep-kept-2": "mine",
	});
});

test("a swap that cannot move an entry puts both folders back and leaves nothing beside them", async () => {
	placed(folder, { prog: "1" });
	writeFileSync(join(folder, "a"), "mine a");
	mkdirSync(join(folder, "z"));
	writeFileSync(join(folder, "z/f"), "mine z");
	// A folder nobody may write cannot be moved to another parent, and one nobody may read cannot be copied.
	chmodSync(join(folder, "z"), 0);
	placed(`${folder}.upkeep-new`, { prog: "2" });

	try {
		const why = await exchange(folder, folder, t.paths, log).then(() => "went through", String);
		expect(why).toMatch(/EACCES|permission/i);
		expect(names(dirname(folder))).toEqual(["app"]);
		expect([text(join(folder, "prog")), text(join(folder, "a"))]).toEqual(["1", "mine a"]);
	} finally {
		chmodSync(join(folder, "z"), 0o755);
	}

	expect(text(join(folder, "z/f"))).toBe("mine z");
});

test("an entry that no rename can move is copied, and a cut copy is finished by the next swap", async () => {
	const old = placed(`${folder}.upkeep-old`, { prog: "1" });
	placed(folder, { prog: "2" });
	mkdirSync(join(old, "shut"));
	writeFileSync(join(old, "shut/f"), "mine");
	chmodSync(join(old, "shut"), 0o555);

	try {
		// A start does not wait for a copy: the old folder stays with what is still in it.
		expect(settleSwap(folder, t.paths, log)).toHaveLength(1);
		expect(text(join(old, "shut/f"))).toBe("mine");
		await settleWhole(folder, t.paths, log);
		expect(text(join(folder, "shut/f"))).toBe("mine");
		expect((statSync(join(folder, "shut")).mode & 0o777).toString(8)).toBe("555");
		expect(names(dirname(folder))).toEqual(["app"]);
	} finally {
		await realRun(t.paths)(["chmod", "-R", "u+rwX", t.dir]);
	}
});

test("a link that leads nowhere is a problem, one whose swap was cut is not", () => {
	const real = join(t.dir, "disk/app");
	mkdirSync(dirname(folder), { recursive: true });
	symlinkSync(real, folder);
	expect(folderAt(folder)).toBe(real);
	expect(folderProblem(folder)).toContain(`is a link to ${real}, which is not there`);
	placed(`${real}.upkeep-old`, { prog: "1" });
	expect(folderProblem(folder)).toBeNull();
	settleSwap(folder, t.paths, log);
	expect(text(join(folder, "prog"))).toBe("1");
	const table = join(t.dir, "mountinfo");
	writeFileSync(table, `36 35 8:16 / ${real} rw - ext4 /dev/sdb rw\n`);
	expect(folderProblem(folder, table)).toBe(`Could not delete ${folder}: ${real} is a mount point`);
});

const point = (version: string) => join(t.paths.data, "backups/app", version);

/** What 0.1.11 leaves after updating an app whose folder was a link: a point with the link alone, and a real folder in its place. */
function updatedByOld(): string {
	const big = placed(join(t.dir, "big/app"), { prog: "1" }, false);
	mkdirSync(point("1.0"), { recursive: true });
	const link = { name: "app", dest: folder, mode: "777", link: big };
	const bin = { name: "prog", dest: join(t.paths.home, ".local/bin/prog"), mode: "777", link: join(folder, "prog") };
	writeFileSync(
		join(point("1.0"), "meta.json"),
		JSON.stringify({ version: "1.0", at: "2026-01-01T00:00:00.000Z", sudo: false, files: [link, bin] }),
	);
	placed(folder, { prog: "2" });
	writeFileSync(join(folder, "data"), "mine");
	mkdirSync(join(t.paths.home, ".local/bin"), { recursive: true });

	return big;
}

test("a point of 0.1.11 that holds only a folder's link goes back over the real folder, with the person's entries", async () => {
	const big = updatedByOld();
	const spec = { key: "app" };
	const bin = join(t.paths.home, ".local/bin/prog");
	writeFileSync(bin, "a file of mine");
	expect(await restoreBackup(t.paths, spec, "1.0", realRun(t.paths), [], log)).toEqual({ ok: true });
	expect(readlinkSync(folder)).toBe(big);
	expect([text(join(folder, "prog")), text(join(folder, "data")), text(bin)]).toEqual(["1", "mine", "1"]);
	expect(names(dirname(folder))).toEqual(["app"]);
	// The file the link replaced was in no point.
	const saved = join(t.paths.data, "changes/app");
	expect(names(saved).map((n) => text(join(saved, n)))).toEqual(["a file of mine"]);
});

test("a restore of a link that fails later puts the real folder back, and the link's folder keeps its version", async () => {
	const big = updatedByOld();
	const spec = { key: "app" };
	const bin = join(t.paths.home, ".local/bin/prog");
	await takeBackup(t.paths, spec, "2.0", [folder], "2026-02-01T00:00:00.000Z");
	// A folder has the program's name, so its link cannot go in.
	mkdirSync(join(bin, "sub"), { recursive: true });
	const r = await restoreBackup(t.paths, spec, "1.0", realRun(t.paths), [], log);
	expect(r.ok).toBe(false);
	expect(names(dirname(bin))).toEqual(["prog"]);
	expect(await restoreBackup(t.paths, spec, "2.0", realRun(t.paths), [], log)).toEqual({ ok: true });
	expect(lstatSync(folder).isDirectory()).toBe(true);
	expect([text(join(folder, "prog")), text(join(big, "prog"))]).toEqual(["2", "1"]);
	expect(names(dirname(folder))).toEqual(["app"]);
});

test("a point's link to a folder that is gone is refused with the live folder untouched", async () => {
	const big = updatedByOld();
	rmSync(big, { recursive: true });
	const r = await restoreBackup(t.paths, { key: "app" }, "1.0", realRun(t.paths));
	expect(r.ok).toBe(false);
	expect(r.detail).toContain(`${folder} is a link to ${big}, which is not there`);
	expect([text(join(folder, "prog")), text(join(folder, "data"))]).toEqual(["2", "mine"]);
	expect(names(dirname(folder))).toEqual(["app"]);
});

test("a kill between the renames that put a folder's link back is taken back or finished", () => {
	const big = updatedByOld();
	renameSync(folder, `${folder}.upkeep-old`);
	settleSwap(folder, t.paths, log);
	expect(text(join(folder, "data"))).toBe("mine");
	renameSync(folder, `${folder}.upkeep-old`);
	symlinkSync(big, folder);
	settleSwap(folder, t.paths, log);
	expect([text(join(big, "prog")), text(join(big, "data"))]).toEqual(["1", "mine"]);
	expect(names(dirname(folder))).toEqual(["app"]);
});

test("a live folder that is still the point's is left alone, one with other rights is not", async () => {
	placed(folder, { prog: "1" });
	await takeBackup(t.paths, { key: "app" }, "1.0", [folder], "2026-02-01T00:00:00.000Z");
	const { ino } = statSync(folder);
	expect(await restoreBackup(t.paths, { key: "app" }, "1.0", realRun(t.paths))).toEqual({ ok: true });
	expect(statSync(folder).ino).toBe(ino);
	chmodSync(join(folder, "prog"), 0o600);
	expect(await restoreBackup(t.paths, { key: "app" }, "1.0", realRun(t.paths))).toEqual({ ok: true });
	expect((statSync(join(folder, "prog")).mode & 0o777).toString(8)).not.toBe("600");
});

test("a file a point holds is not saved again, and two others with one name are both saved", async () => {
	const file = join(t.dir, "prog");
	writeFileSync(file, "held");
	await takeBackup(t.paths, { key: "app" }, "1.0", [file], "2026-02-01T00:00:00.000Z");
	expect(readMeta(point("1.0"))?.files[0]?.link).toBeUndefined();
	await keepFile(t.paths, "app", file, log);
	expect(existsSync(join(t.paths.data, "changes"))).toBe(false);
	writeFileSync(file, "other");
	await Promise.all([keepFile(t.paths, "app", file, log), keepFile(t.paths, "app", join(t.dir, "none"), log)]);
	await keepFile(t.paths, "app", file, log);
	expect(names(join(t.paths.data, "changes/app"))).toHaveLength(2);
});

test("a folder on another file system is swapped there, and entries cross over by copy", async () => {
	if (!existsSync("/dev/shm") || statSync("/dev/shm").dev === statSync(t.dir).dev) {
		return;
	}

	const disk = mkdtempSync("/dev/shm/upkeep-test-");

	try {
		const big = updatedByOld();
		const far = join(disk, "app");
		cpSync(big, far, { recursive: true });
		const file = join(point("1.0"), "meta.json");
		writeFileSync(file, text(file).replaceAll(big, far));
		expect(await restoreBackup(t.paths, { key: "app" }, "1.0", realRun(t.paths), [], log)).toEqual({ ok: true });
		expect([text(join(far, "prog")), text(join(far, "data")), readlinkSync(folder)]).toEqual(["1", "mine", far]);
		expect(names(disk)).toEqual(["app"]);
		expect(names(far)).toEqual([".upkeep", "data", "prog"]);
	} finally {
		rmSync(disk, { recursive: true, force: true });
	}
});
