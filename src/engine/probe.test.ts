import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, renameSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROBE_TRUST_MS, probeAppImageMeta, probeCommand, probeVersion, readProbe, rememberedProbe } from "./probe";
import type { ProbeCache, ProbeResult } from "./probe";
import type { Run } from "./run";
import { ok, realRun, recordingRun, script, tempHome } from "./testkit";

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("probe");
});

afterEach(() => t.cleanup());

test("a version is read from the probe output", async () => {
	const s = script(join(t.dir, "fd"), 'echo "fd 10.5.1"');
	expect(await probeVersion(s, ["--version"], { run: realRun(t.paths) })).toEqual({ version: "10.5.1" });
});

test("a missing shared library is broken, not version 6", async () => {
	const s = script(
		join(t.dir, "cava"),
		'echo "cava: error while loading shared libraries: libx.so.6: cannot open shared object file" >&2; exit 127',
	);

	expect(await probeVersion(s, ["-v"], { run: realRun(t.paths) })).toEqual({
		state: "broken",
		detail: "cava: error while loading shared libraries: libx.so.6: cannot open shared object file",
	});
});

test("an AppImage that cannot load libfuse2 is broken, not version 2", () => {
	const out = "dlopen(): error loading libfuse.so.2\n\nAppImages require FUSE to run. \n";
	expect(readProbe(127, out)).toEqual({ state: "broken", detail: "dlopen(): error loading libfuse.so.2" });
	expect(readProbe(127, `\u001b[31m${out}`)).toEqual({
		state: "broken",
		detail: "dlopen(): error loading libfuse.so.2",
	});
});

test("terminal escapes are stripped before the version is read", () => {
	expect(readProbe(0, "\u001b[1;32mstarship\u001b[0m 1.24.1\n")).toEqual({ version: "1.24.1" });
	expect(readProbe(0, "\u001b]0;title\u0007zoxide 0.9.9")).toEqual({ version: "0.9.9" });
	expect(readProbe(0, "\u001b[?25l\u001b(Bfoo 1.2.3")).toEqual({ version: "1.2.3" });
});

test("empty output and output with no version are unknown; a missing file is absent", async () => {
	expect(readProbe(0, "")).toEqual({ state: "unknown", detail: "The version probe printed nothing." });
	expect(readProbe(0, "hello")).toEqual({ state: "unknown", detail: "hello" });
	expect(await probeVersion(join(t.dir, "none"), [], { run: realRun(t.paths) })).toEqual({ state: "absent" });
});

test("a probe that hangs is killed at the limit", async () => {
	const s = script(join(t.dir, "hang"), 'coproc { read -r _; }\nread -r -t 30 _ <&"${COPROC[0]}"');
	const r = await probeVersion(s, [], { run: realRun(t.paths), timeoutMs: 200 });
	expect(r).toEqual({ state: "unknown", detail: "The version probe printed nothing.", late: true });
});

test("probeCommand reads a command and is absent when it is not there", async () => {
	script(join(t.paths.home, ".local/bin/claude"), 'echo "2.1.322 (Claude Code)"');
	expect(await probeCommand(["claude", "--version"], { run: realRun(t.paths) })).toEqual({ version: "2.1.322" });
	expect(await probeCommand(["no-such-tool-here", "--version"], { run: realRun(t.paths) })).toEqual({
		state: "absent",
	});
});

test("the AppImage meta probe reads the mount point from stdout, reads metainfo and unmounts that path", async () => {
	const mnt = join(t.dir, "mount_abc");
	mkdirSync(join(mnt, "usr/share/metainfo"), { recursive: true });
	writeFileSync(
		join(mnt, "usr/share/metainfo/LRCGET.metainfo.xml"),
		'<component><releases><release date="2026-10-01" version="1.0.1"/><release version="0.9.0"/></releases></component>',
	);
	mkdirSync(join(t.dir, "mount_stale"), { recursive: true });

	const img = script(
		join(t.dir, "lrcget"),
		`if [ "$1" = "--appimage-mount" ]; then echo "${mnt}"; coproc { read -r _; }; read -r -t 30 _ <&"\${COPROC[0]}"; fi`,
	);

	const { run, calls } = recordingRun(t.paths, (argv) => (argv[0] === "fusermount" ? ok() : undefined));
	const tmpDir = join(t.paths.cache, "tmp");
	const r = await probeAppImageMeta(img, "usr/share/metainfo/LRCGET.metainfo.xml", { run, pollMs: 50 });
	expect(r).toEqual({ version: "1.0.1" });
	expect(calls.map((c) => c.argv)).toEqual([["fusermount", "-u", mnt]]);
	expect(readdirSync(tmpDir)).toEqual([]);
});

