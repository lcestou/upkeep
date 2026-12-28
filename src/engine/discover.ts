import {
	accessSync,
	constants,
	existsSync,
	lstatSync,
	realpathSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { MESSAGES } from "../shared/messages";
import type { AppKind, AppSpec, Suggestion } from "../shared/types";
import { assetField, assetFor } from "./arch";
import type { Arch } from "./arch";
import { download, signedIn, verifyAsset } from "./download";
import { draftFor } from "./draft";
import { forgeOf, forgeRelease, hostKind, hostOf, zsyncRelease } from "./forge";
import type { ForgeKind } from "./forge";
import { isFailure, parseRepoSearch, pickAsset, repoText, rootNames } from "./github";
import type { Asset, FetchLike, Release, RepoHit } from "./github";
import { isPackage, PACKAGE_TOOL, readOnlyUsr } from "./kinds/package";
import type { PackageKind } from "./kinds/package";
import { forArch, machineAssets, saysMachine } from "./assets";
import type { Candidate } from "./assets";
import { dlPath, releaseOf } from "./kinds/release";
import { installedFiles, unpackProblem } from "./kinds/files";
import { head, isAppImage, isElf } from "./magic";
import { listTools, toolSpec, toolKey } from "./managers";
import { isRecord, keyFrom, parseManifest } from "./manifest";
import { entryOwners, mainValue, realOf } from "./menu";
import { expandHome, tilde } from "./paths";
import type { Paths } from "./paths";
import { builtElsewhere, cannotRun } from "./preflight";
import { probeVersion } from "./probe";
import { loadState } from "./store";
import { aptRepoHas, copiesOf, readCopies } from "./extras/system";
import type { SystemCopies } from "./extras/system";
import type { Run } from "./run";

export type DiscoverCtx = {
	paths: Paths;
	run: Run;
	fetch: FetchLike;
	token: string | null;
	/** The apps already in the list. */
	specs: Array<AppSpec>;
	/** Tested tables, looked up by name, key or repo before anything is guessed. */
	catalogue?: Array<AppSpec>;
	/** The catalogue online, <url>/<key>.toml, for a name the shipped copy does not have. */
	catalogueUrl?: string;
	log: (text: string) => void;
	/** Tests point this at a local server. The token is only ever sent to the real one. */
	api?: string;
	/** Where the owner's own system-wide installs live. Default /usr/local; tests point it at a temp dir. */
	usrLocal?: string;
	/** The pause between two name searches during a scan. Default 300 ms. */
	searchGapMs?: number;
	/** What GitHub's name search answered, by name, so a scan after a refused one goes on where that one stopped. */
	searched?: Map<string, Found>;
	/** The machine's architecture, which decides the release files offered. Default x86_64. */
	arch?: Arch;
};

export const BAD_INPUT = MESSAGES.badInput();
export const CATALOGUE_WHY = MESSAGES.catalogueWhy();

/** The kinds whose table names a release asset, so a catalogue entry of one is looked up on GitHub for today's release. */
export const RELEASE_KINDS: ReadonlySet<AppKind> = new Set<AppKind>(["appimage", "archive", "file", "deb", "rpm"]);

const SEGMENT = /^[A-Za-z0-9_.-]+$/;

/** A repo as Add app reads it: forge only for a host whose forge is not known from the host alone. */
export type RepoInput = { repo: string; forge?: ForgeKind };

/**
 * A repo, a file path, or null when the input is neither. A repo is owner/name (GitHub's), host/owner/name, or a link
 * into a project on github.com, gitlab.com, codeberg.org or a self-hosted forge named in hosts (host to forge, from
 * the tables already known). A GitLab project path runs until its "-" part (gitlab.com/group/name/-/releases), and
 * a GitHub repo comes back as plain owner/name.
 */
export function readInput(
	input: string,
	hosts: ReadonlyMap<string, ForgeKind> = new Map(),
): RepoInput | { file: string } | null {
	const text = input.trim();

	if (text.startsWith("/") || text.startsWith("~/") || text.startsWith("file://")) {
		return { file: text };
	}

	let host: string;
	let parts: Array<string>;

	try {
		const url = new URL(text);

		if (url.protocol !== "https:" && url.protocol !== "http:") {
			return null;
		}

		host = url.hostname.toLowerCase().replace(/^www\./, "");
		parts = url.pathname.split("/").filter(Boolean);
	} catch {
		parts = text.split("/");
		const named = hostOf(text);

		if (named === null) {
			return parts.length === 2 && parts.every((p) => SEGMENT.test(p)) ? { repo: text } : null;
		}

		host = named;
		parts = parts.slice(1);
	}

	const forge = hosts.get(host);
	const kind = hostKind(host) ?? forge;

	if (kind === undefined) {
		return null;
	}

	// Newer GitLab links mark the web part with "-"; older ones go straight to tree/, blob/, releases or tags. A group
	// and a project come first, so a route word counts only from the third part on.
	const end = parts.findIndex(
		(p, i) => p === "-" || (i >= 2 && ["tree", "blob", "releases", "tags", "commits"].includes(p)),
	);

	const path = (kind === "gitlab" ? parts.slice(0, end === -1 ? parts.length : end) : parts.slice(0, 2))
		.join("/")
		.replace(/\.git$/, "");

	const f = forgeOf(`${host}/${path}`, forge);

	if (!f) {
		return null;
	}

	if (f.kind === "github") {
		return { repo: f.path };
	}

	return hostKind(host) === undefined ? { repo: `${host}/${f.path}`, forge: f.kind } : { repo: `${host}/${f.path}` };
}

/** The self-hosted forges the tables already name, host to forge, so a link to one of them reads as a repo. */
function forgeHosts(ctx: Pick<DiscoverCtx, "specs" | "catalogue">): Map<string, ForgeKind> {
	const hosts = new Map<string, ForgeKind>();

	for (const s of [...ctx.specs, ...(ctx.catalogue ?? [])]) {
		const host = s.repo ? hostOf(s.repo) : null;

		if (host && s.forge) {
			hosts.set(host, s.forge);
		}
	}

	return hosts;
}

// The files an Electron (electron-updater) or Tauri updater reads. Both replace only an AppImage, never a package or archive.
const SELF_UPDATER = /^latest-linux(-arm64)?\.yml$|^latest\.json$|\.AppImage\.tar\.gz$/i;

/** Escapes every regex metacharacter, so a file name is matched as plain text. */
const escape = (s: string) => s.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/**
 * An anchored pattern for name with the release's version made a wildcard. When that matches more
 * than one asset the pattern is the exact name, and widen says it will need editing at the next release.
 */
export function assetPattern(name: string, release: Pick<Release, "tag" | "version" | "assets">) {
	const versions = [release.tag, release.version, release.version ? `v${release.version}` : null]
		.filter((v): v is string => Boolean(v))
		.toSorted((a, b) => b.length - a.length);

	// ".*" first; when that also catches a variant, a wildcard that only spans a version.
	for (const wild of [".*", "[0-9][0-9A-Za-z.]*"]) {
		let body = escape(name);

		for (const v of versions) {
			body = body.split(escape(v)).join(v.startsWith("v") && wild !== ".*" ? `v${wild}` : wild);
		}

		const pattern = `^${body}$`;
		const re = new RegExp(pattern);

		if (release.assets.filter((a) => re.test(a.name)).length === 1) {
			return { pattern, widen: false };
		}
	}

	return { pattern: `^${escape(name)}$`, widen: versions.some((v) => name.includes(v)) };
}

/** The repo name as a person reads it: "zen-browser" becomes "Zen Browser", a lower-case tool like "fd" stays. */
export function displayName(repoName: string): string {
	if (repoName === repoName.toLowerCase() && !/[-_]/.test(repoName)) {
		return repoName;
	}

	return repoName
		.split(/[-_]+/)
		.filter(Boolean)
		.map((w) => w[0]?.toUpperCase() + w.slice(1))
		.join(" ");
}

/** A repo or program name as an app key: keyFrom's rules, so the key is a bare TOML key that lift accepts. */
export const keyOf = (repoName: string) => keyFrom(repoName);

const EXTENSION = /\.(tar\.gz|tgz|zip|appimage|deb|rpm|tar\.xz|tar\.zst|tar\.bz2|7z)$/i;
const NOISE = new Set(["linux", "gnu", "musl", "unknown", "pc", "appimage", "setup", "installer", "portable", "bin"]);

/**
 * What an asset ships, in its own casing: the name without extension, version, architecture and system
 * words. "fd-v10.5.2-x86_64-unknown-linux-gnu.tar.gz" is "fd", "Obsidian-1.9.4.AppImage" is "Obsidian".
 */
export function stem(asset: string, release: Pick<Release, "tag" | "version">): string {
	let s = asset.replace(EXTENSION, "");

	const versions = [release.tag, release.version, release.version ? `v${release.version}` : null]
		.filter((v): v is string => Boolean(v))
		.toSorted((a, b) => b.length - a.length);

	for (const v of versions) {
		s = s.split(v).join("-");
	}

	s = s.replaceAll(/x86[_-]64|amd64|x64|aarch64|arm64/gi, "-");

	return s
		.split(/[-_.\s]+/)
		.filter((t) => t && !NOISE.has(t.toLowerCase()) && !/^v?\d+$/i.test(t))
		.join("-");
}

// Repo names that say nothing about the app: the owner names it instead.
const GENERIC_REPO = new Set([
	"desktop",
	"app",
	"releases",
	"release",
	"linux",
	"client",
	"core",
	"cli",
	"main",
	"bin",
	"dist",
	"builds",
]);

/**
 * The name a person reads: the asset's own capitals, else for a generic repo name the program it ships when the owner
 * does not contain it (gitlab-org/cli ships glab) and the owner when it does (zen-browser/desktop ships zen), else the repo.
 */
export function appName(shipped: string, repo: string): string {
	const [owner = repo, repoName = repo] = repo.split("/");

	if (shipped.length >= 2 && shipped !== shipped.toLowerCase()) {
		return shipped;
	}

	if (!GENERIC_REPO.has(repoName.toLowerCase())) {
		return displayName(repoName);
	}

	const bin = shipped.toLowerCase();

	return bin.length >= 2 && !GENERIC_REPO.has(bin) && !owner.toLowerCase().includes(bin) ? shipped : displayName(owner);
}

/**
 * The sentence for a program the table would replace that is not one: a kind that installs a program (an AppImage, an
 * archive's bin, a bare file) finding a script or any other non-program at dest. Another tool with the same name (a
 * Python httpx where the table installs ProjectDiscovery's) would be overwritten. Null when dest is free or a program;
 * a symlink is read through, and a folder app's link into its own folder is its own, whatever it points at (a launcher
 * script). Wrong for a table whose bin is itself a script with no folder: none in the catalogue, whose bins are ELF.
 */
function otherAtDest(kind: AppKind, dest: string, home: string, folder?: string): string | null {
	if (kind !== "appimage" && kind !== "archive" && kind !== "file") {
		return null;
	}

	if (!existsSync(dest)) {
		return null;
	}

	if (folder) {
		try {
			if (lstatSync(dest).isSymbolicLink() && realpathSync(dest).startsWith(`${realpathSync(folder)}/`)) {
				return null;
			}
		} catch {
			// the folder is not there yet: whatever sits at dest is not its link
		}
	}

	return isElf(head(dest, 4)) ? null : MESSAGES.otherProgramAtDest(tilde(dest, home));
}

/** The folders of the home folder people put programs in. ~/AppImages is where Gear Lever keeps them. */
export const SCAN_DIRS = [".local/bin", "Applications", "bin", "AppImages"];

/** The installed AppImage of a repo: a regular file in the owner's app folders named after it. */
function findAppImage(ctx: DiscoverCtx, bin: string): string | null {
	for (const dir of SCAN_DIRS) {
		const root = join(ctx.paths.home, dir);
		let names: Array<string>;

		try {
			names = readdirSync(root);
		} catch {
			continue;
		}

		for (const n of names.toSorted()) {
			const p = join(root, n);

			if (!n.toLowerCase().startsWith(bin)) {
				continue;
			}

			try {
				if (!lstatSync(p).isFile()) {
					continue;
				}
			} catch {
				continue;
			}

			if (isAppImage(head(p, 16))) {
				return p;
			}
		}
	}

	return null;
}

/**
 * Whether this machine installs a package of this kind: a .deb where dpkg is, an .rpm where rpm is and dpkg is not, and
 * neither on a read-only /usr. The same rule Add app applies to a release's files, asked of one kind.
 */
async function takesPackage(ctx: DiscoverCtx, kind: PackageKind): Promise<boolean> {
	const dpkg = (await which(ctx, PACKAGE_TOOL.deb)) !== null;
	const tool = kind === "deb" ? dpkg : !dpkg && (await which(ctx, PACKAGE_TOOL.rpm)) !== null;

	return tool && !(await readOnlyUsr(ctx.run));
}

/** The path `which` prints for bin, as printed: a symlink on PATH is the dest, not its target. */
async function which(ctx: DiscoverCtx, bin: string): Promise<string | null> {
	const r = await ctx.run(["which", bin], { timeoutMs: 5000 });
	const p = r.code === 0 ? r.stdout.trim().split("\n")[0] : "";

	return p ? p : null;
}

export type RepoOpts = {
	/** The asset the owner picked. */
	asset?: string;
	/** A catalogue table's asset pattern: the release asset it matches is the one picked, and none matching is a problem. */
	pattern?: string;
	/** Arguments for the version probe on dest, as the table gives them. Default ["--version"]. */
	versionArgs?: Array<string>;
	/** A file on disk the suggestion is for: its kind decides the asset, and it is the dest. */
	file?: { path: string; appimage: boolean };
	source?: Suggestion["source"];
	confidence?: Suggestion["confidence"];
	/** The sentence on how the repo was found, put before the asset sentence. */
	found?: string;
	/** Run the version probe on dest. Never during a scan. */
	probe?: boolean;
	/** false: dest is never run for its version, though the archive may still be opened (a table with probe = false). */
	askVersion?: boolean;
	/** false: no check of what sits at the dest fromRepo works out; a catalogue table checks its own dest instead. */
	destCheck?: boolean;
	/** The forge of a repo on a self-hosted host, as its table or the link says. */
	forge?: ForgeKind;
	/** The catalogue table being added: a check picks its release (with prerelease, not the latest one), so adding asks for the same. */
	table?: AppSpec;
};

export type RepoResult = { suggestion: Suggestion } | { problem: string; rate?: boolean };

/** A suggestion from a repo's latest release. */
export async function fromRepo(repo: string, ctx: DiscoverCtx, opts: RepoOpts = {}): Promise<RepoResult> {
	const release = opts.table
		? await releaseOf(opts.table, ctx)
		: await forgeRelease(repo, opts.forge, {
				cacheDir: join(ctx.paths.cache, "github"),
				token: ctx.token,
				fetch: ctx.fetch,
				api: ctx.api,
			});

	if (isFailure(release)) {
		if (release.failure === "http" && release.detail.includes(" 404 ")) {
			return { problem: MESSAGES.noPublishedRelease(repo) };
		}

		return { problem: release.detail, rate: release.failure === "rate" };
	}

	if (!release.version) {
		return { problem: MESSAGES.latestNotComparable(release.tag) };
	}

	// Named by its owner and name: a host and GitLab's groups say nothing about the app.
	const named = repo.split("/").slice(-2).join("/");
	const repoName = named.split("/")[1] ?? named;
	const home = ctx.paths.home;
	// An app is named after what it ships: the shortest stem of its builds, since variants add words
	// ("rustdesk-unsigned"). A stem too short to mean anything falls back to the repo.
	const shippedBy = (c: Candidate | undefined) => (c ? stem(c.asset.name, release) : "");

	const every = machineAssets(release.assets, [], ctx.arch).candidates;
	// An archive that names no machine (sbom.tar.gz) names the app only when the release has nothing better.
	const sure = every.filter((c) => c.kind !== "archive" || saysMachine(c.asset.name));

	const stems = (sure.length > 0 ? sure : every)
		.map((c) => shippedBy(c).toLowerCase())
		.filter((x) => x.length >= 2)
		.toSorted((x, y) => x.length - y.length);

	// A build named exactly as the repo is the app itself, though another product beside it has a shorter name.
	const bin = stems.find((x) => x === repoName.toLowerCase()) ?? stems[0] ?? repoName.toLowerCase();

	// What is on disk decides which kinds lead, and where the app goes.
	const image = opts.file ? null : findAppImage(ctx, bin);
	const onPath = opts.file ? null : await which(ctx, bin);
	let prefer: Array<AppKind> = [];

	if (opts.file) {
		prefer = opts.file.appimage ? ["appimage"] : ["archive", "file"];
	} else if (image) {
		prefer = ["appimage"];
	}
	// A program outside the home directory came from a package.
	else if (onPath) {
		prefer = onPath.startsWith(`${home}/`) ? ["archive", "file"] : ["deb", "rpm"];
	}

	const { candidates, unopened } = machineAssets(release.assets, prefer, ctx.arch, repo);
	// A package installs only through the system's own package tool. dpkg marks a Debian system: a .deb needs it, and
	// an .rpm is refused there even when the rpm tool is installed, since its files would sit outside dpkg's records.
	// A read-only /usr takes neither.
	// A file on disk never takes a package, so a scan runs nothing for it.
	const missing = new Set<string>();
	const packages = new Set(candidates.map((c) => c.kind).filter(isPackage));

	if (!opts.file && packages.size > 0) {
		const dpkg = (await which(ctx, PACKAGE_TOOL.deb)) !== null;

		if (!dpkg) {
			missing.add("deb");
		}

		if (packages.has("rpm") && (dpkg || (await which(ctx, PACKAGE_TOOL.rpm)) === null)) {
			missing.add("rpm");
		}

		// An image-based system has rpm but takes no package outside its image.
		if ([...packages].some((k) => !missing.has(k)) && (await readOnlyUsr(ctx.run))) {
			for (const k of packages) {
				missing.add(k);
			}
		}
	}

	const installable = candidates.filter((c) => !missing.has(c.kind));
	const usable = opts.file ? installable.filter((c) => prefer.includes(c.kind)) : installable;
	const byPattern = opts.pattern ? new RegExp(opts.pattern) : null;

	// A table whose pattern matches nothing this release ships is not quietly swapped for another file.
	if (
		opts.pattern &&
		byPattern &&
		!opts.asset &&
		usable.length > 0 &&
		!usable.some((c) => byPattern.test(c.asset.name))
	) {
		// The file is there but this machine cannot take it (a .deb without dpkg, an archive it cannot open).
		if (!release.assets.some((a) => byPattern.test(a.name))) {
			return { problem: MESSAGES.noAssetMatches(opts.pattern) };
		}

		const forMachine = MESSAGES.noAssetForMachine(repo);

		return { problem: unopened ? MESSAGES.unopenedArchives(forMachine) : forMachine };
	}

	const picked =
		(opts.asset ? usable.find((c) => c.asset.name === opts.asset) : undefined) ??
		(byPattern ? usable.find((c) => byPattern.test(c.asset.name)) : undefined) ??
		usable[0];

	if (!picked) {
		const drafted = opts.file ? null : await draftSource(repo, release, ctx, opts, bin);

		if (drafted) {
			return drafted;
		}

		const problem = MESSAGES.noAssetForMachine(repo);

		return {
			problem: unopened ? MESSAGES.unopenedArchives(problem) : problem,
		};
	}

	const kind = picked.kind;
	let dest: string;

	if (opts.file) {
		dest = opts.file.path;
	} else if (kind === "appimage") {
		dest = image ?? join(home, ".local/bin", `${bin}.AppImage`);
	} else if (isPackage(kind)) {
		dest = onPath ?? `/usr/bin/${bin}`;
	} else {
		dest = onPath ?? join(home, ".local/bin", bin);
	}

	// A program on PATH outside home and /usr/local belongs to the package manager: never install over it.
	let systemCopy: string | null = null;
	let rootDest = false;

	const place = (found: string | null, program: string) => {
		const usrLocal = ctx.usrLocal ?? "/usr/local";
		systemCopy = null;
		rootDest = false;

		if (!found || found.startsWith(`${home}/`)) {
			return found ?? join(home, ".local/bin", program);
		}

		if (found.startsWith(`${usrLocal}/`)) {
			rootDest = true;

			return found;
		}

		systemCopy = found;

		return join(home, ".local/bin", program);
	};

	if (!opts.file && (kind === "archive" || kind === "file")) {
		dest = place(onPath, bin);
	}

	const name = appName(shippedBy(picked), named);
	const key = keyOf(bin);
	// A given pattern that picks this one file stays the table's: it is the publisher's or the table's own.
	const given = !opts.asset && byPattern && release.assets.filter((a) => byPattern.test(a.name)).length === 1;

	const { pattern, widen } =
		given && opts.pattern ? { pattern: opts.pattern, widen: false } : assetPattern(picked.asset.name, release);

	let bins = kind === "archive" ? [opts.file ? (dest.split("/").at(-1) ?? bin) : bin] : undefined;
	let installs: string | null = null;

	// A program's name cannot be guessed from the repo (ripgrep ships rg): look inside, but never during a scan.
	if (kind === "archive" && opts.probe !== false && picked.asset.size <= LOOK_INSIDE_MAX) {
		const found = await programsIn(picked.asset, ctx, key);

		if ("problem" in found) {
			// A source tarball that did not say so: the release's package or bare file is the app, else its source is drafted.
			const other =
				found.empty && !opts.asset && !given
					? usable.find((c) => c.kind !== "archive" && saysMachine(c.asset.name))
					: null;

			if (other) {
				return fromRepo(repo, ctx, { ...opts, asset: other.asset.name });
			}

			const drafted = found.empty && !opts.asset && !given ? await draftSource(repo, release, ctx, opts, bin) : null;

			return drafted ?? { problem: found.problem };
		}

		// The default build needs a newer system than this one, or a loader it has not: the static one beside it starts anywhere.
		const portable =
			found.starts || opts.asset || given
				? undefined
				: usable.find((c) => c.kind === kind && c !== picked && /musl|static/i.test(c.asset.name));

		if (portable) {
			return fromRepo(repo, ctx, { ...opts, asset: portable.asset.name });
		}

		const want = opts.file ? (dest.split("/").at(-1) ?? bin) : bin;
		const lead = found.programs.find((p) => baseOf(p) === want) ?? found.programs[0] ?? want;
		bins = [lead, ...found.programs.filter((p) => p !== lead)];

		const packed = baseOf(lead);
		const short = stem(packed, release);
		let programs = bins.map(baseOf);

		// jjui-0.9.10-linux-amd64 has another name in the next release: the table asks for jjui-* and installs it as jjui.
		if (
			!opts.file &&
			bins.length === 1 &&
			short &&
			packed.startsWith(short) &&
			/^[-_.]/.test(packed.slice(short.length)) &&
			(saysMachine(packed) || packed.includes(release.version))
		) {
			bins = [`${packed.slice(0, short.length + 1)}*`];
			programs = [short];
		}

		if (!opts.file) {
			const program = programs[0] ?? packed;
			dest = place(await which(ctx, program), program);
		}

		installs = MESSAGES.itInstalls(programs.join(", "));

		if (found.more) {
			installs += MESSAGES.archiveHoldsMore(found.more, MAX_BINS);
		}
	}

	const spec: AppSpec = { key, name, kind, repo, [assetField(ctx.arch)]: pattern, dest: tilde(dest, home) };

	if (opts.forge) {
		spec.forge = opts.forge;
	}

	if (bins) {
		spec.bins = bins;
	}

	if (isPackage(kind) || rootDest) {
		spec.sudo = true;
	}

	const exists = existsSync(dest);
	const listed = ctx.specs.find((s) => s.key === key);

	if (!exists) {
		spec.install_if_missing = true;
	}

	const why = [
		opts.found,
		MESSAGES.matchedAsset(picked.asset.name),
		installs ?? (systemCopy ? MESSAGES.itInstalls(bin) : null),
	];

	if (systemCopy) {
		why.push(MESSAGES.systemCopyKept(systemCopy, String(spec.dest)));
	} else if (!opts.file) {
		why.push(exists ? MESSAGES.foundInstalledAt(String(spec.dest)) : MESSAGES.nothingInstalledAt(String(spec.dest)));
	}

	if (widen) {
		why.push(MESSAGES.patternNeedsWidening());
	}

	let installed: string | null = null;

	// The system's copy is not the one Upkeep keeps, so its version is not "installed".
	// Nor is a file started that is refused below: one of a listed app's key.
	if (exists && opts.probe !== false && opts.askVersion !== false && !systemCopy && !(opts.file && listed)) {
		const p = await probeVersion(dest, opts.versionArgs ?? ["--version"], { run: ctx.run });

		if ("version" in p) {
			installed = p.version;
		} else {
			why.push(MESSAGES.couldNotReadVersion());
		}
	}

	const suggestion: Suggestion = {
		spec,
		installed,
		latest: release.version,
		asset: { name: picked.asset.name, size: picked.asset.size },
		alternatives: usable.filter((c) => c !== picked).map((c) => c.asset.name),
		source: opts.source ?? "repo",
		confidence: opts.confidence ?? "sure",
		why: why.filter(Boolean).join(" "),
	};

	if (opts.file) {
		suggestion.path = opts.file.path;
	}

	// Only a note: Upkeep still keeps it, and the person decides (some turn the app's own updater off).
	if (kind === "appimage" && release.assets.some((a) => SELF_UPDATER.test(a.name))) {
		suggestion.also = [MESSAGES.updatesItself()];
	}

	if (listed) {
		suggestion.problem = opts.file && opts.probe !== false ? refusal(listed, name, home) : MESSAGES.alreadyInList(name);
	} else if (!opts.file && opts.destCheck !== false) {
		const other = otherAtDest(kind, dest, home);

		if (other) {
			suggestion.problem = other;
		}
	}

	return { suggestion };
}

/**
 * A source table drafted from the repo's build files at the release tag, offered as a guess for the person to read;
 * null when the root holds no build file Upkeep knows, or GitHub cannot list it, or the repo is not on GitHub (only
 * GitHub's contents API is read). The program goes where it is
 * already found in the home folder or /usr/local, else where its build installs it. A missing build tool is the
 * suggestion's problem, so the card says so instead of offering a build that cannot run.
 */
async function draftSource(
	repo: string,
	release: Release,
	ctx: DiscoverCtx,
	opts: RepoOpts,
	bin: string,
): Promise<RepoResult | null> {
	if (forgeOf(repo, opts.forge)?.kind !== "github") {
		return null;
	}

	const gh = { cacheDir: join(ctx.paths.cache, "github"), token: ctx.token, fetch: ctx.fetch, api: ctx.api };
	const names = await rootNames(repo, release.tag, gh);

	if (isFailure(names)) {
		return null;
	}

	let draft = draftFor(names, null, bin);

	if (!draft) {
		return null;
	}

	// Cargo.toml and go.mod name the program they build; the other build files do not say.
	if (draft.file === "Cargo.toml" || draft.file === "go.mod") {
		draft = draftFor(names, await repoText(repo, draft.file, release.tag, gh), bin) ?? draft;
	}

	const home = ctx.paths.home;
	const usrLocal = ctx.usrLocal ?? "/usr/local";
	// Only a copy where the build installs is the one it replaces: a stray copy elsewhere would pass the check
	// after the build while the new one sits unused.
	const dest = draft.system ? join(usrLocal, "bin", draft.bin) : join(home, ".local/bin", draft.bin);
	// which prints the copy that runs now. One in the home folder comes before the system folders on PATH, so it
	// keeps running after the build unless the person removes it (cargo's own ~/.cargo/bin, an old ~/.local/bin copy).
	const found = await which(ctx, draft.bin);
	const shadow = found && found !== dest && found.startsWith(`${home}/`) ? found : null;

	const spec: AppSpec = {
		key: keyOf(draft.bin),
		name: appName(draft.bin, repo.split("/").slice(-2).join("/")),
		kind: "source",
		repo,
		dest: tilde(dest, home),
		build: draft.build,
	};

	if (draft.system) {
		spec.sudo = true;
	}

	const exists = existsSync(dest);

	if (!exists) {
		spec.install_if_missing = true;
	}

	const missing = (await Promise.all(draft.tools.map(async (t) => ((await which(ctx, t)) ? null : t)))).filter(
		(t): t is string => t !== null,
	);

	let installed: string | null = null;

	if (exists && opts.probe !== false) {
		const p = await probeVersion(dest, ["--version"], { run: ctx.run });

		if ("version" in p) {
			installed = p.version;
		}
	}

	const suggestion: Suggestion = {
		spec,
		installed,
		latest: release.version,
		asset: null,
		alternatives: [],
		source: opts.source ?? "repo",
		confidence: "guess",
		why: [
			opts.found,
			MESSAGES.draftedFrom(draft.file),
			draft.named ? null : MESSAGES.draftNamedAfterRepo(draft.bin),
			shadow ? MESSAGES.draftOtherCopyFirst(tilde(shadow, home)) : null,
			exists ? MESSAGES.foundInstalledAt(String(spec.dest)) : MESSAGES.nothingInstalledAt(String(spec.dest)),
		]
			.filter(Boolean)
			.join(" "),
	};

	if (missing.length > 0) {
		suggestion.problem = MESSAGES.draftNeedsTools(missing.join(", "));
	} else if (ctx.specs.some((s) => s.key === spec.key)) {
		suggestion.problem = MESSAGES.alreadyInList(spec.name);
	}

	return { suggestion };
}

const LOOK_INSIDE_MAX = 150 * 1024 * 1024;
const MAX_BINS = 6;

/** The last path segment; a path ending in a slash gives an empty string. */
const baseOf = (p: string) => p.split("/").at(-1) ?? p;

/**
 * Of the programs unpacked in dir, the ones a table can name: those for this machine's processor, and one per file name,
 * since an install writes them all into one folder. An archive holding a build for each system
 * (x86_64-unknown-linux-musl/broot, aarch64-unknown-linux-gnu/broot) would otherwise be refused at every install. Of one
 * name the first that can start here is kept, else the first; with none for this processor all names stay, and the
 * install says why it cannot run them.
 */
async function forThisMachine(programs: Array<string>, dir: string, ctx: DiscoverCtx): Promise<Array<string>> {
	const native = programs.filter((p) => !builtElsewhere(join(dir, p), ctx.arch));
	const byName = Map.groupBy(native.length > 0 ? native : programs, baseOf);

	return Promise.all(
		[...byName].map(async ([name, builds]) => {
			const refused = await Promise.all(
				builds.map((p) => (builds.length > 1 ? cannotRun([join(dir, p)], { name, version: "" }, ctx) : null)),
			);

			return builds[Math.max(0, refused.indexOf(null))] ?? name;
		}),
	);
}

/**
 * The programs an archive holds that this machine can use (forThisMachine), as archive paths: regular files with ELF
 * magic and an execute bit, or with none so marked, the ELF files that are no library; starts says whether the pre-flight would let them run here. The asset is downloaded and
 * checked, listed, unpacked under cache/dl, read, and deleted again.
 */
export async function programsIn(
	asset: Asset,
	ctx: DiscoverCtx,
	key: string,
): Promise<{ programs: Array<string>; more: number; starts: boolean } | { problem: string; empty?: boolean }> {
	const dl = join(ctx.paths.cache, "dl");
	const file = dlPath(ctx.paths, `discover-${key}`, asset.name);
	let dir = "";

	try {
		verifyAsset(await download(asset.url, file, { fetch: ctx.fetch, signedIn: signedIn(asset, ctx.token) }), asset);
		const zip = asset.name.toLowerCase().endsWith(".zip");
		const list = await ctx.run(zip ? ["unzip", "-Z1", file] : ["tar", "tf", file], { timeoutMs: 60_000 });

		if (list.code !== 0) {
			return {
				problem:
					list.code === 127 || /Cannot exec/.test(list.stderr)
						? unpackProblem(asset.name, list, zip ? "unzip" : "tar")
						: MESSAGES.noProgramInArchive(asset.name),
			};
		}

		const listed = new Set(
			list.stdout
				.split("\n")
				.map((l) => l.trim().replace(/^\.\//, ""))
				.filter((l) => l && !l.endsWith("/")),
		);

		dir = mkdtempSync(join(dl, `discover-${key}-x-`));

		const x = await ctx.run(zip ? ["unzip", "-q", file, "-d", dir] : ["tar", "xf", file, "-C", dir], {
			timeoutMs: 300_000,
		});

		if (x.code !== 0) {
			return { problem: MESSAGES.noProgramInArchive(asset.name) };
		}

		const binaries = [...listed].filter((p) => {
			const full = join(dir, p);

			try {
				return lstatSync(full).isFile() && isElf(head(full, 4));
			} catch {
				return false;
			}
		});

		let programs = binaries.filter((p) => (lstatSync(join(dir, p)).mode & 0o111) !== 0);

		// Some makers pack without the execute bit (Grafana's zips); the install sets it. A library is still no program.
		if (programs.length === 0) {
			programs = binaries.filter((p) => !/\.(so|o|ko)(\.|$)/.test(baseOf(p)));
		}

		programs.sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));

		if (programs.length === 0) {
			return { problem: MESSAGES.noProgramInArchive(asset.name), empty: true };
		}

		programs = await forThisMachine(programs, dir, ctx);

		let more = 0;

		if (programs.length > MAX_BINS) {
			more = programs.length;
			// Keep what sits at the top of the archive (under its one top directory, if it has one) or in a bin/ directory.
			const top = new Set(programs.map((p) => p.split("/")[0]));
			const rootDepth = top.size === 1 && programs.every((p) => p.includes("/")) ? 2 : 1;
			const kept = programs.filter((p) => p.split("/").length <= rootDepth || p.split("/").at(-2) === "bin");
			programs = (kept.length > 0 ? kept : programs).slice(0, MAX_BINS);
		}

		const refused = await cannotRun(
			programs.map((p) => join(dir, p)),
			{ name: key, version: "" },
			ctx,
		);

		return { programs, more, starts: refused === null };
	} catch (error) {
		return { problem: error instanceof Error ? error.message : String(error) };
	} finally {
		rmSync(file, { force: true });

		if (dir) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
}

const MB2 = 2 * 1024 * 1024;

/**
 * What an AppImage's update information names: a release on a forge with the publisher's file pattern (asset, empty
 * when the string gives none) and the release's tag, or a .zsync address on a host that is no forge. tag is "latest"
 * for the forge's latest release, "latest-pre" or "latest-all" for one that may be a pre-release, else a tag's name.
 */
export type UpdateInfo = { repo: string; forge?: ForgeKind; asset: string; tag: string } | { zsync: string };

/** A file name pattern from update information, where * is a wildcard, as an anchored pattern without its .zsync. */
const globPattern = (glob: string) =>
	`^${glob
		.replace(/\.zsync$/, "")
		.split("*")
		.map(escape)
		.join(".*")}$`;

/**
 * The release a forge's file address names: "latest" for the forge's own way of writing it, else the tag as written.
 * On GitHub releases/download/latest/ is a tag someone called latest, which need not be the latest release, so it is
 * kept apart as "tag latest".
 */
function tagIn(url: URL): string {
	if (/\/releases\/(permalink\/)?latest\/downloads?\//.test(url.pathname)) {
		return "latest";
	}

	const tag = /\/releases\/(?:download\/([^/]+)|([^/]+)\/downloads)\//.exec(url.pathname);
	const name = tag?.[1] ?? tag?.[2] ?? "";

	return name === "latest" && url.hostname === "github.com" ? "tag latest" : name;
}

/**
 * The update information string read: "gh-releases-zsync|owner|repo|tag|pattern" is a GitHub release, and
 * "zsync|<https address>" is the release it points into when that is a forge's release file (github.com,
 * gitlab.com, codeberg.org or a host in hosts, with /releases/ in its path), else the .zsync address itself. The tag
 * tells one app's builds apart; a table made from the string follows the latest release whatever it says, since a named
 * tag such as "continuous" names no version to compare.
 * The AppImage spec has no GitLab or Codeberg form of its own, and pling-v1-zsync names no release, so both are null.
 */
export function readUpdateInfo(text: string, hosts: ReadonlyMap<string, ForgeKind> = new Map()): UpdateInfo | null {
	const [transport, ...fields] = text.split("|");

	if (transport === "gh-releases-zsync") {
		const [owner = "", name = "", tag = "", glob = ""] = fields;

		if (!SEGMENT.test(owner) || !SEGMENT.test(name)) {
			return null;
		}

		return { repo: `${owner}/${name}`, asset: glob ? globPattern(glob) : "", tag };
	}

	if (transport !== "zsync" || fields.length !== 1) {
		return null;
	}

	let url: URL;

	try {
		url = new URL(fields[0] ?? "");
	} catch {
		return null;
	}

	if (url.protocol !== "https:") {
		return null;
	}

	const into = url.pathname.includes("/releases/") ? readInput(url.href, hosts) : null;

	if (into && "repo" in into) {
		let file = url.pathname.split("/").at(-1) ?? "";

		try {
			file = decodeURIComponent(file);
		} catch {
			// a bad escape: the name as written
		}

		return { ...into, asset: file ? globPattern(file) : "", tag: tagIn(url) };
	}

	return { zsync: url.href };
}

/**
 * The update information an AppImage carries in its .upd_info section, searched for in its first and last 2 MB, or
 * null when it has none Upkeep can follow. The section is padded with NUL bytes, which end the string; a match that
 * does not read (a stray "zsync|" in the runtime's own text) is passed over for the next.
 */
export function updateInfo(file: string, hosts: ReadonlyMap<string, ForgeKind> = new Map()): UpdateInfo | null {
	let size: number;

	try {
		size = statSync(file).size;
	} catch {
		return null;
	}

	for (const part of [head(file, MB2, 0), size > MB2 ? head(file, MB2, size - MB2) : null]) {
		for (const m of part ? part.toString("latin1").matchAll(/(?:gh-releases-zsync|zsync)\|[^\0\s]+/g) : []) {
			const info = readUpdateInfo(m[0], hosts);

			if (info) {
				return info;
			}
		}
	}

	return null;
}

/**
 * A file's base name as a project name: no .AppImage, no -x86_64 or -linux, no version, no " (1)" a browser gave a
 * second download, and no checksum AppImageLauncher put after the name.
 */
export function bareName(file: string): string {
	let n = (file.split("/").at(-1) ?? file).replace(/\.appimage$/i, "");

	for (let prev = ""; prev !== n;) {
		prev = n;
		n = n.replace(/ ?\(\d+\)$|_[0-9a-f]{32}$/, "");
		n = n.replace(/[-_.](x86_64|amd64|aarch64|arm64|linux)$/i, "").replace(/[-_.]?v?\d+(\.\d+)+[a-z0-9._-]*$/i, "");
	}

	return n;
}

/** A name as two people would both write it: lower case, letters and digits only ("LM Studio" and lm_studio are one). */
const plain = (name: string) => name.toLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, "");

const NO_RELEASE = { tag: "", version: "" };

/** Names spelled plainly, to compare by; one letter is no name. */
const plainNames = (names: Array<string>) =>
	new Set(
		names.flatMap((name) => {
			const n = plain(name);

			return n.length >= 2 ? [n] : [];
		}),
	);

/** What a publisher adds to a file's name for its release channel ("Krita-Stable"). */
const CHANNEL = /[-_. ](stable|latest|release|nightly|continuous|beta|alpha)$/i;

/**
 * Whether update information is about the app the file is named after: the repo (its owner, for a repo called
 * "desktop") or the published file has the very name the file or its menu entry has. Some builds carry the information
 * of what they were packed with (linuxdeploy's, electron's), which would put that over the app; a name that only holds
 * the other as a part of it (electronmail, electron) is no match.
 */
function namesThisApp(info: UpdateInfo, names: Set<string>): boolean {
	const file = "zsync" in info ? (info.zsync.split("/").at(-1) ?? "") : info.asset.replaceAll(/\.\*|[\\^$]/g, "-");
	const theirs = [stem(file.replace(/\.zsync$/, "").replace(/-+$/, ""), NO_RELEASE)];

	if ("repo" in info) {
		const [owner = "", repo = ""] = info.repo.split("/").slice(-2);
		theirs.push(...(GENERIC_REPO.has(repo.toLowerCase()) ? [owner] : [repo, stem(repo, NO_RELEASE)]));
	}

	return theirs.some((n) => names.has(plain(n.replace(CHANNEL, ""))));
}

/**
 * The catalogue's apps an AppImage may be, by name: a key or name it goes by, or an asset pattern its file name fits as
 * downloaded. A pattern that starts with no name (x86_64\.AppImage$) fits any app's file, so it is not asked. Apps of
 * every kind count, since two of one name cannot be told apart.
 */
function namedInCatalogue(base: string, names: Set<string>, ctx: DiscoverCtx): Array<AppSpec> {
	return (ctx.catalogue ?? []).filter((e) => {
		const pattern = e.kind === "appimage" ? assetFor(e, ctx.arch) : undefined;

		return (
			names.has(plain(e.key)) ||
			names.has(plain(e.name)) ||
			(pattern !== undefined && /^\^[\p{L}\p{N}]{2}/u.test(pattern) && new RegExp(pattern).test(base))
		);
	});
}

const MIN_STARS = 300;

type Found = { repo: string } | { none: true };

type Search = Found | { problem: string; rate: boolean };

/** GitHub's repository search for a project named name; only an exact name match counts. */
async function searchRepo(name: string, ctx: DiscoverCtx): Promise<Search> {
	const api = ctx.api ?? "https://api.github.com";
	const headers = new Headers({ Accept: "application/vnd.github+json", "User-Agent": "upkeep" });
	const known = ctx.searched?.get(name.toLowerCase());

	if (known) {
		return known;
	}

	if (ctx.token && api === "https://api.github.com") {
		headers.set("Authorization", `Bearer ${ctx.token}`);
	}

	let res: Response;

	try {
		res = await ctx.fetch(
			`${api}/search/repositories?q=${encodeURIComponent(name)}+in:name&sort=stars&order=desc&per_page=5`,
			{ headers },
		);
	} catch (error) {
		return {
			problem: MESSAGES.couldNotReachGithubSearch(error instanceof Error ? error.message : String(error)),
			rate: false,
		};
	}

	if (res.status === 403 || res.status === 429) {
		return { problem: MESSAGES.rateLimitSearch(), rate: true };
	}

	if (!res.ok) {
		return { problem: MESSAGES.githubAnsweredSearch(res.status, name), rate: false };
	}

	let items: Array<RepoHit> = [];
	let complete = false;

	try {
		const body: unknown = await res.json();
		items = parseRepoSearch(body);
		complete = isRecord(body) && Array.isArray(body.items) && body.incomplete_results !== true;
	} catch {
		// not JSON: no match
	}

	// A wrong repo is worse than none: only an exact name with a following counts.
	const hit = items.find((i) => i.name.toLowerCase() === name.toLowerCase() && i.stars >= MIN_STARS);

	const answer: Found = hit ? { repo: hit.fullName } : { none: true };

	// A search GitHub cut short, or a page that is no answer, may say something else the next time.
	if (complete) {
		ctx.searched?.set(name.toLowerCase(), answer);
	}

	return answer;
}

/** The source the AppImage at path names for itself, read without starting it; null for any other file, or none there. */
export function fileSource(path: string, known: Pick<DiscoverCtx, "specs" | "catalogue">): UpdateInfo | null {
	return isAppImage(head(path)) ? updateInfo(path, forgeHosts(known)) : null;
}

/**
 * Whether a listed app's release file is at its dest: "gone" when it was moved, renamed, deleted or never installed,
 * "unread" when a folder on the way or the disk does not let anyone look, which says nothing about the file. Null for
 * an app whose table names no release file.
 */
export function fileAt(s: AppSpec, home: string): "there" | "gone" | "unread" | null {
	if (!RELEASE_KINDS.has(s.kind) || s.dest === undefined) {
		return null;
	}

	try {
		statSync(expandHome(s.dest, home));

		return "there";
	} catch (error) {
		return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")
			? "gone"
			: "unread";
	}
}

/** Whether a listed app's release file is certainly not at its dest. */
export const isGone = (s: AppSpec, home: string): boolean => fileAt(s, home) === "gone";

/**
 * Whether the update information a file carries names the source a listed AppImage follows. Only what the file itself
 * says counts, never its name: a file of the same name from anywhere would otherwise pass for the app.
 */
export function sameSource(info: UpdateInfo | null, s: AppSpec): boolean {
	if (info === null || s.kind !== "appimage") {
		return false;
	}

	return "zsync" in info ? s.latest === `zsync:${info.zsync}` : repoOf(s) === info.repo.toLowerCase();
}

/** A suggestion for a file whose source is unknown: the path is kept so the view can prefill a repo. */
function fileProblem(path: string, home: string, problem: string, source: Suggestion["source"]): Suggestion {
	const base = path.split("/").at(-1) ?? path;

	return {
		spec: { key: keyOf(bareName(base)), name: base, kind: "file", dest: tilde(path, home) },
		installed: null,
		latest: null,
		asset: null,
		alternatives: [],
		source,
		path,
		confidence: "guess",
		why: problem,
		problem,
	};
}

/** fileProblem for a file GitHub refused to look up. A scan says that once, over its list, so its row does not. */
function refusedFile(path: string, problem: string, ctx: DiscoverCtx, source: Suggestion["source"]): Suggestion {
	const own = source === "scan" ? MESSAGES.unknownSource(path.split("/").at(-1) ?? path) : problem;

	return fileProblem(path, ctx.paths.home, own, source);
}

/**
 * A suggestion for an AppImage whose update information is a .zsync address on a host that is no forge: its table
 * follows that address (latest = "zsync:<address>"), whose header names the latest file. probe runs the AppImage for
 * its version, as fromRepo does for a file; a scan never does. The file name, not a repo, names the app.
 */
async function fromZsync(
	address: string,
	path: string,
	ctx: DiscoverCtx,
	source: Suggestion["source"],
	probe: boolean,
): Promise<RepoResult> {
	const release = await zsyncRelease(address, ctx.fetch);

	if (isFailure(release)) {
		return { problem: release.detail };
	}

	const asset = release.assets[0];

	const home = ctx.paths.home;

	if (!release.version || !asset) {
		// Some name one fixed file for every release (LibreWolf.x86_64.AppImage): the catalogue's app of that name has its
		// versions elsewhere, and follows them for this file where it is.
		const named = bareName(release.tag).toLowerCase();
		const entry = ctx.catalogue?.find((e) => e.kind === "appimage" && e.name.toLowerCase() === named);
		// A listed app's file is refused below, so it is not started for a version nobody reads.
		const ask = probe && !ctx.specs.some((s) => s.key === entry?.key);
		const known = entry ? await fromCatalogue({ ...entry, dest: tilde(path, home) }, ctx, undefined, ask) : null;
		const found = known?.suggestions[0];

		return found
			? { suggestion: { ...found, source, path } }
			: { problem: known?.problem ?? MESSAGES.latestNotComparable(release.tag) };
	}

	const shipped = stem(asset.name, release) || bareName(path);
	const name = appName(shipped, shipped);

	const spec: AppSpec = {
		key: keyOf(shipped),
		name,
		kind: "appimage",
		latest: `zsync:${address}`,
		[assetField(ctx.arch)]: assetPattern(asset.name, release).pattern,
		dest: tilde(path, home),
	};

	const why = [MESSAGES.appImageNamesSource(), MESSAGES.matchedAsset(asset.name)];
	let installed: string | null = null;
	const listed = ctx.specs.find((x) => x.key === spec.key);

	if (probe && !listed) {
		const p = await probeVersion(path, ["--version"], { run: ctx.run });

		if ("version" in p) {
			installed = p.version;
		} else {
			why.push(MESSAGES.couldNotReadVersion());
		}
	}

	const suggestion: Suggestion = {
		spec,
		installed,
		latest: release.version,
		asset: { name: asset.name, size: asset.size },
		alternatives: [],
		source,
		path,
		confidence: "sure",
		why: why.join(" "),
	};

	if (listed) {
		suggestion.problem = probe ? refusal(listed, name, home) : MESSAGES.alreadyInList(name);
	}

	return { suggestion };
}

/** The Name= of the menu entry that starts the file at path, without a "(1.2.0)" after it, or null when no entry does. */
function menuNameOf(path: string, owners: Map<string, string>): string | null {
	const entry = owners.get(realOf(path));

	try {
		const name = entry ? mainValue(readFileSync(entry, "utf8"), "Name") : null;

		return name?.replace(/\s*\([^)]*\)$/, "") || null;
	} catch {
		return null;
	}
}

