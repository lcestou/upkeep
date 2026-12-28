import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDevBuild, playDevScript } from "./dev-script";

test("only a development bundle counts as a dev build", () => {
	expect(isDevBuild("/p/build/dev-linux-x64/Upkeep-dev/Resources/app/bun")).toBe(true);
	expect(isDevBuild("/h/.local/share/dev.afk.upkeep/stable/app/Resources/app/bun")).toBe(false);
	expect(isDevBuild("/p/src/bun")).toBe(false);
});

test("steps play in order and a file that is not a list is refused", async () => {
	const dir = mkdtempSync(join(tmpdir(), "upkeep-devscript-"));

	try {
		const file = join(dir, "steps.json");
		writeFileSync(file, JSON.stringify([{ js: "a()", waitMs: 1 }, { waitMs: 1 }, { js: "b()", waitMs: 1 }]));
		const ran: Array<string> = [];
		const settled: Array<number> = [];
		await playDevScript(
			file,
			(js) => ran.push(js),
			(i) => settled.push(i),
		);
		expect(ran).toEqual(["a()", "b()"]);
		expect(settled).toEqual([0, 1, 2]);
		writeFileSync(file, '{"js":"x()"}');
		await expect(playDevScript(file, () => {})).rejects.toThrow("The dev script is not a list of steps.");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a step with no wait still plays, and the caller may leave out the settled hook", async () => {
	const dir = mkdtempSync(join(tmpdir(), "upkeep-devscript-"));

	try {
		const file = join(dir, "steps.json");
		writeFileSync(file, JSON.stringify([{ js: "only()", waitMs: 0 }]));
		const ran: Array<string> = [];
		await playDevScript(file, (js) => ran.push(js));
		expect(ran).toEqual(["only()"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
