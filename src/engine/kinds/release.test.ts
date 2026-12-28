import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { AppSpec, Stage } from "../../shared/types";
import { listBackups, restoreBackup, takeBackup } from "../backup";
import type { FetchLike } from "../github";
import type { Run } from "../run";
import { readInflight } from "../store";
import { elfFile, failure, ok, realRun, recordingRun, script, tempHome, withCancel } from "../testkit";
import type { KindCtx, Target } from "./context";
import {
	canList,
	checkRelease,
	dlPath,
	installRelease,
	newestOf,
	probeInstalled,
	startsUntested,
	versionTarget,
} from "./release";

let t: ReturnType<typeof tempHome>;
let proc = "";
let assets: Record<string, Uint8Array<ArrayBuffer>> = {};
let release: Record<string, unknown> = {};
let lines: Array<string> = [];
let stages: Array<[Stage, number | null]> = [];

beforeEach(() => {
	t = tempHome("release");
	proc = join(t.dir, "proc");
	mkdirSync(proc);
	assets = {};
	lines = [];
	stages = [];
});

afterEach(() => t.cleanup());

const sha = (b: Uint8Array) => `sha256:${new Bun.CryptoHasher("sha256").update(b).digest("hex")}`;
const bash = (body: string) => new TextEncoder().encode(`#!/bin/bash\n${body}\n`);

function publish(tag: string, files: Record<string, Uint8Array<ArrayBuffer>>, digest = true): void {
	assets = files;
	release = {
		tag_name: tag,
		html_url: `https://github.com/o/r/releases/tag/${tag}`,
		published_at: "2026-11-09T00:00:00Z",
		body: "Notes.",
		assets: Object.entries(files).map(([name, b]) => ({
			name,
			browser_download_url: `https://dl.test/${name}`,
			size: b.length,
			digest: digest ? sha(b) : null,
		})),
	};
}

const limited: FetchLike = async () => new Response('{"message":"API rate limit exceeded"}', { status: 403 });

/** A release by tag answers only when a test published one with publishOld; by default it is GitHub's 404. */
let oldRelease: {
	tag: string;
	files: Record<string, Uint8Array<ArrayBuffer>>;
	/** The forge lists no digest for its files. */
	bare?: boolean;
	immutable?: boolean;
} | null = null;

const fakeFetch: FetchLike = async (url) => {
	const byTag = /\/releases\/tags\/([^/]+)$/.exec(url);

	if (byTag) {
		if (!oldRelease || decodeURIComponent(byTag[1] ?? "") !== oldRelease.tag) {
			return new Response('{"message":"Not Found"}', { status: 404 });
		}

		return Response.json({
			tag_name: oldRelease.tag,
			html_url: "",
			immutable: oldRelease.immutable === true,
			assets: Object.entries(oldRelease.files).map(([name, b]) => ({
				name,
				browser_download_url: `https://dl.test/old/${name}`,
				size: b.length,
				digest: oldRelease?.bare ? null : sha(b),
			})),
		});
	}

	const old = url.startsWith("https://dl.test/old/")
		? oldRelease?.files[url.replace("https://dl.test/old/", "")]
		: undefined;

	if (old) {
		return new Response(old);
	}

	if (url.startsWith("https://api.github.com/")) {
		return Response.json(url.includes("/releases?") ? [release] : release, {
			headers: { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "4999" },
		});
	}

	const name = url.replace("https://dl.test/", "");
	const body = assets[name];

	return body ? new Response(body) : new Response("missing", { status: 404 });
};

function ctx(run: Run = realRun(t.paths)): KindCtx {
	return {
		paths: t.paths,
		run,
		fetch: fakeFetch,
		token: null,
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
		log: (l) => lines.push(l),
		stage: (s, p) => stages.push([s, p]),
		procRoot: proc,
	};
}

const zen = (): AppSpec => ({
	key: "zen",
	name: "Zen Browser",
	kind: "appimage",
	repo: "zen-browser/desktop",
	asset: String.raw`x86_64\.AppImage$`,
	dest: "~/.local/bin/zen-browser.AppImage",
	process: "zen",
});

function installZen(version: string): string {
	const dest = script(join(t.paths.home, ".local/bin/zen-browser.AppImage"), `echo "zen ${version}"`);
	chmodSync(dest, 0o775);

	return dest;
}

async function checkAndTarget(spec: AppSpec, c: KindCtx): Promise<Target> {
	const checked = await checkRelease(spec, c);

	if (!checked?.target) {
		throw new Error(`no target: ${JSON.stringify(checked)}`);
	}

	return checked.target;
}

test("check: absent is left out and logged, fresh and ready are told apart", async () => {
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": bash('echo "zen 1.18.0b"') });
	expect(await checkRelease(zen(), ctx())).toBeNull();
	expect(lines).toEqual([
		`Zen Browser is not installed at ${join(t.paths.home, ".local/bin/zen-browser.AppImage")}, skipped.`,
	]);
	installZen("1.17.9b");
	const ready = await checkRelease(zen(), ctx());
	expect(ready).toMatchObject({
		installed: "1.17.9b",
		latest: "1.18.0b",
		status: "ready",
		releaseUrl: "https://github.com/o/r/releases/tag/1.18.0b",
		publishedAt: "2026-11-09T00:00:00Z",
		notes: "Notes.",
	});
	expect(ready?.size).toBeGreaterThan(0);
	installZen("1.18.0b");
	expect((await checkRelease(zen(), ctx()))?.status).toBe("fresh");
});

test("check: a missing asset, a rate limit, and several matching assets", async () => {
	installZen("1.0.0");
	publish("1.1.0", { "zen.aarch64.tar.gz": bash("") });
	expect(await checkRelease(zen(), ctx())).toMatchObject({
		status: "problem",
		detail: String.raw`No release asset matches x86_64\.AppImage$.`,
	});
	publish("1.1.0", { "a-x86_64.AppImage": bash(""), "b-x86_64.AppImage": bash("") });
	expect(await checkRelease(zen(), ctx())).toMatchObject({
		status: "problem",
		detail: String.raw`More than one release asset matches x86_64\.AppImage$: a-x86_64.AppImage, b-x86_64.AppImage. Narrow the pattern in apps.toml.`,
	});
	const c = { ...ctx(), fetch: limited };
	expect(await checkRelease(zen(), c)).toMatchObject({ status: "problem", installed: "1.0.0", latest: null });
});

test("install: an AppImage is downloaded, backed up, swapped in with its mode, and verified", async () => {
	const dest = installZen("1.17.9b");
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": bash('echo "zen 1.18.0b"') });
	const c = ctx();
	const outcome = await installRelease(zen(), await checkAndTarget(zen(), c), c);
	expect(outcome).toMatchObject({ result: "done", installed: "1.18.0b", restartToApply: false });
	expect(outcome.detail).toBeUndefined();
	expect(Object.keys(outcome.stages)).toEqual(["download", "backup", "install", "verify"]);
	expect(statSync(dest).mode & 0o777).toBe(0o775);
	expect(listBackups(t.paths, "zen").map((p) => p.version)).toEqual(["1.17.9b"]);
	expect(readFileSync(join(t.paths.data, "backups/zen/1.17.9b/zen-browser.AppImage"), "utf8")).toContain("zen 1.17.9b");
	expect(stages.map(([s]) => s)).toContain("verify");
	expect(stages.find(([s, p]) => s === "download" && p === 100)).toBeDefined();
	expect(readInflight(t.paths)).toBeNull();
	expect(readdirSync(join(t.paths.cache, "dl"))).toEqual([]);
	expect(existsSync(`${dest}.upkeep-new`)).toBe(false);
});

test("install: an AppImage saved without the execute bit can be started once it is updated", async () => {
	const dest = installZen("1.17.9b");
	chmodSync(dest, 0o640);
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": bash('echo "zen 1.18.0b"') });
	const c = ctx();
	const spec = { ...zen(), probe: false };
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({ result: "done" });
	expect(statSync(dest).mode & 0o777).toBe(0o750);
});

test("install: a private repo's file comes through GitHub's API with the person's gh token", async () => {
	installZen("1.17.9b");
	const body = bash('echo "zen 1.18.0b"');
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": body });
	release.assets = [
		{
			name: "zen.linux-x86_64.AppImage",
			browser_download_url: "https://dl.test/zen.linux-x86_64.AppImage",
			url: "https://api.github.com/repos/o/r/releases/assets/9",
			size: body.length,
			digest: sha(body),
		},
	];
	const asked: Array<string> = [];

	const privateFetch: FetchLike = async (url, init) => {
		const auth = new Headers(init?.headers).get("authorization");
		asked.push(`${url} ${auth ?? "-"}`);

		if (url.endsWith("/releases/assets/9")) {
			return auth === "Bearer tok" ? new Response(body) : new Response("Not Found", { status: 404 });
		}

		// The public link is GitHub's 404 for a private repo, as it is to anyone not signed in in a browser.
		if (url.startsWith("https://dl.test/")) {
			return new Response("Not Found", { status: 404 });
		}

		return fakeFetch(url, init);
	};

	const c = { ...ctx(), fetch: privateFetch, token: "tok" };
	const outcome = await installRelease(zen(), await checkAndTarget(zen(), c), c);
	expect(outcome).toMatchObject({ result: "done", installed: "1.18.0b" });
	expect(asked.filter((a) => !a.includes("/releases/latest"))).toEqual([
		"https://dl.test/zen.linux-x86_64.AppImage -",
		"https://api.github.com/repos/o/r/releases/assets/9 Bearer tok",
	]);
});

test("install: a running app is replaced and marked restart to apply", async () => {
	installZen("1.17.9b");
	mkdirSync(join(proc, "4242"));
	writeFileSync(join(proc, "4242/comm"), "zen\n");
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": bash('echo "zen 1.18.0b"') });
	const c = ctx();
	const outcome = await installRelease(zen(), await checkAndTarget(zen(), c), c);
	expect(outcome).toMatchObject({ result: "done", restartToApply: true });
});

test("install: a new version that will not start is rolled back to the restore point", async () => {
	const dest = installZen("1.17.9b");
	publish("1.18.0b", {
		"zen.linux-x86_64.AppImage": bash('echo "zen: error while loading shared libraries: libgtk-4.so.1" >&2; exit 127'),
	});
	const c = ctx();
	const outcome = await installRelease(zen(), await checkAndTarget(zen(), c), c);
	// The old copy is back in place before anything else is asked.
	expect(readFileSync(dest, "utf8")).toContain('echo "zen 1.17.9b"');
	expect(outcome).toMatchObject({
		result: "rolled_back",
		installed: "1.17.9b",
		detail: "Would not start after the update. Restored 1.17.9b.",
	});
	expect(statSync(dest).mode & 0o777).toBe(0o775);
});

test("install: with no digest the release's own SHA256SUMS is read at check time and holds the download to it", async () => {
	installZen("1.17.9b");
	const file = bash('echo "zen 1.18.0b"');
	const hex = sha(file).slice(7);
	const sums = new TextEncoder().encode(`${hex}  zen.linux-x86_64.AppImage\n`);
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": file, SHA256SUMS: sums }, false);
	const c = ctx();
	const target = await checkAndTarget(zen(), c);
	expect(target.asset?.sum).toEqual({ algo: "sha256", hex, file: "SHA256SUMS" });
	expect(target.locked).toBeUndefined();
	const outcome = await installRelease(zen(), target, c);
	expect(outcome).toMatchObject({ result: "done", checked: "sums" });
	expect(lines.some((l) => l.endsWith("matches SHA256SUMS"))).toBe(true);
});

test("install: a checksum file naming the file with another hash changes nothing; the forge's digest says so", async () => {
	const dest = installZen("1.17.9b");
	const file = bash('echo "zen 1.18.0b"');
	const sums = new TextEncoder().encode(`${"0".repeat(64)}  zen.linux-x86_64.AppImage\n`);
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": file, "checksums.txt": sums }, false);
	const c = ctx();
	expect(await failure(installRelease(zen(), await checkAndTarget(zen(), c), c))).toContain(
		"Checksum does not match checksums.txt in the release, so nothing was installed. You can skip this version.",
	);
	expect(readFileSync(dest, "utf8")).toContain("zen 1.17.9b");
	// With a digest the checksum file is never asked for, and the outcome says the forge's record matched.
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": file, "checksums.txt": sums });
	release.immutable = true;
	const target = await checkAndTarget(zen(), c);
	expect(target.asset?.sum).toBeUndefined();
	expect(target.locked).toBe(true);
	expect(await installRelease(zen(), target, c)).toMatchObject({ result: "done", checked: "digest" });
	expect(lines.some((l) => l.endsWith("matches the forge's SHA-256 record"))).toBe(true);
});

