// Which of a release's files run on this machine, told by their names. It imports neither discover nor a kind, so both can ask.
import type { AppKind } from "../shared/types";
import type { Arch } from "./arch";
import type { Asset } from "./github";

// "mac" and "win" only as whole words: Caddy ships caddy_2.11.9_mac_amd64.tar.gz, and "mac" inside a name ("emacs") is no system.
// Nor is "win" in a file that says linux too: there it is the app's own name (win-tool-linux-x64).
const OTHER_SYSTEM =
	/darwin|macos|osx|apple|(?:^|[-_.])mac(?:[-_.]|$)|windows|win(?:32|64|arm)|(?<!linux.*)(?:^|[-_.])win(?:[-_.]|$)(?!.*linux)|\.exe$|\.msi$|\.dmg$|\.pkg$|android|freebsd|netbsd|openbsd|illumos|solaris|emscripten|mingw|haiku|dragonfly|omnios/i;

const OTHER_ARCH =
	/arm64|aarch64|armv|arm-|armhf|armel|i[3-6]86|ia32|32-?bit|x86-32|x86(?![_.-]64)|[_-]386(?![0-9])|ppc64|powerpc|riscv|s390x|loong|mips/i;

// An asset that names this machine outright beats one that names no architecture.
// DB Browser for SQLite spells it x86.64.
const THIS_MACHINE = /x86[_.-]64|amd64|x64|64-?bit/i;

// An aarch64 build always says so: a release names its x86_64 build only by leaving the architecture out. A Debian
// package calls it arm64, an rpm aarch64.
const ARM = /aarch64|arm-?64/i;

// A package built for every architecture (a script, Python): it names none and runs on both.
const ANY_ARCH = /[_.](all|noarch)\.(deb|rpm)$/i;
const SIDE_FILE = /\.(sha256|sha512|sig|asc|zsync|sbom|json|txt|pem|minisig)$/i;

// A source rpm installs only its sources into rpmbuild, never the program. An Arch package is a tarball for pacman.
const OTHER_PACKAGE = /\.(apk|pacman|flatpak|snap|src\.rpm|pkg\.tar\.(zst|xz|gz))$/i;

// GNU tar opens gzip, xz, bzip2 and zstd archives itself; a 7z needs a tool most systems lack.
const UNOPENED = /\.7z$/i;
const TARBALL = /\.(tar\.gz|tgz|tar\.xz|txz|tar\.bz2|tbz2?|tar\.zst)$/i;

// A source tarball names no architecture, like most x86_64 builds, but holds no program (zen.source.tar.zst).
const SOURCE = /(^|[-_.])(source|sources|src|orig)[-_.]/i;
const TRIPLE = /x86_64-unknown-linux-(gnu|musl)$/i;

export type Candidate = { asset: Asset; kind: AppKind };

/** The installable kind of an asset name, "unopened" for an archive the installer cannot open, null for anything else. */
export function kindOf(name: string): AppKind | "unopened" | null {
	const n = name.toLowerCase();

	if (n.endsWith(".appimage")) {
		return "appimage";
	}

	if (n.endsWith(".deb")) {
		return "deb";
	}

	if (n.endsWith(".rpm")) {
		return "rpm";
	}

	if (TARBALL.test(n) || n.endsWith(".zip")) {
		return "archive";
	}

	if (UNOPENED.test(n)) {
		return "unopened";
	}

	// Zsh completions (_alacritty) have no extension either.
	if (n.startsWith("_")) {
		return null;
	}

	// A trailing ".3" is a version, not an extension; nor is an architecture (sops-v3.13.3.linux.amd64).
	if (
		!/\.[a-z][a-z0-9]*$/.test(n) ||
		/\.(amd64|arm64|x86_64|aarch64)$/.test(n) ||
		n.endsWith("-gh") ||
		TRIPLE.test(n)
	) {
		return "file";
	}

	return null;
}

/** Whether a name says which machine it is for. A source tarball, a zip of dashboards or an sbom says nothing. */
export const saysMachine = (name: string) => /linux/i.test(name) || THIS_MACHINE.test(name) || ARM.test(name);