test("the meta probe reads X-AppImage-Version from a .desktop, and reports a missing mount", async () => {
	const mnt = join(t.dir, "m2");
	mkdirSync(mnt, { recursive: true });
	writeFileSync(join(mnt, "app.desktop"), "[Desktop Entry]\nName=T\nX-AppImage-Version=0.0.21\n");
	const img = script(join(t.dir, "t3"), `echo "${mnt}"; coproc { read -r _; }; read -r -t 30 _ <&"\${COPROC[0]}"`);
	const { run } = recordingRun(t.paths, () => ok());
	expect(await probeAppImageMeta(img, "app.desktop", { run, pollMs: 20 })).toEqual({ version: "0.0.21" });
	const silent = script(join(t.dir, "silent"), "exit 0");
	expect(await probeAppImageMeta(silent, "x.xml", { run, pollMs: 10, polls: 3 })).toEqual({
		state: "unknown",
		detail: `${silent} never reported a mount point.`,
	});
	expect(existsSync(join(t.dir, "nope"))).toBe(false);
});

test("the meta probe finds a metainfo whose name differs only in case", async () => {
	const mnt = join(t.dir, "mnt");
	mkdirSync(join(mnt, "usr/share/metainfo"), { recursive: true });
	writeFileSync(join(mnt, "usr/share/metainfo/lrcget.metainfo.xml"), '<release version="2.2.1" date="2026-10-23"/>');
	let stopped = 0;

	const run = Object.assign(async () => ok(), {
		start: () => ({ output: () => `${mnt}\n`, stop: async () => void (stopped += 1) }),
	});

	expect(
		await probeAppImageMeta(script(join(t.dir, "img"), "exit 0"), "usr/share/metainfo/LRCGET.metainfo.xml", { run }),
	).toEqual({ version: "2.2.1" });
	expect(stopped).toBe(1);
});

test("the meta probe starts the mount through the runner, and a runner that cannot start one reads unknown", async () => {
	const img = script(join(t.dir, "img"), "exit 0");
	const started: Array<Array<string>> = [];

	const run = Object.assign(async () => ok(), {
		start: (argv: Array<string>) => {
			started.push(argv);

			return { output: () => "", stop: async () => {} };
		},
	});

	expect(await probeAppImageMeta(img, "x.xml", { run, pollMs: 1, polls: 2 })).toMatchObject({ state: "unknown" });
	expect(started).toEqual([[img, "--appimage-mount"]]);
	expect(await probeAppImageMeta(img, "x.xml", { run: async () => ok(), pollMs: 1 })).toEqual({
		state: "unknown",
		detail: `${img} never reported a mount point.`,
	});
});

test("a probe given no limit is stopped at 10 s", async () => {
	const limits: Array<number | undefined> = [];

	const run = async (_argv: Array<string>, opts?: { timeoutMs?: number }) => {
		limits.push(opts?.timeoutMs);

		return ok("x 1.0.0");
	};

	await probeVersion(script(join(t.dir, "x"), "exit 0"), [], { run });
	await probeCommand(["x"], { run });
	expect(limits).toEqual([10_000, 10_000]);
});

test("the meta probe reads the version key of a .json inside the image", async () => {
	const mnt = join(t.dir, "m4");
	mkdirSync(join(mnt, "usr/share/cursor/resources/app"), { recursive: true });
	writeFileSync(
		join(mnt, "usr/share/cursor/resources/app/package.json"),
		'{"name": "cursor", "engines": {"version": "1.0"}, "version": "3.29.9"}\n',
	);
	const img = script(join(t.dir, "t4"), `echo "${mnt}"; coproc { read -r _; }; read -r -t 30 _ <&"\${COPROC[0]}"`);
	const { run } = recordingRun(t.paths, () => ok());
	expect(await probeAppImageMeta(img, "usr/share/cursor/resources/app/package.json", { run, pollMs: 20 })).toEqual({
		version: "3.29.9",
	});
});

test("a Qt program that cannot reach a display is asked again in Qt's offscreen mode; one that answers is not", async () => {
	// Like DB Browser for SQLite: with no display and no offscreen mode, Qt aborts before printing anything.
	const s = script(
		join(t.dir, "sqlitebrowser"),
		'[ "$QT_QPA_PLATFORM" = offscreen ] && echo "DB Browser for SQLite Version 3.13.1" || { echo "qt.qpa.xcb: could not connect to display" >&2; exit 134; }',
	);

	expect(await probeVersion(s, ["--version"], { run: realRun(t.paths) })).toEqual({ version: "3.13.1" });
});

