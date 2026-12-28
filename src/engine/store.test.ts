import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { HistoryRow } from "../shared/types";
import {
	appendHistory,
	clampSettings,
	claimLock,
	lockHeld,
	clearInflight,
	DEFAULT_SETTINGS,
	flushState,
	loadRows,
	loadState,
	PER_APP,
	openRunLog,
	pruneLogs,
	readHistory,
	readInflight,
	readRunLog,
	readBrowserToken,
	readModelKey,
	readToken,
	releaseLock,
	saveRows,
	stageWeights,
	startTime,
	updateState,
	updateStateSoon,
	writeInflight,
	writeBrowserToken,
	writeModelKey,
	writeToken,
} from "./store";
import { tempHome } from "./testkit";

let t: ReturnType<typeof tempHome>;
let proc = "";

beforeEach(() => {
	t = tempHome("store");
	proc = join(t.dir, "proc");
	mkdirSync(proc);
});

afterEach(() => t.cleanup());

function fakeProc(pid: number, start: string): void {
	mkdirSync(join(proc, String(pid)), { recursive: true });

	const after = [
		"S",
		"1",
		"1",
		"1",
		"0",
		"-1",
		"0",
		"0",
		"0",
		"0",
		"0",
		"0",
		"0",
		"0",
		"0",
		"20",
		"0",
		"1",
		"0",
		start,
		"0",
	];

	writeFileSync(join(proc, String(pid), "stat"), `${pid} (we (ird) ${after.join(" ")}`);
}

test("a held run lock reads as held only while its holder lives", () => {
	expect(lockHeld(t.paths, proc)).toBe(false);
	fakeProc(10, "100");
	expect(claimLock(t.paths, 10, proc)).toBe(true);
	expect(lockHeld(t.paths, proc)).toBe(true);
	// The pid was reused by a process that started later: the lock is stale.
	fakeProc(10, "999");
	expect(lockHeld(t.paths, proc)).toBe(false);
	writeFileSync(join(t.paths.state, "run.lock"), "not a pid");
	expect(lockHeld(t.paths, proc)).toBe(false);
});

test("the upkeep command switch is off by default, survives other writes, and a wrong kind reads as off", () => {
	expect(loadState(t.paths).settings.upkeepCommand).toBe(false);
	updateState(t.paths, (s) => {
		s.settings.upkeepCommand = true;
	});
	updateState(t.paths, (s) => {
		s.skip.fd = "10.5.2";
	});
	expect(loadState(t.paths).settings.upkeepCommand).toBe(true);
	writeFileSync(join(t.paths.state, "state.json"), JSON.stringify({ settings: { upkeepCommand: 1 } }));
	expect(loadState(t.paths).settings.upkeepCommand).toBe(false);
});

test("the wait before a release is offered is off by default and takes only the offered choices", () => {
	expect(loadState(t.paths).settings.waitDays).toBe(0);
	updateState(t.paths, (s) => {
		s.settings.waitDays = 3;
	});
	expect(loadState(t.paths).settings.waitDays).toBe(3);

	for (const bad of [2, "3", -1, null]) {
		writeFileSync(join(t.paths.state, "state.json"), JSON.stringify({ settings: { waitDays: bad } }));
		expect(loadState(t.paths).settings.waitDays).toBe(0);
	}
});

test("a pasted token is kept 0600, read back trimmed, refused when it is not a token's shape, and forgotten with null", () => {
	expect(readToken(t.paths)).toBeNull();
	expect(writeToken(t.paths, "ghp_short")).toBe(false);
	expect(writeToken(t.paths, `ghp_${"b".repeat(36)} extra`)).toBe(false);
	expect(readToken(t.paths)).toBeNull();
	const token = `github_pat_${"C".repeat(40)}`;
	expect(writeToken(t.paths, `${token}\n`)).toBe(true);
	expect(readToken(t.paths)).toBe(token);
	const file = join(t.paths.state, "github-token");
	expect(statSync(file).mode & 0o777).toBe(0o600);
	// A file made readable by others is closed again before it is used.
	chmodSync(file, 0o644);
	expect(readToken(t.paths)).toBe(token);
	expect(statSync(file).mode & 0o777).toBe(0o600);
	// A crash's leftover temp file does not stop the next save.
	writeFileSync(`${file}.${process.pid}.tmp`, "old");
	expect(writeToken(t.paths, token)).toBe(true);
	// A hand edit that leaves something else there reads as no token.
	writeFileSync(file, "Bearer x\r\nHost: evil");
	expect(readToken(t.paths)).toBeNull();
	expect(writeToken(t.paths, null)).toBe(true);
	expect(readToken(t.paths)).toBeNull();
	expect(writeToken(t.paths, null)).toBe(true);
});

