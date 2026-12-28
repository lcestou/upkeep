import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { MESSAGES } from "../../shared/messages";
import type { SystemRow } from "../../shared/types";
import type { ProcessResult, RunOpts } from "../run";
import { claimLock, readHistory, releaseLock } from "../store";
import { ok, strictRun, tempHome } from "../testkit";
import { createExtras } from "./extras";
import {
	aptArgv,
	aptGetArgv,
	aptGetTrialArgv,
	dnfArgv,
	dnfNames,
	dnfReplaced,
	dnfTrialArgv,
	DPKG_LOCK_CHECK,
	installable,
	KERNEL_AND_DRIVER_IGNORE,
	outcomesAfter,
	planSteps,
	SUDO_CHECK,
	trialArgv,
	trialPackages,
	zypperArgv,
	zypperNames,
	zypperTrialArgv,
} from "./install";
import { updateExtras } from "./state";
import {
	APT_HELD,
	APT_LIST,
	DNF_LIST,
	DRIVER_GL,
	FLATPAK_INSTALLED,
	FLATPAK_RUNNING,
	FLATPAK_RUNTIMES,
	FLATPAK_UPDATES,
	MINT_LIST,
	RPM_VERSIONS,
	SOURCE_VERSIONS,
	ZYPPER_LIST,
} from "./system";
import type { SystemCheck } from "./system";

const fx = (name: string) => readFileSync(join(import.meta.dir, "fixtures", name), "utf8");
const GLOBS = KERNEL_AND_DRIVER_IGNORE.join(",");
const DISCORD = "flatpak:app/com.discordapp.Discord/x86_64/stable";
const PLATFORM = "flatpak:runtime/org.gnome.Platform/x86_64/51";

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("sysinstall");
});

afterEach(() => t.cleanup());

const missing: ProcessResult = { code: 127, stdout: "", stderr: "Executable not found in $PATH", timedOut: false };
const exit = (code: number, stdout = "", stderr = ""): ProcessResult => ({ code, stdout, stderr, timedOut: false });

/** A row as the check builds it; only what the install reads is given. */
const row = (
	id: string,
	source: SystemRow["source"],
	type: SystemRow["type"],
	name = id.split(":").at(-1) ?? id,
): SystemRow => ({
	id,
	source,
	name,
	type,
	installed: "1",
	latest: "2",
	running: false,
});

/** The trial run with the ticked perl only, as the box below sees it. */
const PERL_IGNORE = `${GLOBS},google-chrome-stable,libgphoto2,libnfs,libsoup3,openjdk-21,openjdk-8`;

/**
 * A Linux Mint machine, faked: the check reads the saved outputs; the pre-checks pass; the trial run lists perl only; every
 * install command exits 0. A list read after an install command ran lacks what it installed. over replaces any
 * answer by argv. Anything else throws, so nothing unplanned can reach a real process.
 */
function box(over: Map<string, ProcessResult | Promise<ProcessResult>> = new Map()) {
	let installed = false;

	return strictRun((argv: Array<string>, opts: RunOpts) => {
		const key = argv.join(" ");
		const o = over.get(key);

		if (o) {
			return o;
		}

		if (argv[0] === "cinnamon-spice-updater" || argv[0] === "snap") {
			return missing;
		}

		if (key === SUDO_CHECK.join(" ")) {
			return ok();
		}

		if (key === DPKG_LOCK_CHECK.join(" ")) {
			return exit(1);
		}

		if (argv[0] === "pkcheck") {
			return ok();
		}

		if (key === MINT_LIST.join(" ")) {
			return ok(installed ? fx("mint-list.txt").replace(/^security\s+perl\s.*$/m, "") : fx("mint-list.txt"));
		}

		if (key === trialArgv(PERL_IGNORE).join(" ")) {
			return ok("Inst perl [5.38.2-3.2ubuntu0.6] (5.38.2-3.2ubuntu0.7 Ubuntu:24.04/noble-updates [amd64])\n");
		}

		if (key === FLATPAK_UPDATES.join(" ")) {
			return ok(
				installed ? fx("flatpak-updates.txt").replace(/^app\/com\.discordapp.*\n/m, "") : fx("flatpak-updates.txt"),
			);
		}

		if (key === FLATPAK_RUNNING.join(" ")) {
			return ok("com.discordapp.Discord\n");
		}

		const saved: Array<[Array<string>, string]> = [
			[SOURCE_VERSIONS, "dpkg-sources.txt"],
			[FLATPAK_INSTALLED, "flatpak-list.txt"],
			[DRIVER_GL, "dpkg-gl.txt"],
			[FLATPAK_RUNTIMES, "flatpak-runtimes.txt"],
		];

		const hit = saved.find(([a]) => a.join(" ") === key);

		if (hit) {
			return ok(fx(hit[1]));
		}

		if (key === aptArgv(PERL_IGNORE).join(" ") || argv.slice(0, 2).join(" ") === "flatpak update") {
			opts.onLine?.("installing");
			installed = true;

			return ok();
		}

		return undefined;
	});
}

/** Extras with the list shown and installing switched on, checked once. */
async function shown(run: ReturnType<typeof box>["run"]) {
	updateExtras(t.paths, { system: "show", systemInstall: true });
	const x = createExtras({ paths: t.paths, run, now: () => new Date("2026-11-12T10:00:00Z") });
	await x.idle();

	return x;
}

/** The command a System install would run for these rows, as the person is shown it. */
const plan = (x: Awaited<ReturnType<typeof shown>>, ids: Array<string>) => x.planSystem(ids).commands;
const isRootInstall = (argv: Array<string>) => argv[0] === "sudo" && argv[2] === "mintupdate-cli";

