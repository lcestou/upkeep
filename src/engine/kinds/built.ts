import { existsSync, lstatSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MESSAGES } from "../../shared/messages";
import type { AppSpec, Serve, Service, Test } from "../../shared/types";
import { listBackups, packLater, prune, readMeta, unpackPoint, wholePoint } from "../backup";
import { isRecord } from "../manifest";
import { dropsSettled, dropTree, mountsOf, mountUnder } from "../drop";
import { flushApp } from "../flush";
import { stripEscapes } from "../probe";
import { asRootArgv, installAside, runsAsRoot } from "../run";
import type { Run, RunOpts } from "../run";
import { argsRunning } from "../running";
import { clearInflight, loadState, readInflight, startTime, updateState, waitNote, writeInflight } from "../store";
import type { Inflight } from "../store";
import {
	cuttableRun,
	nonInteractive,
	REASON_UNRECOVERED,
	readInstalled,
	stageClock,
	stopPressed,
	stoppedOutcome,
} from "./context";
import type { KindCtx, Outcome, Target } from "./context";
import {
	expandGlob,
	fill,
	inScope,
	notePlaced,
	pointOf,
	resolvePath,
	copyLeft,
	inTheWay,
	inTheWayOfBack,
	mountInTheWay,
	leftOf,
	movesSubmoduleEdit,
	restoreTree,
	revertFiles,
	safePath,
	scopeOf,
	takeTree,
} from "./tree";
import type { Tree, TreeCtx, Vars } from "./tree";

export const SUDO_REFUSED = MESSAGES.sudoRefused();

const LONG = 30 * 60_000;
const SERVICE_MS = 120_000;

/** The first line of s after trimming, or an empty string; the short form of a failed command's output for an error message. */
const firstLine = (s: string) => s.trim().split("\n")[0] ?? "";

/**
 * What a failed check_built step tells the row: the last line it printed, stdout or stderr in the order they came
 * (a check's own reason, or the error of the command that failed), without terminal colour codes and without the dots
 * it ends on, since the sentence adds its own full stop. A step that printed nothing but dots or nothing at all, or
 * that ran out of time (its last line may be cut), is named by its text. Each line was already logged as it came.
 */
const checkReason = (last: string, step: string) => stripEscapes(last).trim().replace(/\.+$/, "").trim() || step;

type Step = Inflight["tree"] extends infer T ? (T extends { step: infer S } ? S : never) : never;

/**
 * The in-flight marker of one built update. Every pid a step reports lands in it at once. Its first write throws
 * REASON_UNRECOVERED when another app's kept marker is there, so one app never erases another's only record.
 */
export function markerOf(spec: AppSpec, ctx: KindCtx, dest: string) {
	const procRoot = ctx.procRoot ?? "/proc";
	const state: NonNullable<Inflight["tree"]> = { step: "pause", build: null, active: [], paused: [] };
	let backupVersion: string | null = null;
	let first = true;

	const write = () => {
		if (first) {
			// Another app's kept marker is the only record of its half-put-back tree: never write over it.
			const prior = readInflight(ctx.paths);

			if (prior?.tree && prior.key !== spec.key) {
				throw new Error(REASON_UNRECOVERED);
			}

			first = false;
		}

		writeInflight(ctx.paths, { key: spec.key, dest, backupVersion, tree: { ...state } });
	};

	return {
		state,
		step(step: Step) {
			state.step = step;
			write();
		},
		point(version: string) {
			backupVersion = version;
			write();
		},
		paused(name: string) {
			state.paused.push(name);
			write();
		},
		active(names: Array<string>) {
			state.active = names;
			write();
		},
		/**
		 * For RunOpts.onStart: the step's pid and its start time, so recovery ends this exact process. A child that
		 * already exited has no start time and is not recorded: a pid with a start time of 0 could match nothing real.
		 */
		onStart: (pid: number) => {
			const started = Number(startTime(pid, procRoot) ?? Number.NaN);

			if (!Number.isFinite(started)) {
				return;
			}

			state.build = { pid, started };
			write();
		},
		/** The step that reported a pid has ended. */
		done() {
			if (state.build === null) {
				return;
			}

			state.build = null;
			write();
		},
		/** For TreeCtx.waitsFor: the marker keeps what stops the put-back, and the row names it. */
		waitsFor: (path: string, half: boolean) => {
			state.inWay = path;

			if (half) {
				state.half = true;
			}

			write();
		},
		/** For TreeCtx.wasCut. */
		wasCut: () => {
			state.cut = true;
			write();
		},
		/** The sentence for a put-back that waits for a person, or null when it failed another way. */
		waiting: () => waitNote({ backupVersion, tree: state }),
		clear: () => clearInflight(ctx.paths),
	};
}

export type Marker = ReturnType<typeof markerOf>;

/**
 * Whether Stop now may cut this step of a built app: never when the table says its steps run as root (sudo) or the
 * step itself goes through sudo, since sudo cannot hand the kill on and a cut would only orphan the root command.
 */
function mayCut(spec: Pick<AppSpec, "sudo">, argv: Array<string>): boolean {
	return spec.sudo !== true && !runsAsRoot(argv);
}

/** Runs argv with the step's pid going to the marker, and clears it after. */
async function tracked(run: Run, marker: Marker, argv: Array<string>, opts: RunOpts) {
	try {
		return await run(argv, { ...opts, onStart: marker.onStart });
	} finally {
		marker.done();
	}
}

/** Whether the unit runs now: its active argv exits 0. A unit stuck stopping reads as down, which is what a stop wants. */
export async function isActive(run: Run, svc: Service): Promise<boolean> {
	return (await run(asRootArgv(svc.active), { timeoutMs: 30_000 })).code === 0;
}

/**
 * Stops a unit. A stop that fails or runs out counts when the unit is down after it. cuttable lets Stop now cut a stop
 * on the way forward, never one run as root (sudo cannot hand on the kill) and never one inside an undo.
 */
export async function stopService(run: Run, svc: Service, cuttable = false): Promise<boolean> {
	const argv = asRootArgv(svc.stop);
	const r = await run(argv, { timeoutMs: SERVICE_MS, killTree: true, cuttable: cuttable && argv[0] !== "sudo" });

	return r.code === 0 || !(await isActive(run, svc));
}

/** Starts a unit. A start that fails or runs out counts when the unit is up after it. cuttable as for stopService. */
export async function startService(
	run: Run,
	svc: Service & { start: Array<string> },
	cuttable = false,
): Promise<boolean> {
	const argv = asRootArgv(svc.start);
	const r = await run(argv, { timeoutMs: SERVICE_MS, killTree: true, cuttable: cuttable && argv[0] !== "sudo" });

	return r.code === 0 || (await isActive(run, svc));
}

/**
 * Starts a unit whose files were just put back, once more after 11 s when the first start is refused: a new version
 * that crash looped used up systemd's limit (5 starts in 10 s by default), which then refuses the good one too.
 */
async function startPutBack(run: Run, svc: Serve): Promise<boolean> {
	if (await startService(run, svc)) {
		return true;
	}

	await Bun.sleep(11_000);

	return startService(run, svc);
}

/**
 * Every argv of the table that starts with sudo, roughly in the order an update runs them, checked with sudo -n -l
 * before anything changes. Placeholders are not filled here, so a sudoers rule that names exact arguments will not
 * match an argv that carries one. sudo inside a step's shell text is not seen; nonInteractive gives it -n instead.
 */
export function rootArgvs(spec: AppSpec): Array<Array<string>> {
	const services = [...(spec.pause ?? []), ...(spec.serve ?? [])];
	const tests = [...(spec.serve ?? []).flatMap((s) => s.test ?? []), ...(spec.test ?? [])];

	const argvs = [
		...(spec.busy ?? []).map((b) => b.run),
		...services.flatMap((s) => [s.active, s.stop, s.start, s.since]),
		...(spec.record ?? []).map((r) => r.run),
		spec.needs,
		...tests.map((t) => t.run),
		spec.check,
		spec.commit,
	];

	return argvs.filter((a): a is Array<string> => a?.[0] === "sudo");
}