/** Which of GitHub's two limits refused: the name search's (a minute) or the one releases count against (an hour). */
type Refusal = "search" | "releases";

/**
 * The refusal behind a release lookup's rate, when GitHub made it. Another forge's limit (GitLab's 429) says nothing
 * about GitHub, so the scan goes on asking and its note does not name GitHub.
 */
function refusalOf(rate: boolean | undefined, repo: string | undefined): Refusal | undefined {
	return rate && repo && !hostOf(repo) ? "releases" : undefined;
}

type FileResult = { suggestion: Suggestion; rate?: Refusal; searched: boolean } | { problem: string };

/** Why a file of another source than a listed app of its key cannot be added: the app's own file is there, or is gone. */
const refusal = (listed: AppSpec, name: string, home: string): string =>
	isGone(listed, home) ? MESSAGES.movedOther(listed.name, String(listed.dest)) : MESSAGES.alreadyInList(name);

/**
 * The offer to correct a listed app's dest to the file at path: its own table with that dest, and nothing to add.
 * doubt: why the file may be another app that only carries this one's source, said with the offer.
 */
function movedTo(s: AppSpec, path: string, home: string, doubt?: string): Suggestion {
	return {
		spec: { ...s, dest: tilde(path, home) },
		installed: null,
		latest: null,
		asset: null,
		alternatives: [],
		source: "file",
		path,
		confidence: doubt ? "guess" : "sure",
		why: [MESSAGES.movedHere(s.name, String(s.dest)), doubt].filter(Boolean).join(" "),
		...(doubt ? { doubt } : null),
		moved: s.dest,
	};
}

