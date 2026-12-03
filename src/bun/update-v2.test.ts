import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeUpdateV2 } from "./update-v2";

let dir = "";

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "upkeep-update-v2-"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const SHA = "d59572a7892dc39bfdb802654f107cf24fb864f6f8179bb7d1d73b2bf7cf0a13";

// The update document an Electrobun 2.0.8 build writes, as in a trial build of 0.1.1.
const UPDATE =
	'{"schemaVersion":1,"identifier":"dev.afk.upkeep","channel":"stable","version":"0.1.1","hash":"3cyp757dpwe1r","platform":"linux","arch":"x64","artifact":{"file":"stable-linux-x64-Upkeep.tar.zst"}}';

/** Puts a build's update and checksum files in the folder. */
function build(sum: Record<string, unknown>, prefix = "stable-linux-x64") {
	writeFileSync(join(dir, `${prefix}-update.json`), UPDATE);
	writeFileSync(join(dir, `${prefix}-checksum.json`), JSON.stringify(sum));
}

test("writes the v2 document byte for byte as Electrobun 2.0.6 did", () => {
	build({ hash: "3cyp757dpwe1r", tarSha256: SHA, tarSize: 149_934_080 });

	expect(writeUpdateV2(dir)).toEqual([join(dir, "stable-linux-x64-update-v2.json")]);
	// Copied from the v2 document a 2.0.6 build of the same version wrote.
	expect(readFileSync(join(dir, "stable-linux-x64-update-v2.json"), "utf8")).toBe(
		`{"schemaVersion":1,"identifier":"dev.afk.upkeep","channel":"stable","version":"0.1.1","hash":"3cyp757dpwe1r","platform":"linux","arch":"x64","artifact":{"file":"stable-linux-x64-Upkeep.tar.zst","tarSha256":"${SHA}","tarSize":149934080}}`,
	);
});

test("a folder with no update document gets nothing", () => {
	writeFileSync(join(dir, "stable-linux-x64-Upkeep.tar.zst"), "");

	expect(writeUpdateV2(dir)).toEqual([]);
});

test("refuses a checksum file for another build", () => {
	build({ hash: "otherbuild", tarSha256: SHA, tarSize: 1 });

	expect(() => writeUpdateV2(dir)).toThrow("name different builds");
	expect(existsSync(join(dir, "stable-linux-x64-update-v2.json"))).toBe(false);
});

test("refuses a digest or size 2.0.6 would reject", () => {
	build({ hash: "3cyp757dpwe1r", tarSha256: "ABC", tarSize: 1 });
	expect(() => writeUpdateV2(dir)).toThrow("no valid tarSha256");

	build({ hash: "3cyp757dpwe1r", tarSha256: SHA, tarSize: 0 });
	expect(() => writeUpdateV2(dir)).toThrow("no valid tarSha256");
});

test("refuses a missing checksum file and a document that is not an object", () => {
	writeFileSync(join(dir, "stable-linux-x64-update.json"), UPDATE);
	expect(() => writeUpdateV2(dir)).toThrow();

	writeFileSync(join(dir, "stable-linux-x64-checksum.json"), "[]");
	expect(() => writeUpdateV2(dir)).toThrow("not an object");
});

test("one bad build among several leaves no v2 document at all", () => {
	build({ hash: "3cyp757dpwe1r", tarSha256: SHA, tarSize: 1 }, "stable-linux-arm64");
	build({ hash: "otherbuild", tarSha256: SHA, tarSize: 1 }, "stable-linux-x64");

	expect(() => writeUpdateV2(dir)).toThrow("name different builds");
	expect(existsSync(join(dir, "stable-linux-arm64-update-v2.json"))).toBe(false);
});

test("refuses to run without an artifact folder", () => {
	expect(() => writeUpdateV2("")).toThrow("ELECTROBUN_ARTIFACT_DIR");
});
