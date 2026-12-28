import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
	chmodSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { MESSAGES } from "../shared/messages";
import { listBackups, sameTree, spoiltFolder, takeBackup } from "./backup";
import { createEngine, REASON_CHECKING, REASON_NOTHING } from "./engine";
import { updateExtras } from "./extras/state";
import { powerBlocker } from "./power";
import type { ProcessResult, RunOpts } from "./run";
import {
	claimLock,
	clearInflight,
	loadRows,
	loadState,
	readHistory,
	readInflight,
	releaseLock,
	saveRows,
	updateState,
	writeInflight,
} from "./store";
import { ok, realRun, recordingRun, script, tempHome } from "./testkit";

// What is on disk, and what the row says, when something breaks in the middle of an install or a restore.

let t: ReturnType<typeof tempHome>;
let bin = "";
let files: Record<string, Uint8Array<ArrayBuffer>> = {};
let tag = "";

/** Answers or breaks one command; undefined runs it for real. */
let fault: (
	argv: Array<string>,
	opts: RunOpts,
) => ProcessResult | undefined | Promise<ProcessResult | undefined> = () => undefined;

beforeEach(() => {
	t = tempHome("faults");
	bin = join(t.paths.home, ".local/bin");
	files = {};
	tag = "v1.1.0";
	late = { key: "", answered: false };
	fault = () => undefined;
});

afterEach(async () => {
	await realRun(t.paths)(["chmod", "-R", "u+rwX", t.dir]);
	t.cleanup();
});

const app = (key: string, more: string) =>
	`[apps.${key}]\nname = "${key}"\nrepo = "o/${key}"\nasset = '^${key}'\ndest = "~/.local/bin/${key}"\n${more}\n`;

const TWO = app("two", 'kind = "archive"\nbins = ["two", "extra"]');
const FOLDER = app("dir", 'kind = "archive"\nbins = ["bin/dir"]\nfolder = "~/.local/share/dir"');

/** An archive of scripts by path; before runs in its folder first. */
async function tarball(name: string, scripts: Record<string, string>, before = ":"): Promise<Uint8Array<ArrayBuffer>> {
	const src = join(t.dir, `src-${name}-${tag}`);

	for (const [f, body] of Object.entries(scripts)) {
		script(join(src, f), body);
	}

	const out = join(t.dir, `${name}.tar.gz`);
	const r = await realRun(t.paths)(["bash", "-c", `cd "$1" && ${before} && tar czf "$2" *`, "-", src, out]);
	expect(r.code).toBe(0);

	return new Uint8Array(readFileSync(out));
}

const sha = (b: Uint8Array) => `sha256:${new Bun.CryptoHasher("sha256").update(b).digest("hex")}`;

/** The app whose release answers 300 ms late, and whether it has answered. */
let late = { key: "", answered: false };
/** What GitHub's compare answers for a build's commit against the release tag; one not named here is unknown to it. */

let builds: Record<string, "ahead" | "identical"> = {};

function engine(manifest: string) {
	const seed = join(t.dir, "seed.toml");
	writeFileSync(seed, manifest);

	return createEngine({
		paths: t.paths,
		seedManifest: seed,
		fetch: async (url) => {
			const name = url.split("/").at(-1) ?? "";
			const key = /repos\/o\/(\w+)\//.exec(url)?.[1];

			if (!key) {
				return new Response(files[name]);
			}

			if (key === late.key) {
				await Bun.sleep(300);
				late.answered = true;
			}

			const base = /\/compare\/(\w+)\.\.\./.exec(url)?.[1];

			if (base) {
				const status = builds[base];

				return status
					? Response.json({ status, ahead_by: status === "ahead" ? 2 : 0 })
					: new Response("{}", { status: 404 });
			}

			if (url.includes("/commits?")) {
				return Response.json([{ sha: "b200b200b200", commit: { message: "Newest" } }]);
			}

			return Response.json({
				// eng is released by build number, as an app whose version is its commit often is.
				tag_name: key === "eng" ? "b200" : tag,
				assets: Object.entries(files)
					.filter(([n]) => n.startsWith(key))
					.map(([n, b]) => ({ name: n, browser_download_url: `https://dl.test/${n}`, size: b.length, digest: sha(b) })),
			});
		},
		run: recordingRun(t.paths, (argv, opts) =>
			["gh", "flatpak", "snap", "apt-cache"].includes(argv[0] ?? "") ? { ...ok(), code: 127 } : fault(argv, opts),
		).run,
		now: () => new Date(),
		procRoot: join(t.dir, "proc"),
		retryMs: 1,
		waitSaidMs: 20,
	});
}

/** Checks, installs keys and hands back each result with its detail. */
async function update(e: ReturnType<typeof engine>, keys: Array<string>) {
	await e.check();
	await e.install(keys);
	await e.idle();
	const out = e.snapshot().run.results.map((r) => [r.key, r.result, r.detail]);
	e.dismissSummary();

	return out;
}

const body = (f: string) => readFileSync(join(bin, f), "utf8").trim().split("\n").at(-1);
const row = (e: ReturnType<typeof engine>) => e.snapshot().apps[0];

/** Both programs of the archive app at 1.0.0, and its 1.1.0 release. */
async function two() {
	script(join(bin, "two"), "echo two 1.0.0");
	script(join(bin, "extra"), "echo extra 1.0.0");
	files = { "two.tar.gz": await tarball("two", { two: "echo two 1.1.0", extra: "echo extra 1.1.0" }) };
}

test("a state file that cannot be written neither fails a good update nor leaves a broken one in place", async () => {
	const text = (s: string) => new TextEncoder().encode(`#!/bin/bash\n${s}\n`);
	files = { bad: text("exit 3"), good: text("echo good 1.1.0"), next: text("echo next 1.1.0") };

	for (const key of Object.keys(files)) {
		script(join(bin, key), `echo ${key} 1.0.0`);
	}

	const e = engine(["bad", "good", "next"].map((k) => app(k, 'kind = "file"')).join(""));
	await e.check();
	// As a full disk does: every write of state.json fails, every other write goes through.
	rmSync(join(t.paths.state, "state.json"), { force: true });
	mkdirSync(join(t.paths.state, "state.json/in-the-way"), { recursive: true });
	await e.install(["bad", "good", "next"]);
	await e.idle();
	expect(e.snapshot().run.results.map((r) => [r.key, r.result, r.detail])).toEqual([
		["bad", "rolled_back", "Would not start after the update. Restored 1.0.0."],
		["good", "updated", undefined],
		["next", "updated", undefined],
	]);
	expect(["bad", "good", "next"].map(body)).toEqual(["echo bad 1.0.0", "echo good 1.1.0", "echo next 1.1.0"]);
	expect(readHistory(t.paths, 9).map((h) => h.key)).toEqual(["next", "good", "bad"]);
});

test("an unexpected error between two programs of an archive puts both back", async () => {
	await two();
	let broke = false;
	fault = (argv) => {
		if (!broke && argv[0] === "install" && argv.at(-1)?.endsWith("/extra.upkeep-new")) {
			broke = true;
			throw new Error("ENOSPC: no space left on device, open");
		}

		return undefined;
	};

	const e = engine(TWO);
	expect(await update(e, ["two"])).toEqual([["two", "failed", "Could not install two. Restored 1.0.0."]]);
	expect([body("two"), body("extra")]).toEqual(["echo two 1.0.0", "echo extra 1.0.0"]);
	expect(row(e)?.installed).toBe("1.0.0");
	expect(readInflight(t.paths)).toBeNull();
});

test("a restore from a point missing a file, or one that fails part way, leaves the version in place whole", async () => {
	await two();
	const e = engine(TWO);
	expect(await update(e, ["two"])).toEqual([["two", "updated", undefined]]);
	const point = join(t.paths.data, "backups/two/1.0.0");
	const now = ["echo two 1.1.0", "echo extra 1.1.0"];
	// The second program cannot be written once.
	let broke = false;
	fault = (argv) => {
		if (broke || argv[0] !== "install" || !argv.at(-1)?.endsWith("/extra.upkeep-new")) {
			return undefined;
		}

		broke = true;

		return { code: 1, stdout: "", stderr: "No space left on device", timedOut: false };
	};

	expect(await e.restore("two", "1.0.0")).toEqual({
		ok: false,
		detail: "Could not restore extra: No space left on device",
	});
	expect([body("two"), body("extra")]).toEqual(now);
	rmSync(join(point, "extra"));
	const r = await e.restore("two", "1.0.0");
	expect(r.ok).toBe(false);
	expect(r.detail).toStartWith("Could not restore extra: ENOENT");
	expect([body("two"), body("extra")]).toEqual(now);
	expect(readInflight(t.paths)).toBeNull();
});

test("a restore killed between two programs says so at the next start, and restoring again finishes it", async () => {
	await two();
	const e = engine(TWO);
	await update(e, ["two"]);
	let marker = "";
	const backups = join(t.paths.data, "backups");
	const kept = join(t.dir, "kept");
	fault = (argv) => {
		if (argv[0] === "install" && argv.at(-1)?.endsWith("/extra.upkeep-new")) {
			marker = readFileSync(join(t.paths.state, "inflight.json"), "utf8");
			cpSync(backups, kept, { recursive: true });
		}

		return undefined;
	};

	expect(await e.restore("two", "1.0.0")).toEqual({ ok: true });
	expect(readInflight(t.paths)).toBeNull();
	// The disk as a kill at that moment leaves it: one program old, one new, both points and the marker.
	rmSync(backups, { recursive: true });
	renameSync(kept, backups);
	script(join(bin, "extra"), "echo extra 1.1.0");
	writeFileSync(join(t.paths.state, "inflight.json"), marker);
	const next = engine(TWO);
	await next.check();
	expect(row(next)).toMatchObject({
		status: "problem",
		detail: "An update was interrupted. Restore 1.0.0 from this row.",
	});
	// A check changes nothing, and the note stays while the files are mixed.
	await next.check();
	expect(row(next)?.status).toBe("problem");
	expect(await next.restore("two", "1.0.0")).toEqual({ ok: true });
	expect([body("two"), body("extra")]).toEqual(["echo two 1.0.0", "echo extra 1.0.0"]);
});

