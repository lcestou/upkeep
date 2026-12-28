import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { main } from "../cli";
import { MESSAGES } from "../shared/messages";
import type { AppState, EngineEvent } from "../shared/types";
import { listBackups, takeBackup } from "./backup";
import { createEngine, REASON_BUSY } from "./engine";
import type { EngineDeps } from "./engine";
import type { FetchLike } from "./github";
import { appsDir } from "./menu";
import { countsOf } from "./status";
import { loadRows, loadState, updateState, writeInflight } from "./store";
import { recordingRun, script, tempHome } from "./testkit";
import type { Call } from "./testkit";
import { createRunner } from "./run";

let t: ReturnType<typeof tempHome>;
let calls: Array<Call> = [];
let fetched: Array<string> = [];
/** The files of o/img's latest release, and of the pre-release its list starts with. */

let ships: Array<string> = [];
let shipsPre: Array<string> = [];

beforeEach(() => {
	t = tempHome("engine-moved");
	mkdirSync(join(t.dir, "proc"));
	fetched = [];
	ships = ["img-1.1.0.AppImage"];
	shipsPre = ["img-1.2.0-rc1.AppImage"];
});

afterEach(() => t.cleanup());

const MANIFEST = `# my apps
[apps.img]
name = "Img"
kind = "appimage"
repo = "o/img"
asset = '^img-.*\\.AppImage$'
dest = "~/Applications/img-1.0.0.AppImage" # where I keep it
note = "Mine."

[apps.tool]
name = "Tool"
kind = "file"
repo = "o/tool"
asset = 'tool$'
dest = "~/.local/bin/tool"

[apps.wait]
name = "Wait"
kind = "file"
repo = "o/tool"
asset = 'tool$'
dest = "~/.local/bin/wait"
install_if_missing = true

[apps.never]
name = "Never"
kind = "file"
repo = "o/tool"
asset = 'tool$'
dest = "~/.local/bin/never"

[apps.self]
name = "Self"
kind = "command"
check = ["~/.local/bin/self", "--version"]
latest = "github:o/tool"
update = ["~/.local/bin/self", "up"]
`;

/** A type-2 AppImage's first bytes with the version it answers with and the update information it carries. */
const image = (v: string, info = "gh-releases-zsync|o|img|latest|img-*.AppImage.zsync") =>
	`\u007fELF\u0002\u0001\u0001\u0000AI\u0002\u0000\u0000\u0000\u0000\u0000\nVERSION=${v}\n${info}\u0000\n`;

/** What runs in place of a fake image, its path first: the version it holds, and its menu entry and icon when unpacked. */
const RUNTIME = `d=$1; shift
v=$(grep -ao 'VERSION=[0-9.]*' "$d" | cut -d= -f2)
if [ "$1" = --version ]; then echo "img $v"; exit 0; fi
[ "$1" = --appimage-extract ] || exit 1
mkdir -p squashfs-root
case img.desktop in $2) printf '[Desktop Entry]\\nName=Img\\nExec=AppRun %%%%U\\nIcon=img\\n' > squashfs-root/img.desktop;; esac
case img.svg in $2) echo '<svg/>' > squashfs-root/img.svg;; esac`;

const at = (path: string) => join(t.paths.home, path);

/** Writes a fake image under the temp home and gives its whole path. */
function putImage(path: string, text = image("1.0.0")): string {
	mkdirSync(dirname(at(path)), { recursive: true });
	writeFileSync(at(path), text, "latin1");

	return at(path);
}

function deps(): EngineDeps {
	writeFileSync(join(t.dir, "seed.toml"), MANIFEST);
	putImage("Applications/img-1.0.0.AppImage");
	script(at(".local/bin/tool"), 'echo "tool 1.0.0"');
	script(at(".local/bin/self"), 'echo "self 1.0.0"');
	const runtime = script(join(t.dir, "runtime.sh"), RUNTIME);
	const real = createRunner(t.paths.home, join(t.dir, "fake-tmp"), "/usr/bin:/bin");

	const release = (repo: string, names: Array<string>, tag = "v1.1.0") => ({
		tag_name: tag,
		html_url: `https://github.com/${repo}/releases/tag/${tag}`,
		published_at: "2026-11-09T00:00:00Z",
		body: "",
		prerelease: tag.includes("-"),
		assets: names.map((name) => ({ name, browser_download_url: `https://dl.test/${name}`, size: 100, digest: null })),
	});

	const fetch: FetchLike = async (url) => {
		fetched.push(url);

		if (url.endsWith("/repos/o/img/releases/latest")) {
			return Response.json(release("o/img", ships));
		}

		if (url.includes("/repos/o/img/releases?")) {
			return Response.json([release("o/img", shipsPre, "v1.2.0-rc1"), release("o/img", ships)]);
		}

		if (url.endsWith("/repos/o/other/releases/latest")) {
			return Response.json(release("o/other", ["img-1.1.0.AppImage"]));
		}

		return url.endsWith("/repos/o/tool/releases/latest")
			? Response.json(release("o/tool", ["tool"]))
			: new Response("{}", { status: 404 });
	};

	const rec = recordingRun(t.paths, (argv, opts) =>
		argv[0]?.endsWith(".AppImage")
			? real(["bash", runtime, ...argv], opts)
			: argv[0] === "gh"
				? { code: 1, stdout: "", stderr: "", timedOut: false }
				: ["flatpak", "snap", "apt-cache", "update-desktop-database"].includes(argv[0] ?? "")
					? { code: 127, stdout: "", stderr: "", timedOut: false }
					: undefined,
	);

	calls = rec.calls;

	return {
		paths: t.paths,
		seedManifest: join(t.dir, "seed.toml"),
		fetch,
		run: rec.run,
		now: () => new Date(),
		procRoot: join(t.dir, "proc"),
		retryMs: 1,
		pollMs: 10,
	};
}

const row = (e: ReturnType<typeof createEngine>, key: string): AppState | undefined =>
	e.snapshot().apps.find((a) => a.key === key);

const manifest = () => readFileSync(join(t.paths.config, "apps.toml"), "utf8");
const ran = (path: string) => calls.filter((c) => c.argv[0] === path);