/**
 * Whether a publisher's file pattern starts with a name of its own: "*.AppImage" or "x86_64-*.AppImage" fits the file
 * of any app in the repo.
 */
const namesApp = (pattern: string): boolean =>
	(pattern.slice(1).split(".*")[0] ?? "")
		.replaceAll("\\", "")
		.toLowerCase()
		.replaceAll(/x86_64|amd64|aarch64|arm64|x64/g, " ")
		.match(/[a-z\d]+/g)
		?.some((w) => !NOISE.has(w) && !/^v?\d{1,2}$/.test(w)) ?? false;

/**
 * Whether a file's update information names the very asset a listed app's table picks, or why that could not be looked
 * up. The app's release is asked for as a check asks (the person's pre-release switch included). The file has to follow
 * the same channel or that release's tag, its pattern has to match the asset picked, and neither its pattern nor the
 * table's may match another app's file there. A name, of the file or of the app, never counts: a second app of the repo
 * that is not in the list would pass for this one, and the next update would replace it.
 */
async function isItsFile(info: UpdateInfo, s: AppSpec, ctx: DiscoverCtx): Promise<boolean | { problem: string }> {
	// The table follows this very address (sameSource).
	if ("zsync" in info) {
		return true;
	}

	const pattern = assetFor(s, ctx.arch);

	if (!pattern || !namesApp(info.asset)) {
		return false;
	}

	const prerelease = loadState(ctx.paths).prerelease[s.key] ?? s.prerelease ?? false;
	const release = await releaseOf({ ...s, prerelease }, ctx);

	if (isFailure(release)) {
		return { problem: release.detail };
	}

	const channels = prerelease ? ["latest-pre", "latest-all"] : ["latest"];
	const picked = pickAsset(release, pattern)?.asset.name;
	const [own, table] = [new RegExp(info.asset), new RegExp(pattern)];

	return (
		(channels.includes(info.tag) || info.tag === release.tag) &&
		picked !== undefined &&
		own.test(picked) &&
		!release.assets.some(
			({ name }) =>
				name !== picked &&
				/\.appimage$/i.test(name) &&
				forArch(name, ctx.arch ?? "x86_64") &&
				(own.test(name) || table.test(name)),
		)
	);
}