test("a folder app killed while its folder was swapped keeps its row and starts", async () => {
	const folder = join(t.paths.home, ".local/share/dir");
	files = { "dir.tar.gz": await tarball("dir", { "bin/dir": "echo dir 1.1.0" }) };
	expect(await update(engine(`${FOLDER}install_if_missing = true\n`), ["dir"])).toEqual([
		["dir", "updated", undefined],
	]);
	writeFileSync(join(t.paths.config, "apps.toml"), FOLDER);
	// A window open since before the kill reads the same as one started after it.
	const open = engine(FOLDER);
	writeInflight(t.paths, {
		key: "dir",
		dest: join(bin, "dir"),
		backupVersion: "1.1.0",
		files: [folder, join(bin, "dir")],
	});
	renameSync(folder, `${folder}.upkeep-old`);
	mkdirSync(`${folder}.upkeep-new`);
	const marker = readFileSync(join(t.paths.state, "inflight.json"), "utf8");

	for (const which of ["open", "started after"]) {
		if (which !== "open") {
			writeFileSync(join(t.paths.state, "inflight.json"), marker);
			renameSync(folder, `${folder}.upkeep-old`);
			mkdirSync(`${folder}.upkeep-new`);
		}

		const e = which === "open" ? open : engine(FOLDER);
		// oxlint-disable-next-line no-await-in-loop -- the cases share the folder
		await e.check();
		expect(row(e)).toMatchObject({
			installed: "1.1.0",
			detail: "An update was interrupted. Restore 1.1.0 from this row.",
		});
		expect(readdirSync(dirname(folder))).toEqual(["dir"]);
	}
});

/** A folder app gone back to 1.0.0, with the marker a cut at its end leaves, and what a power cut can leave of its library. */
async function cutRestore(lib: string) {
	const folder = join(t.paths.home, ".local/share/dir");
	const e = engine(`${FOLDER}install_if_missing = true\n`);

	for (const v of ["1.0.0", "1.1.0"]) {
		tag = `v${v}`;
		const inside = { "bin/dir": `echo dir ${v}`, "lib/code": `code ${v}`, "share/text": "text" };
		// oxlint-disable-next-line no-await-in-loop -- the second release updates the first
		files = { "dir.tar.gz": await tarball("dir", inside) };
		// oxlint-disable-next-line no-await-in-loop -- as above
		await update(e, ["dir"]);
		writeFileSync(join(folder, "mine"), "mine");
	}

	const point = join(t.paths.data, "backups/dir/1.0.0");
	const kept = join(t.dir, "kept");
	cpSync(point, kept, { recursive: true });
	expect(await e.restore("dir", "1.0.0")).toEqual({ ok: true });
	// The cut came before the restore pruned it.
	renameSync(kept, point);
	const good = readFileSync(join(folder, "lib/code"), "utf8");
	e.setSkip("dir", null);
	writeFileSync(join(folder, "lib/code"), lib || good);
	writeInflight(t.paths, {
		key: "dir",
		dest: join(bin, "dir"),
		backupVersion: "1.0.0",
		files: [folder, join(bin, "dir")],
	});

	return { folder, good };
}

/** The copies of the person's text under the test's folder, by path. */
const copiesOf = (text: string) => {
	const found = Bun.spawnSync(["grep", "-rl", text, t.dir]).stdout.toString().trim();

	return found ? found.split("\n").map((f) => f.slice(t.dir.length)) : [];
};

test("what a person put in a damaged folder since the cut is saved before the point goes back over it", async () => {
	const { folder, good } = await cutRestore("");
	rmSync(join(folder, "lib/code"));
	writeFileSync(join(folder, "lib/my-plugin"), "a person's work");
	writeFileSync(join(folder, "bin/dir"), "#!/bin/bash\n# a person's edit\necho dir 1.0.0\n");
	const e = engine(FOLDER);
	await e.check();
	expect(await e.recover(true)).toMatchObject([{ key: "dir", ok: true }]);
	expect(readFileSync(join(folder, "lib/code"), "utf8")).toBe(good);
	expect(copiesOf("a person's work")).toEqual([
		expect.stringMatching(/changes\/dir\/[^/]+-1\.0\.0\.files\/lib\/my-plugin$/),
	]);
	expect(copiesOf("a person's edit")).toEqual([expect.stringMatching(/changes\/dir\/[^/]+-1\.0\.0\.files\/bin\/dir$/)]);
	// Only what the point does not hold, and nothing that moves over by itself.
	const [saved = ""] = readdirSync(join(t.paths.data, "changes/dir"));
	expect(new Set(readdirSync(join(t.paths.data, "changes/dir", saved), { recursive: true, encoding: "utf8" }))).toEqual(
		new Set(["bin", "bin/dir", "lib", "lib/my-plugin"]),
	);
	expect(readFileSync(join(folder, "mine"), "utf8")).toBe("mine");
});

test("a damaged folder stays as it is when what a person put in it cannot be saved", async () => {
	const { folder } = await cutRestore("");
	rmSync(join(folder, "lib/code"));
	writeFileSync(join(folder, "lib/my-plugin"), "a person's work");
	mkdirSync(join(t.paths.data, "changes"), { recursive: true });
	writeFileSync(join(t.paths.data, "changes/dir"), "in the way");
	const e = engine(FOLDER);
	await e.check();
	expect(await e.recover(true)).toMatchObject([{ key: "dir", ok: false }]);
	expect(readFileSync(join(folder, "lib/my-plugin"), "utf8")).toBe("a person's work");
	expect(readInflight(t.paths)).not.toBeNull();
});

test("a Restore of another version after a failed repair keeps the good point and what a person added", async () => {
	const { folder, good } = await cutRestore("\0".repeat(20));
	writeFileSync(join(folder, "lib/my-plugin"), "a person's work");
	const e = engine(FOLDER);
	await e.check();
	const parent = dirname(folder);
	let failed = 0;

	// The repair may not swap the folder. When the program is asked its version after that, the Restore may.
	fault = (argv) => {
		if (argv[0] === "sync" && String(argv.at(-1)).endsWith(".upkeep-new") && failed++ === 0) {
			chmodSync(parent, 0o500);
		} else if (failed > 0) {
			chmodSync(parent, 0o755);
		}

		return undefined;
	};

	expect(await e.restore("dir", "1.1.0")).toEqual({ ok: true });
	expect(failed).toBeGreaterThan(1);
	expect(readFileSync(join(t.paths.data, "backups/dir/1.0.0/folder-dir/lib/code"), "utf8")).toBe(good);
	expect(copiesOf("a person's work").length).toBeGreaterThan(0);
});

test("a folder a cut restore left damaged keeps its note while its program starts, and never replaces the good point", async () => {
	const { folder, good } = await cutRestore("\0".repeat(20));
	const e = engine(FOLDER);
	expect(await e.recover()).toEqual([{ key: "dir", name: "dir", version: "1.0.0", ok: false }]);

	for (let i = 0; i < 2; i++) {
		// oxlint-disable-next-line no-await-in-loop -- the second check is the point
		await e.check();
		expect(row(e)).toMatchObject({ installed: "1.0.0", status: "problem", detail: NOTE });
	}

	// Install pressed in place of Restore puts the point back first, so the next update keeps a good copy of it.
	expect((await e.install(["dir"])).started).toBe(false);
	expect(row(e)?.detail).toBe("An update was interrupted. dir 1.0.0 was put back.");
	expect(readFileSync(join(folder, "lib/code"), "utf8")).toBe(good);
	await e.check();
	expect(await update(e, ["dir"])).toEqual([["dir", "updated", undefined]]);
	expect(readFileSync(join(t.paths.data, "backups/dir/1.0.0/folder-dir/lib/code"), "utf8")).toBe(good);
	expect(readFileSync(join(folder, "lib/code"), "utf8")).toContain("1.1.0");
	expect(readFileSync(join(folder, "mine"), "utf8")).toBe("mine");
	expect(readInflight(t.paths)).toBeNull();
	await e.check();
	expect(row(e)).toMatchObject({ status: "fresh", installed: "1.1.0" });
});

test("what a person or the app changed or added in a folder app's folder does not keep the note of a cut restore", async () => {
	const { folder, good } = await cutRestore("");
	writeFileSync(join(folder, "mine"), "changed since");
	writeFileSync(join(folder, "lib/cache"), "the app wrote this");
	writeFileSync(join(folder, "lib/code"), `my own line\n${good}`);
	const e = engine(FOLDER);
	await e.check();
	expect(row(e)).toMatchObject({ detail: NOTE });
	await e.check();
	expect(row(e)).toMatchObject({ status: "ready", installed: "1.0.0" });
	expect(readInflight(t.paths)).toBeNull();
	expect(readFileSync(join(folder, "lib/code"), "utf8")).toStartWith("my own line");
});

test("a file that cannot be read is no damage, hides none beside it, and stops no install", async () => {
	const { folder, good } = await cutRestore("");
	chmodSync(join(folder, "lib/code"), 0);
	const e = engine(FOLDER);
	await e.check();
	expect(await e.recover(true)).toEqual([]);
	await e.check();
	expect(readInflight(t.paths)).toBeNull();

	chmodSync(join(folder, "lib/code"), 0o755);
	const point = join(t.paths.data, "backups/dir/1.0.0/folder-dir/lib");

	// Names on both sides of the unreadable one, so either order of reading the folder meets it first once.
	for (const n of ["a", "z"]) {
		writeFileSync(join(point, n), "code");
		writeFileSync(join(folder, "lib", n), "\0\0\0\0");
	}

	chmodSync(join(folder, "lib/code"), 0);
	expect(await spoiltFolder(t.paths, "dir", "1.0.0", folder)).toBe(true);
	chmodSync(join(folder, "lib/code"), 0o755);
	chmodSync(join(folder, "lib"), 0);
	expect(await spoiltFolder(t.paths, "dir", "1.0.0", folder)).toBe(false);
	chmodSync(join(folder, "lib"), 0o755);
	expect(readFileSync(join(folder, "lib/code"), "utf8")).toBe(good);
});

test("a socket or a pipe in a damaged folder does not stop its repair", async () => {
	const { folder, good } = await cutRestore("");
	rmSync(join(folder, "lib/code"));
	mkdirSync(join(folder, "lib/run"));
	expect(Bun.spawnSync(["mkfifo", join(folder, "lib/run/pipe")]).exitCode).toBe(0);
	writeFileSync(join(folder, "lib/my-plugin"), "a person's work");
	const socket = Bun.listen({ unix: join(folder, "lib/socket"), socket: { data() {} } });

	try {
		const e = engine(FOLDER);
		await e.check();
		expect(await e.recover(true)).toMatchObject([{ key: "dir", ok: true }]);
	} finally {
		socket.stop(true);
	}

	expect(readFileSync(join(folder, "lib/code"), "utf8")).toBe(good);
	expect(copiesOf("a person's work")).toEqual([expect.stringMatching(/\.files\/lib\/my-plugin$/)]);
});