test("install: a download that fails a kept checksum reads the checksum file again once, and passes a re-upload", async () => {
	const dest = installZen("1.17.9b");
	const name = "zen.linux-x86_64.AppImage";
	const first = bash('echo "zen 1.18.0b"');
	const sumsOf = (b: Uint8Array) => new TextEncoder().encode(`${sha(b).slice(7)}  ${name}\n`);
	publish("1.18.0b", { [name]: first, SHA256SUMS: sumsOf(first) }, false);
	const c = ctx();
	await checkAndTarget(zen(), c);
	// The maintainer re-uploads the file under the same tag, but not yet its checksum file: still a mismatch. The next
	// check sees the new size, and the kept hash from the first.
	const rebuilt = bash('echo "zen 1.18.0b" # rebuilt');
	publish("1.18.0b", { [name]: rebuilt, SHA256SUMS: sumsOf(first) }, false);
	const target = await checkAndTarget(zen(), c);
	expect(target.asset?.sum?.hex).toBe(sha(first).slice(7));
	oldRelease = { tag: "1.18.0b", files: { [name]: rebuilt, SHA256SUMS: sumsOf(first) } };
	expect(await failure(installRelease(zen(), target, c))).toContain(
		`Checksum does not match SHA256SUMS in the release`,
	);
	expect(readFileSync(dest, "utf8")).toContain("zen 1.17.9b");
	// Then the checksum file too: the install reads it again and checks the download against the new line.
	oldRelease = { tag: "1.18.0b", files: { [name]: rebuilt, SHA256SUMS: sumsOf(rebuilt) } };
	expect(await installRelease(zen(), target, c)).toMatchObject({ result: "done", checked: "sums" });
	expect(lines.some((l) => l.startsWith("SHA256SUMS changed since the check"))).toBe(true);
	oldRelease = null;
});

test("install: a checksum that does not match changes nothing", async () => {
	const dest = installZen("1.17.9b");
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": bash('echo "zen 1.18.0b"') });
	const c = ctx();
	const target = await checkAndTarget(zen(), c);

	if (target.asset) {
		target.asset.digest = "sha256:00";
	}

	expect(await failure(installRelease(zen(), target, c))).toContain("Checksum does not match the release.");
	expect(readFileSync(dest, "utf8")).toContain("zen 1.17.9b");
	expect(readInflight(t.paths)).toBeNull();
});

/** A runner whose getconf says this system has glibc 2.35; everything else runs for real in the temp home. */
const glibc235 = () =>
	recordingRun(t.paths, (argv) => (argv.join(" ") === "getconf GNU_LIBC_VERSION" ? ok("glibc 2.35\n") : undefined));

test("install: a program that needs a newer glibc is refused after the download, before the restore point", async () => {
	const dest = installZen("1.17.9b");
	const ld = join(t.dir, "ld.so");
	writeFileSync(ld, "");
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": elfFile({ interp: ld, versions: ["GLIBC_2.39"] }) });
	const c = ctx(glibc235().run);
	const outcome = await installRelease(zen(), await checkAndTarget(zen(), c), c);
	expect(outcome).toMatchObject({
		result: "failed",
		installed: "1.17.9b",
		detail: "Zen Browser 1.18.0b needs glibc 2.39; this system has 2.35, so nothing was installed.",
	});
	expect(Object.keys(outcome.stages)).toEqual(["download"]);
	expect(readFileSync(dest, "utf8")).toContain("zen 1.17.9b");
	expect(listBackups(t.paths, "zen")).toEqual([]);
	expect(readInflight(t.paths)).toBeNull();
	expect(readdirSync(join(t.paths.cache, "dl"))).toEqual([]);
});

test("install: a CUDA build the loaded NVIDIA driver is too old for is refused before the download", async () => {
	const dest = installZen("1.17.9b");
	mkdirSync(join(proc, "driver/nvidia"), { recursive: true });
	writeFileSync(
		join(proc, "driver/nvidia/version"),
		"NVRM version: NVIDIA UNIX x86_64 Kernel Module  470.256.02  Thu May  2\n",
	);
	publish("1.18.0b", { "zen-cuda-12.8-x86_64.AppImage": bash('echo "zen 1.18.0b"') });
	const c = ctx();
	const outcome = await installRelease(zen(), await checkAndTarget(zen(), c), c);
	expect(outcome).toMatchObject({
		result: "failed",
		installed: "1.17.9b",
		detail:
			"Zen Browser 1.18.0b is built for CUDA 12, which needs NVIDIA driver 525 or newer; this computer runs 470.256.02, so nothing was installed. Update the NVIDIA driver with the system's updater and restart, then update Zen Browser again.",
	});
	expect(Object.keys(outcome.stages)).toEqual([]);
	expect(readFileSync(dest, "utf8")).toContain("zen 1.17.9b");
	expect(existsSync(dlPath(t.paths, "zen", "zen-cuda-12.8-x86_64.AppImage"))).toBe(false);
});

test("install: an archive's program whose loader is missing is refused before anything changes", async () => {
	const bin = join(t.paths.home, ".local/bin");
	script(join(bin, "uv"), 'echo "uv 0.9.1"');
	const src = join(t.dir, "tarsrc");
	mkdirSync(join(src, "uv-x86_64-unknown-linux-gnu"), { recursive: true });
	writeFileSync(join(src, "uv-x86_64-unknown-linux-gnu/uv"), elfFile({ interp: "/nonexistent/ld-musl-x86_64.so.1" }));
	const out = join(t.dir, "out.tar.gz");
	expect((await realRun(t.paths)(["tar", "czf", out, "-C", src, "."])).code).toBe(0);
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.tar.gz": new Uint8Array(readFileSync(out)) });
	const spec = uv(["uv-x86_64-unknown-linux-gnu/uv"]);
	const { run, calls } = glibc235();
	const c = ctx(run);
	const outcome = await installRelease(spec, await checkAndTarget(spec, c), c);
	expect(outcome).toMatchObject({
		result: "failed",
		installed: "0.9.1",
		detail:
			"uv 0.9.2 needs /nonexistent/ld-musl-x86_64.so.1, which this system does not have, so nothing was installed.",
	});
	expect(readFileSync(join(bin, "uv"), "utf8")).toContain("uv 0.9.1");
	expect(existsSync(join(t.paths.data, "backups/uv"))).toBe(false);
	expect(calls.map((x) => x.argv[0])).not.toContain("install");
	expect(readdirSync(join(t.paths.cache, "dl"))).toEqual([]);
});

async function tarball(files: Record<string, string>): Promise<Uint8Array<ArrayBuffer>> {
	const src = join(t.dir, "tarsrc");

	for (const [name, body] of Object.entries(files)) {
		script(join(src, name), body);
	}

	const out = join(t.dir, "out.tar.gz");
	const r = await realRun(t.paths)(["tar", "czf", out, "-C", src, "."]);

	if (r.code !== 0) {
		throw new Error(r.stderr);
	}

	return new Uint8Array(readFileSync(out));
}

const uv = (bins: Array<string>): AppSpec => ({
	key: "uv",
	name: "uv",
	kind: "archive",
	repo: "astral-sh/uv",
	asset: String.raw`x86_64-unknown-linux-gnu\.tar\.gz$`,
	dest: "~/.local/bin/uv",
	bins,
});

test("install: an archive installs every bin, finding one by base name when its path is missing", async () => {
	const bin = join(t.paths.home, ".local/bin");
	script(join(bin, "uv"), 'echo "uv 0.9.1"');
	script(join(bin, "uvx"), 'echo "uvx 0.9.1"');
	publish("0.9.2", {
		"uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({
			"uv-x86_64-unknown-linux-gnu/uv": 'echo "uv 0.9.2"',
			"deeper/place/uvx": 'echo "uvx 0.9.2"',
		}),
	});
	const spec = uv(["uv-x86_64-unknown-linux-gnu/uv", "uv-x86_64-unknown-linux-gnu/uvx"]);
	const c = ctx();
	const outcome = await installRelease(spec, await checkAndTarget(spec, c), c);
	expect(outcome).toMatchObject({ result: "done", installed: "0.9.2" });
	expect(readFileSync(join(bin, "uvx"), "utf8")).toContain("uvx 0.9.2");
	expect(statSync(join(bin, "uvx")).mode & 0o777).toBe(0o755);
	expect(readdirSync(join(t.paths.data, "backups/uv/0.9.1")).toSorted()).toEqual(["meta.json", "uv", "uvx"]);
	expect(readdirSync(join(t.paths.cache, "dl"))).toEqual([]);
});

test("install: a top folder named like the program is searched, not installed as the program", async () => {
	// btop's archive: btop/bin/btop beside btop/themes; a bin listed as "btop" points at the folder first.
	const bin = join(t.paths.home, ".local/bin");
	script(join(bin, "uv"), 'echo "uv 0.9.1"');
	publish("0.9.2", {
		"uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({
			"uv/bin/uv": 'echo "uv 0.9.2"',
			"uv/themes/default.theme": "x",
		}),
	});
	const spec = uv(["uv"]);
	const c = ctx();
	const outcome = await installRelease(spec, await checkAndTarget(spec, c), c);
	expect(outcome).toMatchObject({ result: "done", installed: "0.9.2" });
	expect(readFileSync(join(bin, "uv"), "utf8")).toContain("uv 0.9.2");
});

/** An archive of one top folder d, with links beside its files: a link's name to what it points at. */
async function linkedTarball(files: Record<string, string>, links: Record<string, string>) {
	for (const [name, to] of Object.entries(links)) {
		mkdirSync(join(t.dir, "tarsrc", name, ".."), { recursive: true });
		symlinkSync(to, join(t.dir, "tarsrc", name));
	}

	return tarball(files);
}

test("install: a bin may be a link only when it stays in the archive", async () => {
	const bin = join(t.paths.home, ".local/bin");
	const secret = join(t.dir, "secret");
	writeFileSync(secret, "root:hash\n", { mode: 0o600 });
	script(join(bin, "uv"), 'echo "uv 0.9.1"');
	const files = { "d/real/uv": 'echo "uv 0.9.2"' };
	const links = { "d/uv": "real/uv", "d/uvx": secret, "d/out": t.dir };
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.tar.gz": await linkedTarball(files, links) });

	const { run, calls } = recordingRun(t.paths, (argv) =>
		argv[0] === "sudo" ? { code: 1, stdout: "", stderr: "not here", timedOut: false } : undefined,
	);

	const c = ctx(run);

	for (const bins of [
		["d/uv", "d/uvx"],
		["d/uv", "d/out/secret"],
	]) {
		const spec = uv(bins);
		// oxlint-disable-next-line no-await-in-loop -- one install at a time, into the same home
		expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({ result: "failed" });
		expect(readFileSync(join(bin, "uv"), "utf8")).toContain("uv 0.9.1");
	}

	const root = { ...uv(["d/uvx"]), sudo: true };
	await installRelease(root, await checkAndTarget(root, c), c);
	expect(calls.filter((x) => x.argv.includes("install") && /uvx|secret/.test(x.argv.join(" ")))).toEqual([]);
	const inner = uv(["d/uv"]);
	expect(await installRelease(inner, await checkAndTarget(inner, c), c)).toMatchObject({ result: "done" });
	expect(readFileSync(join(bin, "uv"), "utf8")).toContain("uv 0.9.2");
});

test("install: when one bin cannot be installed every bin is restored", async () => {
	const bin = join(t.paths.home, ".local/bin");
	script(join(bin, "uv"), 'echo "uv 0.9.1"');
	script(join(bin, "uvx"), 'echo "uvx 0.9.1"');
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({ "d/uv": 'echo "uv 0.9.2"' }) });
	const spec = uv(["d/uv", "d/uvx"]);
	const c = ctx();
	const outcome = await installRelease(spec, await checkAndTarget(spec, c), c);
	expect(outcome).toMatchObject({ result: "failed", detail: "Could not install uvx. Restored 0.9.1." });
	expect(readFileSync(join(bin, "uv"), "utf8")).toContain("uv 0.9.1");
	expect(readInflight(t.paths)).toBeNull();
});

const rustdesk = (dest: string): AppSpec => ({
	key: "rustdesk",
	name: "RustDesk",
	kind: "deb",
	repo: "rustdesk/rustdesk",
	asset: String.raw`x86_64\.deb$`,
	dest,
	sudo: true,
});