test("the browser-access token is kept 0600, closed again when opened up, refused when it is not a token, and deleted with null", () => {
	expect(readBrowserToken(t.paths)).toBeNull();
	const token = "A".repeat(43);
	writeBrowserToken(t.paths, token);
	expect(readBrowserToken(t.paths)).toBe(token);
	const file = join(t.paths.state, "browser-token");
	expect(statSync(file).mode & 0o777).toBe(0o600);
	chmodSync(file, 0o644);
	expect(readBrowserToken(t.paths)).toBe(token);
	expect(statSync(file).mode & 0o777).toBe(0o600);
	writeFileSync(file, "short");
	expect(readBrowserToken(t.paths)).toBeNull();
	writeBrowserToken(t.paths, null);
	expect(readdirSync(t.paths.state).includes("browser-token")).toBe(false);
});

test("the self-update switch and the skipped build survive a write that changes something else", () => {
	updateState(t.paths, (s) => {
		s.settings.selfAuto = true;
		s.selfFailed = "abc123";
		s.selfNotified = "def456";
	});
	updateState(t.paths, (s) => {
		s.skip.fd = "10.5.2";
	});
	const state = loadState(t.paths);
	expect(state.settings.selfAuto).toBe(true);
	expect(state.selfFailed).toBe("abc123");
	expect(state.selfNotified).toBe("def456");
	// A value of the wrong kind in a hand-edited file reads as the default.
	writeFileSync(join(t.paths.state, "state.json"), JSON.stringify({ selfFailed: 7, settings: { selfAuto: "yes" } }));
	expect(loadState(t.paths).selfFailed).toBe("");
	expect(loadState(t.paths).settings.selfAuto).toBe(false);
});

test("security looks read back as written, and a hand-edited entry of the wrong shape is dropped", () => {
	const url = "https://www.cve.org/CVERecord?id=CVE-2026-0001";
	mkdirSync(t.paths.state, { recursive: true });
	writeFileSync(
		join(t.paths.state, "state.json"),
		JSON.stringify({
			security: {
				fd: {
					latest: "10.5.2",
					complete: true,
					fix: { ids: [{ id: "CVE-2026-0001", url }, { id: "X", url: "http://plain" }, 7], confirmed: true },
				},
				zen: { latest: "2", complete: true, fix: { ids: [], confirmed: "yes" } },
				bat: { latest: "0.27.0", installed: "0.26.1", complete: false, fix: null },
				uv: { latest: "0.9", installed: 9, complete: true, fix: null },
				bad: { latest: 3, complete: true, fix: null },
				odd: { latest: "1", complete: true, fix: { ids: "none" } },
			},
		}),
	);
	expect(loadState(t.paths).security).toEqual({
		fd: { latest: "10.5.2", complete: true, fix: { ids: [{ id: "CVE-2026-0001", url }], confirmed: true } },
		zen: { latest: "2", complete: true, fix: { ids: [] } },
		bat: { latest: "0.27.0", installed: "0.26.1", complete: false, fix: null },
		// An installed version that is not text reads as none: the look is asked again.
		uv: { latest: "0.9", complete: true, fix: null },
	});
});