/**
 * The kind order of the plan: AppImage, then gnu, musl and other archives, then a bare file, then a deb or rpm last. An
 * archive that names no machine comes after the bare files when another build does name one (marked): jq-1.8.2.zip
 * beside jq-linux-amd64 is the source. A musl archive comes after the plain ones when one of those names the machine
 * (glibc), since that is the glibc build.
 */
function rank(c: Candidate, release: { marked: boolean; glibc: boolean }): number {
	const n = c.asset.name.toLowerCase();

	if (c.kind === "appimage") {
		return 0;
	}

	if (c.kind === "archive") {
		if (release.marked && !saysMachine(n)) {
			return 4.5;
		}

		return n.includes("gnu") ? 1 : !n.includes("musl") ? 3 : release.glibc ? 3.5 : 2;
	}

	return c.kind === "file" ? 4 : 5;
}

/**
 * Whether a release file built for some architecture runs on arch. On x86_64 a name that names no architecture counts,
 * since that is how most releases ship it; on aarch64 only a name that says aarch64 or arm64, or a package built for
 * every architecture, so an unnamed x86_64 build is never installed on an arm64 machine.
 */
export const forArch = (name: string, arch: Arch) =>
	arch === "aarch64"
		? (ARM.test(name) && !NOT_ARM64.test(name.replace(ARM, ""))) || ANY_ARCH.test(name)
		: !OTHER_ARCH.test(name);

/** Another architecture's token, read with the arm64 name taken out: a file naming arm64 and armv7 is no arm64 build. */
// Whole tokens only: armv8 is arm64 itself, and "x64" or "x86" inside a longer word names no architecture.
const NOT_ARM64 =
	/armv[4-7]|armhf|armel|i[3-6]86|ia32|(?:^|[-_.])(?:x86_64|x86-64|amd64|x64|x86)(?:$|[-_.])|[_-]386(?![0-9])|ppc64|powerpc|riscv|s390x|loong|mips/i;

/**
 * The release's assets that run on Linux on arch, best first; prefer puts kinds that match what is on disk ahead. Of
 * two equal builds the one named as repo leads: brave-browser ships brave-origin, another product, beside its own.
 */
export function machineAssets(assets: Array<Asset>, prefer: Array<AppKind> = [], arch: Arch = "x86_64", repo?: string) {
	const candidates: Array<Candidate> = [];
	let unopened = false;

	for (const asset of assets) {
		const name = asset.name;

		if (OTHER_SYSTEM.test(name) || !forArch(name, arch) || SIDE_FILE.test(name) || OTHER_PACKAGE.test(name)) {
			continue;
		}

		if (SOURCE.test(name)) {
			continue;
		}

		const kind = kindOf(name);

		if (kind === "unopened") {
			unopened = true;
		} else if (kind) {
			candidates.push({ asset, kind });
		}
	}

	const builds = candidates.filter((c) => (c.kind === "archive" || c.kind === "file") && saysMachine(c.asset.name));

	const release = {
		marked: builds.length > 0,
		glibc: builds.some((c) => c.kind === "archive" && !/musl/i.test(c.asset.name)),
	};

	const own = repo?.split("/").at(-1)?.toLowerCase();
	const owned = (c: Candidate) => (own && c.asset.name.toLowerCase().startsWith(own) ? 0 : 1);
	const preferred = (c: Candidate) => (prefer.includes(c.kind) ? 0 : 1);
	const named = (c: Candidate) => ((arch === "aarch64" ? ARM : THIS_MACHINE).test(c.asset.name) ? 0 : 1);

	// Within a rank the shortest name is the plain build; variants add words (sciter, unattended, musl).
	const sorted = candidates.toSorted(
		(a, b) =>
			preferred(a) - preferred(b) ||
			rank(a, release) - rank(b, release) ||
			named(a) - named(b) ||
			owned(a) - owned(b) ||
			a.asset.name.length - b.asset.name.length,
	);

	return { candidates: sorted, unopened };
}