test("install: a deb goes through sudo -n dpkg -i; with no release of the installed version there is no point", async () => {
	oldRelease = null;
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });

	const { run, calls } = recordingRun(t.paths, (argv) => {
		if (argv[2] !== "dpkg") {
			return undefined;
		}

		script(dest, 'echo "1.4.3"');

		return ok("Setting up rustdesk (1.4.3) ...\n");
	});

	const c = ctx(run);
	const outcome = await installRelease(rustdesk(dest), await checkAndTarget(rustdesk(dest), c), c);
	expect(outcome).toMatchObject({ result: "done", installed: "1.4.3" });
	const dpkg = calls.find((x) => x.argv[2] === "dpkg");
	expect(dpkg?.argv).toEqual([
		"sudo",
		"-n",
		"dpkg",
		"-i",
		join(t.paths.cache, "dl/rustdesk-rustdesk-1.4.3-x86_64.deb"),
	]);
	expect(listBackups(t.paths, "rustdesk")).toEqual([]);
	expect(lines.some((l) => l.startsWith("No restore point: 1.4.2: GitHub answered 404"))).toBe(true);
});

test("install: a deb keeps the installed version's package as its point, and a new one that will not start gets it back", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	const oldDebBytes = new Uint8Array([9, 9, 9]);
	oldRelease = { tag: "1.4.2", files: { "rustdesk-1.4.2-x86_64.deb": oldDebBytes } };
	publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });
	const installed: Array<string> = [];

	const { run } = recordingRun(t.paths, (argv) => {
		if (argv[2] !== "dpkg") {
			return undefined;
		}

		const file = argv[4] ?? "";
		installed.push(file.split("/").at(-1) ?? "");
		// The new package breaks the program; the old one puts it back.
		script(dest, file.includes("1.4.2") ? 'echo "1.4.2"' : "exit 1");

		return ok();
	});

	const c = ctx(run);
	const outcome = await installRelease(rustdesk(dest), await checkAndTarget(rustdesk(dest), c), c);
	expect(outcome).toMatchObject({ result: "rolled_back", installed: "1.4.2" });
	expect(installed).toEqual(["rustdesk-rustdesk-1.4.3-x86_64.deb", "rustdesk-1.4.2-x86_64.deb"]);
	expect(listBackups(t.paths, "rustdesk").map((p) => p.version)).toEqual(["1.4.2"]);
	oldRelease = null;
});

const rustdeskRpm = (dest: string): AppSpec => ({ ...rustdesk(dest), kind: "rpm", asset: String.raw`x86_64\.rpm$` });

test("install: an rpm goes through sudo -n rpm -U --oldpackage, keeps a point marked rpm, and a refusal restores it", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	oldRelease = { tag: "1.4.2", files: { "rustdesk-1.4.2-x86_64.rpm": new Uint8Array([9, 9, 9]) } };
	publish("1.4.3", { "rustdesk-1.4.3-x86_64.rpm": new Uint8Array([1, 2, 3]) });

	const { run, calls } = recordingRun(t.paths, (argv) => {
		if (argv[2] !== "rpm") {
			return undefined;
		}

		// The old version is still in, since rpm refused the new one: without --replacepkgs it says "already installed".
		return argv.at(-1)?.includes("1.4.2") && argv.includes("--replacepkgs")
			? ok()
			: { code: 1, stdout: "", stderr: "rpm: error", timedOut: false };
	});

	const c = ctx(run);
	const outcome = await installRelease(rustdeskRpm(dest), await checkAndTarget(rustdeskRpm(dest), c), c);
	expect(outcome).toMatchObject({
		result: "rolled_back",
		installed: "1.4.2",
		detail: "rpm could not install rustdesk-1.4.3-x86_64.rpm. Restored 1.4.2.",
	});
	const rpms = calls.filter((x) => x.argv[2] === "rpm").map((x) => x.argv);
	expect(rpms[0]).toEqual([
		"sudo",
		"-n",
		"rpm",
		"--define=_pkgverify_level digest",
		"-U",
		"--oldpackage",
		"--replacepkgs",
		join(t.paths.cache, "dl/rustdesk-rustdesk-1.4.3-x86_64.rpm"),
	]);
	expect(rpms).toHaveLength(2);
	const meta = JSON.parse(readFileSync(join(t.paths.data, "backups/rustdesk/1.4.2/meta.json"), "utf8"));
	expect(meta.rpm).toBe(true);
	expect(meta.deb).toBeUndefined();
	oldRelease = null;
});

test("install: sudo that wants a password fails plainly", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });

	const { run } = recordingRun(t.paths, (argv) =>
		argv[0] === "sudo" ? { code: 1, stdout: "", stderr: "sudo: a password is required", timedOut: false } : undefined,
	);

	const c = ctx(run);
	const outcome = await installRelease(rustdesk(dest), await checkAndTarget(rustdesk(dest), c), c);
	expect(outcome).toMatchObject({
		result: "failed",
		detail: "sudo needs a password here. Let it run this step without one, or install this update yourself.",
	});
	expect(readInflight(t.paths)).toBeNull();
});

test("install: a deb that dpkg refuses gets the installed version's package back", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	oldRelease = { tag: "1.4.2", files: { "rustdesk-1.4.2-x86_64.deb": new Uint8Array([9, 9, 9]) } };
	publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });

	const { run } = recordingRun(t.paths, (argv) => {
		if (argv[2] !== "dpkg") {
			return undefined;
		}

		return (argv[4] ?? "").includes("1.4.2") ? ok() : { code: 1, stdout: "", stderr: "dpkg: error", timedOut: false };
	});

	const c = ctx(run);
	const outcome = await installRelease(rustdesk(dest), await checkAndTarget(rustdesk(dest), c), c);
	expect(outcome).toMatchObject({
		result: "rolled_back",
		installed: "1.4.2",
		detail: "dpkg could not install rustdesk-1.4.3-x86_64.deb. Restored 1.4.2.",
	});
	oldRelease = null;
});

test("install: an update of a deb that needs missing packages never reaches dpkg, restore point or not", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	oldRelease = { tag: "1.4.2", files: { "rustdesk-1.4.2-x86_64.deb": new Uint8Array([9, 9, 9]) } };
	publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });

	const { run, calls } = recordingRun(t.paths, (argv) => {
		if (argv[0] === "dpkg-deb") {
			return ok("rustdesk\n");
		}

		if (argv[0] === "dpkg-query") {
			return ok("installed");
		}

		if (argv[0] === "apt-get") {
			return {
				code: 100,
				stdout: " rustdesk : Depends: libgone1 but it is not installable\n",
				stderr: "",
				timedOut: false,
			};
		}

		return argv[0] === "sudo" ? ok() : undefined;
	});

	const c = ctx(run);
	expect(await installRelease(rustdesk(dest), await checkAndTarget(rustdesk(dest), c), c)).toMatchObject({
		result: "failed",
		installed: "1.4.2",
		detail: "dpkg could not install rustdesk-1.4.3-x86_64.deb. See the log.",
	});
	expect(calls.filter((x) => x.argv.includes("-i"))).toEqual([]);
	oldRelease = null;
});

test("install: a deb whose point cannot go back says so, and an ambiguous old release keeps no point", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	oldRelease = { tag: "1.4.2", files: { "rustdesk-1.4.2-x86_64.deb": new Uint8Array([9]) } };
	publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });

	const { run } = recordingRun(t.paths, (argv) => {
		if (argv[2] !== "dpkg") {
			return undefined;
		}

		script(dest, "exit 1");

		return (argv[4] ?? "").includes("1.4.2") ? { code: 1, stdout: "", stderr: "", timedOut: false } : ok();
	});

	const c = ctx(run);
	expect(await installRelease(rustdesk(dest), await checkAndTarget(rustdesk(dest), c), c)).toMatchObject({
		result: "failed",
		// What the disk holds after the failed putting back, as a probe reads it: here the broken copy, no version.
		installed: null,
		detail: "Would not start after the update, and putting 1.4.2 back failed. See the log.",
	});
	script(dest, 'echo "1.4.2"');
	oldRelease = {
		tag: "1.4.2",
		files: {
			"rustdesk-1.4.2-x86_64.deb": new Uint8Array([9]),
			"rustdesk-1.4.2-sciter-x86_64.deb": new Uint8Array([8]),
		},
	};
	rmSync(join(t.paths.data, "backups"), { recursive: true, force: true });
	await installRelease(rustdesk(dest), await checkAndTarget(rustdesk(dest), c), c);
	expect(lines.some((l) => l.startsWith("No restore point: more than one 1.4.2 asset matches"))).toBe(true);
	oldRelease = null;
});

const BIN_UV = () => join(t.paths.home, ".local/bin");
const SUDO = { code: 1, stdout: "", stderr: "sudo: a password is required", timedOut: false };

test("install: the AppImage is renamed in, so a process holding the old file keeps it", async () => {
	const dest = installZen("1.17.9b");
	const held = join(t.dir, "held");
	linkSync(dest, held);
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": bash('echo "zen 1.18.0b"') });
	const c = ctx();
	expect(await installRelease(zen(), await checkAndTarget(zen(), c), c)).toMatchObject({ result: "done" });
	expect(readFileSync(held, "utf8")).toContain("zen 1.17.9b");
	expect(readFileSync(dest, "utf8")).toContain("zen 1.18.0b");
});

test("install: a symlinked dest is updated through the link and stays a link", async () => {
	const real = script(join(t.paths.home, "Apps/zen-real.AppImage"), 'echo "zen 1.17.9b"');
	const dest = join(t.paths.home, ".local/bin/zen-browser.AppImage");
	mkdirSync(join(t.paths.home, ".local/bin"), { recursive: true });
	symlinkSync(real, dest);
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": bash('echo "zen 1.18.0b"') });
	const c = ctx();
	expect(await installRelease(zen(), await checkAndTarget(zen(), c), c)).toMatchObject({ result: "done" });
	expect(lstatSync(dest).isSymbolicLink()).toBe(true);
	expect(readFileSync(real, "utf8")).toContain("zen 1.18.0b");
	expect(readdirSync(join(t.paths.home, "Apps"))).toEqual(["zen-real.AppImage"]);
});

test("install: an unwritable bin directory throws, keeps the old copy and its restore point, and clears inflight", async () => {
	const dest = installZen("1.17.9b");
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": bash('echo "zen 1.18.0b"') });
	const c = ctx();
	const target = await checkAndTarget(zen(), c);
	chmodSync(join(t.paths.home, ".local/bin"), 0o555);

	try {
		expect(await failure(installRelease(zen(), target, c))).toContain("EACCES");
	} finally {
		chmodSync(join(t.paths.home, ".local/bin"), 0o755);
	}

	expect(readFileSync(dest, "utf8")).toContain("zen 1.17.9b");
	expect(listBackups(t.paths, "zen").map((p) => p.version)).toEqual(["1.17.9b"]);
	expect(readInflight(t.paths)).toBeNull();
});

test("install: a bin failure whose restore also fails says the restore failed", async () => {
	script(join(BIN_UV(), "uv"), 'echo "uv 0.9.1"');
	script(join(BIN_UV(), "uvx"), 'echo "uvx 0.9.1"');
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({ "d/uv": 'echo "uv 0.9.2"' }) });

	const { run } = recordingRun(t.paths, (argv) =>
		argv[0] === "install" && argv[3]?.includes("/backups/")
			? { code: 1, stdout: "", stderr: "install: No space left on device", timedOut: false }
			: undefined,
	);

	const spec = uv(["d/uv", "d/uvx"]);
	const c = ctx(run);
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({
		result: "failed",
		detail: "Could not install uvx. Restore failed: Could not restore uv: install: No space left on device",
	});
});

test("install: a copy that comes out short is never moved over the old bin", async () => {
	script(join(BIN_UV(), "uv"), 'echo "uv 0.9.1"');
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({ "d/uv": 'echo "uv 0.9.2"' }) });

	const { run, calls } = recordingRun(t.paths, (argv) => {
		if (argv[0] !== "install" || argv[3]?.includes("/backups/")) {
			return undefined;
		}

		writeFileSync(argv[4] ?? "", "short");

		return ok();
	});

	const spec = uv(["d/uv"]);
	const c = ctx(run);
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({ result: "failed" });
	const i = calls.findIndex((x) => x.argv[0] === "install");
	expect(calls[i + 1]?.argv).toEqual(["rm", "-f", join(BIN_UV(), "uv.upkeep-new")]);
	expect(readFileSync(join(BIN_UV(), "uv"), "utf8")).toContain("uv 0.9.1");
});

