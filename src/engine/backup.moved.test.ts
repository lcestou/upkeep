import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { MESSAGES } from "../shared/messages";
import type { AppSpec } from "../shared/types";
import { restoreBackup, takeBackup } from "./backup";
import { noteBrought } from "./folder";
import { createRunner } from "./run";
import { recordingRun, tempHome } from "./testkit";

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("backup-moved");
});

afterEach(() => t.cleanup());

const at = (path: string) => join(t.paths.home, path);

/** Writes text at a path under the temp home and gives the whole path. */
function put(path: string, text: string): string {
	mkdirSync(dirname(at(path)), { recursive: true });
	writeFileSync(at(path), text);

	return at(path);
}

const table = (dest: string, more: Partial<AppSpec> = {}): AppSpec => ({
	key: "app",
	name: "App",
	kind: "file",
	dest,
	...more,
});

const back = (spec: AppSpec) =>
	restoreBackup(t.paths, spec, "1.0", createRunner(t.paths.home, join(t.dir, "tmp"), "/usr/bin:/bin"));

const refused = (from: string, to: string) => ({ ok: false, detail: MESSAGES.savedElsewhere(from, to) });

test("one plain file goes to the dest the table has now, and nothing is written at the old path", async () => {
	const old = put("old/app", "one");
	await takeBackup(t.paths, { key: "app" }, "1.0", [old]);
	rmSync(old);
	const now = put("new/app-2", "two");
	expect(await back(table("~/new/app-2"))).toEqual({ ok: true });
	expect(readFileSync(now, "utf8")).toBe("one");
	expect(existsSync(old)).toBe(false);
});

test("a file going to a new path is written with the table's sudo, one going back where it was with the point's", async () => {
	const old = put("old/app", "one");
	await takeBackup(t.paths, { key: "app", sudo: true }, "1.0", [old]);
	writeFileSync(old, "two");
	mkdirSync(at("new"));

	const asked = async (dest: string, sudo: boolean) => {
		const { run, calls } = recordingRun(t.paths, () => ({ code: 0, stdout: "", stderr: "", timedOut: false }));
		await restoreBackup(t.paths, table(dest, { sudo }), "1.0", run);

		return calls.some((c) => c.argv[0] === "sudo");
	};

	expect(await asked("~/new/app", false)).toBe(false);
	expect(await asked("~/new/app", true)).toBe(true);
	expect(await asked("~/old/app", false)).toBe(true);
});

test("a new path that is a link, in a linked folder or a folder itself is refused, and nothing is written", async () => {
	await takeBackup(t.paths, { key: "app" }, "1.0", [put("old/app", "one")]);
	put("old/app", "two");
	put("store/app", "three");
	mkdirSync(at("new/dir"), { recursive: true });
	symlinkSync("../store/app", at("new/link"));
	symlinkSync("store", at("linked"));

	for (const dest of ["~/new/link", "~/linked/app", "~/new/dir"]) {
		// oxlint-disable-next-line no-await-in-loop -- one dest at a time over the same files
		expect(await back(table(dest))).toEqual(refused("~/old/app", dest));
	}

	expect(["old/app", "store/app"].map((f) => readFileSync(at(f), "utf8"))).toEqual(["two", "three"]);
	expect(readlinkSync(at("new/link"))).toBe("../store/app");
	expect(readdirSync(at("new/dir"))).toEqual([]);
});

test("a point with a link, a folder or several files is refused at another path", async () => {
	put("store/app", "real");
	mkdirSync(at("old"));
	symlinkSync("../store/app", at("old/app"));
	await takeBackup(t.paths, { key: "app" }, "1.0", [at("old/app")]);
	rmSync(at("old/app"));
	expect(await back(table("~/store/app"))).toEqual(refused("~/old/app", "~/store/app"));
	expect(lstatSync(at("store/app")).isFile()).toBe(true);

	put("old/app/inside", "one");
	await takeBackup(t.paths, { key: "app" }, "1.0", [at("old/app")]);
	expect(await back(table("~/new/app"))).toEqual(refused("~/old/app", "~/new/app"));

	const two = [put("bin/app", "one"), put("bin/helper", "one")];
	await takeBackup(t.paths, { key: "app" }, "1.0", two);
	put("bin/helper", "two");
	const archive = table("~/new/app", { kind: "archive", bins: ["app", "helper"] });
	expect(await back(archive)).toEqual(refused("~/bin/app", "~/new/app"));
	expect(readFileSync(at("bin/helper"), "utf8")).toBe("two");
	// The same point where the table has it goes back whole.
	expect(await back({ ...archive, dest: "~/bin/app" })).toEqual({ ok: true });
	expect(readFileSync(at("bin/helper"), "utf8")).toBe("one");
	expect(existsSync(at("new"))).toBe(false);
});

test("behind a broken relative link in a linked folder, the file goes back where the link points", async () => {
	const real = put("disk/store/app", "one");
	mkdirSync(at("disk/apps"));
	symlinkSync("disk/apps", at("Applications"));
	symlinkSync("../store/app", at("disk/apps/app"));
	// The folder the link would name if it were read from the path as written.
	mkdirSync(at("store"));
	await takeBackup(t.paths, { key: "app" }, "1.0", [real]);
	rmSync(real);
	expect(await back(table("~/Applications/app"))).toEqual({ ok: true });
	expect(readFileSync(real, "utf8")).toBe("one");
	expect(readdirSync(at("store"))).toEqual([]);
});

