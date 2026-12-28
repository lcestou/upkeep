import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { copyFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { MESSAGES } from "../../shared/messages";
import type { AppSpec, DownloadCheck } from "../../shared/types";
import { flushApp, flushTree } from "../flush";
import {
	keepFile,
	listBackups,
	packLater,
	prune,
	relink,
	restoreBackup,
	sameTree,
	swapFolder,
	takeBackup,
	takePoint,
} from "../backup";
import { dropTree, mountsOf } from "../drop";
import { folderAt, folderProblem, noteBrought, OWN_MARK, ownEntries } from "../folder";
import { cannotRun, gpuMismatch } from "../preflight";
import { download, hashFile, needsSha512, signedIn, statedSize, verifyAsset } from "../download";
import type { DownloadResult } from "../download";
import { assetFor } from "../arch";
import { cachedSum } from "../checksums";
import { forgeRelease, forgeReleases, linksRelease, zsyncRelease } from "../forge";
import { isFailure, latestFromSource, pickAsset } from "../github";
import type { Asset, Failure, Release } from "../github";
import { expandHome } from "../paths";
import { probeAppImageMeta, probeCommand, probeVersion, rememberedProbe } from "../probe";
import type { ProbeResult } from "../probe";
import { asRoot, installAside, SUDO_PASSWORD, sudoNeedsPassword } from "../run";
import { isRunning } from "../running";
import { clearInflight, loadState, stampedVersion, stampInstalled, writeInflight } from "../store";
import { isNewer, isPrerelease } from "../version";
import { machineAssets } from "../assets";
import { dropUnconfigured, isPackage, lacksPackages, PACKAGE_TOOL, packageInstall, packageRecord } from "./package";
import { cuttableRun, fromRelease, probeProblem, stageClock, stopPressed, stoppedOutcome } from "./context";
import type { Checked, KindCtx, Outcome, Target } from "./context";
import { binName, installedFiles, unpackProblem } from "./files";

/**
 * Whether an install of this app keeps a restore point. A file kind copies its files; a .deb or .rpm keeps the installed
 * version's package from its release (or its links: page); a command app needs its table's restore argv; a source app keeps one
 * only with a dir or stage (one built in a fresh clone runs make install, which writes many files).
 */
export function canRestore(spec: Pick<AppSpec, "kind" | "dir" | "stage" | "restore">): boolean {
	if (spec.kind === "source") {
		return Boolean(spec.dir || spec.stage);
	}

	if (spec.kind === "command") {
		return (spec.restore?.length ?? 0) > 0;
	}

	return spec.kind === "appimage" || spec.kind === "archive" || spec.kind === "file" || isPackage(spec.kind);
}

/** The app's dest with a leading ~ expanded to the home in paths; an app with no dest gives an empty path. */
export function destOf(spec: AppSpec, ctx: Pick<KindCtx, "paths">): string {
	return expandHome(spec.dest ?? "", ctx.paths.home);
}

/**
 * What to call the copy at dest in its restore point when its version cannot be known: the program is never asked and
 * Upkeep did not write it. The file's date, as YYYY-MM-DD; null for an app that names its version, or with no file.
 */
export function undatedName(spec: AppSpec, dest: string): string | null {
	return spec.probe === false && existsSync(dest) ? statSync(dest).mtime.toISOString().slice(0, 10) : null;
}

/** Whether an archive file name is the bin's base name, where a * stands for any run of characters (a version). */
function binMatcher(bin: string): (name: string) => boolean {
	const base = basename(bin);

	if (!base.includes("*")) {
		return (n) => n === base;
	}

	const parts = base.split("*").map((p) => p.replaceAll(/[.+?^${}()|[\]\\]/g, String.raw`\$&`));
	const re = new RegExp(`^${parts.join(".*")}$`);

	return (n) => re.test(n);
}

/**
 * Reads the installed version: a command app by its check argv, else from the AppImage metadata when the table names
 * one, else by running the dest with its version args. A table with probe false never runs it: its version is the one
 * Upkeep recorded at install, while the file is still the one it wrote, and unknown otherwise. Only that table: for
 * one that asks, a program that exits with no version may be a broken install, never one to vouch for. With ctx.probed
 * (a check's), a version read before is reused while the file is the same one and the answer under a day old.
 */
export function probeInstalled(spec: AppSpec, ctx: KindCtx): Promise<ProbeResult> {
	// A command app has no dest: its own check argv is what reads its version.
	if (spec.kind === "command") {
		return probeCommand(spec.check ?? [], { run: ctx.run });
	}

	const dest = destOf(spec, ctx);

	if (spec.probe === false) {
		if (!existsSync(dest)) {
			return Promise.resolve({ state: "absent" });
		}

		const stamped = stampedVersion(ctx.paths, spec.key, dest);

		return Promise.resolve(stamped ? { version: stamped } : { state: "unknown" });
	}

	const args = spec.version_args ?? ["--version"];
	const metaPath = spec.meta_path;

	const probe = () =>
		metaPath ? probeAppImageMeta(dest, metaPath, { run: ctx.run }) : probeVersion(dest, args, { run: ctx.run });

	if (!ctx.probed) {
		return probe();
	}

	const how = JSON.stringify(metaPath ? ["meta", metaPath] : ["args", ...args]);

	return rememberedProbe(ctx.probed, spec.key, dest, how, (ctx.now?.() ?? new Date()).getTime(), probe);
}

/**
 * Whether an update of this app is put in place without ever being started: a table with probe false is taken at
 * Upkeep's own record, one with meta_path at a file inside the AppImage. A version that cannot start passes both.
 */
export function startsUntested(spec: Pick<AppSpec, "probe" | "meta_path">): boolean {
	return spec.probe === false || Boolean(spec.meta_path);
}

/** Whether an app's releases can be listed: a file kind whose table names a repo, which a pre-release pick and Install another version both need. */
export function canList(spec: Pick<AppSpec, "kind" | "repo">): boolean {
	return Boolean(spec.repo) && (["appimage", "archive", "file"].includes(spec.kind) || isPackage(spec.kind));
}

/**
 * The newest release of a list by version, pre-releases included; a release whose tag holds no version is passed over.
 * Null when none holds one. The forge's own order is by date, and a backport can be published after a newer release.
 */
export function newestOf(list: Array<Release>): Release | null {
	let best: Release | null = null;

	for (const r of list) {
		if (r.version && (!best || isNewer(best.version, r.version))) {
			best = r;
		}
	}

	return best;
}

/**
 * The newest releases of a listable app on its forge, whether or not they hold a file for this machine. Release notes
 * read this list: a release with no file for this machine still says what changed in the project.
 */
export function allReleases(spec: AppSpec, ctx: KindCtx): Promise<Array<Release> | Failure> {
	return forgeReleases(spec.repo ?? "", spec.forge, releaseOpts(ctx));
}

/**
 * The releases of an app's list a person can pick a version from: only those with a file the table's pattern for this
 * machine matches, so a file renamed years ago, or another product of a monorepo, is never offered. A table with no
 * pattern for this machine keeps none.
 */
export function fitting(list: Array<Release>, spec: AppSpec, ctx: Pick<KindCtx, "arch">): Array<Release> {
	const pattern = assetFor(spec, ctx.arch);

	return pattern === undefined ? [] : list.filter((r) => pickAsset(r, pattern) !== null);
}

/** What a release lookup needs of its caller; Add app has these without the rest of a run's context. */
type LookupCtx = Pick<KindCtx, "paths" | "token" | "fetch" | "onRate" | "api" | "arch">;

/** The options every release lookup of this app passes: its cache, token, fetch and budget callback. */
function releaseOpts(ctx: LookupCtx, tag?: string) {
	return {
		cacheDir: join(ctx.paths.cache, "github"),
		token: ctx.token,
		fetch: ctx.fetch,
		onRate: ctx.onRate,
		api: ctx.api,
		tag,
	};
}

/**
 * The release a check starts from, or with tag the release of that tag (a restore point's): the latest of repo
 * on its forge (with prerelease, the newest of its release list), else the page a "links:" latest names, else the file a "zsync:" one names, else what latest names
 * when it carries a download (a "json:" source). A latest that only gives a version has nothing to install, which is a failure here.
 */
export async function releaseOf(spec: AppSpec, ctx: LookupCtx, tag?: string): Promise<Release | Failure> {
	const opts = releaseOpts(ctx, tag);

	if (spec.prerelease && tag === undefined && canList(spec)) {
		const list = await forgeReleases(spec.repo ?? "", spec.forge, opts);

		if (isFailure(list)) {
			return list;
		}

		// Ranked by version among the releases this table can install; with none, the newest says why it cannot. A list of
		// only rolling tags (nightly, continuous) holds no version: the forge's latest release is still seen.
		return newestOf(fitting(list, spec, ctx)) ?? newestOf(list) ?? forgeRelease(spec.repo ?? "", spec.forge, opts);
	}

	if (spec.repo || !spec.latest) {
		return forgeRelease(spec.repo ?? "", spec.forge, opts);
	}

	if (spec.latest.startsWith("links:")) {
		return linksRelease(spec.latest.slice(6), assetFor(spec, ctx.arch) ?? "", opts);
	}

	if (spec.latest.startsWith("zsync:")) {
		return zsyncRelease(spec.latest.slice(6), ctx.fetch);
	}

	const r = await latestFromSource(spec.latest, opts);

	if (isFailure(r)) {
		return r;
	}

	return r.release ?? { failure: "http", detail: MESSAGES.sourceGivesNoDownload(spec.latest) };
}

/** A version or tag without the "v" in front. */
const plain = (v: string) => v.replace(/^v/, "");

/** Whether the table lists release as a bad version, by its version or its tag as written; a "v" in front never counts. */
export function isBad(spec: Pick<AppSpec, "bad_versions">, release: Pick<Release, "tag" | "version">): boolean {
	return (spec.bad_versions ?? []).some((b) => plain(b) === plain(release.tag) || plain(b) === release.version);
}

/**
 * Whether a release may be offered in place of from to someone who follows stable releases. The forge's own mark is not
 * enough: GitLab has none, and a project may forget it, so a version that reads like a pre-release counts as one, unless
 * from, which the project calls its latest, reads like one too.
 */
const stable = (r: Pick<Release, "version" | "prerelease">, from: string | null) =>
	r.prerelease !== true && (!isPrerelease(r.version ?? "") || isPrerelease(from ?? ""));

/**
 * When the table lists release as bad: the newest release of its forge's list that is not listed, holds a version and
 * (with needAsset) a file the table's pattern matches, and is a pre-release only when the table follows them; null
 * when none is, and the list's failure when it cannot be read, so no row claims a pass it never made. Undefined when
 * release is not listed. The list holds the newest
 * RELEASE_LIST releases, so a bad version far back in a busy repo has nothing older to fall back to.
 */
export async function passBad(
	spec: AppSpec,
	ctx: KindCtx,
	release: Pick<Release, "tag" | "version">,
	needAsset: boolean,
): Promise<Release | Failure | null | undefined> {
	if (!isBad(spec, release)) {
		return undefined;
	}

	ctx.log(`${release.tag} is listed in bad_versions: ${spec.bad_reason ?? ""}`);

	if (!spec.repo) {
		return null;
	}

	const list = await forgeReleases(spec.repo, spec.forge, releaseOpts(ctx));

	if (isFailure(list)) {
		return list;
	}

	const good = (needAsset ? fitting(list, spec, ctx) : list).filter(
		(r) => !isBad(spec, r) && (spec.prerelease === true || stable(r, release.version)),
	);

	return newestOf(good);
}

/**
 * When the project's latest release holds no file for this machine (a Windows-only one): the newest stable release of
 * its forge's list that does and is not listed as bad, null when none is, or the list's failure. One the project ranks
 * above its latest is left out: it did not call that one ready. Undefined when latest has its file, or names no version
 * to rank by.
 */
async function passFileless(
	spec: AppSpec,
	ctx: KindCtx,
	latest: Release,
	pattern: string,
): Promise<Release | Failure | null | undefined> {
	const { version } = latest;

	if (!version || !canList(spec) || pickAsset(latest, pattern)) {
		return undefined;
	}

	const list = await allReleases(spec, ctx);

	if (isFailure(list)) {
		return list;
	}

	return newestOf(
		fitting(list, spec, ctx).filter(
			(r) => r.version && !isNewer(version, r.version) && stable(r, version) && !isBad(spec, r),
		),
	);
}

/** The row of a check whose release list could not be read while passing a release over: offline or a problem, never fresh. */
export function listFailed(installed: string | null, f: Failure): Checked {
	return { installed, latest: null, status: "problem", detail: f.detail, offline: f.failure === "network" };
}

/**
 * Probes the installed copy and looks up the latest release. Source builds pass needAsset false. A table with no asset
 * pattern for this machine's architecture is a problem before any lookup, never another architecture's file.
 */
export async function checkRelease(spec: AppSpec, ctx: KindCtx, needAsset = true): Promise<Checked | null> {
	const dest = destOf(spec, ctx);
	const probe = await probeInstalled(spec, ctx);
	// An app the owner added before installing it is listed as ready, not left out.
	const missing = "state" in probe && probe.state === "absent" && spec.install_if_missing === true;

	if ("state" in probe && probe.state === "absent" && !missing) {
		ctx.log(`${spec.name} is not installed at ${dest}, skipped.`);

		return null;
	}

	const installed = "version" in probe ? probe.version : null;
	// A copy Upkeep did not put there, of an app it never asks: the latest is offered, and installing it records the version.
	const untracked = spec.probe === false && "state" in probe && probe.state === "unknown";
	const pattern = assetFor(spec, ctx.arch);

	// A table written on the other architecture (an apps.toml brought from another machine) names no file for this one.
	if (needAsset && pattern === undefined) {
		return {
			installed,
			latest: null,
			status: "problem",
			detail: MESSAGES.noAssetForArch(spec.name, ctx.arch ?? "x86_64"),
		};
	}

	const first = await releaseOf(spec, ctx);

	if (isFailure(first)) {
		return {
			installed,
			latest: null,
			status: "problem",
			detail: first.detail,
			offline: first.failure === "network",
		};
	}

	const passed = await passBad(spec, ctx, first, needAsset);

	if (passed && isFailure(passed)) {
		return listFailed(installed, passed);
	}

	const found = passed === undefined && needAsset ? await passFileless(spec, ctx, first, pattern ?? "") : undefined;

	if (found && isFailure(found)) {
		return listFailed(installed, found);
	}

	// With nothing newer to offer, a latest that does run on this machine has most likely renamed its file: the row keeps
	// the problem, or the app would look up to date for good while its table needs a new pattern.
	const { candidates, unopened } = machineAssets(first.assets, [], ctx.arch);
	const renamed = candidates.length > 0 || unopened;
	const older = found?.version && renamed && !isNewer(installed, found.version) ? null : found;

	const named = first.version ?? first.tag;

	const avoided =
		passed !== undefined
			? { detail: MESSAGES.badVersionPassed(named, spec.bad_reason ?? "") }
			: older
				? { detail: MESSAGES.releaseWithoutFile(named, pattern ?? "") }
				: {};

	// Nothing else to offer: the row rests where it is, saying why, and never installs the listed version.
	if (passed === null) {
		return {
			installed,
			latest: installed,
			status: installed === null ? "problem" : "fresh",
			...avoided,
			...fromRelease(first),
		};
	}

	const release = passed ?? older ?? first;
	const base = { ...fromRelease(release) };

	if (!release.version) {
		return {
			installed,
			latest: null,
			status: "problem",
			detail: MESSAGES.latestTagNotTracked(release.tag),
			...base,
		};
	}

	const latest = release.version;

	if (!("version" in probe) && !missing && !untracked) {
		if (!needAsset && probe.state === "broken") {
			return {
				installed: latest,
				latest,
				status: "ready",
				detail: MESSAGES.rebuildFixes(),
				target: { from: null, version: latest, tag: release.tag },
				...base,
			};
		}

		return { installed, latest, status: "problem", detail: probeProblem(spec.name, spec.dest ?? dest, probe), ...base };
	}

	const status = missing || untracked || isNewer(installed, latest) ? "ready" : "fresh";
	let target: Target = { from: installed, version: latest, tag: release.tag };
	let size: number | undefined;

	if (needAsset) {
		const pick = pickAsset(release, pattern ?? "");

		if (!pick) {
			return { installed, latest, status: "problem", detail: MESSAGES.noAssetMatches(String(pattern)), ...base };
		}

		if (pick.count > 1) {
			return {
				installed,
				latest,
				status: "problem",
				detail: MESSAGES.severalAssetsMatch(String(pattern), pick.names.join(", ")),
				...base,
			};
		}

		// Only for an update on offer: a release with no digest is read for its own checksum file, once per check.
		target =
			status === "ready"
				? await checkedTarget(spec, ctx, release, pick.asset, target)
				: { ...target, asset: pick.asset };

		// A fresh row is locked as well, so a check never records its file as one that could change.
		if (release.immutable) {
			target.locked = true;
		}

		// 0 is a source's "not listed" (json:, GitLab, links:): the download server is asked, and only when the row shows it.
		size = pick.asset.size || (status === "ready" ? await statedSize(pick.asset.url, ctx.fetch) : undefined);
	}

	const detail = untracked ? { detail: MESSAGES.versionNotRecorded(spec.name) } : avoided;

	return { installed, latest, status, size, target, ...detail, ...base };
}

/**
 * The install target for one release of a listable app, by its tag: what Install another version runs. The tag must
 * hold a version, and the app's asset pattern for this machine must match exactly one of its files, as a check asks.
 */
export async function versionTarget(
	spec: AppSpec,
	ctx: KindCtx,
	tag: string,
	installed: string | null,
): Promise<Target | Failure> {
	const pattern = assetFor(spec, ctx.arch);

	if (pattern === undefined) {
		return { failure: "http", detail: MESSAGES.noAssetForArch(spec.name, ctx.arch ?? "x86_64") };
	}

	const release = await releaseOf(spec, ctx, tag);

	if (isFailure(release)) {
		return release;
	}

	if (!release.version) {
		return { failure: "http", detail: MESSAGES.latestTagNotTracked(release.tag) };
	}

	const pick = pickAsset(release, pattern);

	if (!pick) {
		return { failure: "http", detail: MESSAGES.noAssetMatches(pattern) };
	}

	if (pick.count > 1) {
		return { failure: "http", detail: MESSAGES.severalAssetsMatch(pattern, pick.names.join(", ")) };
	}

	return checkedTarget(spec, ctx, release, pick.asset, { from: installed, version: release.version, tag: release.tag });
}

/**
 * target with its file, checked as an offered update is: a file with no digest carries the hash its release's own
 * checksum file lists, when one does, and a release the forge marks immutable is locked, so a changed file never holds it.
 */
async function checkedTarget(
	spec: AppSpec,
	ctx: KindCtx,
	release: Release,
	asset: Asset,
	target: Target,
): Promise<Target> {
	const sum = asset.digest
		? null
		: await cachedSum(sumCache(ctx, spec.key), release, asset, ctx.fetch, {
				token: ctx.token,
				cancel: ctx.cancel,
				now: (ctx.now?.() ?? new Date()).getTime(),
			});

	const out: Target = { ...target, asset: sum ? { ...asset, sum } : asset };

	if (release.immutable) {
		out.locked = true;
	}

	return out;
}

/** Depth-first search under dir for a file whose name matches; null when none, and the first match in directory order wins. */
function findFile(dir: string, matches: (name: string) => boolean): string | null {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, e.name);

		if (e.isFile() && matches(e.name)) {
			return p;
		}

		if (e.isDirectory()) {
			const found = findFile(p, matches);

			if (found) {
				return found;
			}
		}
	}

	return null;
}