/**
 * Which of the listed apps that follow a file's source the file is, null when it does not say for certain, or why the
 * release could not be read. same holds the apps whose file is there too: a second copy of one of those must never
 * pass for the one that is gone, or the next update of one app would replace the other's file.
 */
async function whichApp(
	info: UpdateInfo,
	same: Array<AppSpec>,
	ctx: DiscoverCtx,
): Promise<AppSpec | null | { problem: string }> {
	const answers = await Promise.all(same.map((s) => isItsFile(info, s, ctx)));
	const failed = answers.find((a) => a !== true && a !== false);
	const its = same.filter((_, i) => answers[i] === true);

	return failed ?? (its.length === 1 ? (its[0] ?? null) : null);
}

/**
 * A suggestion for a file on disk. A scan never runs it. One without the execute bit gets probe = false: it cannot be
 * asked its version, and a check that tried would only report that. A file of a listed app that is gone from its dest
 * is offered as that app's new path when it names the same source, and is not started for it: the person has not said
 * yet that it is the app.
 */
export async function fromFile(
	input: string,
	ctx: DiscoverCtx,
	opts: { asset?: string; scan?: boolean; owners?: Map<string, string> } = {},
): Promise<FileResult> {
	const r = await sourceOfFile(input, ctx, opts);

	if ("problem" in r || r.suggestion.problem || !r.suggestion.path) {
		return r;
	}

	const { path } = r.suggestion;
	const spec = { ...r.suggestion.spec };

	if (!allowed(path, constants.X_OK)) {
		spec.probe = false;
	}

	return { ...r, suggestion: { ...r.suggestion, spec } };
}