/** Whether sudo -n -l allows every root argv of the table, checked in table order before anything changes. */
async function sudoAllowed(spec: AppSpec, ctx: KindCtx): Promise<boolean> {
	for (const argv of rootArgvs(spec)) {
		const rest = argv[1] === "-n" ? argv.slice(2) : argv.slice(1);

		// oxlint-disable-next-line no-await-in-loop -- one check per command
		if ((await ctx.run(["sudo", "-n", "-l", ...rest], { timeoutMs: 30_000 })).code !== 0) {
			return false;
		}
	}

	return true;
}

/** The first busy entry that holds right now, as its say text, or null. */
async function busyNow(spec: AppSpec, ctx: KindCtx, stopped: boolean): Promise<string | null> {
	for (const b of spec.busy ?? []) {
		if ((b.when === "stopped") !== stopped) {
			continue;
		}

		if (b.process && argsRunning(b.process, ctx.procRoot ?? "/proc")) {
			return b.say;
		}

		// oxlint-disable-next-line no-await-in-loop -- busy entries are checked in order
		if (b.run && (await ctx.run(b.run, { timeoutMs: 30_000 })).code === 0) {
			return b.say;
		}
	}

	return null;
}

/**
 * Writes each config value into the JSON files it names; the file's other keys are written back untouched. Symlinks
 * are skipped. A pattern that names no file but links throws before anything is written. A file that is not JSON, or
 * holds something other than an object, throws before that file is written; files of earlier entries are written by then.
 */
function applyConfig(spec: AppSpec, ctx: KindCtx, dir: string | null): void {
	const each = (spec.config ?? []).map((c) => ({
		c,
		files: expandGlob(c.file, ctx.paths, dir).filter((f) => !lstatSync(f).isSymbolicLink()),
	}));

	// A value written nowhere is a setting lost without a word, as when an upstream moves its config files.
	const none = each.find((e) => e.files.length === 0);

	if (none) {
		throw new Error(`${none.c.file} matches no config file.`);
	}

	for (const { c, files } of each) {
		for (const file of files) {
			const json: unknown = JSON.parse(readFileSync(file, "utf8"));

			if (!isRecord(json)) {
				throw new Error(`${file} does not hold a JSON object.`);
			}

			if (c.key) {
				json[c.key] = c.value;
			} else if (c.array && c.flag) {
				const held = json[c.array];
				const arr: Array<unknown> = Array.isArray(held) ? held : [];
				const at = arr.indexOf(c.flag);

				if (at >= 0 && at + 1 < arr.length) {
					arr[at + 1] = c.value;
				} else {
					arr.push(c.flag, c.value);
				}

				json[c.array] = arr;
			}

			const tmp = `${file}.upkeep-tmp`;
			writeFileSync(tmp, `${JSON.stringify(json, null, 2)}\n`);
			renameSync(tmp, file);
		}
	}
}

/**
 * The stage, resolved and checked, after checking every place path: a stage may not be the home directory, dir or
 * a live place target (or above one), and a place may not take a directory above home or dir. Nothing the build
 * replaces may have a mount in it. Throws the refusal.
 */
function placePaths(spec: AppSpec, ctx: KindCtx, dir: string | null, vars: Vars): string | null {
	const at = (p: string, v: Vars) => resolvePath(fill(p, v), ctx.paths, dir);
	const tos = (spec.place ?? []).map((pl) => at(pl.to, vars));
	const stage = spec.stage ? safePath(at(spec.stage, vars), ctx.paths, { dir, not: tos }) : null;
	const v = { ...vars };

	if (stage) {
		v.stage = stage;
	}

	for (const pl of spec.place ?? []) {
		placeFromTo(pl, ctx, dir, stage, v);
	}

	// A disk mounted in one of these would be copied into the restore point and emptied when the old copy goes back.
	const replaced = [
		...(spec.keep ?? []).flatMap((p) => expandGlob(p, ctx.paths, dir)),
		...(spec.hold ?? []).map((p) => resolvePath(p, ctx.paths, dir)),
	];

	for (const p of [...replaced, ...tos]) {
		const mount = mountUnder(p, mountsOf(ctx.procRoot));

		if (mount) {
			throw new Error(`${mount} is a mount point`);
		}
	}

	return stage;
}

/**
 * One place entry's from (inside the stage or dir) and to, resolved and checked; throws the refusal. A to may not be
 * a folder directly in home, nor Upkeep's own config, data, state or cache directory or anything above one.
 */
function placeFromTo(
	pl: { from: string; to: string },
	ctx: KindCtx,
	dir: string | null,
	stage: string | null,
	vars: Vars,
) {
	const at = (p: string) => resolvePath(fill(p, vars), ctx.paths, dir);
	const roots = [stage, dir].filter((r): r is string => r !== null);
	const { config, data, state, cache, home } = ctx.paths;
	const to = safePath(at(pl.to), ctx.paths, { dir, not: [config, data, state, cache] });

	// A place target is moved whole into the restore point and pruned with it later: never a folder of home itself.
	if (dirname(to) === home) {
		throw new Error(MESSAGES.placeTargetInHome(to));
	}

	return { src: safePath(at(pl.from), ctx.paths, { dir, under: roots }), to };
}

/** What a build that passed every check hands to the install stage. */
export type Built = {
	dir: string | null;
	stage: string | null;
	point: string;
	tree: Tree;
	vars: Vars;
	/** serve entries that were running, with what since printed before the stop. */
	active: Array<{ svc: Serve; since: string }>;
	paused: Array<Service>;
	marker: Marker;
	treeCtx: TreeCtx;
	/** What the build left in the checkout's tracked files, as leftOf names it. */
	left: string | null;
};

type Failed = { failed: string; cleanup?: "pause" | "revert" };

/** Why there is nothing to install. stuck: the files could not be put back either, and the marker says so. */
type NotBuilt = { failed: string; stuck?: boolean };

/**
 * Puts back what a build changed, before anything was placed. The stage goes first, and for good: on a full disk the
 * copies need its room. Null when all is back; else the sentence for the row, and the caller keeps the marker, or
 * nothing would try again and the next update would take its restore point from the half-built files.
 */
async function revertBuild(
	spec: AppSpec,
	point: string,
	stage: string | null,
	ctx: TreeCtx,
	marker: Marker,
): Promise<string | null> {
	try {
		if (stage) {
			dropTree(stage, ctx.paths);
			await dropsSettled();
		}

		await revertFiles(point, ctx);

		return null;
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		ctx.log(`Putting the files back failed: ${why}`);

		return marker.waiting() ?? MESSAGES.couldNotInstallRestoreFailed(spec.name, why);
	}
}

/**
 * Whether a checkout's local changes are a build's and not a person's: exactly what the last good update left, or what
 * a restore point of the app put back.
 */
function builds(key: string, left: string, paths: KindCtx["paths"]): boolean {
	return (
		loadState(paths).left[key] === left ||
		listBackups(paths, key).some((b) => readMeta(pointOf(paths, key, b.version))?.tree?.left === left)
	);
}

/**
 * Download, backup and build, in the plan's fixed order. Nothing in serve is stopped here, so any failure
 * leaves the running version untouched: the files are reverted and the paused units started again. When the revert
 * fails too, the marker stays for recover().
 */
