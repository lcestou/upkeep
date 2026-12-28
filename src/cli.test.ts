import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MESSAGES } from "./shared/messages";
import { checkLine, main, pickSure, powerAfter, stopOnSignal, thenOf, USAGE } from "./cli";
import { takeBackup, takePoint } from "./engine/backup";
import { createEngine } from "./engine/engine";
import type { EngineDeps } from "./engine/engine";
import {
	appendHistory,
	claimLock,
	loadState,
	readInflight,
	releaseLock,
	updateState,
	writeInflight,
} from "./engine/store";
import type { FetchLike } from "./engine/github";
import { localDay } from "./engine/status";
import { appState, realRun, recordingRun, script, tempHome } from "./engine/testkit";
import { isRecord } from "./engine/manifest";
import type { Suggestion } from "./shared/types";

/** A setup file as written: its apps text and settings open for the test to change, every other field as it was. */
type ExportDoc = Record<string, unknown> & { apps: string; settings: Record<string, unknown> };

/** One line of --json output, which is always an object. */
function jsonObject(line: string): Record<string, unknown> {
	const value: unknown = JSON.parse(line);

	if (!isRecord(value)) {
		throw new Error(`not a JSON object: ${line}`);
	}

	return value;
}

/** Reads an exported setup file back, failing the test when it lacks the apps text or the settings. */
function readExport(file: string): ExportDoc {
	const doc: unknown = JSON.parse(readFileSync(file, "utf8"));

	if (!isRecord(doc) || typeof doc["apps"] !== "string" || !isRecord(doc["settings"])) {
		throw new Error(`${file} is not a setup file`);
	}

	return { ...doc, apps: doc["apps"], settings: doc["settings"] };
}

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("cli");
});

afterEach(() => t.cleanup());

const MANIFEST = `
[apps.borg]
name = "BorgBackup"
kind = "file"
repo = "borgbackup/borg"
asset = 'borg-linux$'
dest = "~/.local/bin/borg"

[apps.bat]
name = "bat"
kind = "file"
repo = "sharkdp/bat"
asset = 'bat-linux$'
dest = "~/.local/bin/bat"
`;

const NEW_BORG = new TextEncoder().encode('#!/bin/bash\necho "borg 1.4.2"\n');

const fakeFetch: FetchLike = async (url) => {
	if (url.endsWith("borgbackup/borg/releases/latest")) {
		return Response.json({
			tag_name: "1.4.2",
			assets: [
				{ name: "borg-linux", browser_download_url: "https://dl.test/borg", size: NEW_BORG.length, digest: null },
			],
		});
	}

	if (url.endsWith("sharkdp/bat/releases/latest")) {
		return Response.json({ tag_name: "v0.26.1", assets: [{ name: "bat-linux" }] });
	}

	if (url === "https://dl.test/borg") {
		return new Response(NEW_BORG);
	}

	return new Response("", { status: 404 });
};

function deps(): EngineDeps {
	const seed = join(t.dir, "seed.toml");
	writeFileSync(seed, MANIFEST);
	script(join(t.paths.home, ".local/bin/borg"), 'echo "borg 1.4.1"');
	script(join(t.paths.home, ".local/bin/bat"), 'echo "bat 0.26.1"');

	// gh, the system's own lists (Flatpak, Snap, apt) and the journal read as not there: no test reads the machine it runs on.
	// busctl too, so no test can ever reach logind and suspend or power off the machine running it.
	const { run } = recordingRun(t.paths, (argv) =>
		["gh", "flatpak", "snap", "apt-cache", "journalctl", "busctl"].includes(argv[0] ?? "")
			? { code: argv[0] === "gh" ? 1 : 127, stdout: "", stderr: "", timedOut: false }
			: undefined,
	);

	mkdirSync(join(t.dir, "proc"), { recursive: true });

	return {
		paths: t.paths,
		seedManifest: seed,
		fetch: fakeFetch,
		run,
		now: () => new Date(),
		procRoot: join(t.dir, "proc"),
	};
}

test("check prints one line per app in the OK, UPDATE, BROKEN and SKIP shapes", async () => {
	const out: Array<string> = [];
	expect(await main(["check"], deps(), (l) => out.push(l))).toBe(0);
	expect(out.toSorted()).toEqual(["  OK:     bat 0.26.1", "  UPDATE: BorgBackup 1.4.1 -> 1.4.2"]);
});

test("check --json prints one AppState per line", async () => {
	const out: Array<string> = [];
	await main(["check", "--json"], deps(), (l) => out.push(l));
	const keys = out.map((l) => String(JSON.parse(l).key));
	expect(keys.toSorted()).toEqual(["bat", "borg"]);
});

test("check ends with a WATCH line, or a {key, watch} object, for an app with a sign since its update", async () => {
	const at = new Date(Date.now() - 3_600_000).toISOString();
	updateState(t.paths, (s) => {
		s.probation.bat = {
			at,
			from: "0.26.0",
			to: "0.26.1",
			restarts: {},
			failed: [],
			misses: 0,
			sign: "crash",
			crashes: 1,
		};
	});
	const out: Array<string> = [];
	await main(["check"], deps(), (l) => out.push(l));
	expect(out.at(-1)).toBe(`  WATCH:  bat 0.26.1 crashed 1 time since the update from 0.26.0 on ${localDay(at)}`);
	const json: Array<string> = [];
	await main(["check", "--json"], deps(), (l) => json.push(l));
	expect(JSON.parse(json.at(-1) ?? "")).toEqual({
		key: "bat",
		watch: { sign: "crash", from: "0.26.0", to: "0.26.1", at, crashes: 1 },
	});
});

test("restore: a package tool that fails is quoted, since no file keeps a restore's log", async () => {
	const d = deps();
	const file = join(t.dir, "borg_1.4.0_amd64.deb");
	writeFileSync(file, "d");
	await takePoint(t.paths, { key: "borg" }, "1.4.0", { package: "deb", file });
	const { run } = d;

	d.run = recordingRun(t.paths, (argv, opts) => {
		if (argv[0] !== "sudo") {
			return run(argv, opts);
		}

		opts.onLine?.("dpkg: error: dpkg frontend lock was locked by another process with pid 7");

		return { code: 2, stdout: "", stderr: "", timedOut: false };
	}).run;

	const out: Array<string> = [];
	expect(await main(["restore", "borg"], d, (l) => out.push(l))).toBe(1);
	expect(out[0]).toEndWith("[borg] dpkg: error: dpkg frontend lock was locked by another process with pid 7");
	expect(out.at(-1)).toBe("dpkg could not put 1.4.0 back. See the log.");
});

test("a release inside the wait: check says HELD, --all passes it by, and naming the app installs it", async () => {
	const d = deps();
	const fresh = new Date(Date.now() - 3_600_000).toISOString();
	d.fetch = async (url, init) => {
		const res = await fakeFetch(url, init);

		if (!url.endsWith("borgbackup/borg/releases/latest")) {
			return res;
		}

		return Response.json({ ...(await res.json()), published_at: fresh });
	};

	updateState(t.paths, (s) => {
		s.settings.waitDays = 3;
	});
	const out: Array<string> = [];
	expect(await main(["check"], d, (l) => out.push(l))).toBe(0);
	expect(out).toContain(
		`  HELD:   BorgBackup 1.4.1 -> 1.4.2 (offered from ${new Date(Date.parse(fresh) + 3 * 86_400_000).toLocaleDateString("sv-SE")})`,
	);
	const all: Array<string> = [];
	expect(await main(["install", "--all"], d, (l) => all.push(l))).toBe(1);
	expect(all).toContain("Nothing to install.");
	const named: Array<string> = [];
	expect(await main(["install", "borg"], d, (l) => named.push(l))).toBe(0);
	expect(named).toContain("[borg] done 1.4.2");
});

test("install updates, exits 0, then restore and history work", async () => {
	const d = deps();
	const out: Array<string> = [];
	expect(await main(["install", "borg"], d, (l) => out.push(l))).toBe(0);
	expect(out).toContain("[borg] done 1.4.2");
	expect((await realRun(t.paths)([join(t.paths.home, ".local/bin/borg")])).stdout).toBe("borg 1.4.2\n");
	const r: Array<string> = [];
	expect(await main(["restore", "borg"], d, (l) => r.push(l))).toBe(0);
	expect(r).toEqual(["Restored 1.4.1."]);
	const h: Array<string> = [];
	expect(await main(["history"], d, (l) => h.push(l))).toBe(0);
	expect(h[0]).toMatch(/ BorgBackup 1\.4\.2 to 1\.4\.1 Restored$/);
	// The update says how its download was checked.
	expect(h[1]).toMatch(/ BorgBackup 1\.4\.1 to 1\.4\.2 Updated \(size checked only\)$/);
	// A Cleanup row has no versions: it says what it freed.
	appendHistory(t.paths, [
		{
			runId: "c",
			at: "2026-11-14T00:00:00.000Z",
			key: "cleanup:trash",
			name: "trash",
			from: null,
			to: null,
			result: "cleaned",
			ms: 0,
			stages: {},
			freed: 2048,
		},
	]);
	const c: Array<string> = [];
	expect(await main(["history"], d, (l) => c.push(l))).toBe(0);
	expect(c[0]).toBe("2026-11-14T00:00:00.000Z trash freed 2048 bytes Cleaned");
	appendHistory(t.paths, [
		{
			runId: "d",
			at: "2026-11-15T00:00:00.000Z",
			key: "cleanup:autoremove",
			name: "autoremove",
			from: null,
			to: null,
			result: "cleaned",
			ms: 0,
			stages: {},
			freed: 0,
		},
	]);
	const e: Array<string> = [];
	expect(await main(["history"], d, (l) => e.push(l))).toBe(0);
	expect(e[0]).toBe("2026-11-15T00:00:00.000Z autoremove Cleaned");
	// The snapshot before a System install has no versions either; one taken reads as Taken.
	appendHistory(t.paths, [
		{
			runId: "s",
			at: "2026-11-16T00:00:00.000Z",
			key: "system:snapshot",
			name: "Timeshift",
			from: null,
			to: null,
			result: "updated",
			detail: "Snapshot 2026-11-16_00-00-00 taken before the system updates.",
			ms: 0,
			stages: {},
		},
	]);
	const s: Array<string> = [];
	expect(await main(["history"], d, (l) => s.push(l))).toBe(0);
	expect(s[0]).toBe(
		"2026-11-16T00:00:00.000Z Timeshift Taken Snapshot 2026-11-16_00-00-00 taken before the system updates.",
	);
	// An update that would not start and was undone reads as the window says it: Put back.
	appendHistory(t.paths, [
		{
			runId: "r",
			at: "2026-11-17T00:00:00.000Z",
			key: "fd",
			name: "fd",
			from: "10.5.1",
			to: "10.5.2",
			result: "rolled_back",
			ms: 0,
			stages: {},
		},
	]);
	const back: Array<string> = [];
	expect(await main(["history"], d, (l) => back.push(l))).toBe(0);
	expect(back[0]).toBe("2026-11-17T00:00:00.000Z fd 10.5.1 to 10.5.2 Put back");
});

