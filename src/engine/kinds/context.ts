import { MESSAGES } from "../../shared/messages";
import type { AppSpec, DownloadCheck, Settings, Stage } from "../../shared/types";
import type { Early } from "../ahead";
import type { Asset, FetchLike, Rate, Release } from "../github";
import type { Arch } from "../arch";
import type { Paths } from "../paths";
import { markLate, readProbe, stripEscapes } from "../probe";
import type { ProbeCache, ProbeResult } from "../probe";
import type { Run } from "../run";

/** Install and every other restore wait until the interrupted update is put back: its marker is the only record of it. */
export const REASON_UNRECOVERED = MESSAGES.reasonUnrecovered();

/** What a kind needs from the engine. Every path and process goes through here so tests pass temp dirs and fakes. */
export type KindCtx = {
	paths: Paths;
	/** Every call carries the run's cancel, so a step a kind marks cuttable ends at Stop now. */
	run: Run;
	/**
	 * Aborted at Stop now. A kind reads it between stages and takes its own failure path, which puts the app back.
	 * Absent outside an install run.
	 */
	cancel?: AbortSignal;
	fetch: FetchLike;
	token: string | null;
	settings: Settings;
	/** A log line for the app being worked on. */
	log: (text: string) => void;
	/** The stage in progress and its percent, or null when it cannot be measured. */
	stage(stage: Stage, pct: number | null): void;
	onRate?: (rate: Rate) => void;
	/** Tests point GitHub lookups at a local server. */
	api?: string;
	/** The machine's architecture: which of a table's asset patterns a release kind uses. Default x86_64. */
	arch?: Arch;
	procRoot?: string;
	/** Where / is for the pre-flight's reads (/dev/kfd, the loader's cache). Default /; tests pass a temp dir. */
	sysRoot?: string;
	/**
	 * Installed versions read by earlier probes, reused while the file is unchanged (see rememberedProbe). Only a check
	 * passes it: an install's or a restore's own probe always runs the file.
	 */
	probed?: ProbeCache;
	/** Clock for restore point times. */
	now?: () => Date;
	/** Overrides for the download limits, for tests. */
	stallMs?: number;
	retryMs?: number;
	/** The rename a built update's place and put-back use. Tests pass one that dies after a move, as a kill would. */
	rename?: (from: string, to: string) => void;
	/**
	 * This app's file when the run fetched it ahead of the turn, read back and checked against the release just now;
	 * null when there is none or it no longer matches. A file still coming down reports its progress to onProgress.
	 */
	early?: (onProgress: (received: number, total: number | null) => void) => Promise<Early | null>;
};

/**
 * What a check found. null from a check means the app is not installed and is left out. missing is the engine's word,
 * never a kind's: the app was seen here before and its file is gone.
 */
export type Checked = {
	installed: string | null;
	latest: string | null;
	status: "fresh" | "ready" | "problem" | "missing";
	detail?: string;
	size?: number;
	notes?: string;
	releaseUrl?: string;
	publishedAt?: string;
	/** The newest commits up to the release tag, newest first, at most 30 and never more than ahead. */
	commits?: Array<{ sha: string; title: string }>;
	/** How many commits the release is ahead of the installed build. */
	ahead?: number;
	/** What an install of this app would put in place. */
	target?: Target;
	/**
	 * The offered release's tag, set only on a row read back from the saved rows, which keep no target: a hold on a
	 * release whose file changed is judged by it, so a start before any check holds the same app the window held.
	 */
	tag?: string;
	/** The check failed before the forge answered at all: the network, not the app. */
	offline?: boolean;
};

/**
 * locked: the forge says the release's files cannot change, so a changed file is never looked for. commit: the commit
 * the tag pointed at when the check offered a source build, which the build must still find; absent when unread.
 */
export type Target = {
	from: string | null;
	version: string;
	tag: string;
	asset?: Asset;
	locked?: boolean;
	commit?: string;
};

export type Outcome = {
	result: "done" | "failed" | "rolled_back" | "stopped";
	installed: string | null;
	detail?: string;
	restartToApply: boolean;
	/** Milliseconds spent in each stage. */
	stages: Partial<Record<Stage, number>>;
	/** How the downloaded release file was checked, once it was. */
	checked?: DownloadCheck;
};

