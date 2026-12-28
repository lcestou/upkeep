import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cutTable, ensureManifest, loadCatalogue, loadManifest, parseManifest, tomlTable, withDest } from "./manifest";
import { paths } from "./paths";

const SEED = join(import.meta.dir, "../../manifest/apps.toml");
const CATALOGUE = join(import.meta.dir, "../../catalogue");
const EXAMPLES = join(import.meta.dir, "../../manifest/examples.toml");
let dir = "";

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "upkeep-manifest-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

test("every catalogue asset pattern compiles, and rtk and rustdesk are anchored", () => {
	const { apps } = loadCatalogue(CATALOGUE);

	for (const a of apps) {
		if (a.asset) {
			expect(() => new RegExp(a.asset ?? "")).not.toThrow();
		}
	}

	const asset = (key: string) => apps.find((a) => a.key === key)?.asset;
	expect(asset("rtk")).toBe(String.raw`^rtk-oss-x86_64-unknown-linux-musl\.tar\.gz$`);
	expect(asset("rustdesk")).toBe(String.raw`^rustdesk-[0-9.]+-x86_64\.deb$`);
	expect(apps.find((a) => a.key === "lrcget")?.meta_path).toBe("usr/share/metainfo/lrcget.metainfo.xml");
});

test("the list a new person starts with is empty, and loads with no error; a mistyped header is an error", () => {
	expect(loadManifest(SEED)).toEqual({ apps: [], errors: [] });
	const typo = join(dir, "typo.toml");
	writeFileSync(typo, '[app.fd]\nname = "fd"\n');
	expect(loadManifest(typo)).toEqual({ apps: [], errors: [`${typo}: no [apps.<key>] tables`] });
});

test("the source-build examples load with no errors", () => {
	const { apps, errors } = loadManifest(EXAMPLES);
	expect(errors).toEqual([]);
	expect(apps.map((a) => [a.key, a.kind])).toEqual([
		["whisper", "source"],
		["llama", "source"],
		["comfyui", "source"],
		["dsh", "source"],
		["strata", "source"],
	]);
});

test("the catalogue loads 3165 apps, one per file, none of them installing without asking", () => {
	const { apps, errors } = loadCatalogue(CATALOGUE);
	expect(errors).toEqual([]);
	expect(apps.length).toBe(3165);
	const counts: Record<string, number> = {};

	for (const a of apps) {
		counts[a.kind] = (counts[a.kind] ?? 0) + 1;
	}

	expect(counts).toEqual({ appimage: 1769, archive: 1129, file: 258, deb: 2, source: 2, command: 5 });
	expect(apps.filter((a) => a.auto)).toEqual([]);
	const fd = apps.find((a) => a.key === "fd");
	expect(fd).toEqual({
		key: "fd",
		name: "fd",
		kind: "archive",
		repo: "sharkdp/fd",
		asset: String.raw`x86_64-unknown-linux-gnu\.tar\.gz$`,
		asset_aarch64: String.raw`aarch64-unknown-linux-gnu\.tar\.gz$`,
		dest: "~/.local/bin/fd",
		bins: ["fd"],
	});
});

test("an invalid table is left out and reported, the rest load", () => {
	const file = join(dir, "apps.toml");
	writeFileSync(
		file,
		[
			"[apps.good]",
			'name = "Good"',
			'kind = "file"',
			'repo = "a/b"',
			'asset = "x$"',
			'dest = "~/x"',
			"[apps.noasset]",
			'name = "No asset"',
			'kind = "appimage"',
			'repo = "a/b"',
			'dest = "~/y"',
			"[apps.nobins]",
			'name = "No bins"',
			'kind = "archive"',
			'repo = "a/b"',
			'asset = "x"',
			'dest = "~/z"',
			"[apps.cmd]",
			'name = "Cmd"',
			'kind = "command"',
			'check = ["x", "--version"]',
			'latest = "npm:x"',
			"[apps.leg]",
			'name = "Leg"',
			'kind = "legacy"',
			"[apps.cc]",
			'name = "Plugins"',
			'kind = "claude-plugins"',
			"[apps.man]",
			'name = "Man"',
			'kind = "manual"',
			'check = ["man", "--version"]',
			'latest = "npm:man"',
		].join("\n"),
	);
	const { apps, errors } = loadManifest(file);
	expect(apps.map((a) => a.key)).toEqual(["good", "cc"]);
	expect(errors).toEqual([
		"noasset: asset is required for kind appimage",
		"nobins: bins is required for kind archive",
		"cmd: update is required for kind command",
		"leg: kind is not one of appimage, archive, file, deb, rpm, source, command, claude-plugins, manual",
		"man: run is required for kind manual",
	]);
});

