import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { cp, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { MESSAGES } from "../shared/messages";
import type { AppSpec } from "../shared/types";
import { swapFolder, takeBackup } from "./backup";
import { dataOnly, flushApp, flushTree, measure, readAhead } from "./flush";
import { failure, ok, realRun, strictRun, tempHome } from "./testkit";

let t: ReturnType<typeof tempHome>;
let tree = "";

beforeEach(() => {
	t = tempHome("flush");
	tree = join(t.dir, "tree");
	mkdirSync(join(tree, "sub"), { recursive: true });

	for (let i = 0; i < 70; i++) {
		writeFileSync(join(tree, "sub", String(i)), "12345");
	}

	symlinkSync("nowhere", join(tree, "link"));
});

afterEach(() => t.cleanup());

const app = (over: Partial<AppSpec>): AppSpec => ({ key: "app", name: "App", kind: "file", ...over });

test("a tree is flushed by one sync of its file system, and file by file when that cannot be had", async () => {
	const { run, calls } = strictRun(() => ok());
	await flushTree(tree, run);
	expect(calls.map((c) => c.argv)).toEqual([["sync", "-f", tree]]);
	expect(await flushTree(tree, realRun(t.paths))).toBeUndefined();
	// No runner, a sync that fails, a runner that cannot start one.
	await flushTree(tree);
	await flushTree(tree, strictRun(() => ({ ...ok(), code: 1 })).run);
	await flushTree(tree, strictRun(() => undefined).run);
	chmodSync(join(tree, "sub/7"), 0);
	expect(await failure(flushTree(tree))).toContain("EACCES");
});

test("every entry counts and only files have bytes, however many are measured at once", async () => {
	expect(await measure(tree)).toEqual({ entries: 73, bytes: 350 });
	expect(await measure(join(tree, "sub/1"))).toEqual({ entries: 1, bytes: 5 });
	expect(await measure(join(tree, "link"))).toEqual({ entries: 1, bytes: 0 });
	expect(await failure(measure(join(tree, "gone")))).toContain("ENOENT");
});

test("a file and a folder whose names are not UTF-8 are counted with their sizes and flushed", async () => {
	const { run } = strictRun(() => ok());
	const before = await measure(tree);
	writeFileSync(Buffer.concat([Buffer.from(`${tree}/caf`), Buffer.from([0xe9]), Buffer.from(".txt")]), "four");
	const folder = Buffer.concat([Buffer.from(`${tree}/b`), Buffer.from([0xfc])]);
	mkdirSync(folder);
	writeFileSync(Buffer.concat([folder, Buffer.from("/plain")]), "sixsix");
	expect(await measure(tree)).toEqual({ entries: before.entries + 3, bytes: before.bytes + 10, unnamed: true });
	await flushTree(tree);
	await flushTree(tree, run);
	expect(await failure(measure(join(tree, "gone")))).toContain("ENOENT");
});

test("an app is flushed by the disk its files are on, one nobody may read too, and a failure is only logged", async () => {
	const dest = join(t.paths.home, "bin/app");
	mkdirSync(dirname(dest), { recursive: true });
	writeFileSync(dest, "x");
	chmodSync(dest, 0);
	const lines: Array<string> = [];
	const log = (l: string) => lines.push(l);
	const spec = app({ dest: "~/bin/app", folder: "~/not/there/yet" });
	await flushApp(spec, t.paths, realRun(t.paths), log);
	expect(lines).toEqual([]);

	const box = strictRun(() => ({ ...ok(), code: 1, stderr: "sync: error syncing: Input/output error\n" }));
	await flushApp(spec, t.paths, box.run, log);
	expect(box.calls).toHaveLength(1);
	expect(lines).toEqual([expect.stringContaining("Input/output error")]);

	// A build's places are taken in its folder; a command app names none.
	const none = strictRun(() => ok());
	await flushApp(app({ kind: "command" }), t.paths, none.run, log);
	expect(none.calls).toEqual([]);
	await flushApp(app({ dir: "~/bin", place: [{ from: "a", to: "app" }] }), t.paths, none.run, log);
	expect(none.calls.map((c) => c.argv.at(-1))).toEqual([dirname(dest)]);
});

test("Stop now ends the wait for the disk only where the caller allows it, and no file is flushed by hand after it", async () => {
	const { run, calls } = strictRun(() => ({ ...ok(), code: 143, stopped: true }));
	expect(await failure(flushTree(tree, run, true))).toContain("Stopped while the restore point was written");
	await flushTree(tree, strictRun(() => ok()).run);
	expect(calls[0]?.opts).toMatchObject({ cuttable: true, leave: true, waits: MESSAGES.waitingForDisk() });
	const later = strictRun(() => ok());
	await flushTree(tree, later.run);
	expect(later.calls[0]?.opts).toMatchObject({ cuttable: false, leave: true });
});

test("a copy passes over a socket and a pipe, says so, and takes the rest", async () => {
	const server = Bun.listen({ unix: join(tree, "app.sock"), socket: { data() {} } });
	const lines: Array<string> = [];

	try {
		await realRun(t.paths)(["mkfifo", join(tree, "app.pipe")]);
		const to = join(t.dir, "copy");
		await cp(tree, to, { recursive: true, verbatimSymlinks: true, filter: dataOnly((l) => lines.push(l)) });
		const left = new Set(["app.pipe", "app.sock"]);
		expect(readdirSync(to).toSorted()).toEqual(
			readdirSync(tree)
				.filter((n) => !left.has(n))
				.toSorted(),
		);
		expect(lines.toSorted()).toEqual([
			`Left ${join(tree, "app.pipe")} out of the copy: a pipe holds no data.`,
			`Left ${join(tree, "app.sock")} out of the copy: a socket holds no data.`,
		]);
	} finally {
		server.stop(true);
	}
});

/** How many reads of a file work made, and whether some were under way together. */
async function reads(work: () => Promise<object | void>): Promise<{ all: number; together: boolean }> {
	const h = await open(join(tree, "sub/1"), "r");
	const seen = { all: 0, together: false };
	let now = 0;

	// Each answers late, so the next one shows whether it waited; what was read is of no interest to readAhead.
	const spy = spyOn(Object.getPrototypeOf(h), "read").mockImplementation(async () => {
		seen.all += 1;
		now += 1;
		seen.together ||= now > 1;
		await Bun.sleep(1);
		now -= 1;
	});

	try {
		await work();
	} finally {
		spy.mockRestore();
		await h.close();
	}

	return seen;
}

test("small files are read ahead many at once, a big one is left to the copy, and what cannot be read is passed over", async () => {
	writeFileSync(join(tree, "big"), new Uint8Array(2_000_000));
	expect(await reads(() => readAhead(tree))).toEqual({ all: 70, together: true });
	chmodSync(join(tree, "sub/7"), 0);
	expect((await reads(() => readAhead(tree))).all).toBe(69);
	expect(await readAhead(join(tree, "gone"))).toBeUndefined();
});

test("a folder app's folder is read ahead when its restore point is taken and when it goes back", async () => {
	const { run } = strictRun(() => ok());
	const taken = await reads(() => takeBackup(t.paths, { key: "app" }, "1.0", [tree], undefined, undefined, false, run));
	expect(taken).toEqual({ all: 70, together: true });
	const next = join(t.dir, "next");
	expect(await reads(() => swapFolder(tree, next, t.paths, { copy: true, log: () => undefined, run }))).toEqual(taken);
	expect(await measure(next)).toEqual({ entries: 73, bytes: 350 });
});
