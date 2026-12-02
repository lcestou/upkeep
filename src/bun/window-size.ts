import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isRecord } from "../engine/manifest";

export type WindowSize = { width: number; height: number };

/** A box on the desktop, in the units the framework gives a window's frame and a display's work area. */
export type Rect = { x: number; y: number; width: number; height: number };

/** A size, and a place only when one was saved and still lands on a connected display; no place means centred. */
export type WindowFrame = WindowSize & { x?: number; y?: number };

export const DEFAULT_SIZE: WindowSize = { width: 980, height: 720 };

// Below this the layout has nothing left to drop; the view is designed down to 760 by 520.
const MIN: WindowSize = { width: 760, height: 520 };
const MAX: WindowSize = { width: 3840, height: 2160 };

/** Rounds to whole pixels and keeps the value inside the range; NaN is not handled, callers check finiteness first. */
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));

/** True for a number that is not NaN or an infinity; a hand-edited file can hold either. */
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/**
 * Puts a saved frame back on the display whose work area holds its centre, shrunk to fit that area and moved fully
 * inside it, so a resolution that got smaller does not leave the title bar off screen. When no area holds the centre
 * (the monitor it was on is unplugged, or the framework could list no displays) the place is dropped and the window
 * is centred. A centre exactly on the right or bottom edge of an area belongs to the next one.
 */
function place(frame: Rect, areas: Array<Rect>): WindowFrame {
	const cx = frame.x + frame.width / 2;
	const cy = frame.y + frame.height / 2;
	const area = areas.find((a) => cx >= a.x && cx < a.x + a.width && cy >= a.y && cy < a.y + a.height);

	if (!area) {
		return { width: frame.width, height: frame.height };
	}

	const width = Math.min(frame.width, area.width);
	const height = Math.min(frame.height, area.height);

	return {
		width,
		height,
		x: clamp(frame.x, area.x, area.x + area.width - width),
		y: clamp(frame.y, area.y, area.y + area.height - height),
	};
}

/**
 * The size and place the window had last time, or the default size, centred. `areas` are the work areas of the
 * displays connected now; a place that lands on none of them is dropped (see `place`). A file from before places
 * were kept has a size only, and opens centred as it did.
 */
export function loadWindowFrame(file: string, areas: Array<Rect>): WindowFrame {
	try {
		const raw: unknown = JSON.parse(readFileSync(file, "utf8"));

		// A list has no width or height either, so it falls to the default as before.
		if (!isRecord(raw)) {
			return DEFAULT_SIZE;
		}

		const { width, height, x, y } = raw;

		if (!finite(width) || !finite(height)) {
			return DEFAULT_SIZE;
		}

		const size = { width: clamp(width, MIN.width, MAX.width), height: clamp(height, MIN.height, MAX.height) };

		return finite(x) && finite(y) ? place({ ...size, x, y }, areas) : size;
	} catch {
		return DEFAULT_SIZE;
	}
}

/** Writes through a temp file and a rename, so a crash mid-write cannot leave a half file that loads as the default. Throws if the folder cannot be made. */
export function saveWindowFrame(file: string, frame: Rect): void {
	mkdirSync(dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	const { x, y, width, height } = frame;
	writeFileSync(
		tmp,
		JSON.stringify({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }),
	);
	renameSync(tmp, file);
}