/**
 * What fn gives while a copy of lib/plugins/bad fails as on a bad disk, and with unread a read of it too. A copy of the
 * folder goes name after name and ends at the first that fails.
 */
async function withBadCopy<T>(unread: boolean, fn: () => Promise<T>): Promise<T> {
	const fsp = await import("node:fs/promises");
	const [cp, openFile] = [fsp.cp, fsp.open];
	const eio = () => Object.assign(new Error("EIO: i/o error"), { code: "EIO" });

	const copy = spyOn(fsp, "cp").mockImplementation(async (from, to, options) => {
		const at = String(from);

		if (at.endsWith("/plugins/bad")) {
			throw eio();
		}

		if (!at.endsWith("/plugins")) {
			await cp(from, to, options);

			return;
		}

		for (const n of readdirSync(at).toSorted()) {
			// oxlint-disable-next-line no-await-in-loop -- in the order of the names
			await fsp.cp(join(at, n), join(String(to), n), options);
		}
	});

	const read = spyOn(fsp, "open").mockImplementation(async (path, flags, mode) => {
		if (unread && String(path).endsWith("/plugins/bad")) {
			throw eio();
		}

		return openFile(path, flags, mode);
	});

	try {
		return await fn();
	} finally {
		copy.mockRestore();
		read.mockRestore();
	}
}

/** A damaged folder with three files of a person's in a folder the point does not have. */
async function withPlugins(): Promise<string> {
	const { folder } = await cutRestore("");
	rmSync(join(folder, "lib/code"));
	mkdirSync(join(folder, "lib/plugins"));

	for (const n of ["a", "bad", "z"]) {
		writeFileSync(join(folder, "lib/plugins", n), `a person's ${n}`);
	}

	return folder;
}

test("a file the disk cannot read, in a folder the point does not have, loses no file beside it", async () => {
	await withPlugins();
	const e = engine(FOLDER);
	await e.check();
	const lines: Array<string> = [];
	e.subscribe((event) => {
		if (event.type === "log") {
			lines.push(event.line.text);
		}
	});
	expect(await withBadCopy(true, () => e.recover(true))).toMatchObject([{ key: "dir", ok: true }]);
	expect(copiesOf("a person's a")).toEqual([expect.stringMatching(/\.files\/lib\/plugins\/a$/)]);
	expect(copiesOf("a person's z")).toEqual([expect.stringMatching(/\.files\/lib\/plugins\/z$/)]);
	expect(copiesOf("a person's bad")).toEqual([]);
	expect(lines).toContainEqual(expect.stringContaining("plugins/bad cannot be read, so it is not saved"));
});

test("a point with a file the disk cannot read does not stop a Restore of another version", async () => {
	const folder = await withPlugins();
	const fsp = await import("node:fs/promises");
	const openFile = fsp.open;

	const read = spyOn(fsp, "open").mockImplementation(async (path, flags, mode) => {
		if (String(path).endsWith("/1.0.0/folder-dir/share/text")) {
			throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
		}

		return openFile(path, flags, mode);
	});

	try {
		const e = engine(FOLDER);
		await e.check();
		expect(await e.restore("dir", "1.1.0")).toMatchObject({ ok: true });
	} finally {
		read.mockRestore();
	}

	expect(readFileSync(join(folder, "lib/code"), "utf8")).toContain("1.1.0");
	expect(readInflight(t.paths)).toBeNull();
	expect(copiesOf("a person's bad")).not.toEqual([]);
});

test("a file that reads well and cannot be written to the copy stops the repair, and is lost nowhere", async () => {
	const folder = await withPlugins();
	const e = engine(FOLDER);
	await e.check();
	expect(await withBadCopy(false, () => e.recover(true))).toMatchObject([{ key: "dir", ok: false }]);
	expect(readFileSync(join(folder, "lib/plugins/bad"), "utf8")).toBe("a person's bad");
	expect(await e.recover(true)).toMatchObject([{ key: "dir", ok: true }]);
	expect(copiesOf("a person's bad")).toEqual([expect.stringMatching(/\.files\/lib\/plugins\/bad$/)]);
});

test("a folder in place of the app's file is saved with the folder in it, and does not stop the repair", async () => {
	const { folder, good } = await cutRestore("");
	rmSync(join(folder, "lib/code"));
	mkdirSync(join(folder, "lib/code/deep"), { recursive: true });
	writeFileSync(join(folder, "lib/code/deep/one"), "a person's deep file");
	rmSync(join(folder, "share/text"));
	const e = engine(FOLDER);
	await e.check();
	expect(await e.recover(true)).toMatchObject([{ key: "dir", ok: true }]);
	expect(readFileSync(join(folder, "lib/code"), "utf8")).toBe(good);
	expect(copiesOf("a person's deep file")).toEqual([expect.stringMatching(/\.files\/lib\/code\/deep\/one$/)]);
});

test("a file in place of the app's folder is saved, and does not stop the repair", async () => {
	const { folder, good } = await cutRestore("");
	rmSync(join(folder, "share/text"));
	rmSync(join(folder, "lib"), { recursive: true });
	writeFileSync(join(folder, "lib"), "a person's lib");
	const e = engine(FOLDER);
	await e.check();
	expect(await e.recover(true)).toMatchObject([{ key: "dir", ok: true }]);
	expect(readFileSync(join(folder, "lib/code"), "utf8")).toBe(good);
	expect(copiesOf("a person's lib")).toEqual([expect.stringMatching(/\.files\/lib$/)]);
});

test("the saved copy of a folder closed to others stays closed to them, and one nobody may write takes its files", async () => {
	const { folder } = await cutRestore("");
	rmSync(join(folder, "lib/code"));
	mkdirSync(join(folder, "lib/closed/inner"), { recursive: true });
	writeFileSync(join(folder, "lib/closed/inner/key"), "a person's key");
	mkdirSync(join(folder, "lib/fixed"));
	writeFileSync(join(folder, "lib/fixed/note"), "a person's note");
	chmodSync(join(folder, "lib/closed"), 0o700);
	chmodSync(join(folder, "lib/fixed"), 0o500);
	// One the point has too, with only a file of a person's in it to save.
	writeFileSync(join(folder, "bin/mine"), "a person's tool");
	chmodSync(join(folder, "bin"), 0o700);
	const e = engine(FOLDER);
	await e.check();

	try {
		expect(await e.recover(true)).toMatchObject([{ key: "dir", ok: true }]);
	} finally {
		Bun.spawnSync(["chmod", "-R", "u+w", t.dir]);
	}

	const [saved = ""] = readdirSync(join(t.paths.data, "changes/dir"));
	const mode = (rel: string) => lstatSync(join(t.paths.data, "changes/dir", saved, rel)).mode & 0o777;
	expect([mode("lib/closed"), mode("lib/fixed"), mode("bin")]).toEqual([0o700, 0o700, 0o700]);
	expect(copiesOf("a person's note")).toContainEqual(expect.stringMatching(/\.files\/lib\/fixed\/note$/));
});

test("a damaged folder with a file the disk cannot read is put back", async () => {
	const { folder, good } = await cutRestore("");
	rmSync(join(folder, "lib/code"));
	const e = engine(FOLDER);
	await e.check();
	const h = await open(t.dir, "r");

	const read = spyOn(Object.getPrototypeOf(h), "read").mockRejectedValue(
		Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" }),
	);

	try {
		expect(await e.recover(true)).toEqual([{ key: "dir", name: "dir", version: "1.0.0", ok: true }]);
		expect(read).toHaveBeenCalled();
	} finally {
		read.mockRestore();
		await h.close();
	}

	expect(readFileSync(join(folder, "lib/code"), "utf8")).toBe(good);
	expect(readFileSync(join(folder, "mine"), "utf8")).toBe("mine");
	expect(readInflight(t.paths)).toBeNull();
});

test("a file that cannot be opened leaves the one it is compared with closed", async () => {
	const [a, b] = [join(t.dir, "a"), join(t.dir, "b")];
	writeFileSync(a, "same");
	writeFileSync(b, "same");
	expect(await sameTree(a, b)).toBe(true);
	chmodSync(b, 0);
	expect(await sameTree(a, b).catch(() => false)).toBe(false);

	const held = () =>
		readdirSync("/proc/self/fd").filter((fd) => {
			try {
				return readlinkSync(`/proc/self/fd/${fd}`) === a;
			} catch {
				return false;
			}
		});

	expect(held()).toEqual([]);
});

test("damage is a file that is gone, empty, cut short or zeros where it first differs", async () => {
	const { folder, good } = await cutRestore("");
	const damaged = () => spoiltFolder(t.paths, "dir", "1.0.0", folder);
	const code = join(folder, "lib/code");
	expect(await damaged()).toBe(false);

	for (const left of ["", good.slice(0, 5), "\0".repeat(good.length)]) {
		writeFileSync(code, left);
		// oxlint-disable-next-line no-await-in-loop -- one state of the file at a time
		expect(await damaged()).toBe(true);
	}

	rmSync(code);
	expect(await damaged()).toBe(true);
	writeFileSync(code, `${good}more`);
	expect(await damaged()).toBe(false);
});

test("recover asked for with no check since the cut asks the program its version, and puts a damaged folder back", async () => {
	const { folder, good } = await cutRestore("\0".repeat(20));
	const rows = loadRows(t.paths);
	const seen = rows["dir"];
	expect(seen).toBeDefined();
	saveRows(t.paths, seen ? { ...rows, dir: { ...seen, installed: "1.1.0" } } : rows);
	expect(await engine(FOLDER).recover(true)).toEqual([{ key: "dir", name: "dir", version: "1.0.0", ok: true }]);
	expect(readFileSync(join(folder, "lib/code"), "utf8")).toBe(good);
	expect(readInflight(t.paths)).toBeNull();
});