export async function prepareBuilt(
	spec: AppSpec,
	target: Target,
	ctx: KindCtx,
	clock: { start(stage: "download" | "backup" | "build"): void },
): Promise<Built | NotBuilt> {
	const dir = spec.dir ? resolvePath(spec.dir, ctx.paths, null) : null;
	const shown = spec.dir ?? "";
	const vars: Vars = { tag: target.tag, version: target.version };
	// Every path the table removes or replaces is checked before the first command runs.
	let stage: string | null;

	try {
		stage = placePaths(spec, ctx, dir, vars);
	} catch (error) {
		return { failed: MESSAGES.refusedNothingChanged(error instanceof Error ? error.message : String(error)) };
	}

	if (stage) {
		vars.stage = stage;
	}

	const scope = scopeOf(dir, stage);
	const marker = markerOf(spec, ctx, dir ?? stage ?? "");
	const paused: Array<Service> = [];

	const treeCtx: TreeCtx = {
		paths: ctx.paths,
		run: ctx.run,
		log: ctx.log,
		onStart: marker.onStart,
		rename: ctx.rename,
		// restoreTree runs only after the stop, once the new version may have run and rewritten its settings.
		config: spec.keep_with_restore,
		// Nothing below runs in a checkout with a person's local changes.
		clean: true,
		procRoot: ctx.procRoot,
		wasCut: marker.wasCut,
		waitsFor: marker.waitsFor,
	};

	let point: string | null = null;

	const startPaused = async () => {
		for (const p of paused.toReversed()) {
			if (!p.start) {
				continue;
			}

			// oxlint-disable-next-line no-await-in-loop -- in reverse order of the stops
			if (!(await startService(ctx.run, { ...p, start: p.start }))) {
				ctx.log(`Could not start ${p.name} again.`);
			}
		}
	};

	const fail = async (f: Failed): Promise<NotBuilt> => {
		const stuck = f.cleanup === "revert" && point ? await revertBuild(spec, point, stage, treeCtx, marker) : null;
		await startPaused();

		if (stuck) {
			return { failed: stuck, stuck: true };
		}

		marker.clear();

		return { failed: f.failed };
	};

	clock.start("download");

	if (!(await sudoAllowed(spec, ctx))) {
		return { failed: SUDO_REFUSED };
	}

	const first = await busyNow(spec, ctx, false);

	if (first) {
		return { failed: MESSAGES.busySayNothingChanged(first) };
	}

	// The marker exists before the first pause stop, so a kill from here on is recovered.
	marker.step("pause");

	for (const p of spec.pause ?? []) {
		// oxlint-disable-next-line no-await-in-loop -- units are held off in table order
		if (!(await isActive(ctx.run, p))) {
			continue;
		}

		// Written before the stop: a kill during or right after it must still find the unit to start again.
		marker.paused(p.name);

		// oxlint-disable-next-line no-await-in-loop -- units are held off in table order
		if (!(await stopService(ctx.run, p))) {
			return fail({ failed: MESSAGES.couldNotStopUnit(p.name) });
		}

		paused.push(p);
	}

	const second = await busyNow(spec, ctx, false);

	if (second) {
		return fail({ failed: MESSAGES.busySayNothingChanged(second) });
	}

	// Stop now: installBuilt words the outcome, so the sentence here is never shown.
	if (stopPressed(ctx)) {
		return fail({ failed: "" });
	}

	const look = () =>
		ctx.run(["git", "-C", String(dir), "status", "--porcelain", "--untracked-files=no"], { timeoutMs: 60_000 });

	if (dir) {
		const status = await look();
		const left = status.code === 0 && status.stdout.trim() ? await leftOf(dir, ctx.run) : null;

		if (left && builds(spec.key, left, ctx.paths)) {
			ctx.log(`The changes in ${dir} are what the last build left, so they are kept in the restore point.`);
			treeCtx.left = left;
		} else if (status.code !== 0 || status.stdout.trim()) {
			// Git's own words: a full disk, a damaged index or a folder of another owner ends here too.
			ctx.log((status.stderr || status.stdout).trimEnd());

			return fail({ failed: MESSAGES.localChanges(shown) });
		}

		const fetched = await tracked(
			ctx.run,
			marker,
			["git", "-C", dir, "fetch", "--no-tags", "origin", "tag", target.tag],
			{
				timeoutMs: 600_000,
				killTree: true,
				cuttable: true,
			},
		);

		if (fetched.code !== 0) {
			ctx.log((fetched.stderr || fetched.stdout).trim());

			return fail({ failed: MESSAGES.couldNotFetchTag(target.tag, shown) });
		}

		const moved = await tagStillAt(target, dir, `${target.tag}^{commit}`, ctx);

		if (moved) {
			return fail({ failed: moved });
		}

		// A reset drops every commit the tag does not hold. HEAD inside the tag just fetched loses nothing; else it
		// must be on a remote branch. The branch test alone failed after a reset to a tag newer than the last
		// branch fetch, since the fetch above brings the tag only and origin/<branch> stays where it was.
		if (spec.move === "reset") {
			const inTag = await ctx.run(["git", "-C", dir, "merge-base", "--is-ancestor", "HEAD", target.tag], {
				timeoutMs: 60_000,
			});

			const on =
				inTag.code === 0
					? null
					: await ctx.run(["git", "-C", dir, "branch", "-r", "--contains", "HEAD"], { timeoutMs: 60_000 });

			if (on && (on.code !== 0 || !on.stdout.trim())) {
				return fail({ failed: MESSAGES.commitsNotOnGithub(shown) });
			}
		}
	}

	if (stopPressed(ctx)) {
		return fail({ failed: "" });
	}

	clock.start("backup");
	const active: Array<{ svc: Serve; since: string }> = [];

	for (const s of spec.serve ?? []) {
		// oxlint-disable-next-line no-await-in-loop -- one unit at a time, in table order
		if (!(await isActive(ctx.run, s))) {
			continue;
		}

		// oxlint-disable-next-line no-await-in-loop -- one unit at a time, in table order
		const since = s.since ? (await ctx.run(asRootArgv(s.since), { timeoutMs: 30_000 })).stdout.trim() : "";
		active.push({ svc: s, since });
	}

	let tree: Tree;

	try {
		const at = (ctx.now?.() ?? new Date()).toISOString();
		const taken = await takeTree(spec, treeCtx, { version: target.from ?? "unknown", at, vars });
		point = taken.point;
		tree = taken.tree;
	} catch (error) {
		marker.done();

		return fail({
			failed: MESSAGES.couldNotTakePoint(error instanceof Error ? error.message : String(error)),
		});
	}

	vars.needs = tree.needs[0] ?? "";

	// The fetch and the copies took their time: a person may have worked in the checkout since it was read.
	if (dir) {
		const status = await look();
		const same = treeCtx.left ? (await leftOf(dir, ctx.run)) === treeCtx.left : !status.stdout.trim();

		if (status.code !== 0 || !same) {
			ctx.log((status.stderr || status.stdout).trimEnd());

			return fail({ failed: MESSAGES.localChanges(shown) });
		}

		if (await movesSubmoduleEdit(dir, ctx.run)) {
			ctx.log(`git is set to move submodules too, and one in ${dir} has an edit in it.`);

			return fail({ failed: MESSAGES.localChanges(shown) });
		}

		// A git that fails here is told the same way: a throw would leave the marker and the paused timers.
		const mount = await mountInTheWay(dir, [target.tag], ctx)
			.then((m) => m && `${m} is a mount point`)
			.catch(String);

		if (mount) {
			return fail({ failed: MESSAGES.refusedNothingChanged(mount) });
		}

		const way = await inTheWay(dir, target.tag, ctx.run);

		if (way?.files.length !== 0) {
			ctx.log(
				way ? `In the way of ${target.tag}: ${way.files.join(", ")}` : `git cannot compare ${dir} with ${target.tag}`,
			);

			return fail({ failed: MESSAGES.localChanges(shown) });
		}
	}

	// Nothing outside the backups changed yet; the point just taken stays as a point of the version in place.
	if (stopPressed(ctx)) {
		return fail({ failed: "" });
	}

	marker.point(target.from ?? "unknown");
	marker.active(active.map((a) => a.svc.name));

	if (dir) {
		marker.state.to = target.tag;
		marker.state.began = Date.now();
	}

	marker.step("build");

	clock.start("build");

	if (dir && treeCtx.left) {
		const r = await tracked(ctx.run, marker, ["git", "-C", dir, "reset", "-q", "--hard", "HEAD"], {
			timeoutMs: 120_000,
			killTree: true,
		});

		if (r.code !== 0) {
			ctx.log(firstLine(r.stderr || r.stdout));

			return fail({ failed: MESSAGES.localChanges(shown), cleanup: "revert" });
		}
	}

	for (const h of spec.hold ?? []) {
		let p: string;

		// The running process keeps its open files under the .upkeep-live name; the build writes a copy.
		try {
			p = inScope(resolvePath(h, ctx.paths, dir), ctx.paths, dir, scope);

			// Nothing runs from a path that is not there: a table may name the old and the new place of a tree.
			if (!existsSync(p)) {
				ctx.log(`hold ${h}: not there, so nothing runs from it.`);
				continue;
			}

			renameSync(p, `${p}.upkeep-live`);
		} catch (error) {
			ctx.log(`hold ${h}: ${error instanceof Error ? error.message : String(error)}`);

			return fail({ failed: MESSAGES.holdStepFailed(h), cleanup: "revert" });
		}

		// oxlint-disable-next-line no-await-in-loop -- one tree at a time
		const r = await tracked(ctx.run, marker, ["cp", "-a", `${p}.upkeep-live`, p], { timeoutMs: LONG, killTree: true });

		if (r.code !== 0) {
			return fail({ failed: MESSAGES.holdStepFailed(h), cleanup: "revert" });
		}
	}

	if (dir) {
		const move = spec.move ?? "ff";

		// --keep moves a clean checkout as --hard does, and refuses where that would write over an edit made since the look.
		const argv =
			move === "reset"
				? ["git", "-C", dir, "reset", "-q", "--keep", target.tag]
				: move === "detach"
					? ["git", "-C", dir, "checkout", "-q", "--detach", target.tag]
					: ["git", "-C", dir, "merge", "-q", "--ff-only", target.tag];

		if (move === "reset") {
			// --keep takes a file for edited by its times alone, and a held folder was just copied.
			await ctx.run(["git", "-C", dir, "update-index", "-q", "--refresh"], { timeoutMs: 120_000 });
		}

		// From here the put-back may find files of the new version.
		treeCtx.to = target.tag;
		treeCtx.began = marker.state.began;
		const moved = await tracked(ctx.run, marker, argv, { timeoutMs: 120_000, killTree: true });

		if (moved.code !== 0) {
			ctx.log((moved.stderr || moved.stdout).trim());

			return fail({
				failed: MESSAGES.cannotMoveWithoutMerge(shown, target.tag),
				cleanup: "revert",
			});
		}
	}

	if (stopPressed(ctx)) {
		return fail({ failed: "", cleanup: "revert" });
	}

	if (stage) {
		dropTree(stage, ctx.paths);
	}

	// Steps run in dir; a stage-only table runs them in the home directory, since the stage is theirs to create.
	const cwd = dir ?? ctx.paths.home;

	for (const step of spec.build ?? []) {
		const argv = ["bash", "-c", nonInteractive(fill(step, vars))];

		// oxlint-disable-next-line no-await-in-loop -- build steps run in order
		const r = await tracked(ctx.run, marker, argv, {
			cwd,
			timeoutMs: LONG,
			killTree: true,
			onLine: (l) => ctx.log(l),
			cuttable: mayCut(spec, argv),
		});

		if (r.code !== 0 || stopPressed(ctx)) {
			return fail({ failed: MESSAGES.buildStepFailed(step), cleanup: "revert" });
		}
	}

	try {
		applyConfig(spec, ctx, dir);
	} catch (error) {
		ctx.log(`config: ${error instanceof Error ? error.message : String(error)}`);

		return fail({ failed: MESSAGES.checkFailedConfig(), cleanup: "revert" });
	}

	for (const step of spec.check_built ?? []) {
		let last = "";
		const argv = ["bash", "-c", nonInteractive(fill(step, vars))];

		// oxlint-disable-next-line no-await-in-loop -- checks run in order
		const r = await tracked(ctx.run, marker, argv, {
			cwd,
			timeoutMs: LONG,
			killTree: true,
			onLine: (l) => {
				ctx.log(l);

				if (l.trim()) {
					last = l;
				}
			},
			cuttable: mayCut(spec, argv),
		});

		if (r.code !== 0 || stopPressed(ctx)) {
			return fail({ failed: MESSAGES.checkFailedStep(checkReason(r.timedOut ? "" : last, step)), cleanup: "revert" });
		}
	}

	// Read before the new version runs: what it writes into the checkout itself is not the build's.
	const left = dir ? await leftOf(dir, ctx.run) : null;

	return { dir, stage, point, tree, vars, active, paused, marker, treeCtx, left };
}

