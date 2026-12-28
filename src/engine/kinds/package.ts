import type { AppKind } from "../../shared/types";
import { asRoot } from "../run";
import type { Run } from "../run";

/** The kinds of app that install a system package from a GitHub release asset. */
export type PackageKind = "deb" | "rpm";

/** Whether an app kind is a system package; a .deb or .rpm needs root and keeps its old version's package as a restore point. */
export const isPackage = (k: AppKind): k is PackageKind => k === "deb" || k === "rpm";

/** The tool each package kind installs with; Add app offers a package only where its tool is on PATH. */
export const PACKAGE_TOOL = { deb: "dpkg", rpm: "rpm" } as const satisfies Record<PackageKind, string>;

/**
 * The argv that installs file as a package of this kind. One argv serves an install, an upgrade and a restore: dpkg -i
 * replaces any version, and rpm needs --oldpackage so a restore may go to an older one, and --replacepkgs so it may put
 * back the one that is still in: an update rpm refused before it changed anything (a missing package, a script that
 * failed) then goes back like any other. rpm 6 (Fedora) refuses a package
 * that carries no signature it knows, as most release pages' do not; the define is rpm 4's own rule, which still refuses
 * a damaged file. It is not wrapped in sudo here.
 */
export function packageInstall(kind: PackageKind, file: string): Array<string> {
	return kind === "deb"
		? [PACKAGE_TOOL.deb, "-i", file]
		: [PACKAGE_TOOL.rpm, "--define=_pkgverify_level digest", "-U", "--oldpackage", "--replacepkgs", file];
}

/** The package name a .deb file carries, or null when it cannot be read. */
async function debName(run: Run, file: string): Promise<string | null> {
	const named = await run(["dpkg-deb", "-f", file, "Package"], { timeoutMs: 30_000 });
	const name = named.stdout.trim();

	return named.code === 0 && /^[a-z0-9][a-z0-9+.-]+$/.test(name) ? name : null;
}

/**
 * What the package tool's own list says of the package in file, as one line to compare before and after an install that
 * failed: the same line means the tool gave up before it changed anything, as when apt holds its lock. Null when the
 * package is not there, is half set up, or is there in two versions.
 */
export async function packageRecord(run: Run, kind: PackageKind, file: string): Promise<string | null> {
	const timeoutMs = 30_000;

	if (kind === "deb") {
		const name = await debName(run, file);
		const r = name && (await run(["dpkg-query", "-W", "-f", "${db:Status-Status} ${Version}", name], { timeoutMs }));

		return r && r.code === 0 && r.stdout.startsWith("installed ") ? r.stdout.trim() : null;
	}

	const name = (await run([PACKAGE_TOOL.rpm, "-qp", "--qf", "%{NAME}", file], { timeoutMs })).stdout.trim();

	const r =
		name && (await run([PACKAGE_TOOL.rpm, "-q", "--qf", String.raw`%{NEVRA} %{INSTALLTIME}\n`, name], { timeoutMs }));

	const lines = r && r.code === 0 ? r.stdout.trim().split("\n") : [];

	return lines.length === 1 ? (lines[0] ?? null) : null;
}

/** dpkg's states of a package that is unpacked and not set up, which it and apt both call broken. */
const HALF_IN = /^(unpacked|half-installed|half-configured) *$/;

/**
 * True when a .deb needs packages this machine does not have, which are logged. dpkg finds out only after it has
 * replaced the old version's files, and with no restore point nothing brings those back, so apt is asked first: its
 * simulation needs no root and changes nothing. Anything else it says (no apt, a list it cannot read, a package
 * already half in, which its answer would be about) is left to dpkg.
 */
export async function lacksPackages(run: Run, file: string, log: (line: string) => void): Promise<boolean> {
	const name = await debName(run, file);

	if (!name) {
		return false;
	}

	const state = await run(["dpkg-query", "-W", "-f", "${db:Status-Status}", name], { timeoutMs: 30_000 });

	if (HALF_IN.test(state.stdout.trim())) {
		return false;
	}

	const plan = await run(["apt-get", "-s", "--no-install-recommends", "install", file], {
		env: { LC_ALL: "C" },
		timeoutMs: 60_000,
	});

	const lines = plan.stdout.split("\n");

	const needs = lines.flatMap((l) => {
		// A plan that works names what comes along; one that does not says what this package asks for.
		if (plan.code === 0) {
			const other = /^Inst ([^\s:]+)/.exec(l)?.[1];

			return other && other !== name ? [other] : [];
		}

		const asks = /^ ([^\s:]+)(?::\S+)? : (?:Pre-)?Depends: (.+)$/.exec(l);

		return asks?.[1] === name && asks[2] ? [asks[2]] : [];
	});

	if (needs.length === 0) {
		return false;
	}

	log(`${name} needs packages that are not installed: ${needs.join(", ")}. Install them first, then try again.`);

	return true;
}

/**
 * Takes out a .deb whose first install failed. dpkg fetches no dependencies: with one missing it leaves the package
 * unpacked but not set up, and apt then refuses every other install until that is repaired. Only a package that was
 * never set up on this machine is removed (dpkg keeps no Config-Version for it), so an update that failed, whose old
 * version was working, is left to its restore point. rpm checks dependencies first and needs none of this.
 */
export async function dropUnconfigured(run: Run, file: string, log: (line: string) => void): Promise<void> {
	const name = await debName(run, file);

	if (!name) {
		return;
	}

	const state = await run(["dpkg-query", "-W", "-f", "${db:Status-Status} ${Config-Version}", name], {
		timeoutMs: 30_000,
	});

	if (state.code !== 0 || !HALF_IN.test(state.stdout.trim())) {
		return;
	}

	const r = await run(asRoot([PACKAGE_TOOL.deb, "--remove", name], true), { timeoutMs: 600_000, onLine: log });

	log(
		r.code === 0
			? `Took ${name} out again. dpkg installs no dependencies: install the packages it names above, then try again.`
			: `Could not take ${name} out again. Run: sudo apt-get --fix-broken install`,
	);
}

/** The mount options of the file system that holds /usr, as util-linux prints them. */
export const USR_MOUNT = ["findmnt", "-n", "-o", "OPTIONS", "--target", "/usr"];

/**
 * True when /usr is mounted read-only: an image-based system (Fedora Silverblue and Kinoite, Bazzite, SteamOS, any
 * ostree or bootc system) whose packages change only as a whole image. A .deb or .rpm cannot install there, and the
 * package tool's own list (dnf on Silverblue) offers updates it cannot apply. A missing findmnt or an answer without
 * "ro" counts as writable, the common case.
 */
export async function readOnlyUsr(run: Run): Promise<boolean> {
	const r = await run(USR_MOUNT, { timeoutMs: 5000 });

	return r.code === 0 && r.stdout.trim().split(",").includes("ro");
}