test("a Flatpak step that failed for one app leaves the apps it did update as done", () => {
	const rows = [
		row("flatpak:app/a", "flatpak", "app"),
		row("flatpak:app/b", "flatpak", "app"),
		row("apt:perl", "apt", "security"),
	];

	const failed = new Map(rows.map((r) => [r.id, "exited 1"]));
	const after = { rows: rows.slice(1, 2), problem: null, glMissing: null, packages: "mint" as const };
	const status = (a: typeof after | SystemCheck) => outcomesAfter(rows, failed, a).map((o) => o.status);

	// apt can leave a package half configured and off the list, so its row keeps the failure.
	expect(status(after)).toEqual(["done", "failed", "failed"]);
	// A list that could not be read proves nothing.
	expect(status({ ...after, rows: [], problem: { code: "failed", command: "flatpak", detail: "x" } })).toEqual([
		"failed",
		"failed",
		"failed",
	]);
});

test("apt runs through mintupdate-cli as root, always with --keep-configuration and the kernel and driver globs in -i", () => {
	const rows = [
		row("apt:perl", "apt", "security"),
		row("apt:libsoup3", "apt", "security"),
		{ ...row("apt:linux-6.8.0-150", "apt", "kernel"), note: "update-manager-only" as const },
		{ ...row("apt:nvidia-graphics-drivers-580", "apt", "driver"), note: "update-manager-only" as const },
	];

	// Ticking the kernel and the driver changes nothing: they are not installable and stay in -i.
	const steps = planSteps(rows, ["apt:perl", "apt:linux-6.8.0-150", "apt:nvidia-graphics-drivers-580"], "mint");
	expect(steps).toHaveLength(1);
	expect(steps[0]?.ids).toEqual(["apt:perl"]);
	expect(steps[0]?.argv).toEqual([
		"sudo",
		"-n",
		"mintupdate-cli",
		"upgrade",
		"-y",
		"--keep-configuration",
		"-i",
		"linux,linux-signed*,linux-meta*,linux-hwe*,nvidia-graphics-drivers-*,libsoup3,linux-6.8.0-150,nvidia-graphics-drivers-580",
	]);
	expect(trialArgv("x")).toEqual(["mintupdate-cli", "upgrade", "-d", "-y", "--keep-configuration", "-i", "x"]);
	// Every apt row ticked: -i still carries the globs.
	expect(planSteps(rows.slice(0, 2), ["apt:perl", "apt:libsoup3"], "mint")[0]?.argv.at(-1)).toBe(GLOBS);
});

test("Upkeep installs Update Manager's, apt's, dnf's and zypper's packages, Flatpak, Snap and Cinnamon, never a kernel, a driver or a pacman row", () => {
	expect(installable(row("apt:perl", "apt", "security"), "mint")).toBe(true);
	// Plain apt (Ubuntu, Debian) installs too, never a kernel or NVIDIA package by name.
	expect(installable(row("apt:perl.amd64", "apt", "security", "perl"), "apt")).toBe(true);
	expect(installable(row("apt:linux-image-generic.amd64", "apt", "package", "linux-image-generic"), "apt")).toBe(false);
	expect(installable(row("apt:libnvidia-gl-580.amd64", "apt", "package", "libnvidia-gl-580"), "apt")).toBe(false);
	expect(installable(row("dnf:bash.x86_64", "dnf", "package", "bash"), "dnf")).toBe(true);
	expect(installable(row("pacman:bash", "pacman", "package"), "pacman")).toBe(false);
	expect(installable(row("zypper:bash.x86_64", "zypper", "package", "bash"), "zypper")).toBe(true);
	expect(installable(row("apt:linux", "apt", "kernel"), "mint")).toBe(false);
	expect(installable(row("apt:nvidia-graphics-drivers-580", "apt", "driver"), "mint")).toBe(false);
	expect(installable(row(DISCORD, "flatpak", "app"), null)).toBe(true);
	expect(installable(row("snap:firefox", "snap", "snap"), null)).toBe(true);
	expect(installable(row("cinnamon:applet:a@b", "cinnamon", "applet"), null)).toBe(true);

	// Order: apt, Flatpak, Snap, then one Cinnamon update per spice type.
	const rows = [
		row("cinnamon:applet:a@b", "cinnamon", "applet"),
		row("cinnamon:applet:c@d", "cinnamon", "applet"),
		row("snap:firefox", "snap", "snap"),
		row(DISCORD, "flatpak", "app"),
		row("apt:perl", "apt", "security"),
	];

	expect(
		planSteps(
			rows,
			rows.map((r) => r.id),
			"mint",
		).map((s) => s.argv),
	).toEqual([
		aptArgv(GLOBS),
		["flatpak", "update", "-y", "--noninteractive", "app/com.discordapp.Discord/x86_64/stable"],
		["sudo", "-n", "snap", "refresh", "firefox"],
		["cinnamon-spice-updater", "--update", "applet"],
	]);
	expect(trialPackages("NOTE: simulation\nInst perl [1] (2)\nConf perl (2)\nRemv old [1]\n")).toEqual(["perl", "old"]);
});