/** Whether this person may do what mode asks (access(2)) with the file or folder at path. */
function allowed(path: string, mode: number): boolean {
	try {
		accessSync(path, mode);

		return true;
	} catch {
		return false;
	}
}

/**
 * Whether the person with this uid may put another file in place of the one at path: the folder has to be writable, and
 * in a sticky one (/tmp) only the owner of the file, or of the folder, may replace it.
 */
export function canReplace(path: string, uid: number | undefined = process.getuid?.()): boolean {
	const dir = dirname(path);

	if (!allowed(dir, constants.W_OK | constants.X_OK)) {
		return false;
	}

	const folder = statSync(dir);

	return (folder.mode & 0o1000) === 0 || uid === 0 || uid === folder.uid || uid === lstatSync(path).uid;
}

/**
 * fromFile's answer. In order: the catalogue app that installs at this path, the file's own update information, the
 * one catalogue app of its name, update information that names another app, GitHub's name search. Only the first two
 * are sure.
 */
async function sourceOfFile(
	input: string,
	ctx: DiscoverCtx,
	opts: { asset?: string; scan?: boolean; owners?: Map<string, string> },
): Promise<FileResult> {
	const home = ctx.paths.home;
	let path = input.trim();

	if (path.startsWith("file://")) {
		try {
			path = decodeURIComponent(new URL(path).pathname);
		} catch {
			return { problem: MESSAGES.noFileAt(input) };
		}
	}

	path = expandHome(path, home);
	let regular = false;

	try {
		regular = statSync(path).isFile();
	} catch {
		// absent
	}

	if (!regular) {
		return { problem: MESSAGES.noFileAt(path) };
	}

	const base = path.split("/").at(-1) ?? path;
	const start = head(path);

	if (!isElf(start)) {
		return { problem: MESSAGES.notTrackable(base) };
	}

	const appimage = isAppImage(start);
	const source = opts.scan ? "scan" : "file";

	// An update puts a new file beside the old one. Upkeep never does that as root: the file may be a system package's.
	// Only the real file's folder counts: an install writes through a link and leaves the link as it is.
	const real = realOf(path);

	if (appimage && !canReplace(real)) {
		const problem = MESSAGES.lockedFolder(tilde(dirname(real), home));

		return opts.scan
			? { suggestion: { ...fileProblem(path, home, problem, source), locked: true }, searched: false }
			: { problem };
	}

	// A catalogue app found where its table installs it is that app: the tested table, and no name search.
	// Two apps that install there (VS Code and another "code") are not told apart by the path, and a wrong pick would
	// replace one with the other.
	const entries = (ctx.catalogue ?? []).filter((e) => e.dest && expandHome(e.dest, home) === path);
	const entry = entries.length === 1 ? entries[0] : undefined;
	const carried = fileSource(path, ctx);
	const listed = opts.scan ? undefined : ctx.specs.find((s) => s.dest && expandHome(s.dest, home) === path);

	// A listed app's own file, whichever other app of its source may be gone.
	if (listed) {
		return { suggestion: fileProblem(path, home, MESSAGES.alreadyInList(listed.name), source), searched: false };
	}

	const menu = menuNameOf(path, opts.owners ?? entryOwners(ctx.paths));
	const bare = bareName(base);
	const own = plainNames([bare, stem(bare, NO_RELEASE)]);
	const inMenu = plainNames([menu ?? ""]);

	/** Whether the file goes by the listed app's name; one that only carries its source may have been packed with it. */
	const fitsApp = (s: AppSpec) => {
		const names = [...own, ...inMenu];

		return (
			[...plainNames([s.key, s.name])].some((n) => names.includes(n)) ||
			(carried !== null && namesThisApp(carried, new Set(names)))
		);
	};

	// A scan never asks about the list's own apps.
	const gone = opts.scan ? [] : ctx.specs.filter((s) => isGone(s, home));
	const same = ctx.specs.filter((s) => sameSource(carried, s));

	if (carried && same.some((s) => gone.includes(s))) {
		const app = await whichApp(carried, same, ctx);

		if (app && "problem" in app) {
			return { suggestion: fileProblem(path, home, app.problem, source), searched: false };
		}

		// Behind a link the path names two places, and an update or a restore would have to guess which one is the app's.
		if (app && gone.includes(app) && [path, dirname(path)].some((p) => lstatSync(p).isSymbolicLink())) {
			const problem = MESSAGES.movedLink(app.name, tilde(path, home));

			return { suggestion: fileProblem(path, home, problem, source), searched: false };
		}

		// Never started here: the person has not said yet that it is the app.
		const suggestion =
			app === null
				? fileProblem(path, home, MESSAGES.movedUnclear(same.map((s) => s.name).join(", ")), source)
				: gone.includes(app)
					? movedTo(app, path, home, fitsApp(app) ? undefined : doubtOf(carried))
					: fileProblem(path, home, MESSAGES.alreadyInList(app.name), source);

		return { suggestion, searched: false };
	}

	const named = keyOf(bareName(base));
	const lost = gone.find((s) => s.key === named || s.key === entry?.key);

	// It names no source at all: its name is no proof, and neither is the place a catalogue table would install to.
	if (lost && !carried) {
		const problem = MESSAGES.movedOther(lost.name, String(lost.dest));

		return { suggestion: fileProblem(path, home, problem, source), searched: false };
	}

	if (entry && !gone.some((s) => s.key === entry.key)) {
		const r = await fromCatalogue(entry, ctx, opts.asset, !opts.scan);
		const found = r.suggestions[0];

		if (found) {
			return { suggestion: { ...found, source, path }, rate: refusalOf(r.rate, entry.repo), searched: false };
		}

		// A used-up rate limit is passed on, so a scan stops asking GitHub.
		return {
			suggestion: fileProblem(path, home, r.problem ?? MESSAGES.unknownSource(base), source),
			rate: refusalOf(r.rate, entry.repo),
			searched: false,
		};
	}

	const file = { path, appimage };
	const info = carried && namesThisApp(carried, new Set([...own, ...inMenu])) ? carried : null;

	if (appimage && !info) {
		// A menu entry may start a program for something else (a browser's web app), so the file's own name goes first.
		const byFile = namedInCatalogue(base, own, ctx);
		const matches = byFile.length > 0 ? byFile : namedInCatalogue(base, inMenu, ctx);

		if (matches.length > 1 && !carried) {
			return { suggestion: fileProblem(path, home, MESSAGES.unknownSource(base), source), searched: false };
		}

		const guess =
			(matches.length === 1 && matches[0] ? await fromNamed(matches[0], path, ctx, source, opts) : null) ??
			(carried ? await fromDoubted(carried, path, menu, ctx, source, opts) : null);

		if (guess) {
			return { ...guess, searched: false };
		}
	}

	if (info && "zsync" in info) {
		const z = await fromZsync(info.zsync, path, ctx, source, !opts.scan);

		return { suggestion: "problem" in z ? fileProblem(path, home, z.problem, source) : z.suggestion, searched: false };
	}

	const embedded = info?.repo ?? null;
	let repo = embedded;
	let searched = false;

	if (!repo && entries.length > 1) {
		return { suggestion: fileProblem(path, home, MESSAGES.unknownSource(base), source), searched };
	}

	if (!repo) {
		searched = true;
		const s = await searchRepo(bareName(base), ctx);

		if ("problem" in s) {
			return s.rate
				? { suggestion: refusedFile(path, s.problem, ctx, source), rate: "search", searched }
				: { suggestion: fileProblem(path, home, s.problem, source), searched };
		}

		if ("none" in s) {
			return {
				suggestion: fileProblem(path, home, MESSAGES.unknownSource(base), source),
				searched,
			};
		}

		repo = s.repo;
	}

	const from: RepoOpts = {
		asset: opts.asset,
		file,
		source,
		confidence: embedded ? "sure" : "guess",
		found: embedded ? MESSAGES.appImageNamesSource() : MESSAGES.guessedFromFileName(repo),
		probe: !opts.scan,
		forge: info?.forge,
	};

	const r = await fromPublished(repo, info?.asset, ctx, from);

	if ("problem" in r) {
		// A guessed repo without a release for this machine was not the right guess.
		const problem = embedded || r.rate ? r.problem : MESSAGES.unknownSource(base);

		return { suggestion: fileProblem(path, home, problem, source), rate: refusalOf(r.rate, repo), searched };
	}

	return { suggestion: embedded ? r.suggestion : { ...r.suggestion, doubt: from.found }, searched };
}