test("install: with no restore point from this run, a broken new copy is not rolled back to an older one", async () => {
	const dest = installZen("1.0.0");
	const old = script(join(t.dir, "ancient/zen.AppImage"), 'echo "zen 0.5.0"');
	await takeBackup(t.paths, zen(), "0.5.0", [old], "2026-01-01T00:00:00.000Z");
	writeFileSync(old, "untouched");
	publish("1.1.0", {
		"zen.linux-x86_64.AppImage": bash('echo "x: error while loading shared libraries: libgtk.so" >&2; exit 127'),
	});
	const c = ctx();
	const target = await checkAndTarget(zen(), c);
	rmSync(dest);
	expect(await installRelease(zen(), target, c)).toMatchObject({
		result: "failed",
		detail: "Would not start after the update. No restore point was taken.",
	});
	expect(readFileSync(old, "utf8")).toBe("untouched");
});

test("install: a sudo AppImage that wants a password fails plainly and leaves no inflight marker", async () => {
	const dest = installZen("1.0.0");
	publish("1.1.0", { "zen.linux-x86_64.AppImage": bash('echo "zen 1.1.0"') });
	const { run } = recordingRun(t.paths, (argv) => (argv[0] === "sudo" ? SUDO : undefined));
	const spec = { ...zen(), sudo: true };
	const c = ctx(run);
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({
		result: "failed",
		detail: "sudo needs a password here. Let it run this step without one, or install this update yourself.",
	});
	expect(readInflight(t.paths)).toBeNull();
	expect(readFileSync(dest, "utf8")).toContain("zen 1.0.0");
});

test("install: a release whose binary still reports the old version fails", async () => {
	script(join(BIN_UV(), "uv"), 'echo "uv 0.9.1"');
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({ uv: 'echo "uv 0.9.1"' }) });
	const spec = uv(["uv"]);
	const c = ctx();
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({
		result: "failed",
		installed: "0.9.1",
		detail: "Still at 0.9.1 after the update.",
	});
});

test("install: a restore point that cannot be re-taken keeps the old one", async () => {
	script(join(BIN_UV(), "uv"), 'echo "uv 0.9.1"');
	script(join(BIN_UV(), "uvx"), 'echo "uvx 0.9.1"');
	const spec = uv(["uv", "uvx"]);
	await takeBackup(t.paths, spec, "0.9.1", [join(BIN_UV(), "uv"), join(BIN_UV(), "uvx")], "2026-10-01T00:00:00.000Z");
	publish("0.9.2", {
		"uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({ uv: 'echo "uv 0.9.2"', uvx: 'echo "uvx 0.9.2"' }),
	});
	const c = ctx();
	const target = await checkAndTarget(spec, c);
	chmodSync(join(BIN_UV(), "uvx"), 0o111);
	expect(await failure(installRelease(spec, target, c))).toContain("EACCES");
	expect(listBackups(t.paths, "uv")).toEqual([{ version: "0.9.1", at: "2026-10-01T00:00:00.000Z" }]);
	expect(readdirSync(join(t.paths.data, "backups/uv"))).toEqual(["0.9.1"]);
	expect(readFileSync(join(BIN_UV(), "uv"), "utf8")).toContain("uv 0.9.1");
});

test("install: Done does not wait for the older point's pack, and a restore right after waits for it", async () => {
	// Big enough to shrink by a tenth when packed, so the point is packed and not marked plain.
	const body = (v: string) => `echo "uv ${v}"\n#${"x".repeat(100_000)}`;
	script(join(BIN_UV(), "uv"), body("0.9.0"));
	const spec = uv(["uv"]);
	await takeBackup(t.paths, spec, "0.9.0", [join(BIN_UV(), "uv")], "2026-09-01T00:00:00.000Z");
	script(join(BIN_UV(), "uv"), body("0.9.1"));
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({ uv: 'echo "uv 0.9.2"' }) });
	let open = () => {};

	const gate = new Promise<void>((resolve) => {
		open = resolve;
	});

	// The pack's tar runs only once the gate opens: an update that waited for it would never report.
	const { run, calls } = recordingRun(t.paths, (argv) =>
		argv.includes("-cf") ? gate.then(() => undefined) : undefined,
	);

	const c = { ...ctx(run), settings: { ...ctx().settings, keepBackups: 3 } };
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({ result: "done" });
	const point = join(t.paths.data, "backups/uv/0.9.0");
	expect(readdirSync(point).toSorted()).toEqual(["meta.json", "uv"]);
	const restored = restoreBackup(t.paths, spec, "0.9.0", run);
	open();
	expect(await restored).toEqual({ ok: true });
	const tars = calls.map((x) => x.argv).filter((a) => a[1] === "--zstd");
	expect(tars.map((a) => a[2])).toEqual(["-cf", "-xpf"]);
	expect(readFileSync(join(BIN_UV(), "uv"), "utf8")).toBe(`#!/bin/bash\n${body("0.9.0")}\n`);
});

test("install: a bin this run added is removed when a later bin fails", async () => {
	script(join(BIN_UV(), "uv"), 'echo "uv 0.9.1"');
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({ "d/uvx": 'echo "uvx 0.9.2"' }) });
	const spec = uv(["d/uvx", "d/uv"]);
	const c = ctx();
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({
		result: "failed",
		detail: "Could not install uv. Restored 0.9.1.",
	});
	expect(existsSync(join(BIN_UV(), "uvx"))).toBe(false);
	expect(readFileSync(join(BIN_UV(), "uv"), "utf8")).toContain("uv 0.9.1");
});

test("an absent app the owner added is listed ready and installs with no restore point", async () => {
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": bash('echo "zen 1.18.0b"') });
	const spec = { ...zen(), install_if_missing: true };
	const c = ctx();
	const checked = await checkRelease(spec, c);
	expect(checked).toMatchObject({ installed: null, latest: "1.18.0b", status: "ready" });

	if (!checked?.target) {
		throw new Error("no target");
	}

	expect(checked.target.from).toBeNull();
	expect(await installRelease(spec, checked.target, c)).toMatchObject({ result: "done", installed: "1.18.0b" });
	expect(readFileSync(join(t.paths.home, ".local/bin/zen-browser.AppImage"), "utf8")).toContain("zen 1.18.0b");
	expect(listBackups(t.paths, "zen")).toEqual([]);
	// Once it is there the flag stops mattering.
	expect((await checkRelease(spec, c))?.status).toBe("fresh");
});

test("an AppImage whose latest is a json: source checks and installs with no repo", async () => {
	const api = "https://api2.example.test/updates/linux-x64/app";
	const dlUrl = "https://downloads.example.test/x/Cursor-3.29.15-x86_64.AppImage";
	// An AppImage of a size the API never states: above the 1 MiB floor, it installs.
	const body = new Uint8Array(1024 * 1024 + 10);
	body.set(bash('echo "cursor 3.29.15"'));
	let heads = 0;

	const c = {
		...ctx(),
		fetch: (async (url: string, init?: RequestInit) => {
			if (url === api) {
				return Response.json({ version: "3.29.15", downloadUrl: dlUrl });
			}

			if (url !== dlUrl) {
				return new Response("", { status: 404 });
			}

			if (init?.method !== "HEAD") {
				return new Response(body);
			}

			heads++;

			return new Response(null, { headers: { "content-length": String(body.length) } });
		}) as FetchLike,
	};

	const dest = script(join(t.paths.home, ".local/bin/cursor.appimage"), 'echo "cursor 3.29.9"');

	const spec: AppSpec = {
		key: "cursor",
		name: "Cursor",
		kind: "appimage",
		latest: `json:${api}`,
		asset: String.raw`\.AppImage$`,
		dest,
	};

	const checked = await checkRelease(spec, c);
	expect(checked).toMatchObject({ installed: "3.29.9", latest: "3.29.15", status: "ready" });
	expect(checked?.target?.asset?.name).toBe("Cursor-3.29.15-x86_64.AppImage");
	// The API lists no size, so the row shows the length the download server states.
	expect(checked?.size).toBe(body.length);

	if (!checked?.target) {
		throw new Error("no target");
	}

	expect(await installRelease(spec, checked.target, c)).toMatchObject({ result: "done", installed: "3.29.15" });
	// A fresh row shows no size, so the server is not asked.
	expect(await checkRelease(spec, c)).toMatchObject({ status: "fresh", size: undefined });
	expect(heads).toBe(1);

	// A cut answer below the floor is refused before anything is replaced.
	const small = {
		...c,
		fetch: (async (url: string) =>
			url === api
				? Response.json({ version: "3.29.16", downloadUrl: dlUrl })
				: new Response(new Uint8Array(500_000))) as FetchLike,
	};

	const next = await checkRelease(spec, small);

	if (!next?.target) {
		throw new Error("no target");
	}

	// As a size mismatch does, it throws; the engine turns that into a failed row.
	expect(await failure(installRelease(spec, next.target, small))).toContain("too small to be a release");
	expect(await Bun.file(dest).text()).toContain("cursor 3.29.15");
	// A latest that gives no download has nothing to install.
	const versionOnly = { ...spec, latest: "npm:cursor" };
	const nf = { ...c, fetch: (async () => Response.json({ version: "9.9.9" })) as FetchLike };
	expect(await checkRelease(versionOnly, nf)).toMatchObject({
		status: "problem",
		detail: "npm:cursor gives a version but no download.",
	});
});

test("install: a first .deb that lacks a dependency is taken out again; one that was set up before stays", async () => {
	const failFirst = async (state: string) => {
		const dest = join(t.dir, `usr/bin/first-${state.length}`);
		const spec: AppSpec = { ...rustdesk(dest), install_if_missing: true };
		publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });

		const { run, calls } = recordingRun(t.paths, (argv) => {
			if (argv[0] === "dpkg-deb") {
				return ok("rustdesk\n");
			}

			if (argv[0] === "dpkg-query") {
				return ok(state);
			}

			// apt's plan of a package that needs nothing more.
			if (argv[0] === "apt-get") {
				return ok();
			}

			if (argv[2] !== "dpkg") {
				return undefined;
			}

			return argv[3] === "-i" ? { code: 1, stdout: "", stderr: "dpkg: error", timedOut: false } : ok();
		});

		const c = ctx(run);
		expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({
			result: "failed",
			detail: "dpkg could not install rustdesk-1.4.3-x86_64.deb. See the log.",
		});

		return calls.filter((x) => x.argv[3] === "--remove").map((x) => x.argv);
	};

	expect(await failFirst("unpacked ")).toEqual([["sudo", "-n", "dpkg", "--remove", "rustdesk"]]);
	// dpkg names the version that was set up before: a working copy was being replaced.
	expect(await failFirst("unpacked 1.4.2")).toEqual([]);
	expect(await failFirst("installed 1.4.2")).toEqual([]);
});

test("install: a .deb with no restore point that needs missing packages is refused before dpkg touches the old one", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	oldRelease = null;

	const attempt = async (plan: { code: number; stdout: string }, state = "installed") => {
		publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });

		const { run, calls } = recordingRun(t.paths, (argv) => {
			if (argv[0] === "dpkg-deb") {
				return ok("rustdesk\n");
			}

			if (argv[0] === "dpkg-query") {
				return ok(state);
			}

			if (argv[0] === "apt-get") {
				return { ...plan, stderr: "", timedOut: false };
			}

			return argv[2] === "dpkg" ? { code: 1, stdout: "", stderr: "dpkg: error", timedOut: false } : undefined;
		});

		const c = ctx(run);
		expect(await installRelease(rustdesk(dest), await checkAndTarget(rustdesk(dest), c), c)).toMatchObject({
			result: "failed",
			detail: "dpkg could not install rustdesk-1.4.3-x86_64.deb. See the log.",
		});

		return calls.some((x) => x.argv[2] === "dpkg" && x.argv[3] === "-i");
	};

	// What apt-get -s prints on Debian 13: a package it would bring along, and one nobody offers.
	const along =
		"Inst libyaml-0-2 (0.2.5-2 Debian:13.8/stable [amd64])\nInst rustdesk [1.4.2] (1.4.3 local-deb [all])\n";

	const none =
		"The following packages have unmet dependencies:\n rustdesk : Depends: libgone1 but it is not installable\n";

	expect(await attempt({ code: 0, stdout: along })).toBe(false);
	expect(await attempt({ code: 100, stdout: none })).toBe(false);
	// Nothing missing, no apt, another package's trouble, or this one half in already: dpkg is asked as before.
	expect(await attempt({ code: 0, stdout: "Inst rustdesk [1.4.2] (1.4.3 local-deb [all])\n" })).toBe(true);
	expect(await attempt({ code: 127, stdout: "" })).toBe(true);
	expect(await attempt({ code: 100, stdout: none.replace(" rustdesk", " other") })).toBe(true);
	expect(await attempt({ code: 100, stdout: none }, "unpacked")).toBe(true);
});