/** What installBuilt (chunk 7) returns when a prepared build fails before anything is stopped. */
export const failedBefore = (target: Target, detail: string): Omit<Outcome, "stages"> => ({
	result: "failed",
	installed: target.from,
	detail,
	restartToApply: false,
});

/** The probe's name when the version did not move. */
const VERSION_CHECK = MESSAGES.versionCheckLabel();

/**
 * Whether a unit with no health address is still up 2 s after its start: systemctl start returns 0 for a plain service
 * the moment its program is launched, so one that dies at once would pass. It fails on the two signs healthy gives up
 * on: since moved again, or active failed on two looks in a row. A unit that dies later is probation's to notice.
 */
async function staysUp(svc: Serve, ctx: KindCtx, stop?: AbortSignal): Promise<boolean> {
	const started = await sinceOf(ctx, svc);

	for (let look = 0; look < 2; look++) {
		if (stop?.aborted) {
			return false;
		}

		// oxlint-disable-next-line no-await-in-loop -- the unit gets 2 s before each look
		await Bun.sleep(2000);

		// oxlint-disable-next-line no-await-in-loop -- one look at a time
		if (svc.since && (await sinceOf(ctx, svc)) !== started) {
			ctx.log(`${svc.name} restarted on its own right after its start: it is crashing.`);

			return false;
		}

		// oxlint-disable-next-line no-await-in-loop -- one look at a time
		if (await isActive(ctx.run, svc)) {
			return !stop?.aborted;
		}
	}

	ctx.log(`${svc.name} stopped right after its start.`);

	return false;
}

/**
 * Polls health every 2 s until it answers status (default 200) with expect matching, within wait_s (default 120).
 * It gives up early on a unit that is not coming up: since moved again (it restarted on its own, a crash loop), or
 * active failed on two polls in a row (it died, or waits out a restart delay). Both rest on start returning once the
 * unit is up, as systemctl start does for every unit type; a start that returns sooner (systemctl --no-block on a
 * Type=notify unit, or an active check that fails while the program loads) would be cut short and rolled back.
 */
async function healthy(svc: Serve, ctx: KindCtx, stop?: AbortSignal): Promise<boolean> {
	if (!svc.health) {
		return staysUp(svc, ctx, stop);
	}

	const until = Date.now() + (svc.wait_s ?? 120) * 1000;
	const want = svc.status ?? 200;
	const started = await sinceOf(ctx, svc);
	let down = 0;

	for (;;) {
		// Stop now ends a forward verify's wait; a rollback's passes no signal and waits it out.
		if (stop?.aborted) {
			return false;
		}

		try {
			// oxlint-disable-next-line no-await-in-loop -- polling until it answers or the time is up
			const res = await ctx.fetch(svc.health, { signal: AbortSignal.timeout(10_000) });
			// oxlint-disable-next-line no-await-in-loop -- the body of this one answer
			const body = await res.text();

			if (res.status === want && (!svc.expect || new RegExp(svc.expect).test(body))) {
				return true;
			}
		} catch {
			// not up yet
		}

		// oxlint-disable-next-line no-await-in-loop -- read between two polls
		if (svc.since && (await sinceOf(ctx, svc)) !== started) {
			ctx.log(`${svc.name} restarted on its own before it answered: it is crashing.`);

			return false;
		}

		// oxlint-disable-next-line no-await-in-loop -- read between two polls
		down = (await isActive(ctx.run, svc)) ? 0 : down + 1;

		if (down >= 2) {
			ctx.log(`${svc.name} is not running, so it will not answer.`);

			return false;
		}

		if (Date.now() >= until || stop?.aborted) {
			return false;
		}

		// oxlint-disable-next-line no-await-in-loop -- polling every 2 s
		await Bun.sleep(Math.min(2000, Math.max(0, until - Date.now())));
	}
}