/**
 * An AppImage as the one catalogue app of its name, its table pointed at the file where it is: always a guess, since a
 * name proves nothing. Null when that app ships no AppImage for this machine.
 */
async function fromNamed(
	entry: AppSpec,
	path: string,
	ctx: DiscoverCtx,
	source: Suggestion["source"],
	opts: { asset?: string; scan?: boolean },
): Promise<{ suggestion: Suggestion; rate?: Refusal } | null> {
	if (entry.kind !== "appimage") {
		return null;
	}

	const doubt = MESSAGES.namedLikeCatalogue(entry.name);
	const spec = { ...entry, dest: tilde(path, ctx.paths.home) };
	const r = await fromCatalogue(spec, ctx, opts.asset, false, doubt);
	const found = r.suggestions[0];

	if (!found || found.spec.kind !== "appimage") {
		return null;
	}

	const p =
		opts.scan || entry.probe === false
			? null
			: await probeVersion(path, entry.version_args ?? ["--version"], { run: ctx.run });

	const suggestion: Suggestion = {
		...found,
		installed: p && "version" in p ? p.version : null,
		source,
		path,
		confidence: "guess",
		doubt,
	};

	if (ctx.specs.some((s) => s.key === entry.key)) {
		suggestion.problem = MESSAGES.alreadyInList(entry.name);
	}

	return { suggestion, rate: refusalOf(r.rate, entry.repo) };
}

/** fromRepo with the publisher's own file pattern to pick the file; one the latest release no longer matches is passed over. */
async function fromPublished(
	repo: string,
	pattern: string | undefined,
	ctx: DiscoverCtx,
	from: RepoOpts,
): Promise<RepoResult> {
	const r = await fromRepo(repo, ctx, pattern ? { ...from, pattern } : from);

	return "problem" in r && pattern && !r.rate ? fromRepo(repo, ctx, from) : r;
}

/** What is said of a file whose update information names another app than the file does. */
const doubtOf = (info: UpdateInfo) => MESSAGES.sourceOfAnotherName("zsync" in info ? info.zsync : info.repo);

/**
 * What update information that names another app leads to, as a guess that says so; null when it leads nowhere, and a
 * row without a source when GitHub refused to say. The row
 * is called what the file is, by its menu entry (menu) or its own name, so nobody reads the other app's name as found.
 */
async function fromDoubted(
	info: UpdateInfo,
	path: string,
	menu: string | null,
	ctx: DiscoverCtx,
	source: Suggestion["source"],
	opts: { asset?: string; scan?: boolean },
): Promise<{ suggestion: Suggestion; rate?: Refusal } | null> {
	const doubt = doubtOf(info);

	const r =
		"zsync" in info
			? await fromZsync(info.zsync, path, ctx, source, !opts.scan)
			: await fromPublished(info.repo, info.asset, ctx, {
					asset: opts.asset,
					file: { path, appimage: true },
					source,
					probe: !opts.scan,
					forge: info.forge,
				});

	if ("problem" in r) {
		const rate = refusalOf(r.rate, "repo" in info ? info.repo : undefined);

		// GitHub refused: the name search would only find a repo whose releases it refuses too.
		return rate ? { suggestion: refusedFile(path, r.problem, ctx, source), rate } : null;
	}

	const why = `${doubt} ${r.suggestion.why.replace(`${MESSAGES.appImageNamesSource()} `, "")}`;

	const name = menu ?? (displayName(bareName(path)) || r.suggestion.spec.name);
	const listed = new Set(ctx.specs.map((s) => s.key));
	// A name with no Latin letter or digit makes no key of its own, only the "app" every such name gets.
	const keyed = [name, bareName(path)].find((n) => /[a-z0-9]/i.test(n));
	const key = keyed ? keyOf(keyed) : freeKey(keyOf(name), listed);
	const spec = { ...r.suggestion.spec, key, name };
	const problem = listed.has(key) ? MESSAGES.alreadyInList(name) : undefined;

	return { suggestion: { ...r.suggestion, spec, confidence: "guess", doubt, why, problem } };
}

/** Answers the owner's paste: a repo, a link to one, or a file; each suggestion says what else keeps the app up to date. */
export async function suggest(
	input: string,
	ctx: DiscoverCtx,
	asset?: string,
): Promise<{ suggestions: Array<Suggestion>; problem?: string }> {
	const r = await suggestFor(input, ctx, asset);

	return { ...r, suggestions: await withAlso(r.suggestions, ctx) };
}

/**
 * The manager's own table (uv, pipx, npm, cargo) in place of a release table for a tool that manager installed: when
 * dest is a link into the tool's folder, since an install writes through the link and would replace the program inside
 * the manager's folder behind its back (uv would still list the old version, and its next upgrade undo the update); or
 * when a bare name was typed, nothing is at dest and a manager has a tool of that name (pipx's httpie, not the desktop
 * app the catalogue calls httpie). A repo, a link or a file still gets its release when nothing is in its way.
 */
async function managedInstead(input: string, spec: AppSpec, ctx: DiscoverCtx): Promise<Suggestion | null> {
	if (!RELEASE_KINDS.has(spec.kind) || !spec.dest) {
		return null;
	}

	const dest = expandHome(spec.dest, ctx.paths.home);
	const there = existsSync(dest);
	const linked = there && lstatSync(dest).isSymbolicLink() ? realpathSync(dest) : null;
	const text = input.trim().toLowerCase();

	if (there ? !linked : text.includes("/")) {
		return null;
	}

	const tools = await managedSuggestions(ctx);

	return tools.find((s) => (linked ? linked.includes(`/${s.spec.name}/`) : s.spec.name.toLowerCase() === text)) ?? null;
}

/** suggest's answer before the other copies are looked up. */
async function suggestFor(
	input: string,
	ctx: DiscoverCtx,
	asset?: string,
): Promise<{ suggestions: Array<Suggestion>; problem?: string }> {
	const entry = inCatalogue(input, ctx.catalogue ?? [], forgeHosts(ctx));

	if (entry) {
		const managed = await managedInstead(input, entry, ctx);

		return managed ? { suggestions: [managed] } : fromCatalogue(entry, ctx, asset);
	}

	const online = await onlineEntry(input, ctx);

	if (online) {
		const managed = await managedInstead(input, online, ctx);

		if (managed) {
			return { suggestions: [managed] };
		}

		return fromCatalogue(online, ctx, asset, true, MESSAGES.catalogueOnlineWhy());
	}

	const what = readInput(input, forgeHosts(ctx));

	if (!what) {
		// A bare name that is not in the catalogue may still be a tool one of the managers installed.
		const text = input.trim().toLowerCase();
		const tools = (await managedSuggestions(ctx)).filter((s) => s.spec.name.toLowerCase() === text);

		return tools.length > 0 ? { suggestions: tools } : { suggestions: [], problem: BAD_INPUT };
	}

	if ("repo" in what) {
		const r = await fromRepo(what.repo, ctx, { asset, forge: what.forge });

		if ("problem" in r) {
			return { suggestions: [], problem: r.problem };
		}

		return { suggestions: [(await managedInstead(input, r.suggestion.spec, ctx)) ?? r.suggestion] };
	}

	const r = await fromFile(what.file, ctx, { asset });

	return "problem" in r ? { suggestions: [], problem: r.problem } : { suggestions: [r.suggestion] };
}

// Leftovers: our own temp names, half a download, AppImageUpdate's old copy, and the owner's backups ("llama-server.bak-20260508", "x.old", "x~").
const SKIP_NAME =
	/\.backup-|\.upkeep-new$|\.(tmp|part|crdownload|zs-old)$|\.(bak|backup|old|orig|save|prev)([-._]|$)|~$/i;