/** Whether folder is free for key's install: not there yet, or made by Upkeep for that same app. */
function folderFree(folder: string, key: string): boolean {
	if (!existsSync(folder)) {
		return true;
	}

	try {
		return readFileSync(join(folder, OWN_MARK), "utf8").trim() === key;
	} catch {
		return false;
	}
}

/**
 * Where a bin is in an unpacked archive: at its path from the archive's root when a regular file is there, else the
 * first file with its base name anywhere below. A top folder can share the program's name (btop/bin/btop), which is
 * why only a file at the direct path counts. A link counts only when it stays in the archive.
 * Null when the archive has none.
 */
function binSource(extract: string, bin: string): string | null {
	const direct = join(extract, bin);
	const inside = resolved(direct).startsWith(`${resolved(extract)}/`);

	return inside && existsSync(direct) && statSync(direct).isFile() ? direct : findFile(extract, binMatcher(bin));
}

/** A test for a bin path: whether dir holds it as a regular file. */
const holds = (dir: string) => (b: string) => existsSync(join(dir, b)) && statSync(join(dir, b)).isFile();

/** What of an unpacked archive becomes a folder app's folder: its one top folder when the bins are in there, else all of it. */
function folderTop(bins: Array<string>, extract: string): string {
	const entries = readdirSync(extract);
	const only = entries.length === 1 ? join(extract, entries[0] ?? "") : "";

	return bins.every((b) => inFolder(extract, b)) || !only || !lstatSync(only).isDirectory() ? extract : only;
}