test("a cut-off folder app whose folder is away blocks no other install, keeps its note, and is put back when it returns", async () => {
	const { folder, good } = await cutRestore("\0".repeat(20));
	const list = FOLDER + app("next", 'kind = "archive"\nbins = ["next"]\ninstall_if_missing = true');
	writeFileSync(join(t.paths.config, "apps.toml"), list);
	const e = engine(list);
	await e.check();
	// As a drive that is not mounted leaves it.
	renameSync(folder, `${folder}.away`);
	await e.check();
	expect(await e.recover(true)).toEqual([]);
	expect(readInflight(t.paths)?.key).toBe("dir");
	files = { "next.tar.gz": await tarball("next", { next: "echo next 1.1.0" }) };
	expect(await update(e, ["next"])).toEqual([["next", "updated", undefined]]);
	expect(readInflight(t.paths)?.key).toBe("dir");
	// Back, and still damaged: the good copy goes in before anything can save the damage over it.
	renameSync(`${folder}.away`, folder);
	await e.check();
	expect(await e.recover(true)).toMatchObject([{ key: "dir", version: "1.0.0", ok: true }]);
	expect(readFileSync(join(folder, "lib/code"), "utf8")).toBe(good);
});

test("a cut-off folder app that was deleted comes back with Restore", async () => {
	const { folder, good } = await cutRestore("\0".repeat(20));
	const e = engine(FOLDER);
	await e.check();
	rmSync(folder, { recursive: true });
	await e.check();
	expect(await e.restore("dir", "1.0.0")).toEqual({ ok: true });
	expect(readFileSync(join(folder, "lib/code"), "utf8")).toBe(good);
	expect(readInflight(t.paths)).toBeNull();
});

test("a cut-off folder app deleted together with its restore point is missing, not to be restored", async () => {
	const { folder } = await cutRestore("\0".repeat(20));
	writeFileSync(join(t.paths.config, "apps.toml"), FOLDER);
	const e = engine(FOLDER);
	await e.check();
	rmSync(folder, { recursive: true });
	rmSync(join(t.paths.data, "backups/dir/1.0.0"), { recursive: true });
	await e.check();
	expect(readInflight(t.paths)).toBeNull();
	await e.check();
	expect(row(e)?.status).toBe("missing");
});

test("a run another Upkeep ends while an install looks at its marker is not undone", async () => {
	const { folder } = await cutRestore("\0".repeat(20));
	const e = engine(FOLDER);
	await e.check();
	const proc = join(t.dir, "proc");
	mkdirSync(join(proc, "4242"), { recursive: true });
	writeFileSync(join(proc, "4242/stat"), "4242 (bun) S 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 5555 0 0");
	expect(claimLock(t.paths, 4242, proc)).toBe(true);
	const asked = e.recover(true);
	// It ends here: its marker goes, then its lock.
	clearInflight(t.paths);
	releaseLock(t.paths, 4242);
	expect(await asked).toEqual([]);
	expect(readFileSync(join(folder, "lib/code"), "utf8")).toBe("\0".repeat(20));
});

test("an archive with folders its owner may not write installs, updates and leaves nothing behind", async () => {
	const e = engine(`${FOLDER}install_if_missing = true\n`);

	for (const v of ["1.0.0", "1.1.0"]) {
		tag = `v${v}`;
		// oxlint-disable-next-line no-await-in-loop -- the second release updates the first
		files = { "dir.tar.gz": await tarball("dir", { "top/bin/dir": `echo dir ${v}` }, "chmod -R a-w top") };
		// oxlint-disable-next-line no-await-in-loop -- as above
		expect(await update(e, ["dir"])).toEqual([["dir", "updated", undefined]]);
	}

	expect(row(e)).toMatchObject({ installed: "1.1.0" });
	expect(existsSync(join(t.paths.cache, "dl/dir-x"))).toBe(false);
	expect(readdirSync(join(t.paths.home, ".local/share"))).toEqual(["dir"]);
});

test("a disk that takes no lock file or no restore point refuses with the reason instead of throwing", async () => {
	await two();
	const e = engine(TWO);
	await update(e, ["two"]);
	const now = ["echo two 1.1.0", "echo extra 1.1.0"];
	tag = "v1.2.0";
	await e.check();
	chmodSync(t.paths.state, 0o555);
	const install = await e.install(["two"]);
	const restore = await e.restore("two", "1.0.0");
	chmodSync(t.paths.state, 0o755);
	expect(install.started).toBe(false);
	expect(install.reason).toStartWith("EACCES");
	expect(restore.ok).toBe(false);
	expect(restore.detail).toStartWith("EACCES");
	const points = join(t.paths.data, "backups/two");
	chmodSync(points, 0o555);
	const noPoint = await e.restore("two", "1.0.0");
	chmodSync(points, 0o755);
	expect(noPoint.ok).toBe(false);
	expect(noPoint.detail).toStartWith("EACCES");
	expect([body("two"), body("extra")]).toEqual(now);
	// Nothing is left locked: the same restore goes through once the disk takes files again.
	expect(await e.restore("two", "1.0.0")).toEqual({ ok: true });
});

test("removing an app keeps a linked apps.toml a link, and one that cannot be written says so", async () => {
	const dotfiles = join(t.dir, "dotfiles");
	const list = join(t.paths.config, "apps.toml");
	mkdirSync(dotfiles);
	mkdirSync(t.paths.config, { recursive: true });
	writeFileSync(join(dotfiles, "apps.toml"), TWO + FOLDER);
	symlinkSync(join(dotfiles, "apps.toml"), list);
	const e = engine("");
	expect(await e.removeApp("two")).toEqual({ ok: true });
	expect(lstatSync(list).isSymbolicLink()).toBe(true);
	expect(readFileSync(join(dotfiles, "apps.toml"), "utf8")).toBe(FOLDER);
	chmodSync(dotfiles, 0o555);
	expect(await e.removeApp("dir")).toEqual({ ok: false, detail: "Could not write dir to apps.toml." });
	chmodSync(dotfiles, 0o755);
	expect(readFileSync(list, "utf8")).toBe(FOLDER);
});

/** The marker an install of two leaves when it is killed before its second program, with the 1.0.0 point taken. */
async function cutInstall(): Promise<string> {
	await two();
	let marker = "";
	fault = (argv) => {
		if (argv[0] === "install" && argv.at(-1)?.endsWith("/extra.upkeep-new")) {
			marker = readFileSync(join(t.paths.state, "inflight.json"), "utf8");
		}

		return undefined;
	};

	await update(engine(TWO), ["two"]);
	fault = () => undefined;

	return marker;
}

/** The disk as such a kill leaves it, or as one before the first or after the last program does. */
function leave(marker: string, first: string, second: string): void {
	script(join(bin, "two"), `echo two ${first}`);
	script(join(bin, "extra"), `echo extra ${second}`);
	writeFileSync(join(t.paths.state, "inflight.json"), marker);
}

const NOTE = "An update was interrupted. Restore 1.0.0 from this row.";
const MIXED = ["echo two 1.1.0", "echo extra 1.0.0"];
const OLD = ["echo two 1.0.0", "echo extra 1.0.0"];
const both = () => [body("two"), body("extra")];

test("an archive killed between two programs is left as it is until a person asks, and every check says so", async () => {
	leave(await cutInstall(), "1.1.0", "1.0.0");

	for (let i = 0; i < 2; i++) {
		// What the window does at each start, login included: recover without being asked, check, install what is on auto.
		const e = engine(TWO);
		// oxlint-disable-next-line no-await-in-loop -- one start after the other is the point
		expect(await e.recover()).toEqual([{ key: "two", name: "two", version: "1.0.0", ok: false }]);

		for (let n = 0; n < 2; n++) {
			// oxlint-disable-next-line no-await-in-loop -- as above
			await e.check();
			expect(row(e)).toMatchObject({ status: "problem", detail: NOTE, restorePoints: [{ version: "1.0.0" }] });
		}

		// oxlint-disable-next-line no-await-in-loop -- as above
		expect(await e.install(["two"], false, true)).toEqual({ started: false, reason: `two: ${NOTE}` });
		expect(both()).toEqual(MIXED);
		expect(readInflight(t.paths)?.key).toBe("two");
	}

	// The command line's check is a start with no recover before it.
	const cli = engine(TWO);
	await cli.check();
	expect(row(cli)?.detail).toBe(NOTE);
	expect(both()).toEqual(MIXED);
});

test("Install and the recover command put an archive killed between two programs back first", async () => {
	const marker = await cutInstall();
	leave(marker, "1.1.0", "1.0.0");
	files = { ...files, next: new TextEncoder().encode("#!/bin/bash\necho next 1.1.0\n") };
	script(join(bin, "next"), "echo next 1.0.0");
	const list = app("next", 'kind = "file"') + TWO;
	writeFileSync(join(t.paths.config, "apps.toml"), list);
	const e = engine(list);
	await e.check();
	// Another app's Install: two is whole again before next's first file is written.
	let seen: Array<string | undefined> = [];
	const rowOf = (key: string) => e.snapshot().apps.find((a) => a.key === key);
	e.subscribe((ev) => {
		if (ev.type === "app" && ev.app.key === "next" && ev.app.status === "working") {
			seen = both();
		}
	});
	expect(await e.install(["next"])).toEqual({ started: true });
	await e.idle();
	expect(seen).toEqual(OLD);
	expect([...both(), body("next")]).toEqual([...OLD, "echo next 1.1.0"]);
	expect(rowOf("two")).toMatchObject({
		status: "problem",
		detail: "An update was interrupted. two 1.0.0 was put back.",
	});
	expect(readInflight(t.paths)).toBeNull();
	e.dismissSummary();
	// The next check still says it was put back, as for a source build; the one after offers the update again.
	await e.check();
	expect(await update(e, ["two"])).toEqual([["two", "updated", undefined]]);

	leave(marker, "1.1.0", "1.0.0");
	expect(await engine(list).recover(true)).toMatchObject([{ key: "two", version: "1.0.0", ok: true }]);
	expect(both()).toEqual(OLD);

	// One that cannot be put back stops other installs, keeps the marker, and goes once the app is off the list.
	leave(marker, "1.1.0", "1.0.0");
	fault = (argv) => (argv[0] === "install" ? { code: 1, stdout: "", stderr: "no", timedOut: false } : undefined);
	const stuck = engine(list);
	expect(await stuck.recover(true)).toMatchObject([{ key: "two", ok: false }]);
	expect((await stuck.restore("two", "1.0.0")).ok).toBe(false);
	expect(readInflight(t.paths)?.key).toBe("two");
	await stuck.check();
	expect(await stuck.install(["next"])).toEqual({
		started: false,
		reason: "An update was interrupted and could not be put back. Restore it from its row first.",
	});
	expect(await stuck.removeApp("two")).toEqual({ ok: true });
	expect(await stuck.recover(true)).toEqual([]);
	expect(readInflight(t.paths)).toBeNull();
});