test("install: a deb dpkg refuses whose point cannot go back either says so, with what is installed now", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	oldRelease = { tag: "1.4.2", files: { "rustdesk-1.4.2-x86_64.deb": new Uint8Array([9]) } };
	publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });

	const { run } = recordingRun(t.paths, (argv) =>
		argv[2] === "dpkg" ? { code: 1, stdout: "", stderr: "dpkg: error", timedOut: false } : undefined,
	);

	const c = ctx(run);
	expect(await installRelease(rustdesk(dest), await checkAndTarget(rustdesk(dest), c), c)).toMatchObject({
		result: "failed",
		installed: "1.4.2",
		detail: "dpkg could not install rustdesk-1.4.3-x86_64.deb, and putting 1.4.2 back failed. See the log.",
	});
	oldRelease = null;
});

test("install: a package tool that refuses the update and the point alike, changing nothing, leaves no interrupted app", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');

	// records: what the tool's list says each time it is asked, the last one from then on.
	const attempt = async (kind: "deb" | "rpm", records: Array<string>) => {
		oldRelease = { tag: "1.4.2", files: { [`rustdesk-1.4.2-x86_64.${kind}`]: new Uint8Array([9]) } };
		publish("1.4.3", { [`rustdesk-1.4.3-x86_64.${kind}`]: new Uint8Array([1, 2, 3]) });
		const spec = kind === "rpm" ? rustdeskRpm(dest) : rustdesk(dest);

		const { run } = recordingRun(t.paths, (argv) => {
			if (argv[0] === "dpkg-deb" || argv[1] === "-qp") {
				return ok("rustdesk");
			}

			if ((argv[0] === "dpkg-query" && argv[3]?.includes("Version")) || (argv[0] === "rpm" && argv[1] === "-q")) {
				return ok(records.length > 1 ? records.shift() : records[0]);
			}

			if (argv[0] === "sudo" || argv[0] === "apt-get" || argv[0] === "dpkg-query") {
				return { code: 2, stdout: "", stderr: "lock was locked", timedOut: false };
			}

			return undefined;
		});

		const c = ctx(run);
		const outcome = await installRelease(spec, await checkAndTarget(spec, c), c);

		return { detail: outcome.detail, marked: readInflight(t.paths) !== null };
	};

	const plain = (kind: string, tool: string) => ({
		detail: `${tool} could not install rustdesk-1.4.3-x86_64.${kind}. See the log.`,
		marked: false,
	});

	expect(await attempt("deb", ["installed 1.4.2"])).toEqual(plain("deb", "dpkg"));
	expect(await attempt("rpm", ["rustdesk-1.4.2-1.x86_64 17\n"])).toEqual(plain("rpm", "rpm"));
	// Half set up, or in twice: the old version is not whole, and the row has to say so.
	expect((await attempt("deb", ["installed 1.4.2", "half-configured 1.4.3"])).marked).toBe(true);
	const twice = "rustdesk-1.4.2-1.x86_64 17\nrustdesk-1.4.3-1.x86_64 18\n";
	expect((await attempt("rpm", ["rustdesk-1.4.2-1.x86_64 17\n", twice])).marked).toBe(true);
	expect((await attempt("rpm", [twice])).marked).toBe(true);
	oldRelease = null;
});

/** An AppImage that never names its version: running it at all leaves a mark, so a test can tell it was never run. */
const quiet = (): AppSpec => ({ ...zen(), probe: false });
const ranMark = () => join(t.dir, "ran");
const quietBody = (version: string) => bash(`touch "${ranMark()}"; echo "starting zen ${version} window"`);

test("probe false: a copy Upkeep did not install is offered the latest, never run, and recorded once installed", async () => {
	const dest = join(t.paths.home, ".local/bin/zen-browser.AppImage");
	mkdirSync(join(dest, ".."), { recursive: true });
	writeFileSync(dest, quietBody("1.0.0"));
	chmodSync(dest, 0o755);
	publish("1.1.0", { "zen.linux-x86_64.AppImage": quietBody("1.1.0") });
	const c = ctx();
	const checked = await checkRelease(quiet(), c);
	expect(checked).toMatchObject({
		installed: null,
		latest: "1.1.0",
		status: "ready",
		detail:
			"Zen Browser does not report its version, and this copy was not installed by Upkeep. Installing the latest lets Upkeep keep track of it.",
	});

	if (!checked?.target) {
		throw new Error("no target");
	}

	expect(checked.target.from).toBeNull();
	expect(await installRelease(quiet(), checked.target, c)).toMatchObject({ result: "done", installed: "1.1.0" });
	expect(await checkRelease(quiet(), c)).toMatchObject({ installed: "1.1.0", status: "fresh" });
	expect(existsSync(ranMark())).toBe(false);
	// The next release is an update from the recorded version, with a restore point under it.
	publish("1.2.0", { "zen.linux-x86_64.AppImage": quietBody("1.2.0") });
	const next = await checkAndTarget(quiet(), c);
	expect(next).toMatchObject({ from: "1.1.0", version: "1.2.0" });
	expect(await installRelease(quiet(), next, c)).toMatchObject({ result: "done", installed: "1.2.0" });
	expect(listBackups(t.paths, "zen").map((p) => p.version)).toEqual(["1.1.0"]);
	// A restore records the point's version.
	expect(await restoreBackup(t.paths, quiet(), "1.1.0", c.run)).toEqual({ ok: true });
	expect(await probeInstalled(quiet(), c)).toEqual({ version: "1.1.0" });
	// A file put there some other way is no longer vouched for.
	rmSync(dest);
	writeFileSync(dest, quietBody("1.3.0"));
	expect(await checkRelease(quiet(), c)).toMatchObject({ installed: null, status: "ready" });
	expect(existsSync(ranMark())).toBe(false);
	rmSync(dest);
	expect(await checkRelease(quiet(), c)).toBeNull();
});

test("probe false on an archive: the dest bin is never run and reads back as the version installed", async () => {
	const bin = join(t.paths.home, ".local/bin");
	script(join(bin, "uv"), `touch "${ranMark()}"`);
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({ "d/uv": `touch "${ranMark()}"` }) });
	const spec = { ...uv(["d/uv"]), probe: false };
	const c = ctx();
	expect(await checkRelease(spec, c)).toMatchObject({ status: "ready", installed: null });
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({
		result: "done",
		installed: "0.9.2",
	});
	expect(await checkRelease(spec, c)).toMatchObject({ installed: "0.9.2", status: "fresh" });
	expect(existsSync(ranMark())).toBe(false);
});

test("install: a .tar.xz archive opens like a .tar.gz, and a * in a bin stands for the version in its name", async () => {
	const src = join(t.dir, "xzsrc");
	script(join(src, "bin/uv-0.9.2-linux-amd64"), 'echo "uv 0.9.2"');
	const out = join(t.dir, "out.tar.xz");
	const r = await realRun(t.paths)(["tar", "cJf", out, "-C", src, "."]);

	if (r.code !== 0) {
		throw new Error(r.stderr);
	}

	script(join(t.paths.home, ".local/bin/uv"), 'echo "uv 0.9.1"');
	publish("0.9.2", { "uv-0.9.2-linux-amd64.tar.xz": new Uint8Array(readFileSync(out)) });
	const spec = { ...uv(["uv-*-linux-amd64"]), asset: String.raw`linux-amd64\.tar\.xz$` };
	const c = ctx();
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({
		result: "done",
		installed: "0.9.2",
	});
	expect(readFileSync(join(t.paths.home, ".local/bin/uv"), "utf8")).toContain("uv 0.9.2");
	expect(existsSync(join(t.paths.home, ".local/bin/uv-0.9.2-linux-amd64"))).toBe(false);
	expect(readdirSync(join(t.paths.data, "backups/uv/0.9.1")).toSorted()).toEqual(["meta.json", "uv"]);
});

test("install: a tarball whose decompressor is missing says which program to install, and keeps the old copy", async () => {
	script(join(t.paths.home, ".local/bin/uv"), 'echo "uv 0.9.1"');
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.tar.xz": new Uint8Array([1, 2, 3]) });

	const { run } = recordingRun(t.paths, (argv) =>
		argv[0] === "tar"
			? { code: 2, stdout: "", stderr: "tar (child): xz: Cannot exec: No such file or directory", timedOut: false }
			: undefined,
	);

	const spec = { ...uv(["uv"]), asset: String.raw`linux-gnu\.tar\.xz$` };
	const c = ctx(run);
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({
		result: "failed",
		installed: "0.9.1",
		detail:
			"Opening uv-x86_64-unknown-linux-gnu.tar.xz needs the xz program, which is not installed. Install xz from the system's packages, then try again.",
	});
	expect(readFileSync(join(t.paths.home, ".local/bin/uv"), "utf8")).toContain("uv 0.9.1");
});

/** A program that needs its lib/ folder beside it: it prints its version only while ../lib/version is there. */
const kittyBody =
	'here=$(dirname "$(readlink -f "$0")"); cat "$here/../lib/version" 2>/dev/null || { echo "kitty: error while loading shared libraries: libkitty.so: cannot open shared object file" >&2; exit 127; }';

async function kittyTarball(version: string, top = "kitty-x"): Promise<Uint8Array<ArrayBuffer>> {
	const src = join(t.dir, `kittysrc-${version}`);
	script(join(src, top, "bin/kitty"), kittyBody);
	script(join(src, top, "bin/kitten"), 'echo "kitten"');
	mkdirSync(join(src, top, "lib"), { recursive: true });
	writeFileSync(join(src, top, "lib/version"), `kitty ${version}\n`);
	const out = join(t.dir, `kitty-${version}.tar.gz`);
	const r = await realRun(t.paths)(["tar", "czf", out, "-C", src, "."]);

	if (r.code !== 0) {
		throw new Error(r.stderr);
	}

	return new Uint8Array(readFileSync(out));
}

const kitty = (): AppSpec => ({
	key: "kitty",
	name: "kitty",
	kind: "archive",
	repo: "kovidgoyal/kitty",
	asset: String.raw`x86_64\.tar\.gz$`,
	dest: "~/.local/bin/kitty",
	folder: "~/.local/share/kitty",
	bins: ["bin/kitty", "bin/kitten"],
	install_if_missing: true,
});

test("a folder app unpacks whole into its folder, links its bins, updates with a point and rolls back a broken one", async () => {
	const folder = join(t.paths.home, ".local/share/kitty");
	const link = join(t.paths.home, ".local/bin/kitty");
	publish("0.44.0", { "kitty-0.44.0-x86_64.tar.gz": await kittyTarball("0.44.0") });
	const c = ctx();
	expect(await installRelease(kitty(), await checkAndTarget(kitty(), c), c)).toMatchObject({
		result: "done",
		installed: "0.44.0",
	});
	// The archive's one top folder is the folder; each bin is a link into it.
	expect(readFileSync(join(folder, "lib/version"), "utf8")).toBe("kitty 0.44.0\n");
	expect(lstatSync(link).isSymbolicLink()).toBe(true);
	expect(readFileSync(join(t.paths.home, ".local/bin/kitten"), "utf8")).toContain("kitten");
	// The next release swaps the whole folder; the point keeps the old folder and the links as links.
	publish("0.45.0", { "kitty-0.45.0-x86_64.tar.gz": await kittyTarball("0.45.0") });
	expect(await installRelease(kitty(), await checkAndTarget(kitty(), c), c)).toMatchObject({
		result: "done",
		installed: "0.45.0",
	});
	expect(readFileSync(join(folder, "lib/version"), "utf8")).toBe("kitty 0.45.0\n");
	expect(readFileSync(join(t.paths.data, "backups/kitty/0.44.0/folder-kitty/lib/version"), "utf8")).toBe(
		"kitty 0.44.0\n",
	);
	expect(existsSync(`${folder}.upkeep-old`)).toBe(false);
	// A release whose program cannot start without a lib/ it lacks goes back to the point, folder and all.
	const broken = join(t.dir, "brokensrc");
	script(join(broken, "bin/kitty"), kittyBody);
	script(join(broken, "bin/kitten"), "true");
	const out = join(t.dir, "broken.tar.gz");
	await realRun(t.paths)(["tar", "czf", out, "-C", broken, "."]);
	publish("0.46.0", { "kitty-0.46.0-x86_64.tar.gz": new Uint8Array(readFileSync(out)) });
	expect(await installRelease(kitty(), await checkAndTarget(kitty(), c), c)).toMatchObject({
		result: "rolled_back",
		installed: "0.45.0",
	});
	expect(readFileSync(join(folder, "lib/version"), "utf8")).toBe("kitty 0.45.0\n");
	expect(lstatSync(link).isSymbolicLink()).toBe(true);
});