/**
 * The entries of a folder app's folder that no installed release brought and the new one brings too, with other bytes. The
 * same bytes are in nobody's way.
 */
async function entriesInTheWay(folder: string, top: string): Promise<Array<string>> {
	const at = folderAt(folder);
	const names = new Set(readdirSync(top));
	const differ: Array<string> = [];

	for (const n of ownEntries(at).sure.filter((name) => names.has(name))) {
		// oxlint-disable-next-line no-await-in-loop -- one tree at a time
		if (!(await sameTree(join(at, n), join(top, n)))) {
			differ.push(n);
		}
	}

	return differ;
}

/**
 * Whether the app updated itself since Upkeep installed it: its program is another file than the one put there, and it
 * names another version. Then files no release brought are most likely the app's own.
 */
function updatedItself(spec: AppSpec, dest: string, from: string | null, ctx: KindCtx): boolean {
	const was = loadState(ctx.paths).installed[spec.key]?.version;

	return was !== undefined && from !== null && was !== from && stampedVersion(ctx.paths, spec.key, dest) === null;
}

/**
 * A folder app: what the archive holds becomes the table's folder, swapped in by rename, and each bin, a path inside
 * it, is linked from dest's directory under its base name. The bins are looked for at the archive's root, then inside
 * its one top folder (kitty-0.44.0/bin/kitty), so an archive holding only bin/ keeps it. A bin missing from the archive
 * is returned before anything moves; null when all is in place. A top entry or a mark that is a link in the archive is
 * not followed, since Upkeep writes there.
 */