test("a finished install runs apt before Flatpak in their own process groups, checks again, and writes history", async () => {
	const { run, calls } = box();
	const x = await shown(run);
	expect(x.snapshot().system.installable).toEqual([
		"apt:google-chrome-stable",
		"apt:libgphoto2",
		"apt:libnfs",
		"apt:libsoup3",
		"apt:openjdk-21",
		"apt:openjdk-8",
		"apt:perl",
		DISCORD,
		"flatpak:app/org.gimp.GIMP/x86_64/stable",
		PLATFORM,
	]);
	const ids = ["apt:perl", DISCORD];
	const commands = plan(x, ids);
	expect(commands).toEqual([
		aptArgv(PERL_IGNORE),
		["flatpak", "update", "-y", "--noninteractive", "app/com.discordapp.Discord/x86_64/stable"],
	]);
	expect(x.installSystem(ids, commands)).toEqual({ started: true });
	expect(x.installing()).toBe(true);
	await x.idle();
	expect(x.installing()).toBe(false);
	const ran = calls.map((c) => c.argv.join(" "));
	const apt = ran.indexOf(aptArgv(PERL_IGNORE).join(" "));
	const flatpak = ran.findIndex((c) => c.startsWith("flatpak update"));
	expect(apt).toBeGreaterThan(ran.indexOf(trialArgv(PERL_IGNORE).join(" ")));
	expect(flatpak).toBeGreaterThan(apt);

	for (const c of calls.filter((c) => c.argv[0] === "sudo" && c.argv[2] !== "true" && c.argv[2] !== "fuser")) {
		expect(c.opts).toMatchObject({ group: true, timeoutMs: 3_600_000 });
	}

	expect(calls.find((c) => c.argv[1] === "update")?.opts.group).toBe(true);
	const install = x.snapshot().system.install;
	expect(install?.refused).toBeNull();
	expect(install?.outcomes).toEqual([
		{ id: "apt:perl", name: "perl", from: "5.38.2-3.2ubuntu0.6", to: "5.38.2-3.2ubuntu0.7", status: "done" },
		{
			id: DISCORD,
			name: "Discord",
			from: "1.0.168",
			to: "1.0.169",
			status: "done",
			detail: MESSAGES.systemRestartApp(),
		},
	]);
	// The list was read again: the installed rows are gone.
	expect(x.snapshot().system.rows.map((r) => r.id)).not.toContain("apt:perl");
	expect(x.snapshot().system.rows.map((r) => r.id)).not.toContain(DISCORD);
	const history = readHistory(t.paths, 10);
	// Newest first, as History lists them.
	expect(history.map((h) => [h.key, h.result])).toEqual([
		[`system:${DISCORD}`, "updated"],
		["system:apt:perl", "updated"],
	]);
	expect(history[0]?.runId).toMatch(/-system$/);
	const log = readFileSync(join(t.paths.state, "logs", `${history[0]?.runId}.log`), "utf8");
	expect(log).toContain(`Running ${aptArgv(PERL_IGNORE).join(" ")}`);
	expect(log).toContain("installing");
	// Its own lock is given back.
	expect(existsSync(join(t.paths.state, "run.lock"))).toBe(false);
	// Done forgets the result for every window and browser; a stale start time forgets nothing.
	const at = install?.at ?? "";
	expect(x.dismiss("system", "2000-01-01T00:00:00.000Z")).toEqual({ ok: false });
	expect(x.snapshot().system.install).toBeDefined();
	expect(x.dismiss("system", at)).toEqual({ ok: true });
	expect(x.snapshot().system.install).toBeUndefined();
	expect(x.dismiss("system", at)).toEqual({ ok: false });
});

test("a row still listed after its step ran is failed, and a timed-out step names its command", async () => {
	const ignore = `${GLOBS},google-chrome-stable,libgphoto2,libnfs,openjdk-21,openjdk-8,perl`;

	const { run, calls } = box(
		new Map([
			[
				"snap refresh --list",
				ok("Name     Version  Rev  Size  Publisher  Notes\nfirefox  150.0    1    1MB   mozilla**  -\n"),
			],
			["snap list", ok("Name     Version\nfirefox  149.0\n")],
			["sudo -n snap refresh firefox", { code: 137, stdout: "", stderr: "", timedOut: true }],
			[trialArgv(ignore).join(" "), ok("Inst libsoup-3.0-0 [1] (2)\n")],
			// It exits 0 whatever apt did: mintupdate-cli throws apt's exit code away.
			[aptArgv(ignore).join(" "), ok()],
		]),
	);

	const x = await shown(run);
	const ids = ["snap:firefox", "apt:libsoup3"];
	expect(x.installSystem(ids, plan(x, ids))).toEqual({ started: true });
	await x.idle();
	expect(x.snapshot().system.install?.outcomes.map((o) => [o.id, o.status, o.detail])).toEqual([
		["apt:libsoup3", "failed", MESSAGES.systemStillPending()],
		["snap:firefox", "failed", MESSAGES.systemTimedOut("sudo -n snap refresh firefox")],
	]);
	expect(calls.find((c) => c.argv.join(" ") === "sudo -n snap refresh firefox")?.opts).toMatchObject({
		group: true,
		timeoutMs: 1_800_000,
	});
	expect(readHistory(t.paths, 10).map((h) => h.result)).toEqual(["failed", "failed"]);
});

test("the trial run refuses a kernel or NVIDIA package, and the root install never starts", async () => {
	const trial = ok(
		"Inst perl [1] (2)\nInst linux-image-6.8.0-150-generic (6.8.0-150.150 Ubuntu:24.04/noble-updates [amd64])\nInst libnvidia-gl-580 [580.178] (580.182)\n",
	);

	const { run, calls } = box(new Map([[trialArgv(PERL_IGNORE).join(" "), trial]]));
	const x = await shown(run);
	expect(x.installSystem(["apt:perl"], plan(x, ["apt:perl"]))).toEqual({ started: true });
	await x.idle();
	expect(x.snapshot().system.install).toMatchObject({
		refused: MESSAGES.systemTrialNamesRestart("linux-image-6.8.0-150-generic, libnvidia-gl-580"),
		outcomes: [],
	});
	expect(calls.some((c) => isRootInstall(c.argv))).toBe(false);
	expect(readHistory(t.paths, 10)).toEqual([]);
	expect(existsSync(join(t.paths.state, "run.lock"))).toBe(false);
});