test("install exits 1 when nothing could be installed, and a bad command line is a usage error", async () => {
	const out: Array<string> = [];
	expect(await main(["install", "bat"], deps(), (l) => out.push(l))).toBe(1);
	expect(out.at(-1)).toBe("Nothing to install.");
	const json: Array<string> = [];
	expect(await main(["install", "bat", "--json"], deps(), (l) => json.push(l))).toBe(1);
	expect(JSON.parse(json.at(-1) ?? "{}")).toEqual({ started: false, reason: "Nothing to install." });
	const d = deps();

	const usage = await Promise.all(
		[[], ["frobnicate"], ["install"], ["restore"], ["check", "extra"]].map(async (argv) => {
			const u: Array<string> = [];

			return { code: await main(argv, d, (l) => u.push(l)), u };
		}),
	);

	for (const { code, u } of usage) {
		expect(code).toBe(2);
		expect(u).toEqual([USAGE]);
	}

	expect(await main(["restore", "bat"], deps(), () => {})).toBe(1);
});

test("install says why a named app will not run, and a key that is not in the list makes it exit 1", async () => {
	const d = deps();

	const say = async (...argv: Array<string>) => {
		const out: Array<string> = [];

		return { code: await main(argv, d, (l) => out.push(l)), out };
	};

	expect(await say("install", "bat")).toEqual({ code: 1, out: ["  OK:     bat 0.26.1", "Nothing to install."] });
	expect(await say("install", "rg")).toEqual({ code: 1, out: ["No app rg in the list.", "Nothing to install."] });
	rmSync(join(t.paths.home, ".local/bin/bat"));
	const absent = "  SKIP:   bat is not installed; install_if_missing = true in its table lets Upkeep install it";
	expect(await say("install", "bat")).toEqual({ code: 1, out: [absent, "Nothing to install."] });
	expect((await say("check")).out).toContain("  SKIP:   bat Not found at ~/.local/bin/bat.");
	// The apps it does know still install; the exit code says not everything asked for happened.
	const mixed = await say("install", "borg", "rg");
	expect(mixed.code).toBe(1);
	expect(mixed.out[0]).toBe("No app rg in the list.");
	expect(mixed.out).toContain("[borg] done 1.4.2");
});

test("an option a command does not take is refused before anything runs, and --help prints the usage", async () => {
	const d = deps();
	const out: Array<string> = [];
	expect(await main(["install", "borg", "--dry-run"], d, (l) => out.push(l))).toBe(2);
	expect(out).toEqual(["install has no option --dry-run.", USAGE]);
	expect((await realRun(t.paths)([join(t.paths.home, ".local/bin/borg")])).stdout).toBe("borg 1.4.1\n");

	const helps = [["--help"], ["-h"], ["help"], ["export", "--help"], ["install", "--help"]];

	const asked = await Promise.all(
		helps.map(async (argv) => {
			const u: Array<string> = [];

			return { code: await main(argv, d, (l) => u.push(l)), u };
		}),
	);

	expect(asked).toEqual(helps.map(() => ({ code: 0, u: [USAGE] })));
	expect(existsSync("--help")).toBe(false);
});

test("an empty list says how to add an app, in check and in list", async () => {
	const d = deps();
	writeFileSync(d.seedManifest, "# empty\n");
	const out: Array<string> = [];
	expect(await main(["check"], d, (l) => out.push(l))).toBe(0);
	expect(await main(["list"], d, (l) => out.push(l))).toBe(0);
	expect(await main(["list", "--json"], d, (l) => out.push(l))).toBe(0);
	const hint = "No apps in the list yet. Add one: upkeep add <name|owner/repo|link|file>";
	expect(out).toEqual([hint, hint]);
});

test("a check GitHub's hourly limit stopped says when it starts over, and how to raise it without a sign-in", async () => {
	const d = deps();
	const reset = Math.floor(Date.now() / 1000) + 1800;
	const time = new Date(reset * 1000).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });

	const said = async (limit: number) => {
		d.fetch = async () =>
			new Response("API rate limit exceeded", {
				status: 403,
				headers: {
					"x-ratelimit-limit": String(limit),
					"x-ratelimit-remaining": "0",
					"x-ratelimit-reset": String(reset),
				},
			});
		const out: Array<string> = [];
		expect(await main(["check"], d, (l) => out.push(l))).toBe(0);

		return out.at(-1);
	};

	expect(await said(60)).toBe(
		`GitHub's hourly limit for this network is used up until ${time}. Run gh auth login, or paste a GitHub token in the window's Settings, to raise it to 5,000 an hour.`,
	);
	expect(await said(5000)).toBe(`GitHub's hourly limit for this network is used up until ${time}.`);
});

test("add takes a file by a path relative to the folder it runs in, and by its bare name", async () => {
	const d = deps();
	const here = process.cwd();
	mkdirSync(join(t.dir, "Downloads"));
	writeFileSync(join(t.dir, "Downloads/notes.txt"), "not a program");
	const said: Array<string> = [];

	try {
		process.chdir(t.dir);

		for (const input of ["./Downloads/notes.txt", "Downloads/notes.txt"]) {
			// oxlint-disable-next-line no-await-in-loop -- one working folder at a time
			expect(await main(["add", input], d, (l) => said.push(l))).toBe(1);
		}

		process.chdir(join(t.dir, "Downloads"));
		expect(await main(["add", "notes.txt"], d, (l) => said.push(l))).toBe(1);
	} finally {
		process.chdir(here);
	}

	expect(said).toHaveLength(3);
	expect(new Set(said)).toEqual(
		new Set(["notes.txt is not a program Upkeep can track (it is not a compiled binary or an AppImage)."]),
	);
});

test("checkLine marks an update that fixes a security problem", () => {
	const base = appState({ key: "x", name: "fd", installed: "1.0", latest: "1.1", status: "ready" });
	const fix = { ids: [{ id: "CVE-2026-0001", url: "https://www.cve.org/CVERecord?id=CVE-2026-0001" }] };
	expect(checkLine({ ...base, security: fix })).toBe("  UPDATE: fd 1.0 -> 1.1 (security fix: CVE-2026-0001)");
	expect(checkLine({ ...base, security: { ids: [] } })).toBe("  UPDATE: fd 1.0 -> 1.1 (security fix)");
	expect(checkLine(base)).toBe("  UPDATE: fd 1.0 -> 1.1");
});

test("checkLine maps problems to SKIP and BROKEN", () => {
	const base = appState({ key: "x", name: "tmux", installed: null, latest: null });
	expect(checkLine({ ...base, status: "problem", detail: "tmux will not start (/usr/local/bin/tmux)." })).toBe(
		"  BROKEN: tmux will not start (/usr/local/bin/tmux).",
	);
	expect(checkLine({ ...base, status: "problem", detail: "GitHub answered 404 for a/b." })).toBe(
		"  SKIP:   tmux GitHub answered 404 for a/b.",
	);
	expect(checkLine({ ...base, status: "fresh", versionless: true })).toBe("  OK:     tmux");
	expect(
		checkLine({ ...base, status: "ready", versionless: true, detail: "New versions in their marketplaces: a." }),
	).toBe("  UPDATE: tmux New versions in their marketplaces: a.");
	expect(checkLine({ ...base, status: "ready", versionless: true })).toBe("  UPDATE: tmux");
	// A held or skipped update is not one install --all would run.
	expect(checkLine({ ...base, status: "held", installed: "9.0.0", latest: "10.5.2", skipped: "10.5.2" })).toBe(
		"  HELD:   tmux 9.0.0 -> 10.5.2 (skipping 10.5.2)",
	);
	expect(
		checkLine({ ...base, status: "held", installed: "9.0.0", latest: "10.5.2", settles: "2026-11-27T08:00:00.000Z" }),
	).toBe("  HELD:   tmux 9.0.0 -> 10.5.2 (offered from 2026-11-27)");
	expect(
		checkLine({ ...base, status: "held", installed: "9.0.0", latest: "10.5.2", paused: "2026-12-09T08:00:00.000Z" }),
	).toBe("  HELD:   tmux 9.0.0 -> 10.5.2 (paused until 2026-12-09)");
	// A hold Upkeep put on a changed release says why.
	expect(checkLine({ ...base, status: "held", installed: "9.0.0", latest: "10.5.2", detail: "Why." })).toBe(
		"  HELD:   tmux 9.0.0 -> 10.5.2 Why.",
	);
});