/** One test: a command (exit 0, expect matched, fail_on not) or a POST (2xx, expect matched, fail_on not). */
async function passes(test: Test, ctx: KindCtx, built: Built, spec: Pick<AppSpec, "sudo">): Promise<boolean> {
	return (await outcome(test, ctx, built, spec, (test.timeout_s ?? 600) * 1000)) === "pass";
}

/**
 * How one test went within timeoutMs. "unreached" is a url test that got no answer at all (a timeout, a refused
 * connection, Stop now): that says nothing about the setup, so only the early try tells it apart from "fail".
 */
async function outcome(
	test: Test,
	ctx: KindCtx,
	built: Built,
	spec: Pick<AppSpec, "sudo">,
	timeoutMs: number,
): Promise<"pass" | "fail" | "unreached"> {
	let text = "";

	if (test.run) {
		const argv = test.run.map((a) => fill(a, built.vars));

		const r = await tracked(ctx.run, built.marker, argv, {
			cwd: built.dir ?? ctx.paths.home,
			timeoutMs,
			killTree: true,
			merge: true,
			cuttable: mayCut(spec, argv),
		});

		if (r.code !== 0) {
			return "fail";
		}

		text = r.stdout;
	} else if (test.url) {
		try {
			const res = await ctx.fetch(test.url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: test.body,
				signal: ctx.cancel
					? AbortSignal.any([AbortSignal.timeout(timeoutMs), ctx.cancel])
					: AbortSignal.timeout(timeoutMs),
			});

			text = await res.text();

			if (!res.ok) {
				return "fail";
			}
		} catch {
			return "unreached";
		}
	}

	if (test.expect && !new RegExp(test.expect).test(text)) {
		return "fail";
	}

	if (test.fail_on && new RegExp(test.fail_on).test(text)) {
		return "fail";
	}

	return "pass";
}

/**
 * Deletes each held old tree. It is renamed to .upkeep-gone first, so a cut delete never leaves a half tree under the
 * .upkeep-live name a put-back would rename in.
 */
function dropHeld(spec: AppSpec, ctx: KindCtx, dir: string | null): void {
	for (const h of spec.hold ?? []) {
		const p = resolvePath(h, ctx.paths, dir);

		if (existsSync(`${p}.upkeep-live`)) {
			renameSync(`${p}.upkeep-live`, `${p}.upkeep-gone`);
		}

		dropTree(`${p}.upkeep-gone`, ctx.paths);
	}
}

/** The name a test is reported under: its own name, else its url, else its command, else a generic label. */
const testName = (t: Test) => t.name ?? t.url ?? t.run?.[0] ?? MESSAGES.aTestLabel();

/** How long the early try waits for each url test's answer, at most: a busy service must not hold the run for long. */
const EARLY_TRY_MS = 30_000;

/**
 * The url tests that fail now, against the version still running, before anything is stopped. A url test asks the
 * running service, so one that fails here fails for a reason outside the new build (a model file the service's own
 * config names is gone, say), and failing again after the update says nothing about the new version. A command test
 * may run the new build's files, so it is never tried early. Nothing is asked when no service in serve runs. Only a
 * real answer counts as failing (an error status, an expect miss, a fail_on match): no answer at all within
 * EARLY_TRY_MS, twice, is a busy or restarting service, so that test still rolls a failing update back.
 */
async function failingBefore(spec: AppSpec, built: Built, ctx: KindCtx): Promise<Set<Test>> {
	const failing = new Set<Test>();

	if (built.active.length === 0) {
		return failing;
	}

	// built.active was read before the build. A unit that went down since would fail every test now for that reason
	// alone, so nothing is tried early and a failure after the update rolls back as it always did.
	for (const a of built.active) {
		// oxlint-disable-next-line no-await-in-loop -- one unit at a time
		if (!(await isActive(ctx.run, a.svc))) {
			ctx.log(`${a.svc.name} is not running now, so its tests are not tried before the update.`);

			return failing;
		}
	}

	const tests = [...built.active.flatMap((a) => a.svc.test ?? []), ...(spec.test ?? [])].filter((x) => x.url);

	for (const test of tests) {
		const limit = Math.min((test.timeout_s ?? 600) * 1000, EARLY_TRY_MS);
		// oxlint-disable-next-line no-await-in-loop -- tests run in order, as after the update
		let got = await outcome(test, ctx, built, spec, limit);

		if (got === "unreached") {
			// oxlint-disable-next-line no-await-in-loop -- the one retry follows its own first try
			got = await outcome(test, ctx, built, spec, limit);
		}

		if (got === "fail") {
			ctx.log(`Test fails before the update, against the running version: ${testName(test)}`);
			failing.add(test);
		} else if (got === "unreached") {
			ctx.log(`Test got no answer before the update, so it still counts after it: ${testName(test)}`);
		}
	}

	return failing;
}

/**
 * After a verified update: build directories prune names, except what needs prints now (live) and what any kept
 * restore point names. Skipped, with a log line, when needs fails, prints nothing or names a missing directory:
 * deleting the live build would be far worse than leaving old ones.
 */
async function pruneBuilds(spec: AppSpec, ctx: KindCtx, built: Built): Promise<void> {
	if (!spec.prune?.length) {
		return;
	}

	if (!spec.needs) {
		ctx.log("Not pruning: the table has no needs to say what is live.");

		return;
	}

	const r = await ctx.run(spec.needs, { timeoutMs: 60_000 });

	const live =
		r.code === 0
			? r.stdout
					.split("\n")
					.map((l) => l.trim())
					.filter(Boolean)
			: [];

	if (live.length === 0 || live.some((d) => !existsSync(d))) {
		ctx.log("Not pruning: needs did not name a live build directory.");

		return;
	}

	const kept = new Set(live);

	for (const p of listBackups(ctx.paths, spec.key)) {
		for (const d of readMeta(pointOf(ctx.paths, spec.key, p.version))?.tree?.needs ?? []) {
			kept.add(d);
		}
	}

	const scope = scopeOf(built.dir, built.stage);

	for (const pattern of spec.prune) {
		for (const d of expandGlob(pattern, ctx.paths, built.dir)) {
			try {
				inScope(d, ctx.paths, built.dir, scope);
			} catch (error) {
				ctx.log(`Not pruning: ${error instanceof Error ? error.message : String(error)}`);
				continue;
			}

			if (kept.has(d) || !lstatSync(d).isDirectory()) {
				continue;
			}

			ctx.log(`Pruned ${d}`);
			dropTree(d, ctx.paths);
		}
	}
}

/**
 * Null when the build's checkout holds the commit the check saw for the tag, or when the check saw none. Otherwise the
 * sentence to fail with, after both commits are logged: a tag moved between check and build is the pattern of a
 * repointed release, and building it would run code nobody was offered.
 */
export async function tagStillAt(target: Target, dir: string, rev: string, ctx: KindCtx): Promise<string | null> {
	if (!target.commit) {
		return null;
	}

	const r = await ctx.run(["git", "-C", dir, "rev-parse", "--verify", rev], { timeoutMs: 60_000 });
	const now = r.code === 0 ? r.stdout.trim() : "";

	if (now === target.commit) {
		return null;
	}

	ctx.log(`${target.tag} pointed at ${target.commit} at check time, and at ${now || "nothing readable"} now.`);

	return MESSAGES.tagMoved(target.tag);
}

/**
 * Installs a built app from a checkout or a stage: prepareBuilt, then stop, place, start, verify. A failure
 * after the first stop puts the restore point back and starts the old version; when that start fails too, every
 * unit that was running is started anyway and the row says the putting back failed. One failure is not held
 * against the update: a url test that already failed against the running version before the stop (failingBefore)
 * and fails again after it keeps the new version, and the row names the test.
 */