test("state defaults, and updateState merges one change into what is on disk", () => {
	expect(loadState(t.paths)).toEqual({
		skip: {},
		hold: {},
		pause: {},
		auto: {},
		prerelease: {},
		settings: {
			keepBackups: 1,
			notify: true,
			checkAtLogin: false,
			checkEvery: "6h",
			frame: "own",
			buttons: "auto",
			corners: "rounded",
			language: "system",
			selfAuto: false,
			upkeepCommand: false,
			waitDays: 0,
			waitExceptSecurity: true,
			waitUnmetered: false,
			webhookReady: true,
			webhookRun: false,
			watchUpdates: true,
			hardwareAcceleration: false,
			notesReader: false,
			notesReaderAddress: "",
			notesReaderModel: "",
		},
		notified: "",
		restart: {},
		selfFailed: "",
		selfNotified: "",
		installed: {},
		menu: {},
		seen: {},
		changed: {},
		origin: {},
		swapped: {},
		probation: {},
		security: {},
		left: {},
	});
	updateState(t.paths, (s) => {
		s.skip.fd = "10.5.2";
	});
	// Another process writes between our reads.
	const file = join(t.paths.state, "state.json");
	const other = JSON.parse(readFileSync(file, "utf8"));
	other.hold.zen = true;
	writeFileSync(file, JSON.stringify(other));

	const s = updateState(t.paths, (st) => {
		st.settings.keepBackups = 9;
	});

	expect(s.skip).toEqual({ fd: "10.5.2" });
	expect(s.hold).toEqual({ zen: true });
	expect(s.settings.keepBackups).toBe(5);
	expect(loadState(t.paths).settings.keepBackups).toBe(5);
	updateState(t.paths, (st) => {
		st.settings.keepBackups = 0;
	});
	expect(loadState(t.paths).settings.keepBackups).toBe(1);
	// A language Upkeep has stays; anything else, such as a hand edit, reads as following the system.
	updateState(t.paths, (st) => {
		st.settings.language = "pl";
	});
	expect(loadState(t.paths).settings.language).toBe("pl");
	const edited = JSON.parse(readFileSync(file, "utf8"));
	edited.settings.language = "ar";
	writeFileSync(file, JSON.stringify(edited));
	expect(loadState(t.paths).settings.language).toBe("system");
	expect(readdirSync(t.paths.state)).toEqual(["state.json"]);
});

test("startTime reads field 22 even when comm holds spaces and parens", () => {
	fakeProc(42, "777");
	expect(startTime(42, proc)).toBe("777");
	expect(startTime(43, proc)).toBeNull();
});

test("the run lock is exclusive, and a dead or reused pid is taken over", () => {
	fakeProc(10, "100");
	fakeProc(11, "200");
	expect(claimLock(t.paths, 10, proc)).toBe(true);
	expect(readFileSync(join(t.paths.state, "run.lock"), "utf8")).toBe("10 100");
	expect(claimLock(t.paths, 11, proc)).toBe(false);
	// pid 10 now belongs to another process that started later.
	fakeProc(10, "999");
	expect(claimLock(t.paths, 11, proc)).toBe(true);
	expect(readFileSync(join(t.paths.state, "run.lock"), "utf8")).toBe("11 200");
	releaseLock(t.paths, 10);
	expect(readdirSync(t.paths.state)).toEqual(["run.lock"]);
	releaseLock(t.paths, 11);
	expect(readdirSync(t.paths.state)).toEqual([]);
	writeFileSync(join(t.paths.state, "run.lock"), "12 300");
	expect(claimLock(t.paths, 11, proc)).toBe(true);
});