test("a crash report's line numbers and paths are no version; one printed before the crash still is", () => {
	// wrangler 4 on Node 12: the line of Node's own loader was shown as "wrangler 818", up to date.
	const node =
		"internal/modules/cjs/loader.js:818\n  throw err;\n  ^\n\nError: Cannot find module 'node:fs'\n    at Module.require (internal/modules/cjs/loader.js:887:19)\n";

	expect(readProbe(1, node)).toEqual({ state: "unknown", detail: "Error: Cannot find module 'node:fs'" });

	const python =
		"Traceback (most recent call last):\n  File \"/usr/lib/python3.10/runpy.py\", line 196, in _run\nModuleNotFoundError: No module named 'click'\n";

	expect(readProbe(1, python)).toEqual({
		state: "unknown",
		detail: "ModuleNotFoundError: No module named 'click'",
	});

	const rust =
		"thread 'main' (12092) panicked at /cargo/registry/tauri-2.12.7/src/app.rs:1444:11:\nFailed to setup app\n";

	expect(readProbe(101, rust)).toMatchObject({ state: "unknown" });
	expect(readProbe(2, "panic: no config\n\ngoroutine 1 [running]:\n")).toMatchObject({ state: "unknown" });

	expect(readProbe(1, `tool 4.2.0\n${node}`)).toEqual({ version: "4.2.0" });
	// argocd's own error after its version is no crash report.
	expect(readProbe(1, "argocd: v3.6.7\nserver address unspecified\n")).toEqual({ version: "3.6.7" });
});

test("a program that fails for want of a newer runtime has not said its own version; one that said it first has", () => {
	const node =
		"Wrangler requires at least Node.js v22.0.0. You are using v20.19.2. Please update your version of Node.js.";

	expect(readProbe(1, `${node}\n\nConsider using a Node.js version manager.\n`)).toEqual({
		state: "unknown",
		detail: node,
	});

	const libc = "tool: /lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.39' not found (required by tool)";
	expect(readProbe(1, `${libc}\n`)).toEqual({ state: "unknown", detail: libc });

	expect(readProbe(1, `tool 4.2.0\n${node}\n`)).toEqual({ version: "4.2.0" });
	expect(readProbe(0, "tool 4.2.0 (requires Node 20.0.0)\n")).toEqual({ version: "4.2.0" });
});

test("a program that refuses the --version flag is asked with its version command; its first answer stands when that has none", async () => {
	// Argo CD: "version" prints the client's version, then fails for want of a server.
	const refuse = 'echo "Error: unknown flag: --version" >&2; exit 1';

	const s = script(
		join(t.dir, "argocd"),
		`[ "$1" = version ] && { echo "argocd: v3.6.7+803c55c"; exit 1; }; ${refuse}`,
	);

	expect(await probeVersion(s, ["--version"], { run: realRun(t.paths) })).toEqual({ version: "3.6.7" });

	const none = script(join(t.dir, "none"), `[ "$1" = version ] && { echo "unknown command"; exit 1; }; ${refuse}`);
	expect(await probeVersion(none, ["--version"], { run: realRun(t.paths) })).toEqual({
		state: "unknown",
		detail: "Error: unknown flag: --version",
	});

	// Taken as an argument instead, the word gives an address or a date, which is no version.
	for (const said of [
		"listening on 127.0.0.1:8080",
		"2026/12/23 10:11:12 open version: no such file",
		"dial tcp 10.0.0.5:443: connect: refused",
	]) {
		const other = script(join(t.dir, "other"), `[ "$1" = version ] && { echo "${said}"; exit 1; }; ${refuse}`);
		// oxlint-disable-next-line no-await-in-loop -- one program at a time
		expect(await probeVersion(other, ["--version"], { run: realRun(t.paths) })).toMatchObject({ state: "unknown" });
	}
});

test("a program that answers its version is run once, never in offscreen mode", async () => {
	const s = script(join(t.dir, "plain"), '[ -n "$QT_QPA_PLATFORM" ] && echo "asked twice" || echo "plain 2.0.0"');
	const { run, calls } = recordingRun(t.paths, () => undefined);
	expect(await probeVersion(s, ["--version"], { run })).toEqual({ version: "2.0.0" });
	expect(calls).toHaveLength(1);
});