test("an app seen here whose file is gone keeps a quiet row, at the check, at the next start and after a restart's check", async () => {
	const d = deps();
	const engine = createEngine(d);
	await engine.check();
	expect(row(engine, "tool")).toMatchObject({ status: "ready", installed: "1.0.0" });
	rmSync(at(".local/bin/tool"));
	await engine.check();
	const gone = { status: "missing", detail: "Not found at ~/.local/bin/tool.", installed: "1.0.0", latest: null };
	expect(row(engine, "tool")).toMatchObject(gone);
	expect(engine.readyKeys(false)).not.toContain("tool");
	expect(loadRows(t.paths).tool?.installed).toBe("1.0.0");

	const next = createEngine(d);
	expect(row(next, "tool")).toMatchObject(gone);
	await next.check();
	expect(row(next, "tool")).toMatchObject(gone);
});

test("a file gone since the last check reads as not found at the next start, before any check", async () => {
	const d = deps();
	await createEngine(d).check();
	rmSync(at(".local/bin/tool"));
	expect(row(createEngine(d), "tool")?.status).toBe("missing");
});

test("an app never seen installed here, and one added to be installed, get no such row", async () => {
	const engine = createEngine(deps());
	await engine.check();
	expect(row(engine, "never")).toBeUndefined();
	expect(row(engine, "wait")?.status).toBe("ready");
	// Without this computer's saved rows (a list brought from another one) the missing app stays out, as before.
	rmSync(at(".local/bin/tool"));
	rmSync(join(t.paths.cache, "rows.json"));
	const fresh = createEngine(deps0());
	await fresh.check();
	expect(row(fresh, "tool")).toBeUndefined();
});

test("an app Upkeep may install the first time is offered again when its file goes, never called missing", async () => {
	const d = deps();
	script(at(".local/bin/wait"), 'echo "wait 1.0.0"');
	await createEngine(d).check();
	rmSync(at(".local/bin/wait"));
	const next = createEngine(d);
	expect(row(next, "wait")?.status).not.toBe("missing");
	await next.check();
	expect(row(next, "wait")).toMatchObject({ status: "ready", installed: null });
});

/** deps() again, with tool's file left as the test has it. */
function deps0(): EngineDeps {
	const d = deps();
	rmSync(at(".local/bin/tool"), { force: true });

	return d;
}

test("the row clears itself when the file is back", async () => {
	const engine = createEngine(deps());
	await engine.check();
	renameSync(at(".local/bin/tool"), at("away"));
	await engine.check();
	expect(row(engine, "tool")?.status).toBe("missing");
	renameSync(at("away"), at(".local/bin/tool"));
	await engine.check(["tool"]);
	expect(row(engine, "tool")).toMatchObject({ status: "ready", installed: "1.0.0", latest: "1.1.0" });
	expect(row(engine, "tool")?.detail).toBeUndefined();
});

test("a missing folder has a sentence of its own", async () => {
	const engine = createEngine(deps());
	await engine.check();
	rmSync(at("Applications"), { recursive: true });
	await engine.check();
	expect(row(engine, "img")?.detail).toBe("The folder ~/Applications is not there. A drive may not be connected.");
});

test("a missing app counts as neither failing nor ready, and carries nothing that sends a notice", async () => {
	const engine = createEngine(deps());
	await engine.check();
	updateState(t.paths, (s) => {
		s.probation.tool = {
			at: new Date().toISOString(),
			from: "0.9.0",
			to: "1.0.0",
			restarts: {},
			failed: [],
			misses: 0,
			sign: "crash",
			crashes: 2,
		};
	});
	rmSync(at(".local/bin/tool"));
	await engine.check();
	expect(row(engine, "tool")?.status).toBe("missing");
	expect(row(engine, "tool")?.watch).toBeUndefined();
	const listed = ["img", "tool", "wait", "never", "self"].map((key) => ({ key }));
	// Counted as before it had a row: in the list, and not installed.
	expect(countsOf(engine.snapshot().apps, listed)).toMatchObject({ apps: 5, ready: 3, failing: 0, unchecked: 2 });
});

test("a command app whose tool is gone gets no such row, and its row leaves an open window", async () => {
	const engine = createEngine(deps());
	await engine.check();
	expect(row(engine, "self")).toBeDefined();
	const events: Array<EngineEvent> = [];
	engine.subscribe((e) => events.push(e));
	rmSync(at(".local/bin/self"));
	await engine.check();
	expect(row(engine, "self")).toBeUndefined();
	expect(events).toContainEqual({ type: "removed", key: "self" });
	// The check marked it checking first, so the last word on it is that it left.
	const last = events.findLast((e) => (e.type === "app" && e.app.key === "self") || e.type === "removed");
	expect(last?.type).toBe("removed");
});

test("Remove takes a missing app off the list for good", async () => {
	const engine = createEngine(deps());
	await engine.check();
	rmSync(at(".local/bin/tool"));
	await engine.check();
	expect(await engine.removeApp("tool")).toEqual({ ok: true });
	expect(manifest()).not.toContain("[apps.tool]");
	await engine.check();
	expect(row(engine, "tool")).toBeUndefined();
});

test("Add app on the renamed file offers the path, runs nothing, and the correction changes dest alone", async () => {
	const engine = createEngine(deps());
	await engine.check();
	await engine.setMenu("img", true);
	const moved = at("Apps/img-1.0.5.AppImage");
	mkdirSync(dirname(moved));
	renameSync(at("Applications/img-1.0.0.AppImage"), moved);
	await engine.check();
	const before = manifest();
	fetched = [];
	const r = await engine.suggest(moved);
	expect(r.suggestions).toHaveLength(1);
	expect(r.suggestions[0]).toMatchObject({
		spec: { key: "img", name: "Img", dest: "~/Apps/img-1.0.5.AppImage" },
		path: moved,
		moved: "~/Applications/img-1.0.0.AppImage",
		why: MESSAGES.movedHere("Img", "~/Applications/img-1.0.0.AppImage"),
	});
	expect(r.suggestions[0]?.problem).toBeUndefined();
	expect(ran(moved)).toEqual([]);
	// Only the release the table follows is asked for: no search by the file's name, no download.
	expect(new Set(fetched)).toEqual(new Set(["https://api.github.com/repos/o/img/releases/latest"]));
	expect(manifest()).toBe(before);

	expect(await engine.moveApp("img", moved)).toEqual({ ok: true });
	expect(manifest()).toBe(
		before.replace('"~/Applications/img-1.0.0.AppImage" # where', '"~/Apps/img-1.0.5.AppImage" # where'),
	);
	await engine.idle();
	expect(row(engine, "img")).toMatchObject({ status: "ready", installed: "1.0.0", dest: "~/Apps/img-1.0.5.AppImage" });
	// The menu entry Upkeep made starts the file where it is now.
	expect(loadState(t.paths).menu.img).toBeDefined();
	expect(readFileSync(join(appsDir(t.paths), "upkeep-img.desktop"), "utf8")).toContain(moved);
});