test("pre-checks refuse with a sentence and run nothing: sudo, the dpkg lock, polkit, a changed list", async () => {
	const cases: Array<[Map<string, ProcessResult>, Array<string>, string]> = [
		[
			new Map([[SUDO_CHECK.join(" "), exit(1, "", "sudo: a password is required")]]),
			["apt:perl"],
			MESSAGES.systemSudo(),
		],
		[
			new Map([[DPKG_LOCK_CHECK.join(" "), exit(0, "", "/var/lib/dpkg/lock-frontend: 4242")]]),
			["apt:perl"],
			MESSAGES.systemAptBusy(),
		],
		[
			new Map([[DPKG_LOCK_CHECK.join(" "), exit(1, "", "sudo: fuser: command not found")]]),
			["apt:perl"],
			MESSAGES.systemAptBusy(),
		],
		[
			new Map([[`pkcheck --action-id org.freedesktop.Flatpak.runtime-update --process ${process.pid}`, exit(1)]]),
			[DISCORD, PLATFORM],
			MESSAGES.systemPolkit(),
		],
	];

	for (const [over, ids, reason] of cases) {
		const { run, calls } = box(over);
		// oxlint-disable-next-line no-await-in-loop -- each case gets its own extras, one after another
		const x = await shown(run);
		expect(x.installSystem(ids, plan(x, ids))).toEqual({ started: true });
		// oxlint-disable-next-line no-await-in-loop -- as above
		await x.idle();
		expect(x.snapshot().system.install?.refused).toBe(reason);
		expect(calls.some((c) => isRootInstall(c.argv) || c.argv.slice(0, 2).join(" ") === "flatpak update")).toBe(false);
	}

	// What runs must be what was shown.
	const { run } = box();
	const x = await shown(run);
	expect(x.installSystem(["apt:perl"], [["sudo", "-n", "mintupdate-cli", "upgrade", "-y"]])).toEqual({
		started: false,
		reason: MESSAGES.systemListChanged(),
	});
	expect(x.installSystem(["apt:linux"], [])).toEqual({ started: false, reason: MESSAGES.systemNothing() });
});

test("installing is off unless switched on, and a lock another run holds is never released by a refused System install", async () => {
	const { run } = box();
	updateExtras(t.paths, { system: "show" });
	const off = createExtras({ paths: t.paths, run, now: () => new Date() });
	await off.idle();
	expect(off.snapshot().system.installable).toBeUndefined();
	expect(off.planSystem(["apt:perl"])).toEqual({ commands: [], reason: MESSAGES.systemNothing() });
	expect(off.installSystem(["apt:perl"], [])).toEqual({ started: false, reason: MESSAGES.systemNothing() });

	const x = await shown(run);
	// The engine's own lock, under the same pid.
	expect(claimLock(t.paths)).toBe(true);
	const lock = join(t.paths.state, "run.lock");
	const held = readFileSync(lock, "utf8");
	expect(x.installSystem(["apt:perl"], plan(x, ["apt:perl"]))).toEqual({
		started: false,
		reason: MESSAGES.reasonBusy(),
	});
	expect(readFileSync(lock, "utf8")).toBe(held);
	// Released under another owner, it stays; only its own owner frees it.
	releaseLock(t.paths, process.pid, "system");
	expect(readFileSync(lock, "utf8")).toBe(held);
	releaseLock(t.paths);
	expect(existsSync(lock)).toBe(false);
	// While a System install holds it, the engine cannot claim it.
	expect(x.installSystem(["apt:perl"], plan(x, ["apt:perl"]))).toEqual({ started: true });
	expect(claimLock(t.paths)).toBe(false);
	releaseLock(t.paths);
	expect(existsSync(lock)).toBe(true);
	await x.idle();
	expect(existsSync(lock)).toBe(false);
});

test("Update Manager's own priority updates come with any apt install, since mintupdate-cli ignores -i for them", () => {
	const rows = [
		row("apt:perl", "apt", "security"),
		row("apt:mintupdate", "apt", "package"),
		row("apt:mint-upgrade-info", "apt", "package"),
	];

	const steps = planSteps(rows, ["apt:perl"], "mint");
	expect(steps[0]?.ids.toSorted()).toEqual(["apt:mint-upgrade-info", "apt:mintupdate", "apt:perl"]);
	expect(steps[0]?.argv.at(-1)).toBe(GLOBS);
	// Nothing apt ticked: they do not come along.
	expect(planSteps(rows, [], "mint")).toEqual([]);
});

