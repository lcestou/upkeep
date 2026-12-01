/** At this many seconds left, the countdown is told again. */
const TELL_AGAIN_AT = 10;

/** From this many seconds left, the countdown is told every second. */
const EACH_FROM = 5;

/**
 * The seconds a screen reader is told for a countdown that started at `start` and has `left` to go: the start, then
 * 10, then each of the last 5. Between those it stays put, so a live region that reads it speaks a handful of times
 * instead of every second. A countdown that started under 10 s (a window opened late) says its own start first.
 */
export function toldSeconds(left: number, start: number): number {
	if (left > TELL_AGAIN_AT) {
		return start;
	}

	if (left > EACH_FROM) {
		return Math.min(TELL_AGAIN_AT, start);
	}

	return left;
}