export async function installBuilt(spec: AppSpec, target: Target, ctx: KindCtx): Promise<Outcome> {
	const clock = stageClock(ctx);
	const finish = (o: Omit<Outcome, "stages">): Outcome => ({ ...o, stages: clock.stop() });
	const prepared = await prepareBuilt(spec, target, ctx, clock);

	// prepareBuilt's failure path put back what the build changed, so a Stop now there leaves the old version in place,
	// unless that failed.
	if ("failed" in prepared) {
		return finish(
			stopPressed(ctx) && !prepared.stuck ? stoppedOutcome(target.from) : failedBefore(target, prepared.failed),
		);
	}

	const built = prepared;
	const { marker, point } = built;
	const from = target.from ?? MESSAGES.oldVersionLabel();
	const stopped: Array<{ svc: Serve; since: string }> = [];

	const startPaused = async () => {
		for (const p of built.paused.toReversed()) {
			// oxlint-disable-next-line no-await-in-loop -- in reverse order of the stops
			if (p.start && !(await startService(ctx.run, { ...p, start: p.start }))) {
				ctx.log(`Could not start ${p.name} again.`);
			}
		}
	};

	/** Before anything was placed: start what was stopped, put the files back, start what was paused. */
	const undoStop = async (detail: string): Promise<Outcome> => {
		for (const s of stopped) {
			// oxlint-disable-next-line no-await-in-loop -- in table order
			if (!(await startService(ctx.run, s.svc))) {
				ctx.log(`Could not start ${s.svc.name} again.`);
			}
		}

		// Nothing was placed, so a kill or a failure from here is recovered as one in the build. A disk too full to say so
		// must not stop the put-back; the step already noted is recovered too.
		try {
			marker.step("build");
		} catch (error) {
			ctx.log(`Could not note the put-back: ${error instanceof Error ? error.message : String(error)}`);
		}

		const stuck = await revertBuild(spec, point, built.stage, built.treeCtx, marker);
		await startPaused();

		if (stuck) {
			return finish(failedBefore(target, stuck));
		}

		marker.clear();

		return finish(stopPressed(ctx) ? stoppedOutcome(target.from) : failedBefore(target, detail));
	};

	/** After the new files were in place: stop what runs, restore the point, start the old version and prove it. */
	const rollBack = async (detail: string): Promise<Outcome> => {
		marker.step("stopping");
		const before = new Map<string, string>();

		for (const s of stopped) {
			// A unit that will not stop is still serving the new files: putting the old ones under it would leave
			// neither version, so the marker stays for the next recovery and nothing is put back. The stop is sent
			// even to a unit that reads down: one crashing waits out its restart delay, and its own restart would
			// otherwise start it on a half put-back tree.
			// oxlint-disable-next-line no-await-in-loop -- in table order
			if (!(await stopService(ctx.run, s.svc))) {
				ctx.log(`Could not stop ${s.svc.name} to put ${from} back.`);

				for (const o of stopped) {
					// oxlint-disable-next-line no-await-in-loop -- in table order
					if (!(await isActive(ctx.run, o.svc))) {
						// oxlint-disable-next-line no-await-in-loop -- in table order
						await startService(ctx.run, o.svc);
					}
				}

				// oxlint-disable-next-line no-await-in-loop -- the loop ends here
				await startPaused();

				return finish({
					result: "failed",
					installed: target.from,
					detail: MESSAGES.couldNotStopToPutBack(s.svc.name, from),
					restartToApply: false,
				});
			}

			const since = s.svc.since
				? // oxlint-disable-next-line no-await-in-loop -- in table order
					(await ctx.run(asRootArgv(s.svc.since), { timeoutMs: 30_000 })).stdout.trim()
				: "";

			before.set(s.svc.name, since);
		}

		marker.step("placing");
		let broken: string | null = null;
		let restored = true;

		try {
			await restoreTree(point, built.treeCtx);
		} catch (error) {
			restored = false;
			ctx.log(`Restoring ${from} failed: ${error instanceof Error ? error.message : String(error)}`);
			broken = stopped[0]?.svc.name ?? spec.name;
		}

		marker.step("starting");

		for (const s of stopped) {
			// oxlint-disable-next-line no-await-in-loop -- in table order
			const up = (await startPutBack(ctx.run, s.svc)) && (await healthy(s.svc, ctx));
			// oxlint-disable-next-line no-await-in-loop -- in table order
			const since = s.svc.since ? (await ctx.run(asRootArgv(s.svc.since), { timeoutMs: 30_000 })).stdout.trim() : "";

			if (!up || (s.svc.since && since === before.get(s.svc.name))) {
				ctx.log(`${s.svc.name} did not answer after putting ${from} back.`);
				broken ??= s.svc.name;
			}
		}

		await startPaused();

		// Files that did not go back are for recover(); a service that only did not answer is not.
		if (restored) {
			await flushApp(spec, ctx.paths, ctx.run, ctx.log);
			marker.clear();
		}

		if (broken) {
			return finish({
				result: "failed",
				installed: target.from,
				detail: marker.waiting() ?? MESSAGES.putBackFailedNoAnswer(from, broken),
				restartToApply: false,
			});
		}

		return finish(
			stopPressed(ctx)
				? stoppedOutcome(target.from)
				: { result: "rolled_back", installed: target.from, detail, restartToApply: false },
		);
	};

	clock.start("install");
	const failing = await failingBefore(spec, built, ctx);
	// Tests that failed before the update and again after it: the update stays, and the row names them.
	const stillFailing: Array<string> = [];

	/** Whether a failed test is one the running version failed too, noted so the row can say so. */
	const alreadyFailing = (test: Test): boolean => {
		if (!failing.has(test)) {
			return false;
		}

		ctx.log(`Test did not pass, as before the update, so it is not held against ${target.version}: ${testName(test)}`);
		stillFailing.push(testName(test));

		return true;
	};

	marker.step("stopping");

	if (stopPressed(ctx)) {
		return undoStop("");
	}

	for (const a of built.active) {
		// oxlint-disable-next-line no-await-in-loop -- services stop in table order
		if (!(await stopService(ctx.run, a.svc, true))) {
			return undoStop(MESSAGES.couldNotStopUnit(a.svc.name));
		}

		stopped.push(a);
	}

	const busyStopped = await busyNow(spec, ctx, true);

	if (busyStopped) {
		return undoStop(MESSAGES.busySayNothingChanged(busyStopped));
	}

	if (stopPressed(ctx)) {
		return undoStop("");
	}

	marker.step("placing");
	const rename = ctx.rename ?? renameSync;

	try {
		for (const [i, pl] of (spec.place ?? []).entries()) {
			const { src, to } = placeFromTo(pl, ctx, built.dir, built.stage, built.vars);

			if (lstatSync(src).isDirectory()) {
				// The replaced directory goes into the restore point, so a rollback can put it back.
				// Noted before the move: a kill between the two renames still leaves the old directory on record.
				if (existsSync(to)) {
					notePlaced(point, { to, name: `placed-${i}` });
					rename(to, join(point, `placed-${i}`));
				}

				rename(src, to);
			} else {
				const mode = existsSync(to) ? (statSync(to).mode & 0o7777).toString(8) : "755";
				// oxlint-disable-next-line no-await-in-loop -- one place at a time
				const r = await installAside(ctx.run, src, to, mode, false);

				if (r.code !== 0) {
					throw new Error(firstLine(r.stderr || r.stdout));
				}
			}
		}
	} catch (error) {
		ctx.log(`place: ${error instanceof Error ? error.message : String(error)}`);

		return rollBack(MESSAGES.couldNotPlaceFiles(from));
	}

	// Every place entry was waited out; from here Stop now puts the restore point back.
	if (stopPressed(ctx)) {
		return rollBack("");
	}

	marker.step("starting");

	for (const s of stopped) {
		// oxlint-disable-next-line no-await-in-loop -- services start in table order
		if (!(await startService(ctx.run, s.svc, true))) {
			return rollBack(MESSAGES.wouldNotStartRestored(from));
		}
	}

	if (stopPressed(ctx)) {
		return rollBack("");
	}

	clock.start("verify");
	marker.step("verify");

	for (const s of stopped) {
		if (s.svc.since) {
			// A restart counts only when since moved: the old process still answering health proves nothing.
			// oxlint-disable-next-line no-await-in-loop -- one unit at a time
			const now = (await ctx.run(asRootArgv(s.svc.since), { timeoutMs: 30_000 })).stdout.trim();

			if (now === s.since) {
				return rollBack(MESSAGES.wouldNotStartRestored(from));
			}
		}

		// oxlint-disable-next-line no-await-in-loop -- one unit at a time
		if (!(await healthy(s.svc, ctx, ctx.cancel))) {
			return rollBack(MESSAGES.wouldNotStartRestored(from));
		}

		for (const test of s.svc.test ?? []) {
			// oxlint-disable-next-line no-await-in-loop -- tests run in order
			if (await passes(test, ctx, built, spec)) {
				continue;
			}

			if (test.required === false) {
				ctx.log(`Test did not pass (not required): ${testName(test)}`);
			} else if (!alreadyFailing(test)) {
				return rollBack(MESSAGES.failedTest(testName(test), from));
			}
		}
	}

	for (const test of spec.test ?? []) {
		// URL tests need a running service; with nothing in serve running they are skipped.
		if (test.url && stopped.length === 0) {
			continue;
		}

		// oxlint-disable-next-line no-await-in-loop -- tests run in order
		if (await passes(test, ctx, built, spec)) {
			continue;
		}

		if (test.required === false) {
			ctx.log(`Test did not pass (not required): ${testName(test)}`);
		} else if (!alreadyFailing(test)) {
			return rollBack(MESSAGES.failedTest(testName(test), from));
		}
	}

	if (stopPressed(ctx)) {
		return rollBack("");
	}

	// The version is read as checkBuilt reads it and compared as written: a commit hash is not a version to reshape.
	const after = await readInstalled(spec, { ...ctx, run: cuttableRun(ctx) });
	const installed = after?.installed ?? null;

	if (installed === null || (installed === target.from && target.from !== target.version)) {
		return rollBack(MESSAGES.failedTest(VERSION_CHECK, from));
	}

	try {
		updateState(ctx.paths, (s) => {
			s.left[spec.key] = built.left ?? "";
		});
		copyLeft(point, built.treeCtx);
	} catch (error) {
		// The update is good; the next one may ask the person to clean the checkout.
		ctx.log(error instanceof Error ? error.message : String(error));
	}

	// Verify passed: the update stays. A Stop now from here waits out the finish below and only ends the run.
	await flushApp(spec, ctx.paths, ctx.run, ctx.log);
	await prune(ctx.paths, spec.key, ctx.settings.keepBackups);
	// Packed after Done, not before: tar of a source build's kept trees takes seconds and the row would stay busy.
	packLater(ctx.paths, spec.key, ctx.run, ctx.log);
	await pruneBuilds(spec, ctx, built);
	// Only now: until verify passed, the held copy is what a rollback renames back.
	dropHeld(spec, ctx, built.dir);
	await startPaused();
	marker.clear();

	return finish({
		result: "done",
		installed,
		detail:
			stillFailing.length > 0
				? MESSAGES.updatedTestFailedBefore(stillFailing.join(", "))
				: stopped.length === 0 && (spec.serve?.length ?? 0) > 0
					? MESSAGES.updatedWithoutRestart()
					: undefined,
		restartToApply: false,
	});
}