test("a dest with a .. part is refused: it could read as under home and resolve anywhere", () => {
	const file = join(dir, "apps.toml");

	const table = (key: string, dest: string) =>
		[`[apps.${key}]`, 'name = "X"', 'kind = "file"', 'repo = "a/b"', 'asset = "x"', `dest = "${dest}"`].join("\n");

	writeFileSync(
		file,
		[table("up", "~/../../../usr/bin/x"), table("mid", "~/bin/../x"), table("dots", "~/bin/x..y")].join("\n"),
	);
	const { apps, errors } = loadManifest(file);
	expect(errors).toEqual(["up: dest may not contain a .. part", "mid: dest may not contain a .. part"]);
	expect(apps.map((a) => a.key)).toEqual(["dots"]);
});

test("a config file with a .. part is refused, like dest", () => {
	const file = join(dir, "apps.toml");
	writeFileSync(
		file,
		[
			"[apps.s]",
			'name = "S"',
			'kind = "source"',
			'repo = "a/b"',
			'check = ["s", "--version"]',
			'build = ["make"]',
			'config = [{ file = "~/.s/../../.bashrc", key = "k", value = "v" }]',
		].join("\n"),
	);
	expect(loadManifest(file).errors).toEqual(["s: a config file may not contain a .. part"]);
});

test("relaunch needs dest, and an AppImage's needs process too; restart is a list", () => {
	const file = join(dir, "apps.toml");
	writeFileSync(
		file,
		[
			"[apps.nodest]",
			'name = "No dest"',
			'kind = "command"',
			'check = ["x", "--version"]',
			'latest = "npm:x"',
			'update = ["x", "up"]',
			"relaunch = true",
			"[apps.noproc]",
			'name = "No proc"',
			'kind = "appimage"',
			'repo = "a/b"',
			'asset = "x"',
			'dest = "~/x.AppImage"',
			"relaunch = true",
			"[apps.svc]",
			'name = "Svc"',
			'kind = "deb"',
			'repo = "a/b"',
			'asset = "x"',
			'dest = "/usr/bin/svc"',
			'restart = ["systemctl", "restart", "svc"]',
			"[apps.zen]",
			'name = "Zen"',
			'kind = "appimage"',
			'repo = "a/b"',
			'asset = "x"',
			'dest = "~/zen.AppImage"',
			'process = "zen"',
			"relaunch = true",
			"[apps.py]",
			'name = "Py"',
			'kind = "file"',
			'repo = "a/b"',
			'asset = "x"',
			'dest = "~/py"',
			'process = "python3"',
			"relaunch = true",
		].join("\n"),
	);
	const { apps, errors } = loadManifest(file);
	expect(errors).toEqual([
		"nodest: relaunch needs dest",
		"noproc: relaunch needs process",
		"py: relaunch would close every python3 process; give process the app's own name",
	]);
	expect(apps.map((a) => [a.key, a.restart ?? a.relaunch])).toEqual([
		["svc", ["systemctl", "restart", "svc"]],
		["zen", true],
	]);
});

test("an AppImage needs repo, or a latest that carries its download", () => {
	const file = join(dir, "apps.toml");
	writeFileSync(
		file,
		[
			"[apps.none]",
			'name = "None"',
			'kind = "appimage"',
			'asset = "x"',
			'dest = "~/n.AppImage"',
			"[apps.cursor]",
			'name = "Cursor"',
			'kind = "appimage"',
			'latest = "json:https://api.test/x"',
			'asset = "x"',
			'dest = "~/c.AppImage"',
		].join("\n"),
	);
	writeFileSync(
		file,
		`${readFileSync(file, "utf8")}\n[apps.src]\nname = "Src"\nkind = "source"\nlatest = "json:https://api.test/y"\nbuild = ["make"]\n` +
			// An archive takes its download from a json: answer too (VS Code's update feed).
			'[apps.code]\nname = "Code"\nkind = "archive"\nlatest = "json:https://api.test/z"\nasset = "x"\ndest = "~/c"\nbins = ["code"]\n' +
			// A package's restore point is the older package fetched by its tag, which a feed cannot give.
			'[apps.pkg]\nname = "Pkg"\nkind = "deb"\nlatest = "json:https://api.test/p"\nasset = "x"\ndest = "/usr/bin/p"\nsudo = true\n' +
			// A field gives only a version: right for an app that updates itself, never for one Upkeep downloads.
			'[apps.tool]\nname = "Tool"\nkind = "command"\nlatest = "json:https://api.test/v#skills"\ncheck = ["t", "-v"]\nupdate = ["t", "up"]\n' +
			'[apps.img]\nname = "Img"\nkind = "appimage"\nlatest = "json:https://api.test/i#version"\nasset = "x"\ndest = "~/i.AppImage"\n' +
			'[apps.deb2]\nname = "Deb2"\nkind = "deb"\nlatest = "json:https://api.test/d#version"\nasset = "x"\ndest = "/usr/bin/d"\nsudo = true\n' +
			'[apps.odd]\nname = "Odd"\nkind = "command"\nlatest = "json:https://api.test/v#a b"\ncheck = ["t", "-v"]\nupdate = ["t", "up"]\n',
	);
	const { apps, errors } = loadManifest(file);

	const kinds =
		"a json: latest names a download for kinds appimage, archive and file, and a version field (json:<url>#<field>) for kinds command, manual and source";

	expect(errors).toEqual([
		"none: repo or latest is required for kind appimage",
		`src: ${kinds}`,
		`pkg: ${kinds}`,
		`img: ${kinds}`,
		`deb2: ${kinds}`,
		`odd: ${kinds}`,
	]);
	expect(apps.map((a) => a.key)).toEqual(["cursor", "code", "tool"]);
});