test("the note of an interrupted update goes once another process has put it back", async () => {
	leave(await cutInstall(), "1.1.0", "1.0.0");
	const open = engine(TWO);
	await open.check();
	expect(row(open)?.detail).toBe(NOTE);
	expect(await engine(TWO).recover(true)).toMatchObject([{ key: "two", ok: true }]);
	await open.check();
	expect(row(open)).toMatchObject({ status: "ready", installed: "1.0.0" });
});

test("an archive killed between two programs is put back before it leaves the list", async () => {
	leave(await cutInstall(), "1.1.0", "1.0.0");
	expect(await engine(TWO).removeApp("two")).toEqual({ ok: true });
	expect(both()).toEqual(OLD);
	expect(readInflight(t.paths)).toBeNull();
});

test("an interrupted archive whose programs are all old or all new is left alone and has no note", async () => {
	const marker = await cutInstall();

	for (const v of ["1.0.0", "1.1.0"]) {
		// The window's start, whose rows come from the last check until recover() looks; then the command line's check.
		leave(marker, v, v);
		const e = engine(TWO);
		expect(row(e)?.status).toBe("problem");
		// oxlint-disable-next-line no-await-in-loop -- the cases share the files
		expect(await e.recover()).toEqual([]);
		expect(row(e)?.status).not.toBe("problem");
		expect(readInflight(t.paths)).toBeNull();
		leave(marker, v, v);
		const cli = engine(TWO);
		// oxlint-disable-next-line no-await-in-loop -- as above
		await cli.check();
		expect(row(cli)).toMatchObject({ status: v === "1.0.0" ? "ready" : "fresh", installed: v });
		expect(readInflight(t.paths)).toBeNull();
		expect(both()).toEqual([`echo two ${v}`, `echo extra ${v}`]);
	}
});

test("a copy Upkeep did not install and never asks its version is backed up before the first install", async () => {
	const list = app("own", 'kind = "file"\nprobe = false');
	files = { own: new TextEncoder().encode("#!/bin/bash\necho own 1.1.0\n") };
	script(join(bin, "own"), "echo mine");
	const day = new Date("2024-05-01T12:00:00Z");
	utimesSync(join(bin, "own"), day, day);
	const e = engine(list);
	expect(await update(e, ["own"])).toEqual([["own", "updated", undefined]]);
	expect(row(e)).toMatchObject({ installed: "1.1.0", restorePoints: [{ version: "2024-05-01" }], startUntested: true });
	expect(await e.restore("own", "2024-05-01")).toEqual({ ok: true });
	expect(body("own")).toBe("echo mine");
	// It is still a copy whose version nobody knows, and going back to it is not undone by the next automatic run.
	await e.check();
	expect(row(e)?.installed).toBeNull();
	expect(loadState(t.paths).skip).toEqual({ own: "1.1.0" });
	// Going forward again keeps it.
	expect(await e.restore("own", "1.1.0")).toEqual({ ok: true });
	expect([body("own"), row(e)?.installed]).toEqual(["echo own 1.1.0", "1.1.0"]);
	const [mine] = row(e)?.restorePoints ?? [];
	expect(await e.restore("own", mine?.version ?? "")).toEqual({ ok: true });
	expect(body("own")).toBe("echo mine");
});

test("a state file that cannot be read is kept beside the new one, for every way it can be unreadable", () => {
	const file = join(t.paths.state, "state.json");
	mkdirSync(t.paths.state, { recursive: true });

	for (const [text, mode] of [
		['{"hold":{"fd":true}}', 0o000],
		['{"hold":{"fd":tr', 0o644],
		['["fd"]', 0o644],
	] as const) {
		writeFileSync(file, text);
		chmodSync(file, mode);
		updateState(t.paths, (s) => {
			s.skip.bat = "1";
		});
		expect(loadState(t.paths).skip).toEqual({ bat: "1" });
		const kept = readdirSync(t.paths.state).find((f) => f.includes("unreadable")) ?? "";
		chmodSync(join(t.paths.state, kept), 0o644);
		expect(readFileSync(join(t.paths.state, kept), "utf8")).toBe(text);
		rmSync(join(t.paths.state, kept));
	}

	writeFileSync(join(t.paths.state, "extras.json"), '{"system":"show"');
	updateExtras(t.paths, { cleanup: true });
	expect(readdirSync(t.paths.state).filter((f) => f.startsWith("extras.json.unreadable-"))).toHaveLength(1);
});

test("a changed release file whose hold cannot be saved is not offered, and the next check holds it", async () => {
	const own = (more: string) => ({ own: new TextEncoder().encode(`#!/bin/bash\necho own 1.1.0 ${more}\n`) });
	files = own("");
	script(join(bin, "own"), "echo own 1.0.0");
	const e = engine(app("own", 'kind = "file"'));
	await e.check();
	files = own("#swapped");
	chmodSync(t.paths.state, 0o555);
	await e.check();
	chmodSync(t.paths.state, 0o755);
	// Any setting works the rows out again.
	e.setSettings({ waitDays: 0 });
	await e.install(["own"]);
	await e.idle();
	e.dismissSummary();
	expect(body("own")).toBe("echo own 1.0.0");
	await e.check();
	expect(row(e)?.status).toBe("held");
	expect(JSON.parse(readFileSync(join(t.paths.state, "state.json"), "utf8")).changed).toEqual({ own: "v1.1.0" });
});

const CONF = app("two", 'kind = "archive"\nbins = ["two", "extra"]\nkeep_with_restore = ["~/.config/two.conf"]');

/** A run of two as pid 4242 for the engine to find, or none. */
function running(on: boolean): void {
	const dir = join(t.dir, "proc/4242");
	rmSync(dir, { recursive: true, force: true });

	if (on) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "stat"), "4242 (two) S 1 1");
		writeFileSync(join(dir, "comm"), "two\n");
		writeFileSync(join(dir, "cmdline"), `${join(bin, "two")}\0`);
		symlinkSync(join(bin, "two"), join(dir, "exe"));
	}
}

test("recovery puts settings back only for a restore that was doing so, and never under the running app", async () => {
	const conf = join(t.paths.home, ".config/two.conf");
	mkdirSync(dirname(conf), { recursive: true });
	writeFileSync(conf, "old settings");
	await two();
	let marker = "";

	const grab = (argv: Array<string>) => {
		if (argv[0] === "install" && argv.at(-1)?.endsWith("/extra.upkeep-new")) {
			marker = readFileSync(join(t.paths.state, "inflight.json"), "utf8");
		}

		return undefined;
	};

	fault = grab;
	expect(await update(engine(CONF), ["two"])).toEqual([["two", "updated", undefined]]);
	fault = () => undefined;

	// Cut in an install, then used for a week: only the programs go back.
	leave(marker, "1.1.0", "1.0.0");
	writeFileSync(conf, "a week of new settings");
	running(true);
	expect(await engine(CONF).recover(true)).toMatchObject([{ key: "two", ok: true }]);
	expect(both()).toEqual(OLD);
	expect(readFileSync(conf, "utf8")).toBe("a week of new settings");

	// Cut in a restore that puts the settings back too: refused while the app runs, whole once it is closed.
	running(false);
	script(join(bin, "two"), "echo two 1.1.0");
	script(join(bin, "extra"), "echo extra 1.1.0");
	fault = grab;
	const e = engine(CONF);
	// A restore that is cut never got to thin its points.
	e.setSettings({ keepBackups: 2 });
	expect(await e.restore("two", "1.0.0")).toEqual({ ok: true });
	fault = () => undefined;
	leave(marker, "1.0.0", "1.1.0");
	writeFileSync(conf, "new settings");
	running(true);
	expect(await engine(CONF).recover(true)).toMatchObject([{ key: "two", ok: false }]);
	expect([...both(), readFileSync(conf, "utf8")]).toEqual(["echo two 1.0.0", "echo extra 1.1.0", "new settings"]);
	expect(readInflight(t.paths)?.key).toBe("two");
	running(false);
	expect(await engine(CONF).recover(true)).toMatchObject([{ key: "two", ok: true }]);
	expect([...both(), readFileSync(conf, "utf8")]).toEqual([...OLD, "old settings"]);
});

/** Every install command after the first n fails, as on a disk that fills up. */
function fullAfter(n: number): void {
	let seen = 0;
	fault = (argv) =>
		argv[0] === "install" && ++seen > n
			? { code: 1, stdout: "", stderr: "No space left on device", timedOut: false }
			: undefined;
}

const point = (f: string) =>
	readFileSync(join(t.paths.data, "backups/two/1.0.0", f), "utf8")
		.trim()
		.split("\n")
		.at(-1);

test("a restore that fails with its undo keeps the marker, and no point is taken of the mixed programs", async () => {
	await two();
	const e = engine(TWO);
	await update(e, ["two"]);
	fullAfter(1);
	expect((await e.restore("two", "1.0.0")).ok).toBe(false);
	expect(both()).toEqual(["echo two 1.0.0", "echo extra 1.1.0"]);
	const files2 = [join(bin, "two"), join(bin, "extra")];
	expect(readInflight(t.paths)).toMatchObject({ key: "two", backupVersion: "1.0.0", files: files2 });
	expect(row(e)).toMatchObject({ status: "problem", detail: NOTE });
	await e.check();
	expect(row(e)).toMatchObject({ status: "problem", detail: NOTE });
	// Still no room: the update does not start over the mixed programs, and another restore takes no point of them.
	fullAfter(0);
	expect((await e.install(["two"])).started).toBe(false);
	expect((await e.restore("two", "1.1.0")).ok).toBe(false);
	expect(readInflight(t.paths)?.files).toEqual(files2);
	fault = () => undefined;
	expect([point("two"), point("extra")]).toEqual(OLD);
	// The marker names the version asked for last, and its own point is whole too.
	expect(await engine(TWO).recover(true)).toMatchObject([{ key: "two", version: "1.1.0", ok: true }]);
	expect(both()).toEqual(["echo two 1.1.0", "echo extra 1.1.0"]);
});

