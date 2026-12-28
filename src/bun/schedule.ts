import type { RunPhase, Settings } from "../shared/types";

/** How long each "Check for updates" choice waits between checks; "ask" never checks on its own. */
export const CHECK_EVERY_MS = {
	"6h": 6 * 3_600_000,
	daily: 24 * 3_600_000,
	ask: null,
} satisfies Record<Settings["checkEvery"], number | null>;

/** The wait after a check that found no network: a laptop woken before its Wi-Fi is up must not wait a whole day. */
const OFFLINE_FIRST_MS = 10 * 60_000;

/** One moment on both clocks: wall is Date.now(), mono only ever counts forward (and stops while the machine sleeps). */
export type Clocks = { wall: number; mono: number };

/**
 * Whether a scheduled check is due. Due when either clock says the interval has passed since the last check: the
 * monotonic one so a wall-clock jump backwards (a hardware clock an hour fast, then corrected) never freezes the
 * schedule, the wall one so a machine that slept through the interval checks once on waking. A wall jump forwards can
 * bring one check early, never a burst: every check resets both.
 */
export function checkDue(now: Clocks, last: Clocks | null, every: number | null): boolean {
	if (every === null) {
		return false;
	}

	if (last === null) {
		return true;
	}

	return now.mono - last.mono >= every || now.wall - last.wall >= every;
}

/**
 * Whether a scheduled check may start in this phase of a run. An open summary does not hold it back: one left without
 * Done, or behind a closed window, would stop every later check. The run's end resets the clocks, so it stays a full
 * interval, and History keeps what it said.
 */
export const mayCheck = (phase: RunPhase): boolean => phase === "idle" || phase === "summary";

/**
 * Checks on the owner's schedule while Upkeep runs, window or tray. Looks once a minute; a check runs only when the
 * engine is idle, so never during an install or another check. Any check, scheduled or pressed, resets the clocks:
 * the caller reports each finished check through checked(), with whether it found no network: then the next one comes
 * after 10 minutes, and twice as long after each that finds none, up to the owner's interval. Returns stop().
 */
export function startSchedule(o: {
	every: () => Settings["checkEvery"];
	idle: () => boolean;
	check: () => void;
	clocks?: () => Clocks;
	tickMs?: number;
}) {
	const clocks = o.clocks ?? (() => ({ wall: Date.now(), mono: performance.now() }));
	let last: Clocks | null = clocks();
	// The wait after an offline check; null once a check got through.
	let retry: number | null = null;

	const tick = () => {
		if (!o.idle()) {
			return;
		}

		const every = CHECK_EVERY_MS[o.every()];

		if (!checkDue(clocks(), last, every === null ? null : Math.min(every, retry ?? every))) {
			return;
		}

		last = clocks();
		o.check();
	};

	const id = setInterval(tick, o.tickMs ?? 60_000);

	return {
		checked: (offline = false) => {
			last = clocks();
			retry = offline ? (retry ?? OFFLINE_FIRST_MS / 2) * 2 : null;
		},
		stop: () => clearInterval(id),
	};
}