test("a folder app with a disk mounted in its folder is not updated, and the disk keeps its files", async () => {
	const folder = join(t.paths.home, ".local/share/kitty");
	const c = ctx();
	publish("0.44.0", { "kitty-0.44.0-x86_64.tar.gz": await kittyTarball("0.44.0") });
	await installRelease(kitty(), await checkAndTarget(kitty(), c), c);
	mkdirSync(join(folder, "models"));
	writeFileSync(join(folder, "models/big.gguf"), "only copy");
	const proc = join(t.dir, "mounted");
	mkdirSync(join(proc, "self"), { recursive: true });
	writeFileSync(join(proc, "self/mountinfo"), `36 35 8:16 / ${folder}/models rw - ext4 /dev/sdb rw\n`);
	publish("0.45.0", { "kitty-0.45.0-x86_64.tar.gz": await kittyTarball("0.45.0") });
	const m = { ...c, procRoot: proc };
	expect(await installRelease(kitty(), await checkAndTarget(kitty(), m), m)).toMatchObject({
		result: "failed",
		installed: "0.44.0",
		detail: `Could not delete ${folder}: ${folder}/models is a mount point`,
	});
	expect(readFileSync(join(folder, "models/big.gguf"), "utf8")).toBe("only copy");
	expect(readFileSync(join(folder, "lib/version"), "utf8")).toBe("kitty 0.44.0\n");
});

test("a folder app whose archive lacks a bin changes nothing", async () => {
	publish("0.44.0", { "kitty-0.44.0-x86_64.tar.gz": await kittyTarball("0.44.0") });
	const spec = { ...kitty(), bins: ["bin/kitty", "bin/missing"] };
	const c = ctx();
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({
		result: "failed",
		detail: expect.stringContaining("missing"),
	});
	expect(existsSync(join(t.paths.home, ".local/share/kitty"))).toBe(false);
	expect(existsSync(join(t.paths.home, ".local/bin/kitty"))).toBe(false);
});

test("a folder app never replaces a folder Upkeep did not make, and keeps nothing of it", async () => {
	const folder = join(t.paths.home, ".local/share/kitty");
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, "notes.txt"), "mine");
	publish("0.44.0", { "kitty-0.44.0-x86_64.tar.gz": await kittyTarball("0.44.0") });
	const c = ctx();
	expect(await installRelease(kitty(), await checkAndTarget(kitty(), c), c)).toMatchObject({
		result: "failed",
		detail: `${folder} is already there and Upkeep did not make it, so it is left alone. Move it, or point the table's folder somewhere new.`,
	});
	expect(readFileSync(join(folder, "notes.txt"), "utf8")).toBe("mine");
	expect(existsSync(join(t.paths.data, "backups/kitty"))).toBe(false);
	expect(existsSync(join(t.paths.cache, "dl"))).toBe(false);
	// One Upkeep made for this app is its own to replace.
	writeFileSync(join(folder, ".upkeep"), "kitty\n");
	expect(await installRelease(kitty(), await checkAndTarget(kitty(), c), c)).toMatchObject({ result: "done" });
	expect(readFileSync(join(folder, ".upkeep"), "utf8")).toBe("kitty\n");
	// Nothing says whether the app brought it, so it stays.
	expect(readFileSync(join(folder, "notes.txt"), "utf8")).toBe("mine");
});

/** Installs kitty at version, and says how that went. */
async function kittyTo(version: string, files?: Uint8Array<ArrayBuffer>) {
	publish(version, { [`kitty-${version}-x86_64.tar.gz`]: files ?? (await kittyTarball(version)) });
	const c = ctx();

	return installRelease(kitty(), await checkAndTarget(kitty(), c), c);
}

/** An archive of kitty with more in its top folder: each name a file holding text. */
async function kittyWith(version: string, more: Record<string, string>): Promise<Uint8Array<ArrayBuffer>> {
	await kittyTarball(version);
	const src = join(t.dir, `kittysrc-${version}`);

	for (const [name, text] of Object.entries(more)) {
		writeFileSync(join(src, "kitty-x", name), text);
	}

	const out = join(t.dir, `more-${version}.tar.gz`);
	expect((await realRun(t.paths)(["tar", "czf", out, "-C", src, "."])).code).toBe(0);

	return new Uint8Array(readFileSync(out));
}

test("a folder app's program may be a link only when it stays in the archive", async () => {
	const outside = join(t.dir, "outside");
	script(join(outside, "kitty"), 'echo "kitty 0.44.0"');
	const files = { "kitty-x/real/kitty": 'echo "kitty 0.44.0"', "kitty-x/bin/kitten": "true" };

	for (const [links, bins, result] of [
		[{ "kitty-x/bin/kitty": join(outside, "kitty") }, ["bin/kitty", "bin/kitten"], "failed"],
		[{ "kitty-x/out": outside }, ["out/kitty*", "bin/kitten"], "failed"],
		[{ "kitty-x/bin/kitty": "../real/kitty" }, ["bin/kitty", "bin/kitten"], "done"],
	] as const) {
		rmSync(join(t.dir, "tarsrc"), { recursive: true, force: true });
		// oxlint-disable-next-line no-await-in-loop -- one install at a time, into the same home
		publish("0.44.0", { "kitty-0.44.0-x86_64.tar.gz": await linkedTarball(files, links) });
		const spec = { ...kitty(), bins: [...bins] };
		const c = ctx();
		// oxlint-disable-next-line no-await-in-loop -- as above
		expect((await installRelease(spec, await checkAndTarget(spec, c), c)).result).toBe(result);
		expect(existsSync(join(t.paths.home, ".local/bin/kitty"))).toBe(result === "done");
	}
});

const nothingBeside = (folder: string) =>
	expect(readdirSync(dirname(folder)).filter((n) => n.includes(".upkeep-"))).toEqual([]);

test("a folder app keeps what a person put in its folder through updates, a rollback and a restore", async () => {
	const folder = join(t.paths.home, ".local/share/kitty");
	const mine = join(folder, "data/settings.json");
	const read = () => readFileSync(mine, "utf8");
	await kittyTo("0.44.0", await kittyWith("0.44.0", { OLD: "of the release" }));
	mkdirSync(join(folder, "data"));
	writeFileSync(mine, "one");
	const { ino } = statSync(mine);
	expect(await kittyTo("0.45.0")).toMatchObject({ result: "done" });
	expect(read()).toBe("one");
	// Moved, not copied; and what only the old release had is gone.
	expect(statSync(mine).ino).toBe(ino);
	expect(existsSync(join(folder, "OLD"))).toBe(false);
	expect(await kittyTo("0.46.0")).toMatchObject({ result: "done" });
	expect(read()).toBe("one");

	const broken = join(t.dir, "broken");
	script(join(broken, "bin/kitty"), kittyBody);
	script(join(broken, "bin/kitten"), "true");
	const out = join(t.dir, "broken.tar.gz");
	await realRun(t.paths)(["tar", "czf", out, "-C", broken, "."]);
	const bad = new Uint8Array(readFileSync(out));
	expect(await kittyTo("0.47.0", bad)).toMatchObject({ result: "rolled_back", installed: "0.46.0" });
	expect(read()).toBe("one");

	// The point of 0.46.0 holds "one"; the live entry is newer and wins, and one deleted since comes back.
	writeFileSync(join(folder, "notes.txt"), "kept in the point");
	expect(await kittyTo("0.48.0")).toMatchObject({ result: "done" });
	writeFileSync(mine, "two");
	rmSync(join(folder, "notes.txt"));
	expect(await restoreBackup(t.paths, kitty(), "0.46.0", realRun(t.paths))).toEqual({ ok: true });
	expect(readFileSync(join(folder, "lib/version"), "utf8")).toBe("kitty 0.46.0\n");
	expect(read()).toBe("two");
	expect(readFileSync(join(folder, "notes.txt"), "utf8")).toBe("kept in the point");
	nothingBeside(folder);
});

test("a folder app stops before anything changes when the new release brings an entry the person added", async () => {
	const folder = join(t.paths.home, ".local/share/kitty");
	await kittyTo("0.44.0");
	writeFileSync(join(folder, "themes"), "mine");
	expect(await kittyTo("0.45.0", await kittyWith("0.45.0", { themes: "theirs" }))).toMatchObject({
		result: "failed",
		installed: "0.44.0",
		detail: `${folder} holds themes, which you or the app itself put there, and the new version brings its own themes. Nothing was changed. Move or rename the one that is there, then install again.`,
	});
	expect(readFileSync(join(folder, "themes"), "utf8")).toBe("mine");
	expect(readFileSync(join(folder, "lib/version"), "utf8")).toBe("kitty 0.44.0\n");
	expect(listBackups(t.paths, "kitty")).toEqual([]);
	// The same bytes are in nobody's way.
	expect(await kittyTo("0.45.0", await kittyWith("0.45.0", { themes: "mine" }))).toMatchObject({ result: "done" });
});

test("a folder app that updated itself goes on, and what it had added is kept beside the new release's own", async () => {
	const folder = join(t.paths.home, ".local/share/kitty");
	await kittyTo("0.44.0");
	// As the app's own updater leaves it: another program, another version, a new file.
	script(join(folder, "bin/kitty"), "echo kitty 0.45.0");
	writeFileSync(join(folder, "lib/version"), "kitty 0.45.0\n");
	writeFileSync(join(folder, "themes"), "added by 0.45.0");
	expect(await kittyTo("0.46.0", await kittyWith("0.46.0", { themes: "theirs" }))).toMatchObject({
		result: "done",
		detail: `The app had updated itself, and the new version brings its own themes. The old ones are kept in ${folder} with .upkeep-kept after their names.`,
	});
	expect(readFileSync(join(folder, "themes"), "utf8")).toBe("theirs");
	expect(readFileSync(join(folder, "themes.upkeep-kept"), "utf8")).toBe("added by 0.45.0");
});

test("a folder app with a socket in its folder still gets its restore point and its update", async () => {
	const folder = join(t.paths.home, ".local/share/kitty");
	await kittyTo("0.44.0");
	mkdirSync(join(folder, "run"));
	const server = Bun.listen({ unix: join(folder, "run/s"), socket: { data() {} } });

	try {
		expect(await kittyTo("0.45.0")).toMatchObject({ result: "done" });
		expect(listBackups(t.paths, "kitty").map((p) => p.version)).toEqual(["0.44.0"]);
	} finally {
		server.stop(true);
	}
});

test("a folder app moved to another disk behind a link is updated and restored there, and the link stays", async () => {
	const folder = join(t.paths.home, ".local/share/kitty");
	const big = join(t.dir, "big/kitty");
	await kittyTo("0.44.0");
	mkdirSync(dirname(big));
	renameSync(folder, big);
	symlinkSync(big, folder);
	writeFileSync(join(big, "notes.txt"), "mine");
	expect(await kittyTo("0.45.0")).toMatchObject({ result: "done", installed: "0.45.0" });
	expect(readlinkSync(folder)).toBe(big);
	expect(readFileSync(join(big, "lib/version"), "utf8")).toBe("kitty 0.45.0\n");
	expect(readFileSync(join(t.paths.data, "backups/kitty/0.44.0/folder-kitty/lib/version"), "utf8")).toBe(
		"kitty 0.44.0\n",
	);
	expect(await restoreBackup(t.paths, kitty(), "0.44.0", realRun(t.paths))).toEqual({ ok: true });
	expect(readlinkSync(folder)).toBe(big);
	expect(readFileSync(join(big, "lib/version"), "utf8")).toBe("kitty 0.44.0\n");
	expect(readFileSync(join(big, "notes.txt"), "utf8")).toBe("mine");
	nothingBeside(folder);
	nothingBeside(big);

	// The folder around the real one takes no new entry.
	chmodSync(dirname(big), 0o555);

	try {
		expect(await kittyTo("0.45.0")).toMatchObject({
			result: "failed",
			detail: `${folder} cannot be replaced: Upkeep has no permission to write in ${dirname(big)}. Nothing was changed.`,
		});
	} finally {
		chmodSync(dirname(big), 0o755);
	}

	// The disk is away: the program is gone from its place, and the link is not taken for a free name.
	renameSync(dirname(big), join(t.dir, "away"));
	expect(await kittyTo("0.45.0")).toMatchObject({
		result: "failed",
		detail: `${folder} is a link to ${big}, which is not there, so nothing was changed. If it is on another disk, connect that disk, then try again.`,
	});
	expect(readlinkSync(folder)).toBe(big);
});