async function placeFolder(spec: AppSpec, dest: string, extract: string, ctx: KindCtx): Promise<string | null> {
	const bins = spec.bins ?? [];
	const top = folderTop(bins, extract);
	const found = bins.map((b) => inFolder(top, b));
	const absent = bins.find((_, i) => !found[i]);

	if (absent) {
		return basename(absent);
	}

	const folder = expandHome(spec.folder ?? "", ctx.paths.home);
	rmSync(join(top, OWN_MARK), { recursive: true, force: true });
	writeFileSync(join(top, OWN_MARK), `${spec.key}\n`);
	noteBrought(top);
	await swapFolder(top, folder, ctx.paths, { log: ctx.log, run: ctx.run });
	mkdirSync(dirname(dest), { recursive: true });

	try {
		for (const [i, b] of bins.entries()) {
			const link = join(dirname(dest), binName(b, dest));
			// oxlint-disable-next-line no-await-in-loop -- links go in one at a time so a failure stops the rest
			await keepFile(ctx.paths, spec.key, link, ctx.log);
			relink(join(folder, found[i] ?? b), link);
		}
	} catch (error) {
		ctx.log(`Linking into ${dirname(dest)}: ${error instanceof Error ? error.message : String(error)}`);

		return basename(bins[0] ?? dest);
	}

	ctx.log(`Unpacked into ${folder}, linked ${bins.map((b) => binName(b, dest)).join(", ")}`);

	return null;
}

/**
 * A bin's path inside dir as a regular file, a * in its base name standing for a version; null when it is not there. A
 * link counts only when it stays in dir, which is all that is installed.
 */
function inFolder(dir: string, bin: string): string | null {
	const under = join(dir, dirname(bin));
	let hit: string | null = join(dir, bin);

	if (basename(bin).includes("*")) {
		hit = existsSync(under) ? findFile(under, binMatcher(bin)) : null;
	} else if (!holds(dir)(bin)) {
		hit = null;
	}

	return hit && resolved(hit).startsWith(`${resolved(dir)}/`) ? hit.slice(dir.length + 1) : null;
}

/**
 * Where a release app's file is downloaded, at its turn or ahead of it. The run's dl folder is emptied when a run
 * starts. Only the last part of the name counts: a publisher's file name can hold a path that leads out of the folder.
 */
export function dlPath(paths: KindCtx["paths"], key: string, name: string): string {
	return join(paths.cache, "dl", `${key}-${basename(name)}`);
}

/** Where the answer of a release app's checksum files is kept between checks. */
function sumCache(ctx: Pick<KindCtx, "paths">, key: string): string {
	return join(ctx.paths.cache, "sums", `${key}.json`);
}

/**
 * verifyAsset for the target's file. A mismatch against a hash from the release's checksum file reads that file again
 * once, past the cache: a maintainer who re-uploaded the file and its checksum under the same tag is checked against
 * the new line, and the next check sees the changed hash. A checksum file that still disagrees fails as before.
 */
async function verified(
	spec: AppSpec,
	target: Target,
	got: DownloadResult,
	file: string,
	ctx: KindCtx,
): Promise<DownloadCheck> {
	const asset = target.asset;

	if (!asset) {
		throw new Error(MESSAGES.noReleaseAssetFor(spec.name));
	}

	try {
		return verifyAsset(got, asset);
	} catch (error) {
		if (!asset.sum || asset.digest) {
			throw error;
		}

		const release = await releaseOf(spec, ctx, target.tag);

		if (isFailure(release)) {
			throw error;
		}

		const now = (ctx.now?.() ?? new Date()).getTime();
		const opts = { token: ctx.token, cancel: ctx.cancel, now, fresh: true };
		const sum = await cachedSum(sumCache(ctx, spec.key), release, asset, ctx.fetch, opts);

		if (!sum || (sum.algo === asset.sum.algo && sum.hex === asset.sum.hex)) {
			throw error;
		}

		ctx.log(`${sum.file} changed since the check; checking the download against it again`);
		const again = needsSha512({ sum }) && !got.sha512 ? await hashFile(file, true) : got;

		return verifyAsset(again, { ...asset, sum });
	}
}

