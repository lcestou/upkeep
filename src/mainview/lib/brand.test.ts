import { expect, test } from "bun:test";
import { MARK_PATH, MARK_VEIN } from "./brand";

test("MARK_VEIN is the mark's leaf vein: its last subpath, which the mark itself cuts out", () => {
	expect(MARK_PATH.match(/M/g)).toHaveLength(2);
	expect(MARK_PATH.endsWith(MARK_VEIN)).toBe(true);
	expect(MARK_VEIN.startsWith("M130.29 76.91")).toBe(true);
});