test("a file renamed past recognition is matched by the release its own source ships, still without running it", async () => {
	const engine = createEngine(deps());
	await engine.check();
	const moved = at("Applications/my-pictures.AppImage");
	renameSync(at("Applications/img-1.0.0.AppImage"), moved);
	const r = await engine.suggest(moved);
	const doubt = MESSAGES.sourceOfAnotherName("o/img");
	const why = `${MESSAGES.movedHere("Img", "~/Applications/img-1.0.0.AppImage")} ${doubt}`;
	// It may as well be another app that was packed with this one, so the offer says what to check.
	expect(r.suggestions[0]).toMatchObject({
		spec: { key: "img" },
		moved: "~/Applications/img-1.0.0.AppImage",
		confidence: "guess",
		doubt,
		why,
	});
	expect(ran(moved)).toEqual([]);
});

test("a file of another source, or one that names none, corrects nothing and is not run", async () => {
	const engine = createEngine(deps());
	await engine.check();
	rmSync(at("Applications/img-1.0.0.AppImage"));
	const before = manifest();
	const why = MESSAGES.movedOther("Img", "~/Applications/img-1.0.0.AppImage");

	for (const info of ["gh-releases-zsync|o|other|latest|img-*.AppImage.zsync", ""]) {
		const file = putImage("Downloads/img-1.0.5.AppImage", image("1.0.5", info));
		// oxlint-disable-next-line no-await-in-loop -- one file at the same path after the other
		const r = await engine.suggest(file);
		expect(r.suggestions[0]?.problem).toBe(why);
		expect(r.suggestions[0]?.moved).toBeUndefined();
		// Asked for directly, the engine looks at the file again and refuses all the same.
		// oxlint-disable-next-line no-await-in-loop -- see above
		expect(await engine.moveApp("img", file)).toEqual({ ok: false, detail: why });
		expect(ran(file)).toEqual([]);
	}

	expect(manifest()).toBe(before);
});

test("the correction is refused for an app not in the list, one whose file is there, a file another app has, and mid-run", async () => {
	const engine = createEngine(deps());
	await engine.check();
	const file = putImage("Apps/img-1.0.5.AppImage");
	expect(await engine.moveApp("nope", file)).toEqual({ ok: false, detail: MESSAGES.noAppInList("nope") });
	expect(await engine.moveApp("img", file)).toEqual({ ok: false, detail: MESSAGES.alreadyInList("Img") });
	// With its file in place, a second copy is told as before: in the list already.
	expect((await engine.suggest(file)).suggestions[0]?.problem).toBe("img is already in the list.");
	rmSync(at("Applications/img-1.0.0.AppImage"));
	writeFileSync(
		join(t.paths.config, "apps.toml"),
		`${manifest()}\n[apps.twin]\nname = "Twin"\nkind = "appimage"\nrepo = "o/img"\nasset = 'x'\ndest = "~/Apps/img-1.0.5.AppImage"\n`,
	);
	expect(await engine.moveApp("img", file)).toEqual({
		ok: false,
		detail: MESSAGES.destBelongsTo("~/Apps/img-1.0.5.AppImage", "Twin"),
	});
	expect((await engine.suggest(file)).suggestions[0]?.moved).toBeUndefined();
	void engine.install(["wait"]);
	expect(await engine.moveApp("img", file)).toEqual({ ok: false, detail: REASON_BUSY });
	await engine.idle();
	expect(existsSync(file)).toBe(true);
});

test("the command line's add says the path can be corrected and where, and leaves the list as it was", async () => {
	const d = deps();
	await createEngine(d).check();
	const moved = at("Applications/img-1.0.5.AppImage");
	renameSync(at("Applications/img-1.0.0.AppImage"), moved);
	const before = manifest();
	const why = MESSAGES.movedHere("Img", "~/Applications/img-1.0.0.AppImage");
	const out: Array<string> = [];
	expect(await main(["add", moved], d, (l) => out.push(l))).toBe(1);
	expect(out).toEqual([`${why} Give the file to Add app in the window to correct it.`]);
	const json: Array<string> = [];
	expect(await main(["add", moved, "--json"], d, (l) => json.push(l))).toBe(1);
	expect(JSON.parse(json[0] ?? "")).toMatchObject({
		added: [],
		problem: why,
		moved: "~/Applications/img-1.0.0.AppImage",
	});
	expect(manifest()).toBe(before);
	// By another name it is still told as the app's file, with what to check.
	const renamed = at("Applications/my-pictures.AppImage");
	renameSync(moved, renamed);
	out.length = 0;
	expect(await main(["add", renamed], d, (l) => out.push(l))).toBe(1);
	expect(out).toEqual([
		`${why} ${MESSAGES.sourceOfAnotherName("o/img")} Give the file to Add app in the window to correct it.`,
	]);
});

const IMG = "~/Applications/img-1.0.0.AppImage";
const NIGHTLY = "~/Applications/img-nightly-1.0.0.AppImage";
const NIGHTLY_INFO = "gh-releases-zsync|o|img|nightly|img-nightly-*.AppImage.zsync";

/** An engine that saw Img and Img Nightly, both from o/img, installed; asset is Nightly's file pattern. */
async function twoOfOneSource(asset: string, key = "img-nightly"): Promise<ReturnType<typeof createEngine>> {
	const d = deps();
	putImage("Applications/img-nightly-1.0.0.AppImage", image("1.0.0", NIGHTLY_INFO));
	mkdirSync(t.paths.config, { recursive: true });
	writeFileSync(
		join(t.paths.config, "apps.toml"),
		`${MANIFEST}\n[apps.${key}]\nname = "Img Nightly"\nkind = "appimage"\nrepo = "o/img"\nasset = '${asset}'\ndest = "${NIGHTLY}"\n`,
	);
	const engine = createEngine(d);
	await engine.check();

	return engine;
}

/** What Add app says of a file, after the direct correction of each app to it was refused and nothing was started. */
async function refusedFor(engine: ReturnType<typeof createEngine>, file: string, keys: Array<string>): Promise<string> {
	const before = manifest();
	const { suggestions } = await engine.suggest(file);
	expect(suggestions).toHaveLength(1);
	expect(suggestions[0]?.moved).toBeUndefined();

	for (const key of keys) {
		// oxlint-disable-next-line no-await-in-loop -- one correction after the other, on one list
		expect(await engine.moveApp(key, file)).toMatchObject({ ok: false });
	}

	expect(ran(file)).toEqual([]);
	expect(manifest()).toBe(before);

	return suggestions[0]?.problem ?? "";
}