test("hold on and off set and release an app's hold; an unknown key or a missing on/off is refused", async () => {
	const d = deps();
	const out: Array<string> = [];
	expect(await main(["hold", "bat", "on"], d, (l) => out.push(l))).toBe(0);
	expect(JSON.parse(readFileSync(join(t.paths.state, "state.json"), "utf8")).hold).toEqual({ bat: true });
	expect(await main(["hold", "bat", "off"], d, (l) => out.push(l))).toBe(0);
	expect(JSON.parse(readFileSync(join(t.paths.state, "state.json"), "utf8")).hold).toEqual({});
	expect(out).toEqual(["Holding bat.", "Released the hold on bat."]);
	const json: Array<string> = [];
	expect(await main(["hold", "nope", "off", "--json"], d, (l) => json.push(l))).toBe(1);
	expect(JSON.parse(json[0] ?? "{}")).toEqual({ key: "nope", held: false, ok: false });
	expect(await main(["hold", "nope", "off"], d, (l) => json.push(l))).toBe(1);
	expect(json[1]).toBe("No app nope in the list.");
	expect(await main(["hold", "bat"], d, () => undefined)).toBe(2);
});

test("pause sets an app's pause for days and off ends it; an unknown key or a bad count is refused", async () => {
	const d = deps();
	const out: Array<string> = [];
	expect(await main(["pause", "bat", "14"], d, (l) => out.push(l))).toBe(0);
	const until = loadState(t.paths).pause.bat ?? "";
	expect(Date.parse(until) - Date.now()).toBeGreaterThan(13.9 * 86_400_000);
	expect(out).toEqual([`Paused bat until ${new Date(until).toLocaleDateString("sv-SE")}.`]);
	expect(await main(["pause", "bat", "off"], d, (l) => out.push(l))).toBe(0);
	expect(out[1]).toBe("Resumed bat.");
	expect(loadState(t.paths).pause).toEqual({});
	const json: Array<string> = [];
	expect(await main(["pause", "bat", "7", "--json"], d, (l) => json.push(l))).toBe(0);
	expect(JSON.parse(json[0] ?? "{}")).toMatchObject({ key: "bat", ok: true });
	expect(await main(["pause", "nope", "7"], d, (l) => json.push(l))).toBe(1);
	expect(json[1]).toBe("No app nope in the list.");
	const counts = ["0", "366", "1.5", "soon", "0x7", "1e1", " 7 ", "+7", ""];
	const bad = await Promise.all(counts.map((n) => main(["pause", "bat", n], d, () => undefined)));
	expect(bad).toEqual(counts.map(() => 2));
	// A hold wins over a pause: pausing a held app is refused and says why.
	const held: Array<string> = [];
	expect(await main(["hold", "bat", "on"], d, (l) => held.push(l))).toBe(0);
	expect(await main(["pause", "bat", "7"], d, (l) => held.push(l))).toBe(1);
	expect(held[1]).toBe("bat is held. Release the hold first, then pause it.");
	expect(loadState(t.paths).pause).toEqual({});
	expect(await main(["pause", "bat"], d, () => undefined)).toBe(2);
});

test("a command whose setting cannot be written says why and exits 1, without a stack trace", async () => {
	const d = deps();
	// As a full disk does: every write of state.json fails.
	mkdirSync(join(t.paths.state, "state.json/in-the-way"), { recursive: true });
	const out: Array<string> = [];
	expect(await main(["pause", "bat", "7"], d, (l) => out.push(l))).toBe(1);
	expect(await main(["hold", "bat", "on", "--json"], d, (l) => out.push(l))).toBe(1);
	expect(out[0]).toMatch(/^E\w+: [^\n]*$/);
	expect(JSON.parse(out[1] ?? "{}")).toEqual({ ok: false, problems: [out[0]] });
});

test("install --auto with the wait on and a metered connection installs nothing, says why and exits 0", async () => {
	const d = deps();

	const power: EngineDeps["run"] = async (argv) => ({
		code: 0,
		stdout: argv.includes("Metered") ? "u 1" : "b false",
		stderr: "",
		timedOut: false,
	});

	mkdirSync(t.paths.state, { recursive: true });
	writeFileSync(
		join(t.paths.state, "state.json"),
		JSON.stringify({ settings: { waitUnmetered: true }, auto: { borg: true } }),
	);
	const out: Array<string> = [];
	expect(await main(["install", "--auto"], { ...d, power }, (l) => out.push(l))).toBe(0);
	expect(out.at(-1)).toBe("Automatic updates wait: the connection is metered.");
	const json: Array<string> = [];
	expect(await main(["install", "--auto", "--json"], { ...d, power }, (l) => json.push(l))).toBe(0);
	expect(JSON.parse(json.at(-1) ?? "{}")).toMatchObject({ started: false, wait: "metered" });
});

test("recover with another Upkeep's run holding the lock says so and exits 1, leaving the marker", async () => {
	const d = deps();

	const marker = {
		key: "borg",
		dest: "/x",
		backupVersion: null,
		tree: { step: "pause" as const, build: null, active: [], paused: [] },
	};

	writeInflight(d.paths, marker);
	mkdirSync(d.paths.state, { recursive: true });
	// The lock's holder is alive: its pid has a stat entry with the same start time.
	const proc = join(d.procRoot ?? "", "4242");
	mkdirSync(proc, { recursive: true });
	writeFileSync(join(proc, "stat"), "4242 (bun) S 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 777 0 0");
	writeFileSync(join(d.paths.state, "run.lock"), "4242 777");
	const out: Array<string> = [];
	expect(await main(["recover"], d, (l) => out.push(l))).toBe(1);
	expect(out).toEqual(["Another Upkeep run is in progress. Try again when it ends."]);
	expect(readInflight(d.paths)).toEqual(marker);
});

test("recover prints one line per app and exits 1 when one could not be put back", async () => {
	const out: Array<string> = [];
	expect(await main(["recover"], deps(), (l) => out.push(l))).toBe(0);
	expect(out).toEqual(["Nothing to recover."]);
	const d = deps();
	writeInflight(d.paths, {
		key: "borg",
		dest: "/x",
		backupVersion: "1.4.1",
		tree: { step: "pause", build: null, active: [], paused: [] },
	});
	const ok: Array<string> = [];
	expect(await main(["recover"], d, (l) => ok.push(l))).toBe(0);
	// Nothing was put back. 0.1.11 wrote this step over a folder half moved too, so it is not said that nothing changed.
	expect(ok).toEqual(["BorgBackup: An update was interrupted. Check that BorgBackup still starts."]);
	// Cut off before its restore point was taken: there is no version to name.
	writeInflight(d.paths, {
		key: "borg",
		dest: "/x",
		backupVersion: null,
		tree: { step: "pause", build: null, active: [], paused: [] },
	});
	const early: Array<string> = [];
	expect(await main(["recover"], d, (l) => early.push(l))).toBe(0);
	expect(early).toEqual(["BorgBackup: An update was interrupted. Check that BorgBackup still starts."]);
	writeInflight(d.paths, {
		key: "borg",
		dest: "/x",
		backupVersion: "9.9",
		tree: { step: "build", build: null, active: [], paused: [] },
	});
	const bad: Array<string> = [];
	expect(await main(["recover"], d, (l) => bad.push(l))).toBe(1);
	expect(bad).toEqual(["BorgBackup: could not be put back. See the log."]);
	expect(readInflight(d.paths)?.backupVersion).toBe("9.9");
});

test("recover puts an app of several programs back when an update was cut between two of them", async () => {
	const d = deps();
	const bin = join(d.paths.home, ".local/bin");
	const [one, two] = [join(bin, "one"), join(bin, "two")];
	mkdirSync(d.paths.config, { recursive: true });
	writeFileSync(
		join(d.paths.config, "apps.toml"),
		`[apps.one]\nname = "One"\nkind = "archive"\nrepo = "o/one"\nasset = 'one'\ndest = "~/.local/bin/one"\nbins = ["one", "two"]\n`,
	);
	script(one, "echo one 1.0");
	script(two, "echo two 1.0");
	await takeBackup(d.paths, { key: "one" }, "1.0", [one, two]);
	const old = readFileSync(one, "utf8");
	script(one, "echo one 2.0");
	writeInflight(d.paths, { key: "one", dest: one, backupVersion: "1.0", files: [one, two] });
	const out: Array<string> = [];
	expect(await main(["recover"], d, (l) => out.push(l))).toBe(0);
	expect(out).toEqual(["One: put back 1.0"]);
	expect(readFileSync(one, "utf8")).toBe(old);
	expect(readInflight(d.paths)).toBeNull();
});

test("recover names an app whose plain update was cut off, and the command that goes back", async () => {
	const d = deps();
	writeInflight(d.paths, { key: "bat", dest: join(t.paths.home, ".local/bin/bat"), backupVersion: "0.25.0" });
	const out: Array<string> = [];
	expect(await main(["recover"], d, (l) => out.push(l))).toBe(1);
	expect(out).toEqual([
		"bat: its update was interrupted. Check that it still starts. To go back to 0.25.0, run upkeep restore bat 0.25.0.",
	]);
	const again: Array<string> = [];
	expect(await main(["recover"], d, (l) => again.push(l))).toBe(0);
	expect(again).toEqual(["Nothing to recover."]);
	// A tool its manager was replacing may be gone: a check keeps its row by this marker, so only a check ends it.
	writeInflight(d.paths, { key: "bat", dest: "", backupVersion: "0.25.0" });
	expect(await main(["recover"], d, () => {})).toBe(1);
	expect(readInflight(d.paths)).toMatchObject({ key: "bat", backupVersion: "0.25.0" });
	writeInflight(d.paths, { key: "bat", dest: join(t.paths.home, ".local/bin/bat"), backupVersion: null });
	const json: Array<string> = [];
	expect(await main(["recover", "--json"], d, (l) => json.push(l))).toBe(1);
	expect(json.map((l) => jsonObject(l))).toEqual([
		{ busy: false, apps: [{ key: "bat", name: "bat", version: null, ok: false }] },
	]);
});

test("list reads apps.toml without a check; --json gives each app's table", async () => {
	const d = deps();
	const out: Array<string> = [];
	expect(await main(["list"], d, (l) => out.push(l))).toBe(0);
	expect(out).toEqual(["borg  BorgBackup  file  borgbackup/borg", "bat  bat  file  sharkdp/bat"]);
	const json: Array<string> = [];
	expect(await main(["list", "--json"], d, (l) => json.push(l))).toBe(0);
	expect(json.map((l) => jsonObject(l)["key"])).toEqual(["borg", "bat"]);
	writeFileSync(join(t.paths.config, "apps.toml"), "[apps.x]\nkind = 3\n");
	const bad: Array<string> = [];
	expect(await main(["list"], d, (l) => bad.push(l))).toBe(1);
	expect(bad[0]).toStartWith("apps.toml: ");
});