test("processes that claim the run lock at the same moment never both get it, a stale lock included", async () => {
	mkdirSync(t.paths.state, { recursive: true });
	const log = join(t.dir, "claims");
	const child = join(t.dir, "claim.ts");
	writeFileSync(
		child,
		`import { appendFileSync, writeFileSync } from "node:fs";
import { claimLock, releaseLock } from ${JSON.stringify(join(import.meta.dir, "store.ts"))};
const paths = { state: ${JSON.stringify(t.paths.state)} };
const [who, start] = [process.argv[2], Number(process.argv[3])];
for (let i = 0; i < 300; i++) {
	while (Date.now() < start + i * 4);
	if (who === "a" && i % 2 === 0) {
		try { writeFileSync(paths.state + "/run.lock", "999999999 1", { flag: "wx" }); } catch {}
	}
	if (claimLock(paths)) {
		appendFileSync(${JSON.stringify(log)}, "in\\n");
		Bun.sleepSync(1);
		appendFileSync(${JSON.stringify(log)}, "out\\n");
		releaseLock(paths);
	}
}
`,
	);
	const start = String(Date.now() + 700);
	const kids = ["a", "b", "c"].map((who) => Bun.spawn([process.execPath, child, who, start]));
	expect(await Promise.all(kids.map((k) => k.exited))).toEqual([0, 0, 0]);
	const seen = readFileSync(log, "utf8").trim().split("\n");
	expect(seen.length).toBeGreaterThan(100);
	expect(seen.filter((s, i) => s !== (i % 2 === 0 ? "in" : "out"))).toEqual([]);
});

test("inflight marker round trip", () => {
	expect(readInflight(t.paths)).toBeNull();
	writeInflight(t.paths, { key: "zen", dest: "/h/zen", backupVersion: "1.0" });
	expect(readInflight(t.paths)).toEqual({ key: "zen", dest: "/h/zen", backupVersion: "1.0" });
	// The files an install writes beside are kept; anything in that list that is not a path is dropped.
	writeFileSync(
		join(t.paths.state, "inflight.json"),
		JSON.stringify({ key: "fd", dest: "/h/fd", files: ["/h/fd", 3, "/h/fdx"] }),
	);
	expect(readInflight(t.paths)).toEqual({ key: "fd", dest: "/h/fd", backupVersion: null, files: ["/h/fd", "/h/fdx"] });
	writeFileSync(join(t.paths.state, "inflight.json"), JSON.stringify({ key: "fd", dest: "/h/fd", files: [123] }));
	expect(readInflight(t.paths)).toEqual({ key: "fd", dest: "/h/fd", backupVersion: null });
	clearInflight(t.paths);
	expect(readInflight(t.paths)).toBeNull();
});

const row = (key: string, at: string, result: HistoryRow["result"], stages: HistoryRow["stages"] = {}): HistoryRow => ({
	key,
	name: key,
	from: "1.0",
	to: "1.1",
	result,
	ms: 10,
	runId: "r",
	at,
	stages,
});

test("history appends and reads back newest first", () => {
	appendHistory(t.paths, [row("a", "1", "updated"), row("b", "2", "failed")]);
	appendHistory(t.paths, [row("c", "3", "rolled_back")]);
	expect(readHistory(t.paths, 2).map((r) => r.key)).toEqual(["c", "b"]);
	expect(readHistory(t.paths, 10).length).toBe(3);
});

test("the run log writes one line per event and reads back", () => {
	const log = openRunLog(t.paths, "20261110-101500-ab");
	log.write({ at: new Date(2026, 10, 10, 10, 15, 3).toISOString(), key: "fd", text: "Downloading" });
	log.write({ at: new Date(2026, 10, 10, 10, 15, 4).toISOString(), key: null, text: "Run done\nfine" });
	log.close();
	log.write({ at: new Date().toISOString(), key: "x", text: "after close" });
	expect(readFileSync(log.file, "utf8")).toBe("[10:15:03] [fd] Downloading\n[10:15:04] Run done fine\n");
	expect(readRunLog(t.paths, "20261110-101500-ab")).toEqual([
		{ at: "10:15:03", key: "fd", text: "Downloading" },
		{ at: "10:15:04", key: null, text: "Run done fine" },
	]);
	expect(readRunLog(t.paths, "../state")).toEqual([]);
});

test("a run log shows a control character of a file name or a tool, and never holds it", () => {
	const log = openRunLog(t.paths, "20261110-101500-ac");
	const at = new Date(2026, 10, 10, 10, 15, 3).toISOString();
	log.write({ at, key: "fd", text: "Downloading a\u001b[2K\u202eb" });
	expect(readFileSync(log.file, "utf8")).toBe(String.raw`[10:15:03] [fd] Downloading a\u001b[2K\u202eb` + "\n");
});

