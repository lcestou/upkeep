import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "./atomic";
import { tempHome } from "./testkit";

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("atomic");
});

afterEach(() => t.cleanup());

test("a write with no room left throws, keeps the old text and takes its half file away", () => {
	const dir = join(t.dir, "full");
	mkdirSync(dir);
	const file = join(dir, "state.json");
	writeFileSync(file, "old");
	// The kernel's own full disk stands where the text is written first.
	symlinkSync("/dev/full", `${file}.${process.pid}.tmp`);
	expect(() => writeAtomic(file, "new")).toThrow("ENOSPC");
	expect(readFileSync(file, "utf8")).toBe("old");
	expect(readdirSync(dir)).toEqual(["state.json"]);
});
