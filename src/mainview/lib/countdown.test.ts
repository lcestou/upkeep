import { expect, test } from "bun:test";
import { toldSeconds } from "./countdown";

test("a 60 s countdown is told at its start, at 10 s and at each of the last 5", () => {
	const told = new Set(Array.from({ length: 61 }, (_, i) => toldSeconds(60 - i, 60)));
	expect([...told]).toEqual([60, 10, 5, 4, 3, 2, 1, 0]);
});

test("a countdown that started under 10 s says its own start, not 10", () => {
	expect(toldSeconds(8, 8)).toBe(8);
	expect(toldSeconds(6, 8)).toBe(8);
	expect(toldSeconds(5, 8)).toBe(5);
});