test("a trial run that failed, checked nothing, or removes a package refuses; a sudoers rule refusing fuser is sudo", async () => {
	const cases: Array<[Map<string, ProcessResult>, string]> = [
		[
			new Map([
				[
					trialArgv(PERL_IGNORE).join(" "),
					exit(0, "Inst perl [1] (2)\n", "E: Could not get lock /var/lib/dpkg/lock-frontend"),
				],
			]),
			MESSAGES.systemTrialFailed("E: Could not get lock /var/lib/dpkg/lock-frontend"),
		],
		[
			new Map([[trialArgv(PERL_IGNORE).join(" "), ok("NOTE: This is only a simulation!\n")]]),
			MESSAGES.systemTrialFailed("NOTE: This is only a simulation!"),
		],
		[
			new Map([[trialArgv(PERL_IGNORE).join(" "), ok("Inst perl [1] (2)\nRemv libfoo1 [1]\n")]]),
			MESSAGES.systemTrialRemoves("libfoo1"),
		],
		[new Map([[DPKG_LOCK_CHECK.join(" "), exit(1, "", "sudo: a password is required")]]), MESSAGES.systemSudo()],
	];

	for (const [over, refused] of cases) {
		rmSync(join(t.paths.state), { recursive: true, force: true });
		const { run, calls } = box(over);
		// oxlint-disable-next-line no-await-in-loop -- each case is its own install
		const x = await shown(run);
		expect(x.installSystem(["apt:perl"], plan(x, ["apt:perl"]))).toEqual({ started: true });
		// oxlint-disable-next-line no-await-in-loop -- each case is its own install
		await x.idle();
		expect(x.snapshot().system.install?.refused).toBe(refused);
		expect(calls.some((c) => isRootInstall(c.argv))).toBe(false);
	}
});

test("while an install runs, the group and its switch cannot be turned off, and it counts as installing to the end", async () => {
	let release: (() => void) | undefined;

	const slow = new Promise<ProcessResult>((r) => {
		release = () => r(ok());
	});

	const { run } = box(new Map([[aptArgv(PERL_IGNORE).join(" "), slow]]));
	const x = await shown(run);
	expect(x.installSystem(["apt:perl"], plan(x, ["apt:perl"]))).toEqual({ started: true });
	await Bun.sleep(20);
	expect(x.installing()).toBe(true);
	expect(x.setSettings({ system: "off" }).system).toBe("show");
	expect(x.setSettings({ systemInstall: false }).systemInstall).toBe(true);
	expect(x.snapshot().system.phase).toBe("installing");
	release?.();
	await x.idle();
	expect(x.installing()).toBe(false);
	expect(x.setSettings({ system: "off" }).system).toBe("off");
});

/** apt list --upgradable on an Ubuntu box with no Update Manager: less and tzdata. */
const UBUNTU_LIST = [
	"Listing...",
	"less/noble-updates,noble-security 590-2ubuntu2.1 amd64 [upgradable from: 590-2ubuntu2]",
	"tzdata/noble-updates,noble-security 2026e-0ubuntu0.24.04.1 all [upgradable from: 2024a-2ubuntu1]",
	"",
].join("\n");

const UBUNTU_SPECS = ["less:amd64", "tzdata"];

/** An Ubuntu machine, faked as box() fakes Mint: no mintupdate-cli, apt's list, a clean simulation, every install exiting 0. */
function ubuntu(over: Map<string, ProcessResult> = new Map()) {
	let installed = false;

	return strictRun((argv: Array<string>) => {
		const key = argv.join(" ");
		const o = over.get(key);

		if (o) {
			return o;
		}

		if (key === SUDO_CHECK.join(" ")) {
			return ok();
		}

		if (key === DPKG_LOCK_CHECK.join(" ")) {
			return exit(1);
		}

		if (key === APT_LIST.join(" ")) {
			return ok(installed ? "Listing...\n" : UBUNTU_LIST);
		}

		if (key === aptGetTrialArgv(UBUNTU_SPECS).join(" ")) {
			return ok("Inst less [1] (2)\nInst tzdata [1] (2)\n");
		}

		if (key === aptGetArgv(UBUNTU_SPECS).join(" ")) {
			installed = true;

			return ok();
		}

		return missing;
	});
}

test("on plain apt, the ticked packages install through apt-get --only-upgrade, keeping edited config, after a clean simulation", async () => {
	const { run, calls } = ubuntu();
	const x = await shown(run);
	const ids = x.snapshot().system.rows.map((r) => r.id);
	expect(ids).toEqual(["apt:less.amd64", "apt:tzdata.all"]);
	expect(x.snapshot().system.installable).toEqual(ids);
	expect(plan(x, ids)).toEqual([aptGetArgv(UBUNTU_SPECS)]);
	expect(x.installSystem(ids, plan(x, ids))).toEqual({ started: true });
	await x.idle();
	expect(x.snapshot().system.install?.outcomes.map((o) => [o.id, o.status])).toEqual([
		["apt:less.amd64", "done"],
		["apt:tzdata.all", "done"],
	]);
	expect(calls.some((c) => c.argv.join(" ") === aptGetArgv(UBUNTU_SPECS).join(" "))).toBe(true);
});

test("a package apt-mark holds is not offered, since apt then installs none of the ticked ones", async () => {
	const list = `${UBUNTU_LIST}held/noble-updates 2 amd64 [upgradable from: 1]\nlibx/noble-updates 2 i386 [upgradable from: 1]\n`;

	const { run } = ubuntu(
		new Map([
			[APT_LIST.join(" "), ok(list)],
			[APT_HELD.join(" "), ok("held\nlibx:i386\n")],
		]),
	);

	const x = await shown(run);
	const ids = x.snapshot().system.rows.map((r) => r.id);
	expect(ids).toEqual(["apt:less.amd64", "apt:tzdata.all"]);
	x.installSystem(ids, plan(x, ids));
	await x.idle();
	expect(x.snapshot().system.install?.refused).toBeNull();
});