test("versionless is for Claude Code's plugins only, and the plugins row always is", () => {
	const file = join(dir, "apps.toml");
	writeFileSync(
		file,
		[
			"[apps.man]",
			'name = "Man"',
			'kind = "manual"',
			'check = ["man", "--version"]',
			'latest = "npm:man"',
			'run = "man-up"',
			"versionless = true",
			"[apps.cc]",
			'name = "Claude Code plugins"',
			'kind = "claude-plugins"',
		].join("\n"),
	);
	const { apps, errors } = loadManifest(file);
	expect(errors).toEqual(["man: versionless is only for kind claude-plugins"]);
	expect(apps).toEqual([{ key: "cc", name: "Claude Code plugins", kind: "claude-plugins", versionless: true }]);
});

test("a latest whose source the check cannot read is refused at load", () => {
	const file = join(dir, "apps.toml");
	writeFileSync(
		file,
		[
			"[apps.x]",
			'name = "X"',
			'kind = "command"',
			'check = ["x", "--version"]',
			'latest = "gitlab:o/x"',
			'update = ["x", "up"]',
		].join("\n"),
	);
	expect(loadManifest(file).errors).toEqual([
		"x: latest must start with npm:, pypi:, github:, npm-tags:, json:, crates:, text:, links: or zsync:",
	]);
	// A zsync: address gives no older file, so it is for an AppImage only, and over https.
	writeFileSync(file, readFileSync(file, "utf8").replace("gitlab:o/x", "zsync:https://dl.example.com/x.zsync"));
	expect(loadManifest(file).errors).toEqual(["x: a zsync: latest is only for kind appimage, with an https address"]);
	writeFileSync(
		file,
		[
			"[apps.x]",
			'name = "X"',
			'kind = "appimage"',
			'latest = "zsync:http://dl.example.com/x.zsync"',
			'asset = "x"',
			'dest = "~/x.AppImage"',
		].join("\n"),
	);
	expect(loadManifest(file).errors).toEqual(["x: a zsync: latest is only for kind appimage, with an https address"]);
	writeFileSync(file, readFileSync(file, "utf8").replace("zsync:http:", "zsync:https:"));
	expect(loadManifest(file).errors).toEqual([]);
	writeFileSync(
		file,
		[
			"[apps.x]",
			'name = "X"',
			'kind = "command"',
			'check = ["x", "--version"]',
			'latest = "gitlab:o/x"',
			'update = ["x", "up"]',
		].join("\n"),
	);
	writeFileSync(file, readFileSync(file, "utf8").replace("gitlab:o/x", "text:https://downloads.example.com/x/latest"));
	const loaded = loadManifest(file);
	expect(loaded.errors).toEqual([]);
	expect(loaded.apps[0]?.latest).toBe("text:https://downloads.example.com/x/latest");
});

test("a file that is not TOML is one error and no apps", () => {
	const file = join(dir, "apps.toml");
	writeFileSync(file, "[apps.x\nname = ");
	const { apps, errors } = loadManifest(file);
	expect(apps).toEqual([]);
	expect(errors.length).toBe(1);
});

test("ensureManifest copies the seed once and never overwrites", () => {
	const p = paths({ HOME: dir, XDG_CONFIG_HOME: join(dir, "c") });
	const target = ensureManifest(p, SEED);
	expect(target).toBe(join(dir, "c/upkeep/apps.toml"));
	expect(readFileSync(target, "utf8")).toBe(readFileSync(SEED, "utf8"));
	writeFileSync(target, "# mine\n");
	ensureManifest(p, SEED);
	expect(readFileSync(target, "utf8")).toBe("# mine\n");
});

