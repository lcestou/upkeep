import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { head, isAppImage, isElf } from "./magic";

test("a file that cannot be read, or is too short, is no program and no AppImage", () => {
	const dir = mkdtempSync(join(tmpdir(), "upkeep-magic-"));

	try {
		const gone = head(join(dir, "gone"));
		expect([gone, isElf(gone), isAppImage(gone)]).toEqual([null, false, false]);
		// Half an ELF header: a program, but its AppImage mark is not there to read.
		writeFileSync(join(dir, "short"), "\u007fELF\u0002");
		const short = head(join(dir, "short"));
		expect([isElf(short), isAppImage(short)]).toEqual([true, false]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