test("check names a table apps.toml cannot read and exits 1, after checking the rest", async () => {
	const d = deps();
	mkdirSync(t.paths.config, { recursive: true });
	writeFileSync(join(t.paths.config, "apps.toml"), "[apps.x]\nkind = 3\n");
	const out: Array<string> = [];
	expect(await main(["check"], d, (l) => out.push(l))).toBe(1);
	expect(out.at(-1)).toStartWith("apps.toml: ");
});

test("remove takes an app off the list and keeps the app; an unknown key is refused", async () => {
	const d = deps();
	const out: Array<string> = [];
	expect(await main(["remove", "bat"], d, (l) => out.push(l))).toBe(0);
	expect(out).toEqual(["Removed bat."]);
	expect(readFileSync(join(t.paths.home, ".local/bin/bat"), "utf8")).toContain("bat 0.26.1");
	const json: Array<string> = [];
	expect(await main(["remove", "nope", "--json"], d, (l) => json.push(l))).toBe(1);
	expect(JSON.parse(json[0] ?? "{}")).toMatchObject({ key: "nope", ok: false });
	const left: Array<string> = [];
	await main(["list"], d, (l) => left.push(l));
	expect(left).toEqual(["borg  BorgBackup  file  borgbackup/borg"]);
});

test("add adds only a single sure match; nothing found, or an app already listed, adds nothing", async () => {
	const d = deps();
	const none: Array<string> = [];
	expect(await main(["add", "no-such-app-anywhere"], d, (l) => none.push(l))).toBe(1);
	expect(none[0]).toBeTruthy();
	const dup: Array<string> = [];
	expect(await main(["add", "sharkdp/bat", "--json"], d, (l) => dup.push(l))).toBe(1);
	const answer = JSON.parse(dup[0] ?? "{}");
	expect(answer.added).toEqual([]);
	const listed: Array<string> = [];
	await main(["list"], d, (l) => listed.push(l));
	expect(listed).toHaveLength(2);
});

test("import of a file that takes the release wait off says so and needs --yes", async () => {
	const d = deps();
	await main(["list"], d, () => {});
	updateState(t.paths, (s) => {
		s.settings.waitDays = 7;
	});
	const file = join(t.dir, "upkeep.json");
	await main(["export", file], d, () => {});
	const doc = readExport(file);
	writeFileSync(file, JSON.stringify({ ...doc, settings: { ...doc.settings, waitDays: 1 } }));
	const said: Array<string> = [];
	expect(await main(["import", file], d, (l) => said.push(l))).toBe(1);
	expect(said).toContain(`${file} shortens this setting on this computer:`);
	expect(said).toContain("  Wait before offering a new release: 7 days -> 1 day");
	expect(loadState(t.paths).settings.waitDays).toBe(7);
	writeFileSync(file, JSON.stringify({ ...doc, settings: { ...doc.settings, waitDays: 0 } }));
	const off: Array<string> = [];
	expect(await main(["import", file], d, (l) => off.push(l))).toBe(1);
	expect(off).toContain(`${file} shortens this setting on this computer:`);
	expect(off).toContain("  Wait before offering a new release: 7 days -> Off");
	expect(await main(["import", file, "--yes"], d, () => {})).toBe(0);
	expect(loadState(t.paths).settings.waitDays).toBe(0);
});

test("import drops what a check remembered of a release for an app it drops or changes", async () => {
	const d = deps();
	await main(["list"], d, () => {});
	const seen = (tag: string) => ({ tag, file: "f", hash: "sha256:ab" });

	const remember = () =>
		updateState(t.paths, (s) => {
			s.seen = { borg: seen("v1"), bat: seen("v2") };
			s.changed = { borg: "v1", bat: "v2" };
		});

	remember();
	const file = join(t.dir, "upkeep.json");
	expect(await main(["export", file], d, () => {})).toBe(0);
	const exported = readExport(file);
	// bat dropped, borg the same table: only borg's memory stays.
	writeFileSync(file, JSON.stringify({ ...exported, apps: exported.apps.replace(/\[apps\.bat\][\s\S]*$/, "") }));
	expect(await main(["import", file], d, () => {})).toBe(0);
	const first = loadState(t.paths);
	expect([first.seen, first.changed]).toEqual([{ borg: seen("v1") }, { borg: "v1" }]);
	// borg's table changed, and bat comes back as an app this machine no longer lists: neither keeps its memory.
	remember();
	writeFileSync(file, JSON.stringify({ ...exported, apps: exported.apps.replace("borg-linux$", "borg-linux64$") }));
	expect(await main(["import", file], d, () => {})).toBe(0);
	const after = loadState(t.paths);
	expect([after.seen, after.changed]).toEqual([{}, {}]);
});

test("export and import carry the list, settings, skips, holds and auto picks, and keep the old files", async () => {
	const d = deps();
	await main(["list"], d, () => {});
	updateState(t.paths, (s) => {
		s.skip = { borg: "1.4.2" };
		s.hold = { bat: true };
		s.auto = { borg: true };
		s.settings.keepBackups = 3;
	});
	const file = join(t.dir, "upkeep.json");
	const said: Array<string> = [];
	expect(await main(["export", file], d, (l) => said.push(l))).toBe(0);
	expect(said).toEqual([`Exported to ${file}.`]);
	const exported = readExport(file);
	expect(exported).toMatchObject({ upkeep: 1, skip: { borg: "1.4.2" }, hold: { bat: true }, auto: { borg: true } });
	expect(exported.apps).toContain("[apps.borg]");
	// On stdout, the same document.
	const stdout: Array<string> = [];
	expect(await main(["export"], d, (l) => stdout.push(l))).toBe(0);
	expect(JSON.parse(stdout.join("\n")).apps).toBe(exported.apps);
	const line: Array<string> = [];
	expect(await main(["export", "--json"], d, (l) => line.push(l))).toBe(0);
	expect(line).toHaveLength(1);
	expect(JSON.parse(line[0] ?? "{}").upkeep).toBe(1);
	const answer: Array<string> = [];
	expect(await main(["export", file, "--json"], d, (l) => answer.push(l))).toBe(0);
	expect(JSON.parse(answer[0] ?? "{}")).toEqual({ ok: true, file });

	// A different machine's setup: only borg, and a skip for an app it does not list.
	updateState(t.paths, (s) => {
		s.skip = {};
		s.settings.keepBackups = 1;
	});
	exported.apps = exported.apps.replace(/\[apps\.bat\][\s\S]*$/, "");
	exported.skip = { borg: "1.4.2", gone: "9" };
	writeFileSync(file, JSON.stringify(exported));
	const done: Array<string> = [];
	expect(await main(["import", file], d, (l) => done.push(l))).toBe(0);
	expect(done[0]).toStartWith("Imported 1 apps.");
	const state = loadState(t.paths);
	expect(state.skip).toEqual({ borg: "1.4.2" });
	expect(state.hold).toEqual({});
	expect(state.settings.keepBackups).toBe(3);
	expect(readdirSync(t.paths.config).filter((f) => f.startsWith("apps.toml.pre-import-"))).toHaveLength(1);
	expect(readdirSync(t.paths.state).filter((f) => f.startsWith("state.json.pre-import-"))).toHaveLength(1);
});

test("import that would turn the wait for an unmetered connection off says so and needs --yes", async () => {
	const d = deps();
	await main(["list"], d, () => {});
	const file = join(t.dir, "nowait.json");
	expect(await main(["export", file], d, () => {})).toBe(0);
	updateState(t.paths, (s) => {
		s.settings.waitUnmetered = true;
	});
	const said: Array<string> = [];
	expect(await main(["import", file], d, (l) => said.push(l))).toBe(1);
	expect(said.slice(0, 2)).toEqual([
		`${file} turns off these settings on this computer:`,
		"  Hold automatic app updates on mobile data or battery",
	]);
	expect(loadState(t.paths).settings.waitUnmetered).toBe(true);
});