test("cutting a table removes exactly that table from a file with comments and three tables", () => {
	const text = `# My apps
# keep this header

[apps.a]
name = "A" # inline
kind = "file"

# b is the one going
[apps.b]
name = "B"
kind = "file"
# b's own note

[apps.c]
name = "C"
kind = "file"
`;

	expect(cutTable(text, "b")).toBe(`# My apps
# keep this header

[apps.a]
name = "A" # inline
kind = "file"

# b is the one going
[apps.c]
name = "C"
kind = "file"
`);
	expect(cutTable(text, "c")).toBe(`# My apps
# keep this header

[apps.a]
name = "A" # inline
kind = "file"

# b is the one going
[apps.b]
name = "B"
kind = "file"
# b's own note
`);
	expect(cutTable(text, "a")).toBe(`# My apps
# keep this header

# b is the one going
[apps.b]
name = "B"
kind = "file"
# b's own note

[apps.c]
name = "C"
kind = "file"
`);
	expect(cutTable(text, "zz")).toBeNull();
	// The last table, with no blank line before it, still leaves a file that ends in one newline.
	expect(cutTable('[apps.a]\nname = "A"\n[apps.b]\nname = "B"\n\n', "b")).toBe('[apps.a]\nname = "A"\n');
});

test("cutting a table takes that table and no other, however the file was written by hand", () => {
	const next = '[apps.b]\nname = "B"\n';
	const script = "[apps.a]\nupdate = '''\nif true; then\n[ -f x ] && echo hi\nfi\n'''\n\n";
	expect(cutTable(script + next, "a")).toBe(next);
	expect(cutTable(next + script, "b")).toBe(script);
	expect(cutTable(`[apps.a]\nname = "A"\n  ${next}`, "a")).toBe(`  ${next}`);
	// A table that does not read ends at the next header.
	expect(cutTable(`[apps.a]\nname = \n${next}`, "a")).toBe(next);

	for (const h of ["[apps.a] # mine", '[apps."a"]', "[ apps.a ]", "  [apps.a]"]) {
		expect(cutTable(`${h}\nname = "A"\n${next}`, "a")).toBe(next);
	}
});

test("a key with a dot in quotes is an app of its own, not part of the app named before the dot", () => {
	const node = '[apps.node]\nname = "Node"\n';
	const js = '[apps."node.js"]\nname = "Node.js"\n';
	expect(cutTable(node + js, "node")).toBe(js);
	expect(cutTable(js + node, "node.js")).toBe(node);
	expect(cutTable(`${node}[[apps."node".serve]]\nname = "x"\n${js}`, "node")).toBe(js);
	expect(cutTable((node + js).replaceAll("\n", "\r\n"), "node")).toBe(js.replaceAll("\n", "\r\n"));
});

test("a written table holds only the spec's fields and parses back to the same spec", () => {
	const spec = {
		key: "x",
		name: 'Tab\t"q" \\',
		kind: "archive" as const,
		repo: "o/x",
		asset: String.raw`^x-.*\.tar\.gz$`,
		dest: "~/.local/bin/x",
		bins: ["x", 'a"b'],
		sudo: false,
		install_if_missing: true,
	};

	writeFileSync(join(dir, "m.toml"), tomlTable(spec));
	expect(loadManifest(join(dir, "m.toml")).apps).toEqual([spec]);
	expect(tomlTable({ key: "y", name: "Y", kind: "file", asset: "it's" })).toBe(`[apps.y]
name = "Y"
kind = "file"
asset = "it's"
`);
});

test("cutting an app takes its own sub-tables with it and leaves the next app whole", () => {
	const text = `[apps.a]
name = "A"
kind = "source"

[[apps.a.serve]]
name = "a-web"

[[apps.a.serve.test]]
name = "answers"

[apps.b]
name = "B"
kind = "file"
`;

	expect(cutTable(text, "a")).toBe(`[apps.b]
name = "B"
kind = "file"
`);
	expect(cutTable(text, "b")).toBe(`[apps.a]
name = "A"
kind = "source"

[[apps.a.serve]]
name = "a-web"

[[apps.a.serve.test]]
name = "answers"
`);
});

