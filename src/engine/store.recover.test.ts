import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { HistoryRow } from "../shared/types";
import { appendHistory, loadState, readHistory, updateState } from "./store";
import { tempHome } from "./testkit";

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("store-recover");
});

afterEach(() => t.cleanup());

const row = (key: string): HistoryRow => ({
	key,
	name: key,
	from: "1",
	to: "2",
	result: "updated",
	ms: 1,
	runId: "r",
	at: "2026-11-11T00:00:00.000Z",
	stages: {},
});

test("a row appended after a line cut short by a crash is kept", () => {
	appendHistory(t.paths, [row("first")]);
	appendFileSync(join(t.paths.data, "history.jsonl"), '{"key":"torn","na');
	appendHistory(t.paths, [row("next")]);
	expect(readHistory(t.paths, 10).map((r) => r.key)).toEqual(["next", "first"]);
});

/** Bytes this process has read so far, from /proc/self/io: what a step reads is the change across it. */
const bytesRead = () => Number(/rchar: (\d+)/.exec(readFileSync("/proc/self/io", "utf8"))?.[1] ?? Number.NaN);

/** A history of 3000 rows of about 300 bytes each, ending in lines that are not rows and a torn one. Returns its size. */
function longHistory(): number {
	appendHistory(
		t.paths,
		Array.from({ length: 3000 }, (_, i) => ({ ...row(`app${i}`), detail: "x".repeat(200) })),
	);
	appendFileSync(join(t.paths.data, "history.jsonl"), 'not json\n\n{"key":"torn","na');

	return statSync(join(t.paths.data, "history.jsonl")).size;
}

test("a short history read takes only the end of a long file, in the same order a whole read gives", () => {
	const size = longHistory();
	const before = bytesRead();
	expect(readHistory(t.paths, 3).map((r) => r.key)).toEqual(["app2999", "app2998", "app2997"]);
	expect(bytesRead() - before).toBeLessThan(size / 4);

	const all = readHistory(t.paths, Infinity);
	expect(all.length).toBe(3000);
	expect(all.at(0)?.key).toBe("app2999");
	expect(all.at(-1)?.key).toBe("app0");
	expect(readHistory(t.paths, 0)).toEqual([]);
});

test("a row whose line spans chunks, with text that is not ASCII, reads back whole", () => {
	const long = { ...row("wide"), detail: "é漢".repeat(40_000) };
	appendHistory(t.paths, [row("first"), long, row("last")]);
	expect(readHistory(t.paths, 10).map((r) => [r.key, r.detail?.length ?? 0])).toEqual([
		["last", 0],
		["wide", 80_000],
		["first", 0],
	]);
});

test("appending checks only the last byte of the history file", () => {
	const size = longHistory();
	const before = bytesRead();
	appendHistory(t.paths, [row("next")]);
	expect(bytesRead() - before).toBeLessThan(size / 4);
	expect(readHistory(t.paths, 2).map((r) => r.key)).toEqual(["next", "app2999"]);
});

test("a state file that cannot be read is kept beside the new one, not written over", () => {
	mkdirSync(t.paths.state, { recursive: true });
	const file = join(t.paths.state, "state.json");
	writeFileSync(file, '{"auto":{"fd":true');
	expect(loadState(t.paths).auto).toEqual({});
	updateState(t.paths, (s) => {
		s.hold.zen = true;
	});
	const kept = readdirSync(t.paths.state).filter((n) => n.startsWith("state.json.unreadable-"));
	expect(kept.map((n) => readFileSync(join(t.paths.state, n), "utf8"))).toEqual(['{"auto":{"fd":true']);
	expect(loadState(t.paths).hold).toEqual({ zen: true });
});