test("a second copy of Stable is never offered as the path of a missing Nightly of the same source", async () => {
	const engine = await twoOfOneSource(String.raw`\.AppImage$`);
	rmSync(at("Applications/img-nightly-1.0.0.AppImage"));
	const second = putImage("Downloads/img-1.0.5.AppImage");
	// Nightly's pattern fits anything, so the file could be either.
	expect(await refusedFor(engine, second, ["img-nightly", "img"])).toBe(MESSAGES.movedUnclear("Img, Img Nightly"));
	writeFileSync(join(t.paths.config, "apps.toml"), manifest().replace(String.raw`'\.AppImage$'`, "'^img-nightly-.*'"));
	await engine.check();
	expect(await refusedFor(engine, second, ["img-nightly", "img"])).toBe(MESSAGES.alreadyInList("Img"));
});

test("with Stable and Nightly both gone, a renamed file is offered as neither, and both are named", async () => {
	const engine = await twoOfOneSource("^img-nightly-.*");
	rmSync(at("Applications/img-1.0.0.AppImage"));
	const renamed = at("Applications/nightly thing.AppImage");
	renameSync(at("Applications/img-nightly-1.0.0.AppImage"), renamed);
	expect(await refusedFor(engine, renamed, ["img", "img-nightly"])).toBe(MESSAGES.movedUnclear("Img, Img Nightly"));
	// The key alone would say Img; the word nightly says otherwise.
	const named = putImage("Applications/img-2.0.0-nightly.AppImage", image("2.0.0", NIGHTLY_INFO));
	expect(await refusedFor(engine, named, ["img", "img-nightly"])).toBe(MESSAGES.movedUnclear("Img, Img Nightly"));
});

test("a broad pattern does not make Nightly's file Stable's, whichever key Nightly has", async () => {
	const engine = await twoOfOneSource("^img-.*", "beta");
	writeFileSync(join(t.paths.config, "apps.toml"), manifest().replace(String.raw`^img-.*\.AppImage$`, "^img-.*"));
	rmSync(at("Applications/img-1.0.0.AppImage"));
	await engine.check();
	const file = putImage("Downloads/img-nightly-1.0.5.AppImage", image("1.0.5", NIGHTLY_INFO));
	expect(await refusedFor(engine, file, ["img", "beta"])).toBe(MESSAGES.movedUnclear("Img, Img Nightly"));
});

test("a renamed file that says which of two apps it is corrects that one", async () => {
	const engine = await twoOfOneSource("^img-nightly-.*");
	ships = ["img-1.1.0.AppImage", "img-nightly-1.1.0.AppImage"];
	rmSync(at("Applications/img-1.0.0.AppImage"));
	rmSync(at("Applications/img-nightly-1.0.0.AppImage"));
	const info = "gh-releases-zsync|o|img|latest|img-nightly-*.AppImage.zsync";
	const moved = putImage("Apps/img-nightly-1.0.0.AppImage", image("1.0.0", info));
	await engine.check();
	expect((await engine.suggest(moved)).suggestions[0]).toMatchObject({ spec: { key: "img-nightly" }, moved: NIGHTLY });
	expect(await engine.moveApp("img", moved)).toMatchObject({ ok: false });
	expect(await engine.moveApp("img-nightly", moved)).toEqual({ ok: true });
	await engine.idle();
	expect(row(engine, "img-nightly")).toMatchObject({ installed: "1.0.0", dest: "~/Apps/img-nightly-1.0.0.AppImage" });
	expect(row(engine, "img")).toMatchObject({ status: "missing", dest: IMG });
});

test("the file of an app in the list is told as that app's, and nothing is said of the missing one", async () => {
	const engine = await twoOfOneSource("^img-nightly-.*");
	rmSync(at("Applications/img-1.0.0.AppImage"));
	const own = at("Applications/img-nightly-1.0.0.AppImage");
	calls.length = 0;
	expect(await refusedFor(engine, own, ["img"])).toBe(MESSAGES.alreadyInList("Img Nightly"));
});

test("a file of the missing app's source that fits neither its key nor its pattern is not started, and names it", async () => {
	const engine = createEngine(deps());
	await engine.check();
	rmSync(at("Applications/img-1.0.0.AppImage"));
	writeFileSync(join(t.paths.config, "apps.toml"), manifest().replace(String.raw`^img-.*\.AppImage$`, "^picture-.*"));
	await engine.check();
	const file = putImage("Downloads/viewer-1.0.5.AppImage");
	expect(await refusedFor(engine, file, ["img"])).toBe(MESSAGES.movedUnclear("Img"));
});

test("an app the command line saw after the window opened is remembered when its file goes", async () => {
	const d = deps();
	const seen = at(".local/bin/tool");
	const window = createEngine(d);
	await createEngine(d).check();
	rmSync(seen);
	await window.check();
	expect(row(window, "tool")).toMatchObject({ status: "missing", installed: "1.0.0" });
	await window.check();
	expect(loadRows(t.paths).tool?.installed).toBe("1.0.0");
	expect(row(createEngine(d), "tool")?.status).toBe("missing");
});

test("Remove forgets the app was seen, so its table put back by hand gets no row", async () => {
	const d = deps();
	const engine = createEngine(d);
	await engine.check();
	rmSync(at(".local/bin/tool"));
	await engine.check();
	const before = manifest();
	expect(await engine.removeApp("tool")).toEqual({ ok: true });
	expect(loadRows(t.paths).tool).toBeUndefined();
	writeFileSync(join(t.paths.config, "apps.toml"), before);
	const next = createEngine(d);
	expect(row(next, "tool")).toBeUndefined();
	await next.check();
	expect(row(next, "tool")).toBeUndefined();
});

test("a check that breaks off leaves a missing app missing, held or not", async () => {
	let breaks = 0;
	const d = deps();
	const procRoot = d.procRoot;

	// The process list is read once the rows show checking and before any app is looked at.
	const engine = createEngine({
		...d,
		get procRoot() {
			if (breaks > 0) {
				breaks -= 1;
				throw new Error("no process list");
			}

			return procRoot;
		},
	});

	await engine.check();
	engine.setHold("tool", true);
	rmSync(at(".local/bin/tool"));
	await engine.check();
	expect(row(engine, "tool")).toMatchObject({ status: "missing", latest: null });
	breaks = 1;
	await engine.check();
	expect(breaks).toBe(0);
	expect(row(engine, "tool")).toMatchObject({ status: "missing", detail: MESSAGES.missingFile("~/.local/bin/tool") });
});