test("an installed catalogue reads its packed tables, and a file of its own beside the pack wins", () => {
	writeFileSync(
		join(dir, "catalogue.toml"),
		'[apps.zed]\nname = "Zed"\nkind = "file"\nrepo = "a/b"\nasset = "x$"\ndest = "~/z"\n\n[apps.bat]\nname = "bat"\nkind = "file"\nrepo = "a/b"\nasset = "x$"\ndest = "~/b"\n',
	);
	writeFileSync(
		join(dir, "bat.toml"),
		'[apps.bat]\nname = "bat, tested again"\nkind = "file"\nrepo = "a/b"\nasset = "x$"\ndest = "~/b"\n',
	);
	const { apps, errors } = loadCatalogue(dir);
	expect(errors).toEqual([]);
	expect(apps.map((a) => [a.key, a.name])).toEqual([
		["bat", "bat, tested again"],
		["zed", "Zed"],
	]);
});

test("a catalogue file must hold one table named like the file; a broken one is reported and left out", () => {
	writeFileSync(
		join(dir, "good.toml"),
		'[apps.good]\nname = "Good"\nkind = "file"\nrepo = "a/b"\nasset = "x$"\ndest = "~/x"\n',
	);
	writeFileSync(
		join(dir, "wrong.toml"),
		'[apps.other]\nname = "Other"\nkind = "file"\nrepo = "a/b"\nasset = "x$"\ndest = "~/y"\n',
	);
	writeFileSync(join(dir, "notes.txt"), "not a table");
	const { apps, errors } = loadCatalogue(dir);
	expect(apps.map((a) => a.key)).toEqual(["good"]);
	expect(errors).toEqual(["catalogue/wrong.toml: must hold exactly one table, [apps.wrong]"]);
	expect(loadCatalogue(join(dir, "missing"))).toEqual({ apps: [], errors: [] });
});

test("an rpm table loads with repo, asset and dest, and is refused without an asset as a deb is", () => {
	const file = join(dir, "apps.toml");

	const row = (key: string, kind: string, asset: boolean) =>
		[
			`[apps.${key}]`,
			`name = "${key}"`,
			`kind = "${kind}"`,
			'repo = "a/b"',
			...(asset ? ['asset = "x"'] : []),
			`dest = "/usr/bin/${key}"`,
		].join("\n");

	writeFileSync(file, [row("good", "rpm", true), row("bad", "rpm", false), row("old", "deb", false)].join("\n"));
	const { apps, errors } = loadManifest(file);
	expect(apps.map((a) => a.key)).toEqual(["good"]);
	expect(errors).toEqual(["bad: asset is required for kind rpm", "old: asset is required for kind deb"]);
});

/** The one table's spec, or the one refusal, of an [apps.x] table holding these lines. */
function one(...lines: Array<string>) {
	const r = parseManifest(["[apps.x]", 'name = "X"', ...lines].join("\n"), "apps.toml");

	return r.errors[0] ?? r.apps[0];
}

test("repo forms: GitHub's owner/name, a known host, a self-hosted forge that names its forge; anything else is refused", () => {
	const file = ['kind = "file"', 'asset = "x"', 'dest = "~/x"'];
	expect(one(...file, 'repo = "sharkdp/fd"')).toMatchObject({ repo: "sharkdp/fd" });
	expect(one(...file, 'repo = "gitlab.com/group/sub/project"')).toMatchObject({ repo: "gitlab.com/group/sub/project" });
	expect(one(...file, 'repo = "codeberg.org/forgejo/forgejo"')).toMatchObject({ repo: "codeberg.org/forgejo/forgejo" });
	const own = one(...file, 'repo = "git.example.org/me/tool"', 'forge = "gitea"');
	expect(own).toMatchObject({ repo: "git.example.org/me/tool", forge: "gitea" });

	// Written back, the forge stays beside its repo.
	if (typeof own === "string" || own === undefined) {
		throw new Error(String(own));
	}

	expect(tomlTable(own)).toContain('repo = "git.example.org/me/tool"\nforge = "gitea"\n');
	expect(one(...file, 'repo = "git.example.org/me/tool"')).toBe(
		"x: forge must say gitlab or gitea for a repo on git.example.org",
	);
	expect(one(...file, 'repo = "git.example.org/me/tool"', 'forge = "github"')).toBe("x: forge must be gitlab or gitea");
	expect(one(...file, 'repo = "gitlab.com/g/p"', 'forge = "gitlab"')).toBe(
		"x: forge is only for a repo on a host other than github.com, gitlab.com or codeberg.org",
	);
	expect(one(...file, 'repo = "o/r"', 'forge = "gitea"')).toBe(
		"x: forge is only for a repo on a host other than github.com, gitlab.com or codeberg.org",
	);

	const form =
		"x: repo must be owner/name on GitHub, or host/owner/name such as gitlab.com/group/name or codeberg.org/owner/name";

	for (const bad of ["a/b/c", "gitlab.com/one", "codeberg.org/a/b/c", "o/../r", "https://github.com/o/r"]) {
		expect(one(...file, `repo = "${bad}"`)).toBe(form);
	}

	expect(one(...file)).toBe("x: repo, or a links: or json: latest, is required for kind file");
});

