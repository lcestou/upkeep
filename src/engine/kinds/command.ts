import { versionAbove } from "../elf";
import { join } from "node:path";
import { MESSAGES } from "../../shared/messages";
import type { AppSpec } from "../../shared/types";
import { isFailure, latestFromSource } from "../github";
import { probeCommand } from "../probe";
import { runsAsRoot } from "../run";
import { clearInflight, writeInflight } from "../store";
import { isNewer } from "../version";
import { isBad } from "./release";
import { fill } from "./tree";
import { prune, restoreBackup, takePoint } from "../backup";
import { cuttableRun, fromRelease, probeProblem, stageClock, stopPressed, stoppedOutcome } from "./context";
import type { Checked, KindCtx, Outcome, Target } from "./context";

/** A tool that updates itself: its own version flag, and the latest from npm, PyPI or GitHub. */
export async function checkCommand(spec: AppSpec, ctx: KindCtx): Promise<Checked | null> {
	const check = spec.check ?? [];
	const probe = await probeCommand(check, { run: ctx.run });

	if ("state" in probe && probe.state === "absent") {
		ctx.log(`${spec.name} is not installed: its check found no copy, skipped.`);

		return null;
	}

	const installed = "version" in probe ? probe.version : null;

	const latest = await latestFromSource(spec.latest ?? "", {
		cacheDir: join(ctx.paths.cache, "github"),
		token: ctx.token,
		fetch: ctx.fetch,
		onRate: ctx.onRate,
		api: ctx.api,
	});

	if (isFailure(latest)) {
		return { installed, latest: null, status: "problem", detail: latest.detail, offline: latest.failure === "network" };
	}

	const base = latest.release ? fromRelease(latest.release) : {};

	if (!("version" in probe)) {
		return {
			installed,
			latest: latest.version,
			status: "problem",
			detail: probeProblem(spec.name, check[0] ?? "", probe),
			...base,
		};
	}

	// The tool's own updater takes whatever is latest, so a listed version is never offered: the row rests, saying why.
	if (isBad(spec, { tag: latest.release?.tag ?? latest.version, version: latest.version })) {
		return {
			installed,
			latest: installed,
			status: "fresh",
			detail: MESSAGES.badVersionPassed(latest.version, spec.bad_reason ?? ""),
			...base,
		};
	}

	return {
		installed,
		latest: latest.version,
		status: isNewer(installed, latest.version) ? "ready" : "fresh",
		target: { from: installed, version: latest.version, tag: latest.release?.tag ?? latest.version },
		...base,
	};
}

/**
 * The tag of version, written the way target's tag is: "v2.1.400" for 2.1.400 gives "v2.1.322" for 2.1.322.
 * A tag that does not hold its version gives the bare version, which is wrong for a tool whose tags carry a prefix.
 */
export function tagOf(target: Pick<Target, "tag" | "version"> | undefined, version: string): string {
	return target?.tag.includes(target.version) ? target.tag.replace(target.version, version) : version;
}

/**
 * The Python a tool's new release needs and the one it runs on, from the line uv ("the current Python version (3.12.3)
 * does not satisfy Python>=3.13") or pip under pipx ("requires a different Python: 3.10.12 not in '>=3.11'") prints when
 * it refuses. Only a lower bound above the tool's Python counts: a refusal over an upper bound (a Python too new) is
 * null, and the generic sentence stands. A reworded message from either tool is null too.
 */
export function pythonTooOld(line: string): { need: string; have: string } | null {
	const m =
		/Python version \((\d+(?:\.\d+)*)\) does not satisfy Python\s*>=\s*(\d+(?:\.\d+)*)/.exec(line) ??
		/requires a different Python: (\d+(?:\.\d+)*) not in '>=\s*(\d+(?:\.\d+)*)/.exec(line);

	return m?.[1] && m[2] && versionAbove(m[2], m[1]) ? { have: m[1], need: m[2] } : null;
}

/**
 * Runs the tool's own update command, then checks the version moved. {tag} and {version} in its argv are filled in;
 * it runs without a shell, so a tag can only ever be one argument. With a restore argv in its table, the installed
 * version is a restore point first, and a tool that will not start after the update gets it back. Done asks for a
 * restart only when the table has a restart command or relaunch.
 */