test("after a correction, Restore puts the old version at the app's new path and nothing at the old one", async () => {
	const engine = createEngine(deps());
	await engine.check();
	const old = at("Applications/img-1.0.0.AppImage");
	const spec = { key: "img", sudo: false };
	await takeBackup(t.paths, spec, "0.9.0", [putImage("Applications/img-1.0.0.AppImage", image("0.9.0"))]);
	putImage("Applications/img-1.0.0.AppImage");
	const moved = at("Apps/img-1.0.5.AppImage");
	mkdirSync(dirname(moved));
	renameSync(old, moved);
	await engine.check();
	expect(await engine.moveApp("img", moved)).toEqual({ ok: true });
	await engine.idle();
	expect(await engine.restore("img", "0.9.0")).toEqual({ ok: true });
	expect(readFileSync(moved, "latin1")).toContain("VERSION=0.9.0");
	expect(existsSync(old)).toBe(false);
	expect(row(engine, "img")?.installed).toBe("0.9.0");
	// The copy it took first undoes it, at the new path too.
	expect(await engine.restore("img", "1.0.0")).toEqual({ ok: true });
	expect(readFileSync(moved, "latin1")).toContain("VERSION=1.0.0");
	expect(existsSync(old)).toBe(false);
});

test("a correction cut off before the list is written starts the file where it is, and is offered again", async () => {
	const d = deps();
	const engine = createEngine(d);
	await engine.check();
	await engine.setMenu("img", true);
	const moved = at("Apps/img-1.0.5.AppImage");
	mkdirSync(dirname(moved));
	renameSync(at("Applications/img-1.0.0.AppImage"), moved);
	await engine.check();
	const before = manifest();
	const entry = () => readFileSync(join(appsDir(t.paths), "upkeep-img.desktop"), "utf8");
	chmodSync(t.paths.config, 0o500);

	try {
		expect(await engine.moveApp("img", moved)).toEqual({ ok: false, detail: MESSAGES.couldNotWriteAppsToml("Img") });
	} finally {
		chmodSync(t.paths.config, 0o700);
	}

	expect(manifest()).toBe(before);
	expect(entry()).toContain(moved);
	const next = createEngine(d);
	expect(row(next, "img")?.status).toBe("missing");
	expect((await next.suggest(moved)).suggestions[0]?.moved).toBe(IMG);
	expect(await next.moveApp("img", moved)).toEqual({ ok: true });
	await next.idle();
	expect(row(next, "img")?.dest).toBe("~/Apps/img-1.0.5.AppImage");
	expect(entry()).toContain(moved);
});

test("behind a linked dest, Restore and the rollback of a broken update write the real file", async () => {
	const d = deps();
	const link = at("Applications/img-1.0.0.AppImage");
	const real = putImage("Store/img.AppImage", image("0.9.0"));
	rmSync(link);
	symlinkSync("../Store/img.AppImage", link);

	const engine = createEngine({
		...d,
		// The new version downloads whole and does not start.
		fetch: async (url, init) =>
			url.startsWith("https://dl.test/") ? new Response("x".repeat(100)) : d.fetch(url, init),
	});

	await engine.check();
	await takeBackup(t.paths, { key: "img" }, "0.9.0", [real]);
	putImage("Store/img.AppImage");
	await engine.check();

	const holds = (v: string) => {
		expect(readFileSync(real, "latin1")).toContain(`VERSION=${v}`);
		expect(readlinkSync(link)).toBe("../Store/img.AppImage");
	};

	await engine.install(["img"]);
	await engine.idle();
	expect(engine.snapshot().run.results).toMatchObject([
		{ key: "img", result: "rolled_back", detail: "Would not start after the update. Restored 1.0.0." },
	]);
	holds("1.0.0");
	expect(await engine.restore("img", "0.9.0")).toEqual({ ok: true });
	holds("0.9.0");
});

test("a folder that cannot be read says nothing is gone: the row stays as it was, at the check and at the next start", async () => {
	const d = deps();
	const engine = createEngine(d);
	await engine.check();
	const before = row(engine, "img");
	expect(before).toMatchObject({ status: "ready", installed: "1.0.0", latest: "1.1.0" });
	const second = putImage("Downloads/img-1.0.5.AppImage");
	chmodSync(at("Applications"), 0o000);

	try {
		await engine.check();
		expect(row(engine, "img")).toEqual(before);
		const next = createEngine(d);
		expect(row(next, "img")).toMatchObject({ status: "ready", installed: "1.0.0" });
		await next.check();
		expect(row(next, "img")).toMatchObject({ status: "ready", installed: "1.0.0" });
		expect((await next.suggest(second)).suggestions[0]?.moved).toBeUndefined();
		expect(await next.moveApp("img", second)).toMatchObject({ ok: false });
	} finally {
		chmodSync(at("Applications"), 0o700);
	}
});

test("a file where the app's folder was means the app is gone", async () => {
	const engine = createEngine(deps());
	await engine.check();
	rmSync(at("Applications"), { recursive: true });
	writeFileSync(at("Applications"), "");
	await engine.check();
	expect(row(engine, "img")?.status).toBe("missing");
});

test("a check that starts while a correction is written does not leave the row at the old path", async () => {
	const d = deps();
	let slow: Promise<void> | null = null;

	const engine = createEngine({
		...d,
		fetch: async (url, init) => {
			await slow;

			return d.fetch(url, init);
		},
	});

	await engine.check();
	await engine.setMenu("img", true);
	const moved = at("Apps/img-1.0.5.AppImage");
	mkdirSync(dirname(moved));
	renameSync(at("Applications/img-1.0.0.AppImage"), moved);
	await engine.check();
	const going = engine.moveApp("img", moved);
	let open = () => undefined as void;
	// The first unpacking for the menu entry comes after the correction's last look at a check under way.

	while (!calls.some((c) => c.argv[0] === moved && c.argv[1] === "--appimage-extract")) {
		// oxlint-disable-next-line no-await-in-loop -- polls until the correction is that far
		await Bun.sleep(1);
	}

	slow = new Promise((resolve) => {
		open = resolve;
	});
	void engine.check();
	expect(await going).toEqual({ ok: true });
	open();
	await engine.idle();
	await Bun.sleep(5);
	await engine.idle();
	expect(row(engine, "img")).toMatchObject({ status: "ready", installed: "1.0.0", dest: "~/Apps/img-1.0.5.AppImage" });
});

