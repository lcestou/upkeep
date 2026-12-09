import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MANAGED_FILE, managedBy } from "./managed";

let dir = "";

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "upkeep-managed-"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a package's managed-by file names its manager; none, or an empty one, is Upkeep's own install", () => {
	expect(managedBy(dir)).toBeNull();
	writeFileSync(join(dir, MANAGED_FILE), "\n");
	expect(managedBy(dir)).toBeNull();
	writeFileSync(join(dir, MANAGED_FILE), "  pacman  \nanything after the first line\n");
	expect(managedBy(dir)).toBe("pacman");
	writeFileSync(join(dir, MANAGED_FILE), "x".repeat(200));
	expect(managedBy(dir)).toBe("x".repeat(60));
});