test("pruneLogs keeps the newest", () => {
	const dir = join(t.paths.state, "logs");
	mkdirSync(dir, { recursive: true });

	for (let i = 0; i < 5; i++) {
		const f = join(dir, `r${i}.log`);
		writeFileSync(f, "");
		utimesSync(f, 1000 + i, 1000 + i);
	}

	pruneLogs(t.paths, 2);
	expect(readdirSync(dir).toSorted()).toEqual(["r3.log", "r4.log"]);
});

test("stage weights come from the last update with an 8 point floor, or the kind default", () => {
	expect(stageWeights([], "fd", "archive")).toEqual([
		{ id: "download", weight: 60 },
		{ id: "backup", weight: 10 },
		{ id: "install", weight: 20 },
		{ id: "verify", weight: 10 },
	]);
	expect(stageWeights([], "x", "deb").map((s) => s.weight)).toEqual([50, 40, 10]);
	expect(stageWeights([], "x", "source").map((s) => s.weight)).toEqual([10, 80, 10]);
	expect(stageWeights([], "x", "command").map((s) => s.weight)).toEqual([85, 15]);
	expect(stageWeights([], "x", "claude-plugins")).toEqual([{ id: "install", weight: 100 }]);
	expect(stageWeights([], "x", "manual")).toEqual([]);

	const history = [
		row("fd", "3", "failed", { download: 1, backup: 1, install: 1, verify: 1 }),
		row("fd", "2", "updated", { download: 9000, backup: 10, install: 900, verify: 90 }),
		row("fd", "1", "updated", { download: 1, backup: 1, install: 1, verify: 1 }),
	];

	const w = stageWeights(history, "fd", "archive");
	expect(w.map((s) => s.id)).toEqual(["download", "backup", "install", "verify"]);
	expect(w.reduce((a, s) => a + s.weight, 0)).toBe(100);
	expect(w.map((s) => s.weight)).toEqual([78, 7, 8, 7]);
});

test("an unreadable state.json is kept beside it, and a second one never replaces the first", () => {
	const file = join(t.paths.state, "state.json");
	mkdirSync(t.paths.state, { recursive: true });
	writeFileSync(file, "{ first");
	expect(loadState(t.paths).settings).toEqual(DEFAULT_SETTINGS);
	// Read again and again, as every request does: still one copy.
	loadState(t.paths);
	loadState(t.paths);
	writeFileSync(file, "{ second");
	loadState(t.paths);
	const kept = readdirSync(t.paths.state).filter((n) => n.startsWith("state.json.unreadable"));
	expect(kept.length).toBe(2);
	expect(kept.map((n) => readFileSync(join(t.paths.state, n), "utf8")).toSorted()).toEqual(["{ first", "{ second"]);
});

test("a cached row's size of 0 is read as no size", () => {
	const row = { installed: "1", latest: "2", status: "ready" as const, checkedAt: "" };
	saveRows(t.paths, { a: { ...row, size: 0 }, b: { ...row, size: 5 } });
	const rows = loadRows(t.paths);
	expect(rows.a?.size).toBeUndefined();
	expect(rows.b?.size).toBe(5);
});

test("a seen release file keeps three strings, and a hand-edited entry missing one is dropped", () => {
	mkdirSync(t.paths.state, { recursive: true });
	writeFileSync(
		join(t.paths.state, "state.json"),
		JSON.stringify({
			seen: { fd: { tag: "v1", file: "fd.tar.gz", hash: "sha256:ab" }, bad: { tag: "v1", file: 3 } },
			changed: { fd: "v1" },
		}),
	);
	const s = loadState(t.paths);
	expect(s.seen).toEqual({ fd: { tag: "v1", file: "fd.tar.gz", hash: "sha256:ab" } });
	expect(s.changed).toEqual({ fd: "v1" });
});