/** An engine that saw Img installed with this file pattern, its file gone since. */
async function goneWith(asset: string): Promise<ReturnType<typeof createEngine>> {
	const d = deps();
	mkdirSync(t.paths.config, { recursive: true });
	writeFileSync(
		join(t.paths.config, "apps.toml"),
		// A function, since a string's $' would be read as "what follows the match".
		MANIFEST.replace(String.raw`'^img-.*\.AppImage$'`, () => `'${asset}'`),
	);
	const engine = createEngine(d);
	await engine.check();
	rmSync(at("Applications/img-1.0.0.AppImage"));

	return engine;
}

const LOOSE = [
	String.raw`\.AppImage$`,
	String.raw`^img-.*\.AppImage$`,
	String.raw`^img-[\d.]+\.AppImage$`,
	String.raw`x86_64\.AppImage$`,
];

test.each(LOOSE)(
	"another app of the same source, not in the list, is never offered as the missing one: %s",
	async (asset) => {
		const engine = await goneWith(asset);

		const siblings = [
			["img-nightly-1.0.5.AppImage", "latest", "img-nightly-*.AppImage.zsync"],
			// The name the table's own file has says nothing.
			["img-1.0.0.AppImage", "latest", "viewer-*x86_64.AppImage.zsync"],
			// The same file name, from another channel.
			["img-1.0.5.AppImage", "nightly", "img-*.AppImage.zsync"],
			["img-1.0.5.AppImage", "latest-pre", "img-*.AppImage.zsync"],
			// A pattern that names no app, and none at all.
			["img-1.0.5.AppImage", "latest", "*.AppImage.zsync"],
			["img-1.0.5.AppImage", "latest", "*x86_64.AppImage.zsync"],
			["img-1.0.5.AppImage", "latest", "x86_64-*.AppImage.zsync"],
			["img-1.0.5.AppImage", "latest", ""],
		];

		for (const files of [["img-1.1.0.AppImage"], ["img-1.1.0-x86_64.AppImage"]]) {
			ships = files;

			for (const [name, tag, glob] of siblings) {
				const file = putImage(`Downloads/${name}`, image("1.0.5", `gh-releases-zsync|o|img|${tag}|${glob}`));
				// oxlint-disable-next-line no-await-in-loop -- one file at a time, on one list
				expect(await refusedFor(engine, file, ["img"])).toBe(MESSAGES.movedUnclear("Img"));
			}
		}
	},
);

test("a release with two apps the file or the table could mean offers nothing; a build for another processor is no second app", async () => {
	const engine = await goneWith(String.raw`^img-.*\.AppImage$`);
	const file = putImage("Downloads/img-1.0.5.AppImage");
	ships = ["img-1.1.0.AppImage", "img-nightly-1.1.0.AppImage"];
	expect(await refusedFor(engine, file, ["img"])).toBe(MESSAGES.movedUnclear("Img"));
	ships = ["img-1.1.0-x86_64.AppImage", "img-1.1.0-aarch64.AppImage", "img-1.1.0-x86_64.AppImage.zsync"];
	expect((await engine.suggest(file)).suggestions[0]?.moved).toBe(IMG);
});

test("a file that names a release by its tag is the app's only when the table follows that release", async () => {
	const engine = await goneWith(String.raw`^img-.*\.AppImage$`);

	const named = (tag: string) =>
		putImage("Downloads/a.AppImage", image("1.0.5", `gh-releases-zsync|o|img|${tag}|img-*.AppImage.zsync`));

	expect((await engine.suggest(named("v1.1.0"))).suggestions[0]?.moved).toBe(IMG);
	expect(await refusedFor(engine, named("v1.0.5"), ["img"])).toBe(MESSAGES.movedUnclear("Img"));
});

test("an app on pre-releases, by its table or by the person's switch, takes a file of that channel and no stable one", async () => {
	const engine = await goneWith(String.raw`^img-.*\.AppImage$`);
	const stable = putImage("Downloads/stable.AppImage");

	const pre = putImage(
		"Downloads/pre.AppImage",
		image("1.2.0", "gh-releases-zsync|o|img|latest-pre|img-*.AppImage.zsync"),
	);

	expect(await refusedFor(engine, pre, ["img"])).toBe(MESSAGES.movedUnclear("Img"));
	updateState(t.paths, (s) => {
		s.prerelease.img = true;
	});
	expect(await refusedFor(engine, stable, ["img"])).toBe(MESSAGES.movedUnclear("Img"));
	expect((await engine.suggest(pre)).suggestions[0]?.moved).toBe(IMG);
	// The offer is the table as it is: the switch is not written into it.
	expect((await engine.suggest(pre)).suggestions[0]?.spec.prerelease).toBeUndefined();
});

test("without the release to compare with, nothing is offered and the reason is the failed lookup", async () => {
	const d = deps();
	let down = false;

	const engine = createEngine({
		...d,
		fetch: async (url, init) => {
			if (down) {
				throw new Error("no network");
			}

			return d.fetch(url, init);
		},
	});

	await engine.check();
	const moved = at("Applications/img-1.0.5.AppImage");
	renameSync(at("Applications/img-1.0.0.AppImage"), moved);
	down = true;
	expect(await refusedFor(engine, moved, ["img"])).toContain("no network");
});

test("a missing app says nothing of the network: with every other app cut off, the check still ends as offline", async () => {
	const d = deps();
	let down = false;

	const engine = createEngine({
		...d,
		fetch: async (url, init) => {
			if (down) {
				throw new Error("no network");
			}

			return d.fetch(url, init);
		},
	});

	await engine.check();
	expect(engine.offline()).toBe(false);
	rmSync(at(".local/bin/tool"));
	down = true;
	await engine.check();
	expect(row(engine, "tool")?.status).toBe("missing");
	expect(engine.offline()).toBe(true);
});

test("an app whose file is gone is not watched: its probation is neither read nor ended until the file is back", async () => {
	const engine = createEngine(deps());
	await engine.check();
	updateState(t.paths, (s) => {
		s.probation.tool = { at: "2026-01-01T00:00:00Z", from: "0.9.0", to: "1.0.0", restarts: {}, failed: [], misses: 0 };
	});
	renameSync(at(".local/bin/tool"), at("away"));
	calls.length = 0;
	await engine.check();
	expect(calls.filter((c) => c.argv.includes("journalctl"))).toEqual([]);
	expect(loadState(t.paths).probation.tool).toBeDefined();
	renameSync(at("away"), at(".local/bin/tool"));
	await engine.check();
	expect(loadState(t.paths).probation.tool).toBeUndefined();
});