test("with no fuser to ask, the lock check steps aside: apt-get refuses a held lock itself", async () => {
	const { run, calls } = ubuntu(new Map([[DPKG_LOCK_CHECK.join(" "), exit(1, "", "sudo: fuser: command not found")]]));
	const x = await shown(run);
	const ids = x.snapshot().system.rows.map((r) => r.id);
	expect(x.installSystem(ids, plan(x, ids))).toEqual({ started: true });
	await x.idle();
	expect(x.snapshot().system.install?.refused ?? null).toBeNull();
	expect(calls.some((c) => c.argv.join(" ") === aptGetArgv(UBUNTU_SPECS).join(" "))).toBe(true);
});

test("on plain apt, a simulation that names a kernel, removes a package or fails, or a changed list, refuses before root runs", async () => {
	const trial = aptGetTrialArgv(UBUNTU_SPECS).join(" ");

	const cases: Array<[Map<string, ProcessResult>, string]> = [
		[
			new Map([[trial, ok("Inst less [1] (2)\nInst linux-image-6.8.0-99-generic (1)\n")]]),
			MESSAGES.systemTrialNamesRestart("linux-image-6.8.0-99-generic"),
		],
		[new Map([[trial, ok("Inst less [1] (2)\nRemv libold1 [1]\n")]]), MESSAGES.systemTrialRemoves("libold1")],
		[
			new Map([[trial, exit(100, "", "E: Unable to locate package less")]]),
			MESSAGES.systemTrialFailed("E: Unable to locate package less"),
		],
	];

	for (const [over, refused] of cases) {
		rmSync(join(t.paths.state), { recursive: true, force: true });
		const { run, calls } = ubuntu(over);
		// oxlint-disable-next-line no-await-in-loop -- each case is its own install
		const x = await shown(run);
		const ids = x.snapshot().system.rows.map((r) => r.id);
		expect(x.installSystem(ids, plan(x, ids))).toEqual({ started: true });
		// oxlint-disable-next-line no-await-in-loop -- each case is its own install
		await x.idle();
		expect(x.snapshot().system.install?.refused).toBe(refused);
		expect(calls.some((c) => c.argv[4] === "apt-get" && c.argv[0] === "sudo")).toBe(false);
	}

	// The list read again before the install no longer matches the rows shown.
	rmSync(join(t.paths.state), { recursive: true, force: true });
	let reads = 0;

	const { run } = strictRun((argv: Array<string>) => {
		const key = argv.join(" ");

		if (key === SUDO_CHECK.join(" ")) {
			return ok();
		}

		if (key === DPKG_LOCK_CHECK.join(" ")) {
			return exit(1);
		}

		if (key === APT_LIST.join(" ")) {
			return ok(
				reads++ === 0
					? UBUNTU_LIST
					: `${UBUNTU_LIST}nano/noble-updates 7.2-2ubuntu0.2 amd64 [upgradable from: 7.2-2build1]\n`,
			);
		}

		return missing;
	});

	const x = await shown(run);
	const ids = x.snapshot().system.rows.map((r) => r.id);
	expect(x.installSystem(ids, plan(x, ids))).toEqual({ started: true });
	await x.idle();
	expect(x.snapshot().system.install?.refused).toBe(MESSAGES.systemListChanged());
});

// Fedora 45 and openSUSE Leap 16.0, as their tools printed it on 2026-11-16 with curl and tzdata put back a version.
const FEDORA_LIST = [
	"Upgrades",
	"curl.x86_64    8.21.0-9.fc45 updates",
	"libcurl.x86_64 8.21.0-9.fc45 updates",
	"tzdata.noarch  2026f-1.fc45  updates",
	"",
].join("\n");

const FEDORA_SPECS = ["curl.x86_64", "libcurl.x86_64", "tzdata.noarch"];

const FEDORA_TRIAL = [
	"Updating and loading repositories:",
	"Repositories loaded.",
	"Package              Arch   Version         Repository      Size",
	"Upgrading:",
	" curl                x86_64 0:8.21.0-9.fc45 updates    487.9 KiB",
	"   replacing curl    x86_64 0:8.21.0-6.fc45 fedora     487.9 KiB",
	" libcurl             x86_64 0:8.21.0-9.fc45 updates      1.1 MiB",
	"   replacing libcurl x86_64 0:8.21.0-6.fc45 fedora       1.1 MiB",
	" tzdata              noarch 0:2026f-1.fc45  updates      1.3 MiB",
	"   replacing tzdata  noarch 0:2026c-2.fc45  fedora       1.2 MiB",
	"",
	"Transaction Summary:",
	" Upgrading:          3 packages",
	" Replacing:          3 packages",
	"",
	"Operation aborted by the user.",
	"",
].join("\n");

/** A Fedora machine: dnf's list and rpm's versions, dnf's trial answered no (exit 1), every install exiting 0. */
function fedora(over: Map<string, ProcessResult> = new Map()) {
	let installed = false;

	return strictRun((argv: Array<string>) => {
		const key = argv.join(" ");
		const o = over.get(key);

		if (o) {
			return o;
		}

		if (key === SUDO_CHECK.join(" ")) {
			return ok();
		}

		if (key === DNF_LIST.join(" ")) {
			return installed ? ok() : exit(100, FEDORA_LIST);
		}

		if (key === RPM_VERSIONS.join(" ")) {
			return ok("curl.x86_64\t8.21.0-6.fc45\n");
		}

		if (key === dnfTrialArgv(FEDORA_SPECS).join(" ")) {
			return exit(1, FEDORA_TRIAL);
		}

		if (key === dnfArgv(FEDORA_SPECS).join(" ")) {
			installed = true;

			return ok();
		}

		return missing;
	});
}