/** The log's English for how a download was checked. */
const CHECK_LOG = {
	digest: () => "matches the forge's SHA-256 record",
	sums: (a) => `matches ${a.sum?.file ?? "the release's checksum file"}`,
	size: () => "size only, the release lists no checksum",
	none: () => "not checked, the release lists no size or checksum",
} satisfies Record<DownloadCheck, (asset: NonNullable<Target["asset"]>) => string>;

/** A stage of an install that failed with a message fit to show the person; anything else thrown is unexpected and rethrown. */
class StepError extends Error {}

/**
 * The first program a first install would replace that it did not make, or null. No version is known then, so no restore
 * point holds it. Not counted: a folder app's folder and links into it, and a file that is the release's own, from a
 * first install that was cut off. Only with nothing at dest: a program there is the app itself, being replaced on purpose.
 */
function programThere(spec: AppSpec, dest: string, extract: string, home: string): string | null {
	if (spec.kind !== "archive" || existsSync(dest)) {
		return null;
	}

	const folder = spec.folder ? `${resolved(expandHome(spec.folder, home))}/` : null;

	for (const bin of spec.bins ?? []) {
		const to = join(dirname(dest), binName(bin, dest));
		const src = binSource(extract, bin);

		if (existsSync(to) && !(folder ? resolved(to).startsWith(folder) : src && sameFile(src, to))) {
			return to;
		}
	}

	return null;
}

/** Whether Upkeep installed this app before, so what lies beside a missing dest is its own older file, not a person's. */
function hadBefore(spec: AppSpec, ctx: KindCtx): boolean {
	return Boolean(loadState(ctx.paths).installed[spec.key]) || listBackups(ctx.paths, spec.key).length > 0;
}

/** Whether two files hold the same bytes; one that cannot be read, or a folder, is not the same. */
function sameFile(a: string, b: string): boolean {
	try {
		return statSync(a).size === statSync(b).size && readFileSync(a).equals(readFileSync(b));
	} catch {
		return false;
	}
}

/** The real path of p, or p unchanged when it does not exist yet. */
function resolved(p: string): string {
	try {
		return realpathSync(p);
	} catch {
		return p;
	}
}

/** Lets the owner read, write and enter dir and every folder in it. Links are not followed, and files keep their mode. */
function openFolders(dir: string): void {
	chmodSync(dir, statSync(dir).mode | 0o700);

	for (const e of readdirSync(dir, { withFileTypes: true })) {
		if (e.isDirectory()) {
			openFolders(join(dir, e.name));
		}
	}
}