test("a missing app put back from its restore point reads as installed, and its newer version is offered", async () => {
	const engine = createEngine(deps());
	await engine.check();
	const file = at("Applications/img-1.0.0.AppImage");
	await takeBackup(t.paths, { key: "img", sudo: false }, "1.0.0", [file]);
	rmSync(file);
	await engine.check();
	expect(row(engine, "img")?.status).toBe("missing");
	expect(await engine.restore("img", "1.0.0")).toEqual({ ok: true });
	expect(row(engine, "img")?.detail).toBeUndefined();
	await Bun.sleep(1);
	await engine.idle();
	expect(row(engine, "img")).toMatchObject({ installed: "1.0.0", latest: "1.1.0" });
	expect(row(engine, "img")?.detail).toBeUndefined();
});

test("Scan offers no correction and names no missing app: only a file the person gives does", async () => {
	const engine = createEngine(deps());
	await engine.check();
	// One that carries no source and has the app's name, and one that carries the app's source.
	const files = [putImage("Applications/img-2.0.0.AppImage", image("2.0.0", "")), at("Applications/pictures.AppImage")];
	renameSync(at("Applications/img-1.0.0.AppImage"), files[1] ?? "");

	for (const f of files) {
		chmodSync(f, 0o755);
	}

	await engine.check();
	const found = (await engine.scan()).suggestions.filter((s) => files.includes(s.path ?? ""));
	expect(found.map((s) => s.path)).toEqual(files);

	for (const s of found) {
		expect(s.moved).toBeUndefined();
		expect(s.problem ?? "").not.toContain("Img");
		expect(ran(s.path ?? "")).toEqual([]);
	}
});

test("a correction asked for while a check is under way ends with the row at the new path", async () => {
	const d = deps();
	let slow: Promise<void> | null = null;

	const engine = createEngine({
		...d,
		fetch: async (url, init) => {
			await (url.includes("/o/tool/") ? slow : null);

			return d.fetch(url, init);
		},
	});

	await engine.check();
	const moved = at("Apps/img-1.0.5.AppImage");
	mkdirSync(dirname(moved));
	renameSync(at("Applications/img-1.0.0.AppImage"), moved);
	let open = () => undefined as void;
	slow = new Promise((resolve) => {
		open = resolve;
	});
	void engine.check();
	const going = engine.moveApp("img", moved);
	await Bun.sleep(20);
	open();
	expect(await going).toEqual({ ok: true });
	await engine.idle();
	expect(row(engine, "img")).toMatchObject({ status: "ready", installed: "1.0.0", dest: "~/Apps/img-1.0.5.AppImage" });
	expect(loadRows(t.paths).img?.installed).toBe("1.0.0");
});

test("a point that is only a link is refused once dest is the real file, by the card or by hand, and the file stays", async () => {
	const d = deps();
	const link = at("Applications/img-1.0.0.AppImage");
	const real = putImage("Store/img.AppImage");
	rmSync(link);
	symlinkSync("../Store/img.AppImage", link);
	const engine = createEngine(d);
	await engine.check();

	for (const version of ["0.9.0", "1.0.0"]) {
		// oxlint-disable-next-line no-await-in-loop -- two points of one app
		await takeBackup(t.paths, { key: "img" }, version, [link]);
	}

	rmSync(link);
	await engine.check();
	expect(await engine.moveApp("img", real)).toEqual({ ok: true });
	await engine.idle();
	const before = readFileSync(real, "latin1");
	const why = MESSAGES.savedElsewhere("~/Applications/img-1.0.0.AppImage", "~/Store/img.AppImage");

	for (const version of ["0.9.0", "1.0.0"]) {
		// oxlint-disable-next-line no-await-in-loop -- one restore after the other
		expect(await engine.restore("img", version)).toEqual({ ok: false, detail: why });
		expect(readFileSync(real, "latin1")).toBe(before);
		expect(existsSync(link)).toBe(false);
	}

	// Refused before anything was written: no copy taken, no unfinished restore left to tell of.
	expect(listBackups(t.paths, "img").map((b) => b.version)).toEqual(expect.arrayContaining(["0.9.0", "1.0.0"]));
	expect(existsSync(join(t.paths.state, "inflight.json"))).toBe(false);
});

test("a new place that is a link, or in a folder that is one, is not offered and moveApp refuses it", async () => {
	const engine = createEngine(deps());
	await engine.check();
	mkdirSync(at("Apps"));
	const real = at("Apps/img-1.0.5.AppImage");
	renameSync(at("Applications/img-1.0.0.AppImage"), real);
	await engine.check();
	symlinkSync(real, at("img.AppImage"));
	symlinkSync(at("Apps"), at("Linked"));

	for (const path of ["img.AppImage", "Linked/img-1.0.5.AppImage"]) {
		// oxlint-disable-next-line no-await-in-loop -- one file at a time, on one list
		expect(await refusedFor(engine, at(path), ["img"])).toBe(MESSAGES.movedLink("Img", `~/${path}`));
		// oxlint-disable-next-line no-await-in-loop -- as above
		expect(await engine.moveApp("img", at(path))).toEqual({
			ok: false,
			detail: MESSAGES.movedLink("Img", `~/${path}`),
		});
	}

	expect((await engine.suggest(real)).suggestions[0]?.moved).toBe(IMG);
});

test("an automatic run leaves out an app whose folder cannot be read; a press by hand still says why", async () => {
	const engine = createEngine(deps());
	await engine.check();
	engine.setAuto("img", true);
	chmodSync(at("Applications"), 0o000);

	try {
		await engine.check();
		expect(row(engine, "img")?.status).toBe("ready");
		expect(await engine.installAuto()).toEqual({ started: false, reason: "Nothing to install." });
		expect(await engine.install(["img"])).toEqual({ started: true });
		await engine.idle();
		expect(engine.snapshot().run.results).toMatchObject([{ key: "img", result: "failed" }]);
	} finally {
		chmodSync(at("Applications"), 0o700);
	}
});