/** How many programs that are no AppImage a scan looks at. AppImages are all listed. */
const MAX_SCAN = 40;

/** The GitHub repo a table names, in its repo field or as a github: latest source; empty when it names none. */
const repoOf = (c: AppSpec) => (c.repo ?? (c.latest?.startsWith("github:") ? c.latest.slice(7) : "")).toLowerCase();

/**
 * The catalogue's table for what was typed: an app's key or name, or its repo or github.com link, in any case. A
 * table that names its repo only in latest ("github:owner/name") is found by that repo too.
 */
function inCatalogue(
	input: string,
	catalogue: Array<AppSpec>,
	hosts: ReadonlyMap<string, ForgeKind>,
): AppSpec | undefined {
	const text = input.trim().toLowerCase();
	const read = readInput(input, hosts);
	const repo = read && "repo" in read ? read.repo.toLowerCase() : null;

	return catalogue.find(
		(c) => c.key.toLowerCase() === text || c.name.toLowerCase() === text || (repo !== null && repoOf(c) === repo),
	);
}

/** The kinds a table fetched from the catalogue online may have: each installs a release file into home, without root. */
const ONLINE_KINDS = new Set<AppKind>(["appimage", "archive", "file"]);

/**
 * The only fields a table fetched online may carry: what picks, places and reads a release file. A command (restart,
 * update, build, check), root (sudo, which a .deb or .rpm also needs) or closing a process (relaunch) comes only with
 * a version of Upkeep whose catalogue was reviewed.
 */
const ONLINE_FIELDS = new Set<string>([
	"key",
	"name",
	"kind",
	"repo",
	"forge",
	"asset",
	"asset_aarch64",
	"dest",
	"bins",
	"folder",
	"version_args",
	"meta_path",
	"probe",
	"note",
	"process",
]);

// The catalogue's list of keys online, by address, kept an hour: Add app asks for it once, not per name.
const indexes = new Map<string, { at: number; keys: Set<string> }>();
const INDEX_HOURS = 1;

/**
 * The keys the catalogue online holds, from <catalogueUrl>/index.txt (one key a line; a test keeps it equal to the
 * tables). Read at most once an hour per address; an empty set when it cannot be read, so nothing else is asked.
 */
async function onlineKeys(ctx: DiscoverCtx): Promise<Set<string>> {
	const url = ctx.catalogueUrl ?? "";
	const now = Date.now();
	const kept = indexes.get(url);

	if (kept && now - kept.at < INDEX_HOURS * 3_600_000) {
		return kept.keys;
	}

	let keys = new Set<string>();

	try {
		const r = await ctx.fetch(`${url}/index.txt`, { signal: AbortSignal.timeout(10_000) });

		if (r.ok) {
			keys = new Set(
				(await r.text())
					.split("\n")
					.map((l) => l.trim())
					.filter(Boolean),
			);
		}
	} catch {
		// unreachable: no keys, and the next Add app asks again
		return keys;
	}

	indexes.set(url, { at: now, keys });

	return keys;
}

/**
 * The catalogue's table for a bare name the shipped copy does not have, read from the repo: <catalogueUrl>/<key>.toml,
 * the key made of the name as keyOf makes one, so "Hydra Launcher" finds hydra-launcher but not hydralauncher. Only a
 * key on the public list (onlineKeys) is asked for, so a private name is never sent. Null for a link, a path, a table that does not load, one of another key, a kind other than an AppImage, archive or file,
 * or a field beyond ONLINE_FIELDS: only the shipped copy, reviewed with this version, may run a command or use root.
 * The fetch gives up after 10 s. Never throws.
 */
async function onlineEntry(input: string, ctx: DiscoverCtx): Promise<AppSpec | null> {
	const name = input.trim();

	if (!ctx.catalogueUrl || !/^[\w][\w .+-]*$/.test(name)) {
		return null;
	}

	const key = keyOf(name).replaceAll(/-+/g, "-").replaceAll(/^-|-$/g, "");

	// The name is matched against the public list here: one that is not on it never leaves this machine.
	if (!key || !(await onlineKeys(ctx)).has(key)) {
		return null;
	}

	try {
		const r = await ctx.fetch(`${ctx.catalogueUrl}/${encodeURIComponent(key)}.toml`, {
			signal: AbortSignal.timeout(10_000),
		});

		if (!r.ok) {
			return null;
		}

		const { apps, errors } = parseManifest(await r.text(), `catalogue/${key}.toml`);
		const table = apps[0];

		if (errors.length > 0 || apps.length !== 1 || !table || table.key !== key || !ONLINE_KINDS.has(table.kind)) {
			return null;
		}

		if (Object.keys(table).some((f) => !ONLINE_FIELDS.has(f))) {
			return null;
		}

		return table;
	} catch {
		return null;
	}
}

/**
 * A catalogue table as a suggestion, sure and taken as written. A release kind still asks GitHub for today's release
 * and asset (asset is the picker's choice, else the table's pattern); a source or command table needs no lookup. A
 * release table with no pattern for this machine's architecture is refused rather than given another arch's file.
 * probe false (a scan) neither opens the release's archive nor runs the installed program.
 */
async function fromCatalogue(
	entry: AppSpec,
	ctx: DiscoverCtx,
	asset?: string,
	probe = true,
	from = CATALOGUE_WHY,
): Promise<{ suggestions: Array<Suggestion>; problem?: string; rate?: boolean }> {
	const sure = { source: "catalogue" as const, confidence: "sure" as const, why: from };
	const pattern = assetFor(entry, ctx.arch);

	// A table tested on one architecture says nothing about the other's files: no pattern for this one, no offer.
	if (RELEASE_KINDS.has(entry.kind) && pattern === undefined) {
		return { suggestions: [], problem: MESSAGES.noAssetForArch(entry.name, ctx.arch ?? "x86_64") };
	}

	if (!entry.repo || !RELEASE_KINDS.has(entry.kind)) {
		// A release app found through latest (json:, links:), or a clone build that probes its dest (tmux), with
		// nothing at its dest yet would be skipped by every check: it lands in Ready to install, as a repo one does below.
		const clone = entry.kind === "source" && !entry.check && !entry.stage && !entry.dir;
		const absent = entry.dest !== undefined && !existsSync(expandHome(entry.dest, ctx.paths.home));
		const missing = absent && (RELEASE_KINDS.has(entry.kind) || clone);
		const spec = missing ? { ...entry, install_if_missing: true } : entry;
		const s: Suggestion = { spec, installed: null, latest: null, asset: null, alternatives: [], ...sure };

		if (ctx.specs.some((x) => x.key === entry.key)) {
			s.problem = MESSAGES.alreadyInList(entry.name);
		}
		// A tool that updates itself, or a build that reads its own check, cannot be installed by Upkeep the first
		// time: the card says it shows up once it is there. sh -c checks name no program to look for.
		else if (!missing && (await notThere(entry, ctx))) {
			s.why = `${from} ${MESSAGES.notInstalledYet(entry.name)}`;
		}

		return { suggestions: [s] };
	}

	// An asset the person picked is a name; the table's own asset is a pattern.
	const r = await fromRepo(entry.repo, ctx, {
		...(asset ? { asset } : { pattern }),
		versionArgs: entry.version_args,
		askVersion: entry.probe !== false,
		destCheck: false,
		forge: entry.forge,
		table: entry,
		probe,
	});

	if ("problem" in r) {
		// A table that installs a .deb or .rpm this machine cannot take (no dpkg, an image-based system): the same
		// repo's other files are looked at as for a repo typed in, so an AppImage, an archive or the other package
		// kind the machine does take. The answer is the repo's own, since the table's dest and sudo fit only its
		// package. A drafted build is not offered in its place.
		if (isPackage(entry.kind) && !asset && !r.rate && !(await takesPackage(ctx, entry.kind))) {
			const other = await fromRepo(entry.repo, ctx, { probe, forge: entry.forge });

			if (!("problem" in other) && other.suggestion.spec.kind !== "source") {
				return { suggestions: [other.suggestion] };
			}
		}

		// A scan that GitHub refuses still has the tested table; the check after adding reads its latest release.
		if (r.rate && !probe) {
			const s: Suggestion = { spec: entry, installed: null, latest: null, asset: null, alternatives: [], ...sure };

			return { suggestions: [s], rate: true };
		}

		return { suggestions: [], problem: r.problem, rate: r.rate };
	}

	// No release file runs here, so the catalogue's table cannot install it: the drafted build stays a guess.
	if (r.suggestion.spec.kind === "source") {
		return { suggestions: [r.suggestion] };
	}

	// A picked asset is kept as the pattern fromRepo made of its name, with the version a wildcard, so it still matches next release.
	const field = assetField(ctx.arch);
	const spec: AppSpec = { ...entry, [field]: asset ? (r.suggestion.spec[field] ?? pattern) : pattern };

	// Nothing at the table's dest yet: the app lands in Ready to install, as one added by repo does.
	if (entry.dest && !existsSync(expandHome(entry.dest, ctx.paths.home))) {
		spec.install_if_missing = true;
	}

	// A picked file whose name could not be made a pattern says so, as Add app does for a repo.
	const widen = asset && r.suggestion.why.includes(MESSAGES.patternNeedsWidening());
	const why = widen ? `${from} ${MESSAGES.patternNeedsWidening()}` : from;
	const folder = entry.folder ? expandHome(entry.folder, ctx.paths.home) : undefined;

	const other = entry.dest
		? otherAtDest(entry.kind, expandHome(entry.dest, ctx.paths.home), ctx.paths.home, folder)
		: null;

	const found: Suggestion = { ...r.suggestion, spec, ...sure, why };

	if (!found.problem && other) {
		found.problem = other;
	}

	return { suggestions: [found] };
}

/**
 * True when a command or check-reading source table's program is not on PATH. A check run through sh or bash names
 * no program, and a table with no check has none to look for: both are false, so nothing is claimed.
 */
async function notThere(entry: AppSpec, ctx: DiscoverCtx): Promise<boolean> {
	if (entry.kind !== "command" && entry.kind !== "source") {
		return false;
	}

	const bin = entry.check?.[0];

	if (!bin || bin === "sh" || bin === "bash") {
		return false;
	}

	return (await which(ctx, bin)) === null;
}

/** Whether one argument of a table names the tool: as a whole word, so "yt-dlp" is not found inside "yt-dlp-extra". */
const mentions = (arg: string, name: string) =>
	new RegExp(`(^|[^A-Za-z0-9._-])${name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}($|[^A-Za-z0-9._-])`).test(
		arg,
	);

/**
 * One suggestion for each tool a manager (uv, pipx, npm, cargo) installed that the list does not track yet: by key, by
 * the process name, by a check or update that names the tool, by a latest source for the same package, or, for a
 * scoped npm package only, by a table named as the package is without its scope (Claude Code for
 * @anthropic-ai/claude-code, whose table reads a text: source). A bare name never matches a table's name: cargo's
 * ripgrep is a copy of its own beside an archive table named ripgrep. The manager's own record names the source, so each is sure. The latest version is left for the check after adding.
 */