test("a table that turns folder on keeps a point of the old program and the folder, though they share a name", async () => {
	// Installed before as a bare program, with a folder Upkeep made earlier beside it.
	const folder = join(t.paths.home, ".local/share/kitty");
	mkdirSync(join(folder, "lib"), { recursive: true });
	writeFileSync(join(folder, ".upkeep"), "kitty\n");
	writeFileSync(join(folder, "lib/version"), "kitty 0.43.0\n");
	script(join(t.paths.home, ".local/bin/kitty"), 'echo "kitty 0.43.0"');
	publish("0.44.0", { "kitty-0.44.0-x86_64.tar.gz": await kittyTarball("0.44.0") });
	const c = ctx();
	expect(await installRelease(kitty(), await checkAndTarget(kitty(), c), c)).toMatchObject({ result: "done" });
	const point = join(t.paths.data, "backups/kitty/0.43.0");
	expect(readdirSync(point).toSorted()).toEqual(
		["folder-kitty", "kitten", "kitty", "meta.json"].filter((n) => existsSync(join(point, n))),
	);
	expect(readFileSync(join(point, "kitty"), "utf8")).toContain("kitty 0.43.0");
	expect(readFileSync(join(point, "folder-kitty/lib/version"), "utf8")).toBe("kitty 0.43.0\n");
	// Putting it back gives the bare program and the old folder again.
	expect(await restoreBackup(t.paths, kitty(), "0.43.0", c.run)).toEqual({ ok: true });
	expect(lstatSync(join(t.paths.home, ".local/bin/kitty")).isSymbolicLink()).toBe(false);
	expect(readFileSync(join(folder, "lib/version"), "utf8")).toBe("kitty 0.43.0\n");
});

test("a folder app's archive cannot send Upkeep's own mark, or the folder itself, elsewhere through a link", async () => {
	const mine = join(t.paths.home, "mine");
	script(join(mine, "bin/kitty"), 'echo "kitty 0.44.0"');
	script(join(mine, "bin/kitten"), "true");
	writeFileSync(join(mine, "notes.txt"), "mine");

	const pack = async (src: string) => {
		const out = join(t.dir, "linked.tar.gz");
		expect((await realRun(t.paths)(["tar", "czf", out, "-C", src, "."])).code).toBe(0);

		return new Uint8Array(readFileSync(out));
	};

	// The one entry of the archive is a link to a folder of the person's.
	const whole = join(t.dir, "whole");
	mkdirSync(whole);
	symlinkSync(mine, join(whole, "kitty-x"));
	publish("0.44.0", { "kitty-0.44.0-x86_64.tar.gz": await pack(whole) });
	const c = ctx();
	expect(await installRelease(kitty(), await checkAndTarget(kitty(), c), c)).toMatchObject({ result: "failed" });
	expect(readdirSync(mine).toSorted()).toEqual(["bin", "notes.txt"]);
	expect(existsSync(join(t.paths.home, ".local/share/kitty"))).toBe(false);

	// The mark's own name is a link to a file of the person's.
	const marked = join(t.dir, "marked");
	script(join(marked, "k/bin/kitty"), 'echo "kitty 0.45.0"');
	script(join(marked, "k/bin/kitten"), "true");
	symlinkSync(join(mine, "notes.txt"), join(marked, "k/.upkeep"));
	publish("0.45.0", { "kitty-0.45.0-x86_64.tar.gz": await pack(marked) });
	expect(await installRelease(kitty(), await checkAndTarget(kitty(), c), c)).toMatchObject({ result: "done" });
	expect(readFileSync(join(mine, "notes.txt"), "utf8")).toBe("mine");
	expect(readFileSync(join(t.paths.home, ".local/share/kitty/.upkeep"), "utf8")).toBe("kitty\n");
});

test("a folder app finds a program named with its version through a *, and links it under its plain name", async () => {
	publish("0.44.0", { "kitty-0.44.0-x86_64.tar.gz": await kittyTarball("0.44.0") });
	const spec = { ...kitty(), bins: ["bin/kit*"] };
	const c = ctx();
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({ result: "done" });
	expect(lstatSync(join(t.paths.home, ".local/bin/kitty")).isSymbolicLink()).toBe(true);
});

test("a folder app whose link cannot be made after the swap is put back", async () => {
	const bin = join(t.paths.home, ".local/bin");
	publish("0.44.0", { "kitty-0.44.0-x86_64.tar.gz": await kittyTarball("0.44.0") });
	const c = ctx();
	await installRelease(kitty(), await checkAndTarget(kitty(), c), c);
	publish("0.45.0", { "kitty-0.45.0-x86_64.tar.gz": await kittyTarball("0.45.0") });
	const target = await checkAndTarget(kitty(), c);
	// The kitten link is gone and the bin directory cannot be written: kitty's link is already right, kitten's fails.
	rmSync(join(bin, "kitten"));
	chmodSync(bin, 0o555);

	try {
		expect(await installRelease(kitty(), target, c)).toMatchObject({
			result: "failed",
			detail: "Could not install kitty. Restored 0.44.0.",
		});
	} finally {
		chmodSync(bin, 0o755);
	}

	expect(readFileSync(join(t.paths.home, ".local/share/kitty/lib/version"), "utf8")).toBe("kitty 0.44.0\n");
});

test("install: a zip on a system without unzip says to install unzip, and keeps the old copy", async () => {
	script(join(t.paths.home, ".local/bin/uv"), 'echo "uv 0.9.1"');
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.zip": new Uint8Array([1, 2, 3]) });

	const { run } = recordingRun(t.paths, (argv) =>
		argv[0] === "unzip"
			? { code: 127, stdout: "", stderr: "Executable not found in $PATH: unzip", timedOut: false }
			: undefined,
	);

	const spec = { ...uv(["uv"]), asset: String.raw`linux-gnu\.zip$` };
	const c = ctx(run);
	expect(await installRelease(spec, await checkAndTarget(spec, c), c)).toMatchObject({
		result: "failed",
		installed: "0.9.1",
		detail:
			"Opening uv-x86_64-unknown-linux-gnu.zip needs the unzip program, which is not installed. Install unzip from the system's packages, then try again.",
	});
});

test("install: a file fetched ahead of its turn installs without a download, and its early time is the download stage", async () => {
	installZen("1.17.9b");
	const body = bash('echo "zen 1.18.0b"');
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": body });
	const c = ctx();
	const target = await checkAndTarget(zen(), c);
	mkdirSync(join(t.paths.cache, "dl"), { recursive: true });
	writeFileSync(dlPath(t.paths, "zen", "zen.linux-x86_64.AppImage"), body);
	let asked = 0;

	const counted: FetchLike = async (url, init) => {
		if (url.endsWith(".AppImage")) {
			asked += 1;
		}

		return fakeFetch(url, init);
	};

	const sha256 = new Bun.CryptoHasher("sha256").update(body).digest("hex");

	const outcome = await installRelease(zen(), target, {
		...c,
		fetch: counted,
		early: async () => ({ bytes: body.length, sha256, ms: 1234 }),
	});

	expect(outcome).toMatchObject({ result: "done", installed: "1.18.0b" });
	expect(outcome.stages.download).toBe(1234);
	expect(asked).toBe(0);
	expect(stages.find(([s, p]) => s === "download" && p === 100)).toBeDefined();
});

test("newestOf picks by version, not by the forge's date order, and passes over a tag with no version", () => {
	const rel = (tag: string, version: string | null) => ({
		tag,
		version,
		url: "",
		publishedAt: "",
		notes: "",
		assets: [],
	});

	// A backport published after the newer line comes first in the forge's list.
	const list = [rel("v1.9.5", "1.9.5"), rel("nightly", null), rel("v2.0.0-rc.2", "2.0.0-rc.2"), rel("v1.9.4", "1.9.4")];
	expect(newestOf(list)?.tag).toBe("v2.0.0-rc.2");
	expect(newestOf([rel("nightly", null)])).toBeNull();
	expect(canList({ kind: "appimage", repo: "o/p" })).toBe(true);
	expect(canList({ kind: "deb", repo: "o/p" })).toBe(true);
	expect(canList({ kind: "appimage" })).toBe(false);
	expect(canList({ kind: "source", repo: "o/p" })).toBe(false);
});

test("install: a file fetched ahead before a sha512 sum appeared is hashed again for it, never failed", async () => {
	installZen("1.17.9b");
	const body = bash('echo "zen 1.18.0b"');
	publish("1.18.0b", { "zen.linux-x86_64.AppImage": body }, false);
	const c = ctx();
	const target = await checkAndTarget(zen(), c);
	const sha512 = new Bun.CryptoHasher("sha512").update(body).digest("hex");
	// A later check read latest-linux.yml: the target now carries a sha512 the early file was not hashed with.
	const asset = { ...target.asset, name: "zen.linux-x86_64.AppImage", url: "", size: body.length, digest: null };

	const withSum = {
		...target,
		asset: { ...asset, sum: { algo: "sha512" as const, hex: sha512, file: "latest-linux.yml" } },
	};

	mkdirSync(join(t.paths.cache, "dl"), { recursive: true });
	writeFileSync(dlPath(t.paths, "zen", "zen.linux-x86_64.AppImage"), body);
	const sha256 = new Bun.CryptoHasher("sha256").update(body).digest("hex");

	const outcome = await installRelease(zen(), withSum, {
		...c,
		early: async () => ({ bytes: body.length, sha256, ms: 5 }),
	});

	expect(outcome).toMatchObject({ result: "done", installed: "1.18.0b", checked: "sums" });
});

test("Stop now during sudo -n dpkg waits it out, then puts the installed version's package back", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	oldRelease = { tag: "1.4.2", files: { "rustdesk-1.4.2-x86_64.deb": new Uint8Array([9, 9, 9]) } };
	publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });
	const stop = new AbortController();
	const installed: Array<string> = [];

	const { run, calls } = recordingRun(t.paths, async (argv) => {
		if (argv[2] !== "dpkg") {
			return undefined;
		}

		const file = argv[4] ?? "";

		// The press lands while the new package unpacks: dpkg is never cut, so it runs to its end.
		if (!file.includes("1.4.2")) {
			stop.abort();
		}

		await Bun.sleep(50);
		installed.push(file.split("/").at(-1) ?? "");
		script(dest, file.includes("1.4.2") ? 'echo "1.4.2"' : 'echo "1.4.3"');

		return ok();
	});

	const c = { ...ctx(withCancel(run, stop.signal)), cancel: stop.signal };
	const outcome = await installRelease(rustdesk(dest), await checkAndTarget(rustdesk(dest), ctx(run)), c);
	expect(outcome).toMatchObject({ result: "stopped", installed: "1.4.2", detail: "Stopped. 1.4.2 is back in place." });
	expect(installed).toEqual(["rustdesk-rustdesk-1.4.3-x86_64.deb", "rustdesk-1.4.2-x86_64.deb"]);
	expect(calls.filter((x) => x.argv[2] === "dpkg").map((x) => x.opts.cuttable)).toEqual([undefined, undefined]);
	expect(readInflight(t.paths)).toBeNull();
	oldRelease = null;
});