test("an install whose put-back fails keeps the marker with every program, and the run stops there", async () => {
	await two();
	script(join(bin, "next"), "echo next 1.0.0");
	files = { ...files, next: new TextEncoder().encode("#!/bin/bash\necho next 1.1.0\n") };
	const list = TWO + app("next", 'kind = "archive"\nbins = ["next"]');
	const e = engine(list);
	// two goes in, extra does not, and two does not go back.
	fullAfter(1);
	expect((await update(e, ["two", "next"])).map((r) => r.slice(0, 2))).toEqual([["two", "failed"]]);
	fault = () => undefined;
	expect(both()).toEqual(MIXED);
	expect(readInflight(t.paths)?.files).toEqual([join(bin, "two"), join(bin, "extra")]);
	await e.check();
	expect(row(e)).toMatchObject({ status: "problem", detail: NOTE });
	// The next Install puts the old version back first, then takes its point of whole programs.
	await update(e, ["two"]);
	expect([point("two"), point("extra")]).toEqual(OLD);
	expect(readInflight(t.paths)).toBeNull();
});

test("an update that will not start names every program in the marker again before they go back", async () => {
	await two();
	files = { "two.tar.gz": await tarball("two", { two: "exit 3", extra: "echo extra 1.1.0" }) };
	let marker = "";
	let copies = 0;
	fault = (argv) => {
		if (argv[0] === "install" && argv.at(-1)?.endsWith("/extra.upkeep-new") && ++copies === 2) {
			marker = readFileSync(join(t.paths.state, "inflight.json"), "utf8");
		}

		return undefined;
	};

	expect((await update(engine(TWO), ["two"]))[0]?.[1]).toBe("rolled_back");
	fault = () => undefined;
	// Killed there: two is back, extra is still the new one.
	leave(marker, "1.0.0", "1.1.0");
	const e = engine(TWO);
	await e.check();
	expect(row(e)).toMatchObject({ status: "problem", detail: NOTE });
	expect(await e.recover(true)).toMatchObject([{ key: "two", ok: true }]);
	expect(both()).toEqual(OLD);
});

test("a source app whose table lost its folder leaves no marker after a restore", async () => {
	const e = engine(
		'[apps.src]\nname = "src"\nkind = "source"\nrepo = "o/src"\ndest = "~/.local/bin/src"\nbuild = ["true"]\n',
	);

	const dest = join(bin, "src");
	script(dest, "echo src 1.0.0");
	await takeBackup(t.paths, { key: "src" }, "1.0.0", [dest]);
	script(dest, "echo src 1.1.0");
	expect(await e.restore("src", "1.0.0")).toEqual({ ok: true });
	expect(body("src")).toBe("echo src 1.0.0");
	expect(readInflight(t.paths)).toBeNull();
});

test("a marker written by an older Upkeep, with no list of files or no word on settings, still reads", async () => {
	const { files: named, ...bare } = JSON.parse(await cutInstall());

	// One names no files (a restore's, for a time), the other is 0.1.11's own: an install's, with its files.
	const goesBack = async (marker: string) => {
		leave(marker, "1.1.0", "1.0.0");
		const e = engine(TWO);
		await e.check();
		expect(row(e)).toMatchObject({ status: "problem", detail: NOTE });
		expect(await e.recover(true)).toMatchObject([{ key: "two", version: "1.0.0", ok: true }]);
		expect(both()).toEqual(OLD);
	};

	await goesBack(JSON.stringify(bare));
	await goesBack(JSON.stringify({ ...bare, files: named }));
	const one = { key: "own", dest: join(bin, "own"), backupVersion: "1.0.0" };
	script(one.dest, "echo own 1.1.0");
	writeInflight(t.paths, one);
	const list = app("own", 'kind = "file"');
	writeFileSync(join(t.paths.config, "apps.toml"), list);
	const e = engine(list);
	await e.check();
	expect(row(e)).toMatchObject({ status: "problem", detail: NOTE });
	expect(readInflight(t.paths)).toBeNull();
});

test("an app updated from the command line since the window's check keeps its restore point: nothing is left to install", async () => {
	files = { fd: new TextEncoder().encode("#!/bin/bash\necho fd 1.1.0\n") };
	script(join(bin, "fd"), "echo fd 1.0.0");
	const shown = engine(app("fd", 'kind = "file"'));
	await shown.check();
	expect(await update(engine(app("fd", 'kind = "file"')), ["fd"])).toEqual([["fd", "updated", undefined]]);
	expect(row(shown)).toMatchObject({ status: "ready", installed: "1.0.0" });
	expect(await shown.install(["fd"])).toEqual({ started: false, reason: REASON_NOTHING });
	expect(row(shown)).toMatchObject({ status: "fresh", installed: "1.1.0" });
	// The point still holds what its name says, so going back goes back.
	expect(await shown.restore("fd", "1.0.0")).toEqual({ ok: true });
	expect(body("fd")).toBe("echo fd 1.0.0");
});

test("the restore point of an app changed by hand since the check is named after what is there", async () => {
	files = { fd: new TextEncoder().encode("#!/bin/bash\necho fd 1.1.0\n") };
	script(join(bin, "fd"), "echo fd 1.0.0");
	const e = engine(app("fd", 'kind = "file"'));
	await e.check();
	script(join(bin, "fd"), "echo fd 1.0.5");
	await e.install(["fd"]);
	await e.idle();
	expect(e.snapshot().run.results.map((r) => [r.from, r.to, r.result])).toEqual([["1.0.5", "1.1.0", "updated"]]);
	expect(listBackups(t.paths, "fd").map((p) => p.version)).toEqual(["1.0.5"]);
});

test("a hold or a pause set from the command line stops an install pressed on a row that still says ready", async () => {
	files = { fd: new TextEncoder().encode("#!/bin/bash\necho fd 1.1.0\n") };
	script(join(bin, "fd"), "echo fd 1.0.0");
	const shown = engine(app("fd", 'kind = "file"'));
	await shown.check();
	const typed = engine(app("fd", 'kind = "file"'));

	for (const set of [() => typed.setHold("fd", true), () => typed.setPause("fd", 3)]) {
		typed.setHold("fd", false);
		shown.setHold("fd", false);
		expect(row(shown)?.status).toBe("ready");
		expect(set()).toBe(true);
		// oxlint-disable-next-line no-await-in-loop -- one press after the other
		expect(await shown.install(["fd"])).toEqual({ started: false, reason: REASON_NOTHING });
		expect(row(shown)?.status).toBe("held");
	}

	expect(body("fd")).toBe("echo fd 1.0.0");
});

test("a program that stopped giving its version since the check never overwrites the restore point of the old one", async () => {
	files = { fd: new TextEncoder().encode("#!/bin/bash\necho fd 1.1.0\n") };
	script(join(bin, "fd"), "echo fd 1.0.0");
	const e = engine(app("fd", 'kind = "file"'));
	await e.check();
	await takeBackup(t.paths, { key: "fd" }, "1.0.0", [join(bin, "fd")]);
	script(join(bin, "fd"), "exit 0");
	await e.install(["fd"]);
	await e.idle();
	expect(row(e)).toMatchObject({ status: "done", installed: "1.1.0" });
	expect(await e.restore("fd", "1.0.0")).toEqual({ ok: true });
	expect(body("fd")).toBe("echo fd 1.0.0");
});

test("the version a stale row still shows can be picked to go back to it", async () => {
	files = { fd: new TextEncoder().encode("#!/bin/bash\necho fd 1.1.0\n") };
	script(join(bin, "fd"), "echo fd 1.0.0");
	const e = engine(app("fd", 'kind = "file"'));
	await e.check();
	script(join(bin, "fd"), "echo fd 1.1.0");
	tag = "v1.0.0";
	files = { fd: new TextEncoder().encode("#!/bin/bash\necho fd 1.0.0\n") };
	expect(await e.installVersion("fd", "v1.0.0")).toEqual({ started: true });
	await e.idle();
	expect(body("fd")).toBe("echo fd 1.0.0");
	expect(listBackups(t.paths, "fd").map((p) => p.version)).toEqual(["1.1.0"]);
});

test("an app added to a run under way is read again too, so its restore point is named after what is there", async () => {
	const text = (s: string) => new TextEncoder().encode(`#!/bin/bash\n${s}\n`);
	files = { slow: text("sleep 0.3\necho slow 1.1.0"), fd: text("echo fd 1.1.0") };
	script(join(bin, "slow"), "echo slow 1.0.0");
	script(join(bin, "fd"), "echo fd 1.0.0");
	const e = engine(["slow", "fd"].map((k) => app(k, 'kind = "file"')).join(""));
	await e.check();
	await e.install(["slow"]);
	script(join(bin, "fd"), "echo fd 1.0.5");
	expect(await e.install(["fd"])).toEqual({ started: true });
	expect(e.phase()).toBe("installing");
	await e.idle();
	expect(e.snapshot().run.results.map((r) => [r.key, r.from])).toEqual([
		["slow", "1.0.0"],
		["fd", "1.0.5"],
	]);
	expect(listBackups(t.paths, "fd").map((p) => p.version)).toEqual(["1.0.5"]);
});

const text = (s: string) => new TextEncoder().encode(`#!/bin/bash\n${s}\n`);

/** slow and fd at 1.0.0 with 1.1.0 out, both in one run; meanwhile is called once slow's own install is under way. */
async function lateTurn(meanwhile: () => void) {
	files = { slow: text("sleep 0.5\necho slow 1.1.0"), fd: text("echo fd 1.1.0") };
	script(join(bin, "slow"), "echo slow 1.0.0");
	script(join(bin, "fd"), "echo fd 1.0.0");
	await takeBackup(t.paths, { key: "fd" }, "1.0.0", [join(bin, "fd")]);
	const e = engine(["slow", "fd"].map((k) => app(k, 'kind = "file"')).join(""));
	await e.check();
	expect(await e.install(["slow", "fd"])).toEqual({ started: true });
	meanwhile();
	await e.idle();

	return e;
}

const fdRow = (e: ReturnType<typeof engine>) => e.snapshot().apps.find((a) => a.key === "fd");

test("an app changed while the ones before it installed is read at its own turn, and its good restore point stays", async () => {
	let kept = "";

	const e = await lateTurn(() => {
		kept = readFileSync(join(t.paths.data, "backups/fd/1.0.0/fd"), "utf8");
		script(join(bin, "fd"), "echo fd 1.0.5");
	});

	expect(e.snapshot().run.results.map((r) => [r.key, r.from, r.to, r.result])).toEqual([
		["slow", "1.0.0", "1.1.0", "updated"],
		["fd", "1.0.5", "1.1.0", "updated"],
	]);
	expect(readHistory(t.paths, 5).find((h) => h.key === "fd")?.from).toBe("1.0.5");
	expect(listBackups(t.paths, "fd").map((p) => p.version)).toEqual(["1.0.5"]);
	expect(readFileSync(join(t.paths.data, "backups/fd/1.0.5/fd"), "utf8")).not.toBe(kept);
});