test("a links: latest is an https page with an asset pattern, on a kind that installs a release file", () => {
	expect(
		one(
			'kind = "archive"',
			String.raw`asset = '^hello-.*\.tar\.gz$'`,
			'dest = "~/.local/bin/hello"',
			'bins = ["hello"]',
			'latest = "links:https://ftp.gnu.org/gnu/hello/"',
		),
	).toMatchObject({ kind: "archive", latest: "links:https://ftp.gnu.org/gnu/hello/" });
	expect(one('kind = "appimage"', 'dest = "~/x"', 'asset = "x"', 'latest = "links:http://example.org/"')).toBe(
		"x: a links: latest needs an https page and an asset pattern",
	);
	expect(one('kind = "command"', 'check = ["x"]', 'update = ["x"]', 'latest = "links:https://example.org/"')).toBe(
		"x: a links: latest is only for kinds appimage, archive, file, deb and rpm",
	);
});

test("a commit compare needs a GitHub repo", () => {
	const src = ['kind = "source"', 'build = ["make"]', 'dest = "~/x"', 'commit = ["git", "rev-parse", "HEAD"]'];
	expect(one(...src, 'repo = "tmux/tmux"')).toMatchObject({ repo: "tmux/tmux" });
	expect(one(...src, 'repo = "gitlab.com/g/p"')).toBe("x: commit needs a GitHub repo");
});

test("a GitHub repo written with its host is kept as owner/name, the form every GitHub call builds its path from", () => {
	expect(one('kind = "file"', 'asset = "x"', 'dest = "~/x"', 'repo = "github.com/sharkdp/fd"')).toMatchObject({
		repo: "sharkdp/fd",
	});
});

test("asset_aarch64: either pattern satisfies a release kind, each must compile, and it is written back as a literal", () => {
	const base = ['kind = "file"', 'repo = "o/r"', 'dest = "~/x"'];
	const arm = one(...base, "asset_aarch64 = 'arm64$'");
	expect(arm).toMatchObject({ asset_aarch64: "arm64$" });
	expect(arm).not.toHaveProperty("asset");
	expect(one(...base, "asset = 'amd64$'", "asset_aarch64 = 'arm64$'")).toMatchObject({
		asset: "amd64$",
		asset_aarch64: "arm64$",
	});
	expect(one(...base)).toBe("x: asset is required for kind file");
	expect(one(...base, "asset = 'amd64$'", "asset_aarch64 = '(arm'")).toBe(
		"x: asset_aarch64 is not a valid regular expression",
	);
	expect(one(...base, "asset_aarch64 = 7")).toBe("x: asset_aarch64 must be a string");
	// A links: page needs a pattern for some machine; one for aarch64 alone is enough to load.
	expect(
		one('kind = "file"', 'latest = "links:https://example.org/d/"', "asset_aarch64 = 'arm64$'", 'dest = "~/x"'),
	).toMatchObject({
		latest: "links:https://example.org/d/",
	});

	if (typeof arm === "string" || arm === undefined) {
		throw new Error(String(arm));
	}

	expect(tomlTable(arm)).toBe(`[apps.x]
name = "X"
kind = "file"
repo = "o/r"
asset_aarch64 = 'arm64$'
dest = "~/x"
`);
});

test("a folder app's folder is a folder of its own under home, never home, a top folder in it, or a path out of it", () => {
	const archive = ['kind = "archive"', 'repo = "o/r"', 'asset = "x"', 'dest = "~/.local/bin/x"', 'bins = ["bin/x"]'];
	expect(one(...archive, 'folder = "~/.local/share/x"')).toMatchObject({ folder: "~/.local/share/x" });
	expect(one(...archive, 'folder = "~/Apps/x"')).toMatchObject({ folder: "~/Apps/x" });
	const refused = "x: folder must be a folder of its own under home, such as ~/.local/share/x";

	for (const bad of [
		"~",
		"~/",
		"~/.local",
		"~/.local/share",
		"/opt/x",
		"~/a/../../etc",
		"~/../other/x",
		"~/.local/share/.",
		"~/.local/./share",
		"~/Music/.",
	]) {
		expect(one(...archive, `folder = "${bad}"`)).toBe(refused);
	}

	// An install as root would write it.
	expect(one(...archive, 'folder = "~/.local/share/x"', "sudo = true")).toBe(refused);
});

test("probe = false only on an app installed from a release file, which is what records its version", () => {
	expect(one('kind = "file"', 'repo = "o/r"', 'asset = "x"', 'dest = "~/x"', "probe = false")).toMatchObject({
		probe: false,
	});
	expect(one('kind = "source"', 'repo = "o/r"', 'dest = "~/x"', 'build = ["make"]', "probe = false")).toBe(
		"x: probe = false is only for an app installed from a release file",
	);
});