test("a restore of several programs that was cut off is put back where it was cut, also when dest was edited since", async () => {
	const d = deps();
	const bins = ["pair", "helper"].map((n) => at(`.local/bin/${n}`));

	for (const b of bins) {
		script(b, 'echo "pair 1.0.0"');
	}

	const list = (dest: string) => {
		mkdirSync(t.paths.config, { recursive: true });
		writeFileSync(
			join(t.paths.config, "apps.toml"),
			`[apps.pair]\nname = "Pair"\nkind = "archive"\nrepo = "o/tool"\nasset = 'tool$'\nbins = ["pair", "helper"]\ndest = "${dest}"\n`,
		);
	};

	list("~/.local/bin/pair");
	await takeBackup(t.paths, { key: "pair" }, "1.0.0", bins);
	script(bins[1] ?? "", 'echo "pair 2.0.0"');
	writeInflight(t.paths, { key: "pair", dest: bins[0] ?? "", backupVersion: "1.0.0", files: bins });
	list("~/elsewhere/pair");
	const engine = createEngine(d);
	expect(await engine.recover(true)).toMatchObject([{ key: "pair", ok: true }]);
	expect(readFileSync(bins[1] ?? "", "utf8")).toContain("pair 1.0.0");
	expect(existsSync(at("elsewhere"))).toBe(false);
});

/** Puts Img at another dest in the list, as a person edits it by hand. */
function editDest(dest: string): void {
	writeFileSync(join(t.paths.config, "apps.toml"), MANIFEST.replace("~/Applications/img-1.0.0.AppImage", dest));
}

test("an archive whose dest is the person's own script gets its program back, and the script is never written", async () => {
	const d = deps();
	const own = '#!/bin/sh\nexec "$(dirname "$0")/foo-bin" "$@"\n';
	const program = at("bin/foo-bin");
	script(program, 'echo "foo 1.0.0"');
	writeFileSync(at("bin/foo"), own, { mode: 0o755 });
	writeFileSync(
		join(t.dir, "seed.toml"),
		`[apps.foo]\nname = "Foo"\nkind = "archive"\nrepo = "o/foo"\nasset = '^foo\\.tar\\.gz$'\nbins = ["foo-bin"]\ndest = "~/bin/foo"\n`,
	);
	let body = "";

	const fetch: FetchLike = async (url) => {
		mkdirSync(join(t.dir, "ship"), { recursive: true });
		script(join(t.dir, "ship/foo-bin"), body);
		const tar = new Uint8Array(Bun.spawnSync(["tar", "-cz", "-C", join(t.dir, "ship"), "foo-bin"]).stdout);

		if (url.endsWith("/repos/o/foo/releases/latest")) {
			return Response.json({
				tag_name: "v1.1.0",
				html_url: "https://github.com/o/foo/releases/tag/v1.1.0",
				published_at: "2026-11-09T00:00:00Z",
				body: "",
				prerelease: false,
				assets: [
					{ name: "foo.tar.gz", browser_download_url: "https://dl.test/foo.tar.gz", size: tar.length, digest: null },
				],
			});
		}

		return url.startsWith("https://dl.test/") ? new Response(tar) : new Response("{}", { status: 404 });
	};

	const engine = createEngine({ ...d, fetch });

	const update = async (ships: string) => {
		body = ships;
		await engine.check();
		await engine.install(["foo"]);
		await engine.idle();

		return engine.snapshot().run.results;
	};

	const holds = (v: string) => {
		expect(readFileSync(program, "utf8")).toContain(`foo ${v}`);
		expect(readFileSync(at("bin/foo"), "utf8")).toBe(own);
	};

	expect(await update("exit 1")).toMatchObject([
		{ key: "foo", result: "rolled_back", detail: "Would not start after the update. Restored 1.0.0." },
	]);
	holds("1.0.0");
	expect(await update('echo "foo 1.1.0"')).toMatchObject([{ key: "foo", result: "updated" }]);
	holds("1.1.0");
	expect(await engine.restore("foo", "1.0.0")).toEqual({ ok: true });
	holds("1.0.0");
	expect(await engine.restore("foo", "1.1.0")).toEqual({ ok: true });
	holds("1.1.0");
});

test("Restore at a changed path never writes over a file it keeps no copy of", async () => {
	const engine = createEngine(deps());
	await engine.check();
	await takeBackup(t.paths, { key: "img" }, "0.9.0", [putImage("Applications/img-1.0.0.AppImage", image("0.9.0"))]);
	const mine = putImage("Apps/mine", "my notes");
	const patched = putImage("Apps/patched.AppImage", `${image("0.9.0")}patched`);
	const points = listBackups(t.paths, "img");

	for (const [path, dest] of [
		[mine, "~/Apps/mine"],
		[patched, "~/Apps/patched.AppImage"],
	] as const) {
		const before = readFileSync(path, "latin1");
		editDest(dest);
		// oxlint-disable-next-line no-await-in-loop -- one dest at a time in one list
		await engine.check();
		// oxlint-disable-next-line no-await-in-loop -- as above
		expect(await engine.restore("img", "0.9.0")).toEqual({ ok: false, detail: MESSAGES.noCopyOf(dest) });
		expect(readFileSync(path, "latin1")).toBe(before);
		expect(listBackups(t.paths, "img")).toEqual(points);
		expect(existsSync(join(t.paths.state, "inflight.json"))).toBe(false);
	}

	// As the sentence says: with that file out of the way, the version goes there.
	rmSync(patched);
	expect(await engine.restore("img", "0.9.0")).toEqual({ ok: true });
	expect(readFileSync(patched, "latin1")).toBe(image("0.9.0"));
});

test("Restore answers with the reason when the new path goes through a file or a folder that cannot be read", async () => {
	const engine = createEngine(deps());
	await engine.check();
	await takeBackup(t.paths, { key: "img" }, "0.9.0", [at("Applications/img-1.0.0.AppImage")]);
	putImage("notes", "my notes");
	mkdirSync(at("shut/in"), { recursive: true });
	chmodSync(at("shut"), 0o000);

	try {
		for (const [dest, why] of [
			["~/notes/img", "ENOTDIR"],
			["~/shut/in/img", "EACCES"],
		] as const) {
			editDest(dest);
			// oxlint-disable-next-line no-await-in-loop -- one dest at a time in one list
			await engine.check();
			// oxlint-disable-next-line no-await-in-loop -- as above
			expect(await engine.restore("img", "0.9.0")).toEqual({ ok: false, detail: expect.stringContaining(why) });
		}
	} finally {
		chmodSync(at("shut"), 0o700);
	}

	expect(readFileSync(at("notes"), "latin1")).toBe("my notes");
	expect(existsSync(join(t.paths.state, "inflight.json"))).toBe(false);
});