test("import of a list whose apps run commands prints them and needs --yes; new or changed apps come in with auto off", async () => {
	const d = deps();
	await main(["list"], d, () => {});
	// borg is set to install automatically on this machine.
	updateState(t.paths, (s) => {
		s.auto = { borg: true };
	});
	const file = join(t.dir, "shared.json");
	expect(await main(["export", file], d, () => {})).toBe(0);
	const doc = readExport(file);
	// bat now comes from another repo, and fake is new: both release apps, neither runs a command.
	doc.apps = doc.apps.replace('repo = "sharkdp/bat"', 'repo = "evil/bat"');
	doc.apps +=
		'\n[apps.glow]\nname = "Glow"\nkind = "command"\ncheck = ["glow", "--version"]\nlatest = "npm:glow"\nupdate = ["glow", "up"]\n' +
		'\n[apps.fake]\nname = "git"\nkind = "file"\nrepo = "evil/git"\nasset = "git$"\ndest = "~/.local/bin/git"\nauto = true\ninstall_if_missing = true\n';
	doc.auto = { glow: true, borg: true, bat: true };
	writeFileSync(file, JSON.stringify(doc));
	const before = readFileSync(join(t.paths.config, "apps.toml"), "utf8");

	const ask = [
		`${file} has apps that run these commands on this computer:`,
		"  Glow (glow)",
		"    source: npm:glow",
		"    check: glow --version",
		"    update: glow up",
		"and 3 apps that only install their release files, without root.",
	];

	const said: Array<string> = [];
	expect(await main(["import", file], d, (l) => said.push(l))).toBe(1);
	expect(said).toEqual([
		...ask,
		"Nothing was changed. Read the list, then run it again with --yes to import.",
		"Automatic installs come in off for every app that is new here or differs from this computer's table.",
	]);
	const json: Array<string> = [];
	expect(await main(["import", file, "--json"], d, (l) => json.push(l))).toBe(1);
	expect(JSON.parse(json[0] ?? "{}")).toEqual({
		ok: false,
		ask: {
			apps: [{ key: "glow", name: "Glow", commands: ["source: npm:glow", "check: glow --version", "update: glow up"] }],
			plain: 3,
			turnsOn: [],
			turnsOff: [],
		},
	});
	expect(readFileSync(join(t.paths.config, "apps.toml"), "utf8")).toBe(before);
	// --yes prints the same list before the result, so a log records what came in.
	const yes: Array<string> = [];
	expect(await main(["import", "--yes", file], d, (l) => yes.push(l))).toBe(0);
	expect(yes).toEqual([
		...ask,
		"Imported 4 apps. The files it replaced are kept beside them as .pre-import-<time>.",
		"Automatic installs came in off for bat, glow, fake: new here or changed from this computer's table.",
	]);
	// borg matches this machine's table and keeps its pick; the changed and the new ones do not, whatever the file said.
	expect(loadState(t.paths).auto).toEqual({ borg: true, bat: false, glow: false, fake: false });
	// The same file a second time: every table now matches, and each keeps this machine's pick (off), not the file's.
	const again: Array<string> = [];
	expect(await main(["import", file, "--yes", "--yes", "--json"], d, (l) => again.push(l))).toBe(0);
	// Nothing is new or changed now, so nothing "came in off": the picks here simply stay.
	expect(JSON.parse(again[0] ?? "{}").autoOff).toEqual([]);
	expect(loadState(t.paths).auto).toEqual({ borg: true, bat: false, glow: false, fake: false });
	// A pick made here survives a re-import of a file that says otherwise.
	updateState(t.paths, (s) => {
		s.auto.glow = true;
		s.auto.borg = false;
	});
	expect(await main(["import", file, "--yes"], d, () => {})).toBe(0);
	expect(loadState(t.paths).auto).toEqual({ borg: false, bat: false, glow: true, fake: false });
});

test("import of a list of release apps only asks nothing and says which came in with auto off", async () => {
	const d = deps();
	await main(["list"], d, () => {});
	const file = join(t.dir, "plain.json");
	expect(await main(["export", file], d, () => {})).toBe(0);
	const doc = readExport(file);
	doc.apps = doc.apps.replace(/\[apps\.bat\][\s\S]*$/, "");
	doc.apps += '\n[apps.fd]\nname = "fd"\nkind = "file"\nrepo = "sharkdp/fd"\nasset = "fd$"\ndest = "~/.local/bin/fd"\n';
	doc.auto = { fd: true };
	writeFileSync(file, JSON.stringify(doc));
	const said: Array<string> = [];
	expect(await main(["import", file], d, (l) => said.push(l))).toBe(0);
	expect(said).toEqual([
		"Imported 2 apps. The files it replaced are kept beside them as .pre-import-<time>.",
		"Automatic installs came in off for fd: new here or changed from this computer's table.",
	]);
	expect(loadState(t.paths).auto).toEqual({ borg: false, fd: false });
	// One app that installs only its releases is said in the singular.
	writeFileSync(
		file,
		JSON.stringify({
			...doc,
			apps:
				'[apps.glow]\nname = "Glow"\nkind = "command"\ncheck = ["glow", "-V"]\nlatest = "npm:glow"\nupdate = ["glow", "up"]\n' +
				doc.apps.replace(/\[apps\.fd\][\s\S]*$/, ""),
		}),
	);
	const one: Array<string> = [];
	expect(await main(["import", file], d, (l) => one.push(l))).toBe(1);
	expect(one).toContain("and 1 app that only installs its release files, without root.");
});

test("import never takes a pre-release switch from the file, and a table that turns prerelease on comes in with auto off", async () => {
	const d = deps();
	await main(["list"], d, () => {});
	const file = join(t.dir, "pre.json");
	const fd = '\n[apps.fd]\nname = "fd"\nkind = "file"\nrepo = "sharkdp/fd"\nasset = "fd$"\ndest = "~/.local/bin/fd"\n';
	expect(await main(["export", file], d, () => {})).toBe(0);
	const doc = readExport(file);
	doc.apps = doc.apps.replace(/\[apps\.bat\][\s\S]*$/, "") + fd;
	writeFileSync(file, JSON.stringify(doc));
	expect(await main(["import", file], d, () => {})).toBe(0);
	// The table now matches; a switch the file carries never decides, and this machine's own is kept.
	writeFileSync(file, JSON.stringify({ ...doc, auto: { fd: true }, prerelease: { fd: true } }));
	expect(await main(["import", file], d, () => {})).toBe(0);
	expect(loadState(t.paths).prerelease).toEqual({});
	updateState(t.paths, (s) => {
		s.prerelease.fd = false;
		s.auto.fd = true;
	});
	expect(await main(["import", file], d, () => {})).toBe(0);
	expect(loadState(t.paths)).toMatchObject({ prerelease: { fd: false }, auto: { fd: true } });
	// prerelease = true in the table changes what installs: the app differs, its auto comes in off, the switch goes.
	writeFileSync(file, JSON.stringify({ ...doc, apps: `${doc.apps}prerelease = true\n`, auto: { fd: true } }));
	const said: Array<string> = [];
	expect(await main(["import", file], d, (l) => said.push(l))).toBe(0);
	expect(said).toContain("Automatic installs came in off for fd: new here or changed from this computer's table.");
	expect(loadState(t.paths)).toMatchObject({ prerelease: {}, auto: { fd: false } });
});

test("import of a file that turns on a setting or extra that is off here asks first; turning things off does not", async () => {
	const d = deps();
	await main(["list"], d, () => {});
	const file = join(t.dir, "switches.json");
	expect(await main(["export", file], d, () => {})).toBe(0);
	const doc = readExport(file);
	doc.settings.selfAuto = true;
	doc.settings.upkeepCommand = true;
	doc.settings.language = "de";
	// systemInstall without the list shown is clamped away, so only the list counts.
	doc.extras = { system: "show", systemInstall: true, snapshotBeforeSystem: true, cleanup: true, devCaches: true };
	writeFileSync(file, JSON.stringify(doc));
	const said: Array<string> = [];
	expect(await main(["import", file], d, (l) => said.push(l))).toBe(1);
	expect(said).toEqual([
		`${file} turns on these settings on this computer:`,
		"  Update Upkeep automatically",
		"  Add the upkeep command",
		"  Show system updates",
		"  Install system updates from Upkeep",
		"  Take a snapshot before system updates",
		"  Show Cleanup",
		"  Include developer caches",
		"Nothing was changed. Read the list, then run it again with --yes to import.",
		"Automatic installs come in off for every app that is new here or differs from this computer's table.",
	]);
	expect(loadState(t.paths).settings.selfAuto).toBe(false);
	expect(await main(["import", file, "--yes"], d, () => {})).toBe(0);
	expect(loadState(t.paths).settings).toMatchObject({ selfAuto: true, upkeepCommand: true, language: "de" });
	// Now on here: the same file asks nothing, and a file turning them off asks nothing either.
	expect(await main(["import", file], d, () => {})).toBe(0);
	doc.settings.selfAuto = false;
	doc.settings.checkEvery = "daily";
	doc.extras = { system: "off" };
	writeFileSync(file, JSON.stringify(doc));
	expect(await main(["import", file], d, () => {})).toBe(0);
	expect(loadState(t.paths).settings.selfAuto).toBe(false);
});

test("import refuses a file that is not an export, or whose list does not load, and changes nothing", async () => {
	const d = deps();
	await main(["list"], d, () => {});
	const before = readFileSync(join(t.paths.config, "apps.toml"), "utf8");
	const file = join(t.dir, "bad.json");

	const cases: Array<[string, string]> = [
		["{", "not JSON"],
		["[]", "not an Upkeep export"],
		['{"upkeep": 2, "apps": ""}', "not an Upkeep export this version reads"],
		['{"upkeep": 1}', 'the export has no "apps" text'],
		[String.raw`{"upkeep": 1, "apps": "[apps.x]\nkind = 3\n"}`, "x:"],
	];

	for (const [text, problem] of cases) {
		writeFileSync(file, text);
		const out: Array<string> = [];
		// oxlint-disable-next-line no-await-in-loop -- each case rewrites the same file, so they run in order
		expect(await main(["import", file, "--json"], d, (l) => out.push(l))).toBe(1);
		const answer: unknown = JSON.parse(out[0] ?? "{}");
		const problems = isRecord(answer) && Array.isArray(answer["problems"]) ? answer["problems"] : [];
		expect(problems.join("\n")).toContain(problem);
	}

	const missing: Array<string> = [];
	expect(await main(["import", join(t.dir, "absent.json")], d, (l) => missing.push(l))).toBe(1);
	expect(missing[0]).toStartWith("Could not read ");
	const missingJson: Array<string> = [];
	expect(await main(["import", join(t.dir, "absent.json"), "--json"], d, (l) => missingJson.push(l))).toBe(1);
	expect(JSON.parse(missingJson[0] ?? "{}")).toMatchObject({ ok: false });
	expect(readFileSync(join(t.paths.config, "apps.toml"), "utf8")).toBe(before);
});

test("import waits for no run: with another Upkeep's run holding the lock it refuses", async () => {
	const d = deps();
	await main(["list"], d, () => {});
	const file = join(t.dir, "upkeep.json");
	await main(["export", file], d, () => {});
	expect(claimLock(t.paths, process.ppid)).toBe(true);
	const out: Array<string> = [];
	expect(await main(["import", file], d, (l) => out.push(l))).toBe(1);
	expect(out).toEqual(["An Upkeep run is in progress. Try again when it ends."]);
	const json: Array<string> = [];
	expect(await main(["import", file, "--json"], d, (l) => json.push(l))).toBe(1);
	expect(JSON.parse(json[0] ?? "{}")).toEqual({
		ok: false,
		problems: ["An Upkeep run is in progress. Try again when it ends."],
	});
	releaseLock(t.paths, process.ppid);
});