/** What a unit's since argv prints now, trimmed; empty for a unit with no since. */
async function sinceOf(ctx: KindCtx, s: Serve): Promise<string> {
	return s.since ? (await ctx.run(asRootArgv(s.since), { timeoutMs: 30_000 })).stdout.trim() : "";
}

/** A pid recovery never signals, whatever a marker says: init, this process or its parent. */
const mine = (pid: number) => pid <= 1 || pid === process.pid || pid === process.ppid;

export type RecoverCtx = KindCtx & {
	/** Ends a process tree. The engine passes killTree; tests pass a recorder, never a real signal. */
	kill: (pid: number, procRoot: string) => void;
	/** The pause after a kill before files are touched. Default 2 s. */
	waitMs?: number;
};

/** The units of a spec named in a marker list, in table order. */
const named = <T extends Service>(list: Array<T> | undefined, names: Array<string>) =>
	(list ?? []).filter((s) => names.includes(s.name));

/**
 * Finishes or undoes one interrupted built update from its marker, by the step it names: a kill of the recorded
 * step first (only when the pid still has the same start time, so a reused pid is never signalled), then a stop of
 * every unit that was active or runs now, even one that reads down (a crashing unit between two restarts would otherwise come up
 * on a half put-back tree), then the put-back that step needs, then every unit that was active or paused is started. Returns false when anything
 * failed; the marker is kept then, so the next recovery tries again. Every step is safe to run twice.
 */
export async function recoverTree(m: Inflight, spec: AppSpec, ctx: RecoverCtx): Promise<boolean> {
	const tree = m.tree;

	if (!tree) {
		return true;
	}

	const procRoot = ctx.procRoot ?? "/proc";

	if (
		tree.build &&
		!mine(tree.build.pid) &&
		Number(startTime(tree.build.pid, procRoot) ?? Number.NaN) === tree.build.started
	) {
		ctx.kill(tree.build.pid, procRoot);
		await Bun.sleep(ctx.waitMs ?? 2000);
	}

	const point = m.backupVersion ? pointOf(ctx.paths, spec.key, m.backupVersion) : null;

	let waits: Pick<typeof tree, "inWay" | "half"> = { inWay: undefined };

	const treeCtx: TreeCtx = {
		paths: ctx.paths,
		run: ctx.run,
		log: ctx.log,
		config: spec.keep_with_restore,
		// Only an update's marker names a tag, and an update starts in a checkout with no change of a person's.
		clean: tree.to !== undefined,
		to: tree.to,
		began: tree.began,
		cut: tree.cut,
		wasCut: () => {
			tree.cut = true;
			writeInflight(ctx.paths, m);
		},
		procRoot,
		waitsFor: (inWay, half) => {
			waits = { inWay, half: half || tree.half };
		},
	};

	let ok = true;
	const active = named(spec.serve, tree.active);

	if (tree.step !== "pause") {
		// One started since the marker was written runs from the files about to go, so it is stopped and started like the rest.
		for (const s of (spec.serve ?? []).filter((one) => !active.includes(one))) {
			// oxlint-disable-next-line no-await-in-loop -- in table order
			if (await isActive(ctx.run, s)) {
				active.push(s);
			}
		}

		active.sort((a, b) => (spec.serve ?? []).indexOf(a) - (spec.serve ?? []).indexOf(b));
	}

	if (tree.step === "pause") {
		// Nothing was changed yet; a point being written when it stopped is half a point.
		if (point) {
			rmSync(`${point}.upkeep-tmp`, { recursive: true, force: true });
		}
	} else {
		const before = new Map<string, string>();
		const inWay = point ? await inTheWayOfBack(point, treeCtx) : null;
		let stopFailed = inWay !== null;

		if (inWay) {
			waits = { inWay: inWay.path, half: tree.half };
			ctx.log(`Nothing was put back: ${inWay.why}`);
		}

		for (const s of inWay ? [] : active) {
			// oxlint-disable-next-line no-await-in-loop -- in table order
			before.set(s.name, await sinceOf(ctx, s));

			// Stopped even when it reads down: a crashing unit waiting out its restart delay would come back up on a
			// half put-back tree. It is started again below either way.
			// oxlint-disable-next-line no-await-in-loop -- in table order
			if (!(await stopService(ctx.run, s))) {
				ctx.log(`Could not stop ${s.name}, so nothing was put back.`);
				stopFailed = true;
			}
		}

		// Files are never put back under a process still running from them.
		if (stopFailed) {
			ok = false;
		} else {
			try {
				if (!point) {
					throw new Error("the marker names no restore point");
				}

				if (tree.step === "build") {
					// The half-built stage first, as in revertBuild: the copies may need its room.
					const stage = readMeta(point)?.tree?.stage;

					if (stage) {
						dropTree(
							safePath(stage, ctx.paths, { dir: spec.dir ? resolvePath(spec.dir, ctx.paths, null) : null }),
							ctx.paths,
						);
						// Its room is needed by the copies below.
						await dropsSettled();
					}

					await revertFiles(point, treeCtx);
				} else {
					await restoreTree(point, treeCtx);
				}
			} catch (error) {
				ctx.log(`Putting the files back failed: ${error instanceof Error ? error.message : String(error)}`);
				ok = false;
			}
		}

		// For the row, which names it until the next try.
		if (waits.inWay !== tree.inWay || waits.half !== tree.half) {
			writeInflight(ctx.paths, { ...m, tree: { ...tree, ...waits } });
		}

		for (const s of active) {
			// oxlint-disable-next-line no-await-in-loop -- in table order
			const started = (await startPutBack(ctx.run, s)) && (await healthy(s, ctx));
			// A start counts only when since moved: the new process still answering proves nothing.
			// oxlint-disable-next-line no-await-in-loop -- in table order
			const up = started && (!s.since || (await sinceOf(ctx, s)) !== before.get(s.name));

			if (!up) {
				ctx.log(`${s.name} did not answer after the recovery.`);
				ok = false;
			}
		}
	}

	for (const p of named(spec.pause, tree.paused).toReversed()) {
		// oxlint-disable-next-line no-await-in-loop -- in reverse order of the stops
		if (p.start && !(await startService(ctx.run, { ...p, start: p.start }))) {
			ctx.log(`Could not start ${p.name} again.`);
			ok = false;
		}
	}

	if (ok) {
		await flushApp(spec, ctx.paths, ctx.run, ctx.log);
		clearInflight(ctx.paths);
	}

	return ok;
}