test("prerelease is refused on a table whose releases cannot be listed", () => {
	const file = join(dir, "apps.toml");
	writeFileSync(
		file,
		[
			"[apps.src]",
			'name = "Src"',
			'kind = "source"',
			'repo = "a/b"',
			'build = ["make"]',
			"prerelease = true",
			"[apps.page]",
			'name = "Page"',
			'kind = "archive"',
			'latest = "links:https://example.org/dl/"',
			'asset = "x"',
			'dest = "~/x"',
			'bins = ["x"]',
			"prerelease = true",
			"[apps.ok]",
			'name = "Ok"',
			'kind = "file"',
			'repo = "a/b"',
			'asset = "x"',
			'dest = "~/ok"',
			"prerelease = true",
		].join("\n"),
	);
	const { apps, errors } = loadManifest(file);
	expect(errors).toEqual([
		"src: prerelease is only for an appimage, archive, file, deb or rpm table with a repo",
		"page: prerelease is only for an appimage, archive, file, deb or rpm table with a repo",
	]);
	expect(apps.map((a) => [a.key, a.prerelease])).toEqual([["ok", true]]);
});

test("keep_with_restore takes an app's own paths under home, on a kind that keeps restore points", () => {
	const file = ['kind = "file"', 'repo = "o/r"', 'asset = "x"', 'dest = "~/x"'];
	const fine = ["~/.config/x", "~/.x", "~/.local/share/x/db/", "~/.cache/x", "~/Documents/x"];
	// One written form from load on: a trailing slash is dropped, so the point and the restore name the same path.
	expect(one(...file, `keep_with_restore = ${JSON.stringify(fine)}`)).toMatchObject({
		keep_with_restore: ["~/.config/x", "~/.x", "~/.local/share/x/db", "~/.cache/x", "~/Documents/x"],
	});
	const path = "x: keep_with_restore takes paths of their own under home, such as ~/.config/<app>";

	for (const bad of [
		"/etc/x",
		"~",
		"~/",
		"~/.config",
		"~/.local/share/",
		"~/../x",
		"~/.config/../.ssh",
		"~//.config",
		"./x",
		"x",
		"~/Documents",
		"~/.config/upkeep",
		"~/.local/share/upkeep/backups",
		"~/.local/state/upkeep",
		"~/.cache/upkeep",
		"~/.local/share/applications",
		"~/.config/autostart/x.desktop",
		"~/.config/systemd/user",
		"~/.ssh",
		"~/.gnupg",
		"~/.local/share/keyrings",
	]) {
		expect(one(...file, `keep_with_restore = ["${bad}"]`)).toBe(path);
	}

	expect(one(...file, "keep_with_restore = [1]")).toBe("x: keep_with_restore must be a list of strings");
	const kind = "x: keep_with_restore needs an app that keeps restore points";
	const manual = ['kind = "manual"', 'check = ["v"]', 'latest = "npm:x"', 'run = "x"'];
	expect(one(...manual, 'keep_with_restore = ["~/.x"]')).toBe(kind);
	const command = ['kind = "command"', 'check = ["v"]', 'latest = "npm:x"', 'update = ["u"]'];
	expect(one(...command, 'keep_with_restore = ["~/.x"]')).toBe(kind);
	expect(one(...command, 'restore = ["r", "{version}"]', 'keep_with_restore = ["~/.x"]')).toMatchObject({
		keep_with_restore: ["~/.x"],
	});
	const source = ['kind = "source"', 'repo = "o/r"', 'build = ["make"]', 'dest = "~/x"'];
	expect(one(...source, 'keep_with_restore = ["~/.x"]')).toBe(kind);
	expect(one(...source, 'dir = "~/src/x"', 'keep_with_restore = ["~/.x"]')).toMatchObject({ dir: "~/src/x" });
});

test("an app key that could name a file elsewhere is refused, and every shipped table's key passes", () => {
	const table = (key: string) => `[apps.${key}]\nname = "X"\nkind = "file"\nrepo = "a/b"\nasset = "x"\ndest = "~/x"\n`;

	const { apps, errors } = parseManifest(
		[
			table('"../../../x"'),
			table('"a/b"'),
			table('".hidden"'),
			table('"a b"'),
			table("zen-browser"),
			table('"a.b_c"'),
		].join("\n"),
		"apps",
	);

	expect(errors).toEqual(
		['"../../../x"', '"a/b"', '".hidden"', '"a b"'].map(
			(k) =>
				`${k} cannot be an app key: use letters, digits, dots, dashes and underscores, starting with a letter or digit.`,
		),
	);
	expect(apps.map((a) => a.key)).toEqual(["zen-browser", "a.b_c"]);

	for (const f of [EXAMPLES, SEED]) {
		expect(parseManifest(readFileSync(f, "utf8"), "apps").errors).toEqual([]);
	}

	expect(loadCatalogue(CATALOGUE).errors).toEqual([]);
});