export async function installCommand(spec: AppSpec, target: Target, ctx: KindCtx): Promise<Outcome> {
	const clock = stageClock(ctx);
	let point: string | null = null;

	if (spec.restore?.length && target.from) {
		clock.start("backup");
		const tag = tagOf(target, target.from);
		const command = spec.restore.map((a) => fill(a, { version: target.from ?? "", tag }));

		try {
			await takePoint(
				ctx.paths,
				spec,
				target.from,
				{ command, tag },
				(ctx.now?.() ?? new Date()).toISOString(),
				ctx.log,
				ctx.run,
			);
		} catch (error) {
			// Stop now ended the wait for the disk; nothing had changed.
			if (stopPressed(ctx)) {
				return { ...stoppedOutcome(target.from), stages: clock.stop() };
			}

			throw error;
		}

		point = target.from;
		ctx.log(`Restore point ${target.from} taken`);
	}

	if (stopPressed(ctx)) {
		return { ...stoppedOutcome(target.from), stages: clock.stop() };
	}

	// The manager takes the old copy away before the new one is there: a kill between the two is told at the next start.
	writeInflight(ctx.paths, { key: spec.key, dest: "", backupVersion: point });
	clock.start("install");
	// The update's own lines say when it refused over the Python the tool runs on.
	const said: Array<string> = [];
	const update = (spec.update ?? []).map((a) => fill(a, { tag: target.tag, version: target.version }));
	ctx.log(`$ ${update.join(" ")}`);

	// In home, never in whatever folder Upkeep was started from: a tool may write beside where it runs (old line 1725).
	// Cuttable even without a restore command: the person pressed Stop now, and stoppedAfterCut says what is left.
	const r = await ctx.run(update, {
		timeoutMs: 600_000,
		onLine: (l) => {
			ctx.log(l);
			said.push(l);
		},
		cwd: ctx.paths.home,
		// Never a root update: sudo cannot hand the kill on, so a cut would only orphan it.
		cuttable: spec.sudo !== true && !runsAsRoot(update),
	});

	ctx.log(
		r.stopped
			? "The update command was stopped."
			: r.timedOut
				? "The update command ran past 600 s and was stopped."
				: `The update command exited ${r.code}.`,
	);

	// An update that ran to its end (not cut) may have run the tool's migrations: its settings go back too.
	if (stopPressed(ctx)) {
		return stoppedAfterCut(spec, target, ctx, point, clock.stop(), !r.stopped);
	}

	clock.start("verify");
	const after = await probeCommand(spec.check ?? [], { run: cuttableRun(ctx) });

	if (stopPressed(ctx)) {
		return stoppedAfterCut(spec, target, ctx, point, clock.stop(), true);
	}

	const stages = clock.stop();

	// Only a tool that is gone keeps the marker: without it the next check would find it not installed and drop its row.
	if (!("state" in after) || after.state !== "absent") {
		clearInflight(ctx.paths);
	}

	if (!("version" in after)) {
		// The update and the check ran the new version, which may have rewritten its settings: they go back too.
		const back = point ? await restoreBackup(ctx.paths, spec, point, ctx.run, spec.keep_with_restore, ctx.log) : null;

		if (back?.ok) {
			clearInflight(ctx.paths);

			return {
				result: "rolled_back",
				installed: point,
				detail: MESSAGES.wouldNotStartRestored(String(point)),
				restartToApply: false,
				stages,
			};
		}

		if (back) {
			ctx.log(`Restore failed: ${back.detail ?? ""}`);
		}

		return {
			result: "failed",
			installed: target.from,
			detail: point
				? MESSAGES.wouldNotStartPutBackFailed(point)
				: spec.restore?.length
					? MESSAGES.wouldNotStartNoVersionKnown()
					: MESSAGES.wouldNotStartNoRestoreCommand(),
			restartToApply: false,
			stages,
		};
	}

	const python = said.map(pythonTooOld).find((p) => p !== null);

	if (after.version === target.from) {
		return {
			result: "failed",
			installed: after.version,
			detail: python
				? MESSAGES.needsNewerPython(python.need, python.have, after.version)
				: MESSAGES.stillAtAfterCommand(after.version),
			restartToApply: false,
			stages,
		};
	}

	if (point) {
		await prune(ctx.paths, spec.key, ctx.settings.keepBackups);
	}

	const detail = after.version !== target.version ? MESSAGES.reportsVersion(after.version) : undefined;
	// Only a table that can restart the tool asks for it; open sessions of one that cannot run on, as its note says.
	const restartToApply = (spec.restart?.length ?? 0) > 0 || spec.relaunch === true;

	return { result: "done", installed: after.version, detail, restartToApply, stages };
}

/**
 * After Stop now cut the update: a restore point goes back; without one the tool's own updater was interrupted, so
 * Upkeep cannot promise the old state and says what a version probe finds instead. Never cut itself: it is the undo.
 * ran: the update finished or the check ran the new version, either of which may have rewritten its settings, so
 * they go back too.
 */
async function stoppedAfterCut(
	spec: AppSpec,
	target: Target,
	ctx: KindCtx,
	point: string | null,
	stages: Outcome["stages"],
	ran = false,
): Promise<Outcome> {
	if (point) {
		const back = await restoreBackup(
			ctx.paths,
			spec,
			point,
			ctx.run,
			ran ? spec.keep_with_restore : undefined,
			ctx.log,
		);

		if (back.ok) {
			clearInflight(ctx.paths);

			return { ...stoppedOutcome(point), stages };
		}

		// The restore's own sentence says what went wrong; the update itself was cut, so "would not start" would be wrong.
		return { result: "failed", installed: target.from, detail: back.detail, restartToApply: false, stages };
	}

	const now = await probeCommand(spec.check ?? [], { run: ctx.run });

	if ("version" in now) {
		clearInflight(ctx.paths);

		return {
			result: "stopped",
			installed: now.version,
			detail: MESSAGES.stoppedStillAt(spec.name, now.version),
			restartToApply: false,
			stages,
		};
	}

	return {
		result: "stopped",
		installed: target.from,
		detail: MESSAGES.stoppedWontStart(spec.name, probeProblem(spec.name, spec.check?.[0] ?? spec.key, now)),
		restartToApply: false,
		stages,
	};
}
