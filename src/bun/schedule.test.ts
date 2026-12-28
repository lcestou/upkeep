import { expect, test } from "bun:test";
import type { RunPhase } from "../shared/types";
import { CHECK_EVERY_MS, checkDue, mayCheck, startSchedule } from "./schedule";

const H = 3_600_000;

test("a check is due once either clock passes the interval, never with Only when I ask", () => {
	const last = { wall: 0, mono: 0 };
	expect(checkDue({ wall: 5 * H, mono: 5 * H }, last, 6 * H)).toBe(false);
	expect(checkDue({ wall: 6 * H, mono: 6 * H }, last, 6 * H)).toBe(true);
	// The wall clock set back an hour after boot: the monotonic clock still brings the check.
	expect(checkDue({ wall: 5 * H, mono: 6 * H }, last, 6 * H)).toBe(true);
	// Asleep for a day: the monotonic clock stood still, the wall clock brings one check on waking.
	expect(checkDue({ wall: 24 * H, mono: 1 * H }, last, 6 * H)).toBe(true);
	expect(checkDue({ wall: 99 * H, mono: 99 * H }, last, CHECK_EVERY_MS.ask)).toBe(false);
	expect(checkDue({ wall: 0, mono: 0 }, null, 6 * H)).toBe(true);
});

test("the schedule checks when due and idle, once, and a check pressed by hand resets it", async () => {
	let now = { wall: 0, mono: 0 };
	let idle = false;
	let checks = 0;
	const s = startSchedule({ every: () => "6h", idle: () => idle, check: () => checks++, clocks: () => now, tickMs: 5 });
	const tick = () => Bun.sleep(15);
	now = { wall: 7 * H, mono: 7 * H };
	await tick();
	expect(checks).toBe(0);
	idle = true;
	await tick();
	expect(checks).toBe(1);
	await tick();
	expect(checks).toBe(1);
	now = { wall: 12 * H, mono: 12 * H };
	s.checked();
	now = { wall: 14 * H, mono: 14 * H };
	await tick();
	expect(checks).toBe(1);
	s.stop();
});

test("on the real clocks Only when I ask never checks, and a fresh start is not due", async () => {
	let checks = 0;
	const s = startSchedule({ every: () => "ask", idle: () => true, check: () => checks++, tickMs: 5 });
	await Bun.sleep(20);
	s.checked();
	const daily = startSchedule({ every: () => "daily", idle: () => true, check: () => checks++, tickMs: 5 });
	await Bun.sleep(20);
	expect(checks).toBe(0);
	s.stop();
	daily.stop();
});

test("a check that found no network is tried again in 10 minutes, then 20, and one that got through waits the whole interval", async () => {
	const M = 60_000;
	let now = { wall: 0, mono: 0 };
	let checks = 0;
	let every: "daily" | "ask" = "daily";

	const s = startSchedule({
		every: () => every,
		idle: () => true,
		check: () => checks++,
		clocks: () => now,
		tickMs: 5,
	});

	/** Moves both clocks on and gives the schedule time to look. */
	const later = async (ms: number) => {
		now = { wall: now.wall + ms, mono: now.mono + ms };
		await Bun.sleep(15);
	};

	s.checked(true);
	await later(9 * M);
	expect(checks).toBe(0);
	await later(M);
	expect(checks).toBe(1);
	s.checked(true);
	await later(19 * M);
	expect(checks).toBe(1);
	await later(M);
	expect(checks).toBe(2);
	s.checked(false);
	await later(23 * H);
	expect(checks).toBe(2);
	await later(H);
	expect(checks).toBe(3);
	// Only when I ask never checks by itself, network or not.
	every = "ask";
	s.checked(true);
	await later(48 * H);
	expect(checks).toBe(3);
	s.stop();
});

test("a run's summary nobody closed waits a full interval, then no longer stops the checks", async () => {
	let now = { wall: 0, mono: 0 };
	let phase: RunPhase = "installing";
	let checks = 0;

	const s = startSchedule({
		every: () => "6h",
		idle: () => mayCheck(phase),
		check: () => {
			checks++;
		},
		clocks: () => now,
		tickMs: 5,
	});

	now = { wall: 7 * H, mono: 7 * H };
	await Bun.sleep(15);
	expect(checks).toBe(0);
	// The run ends: its summary is hours past the last check, and still gets its interval.
	phase = "summary";
	s.checked();
	await Bun.sleep(15);
	expect(checks).toBe(0);
	now = { wall: 13 * H, mono: 13 * H };
	await Bun.sleep(15);
	expect(checks).toBeGreaterThan(0);
	s.stop();
});