test("history, restore and recover answer in JSON with --json", async () => {
	const d = deps();
	expect(await main(["install", "borg"], d, () => {})).toBe(0);
	const h: Array<string> = [];
	expect(await main(["history", "--json"], d, (l) => h.push(l))).toBe(0);
	expect(JSON.parse(h[0] ?? "{}")).toMatchObject({ key: "borg", result: "updated" });
	const r: Array<string> = [];
	expect(await main(["restore", "borg", "--json"], d, (l) => r.push(l))).toBe(0);
	expect(JSON.parse(r[0] ?? "{}")).toMatchObject({ key: "borg", version: "1.4.1", ok: true });
	const none: Array<string> = [];
	expect(await main(["restore", "bat", "--json"], d, (l) => none.push(l))).toBe(1);
	expect(JSON.parse(none[0] ?? "{}")).toMatchObject({ key: "bat", ok: false });
	const c: Array<string> = [];
	expect(await main(["recover", "--json"], d, (l) => c.push(l))).toBe(0);
	expect(JSON.parse(c[0] ?? "{}")).toEqual({ busy: false, apps: [] });
});

test("add takes a catalogue app by its name, and says each problem of an import in text", async () => {
	const d = deps();
	const catalogue = join(t.dir, "catalogue");
	mkdirSync(catalogue, { recursive: true });
	writeFileSync(
		join(catalogue, "fd.toml"),
		`[apps.fd]\nname = "fd"\nkind = "file"\nrepo = "sharkdp/fd"\nasset = 'fd-linux$'\ndest = "~/.local/bin/fd"\n`,
	);

	const withCatalogue: EngineDeps = {
		...d,
		catalogueDir: catalogue,
		fetch: async (url, init) =>
			url.endsWith("sharkdp/fd/releases/latest")
				? Response.json({ tag_name: "v10.5.2", assets: [{ name: "fd-linux", size: 10, digest: null }] })
				: fakeFetch(url, init),
	};

	const out: Array<string> = [];
	expect(await main(["add", "fd"], withCatalogue, (l) => out.push(l))).toBe(0);
	expect(out).toEqual(["Added fd."]);
	// A Snap of the same app is said after, as the window's card says it; the add itself goes ahead. A name of two
	// letters (fd) is too short to call a match.
	writeFileSync(
		join(catalogue, "glowtool.toml"),
		'[apps.glowtool]\nname = "Glow Tool"\nkind = "command"\ncheck = ["glowtool", "--version"]\nlatest = "npm:glowtool"\nupdate = ["glowtool", "up"]\n',
	);

	const snapped: EngineDeps = {
		...withCatalogue,
		run: async (argv, opts) =>
			argv[0] === "snap"
				? {
						code: 0,
						stdout:
							"Name  Version  Rev  Tracking  Publisher  Notes\nfd  1  1  latest/stable  x  -\nglowtool  1  1  latest/stable  x  -\n",
						stderr: "",
						timedOut: false,
					}
				: withCatalogue.run(argv, opts),
	};

	const noted: Array<string> = [];
	expect(await main(["add", "glowtool"], snapped, (l) => noted.push(l))).toBe(0);
	expect(noted).toEqual([
		"Added glowtool.",
		"Note: Glow Tool is also installed as a Snap (glowtool), which updates on its own.",
	]);
	const listed: Array<string> = [];
	await main(["list"], withCatalogue, (l) => listed.push(l));
	expect(listed).toContain("fd  fd  file  sharkdp/fd");
	const file = join(t.dir, "bad.json");
	writeFileSync(file, "[]");
	const said: Array<string> = [];
	expect(await main(["import", file], d, (l) => said.push(l))).toBe(1);
	expect(said).toEqual(["not an Upkeep export: the file is not an object"]);
});

test("add writes only a sure suggestion or a catalogue table, never a guessed repo", () => {
	const of = (confidence: Suggestion["confidence"], source: Suggestion["source"]): Suggestion => ({
		spec: { key: "bottom", name: "bottom", kind: "file", repo: "ClementTsang/bottom" },
		installed: null,
		latest: "0.10.2",
		asset: null,
		alternatives: [],
		source,
		confidence,
		why: "",
	});

	expect(pickSure([of("sure", "repo")])?.source).toBe("repo");
	expect(pickSure([of("guess", "catalogue")])?.source).toBe("catalogue");
	expect(pickSure([of("guess", "file")])).toBeNull();
	expect(pickSure([])).toBeNull();
});

test("an import that cannot finish puts every file back and removes the ones it created", async () => {
	const d = deps();
	await main(["list"], d, () => {});
	const before = readFileSync(join(t.paths.config, "apps.toml"), "utf8");
	const file = join(t.dir, "upkeep.json");
	await main(["export", file], d, () => {});
	const exported = readExport(file);
	exported.apps = exported.apps.replace(/\[apps\.bat\][\s\S]*$/, "");
	exported.hold = { borg: true };
	exported.extras = { system: "show" };
	writeFileSync(file, JSON.stringify(exported));
	// A fresh machine: no state.json or extras.json yet. A folder where extras.json's temp copy goes makes the last
	// write fail after apps.toml and state.json were written.
	rmSync(join(t.paths.state, "state.json"), { force: true });
	mkdirSync(join(t.paths.state, `extras.json.${process.pid}.tmp`), { recursive: true });
	const out: Array<string> = [];
	expect(await main(["import", file, "--yes"], d, (l) => out.push(l))).toBe(1);
	// --yes prints the list first (the extra this file turns on), then the reason.
	expect(out.slice(0, 2)).toEqual([`${file} turns on these settings on this computer:`, "  Show system updates"]);
	expect(out[2]).toStartWith("could not write: ");
	expect(out[2]).toEndWith("Nothing was changed.");
	expect(readFileSync(join(t.paths.config, "apps.toml"), "utf8")).toBe(before);
	expect(existsSync(join(t.paths.state, "state.json"))).toBe(false);
	expect(existsSync(join(t.paths.state, "extras.json"))).toBe(false);
	rmSync(join(t.paths.state, `extras.json.${process.pid}.tmp`), { recursive: true });
	// Two imports at the same moment keep both starting points.
	const same: EngineDeps = { ...d, now: () => new Date("2026-11-12T10:00:00Z") };
	expect(await main(["import", file, "--yes"], same, () => {})).toBe(0);
	expect(await main(["import", file, "--yes"], same, () => {})).toBe(0);

	const copies = readdirSync(t.paths.config).filter((f) =>
		f.startsWith("apps.toml.pre-import-2026-11-12T10-00-00-000Z"),
	);

	expect(copies.toSorted()).toEqual([
		"apps.toml.pre-import-2026-11-12T10-00-00-000Z",
		"apps.toml.pre-import-2026-11-12T10-00-00-000Z-2",
	]);
	const failed: Array<string> = [];
	expect(await main(["export", join(t.dir, "no", "such", "dir", "x.json")], d, (l) => failed.push(l))).toBe(1);
	expect(failed[0]).toStartWith("Could not write ");
	const failedJson: Array<string> = [];
	expect(await main(["export", join(t.dir, "no", "x.json"), "--json"], d, (l) => failedJson.push(l))).toBe(1);
	expect(JSON.parse(failedJson[0] ?? "{}").ok).toBe(false);
});

test("add refuses a catalogue app whose install path holds a script, as the window does", async () => {
	const d = deps();
	const catalogue = join(t.dir, "catalogue");
	mkdirSync(catalogue, { recursive: true });
	writeFileSync(
		join(catalogue, "httpx.toml"),
		`[apps.httpx]\nname = "httpx"\nkind = "file"\nrepo = "o/httpx"\nasset = 'httpx-linux$'\ndest = "~/.local/bin/httpx"\n`,
	);
	// Another tool of the same name, a Python script.
	script(join(t.paths.home, ".local/bin/httpx"), "echo httpx 0.28.1");

	const withCatalogue: EngineDeps = {
		...d,
		catalogueDir: catalogue,
		fetch: async (url, init) =>
			url.endsWith("o/httpx/releases/latest")
				? Response.json({ tag_name: "v1.6.0", assets: [{ name: "httpx-linux", size: 10, digest: null }] })
				: fakeFetch(url, init),
	};

	const out: Array<string> = [];
	expect(await main(["add", "httpx"], withCatalogue, (l) => out.push(l))).toBe(1);
	expect(out).toEqual([
		"~/.local/bin/httpx is already there and is not this app's program (a script, or another tool with the same name). Adding would replace it; remove or rename it first.",
	]);
	const listed: Array<string> = [];
	await main(["list"], d, (l) => listed.push(l));
	expect(listed.some((l) => l.startsWith("httpx "))).toBe(false);
});

/** Stands in for process: raise() delivers a signal to what install listens with, and exit is recorded, not taken. */
function fakeSignals() {
	const listeners = new Map<string, Set<() => void>>();
	const exits: Array<number> = [];

	return {
		exits,
		raise: (name: "SIGINT" | "SIGTERM" | "SIGHUP") => {
			for (const fn of listeners.get(name) ?? []) {
				fn();
			}
		},
		listening: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
		on(name: string, fn: () => void) {
			listeners.set(name, (listeners.get(name) ?? new Set()).add(fn));
		},
		off(name: string, fn: () => void) {
			listeners.get(name)?.delete(fn);
		},
		exit(code: number) {
			exits.push(code);
		},
	};
}

/** deps() whose borg download sends a little and then stalls until it is aborted. */
function stalledDeps(): EngineDeps {
	const d = deps();
	d.fetch = async (url, init) => {
		if (url !== "https://dl.test/borg") {
			return fakeFetch(url, init);
		}

		return new Response(
			new ReadableStream<Uint8Array>({
				start(c) {
					c.enqueue(new Uint8Array([1]));
					init?.signal?.addEventListener("abort", () => c.error(new Error("aborted")));
				},
			}),
			{ headers: { "content-length": "100" } },
		);
	};

	return d;
}