test("on Fedora, the ticked packages install through dnf upgrade with kernels and NVIDIA excluded, after a trial answered no", async () => {
	const { run, calls } = fedora();
	const x = await shown(run);
	const ids = x.snapshot().system.rows.map((r) => r.id);
	expect(ids).toEqual(["dnf:curl.x86_64", "dnf:libcurl.x86_64", "dnf:tzdata.noarch"]);
	expect(x.snapshot().system.installable).toEqual(ids);
	expect(plan(x, ids)).toEqual([dnfArgv(FEDORA_SPECS)]);
	expect(dnfArgv(FEDORA_SPECS)).toContain("--exclude=kernel*");
	expect(x.installSystem(ids, plan(x, ids))).toEqual({ started: true });
	await x.idle();
	expect(x.snapshot().system.install?.refused ?? null).toBeNull();
	expect(x.snapshot().system.install?.outcomes.map((o) => [o.id, o.status])).toEqual(ids.map((id) => [id, "done"]));
	expect(calls.some((c) => c.argv.join(" ") === dnfArgv(FEDORA_SPECS).join(" "))).toBe(true);
});

test("on Fedora, a trial that removes a package, names a kernel or fails, or a changed list, refuses before root runs", async () => {
	const trial = dnfTrialArgv(FEDORA_SPECS).join(" ");

	const removes = FEDORA_TRIAL.replace(
		"\nTransaction Summary:",
		"Removing:\n libold   x86_64 0:1.0-1.fc45 @System 1 KiB\n\nTransaction Summary:",
	);

	const kernel = FEDORA_TRIAL.replace(
		"Upgrading:\n",
		"Installing:\n kernel-core x86_64 0:6.20.1-200.fc45 updates 20 MiB\nUpgrading:\n",
	);

	const cases: Array<[Map<string, ProcessResult>, string]> = [
		[new Map([[trial, exit(1, removes)]]), MESSAGES.systemTrialRemoves("libold")],
		[new Map([[trial, exit(1, kernel)]]), MESSAGES.systemTrialNamesRestart("kernel-core")],
		// An upgrade that obsoletes another package removes it, though no Removing heading says so.
		[
			new Map([
				[
					trial,
					exit(
						1,
						FEDORA_TRIAL.replace(
							"   replacing tzdata ",
							"   replacing tzdata-legacy x86_64 0:1-1.fc45 @System 1 KiB\n   replacing tzdata ",
						),
					),
				],
			]),
			MESSAGES.systemTrialRemoves("tzdata-legacy"),
		],
		[
			new Map([[trial, exit(1, "", "Error: No match for argument: curl.x86_64")]]),
			MESSAGES.systemTrialFailed("Error: No match for argument: curl.x86_64"),
		],
		[new Map([[trial, exit(1, "Nothing to do.\n")]]), MESSAGES.systemTrialFailed("Nothing to do.")],
	];

	for (const [over, refused] of cases) {
		rmSync(join(t.paths.state), { recursive: true, force: true });
		const { run, calls } = fedora(over);
		// oxlint-disable-next-line no-await-in-loop -- each case is its own install
		const x = await shown(run);
		const ids = x.snapshot().system.rows.map((r) => r.id);
		expect(x.installSystem(ids, plan(x, ids))).toEqual({ started: true });
		// oxlint-disable-next-line no-await-in-loop -- each case is its own install
		await x.idle();
		expect(x.snapshot().system.install?.refused).toBe(refused);
		expect(calls.some((c) => c.argv.join(" ") === dnfArgv(FEDORA_SPECS).join(" "))).toBe(false);
	}

	// The list read again before the install names other packages than the rows shown.
	rmSync(join(t.paths.state), { recursive: true, force: true });
	let reads = 0;
	const { run, calls } = fedora(new Map());

	const changing: typeof run = async (argv, opts) =>
		argv.join(" ") === DNF_LIST.join(" ") && ++reads > 1
			? exit(100, "Upgrades\nbash.x86_64 5.3-1.fc45 updates\n")
			: run(argv, opts);

	const x = await shown(changing);
	const ids = x.snapshot().system.rows.map((r) => r.id);
	expect(x.installSystem(ids, plan(x, ids))).toEqual({ started: true });
	await x.idle();
	expect(x.snapshot().system.install?.refused).toBe(MESSAGES.systemListChanged());
	expect(calls.some((c) => c.argv.join(" ") === dnfArgv(FEDORA_SPECS).join(" "))).toBe(false);
});

const LEAP_LIST = [
	"S  | Repository      | Name     | Current Version   | Available Version | Arch",
	"---+-----------------+----------+-------------------+-------------------+-------",
	"v  | repo-oss (16.0) | curl     | 8.14.1-160000.2.2 | 8.14.1-160000.9.1 | x86_64",
	"v  | repo-oss (16.0) | libcurl4 | 8.14.1-160000.2.2 | 8.14.1-160000.9.1 | x86_64",
	"",
].join("\n");

const LEAP_NAMES = ["curl.x86_64", "libcurl4.x86_64"];

/** The names as zypper prints them in its dry run: no arch. */
const LEAP_PRINTED = ["curl", "libcurl4"];

const LEAP_TRIAL = [
	"Loading repository data...",
	"Reading installed packages...",
	"Resolving package dependencies...",
	"",
	"The following 2 packages are going to be upgraded:",
	"  curl libcurl4",
	"",
	"2 packages to upgrade.",
	"",
	"Package install size change:",
	"            |       1.4 MiB  required by packages that will be installed",
	"     670 B  |  -    1.4 MiB  released by packages that will be removed",
	"",
].join("\n");

