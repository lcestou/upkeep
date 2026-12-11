import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AppSpec } from "../shared/types";
import { appIcon, forgetIcon, iconKey } from "./icons";
import type { Paths } from "./paths";
import { ok, recordingRun, tempHome } from "./testkit";

let t: ReturnType<typeof tempHome>;
let p: Paths;

/** Each fake AppImage's payload, by its path: name to bytes. */
let images: Map<string, Record<string, string | Buffer>>;

beforeEach(() => {
	t = tempHome("icons");
	// The system folders are temp folders too: nothing under /usr is read.
	p = { ...t.paths, dataDirs: [join(t.dir, "sys1"), join(t.dir, "sys2")] };
	images = new Map();
});

afterEach(() => t.cleanup());

const PNG = Buffer.concat([Buffer.from("\u0089PNG\r\n\u001a\n", "latin1"), Buffer.alloc(32, 7)]);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>';
const pngUrl = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`;
const svgUrl = (s: string) => `data:image/svg+xml;base64,${Buffer.from(s).toString("base64")}`;

/** A PNG told apart from PNG by its last byte, so a test sees which file was served. */
const png = (mark: number) => Buffer.concat([PNG, Buffer.from([mark])]);

/** The first bytes of a type-2 AppImage: the ELF magic, then AI\x02 at byte 8. */
const MAGIC = "\u007fELF\u0002\u0001\u0001\u0000AI\u0002\u0000\u0000\u0000\u0000\u0000";

const dataHome = () => dirname(p.data);

/** Writes a file, its folders included. */
function put(file: string, body: string | Buffer): string {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, body);

	return file;
}

/** A menu entry in an applications folder. */
const entry = (folder: string, id: string, exec: string, icon: string, extra = "") =>
	put(
		join(folder, "applications", id),
		`[Desktop Entry]\nType=Application\nName=X\nExec=${exec}\nIcon=${icon}\n${extra}`,
	);

/** An installed program file at dest. */
const installed = (dest: string) => put(dest, "#!/bin/sh\n");

const spec = (key: string, over: Partial<AppSpec> = {}): AppSpec => ({ key, name: key, kind: "file", ...over });

/**
 * A runner that answers a fake AppImage's --appimage-extract in JS (top-level names only, `*` as a glob) into
 * cwd/squashfs-root, and refuses everything else, so no program ever starts.
 */
function runner() {
	return recordingRun(t.paths, (argv, opts) => {
		const payload = images.get(argv[0] ?? "");

		if (!payload || argv[1] !== "--appimage-extract" || !opts.cwd) {
			return { code: 127, stdout: "", stderr: "", timedOut: false };
		}

		const glob = new RegExp(`^${(argv[2] ?? "").replaceAll(".", String.raw`\.`).replaceAll("*", ".*")}$`);

		for (const [name, body] of Object.entries(payload)) {
			if (glob.test(name)) {
				put(join(opts.cwd, "squashfs-root", name), body);
			}
		}

		return ok();
	});
}

/** A fake type-2 AppImage at dest whose extraction gives payload. */
function image(dest: string, payload: Record<string, string | Buffer>): string {
	put(dest, Buffer.from(MAGIC, "latin1"));
	images.set(dest, payload);

	return dest;
}

const ask = (s: AppSpec, dest: string | null, run = runner().run) => appIcon(s, dest, { paths: p, run });

test("an entry whose absolute Exec is dest gives its hicolor icon", async () => {
	const dest = installed(join(p.home, "Apps/zen"));
	entry(dataHome(), "zen.desktop", `${dest} %u`, "zen-browser");
	put(join(dataHome(), "icons/hicolor/48x48/apps/zen-browser.png"), png(1));
	expect(await ask(spec("zen"), dest)).toBe(pngUrl(png(1)));
});

test("a bare Exec equal to dest's base name matches with no PATH lookup, and a pixmap serves", async () => {
	const dest = installed(join(p.home, ".local/bin/ghostty"));
	entry(p.dataDirs[0] ?? "", "com.mitchellh.ghostty.desktop", "ghostty", "ghostty");
	put(join(p.dataDirs[1] ?? "", "pixmaps/ghostty.svg"), SVG);
	expect(await ask(spec("ghostty"), dest)).toBe(svgUrl(SVG));
});

test("env with variables before the program matches, and a bin's own name matches too", async () => {
	const dest = installed(join(p.home, "opt/cursor/cursor"));
	entry(dataHome(), "cursor.desktop", `env FOO=1 ${dest} %U`, "cursor");
	put(join(dataHome(), "icons/hicolor/scalable/apps/cursor.svg"), SVG);
	expect(await ask(spec("cursor"), dest)).toBe(svgUrl(SVG));

	const tool = installed(join(p.home, "bin/tool"));
	entry(p.dataDirs[0] ?? "", "helper.desktop", "tool-helper %F", "helper");
	put(join(p.dataDirs[0] ?? "", "icons/hicolor/32x32/apps/helper.png"), png(2));
	expect(await ask(spec("tool", { bins: ["dist/tool-helper", "dist/x-*-linux"] }), tool)).toBe(pngUrl(png(2)));
});

test("a launcher that passes arguments of its own is never the app: godot --path is refused", async () => {
	const dest = installed(join(p.home, ".local/bin/godot"));
	entry(dataHome(), "crypto-creatures.desktop", "godot --path /x", "crypto-creatures");
	put(join(dataHome(), "icons/hicolor/48x48/apps/crypto-creatures.png"), png(3));
	expect(await ask(spec("godot"), dest)).toBeNull();
});

test("a person's Hidden copy of an ID hides the system entry of the same ID", async () => {
	const dest = installed(join(p.home, "bin/app"));
	entry(dataHome(), "app.desktop", dest, "app", "Hidden=true\n");
	entry(p.dataDirs[0] ?? "", "app.desktop", dest, "app");
	put(join(p.dataDirs[0] ?? "", "icons/hicolor/48x48/apps/app.png"), png(4));
	expect(await ask(spec("app"), dest)).toBeNull();
});

test("sizes go 48 before 256, and a file over 64 KB is refused for the next one", async () => {
	const dest = installed(join(p.home, "bin/app"));
	entry(dataHome(), "app.desktop", dest, "app");
	const icons = join(dataHome(), "icons/hicolor");
	put(join(icons, "256x256/apps/app.png"), png(5));
	put(join(icons, "48x48/apps/app.png"), png(6));
	put(join(icons, "scalable/apps/app.svg"), Buffer.concat([Buffer.from(SVG), Buffer.alloc(65 * 1024, 32)]));
	expect(await ask(spec("app"), dest)).toBe(pngUrl(png(6)));
});

test("an SVG named .png is served as SVG, through a link, and a file of another type is not served", async () => {
	const dest = installed(join(p.home, "bin/app"));
	entry(dataHome(), "app.desktop", dest, "/elsewhere-not-there");
	const real = put(join(t.dir, "art/real.png"), SVG);
	const link = join(t.dir, "art/link.png");
	symlinkSync(real, link);
	const override = spec("app", { icon: link });
	expect(await ask(override, dest)).toBe(svgUrl(SVG));

	const gif = put(join(t.dir, "art/a.gif"), "GIF89a");
	expect(await ask(spec("app2", { icon: gif }), null)).toBeNull();
});

test("the override as a ~ path and as a theme name wins over the menu entry", async () => {
	const dest = installed(join(p.home, "bin/app"));
	entry(dataHome(), "app.desktop", dest, "app");
	put(join(dataHome(), "icons/hicolor/48x48/apps/app.png"), png(7));
	put(join(p.home, "art/mine.png"), png(8));
	expect(await ask(spec("a", { icon: "~/art/mine.png" }), dest)).toBe(pngUrl(png(8)));

	put(join(p.home, ".icons/hicolor/64x64/apps/other.png"), png(9));
	expect(await ask(spec("b", { icon: "other" }), dest)).toBe(pngUrl(png(9)));

	// An override that finds nothing falls through to the menu entry.
	expect(await ask(spec("c", { icon: "missing-name" }), dest)).toBe(pngUrl(png(7)));
	// Neither an override nor a dest: nothing is read or cached.
	expect(await ask(spec("d"), null)).toBeNull();
	expect(existsSync(join(p.cache, "icons/d.json"))).toBe(false);
});

test("a key that is not a safe file name gets null and no cache file", async () => {
	const dest = installed(join(p.home, "bin/app"));
	expect(await ask(spec("../x"), dest)).toBeNull();
	expect(existsSync(join(p.cache, "icons"))).toBe(false);
});

test("a cached none is looked at again when an applications folder's mtime moves", async () => {
	const dest = installed(join(p.home, "bin/app"));
	const apps = join(p.dataDirs[1] ?? "", "applications");
	mkdirSync(apps, { recursive: true });
	expect(await ask(spec("app"), dest)).toBeNull();
	expect(JSON.parse(readFileSync(join(p.cache, "icons/app.json"), "utf8"))).toMatchObject({ dataUrl: null });

	entry(p.dataDirs[1] ?? "", "app.desktop", dest, "app");
	put(join(p.dataDirs[1] ?? "", "pixmaps/app.png"), png(10));
	utimesSync(apps, new Date(), new Date(Date.now() + 5000));
	expect(await ask(spec("app"), dest)).toBe(pngUrl(png(10)));
});

test("a cache file whose stamp still holds is the answer, with no lookup", async () => {
	const dest = installed(join(p.home, "bin/app"));
	entry(dataHome(), "app.desktop", dest, "app");
	put(join(dataHome(), "icons/hicolor/48x48/apps/app.png"), png(11));
	expect(await ask(spec("app"), dest)).toBe(pngUrl(png(11)));

	const file = join(p.cache, "icons/app.json");
	const cached = readFileSync(file, "utf8");
	writeFileSync(file, cached.replace(pngUrl(png(11)), svgUrl("<svg id='c'/>")));
	expect(await ask(spec("app"), dest)).toBe(svgUrl("<svg id='c'/>"));

	// A cache file edited into something else is a miss, looked up again.
	writeFileSync(file, cached.replace(pngUrl(png(11)), "javascript:x"));
	expect(await ask(spec("app"), dest)).toBe(pngUrl(png(11)));
});

test("an AppImage with no menu entry gives its own icon once; the second ask runs nothing", async () => {
	const dest = image(join(p.home, "Apps/lrcget.AppImage"), {
		"lrcget.desktop": "[Desktop Entry]\nExec=AppRun\nIcon=lrcget\n",
		"lrcget.png": png(12),
		".DirIcon": png(13),
	});

	const r = runner();
	expect(await ask(spec("lrcget", { kind: "appimage" }), dest, r.run)).toBe(pngUrl(png(12)));
	expect(r.calls.map((c) => c.argv)).toEqual([
		[dest, "--appimage-extract", "*.desktop"],
		[dest, "--appimage-extract", "lrcget.*"],
	]);
	// The temp folder is gone.
	expect(readdirSync(p.cache).filter((n) => n.startsWith("menu-"))).toEqual([]);

	const again = runner();
	expect(await ask(spec("lrcget", { kind: "appimage" }), dest, again.run)).toBe(pngUrl(png(12)));
	expect(again.calls).toEqual([]);
});

test("an AppImage whose extraction gives nothing is not cached as having no icon, so the next ask tries again", async () => {
	const dest = image(join(p.home, "Apps/slow.AppImage"), {});
	expect(await ask(spec("slow", { kind: "appimage" }), dest)).toBeNull();
	expect(existsSync(join(p.cache, "icons", "slow.json"))).toBe(false);

	images.set(dest, { "slow.desktop": "[Desktop Entry]\nExec=AppRun\nIcon=slow\n", "slow.png": png(14) });
	expect(await ask(spec("slow", { kind: "appimage" }), dest)).toBe(pngUrl(png(14)));
});

test("an AppImage whose icon extraction ran out of time is not cached as having no icon", async () => {
	const dest = image(join(p.home, "Apps/late.AppImage"), {
		"late.desktop": "[Desktop Entry]\nExec=AppRun\nIcon=late\n",
		"late.png": png(15),
	});

	const slow = recordingRun(t.paths, (argv, opts) =>
		argv[2] === "*.desktop" ? runner().run(argv, opts) : { code: 0, stdout: "", stderr: "", timedOut: true },
	);

	expect(await ask(spec("late", { kind: "appimage" }), dest, slow.run)).toBeNull();
	expect(existsSync(join(p.cache, "icons", "late.json"))).toBe(false);
	expect(await ask(spec("late", { kind: "appimage" }), dest)).toBe(pngUrl(png(15)));
});

test("a file that is not a type-2 AppImage is never run, and two asks at once share one lookup", async () => {
	const plain = installed(join(p.home, "bin/plain"));
	const r = runner();
	expect(await ask(spec("plain"), plain, r.run)).toBeNull();
	expect(r.calls).toEqual([]);

	const dest = image(join(p.home, "Apps/b.AppImage"), {
		"b.desktop": "[Desktop Entry]\nExec=AppRun\n",
		".DirIcon": SVG,
	});

	const both = runner();

	const [one, two] = await Promise.all([
		ask(spec("b", { kind: "appimage" }), dest, both.run),
		ask(spec("b", { kind: "appimage" }), dest, both.run),
	]);

	expect(one).toBe(svgUrl(SVG));
	expect(two).toBe(svgUrl(SVG));
	expect(both.calls.map((c) => c.argv.slice(1))).toEqual([
		["--appimage-extract", "*.desktop"],
		["--appimage-extract", ".DirIcon"],
	]);
});

test("iconKey is null with neither an override nor a dest, and changes with the override, the dest and the version", () => {
	expect(iconKey({}, "1.0")).toBeNull();
	expect(iconKey({ icon: "", dest: "" }, null)).toBeNull();
	const base = iconKey({ dest: "~/bin/a" }, "1.0");
	expect(base).toBe("|~/bin/a|1.0");
	expect(iconKey({ icon: "a" }, null)).toBe("a||");
	expect(
		new Set([
			base,
			iconKey({ dest: "~/bin/a" }, "1.1"),
			iconKey({ dest: "~/bin/b" }, "1.0"),
			iconKey({ icon: "x", dest: "~/bin/a" }, "1.0"),
		]).size,
	).toBe(4);
});

test("forgetIcon deletes the key's cache file, and a key that is not a safe name deletes nothing", () => {
	const file = put(join(p.cache, "icons", "a.json"), "{}");
	const outside = put(join(p.cache, "b.json"), "{}");
	forgetIcon("../b", p);
	forgetIcon("missing", p);
	expect(existsSync(outside)).toBe(true);
	forgetIcon("a", p);
	expect(existsSync(file)).toBe(false);
});