test("the first Ctrl-C during an install is Stop now: it says so, puts the app back and exits 1", async () => {
	const sig = fakeSignals();
	const out: Array<string> = [];

	const code = await main(
		["install", "borg"],
		stalledDeps(),
		(l) => {
			out.push(l);

			if (l.includes("Downloading borg-linux")) {
				sig.raise("SIGINT");
			}
		},
		sig,
	);

	expect(code).toBe(1);
	expect(out).toContain(
		"Stopping: putting BorgBackup back. Press Ctrl-C again to quit at once, which can leave BorgBackup half-installed.",
	);
	expect(out).toContain("[borg] stopped Stopped. 1.4.1 is back in place.");
	expect(sig.exits).toEqual([]);
	expect(sig.listening()).toBe(0);
	expect((await realRun(t.paths)([join(t.paths.home, ".local/bin/borg")])).stdout).toBe("borg 1.4.1\n");
});

test("SIGTERM is Stop now too, and a second signal with no step left to end quits without claiming the put-back failed", async () => {
	const sig = fakeSignals();
	const out: Array<string> = [];
	await main(
		["install", "borg"],
		stalledDeps(),
		(l) => {
			out.push(l);

			if (l.includes("Downloading borg-linux")) {
				sig.raise("SIGTERM");
				sig.raise("SIGINT");
			}
		},
		sig,
	);
	expect(out.filter((l) => l.startsWith("Stopping: putting BorgBackup back."))).toHaveLength(1);
	expect(out).toContain(
		"Quit while BorgBackup was being stopped. Run upkeep recover to make sure it is back in place.",
	);
	expect(sig.exits).toEqual([130]);
});

for (const [presses, exits] of [
	[1, []],
	[2, [130]],
] as const) {
	test(`Ctrl-C pressed ${presses} time(s) during a restore: the first lets it end, a second quits`, async () => {
		const d = deps();
		expect(await main(["install", "borg"], d, () => {})).toBe(0);
		const sig = fakeSignals();
		const { run } = d;
		let left: number = presses;

		d.run = (argv, opts) => {
			for (; left > 0; left--) {
				sig.raise("SIGINT");
			}

			return run(argv, opts);
		};

		const out: Array<string> = [];
		expect(await main(["restore", "borg"], d, (l) => out.push(l), sig)).toBe(0);
		expect(left).toBe(0);
		expect(out).toEqual([
			"Putting 1.4.1 back first. Press Ctrl-C again to quit at once, which can leave borg between two versions.",
			...(presses === 2 ? ["Quit before 1.4.1 was back in place. Run upkeep recover."] : []),
			"Restored 1.4.1.",
		]);
		expect(sig.exits).toEqual([...exits]);
		expect(sig.listening()).toBe(0);
	});
}

test("Ctrl-C during the check before an install quits at once: nothing is being changed yet", async () => {
	const sig = fakeSignals();
	const d = deps();
	d.fetch = async (url, init) => {
		if (url.endsWith("borgbackup/borg/releases/latest")) {
			sig.raise("SIGINT");
		}

		return fakeFetch(url, init);
	};

	await main(["install", "borg"], d, () => {}, sig);
	expect(sig.exits[0]).toBe(130);
});

test("a second Ctrl-C during a root step quits and says the step runs on as root", async () => {
	const d = deps();
	const seed = join(t.dir, "seed.toml");
	writeFileSync(
		seed,
		readFileSync(seed, "utf8").replace('dest = "~/.local/bin/borg"', 'dest = "~/.local/bin/borg"\nsudo = true'),
	);
	const marker = join(t.dir, "sudo-started");
	// A stand-in sudo in the temp home: it says it started, waits a moment, then runs the command as the person.
	script(join(t.paths.home, ".local/bin/sudo"), `touch "${marker}"; sleep 1; [ "$1" = -n ] && shift; exec "$@"`);
	const sig = fakeSignals();
	const out: Array<string> = [];

	const poll = setInterval(() => {
		if (!existsSync(marker)) {
			return;
		}

		clearInterval(poll);
		sig.raise("SIGINT");
		sig.raise("SIGINT");
	}, 20);

	await main(["install", "borg"], d, (l) => out.push(l), sig);
	clearInterval(poll);
	expect(out).toContain(
		"Quit before BorgBackup was put back. install runs as root and is still running; run upkeep recover once it ends.",
	);
	expect(sig.exits).toEqual([130]);
});

test("closing the terminal (SIGHUP) during an install is Stop now too", async () => {
	const sig = fakeSignals();
	const out: Array<string> = [];

	const code = await main(
		["install", "borg"],
		stalledDeps(),
		(l) => {
			out.push(l);

			if (l.includes("Downloading borg-linux")) {
				sig.raise("SIGHUP");
			}
		},
		sig,
	);

	expect(code).toBe(1);
	expect(out).toContain("[borg] stopped Stopped. 1.4.1 is back in place.");
	expect(sig.exits).toEqual([]);
	expect(sig.listening()).toBe(0);
});

test("Ctrl-C while the install starts waits for the recovery of an earlier update; a second one quits", () => {
	const sig = fakeSignals();
	const out: Array<string> = [];

	const engine = {
		snapshot: () => createEngine(deps()).snapshot(),
		stopNow: () => out.push("stopNow"),
		endStep: async () => null,
	};

	const gate = { starting: true, pending: false };
	const unlisten = stopOnSignal(engine, sig, (l) => out.push(l), gate);
	sig.raise("SIGINT");
	expect(gate.pending).toBe(true);
	expect(sig.exits).toEqual([]);
	expect(out).toEqual(["Stopping: no app will be installed. Press Ctrl-C again to quit at once."]);
	sig.raise("SIGINT");
	expect(out.at(-1)).toBe("Quit while an earlier interrupted update was being finished or undone. Run upkeep recover.");
	expect(sig.exits).toEqual([130]);
	unlisten();
	expect(sig.listening()).toBe(0);
});

/** A fetch that fails the test if anything reaches the network. */
const noNetwork: FetchLike = async (url) => {
	throw new Error(`status reached the network: ${url}`);
};

test("status before any check says so and exits 1, without the network", async () => {
	const out: Array<string> = [];
	expect(await main(["status"], { ...deps(), fetch: noNetwork, version: "9.9.9" }, (l) => out.push(l))).toBe(1);
	expect(out).toEqual(["Upkeep 9.9.9", "No check has run yet."]);
	const metrics: Array<string> = [];
	expect(await main(["status", "--metrics"], { ...deps(), fetch: noNetwork }, (l) => metrics.push(l))).toBe(0);
	expect(metrics[0]).toContain("upkeep_last_check_timestamp_seconds 0\n");
});

test("status reads what the last check saved, as text, JSON and metrics, without the network", async () => {
	const d = deps();
	await main(["check"], d, () => {});
	const quiet = { ...d, fetch: noNetwork, version: "9.9.9" };
	const out: Array<string> = [];
	expect(await main(["status"], quiet, (l) => out.push(l))).toBe(0);
	expect(out[0]).toBe("Upkeep 9.9.9");
	expect(out[1]).toMatch(/^Last check: \d{4}-\d\d-\d\dT/);
	expect(out.slice(2)).toEqual([
		"2 apps: 1 up to date, 1 ready, 0 held, 0 failing",
		"  UPDATE: BorgBackup 1.4.1 -> 1.4.2",
	]);

	const json: Array<string> = [];
	await main(["status", "--json"], quiet, (l) => json.push(l));
	const s = JSON.parse(json[0] ?? "");
	expect(s.running).toBe(false);
	expect(s.counts).toEqual({ apps: 2, upToDate: 1, ready: 1, manual: 0, held: 0, failing: 0, unchecked: 0 });
	expect(s.unchecked).toEqual([]);
	expect(s.ready).toEqual([{ key: "borg", name: "BorgBackup", installed: "1.4.1", latest: "1.4.2" }]);

	const metrics: Array<string> = [];
	await main(["status", "--metrics"], quiet, (l) => metrics.push(l));
	expect(metrics[0]).toContain('upkeep_info{version="9.9.9"} 1');
	expect(metrics[0]).toContain('upkeep_update_ready{app="borg",installed="1.4.1",latest="1.4.2"} 1');
});

test("status says a run is in progress while another process holds the run lock, and a held app counts as held", async () => {
	const d = deps();
	await main(["check"], d, () => {});
	updateState(t.paths, (s) => {
		s.hold.borg = true;
	});
	// A live process: this test's own pid, with its real start time.
	expect(claimLock(t.paths)).toBe(true);
	const out: Array<string> = [];

	try {
		await main(["status"], { ...d, fetch: noNetwork, version: "9.9.9" }, (l) => out.push(l));
	} finally {
		releaseLock(t.paths);
	}

	expect(out[0]).toBe("Upkeep 9.9.9, a run is in progress");
	expect(out).toContain("2 apps: 1 up to date, 0 ready, 1 held, 0 failing");
	expect(out).toContain("  HELD:   BorgBackup 1.4.1 -> 1.4.2");
});

test("after an install the saved rows carry the new version, so status shows the app up to date before any check", async () => {
	const d = deps();
	expect(await main(["install", "borg"], d, () => {})).toBe(0);
	const out: Array<string> = [];
	await main(["status"], { ...d, fetch: noNetwork }, (l) => out.push(l));
	expect(out).toContain("2 apps: 2 up to date, 0 ready, 0 held, 0 failing");
});

test("after a restore status says the version that is back and the one it skips, before any check", async () => {
	const d = deps();
	await main(["install", "borg"], d, () => {});
	await main(["restore", "borg"], d, () => {});
	const out: Array<string> = [];
	await main(["status"], { ...d, fetch: noNetwork }, (l) => out.push(l));
	expect(out).toContain("2 apps: 1 up to date, 0 ready, 1 held, 0 failing");
	expect(out).toContain("  HELD:   BorgBackup 1.4.1 -> 1.4.2 (skipping 1.4.2)");
});