test("Stop now during the download ends it and leaves the installed copy alone", async () => {
	installZen("1.0.0");
	publish("1.1.0", { "zen-x86_64.AppImage": bash('echo "zen 1.1.0"') });
	const stop = new AbortController();

	// A download that sends a little and then stalls until it is aborted.
	const slow: FetchLike = async (url, init) => {
		if (!url.startsWith("https://dl.test/")) {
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

	const base = ctx();
	const target = await checkAndTarget(zen(), base);
	setTimeout(() => stop.abort(), 200);
	const started = Date.now();

	const outcome = await installRelease(zen(), target, {
		...base,
		fetch: slow,
		run: withCancel(base.run, stop.signal),
		cancel: stop.signal,
	});

	expect(Date.now() - started).toBeLessThan(20_000);
	expect(outcome).toMatchObject({ result: "stopped", installed: "1.0.0", detail: "Stopped. 1.0.0 is back in place." });
	expect(readFileSync(join(t.paths.home, ".local/bin/zen-browser.AppImage"), "utf8")).toContain("zen 1.0.0");
	expect(listBackups(t.paths, "zen")).toEqual([]);
});

test("Stop now may cut only the unpack and the version probe of an archive; installs and undos are never cut", async () => {
	const bin = join(t.paths.home, ".local/bin");
	script(join(bin, "uv"), 'echo "uv 0.9.1"');
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({ "uv/uv": 'echo "uv 0.9.2"' }) });
	const spec = uv(["uv/uv"]);
	const { run, calls } = recordingRun(t.paths, () => undefined);
	const c = ctx(run);
	expect(await installRelease(spec, await checkAndTarget(spec, ctx()), c)).toMatchObject({ result: "done" });
	const cut = calls.filter((x) => x.opts.cuttable).map((x) => x.argv[0]);
	expect(cut).toEqual(["tar", join(bin, "uv")]);
	expect(calls.some((x) => x.argv[0] === "install" && x.opts.cuttable)).toBe(false);
});

test("Stop now pressed as an archive unpacks ends the install there, with the installed bins untouched", async () => {
	const bin = join(t.paths.home, ".local/bin");
	script(join(bin, "uv"), 'echo "uv 0.9.1"');
	publish("0.9.2", { "uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({ "uv/uv": 'echo "uv 0.9.2"' }) });
	const spec = uv(["uv/uv"]);
	const stop = new AbortController();

	// The press lands as tar is about to run; the real runner then cuts it before it starts.
	const { run, calls } = recordingRun(t.paths, (argv) => {
		if (argv[0] === "tar") {
			stop.abort();
		}

		return undefined;
	});

	const target = await checkAndTarget(spec, ctx());
	const outcome = await installRelease(spec, target, { ...ctx(withCancel(run, stop.signal)), cancel: stop.signal });
	expect(outcome).toMatchObject({ result: "stopped", installed: "0.9.1", detail: "Stopped. 0.9.1 is back in place." });
	expect(calls.find((c) => c.argv[0] === "tar")?.opts.cuttable).toBe(true);
	expect(readFileSync(join(bin, "uv"), "utf8")).toContain("uv 0.9.1");
	expect(existsSync(join(t.paths.cache, "dl", "uv-x"))).toBe(false);
	expect(readInflight(t.paths)).toBeNull();
	// The unpack comes before the restore point now, so a stop there takes none and changes nothing.
	expect(existsSync(join(t.paths.data, "backups/uv"))).toBe(false);
	expect(Object.keys(outcome.stages)).toEqual(["download"]);
});

test("Stop now during the version probe puts the point back; a put-back that fails says what the restore said", async () => {
	const dest = installZen("1.0.0");
	publish("1.1.0", { "zen-x86_64.AppImage": bash('echo "zen 1.1.0"') });
	const stop = new AbortController();

	const { run } = recordingRun(t.paths, (argv) => {
		if (argv[0] === dest && !stop.signal.aborted) {
			stop.abort();

			return ok("zen 1.1.0\n");
		}

		// The restore copies the point back through install; here the disk refuses it.
		if (argv[0] === "install" && stop.signal.aborted) {
			return { code: 1, stdout: "", stderr: "No space left on device", timedOut: false };
		}

		return undefined;
	});

	const target = await checkAndTarget(zen(), ctx());
	const outcome = await installRelease(zen(), target, { ...ctx(withCancel(run, stop.signal)), cancel: stop.signal });
	expect(outcome.result).toBe("failed");
	expect(outcome.detail).toStartWith("Could not restore ");
	expect(lines.some((l) => l.startsWith("Restore failed: "))).toBe(true);
});

test("Stop now after a first install has no point to put back: the new copy stays, and the row says what it reports", async () => {
	installZen("1.0.0");
	publish("1.1.0", { "zen-x86_64.AppImage": bash('echo "zen 1.1.0"') });
	const target = { ...(await checkAndTarget(zen(), ctx())), from: null };
	const dest = join(t.paths.home, ".local/bin/zen-browser.AppImage");
	rmSync(dest);
	const stop = new AbortController();

	const { run } = recordingRun(t.paths, (argv) => {
		if (argv[0] === dest && !stop.signal.aborted) {
			stop.abort();
		}

		return undefined;
	});

	const outcome = await installRelease(zen(), target, { ...ctx(withCancel(run, stop.signal)), cancel: stop.signal });
	expect(outcome).toMatchObject({
		result: "stopped",
		installed: "1.1.0",
		detail: "Stopped. Zen Browser still reports 1.1.0.",
	});
	expect(listBackups(t.paths, "zen")).toEqual([]);
});

test("Stop now pressed before the installed version's package is fetched says so, not that the download failed", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	oldRelease = { tag: "1.4.2", files: { "rustdesk-1.4.2-x86_64.deb": new Uint8Array([9, 9, 9]) } };
	publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });
	const stop = new AbortController();
	const { run, calls } = recordingRun(t.paths, () => undefined);
	const target = await checkAndTarget(rustdesk(dest), ctx());
	const c = { ...ctx(withCancel(run, stop.signal)), cancel: stop.signal };

	// The press lands as the old package's release is looked up.
	const fetch: FetchLike = async (url, init) => {
		if (url.includes("/releases/tags/")) {
			stop.abort();
		}

		return fakeFetch(url, init);
	};

	const outcome = await installRelease(rustdesk(dest), target, { ...c, fetch });
	expect(outcome).toMatchObject({ result: "stopped", installed: "1.4.2" });
	expect(lines).toContain("Stopped before the restore point was taken.");
	expect(calls.some((x) => x.argv[2] === "dpkg")).toBe(false);
	oldRelease = null;
});

test("a dpkg that fails while Stop now waits on it puts the old package back, and the row says stopped", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	oldRelease = { tag: "1.4.2", files: { "rustdesk-1.4.2-x86_64.deb": new Uint8Array([9, 9, 9]) } };
	publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });
	const stop = new AbortController();

	const { run } = recordingRun(t.paths, (argv) => {
		if (argv[2] !== "dpkg") {
			return undefined;
		}

		if ((argv[4] ?? "").includes("1.4.2")) {
			return ok();
		}

		stop.abort();

		return { code: 1, stdout: "", stderr: "dpkg: error processing", timedOut: false };
	});

	const target = await checkAndTarget(rustdesk(dest), ctx());

	const outcome = await installRelease(rustdesk(dest), target, {
		...ctx(withCancel(run, stop.signal)),
		cancel: stop.signal,
	});

	expect(outcome).toMatchObject({ result: "stopped", installed: "1.4.2", detail: "Stopped. 1.4.2 is back in place." });
	oldRelease = null;
});

test("an old package is deleted only from the download folder", async () => {
	const dest = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.4.2"');
	const mine = join(dirname(t.paths.cache), "mine/letter.txt");
	mkdirSync(dirname(mine), { recursive: true });
	writeFileSync(mine, "keep me");
	oldRelease = { tag: "1.4.2", files: { "../../../mine/rustdesk-1.4.2-x86_64.deb": new Uint8Array([9, 9, 9]) } };
	publish("1.4.3", { "rustdesk-1.4.3-x86_64.deb": new Uint8Array([1, 2, 3]) });
	const { run } = recordingRun(t.paths, (argv) => (argv[2] === "dpkg" ? ok() : undefined));
	const target = await checkAndTarget(rustdesk(dest), ctx());
	await installRelease(rustdesk(dest), target, ctx(run));
	oldRelease = null;
	expect(existsSync(mine)).toBe(true);
	expect(readdirSync(dirname(mine))).toEqual(["letter.txt"]);
	expect(listBackups(t.paths, "rustdesk").map((b) => b.version)).toEqual(["1.4.2"]);
});

test("Stop now after the version probe ran the new copy puts its settings back with the point", async () => {
	const dest = installZen("1.0.0");
	const cfg = join(t.paths.home, ".zen/prefs.js");
	mkdirSync(dirname(cfg), { recursive: true });
	writeFileSync(cfg, "old");
	publish("1.1.0", { "zen-x86_64.AppImage": bash('echo "zen 1.1.0"') });
	const stop = new AbortController();

	const { run } = recordingRun(t.paths, (argv) => {
		if (argv[0] === dest && !stop.signal.aborted) {
			// The new copy ran and migrated its settings; then Stop now is pressed.
			writeFileSync(cfg, "migrated");
			stop.abort();

			return ok("zen 1.1.0\n");
		}

		return undefined;
	});

	const spec = { ...zen(), keep_with_restore: ["~/.zen/"] };
	const target = await checkAndTarget(spec, ctx());
	const outcome = await installRelease(spec, target, { ...ctx(withCancel(run, stop.signal)), cancel: stop.signal });
	expect(outcome.result).toBe("stopped");
	expect(readFileSync(cfg, "utf8")).toBe("old");
});

test("a picked release is checked as an offered update: its checksum file is read, and an immutable one is locked", async () => {
	installZen("1.17.9b");
	const name = "zen.linux-x86_64.AppImage";
	const file = bash('echo "zen 1.17.0b"');
	const hex = sha(file).slice(7);
	oldRelease = {
		tag: "1.17.0b",
		files: { [name]: file, SHA256SUMS: new TextEncoder().encode(`${hex}  ${name}\n`) },
		bare: true,
		immutable: true,
	};
	const target = await versionTarget(zen(), ctx(), "1.17.0b", "1.17.9b");
	expect(target).toMatchObject({
		from: "1.17.9b",
		version: "1.17.0b",
		locked: true,
		asset: { name, sum: { algo: "sha256", hex, file: "SHA256SUMS" } },
	});
	oldRelease = null;
});

test("an update is started as a test only when the program itself is asked its version", () => {
	expect(startsUntested({ probe: false })).toBe(true);
	expect(startsUntested({ meta_path: "app.desktop" })).toBe(true);
	expect(startsUntested({})).toBe(false);
	expect(startsUntested({ probe: true })).toBe(false);
});

test("a first install never replaces a program that is already there under another of its names", async () => {
	const bin = join(t.paths.home, ".local/bin");
	const mine = script(join(bin, "uvx"), 'echo "my own"');
	publish("0.9.2", {
		"uv-x86_64-unknown-linux-gnu.tar.gz": await tarball({ uv: 'echo "uv 0.9.2"', uvx: 'echo "uvx 0.9.2"' }),
	});
	const spec = { ...uv(["uv", "uvx"]), install_if_missing: true };
	const c = ctx();
	const target = await checkAndTarget(spec, c);
	expect(await installRelease(spec, target, c)).toMatchObject({
		result: "failed",
		installed: null,
		detail: `${mine} is already there, and this install would replace it without a copy, so nothing was installed. Move or rename it, then install again.`,
	});
	expect(readFileSync(mine, "utf8")).toContain("my own");
	expect(readdirSync(bin)).toEqual(["uvx"]);
	expect(readInflight(t.paths)).toBeNull();
	// What an earlier first install of this release got in before it was cut off is no one else's.
	script(mine, 'echo "uvx 0.9.2"');
	expect(await installRelease(spec, target, c)).toMatchObject({ result: "done", installed: "0.9.2" });
	// Nor is the older one Upkeep installed itself, when only the main program was deleted since.
	rmSync(join(bin, "uv"));
	script(mine, 'echo "uvx 0.9.1"');
	expect(await installRelease(spec, target, c)).toMatchObject({ result: "done", installed: "0.9.2" });
});

test("a folder app's first install never replaces a program that is already there with one of its links", async () => {
	const kitten = script(join(t.paths.home, ".local/bin/kitten"), 'echo "my own"');
	publish("0.44.0", { "kitty-0.44.0-x86_64.tar.gz": await kittyTarball("0.44.0") });
	const c = ctx();
	const target = await checkAndTarget(kitty(), c);
	expect(await installRelease(kitty(), target, c)).toMatchObject({
		result: "failed",
		detail: expect.stringContaining(`${kitten} is already there`),
	});
	expect(readFileSync(kitten, "utf8")).toContain("my own");
	expect(existsSync(join(t.paths.home, ".local/share/kitty"))).toBe(false);
	rmSync(kitten);
	expect(await installRelease(kitty(), target, c)).toMatchObject({ result: "done" });
	// Its own link, left when the main one was taken away, is in nobody's way.
	rmSync(join(t.paths.home, ".local/bin/kitty"));
	expect(await installRelease(kitty(), target, c)).toMatchObject({ result: "done" });
});