/** Lifts the notes, release page and publish date off a release; each stays undefined when the release has none. */
export function fromRelease(release: Release): Pick<Checked, "notes" | "releaseUrl" | "publishedAt"> {
	return { notes: release.notes, releaseUrl: release.url, publishedAt: release.publishedAt };
}

/** True once the person pressed Stop now. A kind reads it between stages, never inside a step it must wait out. */
export const stopPressed = (ctx: KindCtx): boolean => ctx.cancel?.aborted === true;

/**
 * The outcome of an app Stop now ended with its old copy in place, whether nothing had changed yet or it was put back.
 * With no version known (a first install) the row says Stopped and nothing more.
 */
export function stoppedOutcome(installed: string | null): Omit<Outcome, "stages"> {
	return {
		result: "stopped",
		installed,
		detail: installed ? MESSAGES.stoppedPutBack(installed) : undefined,
		restartToApply: false,
	};
}

/** ctx.run with every call cuttable, for a helper that takes a runner (a probe) on the way forward, never on an undo. */
export function cuttableRun(ctx: KindCtx): Run {
	const run: Run = (argv, opts) => ctx.run(argv, { ...opts, cuttable: true });

	// An AppImage's probe mounts it through start, which a cut leaves alone: the probe stops its own mount.
	return ctx.run.start ? Object.assign(run, { start: ctx.run.start }) : run;
}

/** Times each stage and reports it as it starts. */
export function stageClock(ctx: KindCtx) {
	const stages: Partial<Record<Stage, number>> = {};
	let current: Stage | null = null;
	let since = 0;

	const end = () => {
		if (current) {
			stages[current] = (stages[current] ?? 0) + (Date.now() - since);
		}
	};

	return {
		start(stage: Stage, pct: number | null = null): void {
			end();
			current = stage;
			since = Date.now();
			ctx.stage(stage, pct);
		},
		stop() {
			end();
			current = null;

			return stages;
		},
	};
}

/** The sentence for a probe that found the app but read no version: a broken one will not start, with the line it failed on when there is one; any other shows the probe's own detail. */
export function probeProblem(name: string, dest: string, probe: Exclude<ProbeResult, { version: string }>): string {
	if (probe.state === "broken") {
		return probe.detail ? MESSAGES.willNotStartBecause(name, dest, probe.detail) : MESSAGES.willNotStart(name, dest);
	}

	return probe.detail ? MESSAGES.versionProbeFailedWithDetail(probe.detail) : MESSAGES.versionProbeFailed();
}

/**
 * The installed version as the table's check prints it, or null when the check reports nothing there (exit 127).
 * The table's author writes the check, so its first line is the version, taken as written: a commit hash or a
 * prerelease must not be reshaped ("f2918cabb" would read "2918cabb", "0.2.2-rc.1" "0.2.2"). An empty first line
 * is unknown. installBuilt's verify reads the version the same way.
 */
export async function readInstalled(
	spec: AppSpec,
	ctx: Pick<KindCtx, "run">,
): Promise<{ probe: ProbeResult; installed: string | null } | null> {
	const out = await ctx.run(spec.check ?? [], { timeoutMs: 10_000, merge: true });

	if (out.code === 127) {
		return null;
	}

	const first = stripEscapes(out.stdout).split("\n")[0]?.trim() ?? "";
	let probe = markLate(readProbe(out.code, out.stdout), out.timedOut);

	if ("version" in probe && !first) {
		probe = { state: "unknown", detail: MESSAGES.versionProbePrintedNothing() };
	}

	return { probe, installed: "version" in probe ? first : null };
}

/**
 * A root step in the manifest must never wait on a password prompt, so every sudo that starts a command gets -n: at a
 * line start, after ; & | ( { or a backtick, and after then, else or do. A sudo reached through a variable or an alias
 * is not seen.
 */
export function nonInteractive(step: string): string {
	return step.replaceAll(/(^\s*|[;&|({`]\s*|\b(?:then|else|do)\s+)sudo (?!-n )/gm, "$1sudo -n ");
}