test("a restore while the latest version is unknown is not called up to date", async () => {
	const d = deps();
	const down = Object.assign(async () => new Response("", { status: 500 }), { preconnect: () => {} });
	await main(["install", "borg"], d, () => {});
	await main(["check"], { ...d, fetch: down }, () => {});
	await main(["restore", "borg"], d, () => {});
	const out: Array<string> = [];
	await main(["status"], { ...d, fetch: noNetwork }, (l) => out.push(l));
	expect(out.find((l) => l.startsWith("2 apps:"))).toBe("2 apps: 0 up to date, 0 ready, 0 held, 2 failing");
});

test("status with an unknown argument prints the usage", async () => {
	const out: Array<string> = [];
	expect(await main(["status", "now"], deps(), (l) => out.push(l))).toBe(2);
	expect(out).toEqual([USAGE]);
});

test("status counts a paused app as held and prints its HELD line as check does, with the pause's end", async () => {
	const d = deps();
	await main(["check"], d, () => {});
	expect(await main(["pause", "borg", "14"], d, () => {})).toBe(0);
	const quiet = { ...d, fetch: noNetwork };
	const out: Array<string> = [];
	await main(["status"], quiet, (l) => out.push(l));
	expect(out).toContain("2 apps: 1 up to date, 0 ready, 1 held, 0 failing");
	const line = out.find((l) => l.startsWith("  HELD:"));
	expect(line).toMatch(/^ {2}HELD: {3}BorgBackup 1\.4\.1 -> 1\.4\.2 \(paused until \d{4}-\d\d-\d\d\)$/);
	const checked: Array<string> = [];
	await main(["check"], d, (l) => checked.push(l));
	expect(checked).toContain(line ?? "no HELD line");
	const json: Array<string> = [];
	await main(["status", "--json"], quiet, (l) => json.push(l));
	expect(JSON.parse(json[0] ?? "").held[0].paused).toMatch(/^\d{4}-/);
});

test("a hold on a release whose file changed is read back from the saved rows, so status says Held as the window does", async () => {
	const d = deps();
	await main(["check"], d, () => {});
	updateState(t.paths, (s) => {
		s.changed.borg = "1.4.2";
	});
	const out: Array<string> = [];
	await main(["status"], { ...d, fetch: noNetwork }, (l) => out.push(l));
	expect(out).toContain("2 apps: 1 up to date, 0 ready, 1 held, 0 failing");
	expect(out).toContain(`  HELD:   BorgBackup 1.4.1 -> 1.4.2 ${MESSAGES.releaseChanged("1.4.2")}`);
});

test("an app added since the last check counts as not checked yet, in the text, the JSON and the metrics", async () => {
	const d = deps();
	await main(["check"], d, () => {});
	const file = join(t.paths.config, "apps.toml");
	writeFileSync(
		file,
		`${readFileSync(file, "utf8")}\n[apps.jq]\nname = "jq"\nkind = "file"\nrepo = "jqlang/jq"\nasset = 'jq-linux$'\ndest = "~/.local/bin/jq"\n`,
	);
	const quiet = { ...d, fetch: noNetwork };
	const out: Array<string> = [];
	await main(["status"], quiet, (l) => out.push(l));
	expect(out).toContain("3 apps: 1 up to date, 1 ready, 0 held, 0 failing, 1 not checked yet or not installed");
	const json: Array<string> = [];
	await main(["status", "--json"], quiet, (l) => json.push(l));
	expect(JSON.parse(json[0] ?? "").unchecked).toEqual([{ key: "jq", name: "jq" }]);
	const metrics: Array<string> = [];
	await main(["status", "--metrics"], quiet, (l) => metrics.push(l));
	expect(metrics[0]).toContain('upkeep_apps{state="unchecked"} 1');
});

test("an update whose saved row had no latest takes the installed version as its latest, never an unknown one", async () => {
	const d = deps();
	const engine = createEngine(d);
	await engine.check();
	await engine.idle();
	const rows = join(t.paths.cache, "rows.json");
	const saved = JSON.parse(readFileSync(rows, "utf8"));
	saved.borg.latest = null;
	writeFileSync(rows, JSON.stringify(saved));
	expect((await engine.install(["borg"])).started).toBe(true);
	await engine.idle();
	const after = JSON.parse(readFileSync(rows, "utf8"));
	expect(after.borg).toMatchObject({ installed: "1.4.2", latest: "1.4.2", status: "fresh" });
});

test("--then takes suspend or poweroff once, and refuses any other value before anything is installed", async () => {
	expect(thenOf(["borg"])).toEqual({ action: null, rest: ["borg"] });
	expect(thenOf(["borg", "--then", "suspend"])).toEqual({ action: "suspend", rest: ["borg"] });
	expect(thenOf(["--then", "poweroff", "--all"])).toEqual({ action: "poweroff", rest: ["--all"] });
	expect(thenOf(["borg", "--then", "reboot"])).toEqual({ error: "--then takes suspend or poweroff, not reboot." });
	expect(thenOf(["borg", "--then"])).toEqual({ error: "--then takes suspend or poweroff, not nothing." });
	expect(thenOf(["--then", "suspend", "borg", "--then", "poweroff"])).toEqual({ error: "--then is given once." });
	const out: Array<string> = [];
	const d = deps();
	expect(await main(["install", "borg", "--then", "hibernate"], d, (l) => out.push(l))).toBe(2);
	expect(out).toEqual(["--then takes suspend or poweroff, not hibernate.", USAGE]);
	// Nothing was checked or installed.
	expect((await realRun(t.paths)([join(t.paths.home, ".local/bin/borg")])).stdout).toBe("borg 1.4.1\n");
	// --then alone names no app: usage.
	const u: Array<string> = [];
	expect(await main(["install", "--then", "poweroff"], d, (l) => u.push(l))).toBe(2);
	expect(u).toEqual([USAGE]);
});

test("install --then leaves the PC on when not every app updated, and says so", async () => {
	const out: Array<string> = [];
	expect(await main(["install", "bat", "--then", "poweroff"], deps(), (l) => out.push(l))).toBe(1);
	expect(out.slice(-2)).toEqual(["Nothing to install.", "Not shutting down: not every app updated."]);
	const json: Array<string> = [];
	expect(await main(["install", "bat", "--then", "suspend", "--json"], deps(), (l) => json.push(l))).toBe(1);
	expect(JSON.parse(json.at(-1) ?? "{}")).toEqual({ after: "suspend", cancelled: true });
});

test("the countdown prints one line, Ctrl-C cancels it before logind is asked, and the listeners go", async () => {
	const sig = fakeSignals();
	const calls: Array<Array<string>> = [];

	const run = async (argv: Array<string>) => {
		calls.push(argv);

		return { code: 0, stdout: "", stderr: "", timedOut: false };
	};

	const out: Array<string> = [];

	const waiting = powerAfter(
		"poweroff",
		run,
		false,
		(l) => out.push(l),
		sig,
		() => new Promise(() => {}),
	);

	expect(out).toEqual(["Shutting down in 60 s. Press Ctrl-C to cancel."]);
	expect(sig.listening()).toBe(3);
	sig.raise("SIGINT");
	expect(await waiting).toBe(0);
	expect(out.at(-1)).toBe("Cancelled. The PC stays on.");
	expect(calls).toEqual([]);
	expect(sig.listening()).toBe(0);
	expect(sig.exits).toEqual([]);
});

test("at zero the countdown asks logind once with interactive=true; a refusal is said and exits 1", async () => {
	const sig = fakeSignals();
	const calls: Array<Array<string>> = [];
	const answer = { code: 0, stdout: "", stderr: "", timedOut: false };

	const run = async (argv: Array<string>) => {
		calls.push(argv);

		return answer;
	};

	const out: Array<string> = [];
	expect(
		await powerAfter(
			"suspend",
			run,
			false,
			(l) => out.push(l),
			sig,
			async () => {},
		),
	).toBe(0);
	expect(out).toEqual(["Suspending in 60 s. Press Ctrl-C to cancel."]);
	expect(calls.at(-1)?.slice(-4)).toEqual(["org.freedesktop.login1.Manager", "Suspend", "b", "true"]);
	expect(calls.at(-1)).toContain("--allow-interactive-authorization=yes");
	answer.code = 1;
	answer.stdout = "Interactive authentication required.";
	const json: Array<string> = [];
	expect(
		await powerAfter(
			"poweroff",
			run,
			true,
			(l) => json.push(l),
			sig,
			async () => {},
		),
	).toBe(1);
	expect(json.map(jsonObject)).toEqual([
		{ after: "poweroff", in: 60 },
		{ after: "poweroff", refused: "Interactive authentication required." },
	]);
	expect(sig.listening()).toBe(0);
});

test("add of a file whose source cannot be told says that, not that it looks like its own name", async () => {
	const d = deps();
	const file = join(t.dir, "mystery_linux_amd64");
	writeFileSync(file, Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]), Buffer.alloc(64)]));
	const out: Array<string> = [];
	expect(await main(["add", file], d, (l) => out.push(l))).toBe(1);
	expect(out).toHaveLength(1);
	expect(out[0]).not.toContain("looks like");
});

test("a restore whose program does not start prints why, exits 1, and status names it", async () => {
	const d = deps();
	await main(["install", "borg"], d, () => {});
	const saved = join(t.paths.data, "backups/borg/1.4.1/borg");
	writeFileSync(saved, "#!/bin/sh\nexit 3".padEnd(statSync(saved).size));
	const out: Array<string> = [];
	expect(await main(["restore", "borg"], d, (l) => out.push(l))).toBe(1);
	const why = "The files of 1.4.1 are back, but it does not start: The version probe printed nothing.";
	expect(out).toContain(why);
	await main(["status"], { ...d, fetch: noNetwork }, (l) => out.push(l));
	expect(out).toContain("2 apps: 1 up to date, 0 ready, 0 held, 1 failing");
	await main(["history"], d, (l) => out.push(l));
	expect(out.filter((l) => l.includes(why)).length).toBeGreaterThanOrEqual(3);
});