/** Downloads, backs up, installs and verifies one appimage, archive, file, deb or rpm app. */
export async function installRelease(spec: AppSpec, target: Target, ctx: KindCtx): Promise<Outcome> {
	const asset = target.asset;

	if (!asset) {
		throw new Error(MESSAGES.noReleaseAssetFor(spec.name));
	}

	// A symlinked dest is updated through the link, never replaced by a regular file. A folder app's dest is its own link.
	const dest = spec.folder ? destOf(spec, ctx) : resolved(destOf(spec, ctx));
	const clock = stageClock(ctx);
	const dl = dlPath(ctx.paths, spec.key, asset.name);
	const extract = join(ctx.paths.cache, "dl", `${spec.key}-x`);
	const restorable = canRestore(spec);
	const bins = spec.kind === "archive" ? (spec.bins ?? []) : [];
	const targets = installedFiles(spec, dest, ctx.paths.home);
	let backupVersion: string | null = null;
	// Set once the first change on disk is near: from here Stop now puts the restore point back instead.
	let changing = false;
	// Set once a file may have been replaced: from here an unexpected error puts the restore point back too.
	let placed = false;
	// A bin this run added has no restore point, so a failure or Stop now takes it out again.
	const added: Array<string> = [];
	// A file fetched ahead records its real download time, so the next run's stem keeps the download's width.
	let earlyMs: number | undefined;
	let checked: DownloadCheck | undefined;

	// What the row says once done when entries of the old folder had to make way.
	let kept: string | undefined;

	// A put-back that failed: the marker stays, since the programs may be of two versions.
	let stuck = false;

	/** Puts a point back, and remembers when that did not work or never answered. */
	const goBack: GoBack = async (version, config) => {
		stuck = true;
		const r = await restoreBackup(ctx.paths, spec, version, ctx.run, config, ctx.log);
		stuck = !r.ok;

		return r;
	};

	const finish = (o: Omit<Outcome, "stages">): Outcome => {
		const stages = clock.stop();
		// A put-back copy of unknown version is still one: the date its point is named after is no version.
		const installed = target.from === null && o.installed === backupVersion ? null : o.installed;

		return { ...o, installed, checked, stages: earlyMs === undefined ? stages : { ...stages, download: earlyMs } };
	};

	/** Writes the marker with every program in it: whoever finds it compares them all. */
	const markAll = () => writeInflight(ctx.paths, { key: spec.key, dest, backupVersion, files: targets });

	/** markAll before programs go back one by one, for a marker that names dest alone. A disk that takes no marker stops no put-back. */
	const markAgain = () => {
		if (targets.length < 2) {
			return;
		}

		try {
			markAll();
		} catch (error) {
			ctx.log(`Could not note the put-back: ${error instanceof Error ? error.message : String(error)}`);
		}
	};

	// Before any download or restore point: a link that leads nowhere, or a disk in the folder, which the swap would take
	// along and the restore point would copy.
	const locked = spec.folder ? folderProblem(expandHome(spec.folder, ctx.paths.home), mountsOf(ctx.procRoot)) : null;

	if (locked) {
		return finish({ result: "failed", installed: target.from, detail: locked, restartToApply: false });
	}

	// Nor is a folder Upkeep did not make ever copied, renamed or replaced.
	if (spec.folder && !folderFree(expandHome(spec.folder, ctx.paths.home), spec.key)) {
		return finish({
			result: "failed",
			installed: target.from,
			detail: MESSAGES.folderNotOurs(expandHome(spec.folder, ctx.paths.home)),
			restartToApply: false,
		});
	}

	// A build for a GPU runtime this machine lacks is known from its file name, before a download that may run to GBs.
	const wrongGpu = gpuMismatch({ name: spec.name, version: target.version }, ctx, { name: asset.name });

	if (wrongGpu) {
		return finish({ result: "failed", installed: target.from, detail: wrongGpu, restartToApply: false });
	}

	try {
		clock.start("download", 0);

		const onProgress = (received: number, total: number | null) => {
			const size = total ?? (asset.size || null);
			ctx.stage("download", size ? Math.min(100, Math.round((received / size) * 100)) : null);
		};

		// A file fetched ahead of the turn was read back and checked just now; without one, the turn downloads it.
		const early = await ctx.early?.(onProgress);

		if (early) {
			earlyMs = early.ms;
			ctx.stage("download", 100);
		} else {
			ctx.log(`Downloading ${asset.name}`);
		}

		// A check during the run can give the asset a sha512 sum its early download was not hashed for.
		const got =
			early && needsSha512(asset) && !early.sha512
				? await hashFile(dl, true)
				: (early ??
					(await download(asset.url, dl, {
						fetch: ctx.fetch,
						onProgress,
						stallMs: ctx.stallMs,
						retryMs: ctx.retryMs,
						signedIn: signedIn(asset, ctx.token),
						sha512: needsSha512(asset),
						signal: ctx.cancel,
					})));

		checked = await verified(spec, target, got, dl, ctx);
		ctx.log(`Downloaded ${got.bytes} bytes, sha256 ${got.sha256}, ${CHECK_LOG[checked](asset)}`);

		// An archive is unpacked before the restore point, so its programs are read before anything changes.
		if (spec.kind === "archive") {
			dropTree(extract, ctx.paths);
			mkdirSync(extract, { recursive: true });

			const unpack = asset.name.endsWith(".zip")
				? ["unzip", "-q", dl, "-d", extract]
				: // GNU tar tells gzip, xz, bzip2 and zstd apart on its own when it reads a file.
					["tar", "xf", dl, "-C", extract];

			const x = await ctx.run(unpack, { timeoutMs: 300_000, cuttable: true });

			// Only the cache folder holds anything new yet.
			if (stopPressed(ctx)) {
				return finish(stoppedOutcome(target.from));
			}

			if (x.code !== 0) {
				throw new StepError(unpackProblem(asset.name, x, unpack[0] ?? "tar"));
			}

			// An archive can hold folders its owner may not write, which could then be neither moved nor deleted.
			openFolders(extract);
		}

		const programs = isPackage(spec.kind)
			? []
			: spec.kind === "archive"
				? bins.flatMap((b) => binSource(extract, b) ?? [])
				: [dl];

		const refused = await cannotRun(programs, { name: spec.name, version: target.version }, ctx);

		if (refused) {
			return finish({ result: "failed", installed: target.from, detail: refused, restartToApply: false });
		}

		const other =
			target.from === null && !hadBefore(spec, ctx) ? programThere(spec, dest, extract, ctx.paths.home) : null;

		if (other) {
			const detail = MESSAGES.programInTheWay(other);

			return finish({ result: "failed", installed: null, detail, restartToApply: false });
		}

		if (spec.folder) {
			const folder = expandHome(spec.folder, ctx.paths.home);
			const [mine, ...more] = await entriesInTheWay(folder, folderTop(bins, extract));

			if (mine && !updatedItself(spec, dest, target.from, ctx)) {
				const detail = MESSAGES.entryInNewVersion(folder, mine);

				return finish({ result: "failed", installed: target.from, detail, restartToApply: false });
			}

			// The app's own new files must not stop every later update: the swap keeps each beside the release's.
			if (mine) {
				kept = MESSAGES.entriesKeptBeside([mine, ...more].join(", "), folder);
			}
		}

		if (restorable && isPackage(spec.kind) && target.from) {
			clock.start("backup");
			const old = await oldPackage(spec, target, ctx);

			if ("problem" in old) {
				ctx.log(stopPressed(ctx) ? "Stopped before the restore point was taken." : `No restore point: ${old.problem}`);
			} else {
				await takePoint(
					ctx.paths,
					spec,
					target.from,
					{ package: spec.kind, file: old.file },
					(ctx.now?.() ?? new Date()).toISOString(),
					ctx.log,
					ctx.run,
				);
				rmSync(dirname(old.file), { recursive: true, force: true });
				backupVersion = target.from;
				ctx.log(`Restore point ${target.from} taken`);
			}
		} else if (restorable) {
			clock.start("backup");
			const existing = targets.filter((f) => existsSync(f));

			const from = target.from ?? undatedName(spec, dest);

			if (existing.length > 0 && from) {
				const at = (ctx.now?.() ?? new Date()).toISOString();
				await takeBackup(ctx.paths, spec, from, existing, at, ctx.log, target.from === null, ctx.run);
				backupVersion = from;
				ctx.log(`Restore point ${from} taken`);
			}
		}

		if (stopPressed(ctx)) {
			return finish(stoppedOutcome(target.from));
		}

		const existed = new Set(targets.filter((f) => existsSync(f)));
		const running = isRunning({ ...spec, dest: resolved(dest) }, ctx.procRoot);
		changing = true;
		markAll();
		clock.start("install");

		if (spec.kind === "appimage" || spec.kind === "file") {
			const had = existsSync(dest) ? statSync(dest).mode & 0o777 : 0o755;
			// A browser saves an AppImage without the execute bit: whoever may read the new one may also start it.
			const mode = had | ((had & 0o444) >> 2);

			if (spec.sudo) {
				const r = await installAside(ctx.run, dl, dest, mode.toString(8), true);

				if (sudoNeedsPassword(r)) {
					return finish({ result: "failed", installed: target.from, detail: SUDO_PASSWORD, restartToApply: false });
				}

				if (r.code !== 0) {
					throw new StepError(MESSAGES.couldNotInstallFile(basename(dest)));
				}

				placed = true;
			} else {
				mkdirSync(dirname(dest), { recursive: true });
				const next = `${dest}.upkeep-new`;

				// The download is on the disk already: moved, not copied, it needs no second write and no flush.
				try {
					renameSync(dl, next);
				} catch {
					await copyFile(dl, next);
					await flushTree(next);
				}

				chmodSync(next, mode);
				// Rename keeps the old inode alive for a process that has it open.
				renameSync(next, dest);
				placed = true;
			}
		} else if (spec.kind === "archive") {
			if (!spec.sudo) {
				mkdirSync(dirname(dest), { recursive: true });
			}

			placed = true;

			if (spec.folder) {
				// A failure after the swap (a link that cannot be made) is put back like a missing bin.
				let missing: string | null;

				try {
					missing = await placeFolder(spec, dest, extract, ctx);
				} catch (error) {
					ctx.log(`Placing the folder: ${error instanceof Error ? error.message : String(error)}`);
					missing = basename(spec.folder ?? dest);
				}

				if (missing) {
					const back = backupVersion ? await goBack(backupVersion) : null;

					const detail = back?.ok
						? MESSAGES.couldNotInstallRestored(missing, String(backupVersion))
						: back
							? MESSAGES.couldNotInstallRestoreFailed(missing, back.detail ?? "")
							: MESSAGES.couldNotInstallNoPoint(missing);

					return finish({ result: "failed", installed: target.from, detail, restartToApply: false });
				}
			}

			for (const bin of spec.folder ? [] : bins) {
				if (stopPressed(ctx)) {
					// oxlint-disable-next-line no-await-in-loop -- the loop ends here
					return finish(await putBack(spec, ctx, goBack, backupVersion, added));
				}

				const name = binName(bin, dest);
				const to = join(dirname(dest), name);
				const src = binSource(extract, bin);
				let failed = src === null;
				let sudoFail = false;

				if (src) {
					// oxlint-disable-next-line no-await-in-loop -- bins go in one at a time so a failure stops the rest
					const r = await installAside(ctx.run, src, to, "755", spec.sudo);
					sudoFail = sudoNeedsPassword(r);
					failed = r.code !== 0 || !existsSync(to) || statSync(src).size !== statSync(to).size;

					if (r.code !== 0) {
						ctx.log(`install ${name}: ${(r.stderr || r.stdout).trim()}`);
					}
				}

				if (failed) {
					// oxlint-disable-next-line no-await-in-loop -- the loop ends here
					await Promise.all(added.map((f) => ctx.run(asRoot(["rm", "-f", f], spec.sudo), { timeoutMs: 60_000 })));
					// oxlint-disable-next-line no-await-in-loop -- the loop ends here
					const back = backupVersion ? await goBack(backupVersion) : null;

					const detail = sudoFail
						? SUDO_PASSWORD
						: back?.ok
							? MESSAGES.couldNotInstallRestored(name, String(backupVersion))
							: back
								? MESSAGES.couldNotInstallRestoreFailed(name, back.detail ?? "")
								: MESSAGES.couldNotInstallNoPoint(name);

					return finish({ result: "failed", installed: target.from, detail, restartToApply: false });
				}

				if (!existed.has(to)) {
					added.push(to);
				}

				ctx.log(`Installed ${name} to ${to}`);
			}
		} else if (isPackage(spec.kind)) {
			const tool = PACKAGE_TOOL[spec.kind];

			// Before the old version is touched, restore point or not: Upkeep killed between a dpkg that fails and the old
			// package going back in leaves this one half set up, and apt then refuses every other install.
			if (spec.kind === "deb" && (await lacksPackages(ctx.run, dl, ctx.log))) {
				throw new StepError(MESSAGES.packageSeeLog(tool, asset.name));
			}

			const before = await packageRecord(ctx.run, spec.kind, dl);
			placed = true;

			const r = await ctx.run(asRoot(packageInstall(spec.kind, dl), true), {
				timeoutMs: 600_000,
				onLine: (l) => ctx.log(l),
			});

			if (sudoNeedsPassword(r)) {
				return finish({ result: "failed", installed: target.from, detail: SUDO_PASSWORD, restartToApply: false });
			}

			if (r.code !== 0) {
				// The tool can leave the new package half unpacked, so the point goes back in.
				const back = backupVersion ? await goBack(backupVersion) : null;

				if (back?.ok && stopPressed(ctx)) {
					return finish(stoppedOutcome(backupVersion));
				}

				if (back?.ok) {
					return finish({
						result: "rolled_back",
						installed: backupVersion,
						detail: MESSAGES.packageRestored(tool, asset.name, String(backupVersion)),
						restartToApply: false,
					});
				}

				if (!back) {
					if (spec.kind === "deb") {
						await dropUnconfigured(ctx.run, dl, ctx.log);
					}

					throw new StepError(MESSAGES.packageSeeLog(tool, asset.name));
				}

				ctx.log(`Restore failed: ${back.detail ?? ""}`);

				// Refused both times before anything changed (apt or dnf at work holds the lock): the old version is whole.
				if (before && !r.timedOut && before === (await packageRecord(ctx.run, spec.kind, dl))) {
					ctx.log(`Nothing was changed: ${String(backupVersion)} is still installed.`);
					stuck = false;

					throw new StepError(MESSAGES.packageSeeLog(tool, asset.name));
				}

				return finish({
					result: "failed",
					installed: await installedNow(spec, ctx),
					detail: MESSAGES.packagePutBackFailed(tool, asset.name, String(backupVersion)),
					restartToApply: false,
				});
			}
		}

		// A step Stop now could not cut (dpkg, a root install) was waited out: what it changed goes back now.
		if (stopPressed(ctx)) {
			return finish(await putBack(spec, ctx, goBack, backupVersion, added));
		}

		// Every program is in: a crash from here on leaves the new version whole, so the marker names no list to compare.
		if (targets.length > 1) {
			try {
				writeInflight(ctx.paths, { key: spec.key, dest, backupVersion, files: [dest] });
			} catch {
				// A full disk: the marker already there puts the old version back after a crash, which is safe too.
			}
		}

		clock.start("verify");
		// Before the probe, so a table with probe false reads back the version just installed.
		stampInstalled(ctx.paths, spec.key, dest, target.version);

		// A program never run is the version just put there, whether or not the record above could be written.
		const after: ProbeResult =
			spec.probe === false && existsSync(dest)
				? { version: target.version }
				: await probeInstalled(spec, { ...ctx, run: cuttableRun(ctx) });

		if (stopPressed(ctx)) {
			markAgain();

			return finish(await putBack(spec, ctx, goBack, backupVersion, added, true));
		}

		if ("version" in after && after.version === target.from && target.from !== target.version) {
			return finish({
				result: "failed",
				installed: after.version,
				detail: MESSAGES.stillAtAfterUpdate(after.version),
				restartToApply: false,
			});
		}

		if ("version" in after) {
			await prune(ctx.paths, spec.key, ctx.settings.keepBackups);
			// Packed after Done, not before: tar of a big folder app takes seconds and the row would stay busy.
			packLater(ctx.paths, spec.key, ctx.run, ctx.log);
			const detail = after.version !== target.version ? MESSAGES.reportsVersion(after.version) : kept;

			return finish({ result: "done", installed: after.version, detail, restartToApply: running });
		}

		ctx.log(`Probe after install: ${after.state}${after.detail ? ` ${after.detail}` : ""}`);

		markAgain();

		return finish(await rollBack(spec, ctx, goBack, backupVersion, target));
	} catch (error) {
		// A download Stop now aborted throws; nothing outside the cache had changed.
		if (stopPressed(ctx) && !changing) {
			return finish(stoppedOutcome(target.from));
		}

		if (!(error instanceof StepError)) {
			if (!placed) {
				throw error;
			}

			ctx.log(`Install: ${error instanceof Error ? error.message : String(error)}`);

			markAgain();

			return finish(await undoThrown(spec, ctx, goBack, backupVersion, added, basename(dest)));
		}

		return finish({ result: "failed", installed: target.from, detail: error.message, restartToApply: false });
	} finally {
		// A thrown error is not a crash: the marker is only for a run that never got here, or one that could not go back.
		if (stuck) {
			markAgain();
		} else {
			if (placed) {
				await flushApp(spec, ctx.paths, ctx.run, ctx.log);
			}

			clearInflight(ctx.paths);
		}

		rmSync(dl, { force: true });
		dropTree(extract, ctx.paths);
		rmSync(`${dest}.upkeep-new`, { force: true });
	}
}

