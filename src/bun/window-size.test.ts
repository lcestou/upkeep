import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SIZE, loadWindowFrame, saveWindowFrame } from "./window-size";

const dirs: Array<string> = [];

function file(): string {
	const dir = mkdtempSync(join(tmpdir(), "upkeep-window-"));
	dirs.push(dir);

	return join(dir, "state", "window.json");
}

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("no file, or a file that is not a size, gives the default", () => {
	const f = file();
	expect(loadWindowFrame(f, [])).toEqual(DEFAULT_SIZE);
	saveWindowFrame(f, { x: 0, y: 0, width: 1200, height: 800 });
	writeFileSync(f, "not json");
	expect(loadWindowFrame(f, [])).toEqual(DEFAULT_SIZE);
	writeFileSync(f, '{"width":"wide","height":800}');
	expect(loadWindowFrame(f, [])).toEqual(DEFAULT_SIZE);
	writeFileSync(f, "null");
	expect(loadWindowFrame(f, [])).toEqual(DEFAULT_SIZE);
});

test("a saved size comes back, rounded", () => {
	const f = file();
	saveWindowFrame(f, { x: 0, y: 0, width: 1234.4, height: 801.6 });
	expect(loadWindowFrame(f, [])).toEqual({ width: 1234, height: 802 });
});

test("a size outside what the layout supports is pulled back in", () => {
	const f = file();
	saveWindowFrame(f, { x: 0, y: 0, width: 200, height: 100 });
	expect(loadWindowFrame(f, [])).toEqual({ width: 760, height: 520 });
	saveWindowFrame(f, { x: 0, y: 0, width: 99_999, height: 99_999 });
	expect(loadWindowFrame(f, [])).toEqual({ width: 3840, height: 2160 });
});

// Two monitors side by side, each with a 30 px panel along its bottom.
const AREAS = [
	{ x: 0, y: 0, width: 1920, height: 1050 },
	{ x: 1920, y: 0, width: 2560, height: 1410 },
];

test("a saved place comes back when it is on a display connected now, on either monitor", () => {
	const f = file();
	saveWindowFrame(f, { x: 100.4, y: 80, width: 1000, height: 700 });
	expect(loadWindowFrame(f, AREAS)).toEqual({ x: 100, y: 80, width: 1000, height: 700 });
	saveWindowFrame(f, { x: 2400, y: 200, width: 1000, height: 700 });
	expect(loadWindowFrame(f, AREAS)).toEqual({ x: 2400, y: 200, width: 1000, height: 700 });
});

test("a place on a monitor no longer connected, or with no display list, is dropped and the window centred", () => {
	const f = file();
	saveWindowFrame(f, { x: 2400, y: 200, width: 1000, height: 700 });
	expect(loadWindowFrame(f, AREAS.slice(0, 1))).toEqual({ width: 1000, height: 700 });
	expect(loadWindowFrame(f, [])).toEqual({ width: 1000, height: 700 });
});

test("a window hanging past its display's edge is moved inside it, and shrunk when the display got smaller", () => {
	const f = file();
	// Centre on the first monitor, right edge 300 px onto the second.
	saveWindowFrame(f, { x: 1220, y: -40, width: 1000, height: 700 });
	expect(loadWindowFrame(f, AREAS)).toEqual({ x: 920, y: 0, width: 1000, height: 700 });
	// Saved on a 1440 tall screen, opened on a 1050 tall one.
	saveWindowFrame(f, { x: 200, y: 100, width: 1200, height: 1400 });
	expect(loadWindowFrame(f, AREAS)).toEqual({ x: 200, y: 0, width: 1200, height: 1050 });
});

test("a file from before places were kept, or one with a place that is not a number, opens centred", () => {
	const f = file();
	saveWindowFrame(f, { x: 0, y: 0, width: 1, height: 1 });
	writeFileSync(f, '{"width":1100,"height":800}');
	expect(loadWindowFrame(f, AREAS)).toEqual({ width: 1100, height: 800 });
	writeFileSync(f, '{"x":"left","y":10,"width":1100,"height":800}');
	expect(loadWindowFrame(f, AREAS)).toEqual({ width: 1100, height: 800 });
	writeFileSync(f, '{"x":1e999,"y":10,"width":1100,"height":800}');
	expect(loadWindowFrame(f, AREAS)).toEqual({ width: 1100, height: 800 });
});

test("a monitor left of or above the main one, at a negative origin, keeps its place too", () => {
	const f = file();

	const areas = [
		{ x: 0, y: 0, width: 1920, height: 1080 },
		{ x: -1080, y: -400, width: 1080, height: 1920 },
	];

	saveWindowFrame(f, { x: -1000, y: -300, width: 900, height: 700 });
	expect(loadWindowFrame(f, areas)).toEqual({ x: -1000, y: -300, width: 900, height: 700 });
	// Hanging past that monitor's top edge, it is pulled down inside it.
	saveWindowFrame(f, { x: -1000, y: -500, width: 900, height: 700 });
	expect(loadWindowFrame(f, areas)).toEqual({ x: -1000, y: -400, width: 900, height: 700 });
});