test("an app that got the new version while the ones before it installed is neither installed again nor failed", async () => {
	const e = await lateTurn(() => script(join(bin, "fd"), "echo fd 1.1.0 # by hand"));
	expect(e.snapshot().run.results.map((r) => r.key)).toEqual(["slow"]);
	expect(fdRow(e)).toMatchObject({ status: "fresh", installed: "1.1.0", stage: undefined });
	expect(body("fd")).toBe("echo fd 1.1.0 # by hand");
	expect(listBackups(t.paths, "fd").map((p) => p.version)).toEqual(["1.0.0"]);
	expect(readHistory(t.paths, 5).map((h) => h.key)).toEqual(["slow"]);
	// Power off when done waits for every app the run still holds.
	expect(powerBlocker(e.snapshot().run, false)).toBeNull();
});

for (const how of ["stopAfterCurrent", "stopNow"] as const) {
	test(`an app pressed during a run just before ${how} never starts after it`, async () => {
		files = { slow: text("sleep 0.3\necho slow 1.1.0"), bad: text("exit 3"), fd: text("echo fd 1.1.0") };

		for (const key of ["slow", "bad", "fd"]) {
			script(join(bin, key), `echo ${key} 1.0.0`);
		}

		const e = engine(["bad", "slow", "fd"].map((k) => app(k, 'kind = "file"')).join(""));
		await e.check();
		await e.install(["bad", "slow"]);
		// Its program takes longer to answer than the run has left.
		script(join(bin, "fd"), "sleep 1\necho fd 1.0.0");
		const added = e.install(["fd"]);
		e[how]();
		await added;
		await e.idle();
		const { run } = e.snapshot();
		expect(run.retry).toBe(false);
		expect(run.phase).toBe("summary");
		expect(run.results.map((r) => r.key)).not.toContain("fd");
		expect(run.results[0]?.key).toBe("bad");
		expect(body("fd")).toContain("echo fd 1.0.0");
		expect(fdRow(e)?.status).toBe("ready");
	});
}

test("a hold set from the command line during a run keeps the app out of it", async () => {
	files = { slow: text("sleep 0.3\necho slow 1.1.0"), fd: text("echo fd 1.1.0") };
	script(join(bin, "slow"), "echo slow 1.0.0");
	script(join(bin, "fd"), "echo fd 1.0.0");
	const e = engine(["slow", "fd"].map((k) => app(k, 'kind = "file"')).join(""));
	await e.check();
	await e.install(["slow"]);
	updateState(t.paths, (s) => {
		s.hold.fd = true;
	});
	expect(await e.install(["fd"])).toEqual({ started: false, reason: REASON_NOTHING });
	await e.idle();
	expect(body("fd")).toBe("echo fd 1.0.0");
});

test("Stop now while an app is asked at its own turn leaves the app and its row as they were", async () => {
	files = { slow: text("sleep 0.2\necho slow 1.1.0"), fd: text("echo fd 1.1.0") };
	script(join(bin, "slow"), "echo slow 1.0.0");
	script(join(bin, "fd"), "echo fd 1.0.0");
	const e = engine(["slow", "fd"].map((k) => app(k, 'kind = "file"')).join(""));
	await e.check();
	expect(await e.install(["slow", "fd"])).toEqual({ started: true });
	const asked = join(t.dir, "asked");
	script(join(bin, "fd"), `touch ${asked}\nsleep 2\necho fd 1.0.0`);

	for (let i = 0; i < 600 && !existsSync(asked); i += 1) {
		// oxlint-disable-next-line no-await-in-loop -- waits for fd's program to be asked
		await Bun.sleep(5);
	}

	expect(existsSync(asked)).toBe(true);
	e.stopNow();
	// Nothing has changed yet, so there is no step to wait for and nothing to put back.
	expect(fdRow(e)?.waiting).toBeUndefined();
	await e.idle();
	expect(e.snapshot().run.results.map((r) => [r.key, r.from, r.result])).toEqual([
		["slow", "1.0.0", "updated"],
		["fd", "1.0.0", "stopped"],
	]);
	expect(fdRow(e)?.installed).toBe("1.0.0");
	expect(body("fd")).toBe("echo fd 1.0.0");
	expect(listBackups(t.paths, "fd")).toEqual([]);
});

/** eng, a source app whose version is its commit, plus slow in front of it; built at aaa1000, two commits behind b200. */
async function commitApp() {
	builds = { aaa1000: "ahead", c900000: "ahead", d100000: "identical" };
	files = { slow: text("sleep 0.5\necho slow 1.1.0") };
	script(join(bin, "slow"), "echo slow 1.0.0");
	const sha = join(t.dir, "sha");
	const built = join(t.dir, "built");
	writeFileSync(sha, "aaa1000\n");

	const e = engine(
		`${app("slow", 'kind = "file"')}\n[apps.eng]\nname = "eng"\nkind = "source"\nrepo = "o/eng"\ndest = "~/.local/bin/eng"\nstage = "~/st-{tag}"\ncheck = ["cat", "${sha}"]\ncommit = ["cat", "${sha}"]\nbuild = ["touch ${built}"]\n`,
	);

	await e.check();
	const eng = () => e.snapshot().apps.find((a) => a.key === "eng");
	expect(eng()).toMatchObject({ status: "ready", installed: "aaa1000", ahead: 2 });

	return { e, eng, sha, built };
}

test("a source build changed to the release's own commit has nothing to install, whatever its hash looks like", async () => {
	const { e, eng, sha, built } = await commitApp();
	writeFileSync(sha, "d100000\n");
	expect(await e.install(["eng"])).toEqual({ started: false, reason: REASON_NOTHING });
	expect(eng()).toMatchObject({ status: "fresh", installed: "d100000", ahead: 0 });
	expect(existsSync(built)).toBe(false);
});

test("a source build changed to another commit behind the release is still updated", async () => {
	const { e, sha, built } = await commitApp();
	writeFileSync(sha, "c900000\n");
	expect(await e.install(["eng"])).toEqual({ started: true });
	await e.idle();
	expect(e.snapshot().run.results.map((r) => [r.key, r.from])).toEqual([["eng", "c900000"]]);
	expect(existsSync(built)).toBe(true);
});

test("a source build changed to a commit GitHub does not know is not built over, and its row says why", async () => {
	const { e, eng, sha, built } = await commitApp();
	writeFileSync(sha, "e500000\n");
	expect(await e.install(["eng"])).toEqual({ started: false, reason: REASON_NOTHING });
	expect(eng()?.status).toBe("problem");
	expect(eng()?.detail).toContain("e500000");
	expect(existsSync(built)).toBe(false);
});

test("a source build that reached the release's commit before its turn is left out of the run", async () => {
	const { e, eng, sha, built } = await commitApp();
	expect(await e.install(["slow", "eng"])).toEqual({ started: true });
	writeFileSync(sha, "d100000\n");
	await e.idle();
	expect(e.snapshot().run.results.map((r) => r.key)).toEqual(["slow"]);
	expect(eng()?.status).toBe("fresh");
	expect(existsSync(built)).toBe(false);
});

test("a check that cannot save what one app's answer was goes on until the others have answered", async () => {
	files = { own: text("echo own 1.1.0"), fd: text("echo fd 1.1.0") };
	script(join(bin, "own"), "echo own 1.0.0");
	script(join(bin, "fd"), "echo fd 1.0.0");
	const e = engine(["own", "fd"].map((k) => app(k, 'kind = "file"')).join(""));
	await e.check();
	// The same release with another file: its hold must be written, and cannot be.
	files.own = text("echo own 1.1.0 again");
	late.key = "fd";
	chmodSync(t.paths.state, 0o555);
	const checking = e.check();
	await Bun.sleep(100);
	expect(await e.install(["fd"])).toEqual({ started: false, reason: REASON_CHECKING });
	await checking;
	expect(late.answered).toBe(true);
	chmodSync(t.paths.state, 0o755);
	expect(e.snapshot().apps.map((a) => a.status)).not.toContain("checking");
	expect(await e.install(["fd"])).toEqual({ started: true });
	await e.idle();
	expect(fdRow(e)).toMatchObject({ status: "done", installed: "1.1.0" });
});

/** A tool its own manager updates: a script under bin, taken away and written again like uv and npm do. */
const TOOL = (key: string) =>
	`[apps.${key}]
name = "${key}"
kind = "command"
check = ["${bin}/${key}", "--version"]
latest = "npm:${key}"
update = ["bash", "${t.dir}/put", "${key}", "{version}"]
restore = ["bash", "${t.dir}/put", "${key}", "{version}"]
`;

/** Two such tools at 1.0.0 with 2.0.0 out; the update keeps a copy of the marker it ran under in cut.json. */
function twoTools() {
	files.latest = new TextEncoder().encode('{"version":"2.0.0"}');
	script(
		join(t.dir, "put"),
		`rm -f "${bin}/$1"; cp "${t.paths.state}/inflight.json" "${t.dir}/cut.json" 2>/dev/null; printf '#!/bin/sh\\necho %s\\n' "$2" > "${bin}/$1"; chmod +x "${bin}/$1"`,
	);

	for (const key of ["one", "two"]) {
		script(join(bin, key), "echo 1.0.0");
	}

	return `${TOOL("one")}${TOOL("two")}`;
}