/** An openSUSE machine: zypper's list, its dry run, every install exiting 0. */
function leap(over: Map<string, ProcessResult> = new Map()) {
	let installed = false;

	return strictRun((argv: Array<string>) => {
		const key = argv.join(" ");
		const o = over.get(key);

		if (o) {
			return o;
		}

		if (key === SUDO_CHECK.join(" ")) {
			return ok();
		}

		if (key === ZYPPER_LIST.join(" ")) {
			return ok(installed ? "No updates found.\n" : LEAP_LIST);
		}

		if (key === zypperTrialArgv(LEAP_NAMES).join(" ")) {
			return ok(LEAP_TRIAL);
		}

		if (key === zypperArgv(LEAP_NAMES).join(" ")) {
			installed = true;

			return ok();
		}

		return missing;
	});
}

test("on openSUSE, the ticked packages install through zypper update without recommends, after a clean dry run", async () => {
	const { run } = leap();
	const x = await shown(run);
	const ids = x.snapshot().system.rows.map((r) => r.id);
	expect(ids).toEqual(["zypper:curl.x86_64", "zypper:libcurl4.x86_64"]);
	expect(plan(x, ids)).toEqual([zypperArgv(LEAP_NAMES)]);
	expect(x.installSystem(ids, plan(x, ids))).toEqual({ started: true });
	await x.idle();
	expect(x.snapshot().system.install?.refused ?? null).toBeNull();
	expect(x.snapshot().system.install?.outcomes.map((o) => o.status)).toEqual(["done", "done"]);

	// A dry run that removes a package, or pulls a new kernel in, refuses.
	for (const [extra, refused] of [
		["The following package is going to be REMOVED:\n  libold1\n\n", MESSAGES.systemTrialRemoves("libold1")],
		[
			"The following NEW package is going to be installed:\n  kernel-default\n\n",
			MESSAGES.systemTrialNamesRestart("kernel-default"),
		],
	]) {
		rmSync(join(t.paths.state), { recursive: true, force: true });

		const trial = new Map([
			[zypperTrialArgv(LEAP_NAMES).join(" "), ok(LEAP_TRIAL.replace("\nThe following 2", `\n${extra}The following 2`))],
		]);

		const { run: r2, calls } = leap(trial);
		// oxlint-disable-next-line no-await-in-loop -- each case is its own install
		const y = await shown(r2);
		expect(y.installSystem(ids, plan(y, ids))).toEqual({ started: true });
		// oxlint-disable-next-line no-await-in-loop -- each case is its own install
		await y.idle();
		expect(y.snapshot().system.install?.refused).toBe(refused);
		expect(calls.some((c) => c.argv.join(" ") === zypperArgv(LEAP_NAMES).join(" "))).toBe(false);
	}
});

test("pacman rows, and kernel or NVIDIA rpm packages, are never installable", () => {
	const pkg = (source: SystemRow["source"], name: string): SystemRow => ({
		id: `${source}:${name}`,
		source,
		name,
		type: "package",
		installed: "1",
		latest: "2",
		running: false,
	});

	expect(installable(pkg("pacman", "less"), "pacman")).toBe(false);
	expect(installable(pkg("dnf", "less"), "dnf")).toBe(true);
	expect(installable(pkg("dnf", "kernel-tools"), "dnf")).toBe(false);
	expect(installable(pkg("zypper", "nvidia-gl-G06"), "zypper")).toBe(false);
	// A row from a list other than the one that answered is not installed with the other's tool.
	expect(installable(pkg("dnf", "less"), "zypper")).toBe(false);
	expect(dnfNames(FEDORA_TRIAL, /^Upgrading/)).toEqual(["curl", "libcurl", "tzdata"]);
	// A replacing line under an upgrade is the package's own old version, not a removal.
	expect(dnfReplaced(FEDORA_TRIAL)).toEqual([]);

	// The same with a name dnf wraps onto a line of its own.
	const wrapped =
		"Upgrading:\n some-very-long-package-name-for-fedora\n                     noarch 0:2-1.fc45 updates 1 KiB\n   replacing some-very-long-package-name-for-fedora noarch 0:1-1.fc45 @System 1 KiB\n";

	expect(dnfReplaced(wrapped)).toEqual([]);
	// The trials run in the C locale, since their headings are read.
	expect(dnfTrialArgv(["a"]).slice(0, 5)).toEqual(["sudo", "-n", "env", "LC_ALL=C", "dnf"]);
	expect(zypperTrialArgv(["a"]).slice(0, 5)).toEqual(["sudo", "-n", "env", "LC_ALL=C", "zypper"]);
	expect(zypperNames(LEAP_TRIAL, /upgraded/)).toEqual(LEAP_PRINTED);
});

test("sleep is held from before the first step until a system install ends", async () => {
	const b = box();
	const seen: Array<string> = [];

	const run = Object.assign(
		(argv: Array<string>, opts?: RunOpts) => {
			if (isRootInstall(argv)) {
				seen.push("install");
			}

			return b.run(argv, opts);
		},
		{
			start: (argv: Array<string>) => {
				seen.push(argv[0] ?? "");

				return {
					output: () => "",
					stop: async () => {
						seen.push("released");
					},
				};
			},
		},
	);

	const x = await shown(run);
	expect(x.installSystem(["apt:perl"], plan(x, ["apt:perl"]))).toEqual({ started: true });
	await x.idle();
	expect(seen).toEqual(["systemd-inhibit", "install", "released"]);
	expect(x.snapshot().system.install?.outcomes.map((o) => o.status)).toEqual(["done"]);
});