/**
 * The installed version's package, from the release whose tag is the new one's with the installed version in its place
 * ("v1.5.3" for 1.5.3 gives "v1.5.1" for 1.5.1), matched with the app's own asset pattern and checked like any
 * download. A tag that does not hold the version, a missing release or no matching asset is a problem, never a throw.
 */
async function oldPackage(
	spec: AppSpec,
	target: Target,
	ctx: KindCtx,
): Promise<{ file: string } | { problem: string }> {
	const from = target.from ?? "";

	if (!target.tag.includes(target.version)) {
		return { problem: `${target.tag} does not name its version.` };
	}

	const tag = target.tag.replace(target.version, from);
	const release = await releaseOf(spec, ctx, tag);

	if (isFailure(release)) {
		return { problem: `${tag}: ${release.detail}` };
	}

	const pattern = assetFor(spec, ctx.arch);

	// An empty pattern would match every asset of the release.
	if (pattern === undefined) {
		return { problem: `${spec.key} has no asset pattern for ${ctx.arch}.` };
	}

	const picked = pickAsset(release, pattern);

	if (!picked) {
		return { problem: `the ${tag} release has no package matching ${pattern}.` };
	}

	if (picked.count > 1) {
		return { problem: `more than one ${tag} asset matches ${pattern}.` };
	}

	// A folder of its own, so the point keeps the package under the name it was released with.
	const file = join(ctx.paths.cache, "dl", `${spec.key}-old`, basename(picked.asset.name));

	try {
		verifyAsset(
			await download(picked.asset.url, file, {
				fetch: ctx.fetch,
				stallMs: ctx.stallMs,
				retryMs: ctx.retryMs,
				signedIn: signedIn(picked.asset, ctx.token),
				signal: ctx.cancel,
			}),
			picked.asset,
		);
	} catch (error) {
		rmSync(file, { force: true });

		return {
			problem: `could not download ${picked.asset.name}: ${error instanceof Error ? error.message : String(error)}`,
		};
	}

	return { file };
}