test("a tool whose update was cut while its manager replaced it keeps its row until it is back", async () => {
	const manifest = twoTools();
	const first = engine(manifest);
	await first.check();
	expect(await first.install(["one"])).toMatchObject({ started: true });
	await first.idle();
	expect(first.snapshot().apps[0]).toMatchObject({ key: "one", installed: "2.0.0" });
	expect(readInflight(t.paths)).toBeNull();

	// The power went between the two halves of the update: the tool is gone and the marker is on disk.
	rmSync(join(bin, "one"));
	cpSync(join(t.dir, "cut.json"), join(t.paths.state, "inflight.json"));
	const e = engine(manifest);
	const row = () => e.snapshot().apps.find((a) => a.key === "one");
	const gone = { status: "problem", installed: null, detail: NOTE };
	await e.check();
	expect(row()).toMatchObject(gone);
	expect(row()?.restorePoints).toHaveLength(1);
	await e.check();
	expect(row()).toMatchObject(gone);

	// Another tool's update has its own marker, and leaves this one's behind.
	expect(await e.install(["two"])).toMatchObject({ started: true });
	await e.idle();
	await e.check();
	expect(e.snapshot().apps.find((a) => a.key === "two")).toMatchObject({ installed: "2.0.0" });
	expect(row()).toMatchObject(gone);

	expect(await e.restore("one", "1.0.0")).toEqual({ ok: true });
	expect(readInflight(t.paths)).toBeNull();
	await e.check();
	expect(row()).toMatchObject({ installed: "1.0.0" });
	expect(row()?.status).not.toBe("problem");
});

test("a tool the person put back by hand after a cut update, or uninstalled with no update cut, has no note", async () => {
	const manifest = twoTools();
	writeInflight(t.paths, { key: "one", dest: "", backupVersion: null });
	rmSync(join(bin, "one"));
	rmSync(join(bin, "two"));
	const e = engine(manifest);
	await e.check();
	expect(e.snapshot().apps).toMatchObject([
		{ key: "one", status: "problem", detail: "An update was interrupted. Check that one still starts." },
	]);
	script(join(bin, "one"), "echo 2.0.0");
	await e.check();
	await e.check();
	expect(e.snapshot().apps).toMatchObject([{ key: "one", status: "fresh", installed: "2.0.0" }]);
	expect(readInflight(t.paths)).toBeNull();
});

test("a release file whose name holds a path is never written outside the downloads", async () => {
	const name = "fd/../../../../escaped";
	files = { [name]: text("echo fd 1.1.0"), escaped: text("echo fd 1.1.0") };
	script(join(bin, "fd"), "echo fd 1.0.0");
	const e = engine(app("fd", 'kind = "file"'));
	let seen = false;

	fault = () => {
		seen ||= readdirSync(t.dir, { recursive: true }).some((f) => String(f).split("/").at(-1) === "escaped");

		return undefined;
	};

	await update(e, ["fd"]);
	expect(seen).toBe(false);
});

const ONE = app("one", 'kind = "file"');

/** The one-program app updated from 1.0.0 to 1.1.0, and the program in its restore point changed for one as long. */
async function updatedOne(manifest: string, old: string) {
	script(join(bin, "one"), "echo one 1.0.0");
	files = { one: new TextEncoder().encode("#!/bin/bash\necho one 1.1.0\n") };
	const e = engine(manifest);
	expect(await update(e, ["one"])).toEqual([["one", "updated", undefined]]);
	const saved = join(t.paths.data, "backups/one/1.0.0/one");
	writeFileSync(saved, `#!/bin/bash\n${old}`.padEnd(lstatSync(saved).size));

	return e;
}

test("the marker of an install and of a restore goes only once the new files are on the disk", async () => {
	const seen: Array<string> = [];

	fault = (argv) => {
		if (argv[0] === "sync" && argv.at(-1) === bin) {
			const points = listBackups(t.paths, "one").map((p) => p.version);
			seen.push([body("one"), readInflight(t.paths)?.key, ...points].join(" "));
		}

		return undefined;
	};

	const e = await updatedOne(ONE, "echo one 1.0.0");
	expect(await e.restore("one", "1.0.0")).toEqual({ ok: true });
	// The restore's point is still there too: it is pruned after.
	expect(seen).toEqual(["echo one 1.1.0 one 1.0.0", expect.stringContaining("echo one 1.0.0")]);
	expect(seen[1]).toEndWith("one 1.1.0 1.0.0");
	expect(readInflight(t.paths)).toBeNull();
});

test("a flush that fails after a good install is logged, and the install stays good", async () => {
	fault = (argv) =>
		argv[0] === "sync" && argv.at(-1) === bin ? { ...ok(), code: 1, stderr: "Input/output error" } : undefined;
	const e = await updatedOne(ONE, "echo one 1.0.0");
	expect(row(e)).toMatchObject({ installed: "1.1.0", status: "fresh" });
	expect(readInflight(t.paths)).toBeNull();
});

test("a restore whose program does not start says so everywhere and keeps both points", async () => {
	const e = await updatedOne(ONE, "exit 3");
	const r = await e.restore("one", "1.0.0");
	expect(r).toEqual({
		ok: false,
		detail: "The files of 1.0.0 are back, but it does not start: The version probe printed nothing.",
	});
	expect(body("one")).toStartWith("exit 3");
	expect(row(e)).toMatchObject({ status: "problem", detail: r.detail, installed: null });
	expect(e.snapshot().settings.keepBackups).toBe(1);
	expect(row(e)?.restorePoints.map((p) => p.version)).toEqual(["1.1.0", "1.0.0"]);
	expect(e.history(1)[0]).toMatchObject({ result: "restored", from: "1.1.0", to: "1.0.0", detail: r.detail });
	expect(readInflight(t.paths)).toBeNull();
	// The next start, before any check, and status read the same.
	expect(row(engine(ONE))).toMatchObject({ status: "problem", detail: r.detail, installed: null });
	// The way out works, and its row carries nothing over.
	expect(await e.restore("one", "1.1.0")).toEqual({ ok: true });
	expect(row(e)).toMatchObject({ status: "fresh", installed: "1.1.0", detail: undefined });
	e.setHold("one", true);
	expect(row(e)?.detail).toBeUndefined();
});

test("a restored program too slow for the first ask is asked once more, and one still silent is not called broken", async () => {
	const e = await updatedOne(ONE, "echo one 1.0.0");
	const limits: Array<number | undefined> = [];
	let silent = 1;

	fault = (argv, opts) => {
		if (argv[0] !== join(bin, "one") || !body("one")?.includes("1.0.0")) {
			return undefined;
		}

		limits.push(opts.timeoutMs);

		return silent-- > 0 ? { code: 137, stdout: "", stderr: "", timedOut: true } : undefined;
	};

	expect(await e.restore("one", "1.0.0")).toEqual({ ok: true });
	expect(limits.slice(0, 2)).toEqual([10_000, 60_000]);
	fault = () => undefined;
	expect(await e.restore("one", "1.1.0")).toEqual({ ok: true });

	fault = (argv) =>
		argv[0] === join(bin, "one") && body("one")?.includes("1.0.0")
			? { code: 137, stdout: "", stderr: "", timedOut: true }
			: undefined;

	const detail =
		"The files of 1.0.0 are back. It has not answered yet, so Upkeep cannot say whether it starts. Check again later.";

	expect(await e.restore("one", "1.0.0")).toEqual({ ok: false, detail });
	expect(row(e)).toMatchObject({ status: "problem", detail });
	expect(row(e)?.restorePoints.map((p) => p.version)).toEqual(["1.1.0", "1.0.0"]);
});

/** Holds every sync of the restore point (point) or of the new files, and says which rows it was awaited on. */
async function heldSync(point: boolean) {
	script(join(bin, "one"), "echo one 1.0.0");
	files = { one: new TextEncoder().encode("#!/bin/bash\necho one 1.1.0\n") };
	const e = engine(ONE);
	const held = Promise.withResolvers<void>();

	fault = async (argv, opts) => {
		if (argv[0] !== "sync" || (argv.at(-1) === bin) === point) {
			return undefined;
		}

		held.resolve();
		const cut = Promise.withResolvers<ProcessResult>();
		const done = setTimeout(() => cut.resolve(ok()), 400);

		opts.cancel?.addEventListener("abort", () => {
			if (opts.cuttable) {
				clearTimeout(done);
				cut.resolve({ ...ok(), code: 143, stopped: true });
			}
		});

		return cut.promise;
	};

	const run = update(e, ["one"]);
	await held.promise;
	await Bun.sleep(100);
	expect(row(e)?.waiting).toBe(MESSAGES.waitingForDisk());
	e.stopNow();

	return { e, result: await run };
}

test("a wait for the disk is said on the row, and Stop now ends it while nothing has been replaced", async () => {
	const { e, result } = await heldSync(true);
	expect(result.map((r) => r[1])).toEqual(["stopped"]);
	expect(body("one")).toContain("1.0.0");
	expect(row(e)?.waiting).toBeUndefined();
	expect(listBackups(t.paths, "one")).toEqual([]);
});

test("Stop now during the wait after the new version is in place leaves it there", async () => {
	const { e, result } = await heldSync(false);
	expect(result.map((r) => r[1])).toEqual(["updated"]);
	expect(body("one")).toContain("1.1.0");
	expect(row(e)).toMatchObject({ installed: "1.1.0" });
	expect(row(e)?.waiting).toBeUndefined();
});

test("a restore is not blamed on a program that is never asked, had no version, or could not be asked", async () => {
	script(join(bin, "one"), "echo one 1.0.0");
	files = { one: new TextEncoder().encode("#!/bin/bash\necho one\n") };
	const never = engine(`${ONE}probe = false\n`);
	await update(never, ["one"]);
	tag = "v1.2.0";
	expect(await update(never, ["one"])).toEqual([["one", "updated", undefined]]);
	writeFileSync(join(t.paths.data, "backups/one/1.1.0/one"), "#!/bin/bash\nexit 3  \n");
	expect(await never.restore("one", "1.1.0")).toEqual({ ok: true });
	expect(row(never)).toMatchObject({ installed: "1.1.0", status: "held" });
	tag = "v1.1.0";

	t.cleanup();
	t = tempHome("faults");
	bin = join(t.paths.home, ".local/bin");
	const e = await updatedOne(ONE, "exit 3");

	fault = (argv) => {
		if (argv[0] === join(bin, "one") && body("one")?.startsWith("exit")) {
			throw new Error("ENOSPC: no space left on device");
		}

		return undefined;
	};

	expect(await e.restore("one", "1.0.0")).toEqual({ ok: true });
	expect(row(e)).toMatchObject({ installed: "1.0.0" });

	fault = () => undefined;
	const meta = join(t.paths.data, "backups/one/1.1.0/meta.json");
	writeFileSync(
		meta,
		JSON.stringify({ ...JSON.parse(readFileSync(meta, "utf8")), unversioned: true, held: undefined }),
	);
	writeFileSync(join(dirname(meta), "one"), "#!/bin/bash\nexit 3");
	expect(await e.restore("one", "1.1.0")).toEqual({ ok: true });
});