/**
 * Puts a built app's restore point back by hand: sudo preflight, busy, pause, stop what runs, restoreTree, start,
 * prove it, start the paused units. Each step is on the in-flight marker first, so a kill at any point is finished
 * by recover(); a failed restore keeps the marker for the same reason. Over a failed recovery's marker for this app,
 * a restore that goes through also starts the units that marker had down; an exit before anything moved writes that
 * marker back and leaves those units to the next recover(). It takes
 * no point of the version it replaces, so this restore cannot itself be undone; the next update takes a fresh point.
 */
export async function restoreBuilt(
	spec: AppSpec,
	version: string,
	ctx: KindCtx,
): Promise<{ ok: boolean; detail?: string }> {
	const point = pointOf(ctx.paths, spec.key, version);

	if (!readMeta(point)?.tree) {
		return { ok: false, detail: MESSAGES.noRestorePoint(version) };
	}

	if (!(await sudoAllowed(spec, ctx))) {
		return { ok: false, detail: SUDO_REFUSED };
	}

	// An older point is packed: made plain first, before anything stops, so the restore itself stays renames.
	try {
		await unpackPoint(point, ctx.paths, ctx.run);
		await wholePoint(point);
	} catch (error) {
		return { ok: false, detail: error instanceof Error ? error.message : String(error) };
	}

	const busy = await busyNow(spec, ctx, false);

	if (busy) {
		return { ok: false, detail: MESSAGES.busySayNothingChanged(busy) };
	}

	const dir = spec.dir ? resolvePath(spec.dir, ctx.paths, null) : null;
	// A failed recovery's marker for this app: its units are down now, so this restore starts them, and an early exit
	// writes it back instead of clearing it.
	const kept = readInflight(ctx.paths);
	const prior = kept?.tree && kept.key === spec.key ? kept : null;

	// A git cut off in an update left files of the version it went to: without its tag they read as a person's.
	const { to, began, cut } = prior?.tree ?? {};
	const half = prior?.backupVersion === version ? prior.tree?.half : undefined;
	// Before anything stops or moves.
	const inWay = await inTheWayOfBack(point, { ...ctx, to });

	if (inWay) {
		const waits = prior?.tree && { backupVersion: version, tree: { ...prior.tree, inWay: inWay.path, half } };

		// The row reads the marker: it names what is in the way now, not what was.
		if (prior && waits && prior.backupVersion === version) {
			writeInflight(ctx.paths, { ...prior, tree: waits.tree });
		}

		return { ok: false, detail: waitNote(waits) ?? MESSAGES.couldNotRestoreFile(version, inWay.why) };
	}

	const giveBack = () => (prior ? writeInflight(ctx.paths, prior) : clearInflight(ctx.paths));
	const marker = markerOf(spec, ctx, dir ?? "");
	const paused: Array<Service> = (spec.pause ?? []).filter((p) => prior?.tree?.paused.includes(p.name));
	marker.state.paused.push(...paused.map((p) => p.name));
	Object.assign(marker.state, { to, began, half, cut });

	// Over a failed recovery's marker the files may be of two versions: "pause" would tell the next start nothing changed.
	if (prior?.tree) {
		marker.state.step = "stopping";
		marker.state.active = prior.tree.active;
	}

	marker.point(version);

	const startPaused = async () => {
		for (const p of paused.toReversed()) {
			// oxlint-disable-next-line no-await-in-loop -- in reverse order of the stops
			if (p.start && !(await startService(ctx.run, { ...p, start: p.start }))) {
				ctx.log(`Could not start ${p.name} again.`);
			}
		}
	};

	for (const p of spec.pause ?? []) {
		// oxlint-disable-next-line no-await-in-loop -- in table order
		if (paused.includes(p) || !(await isActive(ctx.run, p))) {
			continue;
		}

		marker.paused(p.name);

		// oxlint-disable-next-line no-await-in-loop -- in table order
		if (!(await stopService(ctx.run, p))) {
			// oxlint-disable-next-line no-await-in-loop -- the loop ends here
			await startPaused();
			giveBack();

			return { ok: false, detail: MESSAGES.couldNotStopUnit(p.name) };
		}

		paused.push(p);
	}

	const running: Array<Serve> = [];

	for (const s of spec.serve ?? []) {
		// oxlint-disable-next-line no-await-in-loop -- in table order
		if (await isActive(ctx.run, s)) {
			running.push(s);
		}
	}

	const toStart = (spec.serve ?? []).filter((s) => running.includes(s) || prior?.tree?.active.includes(s.name));
	marker.active(toStart.map((s) => s.name));
	marker.step("stopping");

	for (const s of running) {
		// oxlint-disable-next-line no-await-in-loop -- in table order
		if (!(await stopService(ctx.run, s))) {
			for (const r of running) {
				// oxlint-disable-next-line no-await-in-loop -- the loop ends here
				await startService(ctx.run, r);
			}

			// oxlint-disable-next-line no-await-in-loop -- the loop ends here
			await startPaused();
			giveBack();

			return { ok: false, detail: MESSAGES.couldNotStopUnit(s.name) };
		}
	}

	marker.step("placing");
	let detail: string | undefined;

	try {
		const left = dir ? await leftOf(dir, ctx.run) : null;

		await restoreTree(point, {
			clean: left !== null && builds(spec.key, left, ctx.paths),
			paths: ctx.paths,
			run: ctx.run,
			log: ctx.log,
			rename: ctx.rename,
			config: spec.keep_with_restore,
			to,
			began,
			cut,
			wasCut: marker.wasCut,
			procRoot: ctx.procRoot,
			waitsFor: marker.waitsFor,
		});
	} catch (error) {
		detail =
			marker.waiting() ?? MESSAGES.couldNotRestoreFile(version, error instanceof Error ? error.message : String(error));
	}

	marker.step("starting");

	for (const s of toStart) {
		// oxlint-disable-next-line no-await-in-loop -- in table order
		if (!((await startPutBack(ctx.run, s)) && (await healthy(s, ctx)))) {
			detail ??= MESSAGES.noAnswerAfterRestore(s.name);
		}
	}

	await startPaused();

	if (detail) {
		return { ok: false, detail };
	}

	await flushApp(spec, ctx.paths, ctx.run, ctx.log);
	marker.clear();

	return { ok: true };
}