/** Puts the point of a version back, and the settings config names; the install notes when it fails. */
type GoBack = (version: string, config?: Array<string>) => ReturnType<typeof restoreBackup>;

/** The version a probe reads now, or null when it reads none; for a row after a putting-back that failed. */
async function installedNow(spec: AppSpec, ctx: KindCtx): Promise<string | null> {
	const p = await probeInstalled(spec, ctx);

	return "version" in p ? p.version : null;
}

/**
 * Stop now after the install changed things: the bins this run added go, and the point this run took goes back. With
 * no point (a first install, a kind without one) the new copy stays, and the row says what a probe reads now. ran:
 * the probe ran the new copy, which may have rewritten its settings, so they go back too; before it they are as saved.
 */
async function putBack(
	spec: AppSpec,
	ctx: KindCtx,
	goBack: GoBack,
	backupVersion: string | null,
	added: Array<string>,
	ran = false,
): Promise<Omit<Outcome, "stages">> {
	await Promise.all(added.map((f) => ctx.run(asRoot(["rm", "-f", f], spec.sudo), { timeoutMs: 60_000 })));

	if (backupVersion && canRestore(spec)) {
		const r = await goBack(backupVersion, ran ? spec.keep_with_restore : undefined);

		if (r.ok) {
			return stoppedOutcome(backupVersion);
		}

		ctx.log(`Restore failed: ${r.detail ?? ""}`);

		return { result: "failed", installed: await installedNow(spec, ctx), detail: r.detail, restartToApply: false };
	}

	const now = await installedNow(spec, ctx);

	return {
		result: "stopped",
		installed: now,
		detail: now ? MESSAGES.stoppedStillAt(spec.name, now) : undefined,
		restartToApply: false,
	};
}

/**
 * An unexpected error (a full disk) after files were replaced, before the new copy was seen to start: the point goes
 * back, as after a step that failed. The same fault can stop the put-back as well, and the row then says so.
 */
async function undoThrown(
	spec: AppSpec,
	ctx: KindCtx,
	goBack: GoBack,
	backupVersion: string | null,
	added: Array<string>,
	name: string,
): Promise<Omit<Outcome, "stages">> {
	const o = { result: "failed", restartToApply: false } as const;

	try {
		await Promise.all(added.map((f) => ctx.run(asRoot(["rm", "-f", f], spec.sudo), { timeoutMs: 60_000 })));

		const back = backupVersion ? await goBack(backupVersion, spec.keep_with_restore) : null;

		if (back?.ok) {
			return { ...o, installed: backupVersion, detail: MESSAGES.couldNotInstallRestored(name, String(backupVersion)) };
		}

		const detail = back
			? MESSAGES.couldNotInstallRestoreFailed(name, back.detail ?? "")
			: MESSAGES.couldNotInstallNoPoint(name);

		return { ...o, installed: await installedNow(spec, ctx), detail };
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);

		return { ...o, installed: null, detail: MESSAGES.couldNotInstallRestoreFailed(name, why) };
	}
}

/** The new copy would not start: put the restore point back when there is one. */
async function rollBack(
	spec: AppSpec,
	ctx: KindCtx,
	goBack: GoBack,
	backupVersion: string | null,
	target: Target,
): Promise<Omit<Outcome, "stages">> {
	// Only the point this run took: an older one may be another version or another dest.
	const point = backupVersion;

	if (point && canRestore(spec)) {
		// The probe ran the new copy, which may have rewritten its settings: they go back too.
		const r = await goBack(point, spec.keep_with_restore);

		if (r.ok) {
			return {
				result: "rolled_back",
				installed: point,
				detail: MESSAGES.wouldNotStartRestored(point),
				restartToApply: false,
			};
		}

		ctx.log(`Restore failed: ${r.detail ?? ""}`);

		return {
			result: "failed",
			// The disk may hold the new copy, the old one or neither: the row shows what a probe finds.
			installed: await installedNow(spec, ctx),
			detail: MESSAGES.wouldNotStartPutBackFailed(point),
			restartToApply: false,
		};
	}

	return {
		result: "failed",
		installed: target.from,
		detail: canRestore(spec) ? MESSAGES.wouldNotStartNoPointTaken() : MESSAGES.wouldNotStartNoPointKind(),
		restartToApply: false,
	};
}