async function managedSuggestions(ctx: DiscoverCtx): Promise<Array<Suggestion>> {
	const out: Array<Suggestion> = [];
	const seen = new Map<string, { s: Suggestion; manager: string }>();

	for (const tool of await listTools(ctx.run, ctx.paths)) {
		const key = toolKey(tool.name);
		const spec = toolSpec(tool, key);
		const first = seen.get(key);

		// The same tool from a second manager (ruff from uv and from pipx): one row, and its card says so.
		if (first && first.manager !== tool.manager) {
			first.s.also = [...(first.s.also ?? []), MESSAGES.alsoOtherManager(tool.name, tool.manager)];
			continue;
		}

		if (!spec || first) {
			continue;
		}

		const tracked = ctx.specs.some(
			(s) =>
				s.key === key ||
				s.process?.toLowerCase() === key ||
				s.latest === spec.latest ||
				(tool.manager === "npm" &&
					tool.name.startsWith("@") &&
					toolKey(s.name) === toolKey(tool.name.replace(/^@[^/]+\//, ""))) ||
				[...(s.check ?? []), ...(s.update ?? [])].some((a) => mentions(a, tool.name)),
		);

		if (tracked) {
			continue;
		}

		const s: Suggestion = {
			spec,
			installed: tool.version,
			latest: null,
			asset: null,
			alternatives: [],
			source: "scan",
			confidence: "sure",
			why: MESSAGES.installedWith(tool.manager),
		};

		seen.set(key, { s, manager: tool.manager });
		out.push(s);
	}

	return out;
}

/**
 * Installed AppImages and binaries that are not in the list, and the tools uv, pipx, npm and cargo installed. AppImages
 * are also taken from where the person's menu entries start them. Nothing found is ever run or changed. A refusal by
 * GitHub ends the asking, not the scan: every file is still listed, and note says why some have no source.
 */
export async function scan(ctx: DiscoverCtx): Promise<{ suggestions: Array<Suggestion>; note?: string }> {
	const home = ctx.paths.home;
	const listed = new Set<string>();
	// Apps with no dest in the list (self-updating tools, by-hand ones) are known by name only.
	const known = new Set<string>();

	for (const s of ctx.specs) {
		for (const n of [s.key, s.process]) {
			if (n) {
				known.add(n.toLowerCase());
			}
		}

		// A source build's place targets are its installed files, though it has no dest (llama-server in ~/.local/bin).
		for (const p of s.place ?? []) {
			listed.add(expandHome(p.to, home));
		}

		if (!s.dest) {
			continue;
		}

		const dest = expandHome(s.dest, home);
		listed.add(dest);

		for (const f of installedFiles(s, dest, home)) {
			listed.add(f);
		}
	}

	const images: Array<string> = [];
	const programs: Array<string> = [];
	// By real path: a folder may be a link, and a menu entry may start a file one of the folders holds.
	const seen = new Set([...listed].map(realOf));

	const take = (p: string, imagesOnly = false) => {
		const n = basename(p);

		if (SKIP_NAME.test(n) || listed.has(p) || known.has(n.replace(/\.appimage$/i, "").toLowerCase())) {
			return;
		}

		let runs: boolean;

		try {
			const st = lstatSync(p);

			if (!st.isFile()) {
				return;
			}

			runs = (st.mode & 0o111) !== 0;
		} catch {
			return;
		}

		const start = head(p, 16);
		// A browser saves an AppImage without the execute bit; any other program without it is data.
		const image = isAppImage(start);

		if (seen.has(realOf(p)) || (!image && (imagesOnly || !runs || !isElf(start)))) {
			return;
		}

		seen.add(realOf(p));
		(image ? images : programs).push(p);
	};

	for (const dir of SCAN_DIRS) {
		const root = join(home, dir);

		try {
			for (const n of readdirSync(root).toSorted()) {
				take(join(root, n));
			}
		} catch {
			// not there
		}
	}

	const owners = entryOwners(ctx.paths);

	for (const p of [...owners.keys()].toSorted()) {
		take(p, true);
	}

	// The other programs a found catalogue app's archive brings (uvx beside uv) are that app, not apps of their own.
	const found = new Set([...images, ...programs]);
	const bundled = new Set<string>();

	for (const e of ctx.catalogue ?? []) {
		const dest = e.dest ? expandHome(e.dest, home) : "";

		if (!found.has(dest)) {
			continue;
		}

		for (const f of installedFiles(e, dest, home)) {
			bundled.add(f);
		}

		bundled.delete(dest);
	}

	const others = programs.filter((f) => !bundled.has(f));

	if (others.length > MAX_SCAN) {
		ctx.log(`Found ${others.length} programs; looking at the first ${MAX_SCAN}.`);
	}

	// Once GitHub refuses, it is not asked again: the refusal is repeated here, and each file gets what is known without it.
	const refused = new Set<Refusal>();
	const api = ctx.api ?? "https://api.github.com";

	const asking: DiscoverCtx = {
		...ctx,
		fetch: async (url, init) =>
			url.startsWith(api) && refused.has(url.includes("/search/") ? "search" : "releases")
				? new Response('{"message":"API rate limit exceeded"}', { status: 403 })
				: ctx.fetch(url, init),
	};

	const suggestions: Array<Suggestion> = [];
	let searchedLast = false;

	// AppImages first, so the few searches GitHub allows go to them.
	for (const f of [...images, ...others.slice(0, MAX_SCAN)]) {
		if (searchedLast && !refused.has("search")) {
			// oxlint-disable-next-line no-await-in-loop -- name searches run one at a time, with a pause between
			await Bun.sleep(ctx.searchGapMs ?? 300);
		}

		// oxlint-disable-next-line no-await-in-loop -- see above
		const r = await fromFile(f, asking, { scan: true, owners });

		if ("problem" in r) {
			continue;
		}

		suggestions.push(r.suggestion);
		searchedLast = r.searched;

		if (r.rate) {
			refused.add(r.rate);
		}
	}

	// cargo can put a crate's program in a scanned folder (cargo install --root ~/.local): its manager's table wins,
	// being sure, and the program is not offered twice. Only cargo: uv, pipx and npm leave scripts or links the scan
	// skips, so a program of the same name there is another app.
	// A catalogue package app (.deb, .rpm) lives outside home, where the file scan above never looks.
	for (const e of ctx.catalogue ?? []) {
		if (!isPackage(e.kind) || !e.dest || known.has(e.key) || listed.has(e.dest) || !existsSync(e.dest)) {
			continue;
		}

		// oxlint-disable-next-line no-await-in-loop -- one release lookup at a time, as the file scan does
		const r = await fromCatalogue(e, asking, undefined, false);
		const pkg = r.suggestions[0];

		if (pkg) {
			suggestions.push({ ...pkg, source: "scan", path: e.dest });
		}

		if (refusalOf(r.rate, e.repo)) {
			refused.add("releases");
		}
	}

	const managed = await managedSuggestions(ctx);
	const keys = new Set(managed.filter((m) => m.spec.update?.[0] === "cargo").map((m) => m.spec.key));

	const rows = [...suggestions.filter((x) => !keys.has(x.spec.key)), ...managed];

	const all = ownKeys(
		rows,
		ctx.specs.map((s) => s.key),
		home,
	);

	const note = refused.has("releases")
		? ctx.token
			? MESSAGES.scanLimited()
			: MESSAGES.scanLimitedSignedOut()
		: refused.has("search")
			? MESSAGES.searchesUsedUp()
			: undefined;

	if (note) {
		ctx.log(note);
	}

	return { suggestions: await withAlso(all, ctx), note };
}

/** key, or the first of key-2, key-3 and so on that taken does not hold. */
function freeKey(key: string, taken: ReadonlySet<string>): string {
	let free = key;

	for (let n = 2; taken.has(free); n++) {
		free = `${key}-${n}`;
	}

	return free;
}

/**
 * Where a found file's app comes from, to tell copies by; undefined when that is not known. Update information that
 * names another project (linuxdeploy's, left in by a publisher) is no source of its own: many apps carry the same one,
 * so there the name must match too.
 */
function sourceKey({ spec, path, problem, doubt }: Suggestion): string | undefined {
	const source = spec.repo?.toLowerCase() ?? spec.latest;

	if (!path || !source || problem) {
		return undefined;
	}

	const borrowed = doubt === MESSAGES.sourceOfAnotherName(spec.repo ?? source.replace(/^zsync:/, ""));

	return JSON.stringify(borrowed ? [source, spec.key] : [source]);
}

/**
 * Gives a key an earlier row or the list (listed) has a number, since a list holds each key once; a tool manager's row
 * always keeps its own, which its records are checked by. Files with one source are copies of one app (two versions
 * side by side), whatever their keys: each says where another is, so none starts ticked.
 */
function ownKeys(suggestions: Array<Suggestion>, listed: Array<string>, home: string): Array<Suggestion> {
	const taken = new Set(suggestions.flatMap((s) => (s.path ? [] : [s.spec.key])));
	const first = new Map<string, number>();
	const out: Array<Suggestion> = [];

	for (const [i, s] of suggestions.entries()) {
		let { key } = s.spec;
		let also = s.also;
		const same = sourceKey(s);
		const at = same === undefined ? undefined : first.get(same);
		const other = at === undefined ? undefined : out[at];

		if (at !== undefined && other?.path && s.path) {
			out[at] = { ...other, also: [...(other.also ?? []), MESSAGES.alsoFoundAt(tilde(s.path, home))] };
			also = [...(also ?? []), MESSAGES.alsoFoundAt(tilde(other.path, home))];
		} else if (same !== undefined) {
			first.set(same, i);
		}

		if (s.path) {
			// A row that is refused because the list has its key keeps that key.
			if (taken.has(key) || (!s.problem && listed.includes(key))) {
				key = freeKey(key, new Set([...taken, ...listed]));
			}

			taken.add(key);
		}

		out.push({ ...s, spec: { ...s.spec, key }, also });
	}

	return out;
}

/**
 * What else keeps this app up to date, as engine sentences: a Flatpak or Snap of it (from copies, read once by the
 * caller), or another table in specs on the same dest or repo. Read-only and cheap; the apt repository check, which
 * asks apt once per app, is Add app's alone.
 */
export function alsoOf(spec: AppSpec, specs: Array<AppSpec>, copies: SystemCopies, home: string): Array<string> {
	const also: Array<string> = [];
	const other = copiesOf(spec.key, spec.name, copies);

	if (other.flatpak) {
		also.push(MESSAGES.alsoFlatpak(spec.name, other.flatpak));
	}

	if (other.snap) {
		also.push(MESSAGES.alsoSnap(spec.name, other.snap));
	}

	const dest = spec.dest ? expandHome(spec.dest, home) : null;

	for (const x of specs) {
		if (x.key === spec.key) {
			continue;
		}

		if (dest && x.dest && expandHome(x.dest, home) === dest) {
			also.push(MESSAGES.alsoSameDest(x.name));
		} else if (spec.repo && x.repo?.toLowerCase() === spec.repo.toLowerCase()) {
			also.push(MESSAGES.alsoSameRepo(x.name));
		}
	}

	return also;
}

/**
 * Adds to each suggestion that can be added what else already keeps the app up to date: a Flatpak or Snap of it, an
 * apt repository for a package app, or a table in the list on the same repo or dest; and that its update needs root,
 * when it does. Read-only; the lists are read once. A warning only: the person may still add it, for two versions side by side.
 */
async function withAlso(suggestions: Array<Suggestion>, ctx: DiscoverCtx): Promise<Array<Suggestion>> {
	if (!suggestions.some((s) => !s.problem && !s.moved)) {
		return suggestions;
	}

	const copies = await readCopies(ctx);
	const home = ctx.paths.home;
	const out: Array<Suggestion> = [];

	for (const s of suggestions) {
		if (s.problem || s.moved) {
			out.push(s);
			continue;
		}

		const { spec } = s;
		// A note the suggestion came with (a second manager's copy) stays first.
		const also = [...(s.also ?? []), ...alsoOf(spec, ctx.specs, copies, home)];

		// oxlint-disable-next-line no-await-in-loop -- only a package app asks apt, one at a time
		if (isPackage(spec.kind) && (await aptRepoHas(ctx, spec.key))) {
			also.push(MESSAGES.alsoAptRepo(spec.key));
		}

		// With a line of its own the row starts unticked, so nothing is set to run as root without a look.
		if (spec.sudo || isPackage(spec.kind)) {
			also.push(MESSAGES.needsAdmin());
		}

		out.push(also.length > 0 ? { ...s, also } : s);
	}

	return out;
}