test("behind a link to a link whose file is gone, both links stay", async () => {
	const real = put("store/app-1", "one");
	mkdirSync(at("bin"));
	symlinkSync("app-1", at("store/app"));
	symlinkSync("../store/app", at("bin/app"));
	await takeBackup(t.paths, { key: "app" }, "1.0", [real]);
	rmSync(real);
	expect(await back(table("~/bin/app"))).toEqual({ ok: true });
	expect(readFileSync(real, "utf8")).toBe("one");
	expect([readlinkSync(at("bin/app")), readlinkSync(at("store/app"))]).toEqual(["../store/app", "app-1"]);
});

test("a link that now points to another file is refused: the old one is not what the app starts", async () => {
	const old = put("store/app-1", "one");
	mkdirSync(at("bin"));
	await takeBackup(t.paths, { key: "app" }, "1.0", [old]);
	put("store/app-1", "changed");
	symlinkSync(put("store/app-2", "two"), at("bin/app"));
	expect(await back(table("~/bin/app"))).toEqual(refused("~/store/app-1", "~/bin/app"));
	expect(readFileSync(old, "utf8")).toBe("changed");
	// A link in a circle names no file at all.
	rmSync(at("bin/app"));
	symlinkSync("app", at("bin/app"));
	expect(await back(table("~/bin/app"))).toMatchObject({ ok: false });
});

test("an archive's programs beside dest are where the table has them, also when dest is none of them", async () => {
	const own = put("bin/foo", "my script");
	const two = [put("bin/foo-bin", "one"), put("bin/helper", "one")];
	const spec = table("~/bin/foo", { kind: "archive", bins: ["foo-bin", "helper"] });
	symlinkSync("bin", at("linked"));

	for (const [files, dest] of [
		[two.slice(0, 1), "~/bin/foo"],
		[two, "~/bin/foo"],
		[two, "~/linked/foo"],
		// A folder app's folder is elsewhere; its programs say where dest was.
		[[dirname(put("share/foo/lib", "one")), ...two], "~/bin/foo"],
	] as const) {
		// oxlint-disable-next-line no-await-in-loop -- one point at a time over the same files
		await takeBackup(t.paths, { key: "app" }, "1.0", [...files]);
		files.forEach((f) => lstatSync(f).isFile() && writeFileSync(f, "two"));
		// oxlint-disable-next-line no-await-in-loop -- as above
		expect(await back({ ...spec, dest })).toEqual({ ok: true });
		expect(two.map((f) => readFileSync(f, "utf8"))).toEqual(["one", "one"]);
		expect(readFileSync(own, "utf8")).toBe("my script");
	}

	// A folder app with only its dest edited: the sentence names the program, the path to set, not the folder.
	expect(await back({ ...spec, folder: "~/share/foo", dest: "~/new/foo" })).toEqual(
		refused("~/bin/foo-bin", "~/new/foo"),
	);
});

test("a folder app's point goes back at the table's paths, its folder behind a link or not, with or without its links", async () => {
	const disk = dirname(put("disk/foo/prog", "one"));
	const folder = at("share/foo");
	const bin = at("bin/foo");
	mkdirSync(at("share"));
	mkdirSync(at("bin"));
	symlinkSync(disk, folder);
	symlinkSync(join(folder, "prog"), bin);
	const spec = table("~/bin/foo", { kind: "archive", folder: "~/share/foo", bins: ["prog"] });

	// The links in bin may be gone when the point is taken: the folder alone then says that it is this app's.
	for (const files of [[folder, bin], [folder]]) {
		noteBrought(disk);
		// oxlint-disable-next-line no-await-in-loop -- one point at a time over the same files
		await takeBackup(t.paths, { key: "app" }, "1.0", files);
		writeFileSync(join(disk, "prog"), "two");
		writeFileSync(join(disk, "mine"), "my own");
		// oxlint-disable-next-line no-await-in-loop -- as above
		expect(await back(spec)).toEqual({ ok: true });
		expect(readFileSync(join(disk, "prog"), "utf8")).toBe("one");
		expect(readFileSync(join(disk, "mine"), "utf8")).toBe("my own");
		expect(readlinkSync(folder)).toBe(disk);
		rmSync(join(disk, "mine"));
	}
});

test("a folder app's point of 0.1.11 that holds only the folder's link goes back, with the person's own files", async () => {
	const disk = dirname(put("disk/foo/prog", "one"));
	const folder = at("share/foo");
	const point = join(t.paths.data, "backups/app/1.0");
	mkdirSync(point, { recursive: true });
	const files = [{ name: "foo", dest: folder, mode: "777", link: disk }];
	writeFileSync(join(point, "meta.json"), JSON.stringify({ version: "1.0", at: "2026-01-01", files, sudo: false }));
	put("share/foo/prog", "two");
	noteBrought(folder);
	put("share/foo/mine", "my own");
	const spec = table("~/bin/foo", { kind: "archive", folder: "~/share/foo", bins: ["prog"] });
	expect(await back(spec)).toEqual({ ok: true });
	expect(readlinkSync(folder)).toBe(disk);
	expect(["prog", "mine"].map((n) => readFileSync(join(disk, n), "utf8"))).toEqual(["one", "my own"]);
});

test("a point cut short since it was taken is refused at a new path too, and nothing is written there", async () => {
	await takeBackup(t.paths, { key: "app" }, "1.0", [put("old/app", "whole")]);
	writeFileSync(join(t.paths.data, "backups/app/1.0/app"), "who");
	const now = put("new/app", "two");
	expect(await back(table("~/new/app"))).toEqual({ ok: false, detail: MESSAGES.pointNotWhole("1.0") });
	expect(readFileSync(now, "utf8")).toBe("two");
});