test("a probed version is reused while the file is the same and under a day old, and read again when either changes", async () => {
	const file = script(join(t.dir, "tool"), 'echo "tool 1.0.0"');
	const cache: ProbeCache = new Map();
	let probes = 0;
	let answer: ProbeResult = { version: "1.0.0" };

	const probe = async () => {
		probes += 1;

		return answer;
	};

	const ask = (now: number, how = "args") => rememberedProbe(cache, "tool", file, how, now, probe);

	expect(await ask(0)).toEqual({ version: "1.0.0" });
	expect(await ask(1000)).toEqual({ version: "1.0.0" });
	expect(probes).toBe(1);
	// Asked another way (a table's version_args edited), the old answer does not count.
	await ask(1000, "other");
	expect(probes).toBe(2);
	// A day after the probe it runs again, whatever the file.
	await ask(1000 + PROBE_TRUST_MS);
	expect(probes).toBe(3);
	// A new file in its place, or the same one touched, runs it again.
	answer = { version: "1.10.0" };
	script(file, 'echo "tool 1.10.0"');
	expect(await ask(1000 + PROBE_TRUST_MS)).toEqual({ version: "1.10.0" });
	expect(probes).toBe(4);
	utimesSync(file, 5, 5);
	await ask(1000 + PROBE_TRUST_MS);
	expect(probes).toBe(5);
	// A link moved to another copy is another file.
	const link = join(t.dir, "link");
	const other = script(join(t.dir, "other"), 'echo "tool 1.1.0"');
	symlinkSync(file, link);
	await rememberedProbe(cache, "linked", link, "args", 0, probe);
	await rememberedProbe(cache, "linked", link, "args", 0, probe);
	expect(probes).toBe(6);
	symlinkSync(other, `${link}.new`);
	renameSync(`${link}.new`, link);
	await rememberedProbe(cache, "linked", link, "args", 0, probe);
	expect(probes).toBe(7);
});

test("a failed, broken or missing probe is never kept, and drops the version kept before it", async () => {
	const file = script(join(t.dir, "tool"), "exit 0");
	const cache: ProbeCache = new Map();
	let probes = 0;
	let answer: ProbeResult = { state: "broken", detail: "libx.so.6" };

	const probe = async () => {
		probes += 1;

		return answer;
	};

	expect(await rememberedProbe(cache, "tool", file, "args", 0, probe)).toEqual(answer);
	await rememberedProbe(cache, "tool", file, "args", 0, probe);
	expect(probes).toBe(2);
	answer = { state: "unknown" };
	await rememberedProbe(cache, "tool", file, "args", 0, probe);
	await rememberedProbe(cache, "tool", file, "args", 0, probe);
	expect(probes).toBe(4);
	answer = { version: "1.0.0" };
	await rememberedProbe(cache, "tool", file, "args", 0, probe);
	answer = { state: "absent" };
	expect(await rememberedProbe(cache, "tool", join(t.dir, "gone"), "args", 0, probe)).toEqual({ state: "absent" });
	expect(cache.has("tool")).toBe(false);
	expect(await rememberedProbe(cache, "tool", join(t.dir, "gone"), "args", 0, probe)).toEqual({ state: "absent" });
	expect(probes).toBe(7);
});

test("a file that changed while it was probed is not kept", async () => {
	const file = script(join(t.dir, "tool"), 'echo "tool 1.0.0"');
	const cache: ProbeCache = new Map();
	let probes = 0;

	const probe = async () => {
		probes += 1;
		script(file, `echo "tool 1.${probes}.0 replaced"`);

		return { version: "1.0.0" };
	};

	await rememberedProbe(cache, "tool", file, "args", 0, probe);
	await rememberedProbe(cache, "tool", file, "args", 0, probe);
	expect(probes).toBe(2);
});

test("a mount holds one of the runner's places from start to unmount, and its unmount takes no second place", async () => {
	const mnt = join(t.dir, "m5");
	mkdirSync(mnt, { recursive: true });
	writeFileSync(join(mnt, "app.desktop"), "X-AppImage-Version=4.0.0\n");
	const img = script(join(t.dir, "img5"), "exit 0");
	let holding = false;
	const order: Array<string> = [];

	const inner: Run = Object.assign(
		async (argv: Array<string>) => {
			order.push(`${holding ? "held" : "free"} ${argv[0]}`);

			return ok();
		},
		{
			start: () => {
				order.push(`${holding ? "held" : "free"} mount`);

				return { output: () => `${mnt}\n`, stop: async () => void order.push(`${holding ? "held" : "free"} stop`) };
			},
		},
	);

	const outer: Run = Object.assign(
		async () => {
			throw new Error("the unmount took another place");
		},
		{
			slot: async <T>(fn: (run: Run) => Promise<T>) => {
				holding = true;

				try {
					return await fn(inner);
				} finally {
					holding = false;
				}
			},
		},
	);

	expect(await probeAppImageMeta(img, "app.desktop", { run: outer })).toEqual({ version: "4.0.0" });
	expect(order).toEqual(["held mount", "held stop", "held fusermount"]);
	expect(await probeAppImageMeta(join(t.dir, "none"), "app.desktop", { run: outer })).toEqual({ state: "absent" });
});
