import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Real `bun test` runs over a test file written here, in a temp folder of their own, with the preload every run has.

let dir = "";
let tmp = "";

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "folders-"));
	tmp = join(dir, "tmp");
	mkdirSync(tmp);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Starts a run of one test with this body; `made` in it is a new temp folder. */
function run(body: string) {
	const file = join(dir, "one.test.ts");
	writeFileSync(
		file,
		`import { test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("one", async () => {
	const made = mkdtempSync(join(tmpdir(), "upkeep-one-"));
	${body}
}, 60_000);
`,
	);

	return Bun.spawn([process.execPath, "test", "--preload", join(import.meta.dir, "test-folders.ts"), file], {
		cwd: dir,
		env: { ...process.env, TMPDIR: tmp },
		stdout: "ignore",
		stderr: "ignore",
	});
}

test("a run leaves no temp folder behind: not when a test fails, writes after its cleanup, or closes a folder", async () => {
	expect(await run("void made;").exited).toBe(0);
	expect(readdirSync(tmp)).toEqual([]);
	expect(await run('throw new Error("fails before its cleanup");').exited).toBe(1);
	expect(readdirSync(tmp)).toEqual([]);
	expect(
		await run('rmSync(made, { recursive: true }); mkdirSync(join(made, "late"), { recursive: true });').exited,
	).toBe(0);
	expect(readdirSync(tmp)).toEqual([]);
	expect(
		await run('mkdirSync(join(made, "shut/in"), { recursive: true }); chmodSync(join(made, "shut"), 0);').exited,
	).toBe(0);
	expect(readdirSync(tmp)).toEqual([]);
});

test("the folder of a killed run goes with the next run, and one of a run that still goes stays", async () => {
	const killed = run('writeFileSync(join(made, "ready"), ""); await Bun.sleep(60_000);');
	const ready = () => readdirSync(tmp, { recursive: true }).some((f) => String(f).endsWith("ready"));

	while (!ready()) {
		// oxlint-disable-next-line no-await-in-loop -- until the run has made its folder
		await Bun.sleep(20);
	}

	const [left] = readdirSync(tmp);
	const goes = `upkeep-test-${process.pid}-abcdef`;
	mkdirSync(join(tmp, goes));
	mkdirSync(join(tmp, "upkeep-test-mine"));
	expect(await run("void made;").exited).toBe(0);
	expect(new Set(readdirSync(tmp))).toEqual(new Set([String(left), goes, "upkeep-test-mine"]));
	killed.kill("SIGKILL");
	await killed.exited;
	expect(await run("void made;").exited).toBe(0);
	expect(new Set(readdirSync(tmp))).toEqual(new Set([goes, "upkeep-test-mine"]));
});

test("a link named like a killed run's folder is left alone, and so is what it points to", async () => {
	const mine = join(dir, "mine");
	mkdirSync(mine);
	writeFileSync(join(mine, "key"), "");
	chmodSync(join(mine, "key"), 0o400);
	const link = `upkeep-test-${2 ** 30}-abcdef`;
	symlinkSync(mine, join(tmp, link));
	expect(await run("void made;").exited).toBe(0);
	expect(readdirSync(tmp)).toEqual([link]);
	expect(statSync(join(mine, "key")).mode & 0o777).toBe(0o400);
});