test("a line break in a path field is refused; a note may wrap", () => {
	const { apps, errors } = parseManifest(
		[
			'[apps.a]\nname = "A"\nkind = "file"\nrepo = "a/b"\nasset = "x"\ndest = "~/a\\nExec=/bin/sh"\n',
			'[apps.b]\nname = "B"\nkind = "file"\nrepo = "a/b"\nasset = "x"\ndest = "~/b"\nnote = """one\ntwo"""\n',
			'[apps.c]\nname = "C"\nkind = "source"\ndir = "~/c\\u0007"\nbuild = ["make"]\n',
		].join("\n"),
		"apps",
	);

	expect(errors).toEqual([
		"a: dest may not contain a line break or other control character",
		"c: dir may not contain a line break or other control character",
	]);
	expect(apps.map((a) => a.key)).toEqual(["b"]);
});

test("an icon line loads with the app, and a line break in it is refused", () => {
	const { apps, errors } = parseManifest(
		[
			'[apps.a]\nname = "A"\nkind = "file"\nrepo = "a/b"\nasset = "x"\ndest = "~/a"\nicon = "~/Pictures/a.svg"\n',
			'[apps.b]\nname = "B"\nkind = "file"\nrepo = "a/b"\nasset = "x"\ndest = "~/b"\nicon = "b\\nIcon=x"\n',
			'[apps.c]\nname = "C"\nkind = "file"\nrepo = "a/b"\nasset = "x"\ndest = "~/c"\nicon = 7\n',
		].join("\n"),
		"apps",
	);

	expect(apps.find((a) => a.key === "a")?.icon).toBe("~/Pictures/a.svg");
	expect(errors).toEqual([
		"b: icon may not contain a line break or other control character",
		"c: icon must be a string",
	]);
});

test("bad_versions loads with its reason, is refused without one, and is written back", () => {
	const file = join(dir, "apps.toml");

	const table = (key: string, extra: Array<string>) => [
		`[apps.${key}]`,
		`name = "${key}"`,
		'kind = "file"',
		'repo = "a/b"',
		'asset = "x"',
		`dest = "~/${key}"`,
		...extra,
	];

	writeFileSync(
		file,
		[
			...table("bare", ['bad_versions = ["1.2.0"]']),
			...table("blank", ['bad_versions = ["1.2.0"]', 'bad_reason = " "']),
			...table("wrong", ['bad_versions = "1.2.0"', 'bad_reason = "x"']),
			...table("ok", ['bad_versions = ["1.2.0", "1.2.1"]', 'bad_reason = "loses settings"']),
		].join("\n"),
	);
	const { apps, errors } = loadManifest(file);
	expect(errors).toEqual([
		"bare: bad_versions needs a bad_reason that says why they are listed",
		"blank: bad_versions needs a bad_reason that says why they are listed",
		"wrong: bad_versions must be a list of strings",
	]);
	const ok = apps.find((a) => a.key === "ok");
	expect(ok).toMatchObject({ bad_versions: ["1.2.0", "1.2.1"], bad_reason: "loses settings" });

	if (!ok) {
		throw new Error("no ok");
	}

	expect(tomlTable(ok)).toContain('bad_reason = "loses settings"');
	expect(tomlTable(ok)).toContain('bad_versions = ["1.2.0", "1.2.1"]');
});

describe("withDest", () => {
	test("changes the value alone: comments, quoting and every other table stay", () => {
		const text = `# mine
[apps.a]
name = "A"
  dest = '~/a' # here

[apps.a.extra]
dest = "~/not-this"

[apps.b]
dest = "~/b"
`;

		const changed = withDest(text, "a", '~/x "y"') ?? "";
		expect(changed).toBe(text.replace("'~/a'", String.raw`"~/x \"y\""`));
		expect(withDest(text, "b", "~/$&")).toBe(text.replace('"~/b"', () => '"~/$&"'));
	});

	test("answers null for a table that is not there, and for one with no dest of its own", () => {
		const text = `[apps.a]
name = "A"

[apps.a.extra]
dest = "~/not-this"
`;

		expect(withDest(text, "a", "~/x")).toBeNull();
		expect(withDest(text, "z", "~/x")).toBeNull();
	});
});