test("PER_APP names every per-app map in State but installed, so removing an app clears them all", () => {
	const maps = Object.entries(loadState(t.paths))
		.filter(([k, v]) => k !== "settings" && k !== "installed" && typeof v === "object")
		.map(([k]) => k);

	expect(PER_APP.map(String).toSorted()).toEqual(maps.toSorted());
});

test("the notes reader's address and model are trimmed text; anything else, or text past 500 characters, takes the default", () => {
	expect(clampSettings({ notesReaderAddress: " http://127.0.0.1:1234/v1 ", notesReaderModel: "m" })).toMatchObject({
		notesReader: false,
		notesReaderAddress: "http://127.0.0.1:1234/v1",
		notesReaderModel: "m",
	});
	expect(clampSettings({ notesReader: "yes", notesReaderAddress: 7, notesReaderModel: "x".repeat(501) })).toMatchObject(
		{
			notesReader: false,
			notesReaderAddress: "",
			notesReaderModel: "",
		},
	);
});

test("the model-server key is kept 0600, read back, refused with white space and forgotten with null", () => {
	expect(readModelKey(t.paths)).toBeNull();
	expect(writeModelKey(t.paths, " sk-1 ")).toBe(true);
	expect(readModelKey(t.paths)).toBe("sk-1");
	expect(statSync(join(t.paths.state, "model-key")).mode & 0o777).toBe(0o600);
	expect(writeModelKey(t.paths, "two words")).toBe(false);
	expect(writeModelKey(t.paths, "")).toBe(false);
	expect(readModelKey(t.paths)).toBe("sk-1");
	expect(writeModelKey(t.paths, null)).toBe(true);
	expect(readModelKey(t.paths)).toBeNull();
});

test("a change kept for later is read at once, goes in with the next write, and is made on the file as it is then", () => {
	updateStateSoon(t.paths, (s) => {
		s.changed.fd = "v2";
	});
	expect(loadState(t.paths).changed).toEqual({ fd: "v2" });
	const file = join(t.paths.state, "state.json");
	expect(existsSync(file)).toBe(false);
	// Another Upkeep writes meanwhile: neither change is lost.
	mkdirSync(t.paths.state, { recursive: true });
	writeFileSync(file, JSON.stringify({ hold: { bat: true } }));
	flushState(t.paths);
	expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ hold: { bat: true }, changed: { fd: "v2" } });
	rmSync(file);
	expect(loadState(t.paths).changed).toEqual({});
	// One that cannot be written waits for the next write instead of being lost.
	updateStateSoon(t.paths, (s) => {
		s.changed.fd = "v3";
	});
	mkdirSync(join(file, "in-the-way"), { recursive: true });
	expect(() => flushState(t.paths)).toThrow();
	expect(loadState(t.paths).changed).toEqual({ fd: "v3" });
	rmSync(file, { recursive: true });
	flushState(t.paths);
	expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ changed: { fd: "v3" } });
});

test("a history row with a field missing or of another type is read without it, and a result no view knows is left out", () => {
	const good = row("fd", "2", "updated", { download: 1, backup: 1, install: 1, verify: 1 });
	mkdirSync(t.paths.data, { recursive: true });

	const lines = [
		good,
		{ runId: "r", at: "3", key: "bat", result: "updated" },
		{
			...good,
			key: "eza",
			name: 5,
			from: {},
			to: [],
			detail: { a: 1 },
			ms: "x",
			checked: "later",
			stages: null,
			freed: "9",
		},
		{ ...good, key: "jq", result: "a-later-word" },
	];

	writeFileSync(join(t.paths.data, "history.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
	const rows = readHistory(t.paths, 10);
	const bare = { from: null, to: null, result: "updated" as const, ms: 0, stages: {} };
	expect(rows).toEqual([
		{ ...bare, runId: good.runId, at: "2", key: "eza", name: "eza" },
		{ ...bare, runId: "r", at: "3", key: "bat", name: "bat" },
		good,
	]);
	// A check works out every app's stage widths from these rows, so one without its times ended the check for all.
	expect(stageWeights(rows, "bat", "archive")).toEqual(stageWeights([], "bat", "archive"));
});
