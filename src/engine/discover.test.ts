import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import type { AppSpec } from "../shared/types";
import { MESSAGES } from "../shared/messages";
import { kindOf, machineAssets } from "./assets";
import {
	assetPattern,
	BAD_INPUT,
	CATALOGUE_WHY,
	bareName,
	canReplace,
	appName,
	displayName,
	keyOf,
	programsIn,
	readInput,
	readUpdateInfo,
	scan,
	stem,
	suggest,
} from "./discover";
import type { Arch } from "./arch";
import type { DiscoverCtx } from "./discover";
import { aptRepoHas, copiesOf } from "./extras/system";
import { lift, tomlTable } from "./manifest";
import fdRelease from "./fixtures/sharkdp_fd.json";
import lazygitRelease from "./fixtures/jesseduffield_lazygit.json";
import rustdeskRelease from "./fixtures/rustdesk_rustdesk.json";
import zenRelease from "./fixtures/zen-browser_desktop.json";
import codebergRelease from "./fixtures/codeberg_forgejo_forgejo.json";
import gitlabRelease from "./fixtures/gitlab-org_gitlab-runner.json";
import catalogueAssets from "./fixtures/catalogue-assets.json";
import type { FetchLike } from "./github";
import { elfFile, nth, ok, realRun, recordingRun, script, tempHome } from "./testkit";

type Fixture = { tag_name: string; assets: Array<{ name: string; size: number }> };

let t: ReturnType<typeof tempHome>;
let releases: Record<string, Fixture> = {};
let searches: Record<string, Array<{ name: string; full_name: string; stargazers_count?: number }>> = {};
let fetched: Array<string> = [];
let onPath: Record<string, string> = {};
let lines: Array<string> = [];

/** The read-only lists the other-copies check reads; a check of "what ran" leaves them out. */
const LISTS = new Set(["flatpak", "snap", "apt-cache"]);

/** What flatpak, snap and apt-cache print in a test; a tool with no entry is not installed. */
let systemLists: Record<string, string> = {};

/** The mount options findmnt prints for /usr: writable unless a test makes the system image-based. */
let usrMount = "rw,relatime\n";

/** What each tool manager's list prints in a test; a manager with no entry is not installed. */
let managers: Record<string, string> = {};

/** A repo's root at its release tag, by repo: the names in it and the text of the files a draft reads. */
let roots: Record<string, Record<string, string>> = {};

/** Asset bodies the fake download server serves; the release then lists their real size and digest. */
let bodies: Record<string, Uint8Array<ArrayBuffer>> = {};

/** .zsync files the fake server serves, by address. */
let zsyncs: Record<string, string> = {};

const sha = (b: Uint8Array) => `sha256:${new Bun.CryptoHasher("sha256").update(b).digest("hex")}`;

/** A real .tar.gz or .zip built from files: "elf" is a tiny executable with ELF magic, "elf-plain" one without the execute bit, "elf:183" one for that e_machine, "elf:62::GLIBC_9.9" one that needs that glibc, "#!…" an executable script, anything else plain text. */
async function archive(files: Record<string, string>, zip = false): Promise<Uint8Array<ArrayBuffer>> {
	const src = mkdtempSync(join(t.dir, "arc-"));

	for (const [name, body] of Object.entries(files)) {
		mkdirSync(join(src, name, ".."), { recursive: true });

		if (body === "elf") {
			writeFileSync(join(src, name), Buffer.from("\u007fELF\u0002\u0001\u0001", "latin1"));
			chmodSync(join(src, name), 0o755);
		} else if (body === "elf-plain") {
			writeFileSync(join(src, name), elfFile({}));
		} else if (body.startsWith("elf:")) {
			const [, machine, interp, needs] = body.split(":");
			writeFileSync(
				join(src, name),
				elfFile({ machine: Number(machine), interp: interp || undefined, versions: needs ? [needs] : undefined }),
			);
			chmodSync(join(src, name), 0o755);
		} else {
			writeFileSync(join(src, name), body);

			// A script is executable but not a program Upkeep installs.
			if (body.startsWith("#!")) {
				chmodSync(join(src, name), 0o755);
			}
		}
	}

	const out = join(src, zip ? "../out.zip" : "../out.tar.gz");
	const argv = zip ? ["zip", "-qr", out, "."] : ["tar", "czf", out, "-C", src, "."];
	const r = await realRun(t.paths)(argv, { cwd: src });

	if (r.code !== 0) {
		throw new Error(r.stderr || r.stdout);
	}

	return new Uint8Array(readFileSync(out));
}

beforeEach(async () => {
	t = tempHome("discover");
	bodies = {};
	zsyncs = {};
	managers = {};

	for (const libc of ["gnu", "musl"]) {
		const top = `fd-v10.5.2-x86_64-unknown-linux-${libc}`;
		// oxlint-disable-next-line no-await-in-loop -- both archives share one temp tree
		bodies[`${top}.tar.gz`] = await archive({
			[`${top}/fd`]: "elf",
			[`${top}/README.md`]: "fd",
			[`${top}/autocomplete/fd.bash`]: "x",
		});
	}

	releases = {
		"sharkdp/fd": fdRelease,
		"zen-browser/desktop": zenRelease,
		"rustdesk/rustdesk": rustdeskRelease,
	};
	searches = {};
	fetched = [];
	// A Debian system unless a test says otherwise: a .deb is offered only where dpkg is.
	onPath = { dpkg: "/usr/bin/dpkg" };
	systemLists = {};
	usrMount = "rw,relatime\n";
	lines = [];
	roots = {};
});

afterEach(() => t.cleanup());

const fakeFetch: FetchLike = async (url) => {
	fetched.push(url);
	const rel = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\/latest$/.exec(url);

	if (rel) {
		const r = releases[rel[1] ?? ""];

		if (!r) {
			return new Response('{"message":"Not Found"}', { status: 404 });
		}

		return Response.json({
			tag_name: r.tag_name,
			html_url: "",
			assets: r.assets.map((a) => {
				const body = bodies[a.name];

				return {
					name: a.name,
					size: body ? body.length : a.size,
					browser_download_url: `https://dl.test/${a.name}`,
					digest: body ? sha(body) : null,
				};
			}),
		});
	}

	const listing = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents(?:\/([^?]+))?\?ref=/.exec(url);

	if (listing) {
		const root = roots[listing[1] ?? ""];

		if (!root) {
			return new Response('{"message":"Not Found"}', { status: 404 });
		}

		const path = listing[2];

		if (!path) {
			return Response.json(Object.keys(root).map((name) => ({ name, type: "file" })));
		}

		const text = root[path];

		return text === undefined
			? new Response('{"message":"Not Found"}', { status: 404 })
			: Response.json({ encoding: "base64", content: Buffer.from(text).toString("base64") });
	}

	const q = /^https:\/\/api\.github\.com\/search\/repositories\?q=([^+]+)\+in:name/.exec(url);

	if (q) {
		if (q[1] === "limited") {
			return new Response('{"message":"API rate limit exceeded"}', { status: 403 });
		}

		return Response.json({ items: searches[decodeURIComponent(q[1] ?? "")] ?? [] });
	}

	const zsync = zsyncs[url];

	if (zsync !== undefined) {
		return new Response(zsync);
	}

	const body = bodies[url.replace("https://dl.test/", "")];

	return body ? new Response(body) : new Response("", { status: 404 });
};

function ctx(specs: Array<AppSpec> = []) {
	// which is answered from a fake PATH; everything else runs for real on temp files only.
	const rec = recordingRun(t.paths, (argv) => {
		// The system's other copies: what each list prints in a test, none unless set.
		if (argv[0] === "flatpak" || argv[0] === "snap" || argv[0] === "apt-cache") {
			const out = systemLists[argv[0]];

			return out === undefined ? { code: 127, stdout: "", stderr: "", timedOut: false } : ok(out);
		}

		if (argv[0] === "uv" || argv[0] === "pipx" || argv[0] === "npm") {
			const out = managers[argv[0]];

			return out === undefined ? { code: 127, stdout: "", stderr: "", timedOut: false } : ok(out);
		}

		if (argv[0] === "findmnt") {
			return ok(usrMount);
		}

		if (argv[0] !== "which") {
			return undefined;
		}

		const p = onPath[argv[1] ?? ""];

		return p ? ok(`${p}\n`) : { code: 1, stdout: "", stderr: "", timedOut: false };
	});

	const c: DiscoverCtx = {
		paths: t.paths,
		run: rec.run,
		fetch: fakeFetch,
		token: null,
		specs,
		log: (l) => lines.push(l),
		searchGapMs: 0,
		usrLocal: join(t.dir, "usr/local"),
	};

	return { c, calls: rec.calls };
}

const names = (f: Fixture) => f.assets.map((a) => ({ name: a.name, url: "", size: a.size, digest: null }));

/** An ELF header, with the AppImage type-2 magic when image is set, and an optional update-information string. */
function elf(file: string, opts: { image?: boolean; zsync?: string; size?: number } = {}): string {
	const b = Buffer.alloc(opts.size ?? 4096);
	b.write("\u007fELF", 0, "latin1");

	if (opts.image) {
		b.write("AI\u0002", 8, "latin1");
	}

	if (opts.zsync) {
		b.write(opts.zsync, 1024, "latin1");
	}

	mkdirSync(join(file, ".."), { recursive: true });
	writeFileSync(file, b);
	chmodSync(file, 0o755);

	return file;
}

test("input: a repo, a github.com link, a file path, or neither", () => {
	expect(readInput("sharkdp/fd")).toEqual({ repo: "sharkdp/fd" });
	// An older GitLab link goes straight to tree/ or blob/ without the "-" marker.
	expect(readInput("https://gitlab.com/inkscape/inkscape/tree/master")).toEqual({
		repo: "gitlab.com/inkscape/inkscape",
	});
	expect(readInput("https://gitlab.com/g/sub/tool/blob/main/README.md")).toEqual({ repo: "gitlab.com/g/sub/tool" });
	// A group named like a route word is still a group.
	expect(readInput("https://gitlab.com/o/tags/proj")).toEqual({ repo: "gitlab.com/o/tags/proj" });
	expect(readInput(" https://github.com/zen-browser/desktop/releases/tag/1.24.1b ")).toEqual({
		repo: "zen-browser/desktop",
	});
	expect(readInput("https://github.com/sharkdp/fd.git")).toEqual({ repo: "sharkdp/fd" });
	expect(readInput("/opt/x/tool")).toEqual({ file: "/opt/x/tool" });
	expect(readInput("~/Applications/a.AppImage")).toEqual({ file: "~/Applications/a.AppImage" });
	expect(readInput("file:///home/u/a")).toEqual({ file: "file:///home/u/a" });
	expect(readInput("just words")).toBeNull();
	expect(readInput("a/b/c")).toBeNull();
});

test("input: GitLab and Codeberg links and host/owner/name, and a self-hosted forge only once a table names it", () => {
	expect(readInput("https://gitlab.com/gitlab-org/gitlab-runner/-/releases/v19.3.6")).toEqual({
		repo: "gitlab.com/gitlab-org/gitlab-runner",
	});
	expect(readInput("https://gitlab.com/inkscape/inkscape.git")).toEqual({ repo: "gitlab.com/inkscape/inkscape" });
	expect(readInput("gitlab.com/group/sub/project")).toEqual({ repo: "gitlab.com/group/sub/project" });
	expect(readInput("https://codeberg.org/forgejo/forgejo/releases")).toEqual({ repo: "codeberg.org/forgejo/forgejo" });
	expect(readInput("codeberg.org/forgejo/forgejo")).toEqual({ repo: "codeberg.org/forgejo/forgejo" });
	expect(readInput("github.com/sharkdp/fd")).toEqual({ repo: "sharkdp/fd" });
	// A host no table names could run any forge: it is not guessed.
	expect(readInput("https://git.example.org/me/tool")).toBeNull();
	const hosts = new Map([["git.example.org", "gitea" as const]]);
	expect(readInput("https://git.example.org/me/tool/releases", hosts)).toEqual({
		repo: "git.example.org/me/tool",
		forge: "gitea",
	});
	expect(readInput("git.example.org/me/tool", hosts)).toEqual({ repo: "git.example.org/me/tool", forge: "gitea" });
	// A Gitea repo is owner/name only, and a GitLab link with no project is not a repo.
	expect(readInput("codeberg.org/forgejo")).toBeNull();
	expect(readInput("https://gitlab.com/explore")).toBeNull();
	expect(readInput("ftp://gitlab.com/a/b")).toBeNull();
});

test("suggest refuses input that is not a repo, a link or a path", async () => {
	expect(await suggest("fd please", ctx().c)).toEqual({ suggestions: [], problem: BAD_INPUT });
});

const CATALOGUE: Array<AppSpec> = [
	{
		key: "fd",
		name: "fd",
		kind: "archive",
		repo: "sharkdp/fd",
		asset: String.raw`x86_64-unknown-linux-gnu\.tar\.gz$`,
		dest: "~/.local/bin/fd",
		bins: ["fd"],
	},
	{
		key: "claude",
		name: "Claude Code",
		kind: "command",
		check: ["claude", "--version"],
		latest: "npm:@anthropic-ai/claude-code",
		update: ["claude", "update"],
	},
];

test("a name, key or repo in the catalogue answers with its tested table, sure, and today's release", async () => {
	const c = { ...ctx().c, catalogue: CATALOGUE };

	for (const input of ["fd", " FD ", "sharkdp/fd", "https://github.com/sharkdp/fd"]) {
		// oxlint-disable-next-line no-await-in-loop -- one input at a time
		const r = await suggest(input, c);
		expect(r.suggestions).toHaveLength(1);
		expect(r.suggestions[0]).toMatchObject({
			spec: CATALOGUE[0],
			source: "catalogue",
			confidence: "sure",
			why: CATALOGUE_WHY,
			latest: "10.5.2",
			asset: { name: "fd-v10.5.2-x86_64-unknown-linux-gnu.tar.gz" },
		});
	}

	const claude = await suggest("claude code", c);
	expect(claude.suggestions[0]).toMatchObject({ spec: CATALOGUE[1], source: "catalogue", latest: null });
	expect(fetched.filter((u) => u.includes("anthropic"))).toEqual([]);
	expect(await suggest("not-in-it", c)).toEqual({ suggestions: [], problem: BAD_INPUT });

	const telegram: AppSpec = {
		key: "claude-code-telegram",
		name: "claude-code-telegram",
		kind: "command",
		check: ["x"],
		latest: "github:RichardAtCT/claude-code-telegram",
		update: ["y"],
	};

	const withTelegram = { ...ctx().c, catalogue: [...CATALOGUE, telegram] };
	expect(
		(await suggest("https://github.com/RichardAtCT/claude-code-telegram", withTelegram)).suggestions[0],
	).toMatchObject({
		spec: telegram,
		source: "catalogue",
	});
	const listed = { ...ctx([nth(CATALOGUE, 1)]).c, catalogue: CATALOGUE };
	expect((await suggest("claude", listed)).suggestions[0]?.problem).toBe("Claude Code is already in the list.");
});

test("the asset filter keeps what runs on Linux x86_64, best first, on three real releases", () => {
	expect(machineAssets(names(fdRelease)).candidates.map((c) => c.asset.name)).toEqual([
		"fd-v10.5.2-x86_64-unknown-linux-gnu.tar.gz",
		"fd-v10.5.2-x86_64-unknown-linux-musl.tar.gz",
		"fd_10.5.2_amd64.deb",
		"fd-musl_10.5.2_amd64.deb",
	]);
	// The .tar.xz build opens now; the source tarball beside it is never a candidate.
	const zen = machineAssets(names(zenRelease));
	expect(zen.candidates.map((c) => c.asset.name)).toEqual(["zen-x86_64.AppImage", "zen.linux-x86_64.tar.xz"]);
	expect(zen.unopened).toBe(false);
	expect(machineAssets(names(rustdeskRelease)).candidates.map((c) => [c.asset.name, c.kind])).toEqual([
		["rustdesk-1.5.1-x86_64.AppImage", "appimage"],
		["rustdesk-1.5.1-unsigned.tar.gz", "archive"],
		["rustdesk-1.5.1-x86_64.deb", "deb"],
		["rustdesk-1.5.1-0.x86_64.rpm", "rpm"],
		["rustdesk-1.5.1-0.x86_64-suse.rpm", "rpm"],
		["rustdesk-1.5.1-x86_64-sciter.deb", "deb"],
		["rustdesk-unattended-wayland-1.5.1-x86_64.deb", "deb"],
	]);
	// What is on disk leads.
	expect(machineAssets(names(rustdeskRelease), ["deb"]).candidates[0]?.asset.name).toBe("rustdesk-1.5.1-x86_64.deb");
});

test("32-bit, other architectures, and an asset that names no architecture all lose to this machine's build", () => {
	expect(machineAssets(names(lazygitRelease)).candidates.map((c) => c.asset.name)).toEqual([
		"lazygit_0.66.3_linux_x86_64.tar.gz",
	]);

	const odd = [
		"t_386.tar.gz",
		"t-i586.tar.gz",
		"t-ia32.tar.gz",
		"t-x86-32.zip",
		"t-loong64.tar.gz",
		"t-mips.tar.gz",
		"t.tar.gz",
		"t-linux-64bit.tar.gz",
		"t-x86-64.tar.gz",
		"t-x86.64.tar.gz",
	];

	expect(
		machineAssets(odd.map((name) => ({ name, url: "", size: 1, digest: null }))).candidates.map((c) => c.asset.name),
	).toEqual(["t-x86-64.tar.gz", "t-x86.64.tar.gz", "t-linux-64bit.tar.gz", "t.tar.gz"]);
	// A macOS build that says only "mac" (Caddy) is left out; "mac" inside a word is not a system.
	const caddy = ["caddy_2.11.9_mac_amd64.tar.gz", "caddy_2.11.9_linux_amd64.tar.gz", "emacs-lsp_linux_amd64.tar.gz"];
	expect(
		machineAssets(caddy.map((name) => ({ name, url: "", size: 1, digest: null })))
			.candidates.map((c) => c.asset.name)
			.toSorted(),
	).toEqual(["caddy_2.11.9_linux_amd64.tar.gz", "emacs-lsp_linux_amd64.tar.gz"]);
});

test("kinds: bare names, -gh, an architecture suffix and the machine triple are files; archives the installer cannot open are named", () => {
	expect(kindOf("borg-linux-glibc236")).toBe("file");
	expect(kindOf("tool-1.2.3")).toBe("file");
	expect(kindOf("gh-x86_64-unknown-linux-gnu")).toBe("file");
	expect(kindOf("dsh-gh")).toBe("file");
	expect(kindOf("sops-v3.13.3.linux.amd64")).toBe("file");
	expect(kindOf("sops-v3.13.3.linux.arm64")).toBe("file");
	const sops = ["sops-v3.13.3.darwin.amd64", "sops-v3.13.3.linux.amd64", "sops-v3.13.3.linux.arm64"];
	expect(
		machineAssets(sops.map((name) => ({ name, url: "", size: 1, digest: null }))).candidates.map((c) => c.asset.name),
	).toEqual(["sops-v3.13.3.linux.amd64"]);
	expect(kindOf("zen.linux-x86_64.tar.xz")).toBe("archive");
	expect(kindOf("fish-4.2.1-linux-x86_64.tar.zst")).toBe("archive");
	expect(kindOf("t.tar.bz2")).toBe("archive");
	expect(kindOf("t-x86_64.7z")).toBe("unopened");
	expect(kindOf("a.tgz")).toBe("archive");
	expect(kindOf("notes.html")).toBeNull();
});

test("the pattern makes the version a wildcard, matches one asset, and falls back to the exact name", () => {
	const fd = { tag: "v10.5.2", version: "10.5.2", assets: names(fdRelease) };
	expect(assetPattern("fd-v10.5.2-x86_64-unknown-linux-gnu.tar.gz", fd)).toEqual({
		pattern: String.raw`^fd-.*-x86_64-unknown-linux-gnu\.tar\.gz$`,
		widen: false,
	});
	expect(assetPattern("fd_10.5.2_amd64.deb", fd)).toEqual({ pattern: String.raw`^fd_.*_amd64\.deb$`, widen: false });
	const zen = { tag: "1.24.1b", version: "1.24.1", assets: names(zenRelease) };
	expect(assetPattern("zen-x86_64.AppImage", zen)).toEqual({
		pattern: String.raw`^zen-x86_64\.AppImage$`,
		widen: false,
	});
	const rustdesk = { tag: "1.5.1", version: "1.5.1", assets: names(rustdeskRelease) };
	expect(assetPattern("rustdesk-1.5.1-x86_64.deb", rustdesk)).toEqual({
		pattern: String.raw`^rustdesk-[0-9][0-9A-Za-z.]*-x86_64\.deb$`,
		widen: false,
	});

	const clash = {
		tag: "v1.0",
		version: "1.0",
		assets: names({
			tag_name: "v1.0",
			assets: [
				{ name: "app-1.0-x.zip", size: 1 },
				{ name: "app-1.0b-x.zip", size: 1 },
			],
		}),
	};

	expect(assetPattern("app-1.0-x.zip", clash)).toEqual({ pattern: String.raw`^app-1\.0-x\.zip$`, widen: true });
});

test("names and keys", () => {
	expect(displayName("fd")).toBe("fd");
	expect(displayName("zen-browser")).toBe("Zen Browser");
	expect(displayName("LRCGET")).toBe("LRCGET");
	expect(displayName("my_tool")).toBe("My Tool");
	expect(keyOf("Zen.Browser")).toBe("zen-browser");
	// A leading dot or underscore would give a key lift refuses.
	expect(keyOf(".dotfiles")).toBe("dotfiles");
	expect(keyOf("_tool")).toBe("tool");
	expect(keyOf("...")).toBe("app");
	expect(lift(keyOf("_tool"), { name: "T", kind: "file", repo: "a/b", asset: "x", dest: "~/bin/t" })).not.toBeTypeOf(
		"string",
	);
	expect(bareName("rustdesk-1.5.1-x86_64.AppImage")).toBe("rustdesk");
	expect(bareName("Cursor-2.0.1-x86_64.AppImage")).toBe("Cursor");
	expect(bareName("lrcget")).toBe("lrcget");
});

test("from a repo: an archive installed on PATH is found there and probed for its version", async () => {
	onPath.fd = script(join(t.paths.home, ".cargo/bin/fd"), 'echo "fd 10.4.0"');
	const { c } = ctx();
	const r = await suggest("sharkdp/fd", c);
	expect(r.problem).toBeUndefined();
	expect(r.suggestions[0]).toMatchObject({
		spec: {
			key: "fd",
			name: "fd",
			kind: "archive",
			repo: "sharkdp/fd",
			asset: String.raw`^fd-.*-x86_64-unknown-linux-gnu\.tar\.gz$`,
			dest: "~/.cargo/bin/fd",
			bins: ["fd-v10.5.2-x86_64-unknown-linux-gnu/fd"],
		},
		installed: "10.4.0",
		latest: "10.5.2",
		asset: { name: "fd-v10.5.2-x86_64-unknown-linux-gnu.tar.gz" },
		source: "repo",
		confidence: "sure",
		why: "Matched fd-v10.5.2-x86_64-unknown-linux-gnu.tar.gz for this machine. It installs fd. Found it installed at ~/.cargo/bin/fd.",
	});
	expect(r.suggestions[0]?.spec.install_if_missing).toBeUndefined();
	expect(r.suggestions[0]?.alternatives).toEqual([
		"fd-v10.5.2-x86_64-unknown-linux-musl.tar.gz",
		"fd_10.5.2_amd64.deb",
		"fd-musl_10.5.2_amd64.deb",
	]);
});

test("from a repo: nothing installed goes to ~/.local/bin and is listed to install; a named asset is used", async () => {
	const r = await suggest("https://github.com/sharkdp/fd", ctx().c, "fd-v10.5.2-x86_64-unknown-linux-musl.tar.gz");
	expect(r.suggestions[0]).toMatchObject({
		spec: {
			asset: String.raw`^fd-.*-x86_64-unknown-linux-musl\.tar\.gz$`,
			dest: "~/.local/bin/fd",
			install_if_missing: true,
		},
		installed: null,
		why: "Matched fd-v10.5.2-x86_64-unknown-linux-musl.tar.gz for this machine. It installs fd. Nothing is installed at ~/.local/bin/fd yet, so Install will put it there.",
	});
});

test("from a repo: an installed AppImage is found by name and magic in ~/Applications", async () => {
	elf(join(t.paths.home, "Applications/notes.txt"));
	const img = elf(join(t.paths.home, "Applications/RustDesk-1.4.0.AppImage"), { image: true });
	const { c, calls } = ctx();
	const r = await suggest("rustdesk/rustdesk", c);
	expect(r.suggestions[0]?.spec).toMatchObject({
		kind: "appimage",
		dest: "~/Applications/RustDesk-1.4.0.AppImage",
		asset: String.raw`^rustdesk-.*-x86_64\.AppImage$`,
	});
	// The fake image prints nothing it understands, so the version stays unknown and the why says so.
	expect(r.suggestions[0]?.installed).toBeNull();
	expect(r.suggestions[0]?.why).toEndWith("Could not read the installed version from the program.");
	expect(calls.some((x) => x.argv[0] === img)).toBe(true);
});

test("from a repo: a program on PATH outside home makes the deb lead, with sudo", async () => {
	onPath.rustdesk = script(join(t.dir, "usr/bin/rustdesk"), 'echo "1.5.0"');
	const r = await suggest("rustdesk/rustdesk", ctx().c);
	expect(r.suggestions[0]).toMatchObject({
		spec: {
			kind: "deb",
			dest: onPath.rustdesk,
			sudo: true,
			asset: String.raw`^rustdesk-[0-9][0-9A-Za-z.]*-x86_64\.deb$`,
		},
		installed: "1.5.0",
	});
});

test("from a repo: no release, a tag that is not a version, nothing for this machine, and a taken key", async () => {
	expect((await suggest("o/none", ctx().c)).problem).toBe("o/none has no published release.");
	releases["o/nightly"] = { tag_name: "nightly", assets: [] };
	expect((await suggest("o/nightly", ctx().c)).problem).toBe(
		"The latest tag nightly is not a version Upkeep can compare.",
	);
	releases["o/mac"] = { tag_name: "v1.0", assets: [{ name: "mac-1.0.dmg", size: 1 }] };
	expect((await suggest("o/mac", ctx().c)).problem).toBe("No asset of o/mac's latest release runs on this machine.");
	releases["o/sz"] = { tag_name: "v1.0", assets: [{ name: "sz-1.0-x86_64.7z", size: 1 }] };
	expect((await suggest("o/sz", ctx().c)).problem).toBe(
		"No asset of o/sz's latest release runs on this machine. Its Linux builds are .7z archives, which Upkeep cannot open yet.",
	);
	const taken = await suggest("sharkdp/fd", ctx([{ key: "fd", name: "fd", kind: "archive" }]).c);
	expect(taken.suggestions[0]?.problem).toBe("fd is already in the list.");
});

test("from a file: an AppImage that names its own release source", async () => {
	const img = elf(join(t.paths.home, "Downloads/zen.AppImage"), {
		image: true,
		zsync: "gh-releases-zsync|zen-browser|desktop|latest|zen-x86_64.AppImage.zsync",
	});

	const r = await suggest(`file://${img}`, ctx().c);
	expect(r.suggestions[0]).toMatchObject({
		spec: {
			key: "zen",
			name: "Zen Browser",
			kind: "appimage",
			repo: "zen-browser/desktop",
			dest: "~/Downloads/zen.AppImage",
		},
		source: "file",
		path: img,
		confidence: "sure",
		why: "The AppImage names its own release source. Matched zen-x86_64.AppImage for this machine. Could not read the installed version from the program.",
	});
	expect(fetched.some((u) => u.includes("/search/"))).toBe(false);
});

test("from a file: the publisher's file pattern is the table's when it picks one file, and passed over when it picks none", async () => {
	const own = elf(join(t.paths.home, "Downloads/zen.AppImage"), {
		image: true,
		zsync: "gh-releases-zsync|zen-browser|desktop|latest|zen-x86*.AppImage.zsync",
	});

	expect((await suggest(own, ctx().c)).suggestions[0]?.spec.asset).toBe(String.raw`^zen-x86.*\.AppImage$`);

	// A pattern that also takes the aarch64 build is no table's: the picked file's own pattern is.
	const both = elf(join(t.dir, "both/zen.AppImage"), {
		image: true,
		zsync: "gh-releases-zsync|zen-browser|desktop|latest|zen-*64.AppImage.zsync",
	});

	expect((await suggest(both, ctx().c)).suggestions[0]?.spec.asset).toBe(String.raw`^zen-x86_64\.AppImage$`);

	const renamed = elf(join(t.dir, "old/zen-browser.AppImage"), {
		image: true,
		zsync: "gh-releases-zsync|zen-browser|desktop|latest|Zen-Browser-*.AppImage.zsync",
	});

	expect((await suggest(renamed, ctx().c)).suggestions[0]).toMatchObject({
		spec: { repo: "zen-browser/desktop", asset: String.raw`^zen-x86_64\.AppImage$` },
		confidence: "sure",
	});
});

test("from a file: a zsync| address into a forge's release is that release", async () => {
	const img = elf(join(t.paths.home, "Downloads/zen.AppImage"), {
		image: true,
		zsync: "zsync|https://github.com/zen-browser/desktop/releases/latest/download/zen-x86_64.AppImage.zsync",
	});

	expect((await suggest(img, ctx().c)).suggestions[0]).toMatchObject({
		spec: { repo: "zen-browser/desktop", kind: "appimage", asset: String.raw`^zen-x86_64\.AppImage$` },
		confidence: "sure",
	});
	expect(fetched.some((u) => u.includes("/search/"))).toBe(false);
});

test("from a file: a zsync| address on any other host is followed through its .zsync header", async () => {
	const address = "https://dl.example.org/app/App-latest-x86_64.AppImage.zsync";
	zsyncs[address] =
		"zsync: 0.6.2\nFilename: App-2.3.1-x86_64.AppImage\nLength: 2048\nURL: App-latest-x86_64.AppImage\n\n";
	const img = elf(join(t.paths.home, "Applications/App.AppImage"), { image: true, zsync: `zsync|${address}` });
	const r = await suggest(img, ctx().c);
	expect(r.suggestions[0]).toMatchObject({
		spec: {
			key: "app",
			name: "App",
			kind: "appimage",
			latest: `zsync:${address}`,
			asset: String.raw`^App-.*-x86_64\.AppImage$`,
			dest: "~/Applications/App.AppImage",
		},
		latest: "2.3.1",
		asset: { name: "App-2.3.1-x86_64.AppImage", size: 2048 },
		source: "file",
		path: img,
		confidence: "sure",
		why: "The AppImage names its own release source. Matched App-2.3.1-x86_64.AppImage for this machine. Could not read the installed version from the program.",
	});
	expect(r.suggestions[0]?.spec.repo).toBeUndefined();
	expect(fetched.some((u) => u.includes("/search/"))).toBe(false);
	// Already listed under that key: said on the card.
	const listed = await suggest(img, ctx([{ key: "app", name: "App", kind: "appimage" }]).c);
	expect(listed.suggestions[0]?.problem).toBe("App is already in the list.");

	// LibreWolf's names one fixed file for every release: the catalogue's table follows its versions, for this file.
	zsyncs[address] = "zsync: 0.6.2\nFilename: Zen.x86_64.AppImage\nLength: 2048\nURL: Zen.x86_64.AppImage\n\n";
	expect((await suggest(img, ctx().c)).suggestions[0]?.problem).toContain("is not a version Upkeep can compare");

	const table: AppSpec = {
		key: "zen",
		name: "Zen",
		kind: "appimage",
		repo: "zen-browser/desktop",
		asset: String.raw`^zen-x86_64\.AppImage$`,
		dest: "~/.local/bin/zen.AppImage",
	};

	const fixed = await suggest(img, { ...ctx().c, catalogue: [table] });
	expect(fixed.suggestions[0]).toMatchObject({
		spec: { key: "zen", repo: "zen-browser/desktop", dest: "~/Applications/App.AppImage" },
		source: "file",
		path: img,
	});
	expect(fixed.suggestions[0]?.problem).toBeUndefined();

	// A .zsync that cannot be read is the card's problem; the name is not searched instead.
	const gone = elf(join(t.dir, "gone/Gone.AppImage"), {
		image: true,
		zsync: "zsync|https://dl.example.org/gone.zsync",
	});

	expect((await suggest(gone, ctx().c)).suggestions[0]).toMatchObject({
		path: gone,
		problem: "https://dl.example.org/gone.zsync answered 404.",
	});
	// A file name with no version gives nothing to compare.
	zsyncs["https://dl.example.org/nover.zsync"] = "zsync: 0.6.2\nFilename: nover.AppImage\nURL: nover.AppImage\n\n";

	const nover = elf(join(t.dir, "nover/nover.AppImage"), {
		image: true,
		zsync: "zsync|https://dl.example.org/nover.zsync",
	});

	expect((await suggest(nover, ctx().c)).suggestions[0]?.problem).toBe(
		"The latest tag nover.AppImage is not a version Upkeep can compare.",
	);
});

test("update information: each form, and the ones Upkeep cannot follow", () => {
	expect(readUpdateInfo("gh-releases-zsync|probono|AppImages|latest|Subsurface-*x86_64.AppImage.zsync")).toEqual({
		repo: "probono/AppImages",
		asset: String.raw`^Subsurface-.*x86_64\.AppImage$`,
		tag: "latest",
	});
	// A missing pattern leaves the pick to Add app.
	expect(readUpdateInfo("gh-releases-zsync|o|r|continuous|")).toEqual({ repo: "o/r", asset: "", tag: "continuous" });
	expect(readUpdateInfo("gh-releases-zsync|../x|r|latest|a")).toBeNull();
	expect(
		readUpdateInfo("zsync|https://gitlab.com/g/sub/app/-/releases/permalink/latest/downloads/App.AppImage.zsync"),
	).toEqual({
		repo: "gitlab.com/g/sub/app",
		asset: String.raw`^App\.AppImage$`,
		tag: "latest",
	});
	expect(
		readUpdateInfo("zsync|https://codeberg.org/o/app/releases/download/latest/App%20x86_64.AppImage.zsync"),
	).toEqual({
		repo: "codeberg.org/o/app",
		asset: String.raw`^App x86_64\.AppImage$`,
		tag: "latest",
	});
	// A self-hosted forge counts once a table names its host.
	const own = "zsync|https://git.example.org/o/app/releases/download/v1/App.AppImage.zsync";
	expect(readUpdateInfo(own, new Map([["git.example.org", "gitea"]]))).toEqual({
		repo: "git.example.org/o/app",
		forge: "gitea",
		asset: String.raw`^App\.AppImage$`,
		tag: "v1",
	});

	// GitHub's latest release, a tag somebody called latest, and GitLab's way of writing a tag.
	const tags = [
		["github.com/o/app/releases/latest/download", "latest"],
		["github.com/o/app/releases/download/latest", "tag latest"],
		["gitlab.com/o/app/-/releases/v2.0/downloads", "v2.0"],
	];

	for (const [at, tag] of tags) {
		expect(readUpdateInfo(`zsync|https://${at}/App.AppImage.zsync`)).toMatchObject({ tag });
	}

	expect(readUpdateInfo(own)).toEqual({
		zsync: "https://git.example.org/o/app/releases/download/v1/App.AppImage.zsync",
	});
	// A GitLab address outside its releases (a package registry) is followed as a .zsync file.
	const registry = "https://gitlab.com/api/v4/projects/1/packages/generic/app/1.0/App.AppImage.zsync";
	expect(readUpdateInfo(`zsync|${registry}`)).toEqual({ zsync: registry });
	expect(readUpdateInfo("zsync|http://example.org/a.zsync")).toBeNull();
	expect(readUpdateInfo("zsync|not a url")).toBeNull();
	expect(readUpdateInfo("pling-v1-zsync|1623134|*-stable-x86_64.AppImage")).toBeNull();
	expect(readUpdateInfo("bintray-zsync|a|b|c|d")).toBeNull();
});

test("from a file: the source in the last 2 MB of a big AppImage is found too", async () => {
	const img = join(t.dir, "big.AppImage");
	const b = Buffer.alloc(5 * 1024 * 1024);
	b.write("\u007fELF", 0, "latin1");
	b.write("AI\u0002", 8, "latin1");
	b.write("gh-releases-zsync|zen-browser|desktop|latest|x", b.length - 500, "latin1");
	writeFileSync(img, b);
	expect((await suggest(img, ctx().c)).suggestions[0]?.spec.repo).toBe("zen-browser/desktop");
});

test("from a file: a name search hit is a guess, a miss keeps the path", async () => {
	const fd = elf(join(t.dir, "bin/fd"));
	searches.fd = [
		{ name: "fd-find", full_name: "x/fd-find" },
		{ name: "FD", full_name: "sharkdp/fd", stargazers_count: 41_000 },
	];
	const hit = await suggest(fd, ctx().c);
	expect(hit.suggestions[0]).toMatchObject({
		spec: { repo: "sharkdp/fd", kind: "archive", dest: fd, bins: ["fd-v10.5.2-x86_64-unknown-linux-gnu/fd"] },
		confidence: "guess",
		why: "Guessed from its name. Check that sharkdp/fd is the right project. Matched fd-v10.5.2-x86_64-unknown-linux-gnu.tar.gz for this machine. It installs fd. Could not read the installed version from the program.",
	});
	const odd = elf(join(t.dir, "bin/oddtool"));
	const miss = await suggest(odd, ctx().c);
	expect(miss.suggestions[0]).toMatchObject({
		path: odd,
		problem: "Could not tell where oddtool comes from.",
	});
});

test("from a file: no file, and a file that is not a program", async () => {
	expect((await suggest("~/nope", ctx().c)).problem).toBe(`There is no file at ${join(t.paths.home, "nope")}.`);
	const sh = script(join(t.dir, "run.sh"), "echo hi");
	expect((await suggest(sh, ctx().c)).problem).toBe(
		"run.sh is not a program Upkeep can track (it is not a compiled binary or an AppImage).",
	);
});

test("scan skips listed apps, symlinks, scripts and leftovers, and never runs what it finds", async () => {
	const bin = join(t.paths.home, ".local/bin");
	const listed = elf(join(bin, "fd"));
	const listedBin = elf(join(bin, "ya"));
	elf(join(bin, "zen.AppImage"), { image: true, zsync: "gh-releases-zsync|zen-browser|desktop|latest|z" });
	elf(join(bin, "oddtool"));
	elf(join(bin, "fd.backup-1"));
	elf(join(bin, "x.upkeep-new"));
	elf(join(bin, "y.tmp"));

	for (const n of [
		"llama-server.bak-20260508-1744",
		"llama-server.bak-build826-2026-05-13",
		"x.old",
		"x.orig",
		"x.save",
		"x.prev",
		"x.BAK",
		"x~",
	]) {
		elf(join(bin, n));
	}

	symlinkSync(listed, join(bin, "fd-link"));
	script(join(bin, "helper"), "echo hi");
	const notExec = elf(join(t.paths.home, "bin/data"));
	chmodSync(notExec, 0o644);

	const specs: Array<AppSpec> = [
		{ key: "fd", name: "fd", kind: "archive", dest: "~/.local/bin/fd", bins: ["fd"] },
		{ key: "yazi", name: "Yazi", kind: "archive", dest: "~/.local/bin/yazi", bins: ["x/ya"] },
	];

	const { c, calls } = ctx(specs);
	const r = await scan(c);
	expect(r.suggestions.map((s) => [s.path, s.problem ?? null])).toEqual([
		[join(bin, "zen.AppImage"), null],
		[join(bin, "oddtool"), "Could not tell where oddtool comes from."],
	]);
	expect(r.suggestions.every((s) => s.installed === null && s.source === "scan")).toBe(true);
	expect(calls.filter((x) => x.argv.some((a) => a.startsWith(bin)))).toEqual([]);
	expect(listedBin).toBeDefined();
});

test("scan skips a file named after an app the list tracks without a dest", async () => {
	const bin = join(t.paths.home, ".local/bin");
	elf(join(bin, "cursor.appimage"), { image: true });
	elf(join(bin, "Strata"));
	elf(join(bin, "cursory"));

	const specs: Array<AppSpec> = [
		{ key: "cursor", name: "Cursor", kind: "command", check: ["cursor", "--version"] },
		{ key: "strata-engine", name: "Strata", kind: "manual", process: "strata" },
	];

	const r = await scan(ctx(specs).c);
	expect(r.suggestions.map((s) => s.path)).toEqual([join(bin, "cursory")]);
});

test("scan skips the files a listed source build places, though the build has no dest", async () => {
	const bin = join(t.paths.home, ".local/bin");
	elf(join(bin, "llama-server"));
	elf(join(bin, "llama-cli"));

	const specs: Array<AppSpec> = [
		{
			key: "llama",
			name: "llama.cpp",
			kind: "source",
			repo: "ggml-org/llama.cpp",
			place: [{ from: "{stage}/bin/llama-server", to: "~/.local/bin/llama-server" }],
		},
	];

	const r = await scan(ctx(specs).c);
	expect(r.suggestions.map((s) => s.path)).toEqual([join(bin, "llama-cli")]);
});

test("a refused search is not asked again for programs either, and the log says so", async () => {
	const bin = join(t.paths.home, ".local/bin");
	elf(join(bin, "aaa"));
	elf(join(bin, "limited"));
	elf(join(bin, "zzz"));
	const r = await scan(ctx().c);
	expect(r.suggestions.map((s) => s.path)).toEqual([join(bin, "aaa"), join(bin, "limited"), join(bin, "zzz")]);
	expect(searchesMade()).toHaveLength(2);
	expect(lines).toContain(MESSAGES.searchesUsedUp());
});

/** Gives the temp home a uv tool, the way uv lays it out. */
function uvTool(name: string, receipt: string) {
	const dir = join(t.paths.home, ".local/share/uv/tools", name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "uv-receipt.toml"), receipt);
}

test("scan offers what uv, pipx, npm and cargo installed, as command tables that update through them", async () => {
	managers.uv = "pr-agent v0.49.0\n- pr-agent\nyt-dlp v2026.8.19\n- yt-dlp\n";
	uvTool("pr-agent", readFileSync(join(import.meta.dir, "fixtures/uv-receipt-pr-agent.toml"), "utf8"));
	uvTool("yt-dlp", `[tool]\nrequirements = [{ name = "yt-dlp" }]\n`);
	managers.pipx = JSON.stringify({
		venvs: {
			black: { metadata: { main_package: { package: "black", package_version: "24.8.0", package_or_url: "black" } } },
		},
	});
	managers.npm = JSON.stringify({ dependencies: { npm: { version: "11.0.0" }, "@scope/Pkg": { version: "1.2.3" } } });
	mkdirSync(join(t.paths.home, ".cargo"), { recursive: true });
	writeFileSync(
		join(t.paths.home, ".cargo/.crates2.json"),
		JSON.stringify({
			installs: { "ripgrep 14.1.0 (registry+https://github.com/rust-lang/crates.io-index)": { bins: ["rg"] } },
		}),
	);
	const { c, calls } = ctx();
	const r = await scan(c);
	expect(
		r.suggestions.map((x) => [x.spec.key, x.installed, x.latest, x.source, x.confidence, x.why, x.problem ?? null]),
	).toEqual([
		["pr-agent", "0.49.0", null, "scan", "sure", "Installed with uv. Upkeep updates it the same way.", null],
		["yt-dlp", "2026.8.19", null, "scan", "sure", "Installed with uv. Upkeep updates it the same way.", null],
		["black", "24.8.0", null, "scan", "sure", "Installed with pipx. Upkeep updates it the same way.", null],
		["scope-pkg", "1.2.3", null, "scan", "sure", "Installed with npm. Upkeep updates it the same way.", null],
		["ripgrep", "14.1.0", null, "scan", "sure", "Installed with cargo. Upkeep updates it the same way.", null],
	]);
	const prAgent = r.suggestions[0]?.spec;
	expect(prAgent).toEqual({
		key: "pr-agent",
		name: "pr-agent",
		kind: "command",
		check: expect.any(Array),
		latest: "github:The-PR-Agent/pr-agent",
		update: [
			"uv",
			"tool",
			"install",
			"--reinstall",
			"--python",
			"3.12",
			"pr-agent[github] @ git+https://github.com/The-PR-Agent/pr-agent@{tag}",
		],
		restore: [
			"uv",
			"tool",
			"install",
			"--reinstall",
			"--python",
			"3.12",
			"pr-agent[github] @ git+https://github.com/The-PR-Agent/pr-agent@{tag}",
		],
	});
	expect(r.suggestions[1]?.spec.update).toEqual(["uv", "tool", "install", "--reinstall", "yt-dlp=={version}"]);
	expect(r.suggestions[2]?.spec.update).toEqual(["pipx", "install", "--force", "black=={version}"]);
	expect(r.suggestions[3]?.spec).toMatchObject({
		name: "@scope/Pkg",
		latest: "npm:@scope/Pkg",
		update: ["npm", "install", "-g", "@scope/Pkg@{version}"],
	});
	expect(r.suggestions[4]?.spec).toMatchObject({
		latest: "crates:ripgrep",
		update: ["cargo", "install", "--locked", "ripgrep@{version}"],
	});
	// The scan only asks each manager for its list; it never runs a tool the managers installed.
	expect(calls.filter((x) => !LISTS.has(x.argv[0] ?? "")).map((x) => x.argv.slice(0, 2).join(" "))).toEqual([
		"uv tool",
		"pipx list",
		"npm ls",
	]);
});

test("add offers the manager's own table for a tool whose link a release install would write through", async () => {
	managers.uv = "linked v0.9.0\n- linked\nsame v1.0\n- same\n";
	uvTool("linked", `[tool]\nrequirements = [{ name = "linked" }]\n`);
	uvTool("same", `[tool]\nrequirements = [{ name = "same" }]\n`);
	const inside = join(t.paths.home, ".local/share/uv/tools/linked/bin/linked");
	elf(inside);
	const bin = join(t.paths.home, ".local/bin");
	mkdirSync(bin, { recursive: true });
	symlinkSync(inside, join(bin, "linked"));

	const table = (key: string): AppSpec => ({
		key,
		name: key,
		kind: "file",
		latest: "links:https://example.test/",
		asset: `^${key}$`,
		dest: `~/.local/bin/${key}`,
	});

	// A repo that does not answer (GitHub's limit is used up): the manager's table needs no release to be offered.
	const c = { ...ctx().c, catalogue: [{ ...table("linked"), latest: undefined, repo: "none/none" }, table("same")] };
	const kind = async (input: string) => (await suggest(input, c)).suggestions.map((s) => [s.spec.kind, s.installed]);
	expect(await kind("linked")).toEqual([["command", "0.9.0"]]);
	// Nothing at dest: the name means the tool that is installed, not a second program the catalogue calls the same.
	expect(await kind("same")).toEqual([["command", "1.0"]]);
	// A program of its own at dest is the catalogue's app, whatever a manager also has.
	elf(join(bin, "same"));
	expect(await kind("same")).toEqual([["file", null]]);
});

test("scan leaves out manager tools the list already tracks, by key, process, check, update or latest", async () => {
	managers.uv = "pr-agent v0.49.0\nyt-dlp v1.0\nhttpie v3.0\nruff v0.5.0\nblack v1.0\nfree v1.0\n";

	for (const n of ["pr-agent", "yt-dlp", "httpie", "ruff", "black", "free"]) {
		uvTool(n, `[tool]\nrequirements = [{ name = "${n}" }]\n`);
	}

	const specs: Array<AppSpec> = [
		{ key: "pr-agent", name: "pr-agent", kind: "command", check: ["pr-agent", "--version"] },
		{ key: "dl", name: "Downloader", kind: "command", check: ["sh", "-c", "uv tool list | grep yt-dlp"] },
		{ key: "http", name: "HTTPie", kind: "manual", process: "httpie" },
		{ key: "r", name: "R", kind: "command", check: ["x"], latest: "pypi:ruff" },
		{ key: "b", name: "B", kind: "command", check: ["x"], update: ["pipx", "install", "--force", "black==1"] },
	];

	const r = await scan(ctx(specs).c);
	expect(r.suggestions.map((x) => x.spec.key)).toEqual(["free"]);
});

test("a scoped npm package is tracked by a table named as the package without its scope, whatever its latest source", async () => {
	managers.npm = JSON.stringify({
		dependencies: {
			"@anthropic-ai/claude-code": { version: "2.1.328" },
			"@scope/other": { version: "1.0.0" },
			ripgrep: { version: "14.1.0" },
		},
	});

	const specs: Array<AppSpec> = [
		{
			key: "claude",
			name: "Claude Code",
			kind: "command",
			check: ["claude", "--version"],
			latest: "text:https://downloads.example.com/claude-code-releases/latest",
			update: ["claude", "update"],
		},
		// An unscoped package is matched by key, process, check, update or latest only, never by a table's name.
		{ key: "rg", name: "ripgrep", kind: "archive", repo: "BurntSushi/ripgrep" },
	];

	expect((await scan(ctx(specs).c)).suggestions.map((x) => x.spec.key)).toEqual(["scope-other", "ripgrep"]);
});

test("a tool whose name has a shell character is not offered", async () => {
	managers.npm = JSON.stringify({ dependencies: { "x;rm": { version: "1.0.0" }, "$(id)": { version: "1.0.0" } } });
	expect((await scan(ctx().c)).suggestions).toEqual([]);
});

test("a manager that is missing gives nothing, and a name Add app is given finds the tool a manager installed", async () => {
	expect((await scan(ctx().c)).suggestions).toEqual([]);
	managers.pipx = JSON.stringify({
		venvs: {
			black: { metadata: { main_package: { package: "black", package_version: "24.8.0", package_or_url: "black" } } },
		},
	});
	const r = await suggest("Black", ctx().c);
	expect(r.problem).toBeUndefined();
	expect(r.suggestions.map((x) => [x.spec.key, x.installed, x.source])).toEqual([["black", "24.8.0", "scan"]]);
	expect(await suggest("blackish", ctx().c)).toEqual({ suggestions: [], problem: BAD_INPUT });
	const listed = ctx([{ key: "black", name: "black", kind: "command" }]).c;
	expect(await suggest("black", listed)).toEqual({ suggestions: [], problem: BAD_INPUT });
});

const rel = (tag: string, version: string) => ({ tag, version });

test("an app is named after what it ships", () => {
	expect(stem("fd-v10.5.2-x86_64-unknown-linux-gnu.tar.gz", rel("v10.5.2", "10.5.2"))).toBe("fd");
	expect(stem("zen-x86_64.AppImage", rel("1.24.1b", "1.24.1"))).toBe("zen");
	expect(stem("rustdesk-1.5.1-x86_64.deb", rel("1.5.1", "1.5.1"))).toBe("rustdesk");
	expect(stem("Obsidian-1.9.4.AppImage", rel("v1.9.4", "1.9.4"))).toBe("Obsidian");
	expect(stem("lrcget_2.2.2_amd64.AppImage", rel("2.2.2", "2.2.2"))).toBe("lrcget");
	expect(stem("bun-linux-x64.zip", rel("bun-v1.3.2", "1.3.2"))).toBe("bun");
	expect(stem("x86_64.AppImage", rel("1.0", "1.0"))).toBe("");
	expect(appName("Obsidian", "obsidianmd/obsidian-releases")).toBe("Obsidian");
	expect(appName("zen", "zen-browser/desktop")).toBe("Zen Browser");
	expect(appName("fd", "sharkdp/fd")).toBe("fd");
	expect(appName("", "o/my_tool")).toBe("My Tool");
	// A generic repo name whose program the owner does not contain is named by the program.
	expect(appName("glab", "gitlab-org/cli")).toBe("glab");
	expect(appName("", "acme-tools/cli")).toBe("Acme Tools");
});

test("a generic repo name finds the owner's AppImage by what the release ships", async () => {
	elf(join(t.paths.home, ".local/bin/zen-browser.AppImage"), { image: true });
	const r = await suggest("zen-browser/desktop", ctx().c);
	expect(r.suggestions[0]?.spec).toMatchObject({
		key: "zen",
		name: "Zen Browser",
		dest: "~/.local/bin/zen-browser.AppImage",
	});
	expect(r.suggestions[0]?.spec.install_if_missing).toBeUndefined();
});

test("an AppImage whose release carries an Electron or Tauri updater says it updates itself; an archive does not", async () => {
	releases["o/el"] = {
		tag_name: "v1.0",
		assets: [
			{ name: "el-1.0.AppImage", size: 1 },
			{ name: "latest-linux.yml", size: 1 },
		],
	};
	releases["o/ta"] = {
		tag_name: "v1.0",
		assets: [
			{ name: "ta_1.0_amd64.AppImage", size: 1 },
			{ name: "ta_1.0_amd64.AppImage.tar.gz", size: 1 },
		],
	};
	releases["o/plain"] = { tag_name: "v1.0", assets: [{ name: "plain-1.0.AppImage", size: 1 }] };
	releases["o/arc"] = {
		tag_name: "v1.0",
		assets: [
			{ name: "arc-1.0-linux-x86_64.zip", size: 0 },
			{ name: "latest.json", size: 1 },
		],
	};
	const said = MESSAGES.updatesItself();
	expect((await suggest("o/el", ctx().c)).suggestions[0]?.also).toEqual([said]);
	expect((await suggest("o/ta", ctx().c)).suggestions[0]?.also).toEqual([said]);
	expect((await suggest("o/plain", ctx().c)).suggestions[0]?.also).toBeUndefined();
	expect((await suggest("o/arc", ctx().c)).suggestions[0]?.also ?? []).not.toContain(said);
});

test("a repo whose stems are all too short falls back to the repo name", async () => {
	releases["o/tool"] = { tag_name: "v1.0", assets: [{ name: "x86_64.AppImage", size: 1 }] };
	expect((await suggest("o/tool", ctx().c)).suggestions[0]?.spec).toMatchObject({ key: "tool", name: "tool" });
});

const none = { code: 1, stdout: "", stderr: "", timedOut: false };

const RG = "ripgrep-15.2.0-x86_64-unknown-linux-musl";

const ripgrep = async () => {
	bodies[`${RG}.tar.gz`] = await archive({
		[`${RG}/rg`]: "elf",
		[`${RG}/doc/rg.1`]: "man",
		[`${RG}/complete/_rg`]: "zsh",
	});
	releases["BurntSushi/ripgrep"] = {
		tag_name: "15.2.0",
		assets: [
			{ name: `${RG}.tar.gz`, size: 0 },
			{ name: "ripgrep-15.2.0-aarch64-unknown-linux-gnu.tar.gz", size: 1 },
			{ name: "ripgrep_15.2.0-1_amd64.deb", size: 1 },
		],
	};
};

test("an archive's programs are read from inside it: ripgrep ships rg", async () => {
	await ripgrep();
	onPath.rg = script(join(t.paths.home, ".cargo/bin/rg"), 'echo "ripgrep 15.1.0"');
	const r = await suggest("BurntSushi/ripgrep", ctx().c);
	expect(r.suggestions[0]).toMatchObject({
		spec: { key: "ripgrep", name: "ripgrep", kind: "archive", dest: "~/.cargo/bin/rg", bins: [`${RG}/rg`] },
		installed: "15.1.0",
		why: `Matched ${RG}.tar.gz for this machine. It installs rg. Found it installed at ~/.cargo/bin/rg.`,
	});
	// Nothing is kept.
	expect(readdirSync(join(t.paths.cache, "dl"))).toEqual([]);
});

test("a program the system's packages own is never the dest: Upkeep keeps its own in ~/.local/bin", async () => {
	await ripgrep();
	onPath.rg = script(join(t.dir, "usr/bin/rg"), 'echo "ripgrep 14.1.0"');
	const { c, calls } = ctx();
	const r = await suggest("BurntSushi/ripgrep", c);
	expect(r.suggestions[0]).toMatchObject({
		spec: { dest: "~/.local/bin/rg", bins: [`${RG}/rg`], install_if_missing: true },
		installed: null,
		why: `Matched ${RG}.tar.gz for this machine. It installs rg. A copy at ${onPath.rg} comes from the system's packages, so Upkeep will keep its own at ~/.local/bin/rg, which comes first on your PATH.`,
	});
	expect(r.suggestions[0]?.spec.sudo).toBeUndefined();
	// The system's copy is never run.
	expect(calls.some((x) => x.argv[0] === onPath.rg)).toBe(false);
});

test("a program in /usr/local stays where it is and is installed with sudo", async () => {
	await ripgrep();
	onPath.rg = script(join(t.dir, "usr/local/bin/rg"), 'echo "ripgrep 14.1.0"');
	const r = await suggest("BurntSushi/ripgrep", ctx().c);
	expect(r.suggestions[0]).toMatchObject({ spec: { dest: onPath.rg, sudo: true }, installed: "14.1.0" });
	expect(r.suggestions[0]?.spec.install_if_missing).toBeUndefined();
	expect(r.suggestions[0]?.why).toEndWith(`Found it installed at ${onPath.rg}.`);
});

test("a zip's programs are read too, the stem's program leads, and more than six are cut to the top or bin/", async () => {
	const files: Record<string, string> = { "tool/bin/tool": "elf", "tool/bin/helper": "elf", "tool/README": "x" };

	for (let i = 1; i <= 6; i++) {
		files[`tool/libexec/extra${i}`] = "elf";
	}

	bodies["tool-1.0-linux-x86_64.zip"] = await archive(files, true);
	releases["o/tool"] = { tag_name: "v1.0", assets: [{ name: "tool-1.0-linux-x86_64.zip", size: 0 }] };
	const r = await suggest("o/tool", ctx().c);
	expect(r.suggestions[0]?.spec).toMatchObject({
		dest: "~/.local/bin/tool",
		bins: ["tool/bin/tool", "tool/bin/helper"],
	});
	expect(r.suggestions[0]?.why).toContain(
		"It installs tool, helper. The archive holds 8 programs; only the first 6 are listed.",
	);
	expect(readdirSync(join(t.paths.cache, "dl"))).toEqual([]);
});

// Canop/broot's zip holds ten builds: a table listing them all is refused at every install, for the arm64 program in it.
test("of an archive holding builds for several machines, one program per name is kept: one this machine can start", async () => {
	bodies["tool_1.0.zip"] = await archive(
		{
			"aarch64-unknown-linux-gnu/tool": "elf:183",
			"armv7-unknown-linux-gnueabihf/tool": "elf:40",
			"x86_64-linux-android/tool": "elf:62:/no/such/linker64",
			"x86_64-unknown-linux-gnu/tool": "elf:62",
			"x86_64-unknown-linux-musl/tool": "elf:62",
		},
		true,
	);
	releases["o/tool"] = { tag_name: "v1.0", assets: [{ name: "tool_1.0.zip", size: 0 }] };
	const x86 = await suggest("o/tool", ctx().c);
	expect(x86.suggestions[0]?.spec.bins).toEqual(["x86_64-unknown-linux-gnu/tool"]);
	expect(x86.suggestions[0]?.why).toContain("It installs tool.");
	bodies["tool_1.0_aarch64.zip"] = bodies["tool_1.0.zip"] ?? new Uint8Array();
	releases["o/tool"] = { tag_name: "v1.0", assets: [{ name: "tool_1.0_aarch64.zip", size: 0 }] };
	const arm = await suggest("o/tool", { ...ctx().c, arch: "aarch64" });
	expect(arm.suggestions[0]?.spec.bins).toEqual(["aarch64-unknown-linux-gnu/tool"]);
});

test("a build for another machine under its own name is left out, and a program that merely starts nowhere here is not", async () => {
	bodies["kit-1.0-linux.tar.gz"] = await archive({
		"kit-amd64": "elf:62",
		"kit-arm64": "elf:183",
		"kit-extra": "elf:62:/no/such/loader",
		"kit-old": "elf:3",
	});
	releases["o/kit"] = { tag_name: "v1.0", assets: [{ name: "kit-1.0-linux.tar.gz", size: 0 }] };
	const r = await suggest("o/kit", ctx().c);
	expect(r.suggestions[0]?.spec.bins).toEqual(["kit-amd64", "kit-extra", "kit-old"]);
});

// gping, lychee, presenterm: the gnu build of today is made on Ubuntu 24.04, and Debian 12 cannot start it.
test("when the default build needs a newer system than this one, the static build beside it is taken, unless the file was chosen", async () => {
	const gnu = "tool-1.0-x86_64-unknown-linux-gnu.tar.gz";
	const musl = "tool-1.0-x86_64-unknown-linux-musl.tar.gz";
	bodies[gnu] = await archive({ tool: "elf:62::GLIBC_9.9" });
	bodies[musl] = await archive({ tool: "elf:62" });
	releases["o/tool"] = {
		tag_name: "v1.0",
		assets: [
			{ name: gnu, size: 0 },
			{ name: musl, size: 0 },
		],
	};

	const asset = async (chosen?: string) =>
		(await suggest("o/tool", ctx().c, chosen)).suggestions[0]?.spec.asset ?? "none";

	expect(musl).toMatch(new RegExp(await asset()));
	expect(gnu).toMatch(new RegExp(await asset(gnu)));
	bodies[gnu] = await archive({ tool: "elf:62::GLIBC_2.2.5" });
	expect(gnu).toMatch(new RegExp(await asset()));
});

test("an archive with no program in it is refused, and a scan never opens one", async () => {
	bodies["docs-1.0-x86_64.tar.gz"] = await archive({ "docs/README": "x", "docs/run.sh": "#!/bin/sh" });
	releases["o/docs"] = { tag_name: "v1.0", assets: [{ name: "docs-1.0-x86_64.tar.gz", size: 0 }] };
	expect((await suggest("o/docs", ctx().c)).problem).toBe(
		"docs-1.0-x86_64.tar.gz holds no program Upkeep can install.",
	);
	await ripgrep();
	const bin = join(t.paths.home, ".local/bin");
	elf(join(bin, "ripgrep"));
	searches.ripgrep = [{ name: "ripgrep", full_name: "BurntSushi/ripgrep", stargazers_count: 50_000 }];
	fetched = [];
	const { c, calls } = ctx();
	const r = await scan(c);
	expect(r.suggestions[0]?.spec.bins).toEqual(["ripgrep"]);
	expect(fetched.some((u) => u.startsWith("https://dl.test/"))).toBe(false);
	expect(calls.filter((x) => !["uv", "pipx", "npm"].includes(x.argv[0] ?? "") && !LISTS.has(x.argv[0] ?? ""))).toEqual(
		[],
	);
});

test("examples: what the owner gets for six repos", async () => {
	await ripgrep();
	releases["jesseduffield/lazygit"] = lazygitRelease;
	bodies["lazygit_0.66.3_linux_x86_64.tar.gz"] = await archive({ lazygit: "elf", LICENSE: "MIT", "README.md": "x" });
	releases["obsidianmd/obsidian-releases"] = {
		tag_name: "v1.9.4",
		assets: [
			{ name: "Obsidian-1.9.4.AppImage", size: 1 },
			{ name: "obsidian_1.9.4_amd64.deb", size: 1 },
			{ name: "Obsidian-1.9.4-arm64.AppImage", size: 1 },
			{ name: "obsidian-1.9.4.tar.gz", size: 1 },
		],
	};

	// rustdesk is a dpkg install, outside the home folder; nothing else is on disk. Its file is the test's own, so the
	// machine the test runs on need not have it. Only tar runs for real, on the test's own archives.
	const rustdesk = join(t.dir, "usr/bin/rustdesk");
	script(rustdesk, "");

	const rec = recordingRun(t.paths, (argv) => {
		if (argv[0] === "tar" || argv[0] === "unzip") {
			return undefined;
		}

		if (argv[0] === "which") {
			return argv[1] === "rustdesk" ? ok(`${rustdesk}\n`) : argv[1] === "dpkg" ? ok("/usr/bin/dpkg\n") : none;
		}

		return argv[0] === rustdesk ? ok("1.5.1\n") : none;
	});

	const c: DiscoverCtx = { ...ctx().c, run: rec.run };
	const out: Array<string> = [];

	for (const repo of [
		"sharkdp/fd",
		"zen-browser/desktop",
		"rustdesk/rustdesk",
		"obsidianmd/obsidian-releases",
		"jesseduffield/lazygit",
		"BurntSushi/ripgrep",
	]) {
		// oxlint-disable-next-line no-await-in-loop -- in order, for a stable listing
		const spec = (await suggest(repo, c)).suggestions[0]?.spec;

		if (spec) {
			out.push(tomlTable(spec));
		}
	}

	expect(out.join("\n")).toBe(`[apps.fd]
name = "fd"
kind = "archive"
repo = "sharkdp/fd"
asset = '^fd-.*-x86_64-unknown-linux-gnu\\.tar\\.gz$'
dest = "~/.local/bin/fd"
bins = ["fd-v10.5.2-x86_64-unknown-linux-gnu/fd"]
install_if_missing = true

[apps.zen]
name = "Zen Browser"
kind = "appimage"
repo = "zen-browser/desktop"
asset = '^zen-x86_64\\.AppImage$'
dest = "~/.local/bin/zen.AppImage"
install_if_missing = true

[apps.rustdesk]
name = "rustdesk"
kind = "deb"
repo = "rustdesk/rustdesk"
asset = '^rustdesk-[0-9][0-9A-Za-z.]*-x86_64\\.deb$'
dest = "${rustdesk}"
sudo = true

[apps.obsidian]
name = "Obsidian"
kind = "appimage"
repo = "obsidianmd/obsidian-releases"
asset = '^Obsidian-[0-9][0-9A-Za-z.]*\\.AppImage$'
dest = "~/.local/bin/obsidian.AppImage"
install_if_missing = true

[apps.lazygit]
name = "lazygit"
kind = "archive"
repo = "jesseduffield/lazygit"
asset = '^lazygit_.*_linux_x86_64\\.tar\\.gz$'
dest = "~/.local/bin/lazygit"
bins = ["lazygit"]
install_if_missing = true

[apps.ripgrep]
name = "ripgrep"
kind = "archive"
repo = "BurntSushi/ripgrep"
asset = '^ripgrep-.*-x86_64-unknown-linux-musl\\.tar\\.gz$'
dest = "~/.local/bin/rg"
bins = ["${RG}/rg"]
install_if_missing = true
`);
	expect(
		rec.calls
			.filter(
				(x) =>
					!["which", "tar", "unzip", "findmnt", "uv", "pipx", "npm"].includes(x.argv[0] ?? "") &&
					!LISTS.has(x.argv[0] ?? ""),
			)
			.map((x) => x.argv[0]),
	).toEqual([rustdesk]);
});

test("a .deb is offered only where dpkg is: without it, a release of only a .deb runs nothing here", async () => {
	releases["o/debonly"] = { tag_name: "v1.0", assets: [{ name: "debonly_1.0_amd64.deb", size: 1 }] };
	expect((await suggest("o/debonly", ctx().c)).suggestions[0]?.spec.kind).toBe("deb");
	onPath = {};
	expect((await suggest("o/debonly", ctx().c)).problem).toBe(
		"No asset of o/debonly's latest release runs on this machine.",
	);
});

test("an image-based system (read-only /usr) is offered no .deb or .rpm, though rpm is on its PATH", async () => {
	releases["o/rpmonly2"] = { tag_name: "v1.0", assets: [{ name: "rpmonly2-1.0.x86_64.rpm", size: 1 }] };
	onPath = { rpm: "/usr/bin/rpm" };
	expect((await suggest("o/rpmonly2", ctx().c)).suggestions[0]?.spec.kind).toBe("rpm");
	usrMount = "ro,relatime,seclabel\n";
	expect((await suggest("o/rpmonly2", ctx().c)).problem).toBe(
		"No asset of o/rpmonly2's latest release runs on this machine.",
	);
	// The same release with an AppImage beside its packages gives the AppImage.
	releases["o/both"] = {
		tag_name: "v1.0",
		assets: [
			{ name: "both-1.0.x86_64.rpm", size: 1 },
			{ name: "both_1.0_amd64.deb", size: 1 },
			{ name: "both-1.0-x86_64.AppImage", size: 1 },
		],
	};
	expect((await suggest("o/both", ctx().c)).suggestions[0]?.spec.kind).toBe("appimage");
});

test("an .rpm is offered only where rpm is, and wins over a .deb when only rpm is on PATH", async () => {
	releases["o/rpmonly"] = {
		tag_name: "v1.0",
		// A source rpm sits beside the binary one in many releases and is never offered.
		assets: [
			{ name: "rpmonly-1.0.src.rpm", size: 1 },
			{ name: "rpmonly-1.0.x86_64.rpm", size: 1 },
		],
	};
	onPath = { rpm: "/usr/bin/rpm" };
	const got = (await suggest("o/rpmonly", ctx().c)).suggestions[0];
	expect(got?.spec.kind).toBe("rpm");
	expect(got?.alternatives).toEqual([]);
	expect(got?.spec.sudo).toBe(true);
	expect(got?.spec.dest).toBe("/usr/bin/rpmonly");
	onPath = {};
	expect((await suggest("o/rpmonly", ctx().c)).problem).toBe(
		"No asset of o/rpmonly's latest release runs on this machine.",
	);
	releases["o/both"] = {
		tag_name: "v1.0",
		assets: [
			{ name: "both_1.0_amd64.deb", size: 1 },
			{ name: "both-1.0.x86_64.rpm", size: 1 },
		],
	};
	onPath = { rpm: "/usr/bin/rpm" };
	expect((await suggest("o/both", ctx().c)).suggestions[0]?.spec.kind).toBe("rpm");
	onPath = { dpkg: "/usr/bin/dpkg" };
	expect((await suggest("o/both", ctx().c)).suggestions[0]?.spec.kind).toBe("deb");
	// A Debian system with the rpm tool installed still takes the .deb, and an .rpm-only release runs nothing there.
	onPath = { dpkg: "/usr/bin/dpkg", rpm: "/usr/bin/rpm" };
	expect((await suggest("o/both", ctx().c)).suggestions[0]?.spec.kind).toBe("deb");
	expect((await suggest("o/rpmonly", ctx().c)).problem).toBe(
		"No asset of o/rpmonly's latest release runs on this machine.",
	);
});

test("a release with no file for this machine gets a source build drafted from its Cargo.toml, as a guess", async () => {
	releases["o/tool"] = { tag_name: "v1.2.0", assets: [{ name: "tool-1.2.0-aarch64-apple-darwin.tar.gz", size: 1 }] };
	roots["o/tool"] = {
		"Cargo.toml": '[package]\nname = "tool-cli"\nversion = "1.2.0"\n\n[[bin]]\nname = "tl"\npath = "src/main.rs"\n',
		Makefile: "",
		src: "",
	};
	onPath.cargo = "/home/x/.cargo/bin/cargo";
	const s = (await suggest("o/tool", ctx().c)).suggestions[0];
	expect(s?.spec).toEqual({
		key: "tl",
		name: "tool",
		kind: "source",
		repo: "o/tool",
		dest: "~/.local/bin/tl",
		build: ["cargo install --locked --path . --root ~/.local"],
		install_if_missing: true,
	});
	expect(s?.confidence).toBe("guess");
	expect(s?.latest).toBe("1.2.0");
	expect(s?.problem).toBeUndefined();
	expect(s?.why).toBe(
		"No file of this release runs on this machine, so Upkeep drafted a source build from its Cargo.toml. Read the steps before adding it. Nothing is installed at ~/.local/bin/tl yet, so Install will put it there.",
	);
});

test("a drafted CMake build installs under /usr/local with sudo, and says when its tool is missing", async () => {
	releases["o/thing"] = { tag_name: "v2.0", assets: [] };
	roots["o/thing"] = { "CMakeLists.txt": "", "README.md": "" };
	onPath.sudo = "/usr/bin/sudo";
	const s = (await suggest("o/thing", ctx().c)).suggestions[0];
	expect(s?.spec.build?.[0]).toBe("cmake -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=/usr/local");
	expect(s?.spec.sudo).toBe(true);
	expect(s?.spec.dest).toBe(join(t.dir, "usr/local/bin/thing"));
	expect(s?.problem).toBe("Building it needs cmake, which is not installed.");
	expect(s?.why).toContain(
		"It takes the program to be thing, after the repo; change the path if the build installs another name.",
	);
	onPath.cmake = "/usr/bin/cmake";
	expect((await suggest("o/thing", ctx().c)).suggestions[0]?.problem).toBeUndefined();
});

test("a repo with no build file Upkeep knows still says no file runs here", async () => {
	releases["o/plain"] = { tag_name: "v1.0", assets: [] };
	roots["o/plain"] = { "README.md": "", "build.zig": "" };
	expect((await suggest("o/plain", ctx().c)).problem).toBe(
		"No asset of o/plain's latest release runs on this machine.",
	);
});

test("a drafted build replaces only the copy where it installs: a stray one elsewhere would pass the check", async () => {
	releases["o/thing"] = { tag_name: "v2.0", assets: [] };
	roots["o/thing"] = { "CMakeLists.txt": "" };
	onPath.cmake = "/usr/bin/cmake";
	onPath.thing = join(t.paths.home, ".local/bin/thing");
	const s = (await suggest("o/thing", ctx().c)).suggestions[0];
	expect(s?.spec.dest).toBe(join(t.dir, "usr/local/bin/thing"));
	// The copy in the home folder runs first on PATH, so the card says to remove it.
	expect(s?.why).toContain(
		"A copy at ~/.local/bin/thing runs first on your PATH; remove it once the build is in, or it keeps running instead.",
	);
	onPath.thing = "/usr/bin/thing";
	expect((await suggest("o/thing", ctx().c)).suggestions[0]?.why).not.toContain("runs first on your PATH");
});

test("a catalogue app with no release file here gets the drafted build as a guess, not its own table as sure", async () => {
	releases["o/cat"] = { tag_name: "v1.0", assets: [{ name: "cat-1.0-aarch64.tar.gz", size: 1 }] };
	roots["o/cat"] = { "go.mod": "module example.com/cat\n" };
	onPath.go = "/usr/bin/go";

	const entry: AppSpec = {
		key: "cat",
		name: "Cat",
		kind: "archive",
		repo: "o/cat",
		asset: "x86_64",
		dest: "~/.local/bin/cat",
	};

	const s = (await suggest("cat", { ...ctx().c, catalogue: [entry] })).suggestions[0];
	expect(s?.spec.kind).toBe("source");
	expect(s?.confidence).toBe("guess");
	expect(s?.source).toBe("repo");
});

test("a catalogue table stays sure when the release's best file is of another kind than the table's", async () => {
	// The table names the archive, so that is the asset opened, not the AppImage the plan would rank first.
	bodies["both-1.0-x86_64-linux.tar.gz"] = await archive({ "both/both": "elf" });
	releases["o/both"] = {
		tag_name: "v1.0",
		assets: [
			{ name: "both-1.0-x86_64.AppImage", size: 1 },
			{ name: "both-1.0-x86_64-linux.tar.gz", size: 1 },
		],
	};

	const entry: AppSpec = {
		key: "both",
		name: "Both",
		kind: "archive",
		repo: "o/both",
		asset: String.raw`tar\.gz$`,
		dest: "~/.local/bin/both",
	};

	const s = (await suggest("both", { ...ctx().c, catalogue: [entry] })).suggestions[0];
	expect(s?.spec.kind).toBe("archive");
	expect(s?.source).toBe("catalogue");
	expect(s?.asset?.name).toBe("both-1.0-x86_64-linux.tar.gz");
	// Nothing at the table's dest: it lands in Ready to install.
	expect(s?.spec.install_if_missing).toBe(true);
});

test("a catalogue table that follows pre-releases is added from the release a check would take, not the latest", async () => {
	releases["o/pre"] = { tag_name: "v1.2", assets: [{ name: "latest-linux.yml", size: 1 }] };

	const entry: AppSpec = {
		key: "pre",
		name: "Pre",
		kind: "file",
		repo: "o/pre",
		asset: "^pre-linux-x86_64$",
		dest: "~/.local/bin/pre",
	};

	const file = { name: "pre-linux-x86_64", size: 1, browser_download_url: "https://dl.test/pre-linux-x86_64" };

	const fetch: FetchLike = (url, init) =>
		url.includes("/repos/o/pre/releases?")
			? Promise.resolve(
					Response.json([
						{ tag_name: "v1.2", assets: [] },
						{ tag_name: "v1.1", assets: [file] },
					]),
				)
			: fakeFetch(url, init);

	const c = { ...ctx().c, fetch };

	const s = (await suggest("pre", { ...c, catalogue: [{ ...entry, prerelease: true }] })).suggestions[0];
	expect(s).toMatchObject({ latest: "1.1", asset: { name: "pre-linux-x86_64" }, source: "catalogue" });
	// Without the mark the latest release is the one a check reads, so it is still the one that decides.
	expect((await suggest("pre", { ...c, catalogue: [entry] })).problem).toContain("runs on this machine");
});

test("a catalogue table for a .deb, on a machine that takes no .deb, gives the same repo's AppImage instead", async () => {
	releases["o/pkgapp"] = {
		tag_name: "v2.0",
		assets: [
			{ name: "pkgapp-2.0-x86_64.deb", size: 1 },
			{ name: "pkgapp-2.0-x86_64.AppImage", size: 1 },
		],
	};

	const entry: AppSpec = {
		key: "pkgapp",
		name: "PkgApp",
		kind: "deb",
		repo: "o/pkgapp",
		asset: String.raw`x86_64\.deb$`,
		dest: "/usr/bin/pkgapp",
		sudo: true,
	};

	// With dpkg the tested table answers.
	onPath = { dpkg: "/usr/bin/dpkg" };
	expect((await suggest("pkgapp", { ...ctx().c, catalogue: [entry] })).suggestions[0]?.spec.kind).toBe("deb");
	// An image-based system (rpm on PATH, /usr read-only) and a plain Fedora (no dpkg) both get the AppImage.
	onPath = { rpm: "/usr/bin/rpm" };
	usrMount = "ro,relatime\n";
	const s = (await suggest("pkgapp", { ...ctx().c, catalogue: [entry] })).suggestions[0];
	expect(s?.spec.kind).toBe("appimage");
	expect(s?.asset?.name).toBe("pkgapp-2.0-x86_64.AppImage");
	usrMount = "rw,relatime\n";
	expect((await suggest("pkgapp", { ...ctx().c, catalogue: [entry] })).suggestions[0]?.spec.kind).toBe("appimage");
	// A machine that takes the .deb keeps the table's own answer when its pattern matches nothing: no quiet swap.
	onPath = { dpkg: "/usr/bin/dpkg" };
	const renamed = { ...entry, asset: String.raw`amd64-v3\.deb$` };
	expect((await suggest("pkgapp", { ...ctx().c, catalogue: [renamed] })).problem).toBe(
		String.raw`No release asset matches amd64-v3\.deb$.`,
	);
	onPath = { rpm: "/usr/bin/rpm" };
	// A release of only the .deb still says nothing runs here.
	releases["o/pkgapp"] = { tag_name: "v2.0", assets: [{ name: "pkgapp-2.0-x86_64.deb", size: 1 }] };
	expect((await suggest("pkgapp", { ...ctx().c, catalogue: [entry] })).problem).toContain("runs on this machine");
});

test("a catalogue table: no matching release file is a problem, a picked file keeps a version wildcard, and version_args probe", async () => {
	releases["o/pick"] = {
		tag_name: "v1.2.0",
		assets: [
			{ name: "pick-1.2.0-x86_64.AppImage", size: 1 },
			{ name: "pick-v1.2.0-x86_64-linux.tar.gz", size: 1 },
		],
	};
	bodies["pick-v1.2.0-x86_64-linux.tar.gz"] = await archive({ "pick/pick": "elf" });

	const entry: AppSpec = {
		key: "pick",
		name: "Pick",
		kind: "archive",
		repo: "o/pick",
		asset: String.raw`musl\.tar\.gz$`,
		dest: "~/.local/bin/pick",
		bins: ["pick"],
		version_args: ["version", "-s"],
	};

	const c = { ...ctx().c, catalogue: [entry] };
	// The table names a musl build this release does not ship: no other file stands in for it.
	expect((await suggest("pick", c)).problem).toBe(String.raw`No release asset matches musl\.tar\.gz$.`);
	// The table names a file the release has but this machine cannot take: that is what it says.
	const sz = { ...entry, asset: String.raw`\.7z$` };
	releases["o/pick"]?.assets.push({ name: "pick-1.2.0-x86_64-linux.7z", size: 1 });
	expect((await suggest("pick", { ...ctx().c, catalogue: [sz] })).problem).toBe(
		"No asset of o/pick's latest release runs on this machine. Its Linux builds are .7z archives, which Upkeep cannot open yet.",
	);
	releases["o/pick"]?.assets.pop();
	// The person picks the archive in the window: the table keeps a pattern that still matches next release.
	const picked = (await suggest("pick", c, "pick-v1.2.0-x86_64-linux.tar.gz")).suggestions[0];
	expect(picked?.spec.asset).not.toContain("1.2.0");
	expect(new RegExp(picked?.spec.asset ?? "^$").test("pick-v1.3.0-x86_64-linux.tar.gz")).toBe(true);
	// Installed already: the version probe uses the table's own arguments.
	const bin = join(t.paths.home, ".local/bin/pick");
	elf(bin);
	const rec = ctx();
	await suggest("pick", { ...rec.c, catalogue: [{ ...entry, asset: String.raw`linux\.tar\.gz$` }] });
	expect(rec.calls.some((x) => x.argv[0] === bin && x.argv[1] === "version" && x.argv[2] === "-s")).toBe(true);
	// A table with probe = false never runs the installed program, and its version stays unread.
	const quiet = ctx();

	const s = await suggest("pick", {
		...quiet.c,
		catalogue: [{ ...entry, asset: String.raw`linux\.tar\.gz$`, probe: false }],
	});

	expect(quiet.calls.some((x) => x.argv[0] === bin)).toBe(false);
	expect(s.suggestions[0]).toMatchObject({ installed: null, spec: { probe: false } });
});

test("a program where two catalogue tables install is not taken for either: one app would be replaced by the other", async () => {
	const release = {
		tag_name: "v1.2.0",
		assets: [{ name: "twin-1.2.0-x86_64-linux", size: 1 }],
	};

	releases["o/twin"] = release;
	releases["p/twin"] = release;

	const one: AppSpec = {
		key: "one",
		name: "One",
		kind: "file",
		repo: "o/twin",
		asset: "linux$",
		dest: "~/.local/bin/twin",
	};

	const two: AppSpec = { ...one, key: "two", name: "Two", repo: "p/twin" };
	const bin = join(t.paths.home, ".local/bin/twin");
	elf(bin);
	expect((await suggest(bin, { ...ctx().c, catalogue: [one] })).suggestions[0]).toMatchObject({ spec: { key: "one" } });

	const both = (await suggest(bin, { ...ctx().c, catalogue: [one, two] })).suggestions[0];
	expect(both?.problem).toBe(MESSAGES.unknownSource("twin"));
	expect(both?.spec.repo).toBeUndefined();
});

test("a crate cargo installed into a scanned folder is offered once, as cargo's table; an npm name does not hide a program", async () => {
	elf(join(t.paths.home, ".local/bin/freeze"));
	await Bun.write(
		join(t.paths.home, ".cargo/.crates2.json"),
		JSON.stringify({
			installs: { "freeze 1.0.0 (registry+https://github.com/rust-lang/crates.io-index)": { bins: ["freeze"] } },
		}),
	);
	expect((await scan(ctx().c)).suggestions.map((x) => [x.spec.key, x.spec.kind])).toEqual([["freeze", "command"]]);
	rmSync(join(t.paths.home, ".cargo"), { recursive: true });
	managers.npm = JSON.stringify({ dependencies: { freeze: { version: "1.0.0" } } });
	expect((await scan(ctx().c)).suggestions.map((x) => x.spec.kind).toSorted()).toEqual(["command", "file"]);
});

test("Add app from a GitLab link, a Codeberg repo and a self-hosted forge a table already names", async () => {
	const forges: FetchLike = async (url, init) => {
		fetched.push(url);

		if (url.startsWith("https://gitlab.com/api/v4/projects/gitlab-org%2Fgitlab-runner/")) {
			return Response.json(gitlabRelease);
		}

		if (url.startsWith("https://codeberg.org/api/v1/repos/forgejo/forgejo/")) {
			return Response.json(codebergRelease);
		}

		if (url.startsWith("https://git.example.org/api/v1/repos/me/forgejo/")) {
			return Response.json(codebergRelease);
		}

		if (url.startsWith("https://gitlab.com/api/")) {
			return new Response('{"message":"404 Not Found"}', { status: 404 });
		}

		return fakeFetch(url, init);
	};

	const runner = await suggest("https://gitlab.com/gitlab-org/gitlab-runner/-/releases", { ...ctx().c, fetch: forges });
	expect(runner.suggestions[0]?.spec).toMatchObject({
		kind: "file",
		repo: "gitlab.com/gitlab-org/gitlab-runner",
		asset: "^gitlab-runner-linux-amd64$",
		dest: "~/.local/bin/gitlab-runner",
	});
	expect(runner.suggestions[0]?.spec.forge).toBeUndefined();
	const forgejo = await suggest("codeberg.org/forgejo/forgejo", { ...ctx().c, fetch: forges });
	expect(forgejo.suggestions[0]?.spec).toMatchObject({
		kind: "file",
		repo: "codeberg.org/forgejo/forgejo",
		name: "forgejo",
	});
	expect(forgejo.suggestions[0]?.latest).toBe("17.0.1");
	expect(await suggest("https://gitlab.com/no/such", { ...ctx().c, fetch: forges })).toEqual({
		suggestions: [],
		problem: "gitlab.com/no/such has no published release.",
	});

	const known: AppSpec = {
		key: "other",
		name: "Other",
		kind: "file",
		repo: "git.example.org/me/other",
		forge: "gitea",
		asset: "x",
		dest: "~/x",
	};

	const own = await suggest("https://git.example.org/me/forgejo", { ...ctx([known]).c, fetch: forges });
	expect(own.suggestions[0]?.spec).toMatchObject({ repo: "git.example.org/me/forgejo", forge: "gitea" });
	expect(await suggest("https://git.example.org/me/forgejo", { ...ctx().c, fetch: forges })).toEqual({
		suggestions: [],
		problem: BAD_INPUT,
	});
	// No GitHub contents listing is asked of another forge: a drafted build is GitHub's alone.
	expect(fetched.some((u) => u.includes("/contents"))).toBe(false);
});

/** The asset names machineAssets keeps for an aarch64 machine, best first. */
const onArm = (list: Array<string>) =>
	machineAssets(
		list.map((name) => ({ name, url: "", size: 1, digest: null })),
		[],
		"aarch64",
	).candidates.map((c) => c.asset.name);

test("on aarch64 the asset filter keeps only builds that name aarch64 or arm64, on five real releases", () => {
	expect(onArm(names(fdRelease).map((a) => a.name))).toEqual([
		"fd-v10.5.2-aarch64-unknown-linux-gnu.tar.gz",
		"fd-v10.5.2-aarch64-unknown-linux-musl.tar.gz",
		"fd_10.5.2_arm64.deb",
		"fd-musl_10.5.2_arm64.deb",
	]);
	expect(onArm(catalogueAssets.ripgrep.assets)).toEqual([
		"ripgrep-15.2.0-aarch64-unknown-linux-gnu.tar.gz",
		"ripgrep-15.2.0-aarch64-unknown-linux-musl.tar.gz",
	]);
	expect(onArm(names(lazygitRelease).map((a) => a.name))).toEqual(["lazygit_0.66.3_linux_arm64.tar.gz"]);
	const zen = machineAssets(names(zenRelease), [], "aarch64");
	expect(zen.candidates.map((c) => c.asset.name)).toEqual(["zen-aarch64.AppImage", "zen.linux-aarch64.tar.xz"]);
	expect(zen.unopened).toBe(false);
	// The unsigned archive names no architecture: on an arm64 machine that is an x86_64 build, so it is left out.
	expect(machineAssets(names(rustdeskRelease), [], "aarch64").candidates.map((c) => [c.asset.name, c.kind])).toEqual([
		["rustdesk-1.5.1-aarch64.AppImage", "appimage"],
		["rustdesk-1.5.1-aarch64.deb", "deb"],
		["rustdesk-1.5.1-0.aarch64.rpm", "rpm"],
		["rustdesk-1.5.1-0.aarch64-suse.rpm", "rpm"],
	]);
	expect(machineAssets(names(rustdeskRelease), ["rpm"], "aarch64").candidates[0]?.asset.name).toBe(
		"rustdesk-1.5.1-0.aarch64.rpm",
	);
	// x86_64 in any spelling, 32-bit arm and a bare name are out; a package for every architecture is in.
	expect(
		onArm([
			"t-x86_64.tar.gz",
			"t_amd64.deb",
			"t-linux-x64.zip",
			"t-armhf.tar.gz",
			"t-armv7.tar.gz",
			"t.tar.gz",
			"t_1.0_all.deb",
			"t-1.0.noarch.rpm",
			"t-linux-arm64.tar.gz",
		]),
	).toEqual(["t-linux-arm64.tar.gz", "t_1.0_all.deb", "t-1.0.noarch.rpm"]);
});

const FD_ARM: AppSpec = {
	...nth(CATALOGUE, 0),
	asset_aarch64: String.raw`aarch64-unknown-linux-gnu\.tar\.gz$`,
};

/** The fd aarch64 archives as real tarballs, so a lookup inside finds the program. */
async function fdArm() {
	for (const libc of ["gnu", "musl"]) {
		const top = `fd-v10.5.2-aarch64-unknown-linux-${libc}`;
		// oxlint-disable-next-line no-await-in-loop -- both archives share one temp tree
		bodies[`${top}.tar.gz`] = await archive({ [`${top}/fd`]: "elf" });
	}
}

test("on aarch64 a catalogue table's aarch64 pattern picks the file, and a picked file is kept in that field", async () => {
	await fdArm();
	const c = { ...ctx().c, catalogue: [FD_ARM], arch: "aarch64" as const };
	const r = await suggest("fd", c);
	expect(r.problem).toBeUndefined();
	expect(r.suggestions[0]).toMatchObject({
		spec: FD_ARM,
		source: "catalogue",
		asset: { name: "fd-v10.5.2-aarch64-unknown-linux-gnu.tar.gz" },
		alternatives: ["fd-v10.5.2-aarch64-unknown-linux-musl.tar.gz", "fd_10.5.2_arm64.deb", "fd-musl_10.5.2_arm64.deb"],
	});
	const picked = await suggest("fd", c, "fd-v10.5.2-aarch64-unknown-linux-musl.tar.gz");
	expect(picked.suggestions[0]?.spec).toEqual({
		...FD_ARM,
		install_if_missing: true,
		asset_aarch64: String.raw`^fd-.*-aarch64-unknown-linux-musl\.tar\.gz$`,
	});
	// The same table on an x86_64 machine still takes its x86_64 pattern.
	const x86 = await suggest("fd", { ...ctx().c, catalogue: [FD_ARM] });
	expect(x86.suggestions[0]?.asset?.name).toBe("fd-v10.5.2-x86_64-unknown-linux-gnu.tar.gz");
});

test("on aarch64 a catalogue table with no aarch64 pattern is not offered, and nothing is looked up", async () => {
	const c = { ...ctx().c, catalogue: CATALOGUE, arch: "aarch64" as const };
	expect(await suggest("fd", c)).toEqual({
		suggestions: [],
		problem: "The table for fd names no release file for aarch64 machines.",
	});
	expect(fetched).toEqual([]);
	// A command table names no release file and is offered on any machine.
	expect((await suggest("claude", c)).suggestions[0]?.spec).toEqual(CATALOGUE[1]);
});

test("on aarch64 an app added by repo keeps its pattern as asset_aarch64, named without the architecture", async () => {
	await fdArm();
	const r = await suggest("sharkdp/fd", { ...ctx().c, arch: "aarch64" });
	const spec = r.suggestions[0]?.spec;
	expect(spec).toMatchObject({
		key: "fd",
		name: "fd",
		asset_aarch64: String.raw`^fd-.*-aarch64-unknown-linux-gnu\.tar\.gz$`,
	});
	expect(spec?.asset).toBeUndefined();
	expect(spec && tomlTable(spec)).toContain(String.raw`asset_aarch64 = '^fd-.*-aarch64-unknown-linux-gnu\.tar\.gz$'`);
});

test("on arm64 a file's name loses its arm suffix too, and a file naming arm64 beside another arch is no arm64 build", () => {
	expect(bareName("/home/owner/bin/tool-linux-arm64.AppImage")).toBe("tool");
	expect(bareName("rustdesk-aarch64.AppImage")).toBe("rustdesk");
	expect(bareName("tool-linux-x86_64.AppImage")).toBe("tool");
	const asset = (name: string) => ({ name, url: "", size: 1, digest: null });

	const names = machineAssets(
		[
			asset("tool-arm64-armv7-bundle.tar.gz"),
			asset("tool-linux-arm64.tar.gz"),
			asset("tool-i686-arm64.tar.gz"),
			asset("tool-x86_64-arm64-universal.tar.gz"),
			// armv8 is arm64 itself, and x64 inside a word names nothing.
			asset("other-linux-aarch64-armv8.tar.gz"),
			asset("third-arm64-x64ffmpeg.tar.gz"),
		],
		[],
		"aarch64",
	).candidates.map((c) => c.asset.name);

	expect(names.toSorted()).toEqual([
		"other-linux-aarch64-armv8.tar.gz",
		"third-arm64-x64ffmpeg.tar.gz",
		"tool-linux-arm64.tar.gz",
	]);
});

test("scan takes a catalogue app found at its table's dest from the catalogue, and not the programs its archive brings", async () => {
	releases["sharkdp/fd"] = {
		tag_name: "v10.0.0",
		assets: [{ name: "fd-v10.0.0-x86_64-unknown-linux-gnu.tar.gz", size: 2_000_000 }],
	};
	const entry: AppSpec = { ...nth(CATALOGUE, 0), bins: ["fd-x/fd", "fd-x/fdx"] };
	elf(join(t.paths.home, ".local/bin/fd"));
	elf(join(t.paths.home, ".local/bin/fdx"));
	const { c, calls } = ctx();
	const r = await scan({ ...c, catalogue: [entry] });
	expect(r.suggestions.map((s) => [s.spec.key, s.confidence, s.source, s.spec.asset, s.path])).toEqual([
		["fd", "sure", "scan", entry.asset, join(t.paths.home, ".local/bin/fd")],
	]);
	// The table is the catalogue's, so no name search was spent on it; nothing was downloaded and nothing found ran.
	expect(fetched.some((u) => u.includes("/search/") || u.startsWith("https://dl.test/"))).toBe(false);
	expect(calls.some((x) => x.argv.some((a) => a.includes(".local/bin/fd")))).toBe(false);
});

test("a catalogue app found through latest (json:) with nothing at its dest lands in Ready to install", async () => {
	const cursor: AppSpec = {
		key: "cursor",
		name: "Cursor",
		kind: "appimage",
		asset: String.raw`\.AppImage$`,
		dest: "~/.local/bin/cursor.appimage",
		latest: "json:https://api.test/cursor",
	};

	const ask = () => suggest("cursor", { ...ctx().c, catalogue: [cursor] });
	expect((await ask()).suggestions[0]?.spec.install_if_missing).toBe(true);
	// Installed already: the table stays as the catalogue wrote it.
	elf(join(t.paths.home, ".local/bin/cursor.appimage"), { image: true });
	expect((await ask()).suggestions[0]?.spec.install_if_missing).toBeUndefined();
});

test("a catalogue app GitHub refuses the release of keeps its tested table, and the scan goes on", async () => {
	const bin = join(t.paths.home, ".local/bin");
	elf(join(bin, "fd"));
	elf(join(bin, "zzz"));
	const { c } = ctx();

	const limited: FetchLike = async (url, init) =>
		url.includes("/releases/latest")
			? new Response('{"message":"API rate limit exceeded"}', { status: 403 })
			: fakeFetch(url, init);

	const r = await scan({ ...c, fetch: limited, catalogue: CATALOGUE });
	expect(r.suggestions.map((s) => [s.path, s.confidence, s.latest, s.problem])).toEqual([
		[join(bin, "fd"), "sure", null, undefined],
		[join(bin, "zzz"), "guess", null, MESSAGES.unknownSource("zzz")],
	]);
	expect(r.note).toBe(MESSAGES.scanLimitedSignedOut());
});

test("a clone build not installed yet lands in Ready to install; a tool that updates itself says it shows up once installed", async () => {
	const tmux: AppSpec = {
		key: "tmux",
		name: "tmux",
		kind: "source",
		repo: "tmux/tmux",
		dest: "/nonexistent/upkeep-test/tmux",
		build: ["make"],
	};

	const claude = CATALOGUE[1];

	if (!claude) {
		throw new Error("no claude table");
	}

	const c = { ...ctx().c, catalogue: [tmux, claude] };
	expect((await suggest("tmux", c)).suggestions[0]?.spec.install_if_missing).toBe(true);
	// claude is not on the fake PATH.
	const tool = (await suggest("claude", c)).suggestions[0];
	expect(tool?.spec.install_if_missing).toBeUndefined();
	expect(tool?.why).toBe(`${CATALOGUE_WHY} ${MESSAGES.notInstalledYet("Claude Code")}`);
	onPath.claude = "/usr/bin/claude";
	expect((await suggest("claude", c)).suggestions[0]?.why).toBe(CATALOGUE_WHY);
});

test("a suggestion says what else keeps the app up to date, and can still be added", async () => {
	const zen: AppSpec = {
		key: "zen",
		name: "Zen Browser",
		kind: "appimage",
		asset: String.raw`\.AppImage$`,
		dest: "~/.local/bin/zen.appimage",
		latest: "json:https://api.test/zen",
	};

	systemLists.flatpak = "app.zen_browser.zen\tZen Browser\nio.github.other.App\tOther\n";
	systemLists.snap = "Name  Version  Rev  Tracking  Publisher  Notes\nzen-browser  1.0  1  latest/stable  x  -\n";
	const listed: AppSpec = { ...zen, key: "zen-old", name: "Zen (old table)" };
	const s = (await suggest("zen", { ...ctx([listed]).c, catalogue: [zen] })).suggestions[0];
	expect(s?.problem).toBeUndefined();
	expect(s?.also).toEqual([
		MESSAGES.alsoFlatpak("Zen Browser", "app.zen_browser.zen"),
		MESSAGES.alsoSnap("Zen Browser", "zen-browser"),
		MESSAGES.alsoSameDest("Zen (old table)"),
	]);
	// Nothing else installed: no note.
	systemLists = {};
	expect((await suggest("zen", { ...ctx().c, catalogue: [zen] })).suggestions[0]?.also).toBeUndefined();
});

test("a package app apt also knows from a repository says the system's updates install it too", async () => {
	expect(copiesOf("rustdesk", "RustDesk", { flatpaks: [], snaps: [] })).toEqual({ flatpak: null, snap: null });
	systemLists["apt-cache"] =
		"rustdesk:\n  Installed: 1.5.3\n  Version table:\n *** 1.5.3 500\n        500 https://repo.test/apt stable/main amd64 Packages\n        100 /var/lib/dpkg/status\n";
	const run = ctx().c.run;
	expect(await aptRepoHas({ run }, "rustdesk")).toBe(true);
	releases["rustdesk/rustdesk"] = {
		tag_name: "1.5.3",
		assets: [{ name: "rustdesk-1.5.3-x86_64.deb", size: 30_000_000 }],
	};

	const deb: AppSpec = {
		key: "rustdesk",
		name: "RustDesk",
		kind: "deb",
		repo: "rustdesk/rustdesk",
		asset: String.raw`^rustdesk-[0-9.]+-x86_64\.deb$`,
	};

	const said = async () => (await suggest("rustdesk", { ...ctx().c, catalogue: [deb] })).suggestions[0]?.also ?? [];
	expect(await said()).toContain(MESSAGES.alsoAptRepo("rustdesk"));
	systemLists["apt-cache"] =
		"rustdesk:\n  Installed: 1.5.3\n  Version table:\n *** 1.5.3 100\n        100 /var/lib/dpkg/status\n";
	expect(await aptRepoHas({ run }, "rustdesk")).toBe(false);
	expect(await said()).not.toContain(MESSAGES.alsoAptRepo("rustdesk"));
});

test("scan finds a catalogue package app installed outside home, at its table's dest", async () => {
	const dest = join(t.dir, "usr/bin/rd");
	elf(dest);
	releases["rustdesk/rustdesk"] = {
		tag_name: "1.5.3",
		assets: [{ name: "rustdesk-1.5.3-x86_64.deb", size: 30_000_000 }],
	};

	const deb: AppSpec = {
		key: "rustdesk",
		name: "RustDesk",
		kind: "deb",
		repo: "rustdesk/rustdesk",
		asset: String.raw`^rustdesk-[0-9.]+-x86_64\.deb$`,
		dest,
	};

	const r = await scan({ ...ctx().c, catalogue: [deb] });
	expect(r.suggestions.map((s) => [s.spec.key, s.source, s.path, s.confidence])).toEqual([
		["rustdesk", "scan", dest, "sure"],
	]);
	// Already in the list: not offered again.
	expect((await scan({ ...ctx([deb]).c, catalogue: [deb] })).suggestions).toEqual([]);
});

test("Add app names the program a tarball needs when the system lacks it", async () => {
	releases["o/needxz"] = { tag_name: "v1.0", assets: [{ name: "needxz-1.0-x86_64-linux.tar.xz", size: 3 }] };
	bodies["needxz-1.0-x86_64-linux.tar.xz"] = new Uint8Array([1, 2, 3]);
	const base = ctx().c;

	// GNU tar on a system without xz (Ubuntu's minimal images).
	const run = Object.assign(
		async (argv: Array<string>, opts?: Parameters<typeof base.run>[1]) =>
			argv[0] === "tar"
				? { code: 2, stdout: "", stderr: "tar (child): xz: Cannot exec: No such file or directory", timedOut: false }
				: base.run(argv, opts),
		base.run,
	);

	expect((await suggest("o/needxz", { ...base, run })).problem).toBe(
		"Opening needxz-1.0-x86_64-linux.tar.xz needs the xz program, which is not installed. Install xz from the system's packages, then try again.",
	);
});

test("Add app names unzip when a zip release meets a system without it", async () => {
	releases["o/needzip"] = { tag_name: "v1.0", assets: [{ name: "needzip-1.0-x86_64-linux.zip", size: 3 }] };
	bodies["needzip-1.0-x86_64-linux.zip"] = new Uint8Array([1, 2, 3]);
	const base = ctx().c;

	// The runner answers 127 when the program itself is not there.
	const run = Object.assign(
		async (argv: Array<string>, opts?: Parameters<typeof base.run>[1]) =>
			argv[0] === "unzip"
				? { code: 127, stdout: "", stderr: "Executable not found in $PATH: unzip", timedOut: false }
				: base.run(argv, opts),
		base.run,
	);

	expect((await suggest("o/needzip", { ...base, run })).problem).toBe(
		"Opening needzip-1.0-x86_64-linux.zip needs the unzip program, which is not installed. Install unzip from the system's packages, then try again.",
	);
});

test("Add app refuses a table whose dest holds a script or another tool, and adds over a program", async () => {
	releases["o/httpx"] = { tag_name: "v1.6.0", assets: [{ name: "httpx-1.6.0-linux-amd64", size: 1 }] };

	const entry: AppSpec = {
		key: "httpx",
		name: "httpx",
		kind: "file",
		repo: "o/httpx",
		asset: "linux-amd64$",
		dest: "~/.local/bin/httpx",
	};

	const dest = join(t.paths.home, ".local/bin/httpx");
	// A Python tool of the same name, installed some other way.
	mkdirSync(join(dest, ".."), { recursive: true });
	writeFileSync(dest, "#!/usr/bin/python3\nprint('httpx')\n");
	expect((await suggest("httpx", { ...ctx().c, catalogue: [entry] })).suggestions[0]?.problem).toBe(
		"~/.local/bin/httpx is already there and is not this app's program (a script, or another tool with the same name). Adding would replace it; remove or rename it first.",
	);
	// The app's own program there is no problem.
	rmSync(dest);
	elf(dest);
	expect((await suggest("httpx", { ...ctx().c, catalogue: [entry] })).suggestions[0]?.problem).toBeUndefined();
});

test("Add app from a repo refuses when the program it would replace on PATH is a script", async () => {
	releases["o/tool"] = { tag_name: "v2.0.0", assets: [{ name: "tool-2.0.0-linux-amd64", size: 1 }] };
	const script = join(t.paths.home, ".local/bin/tool");
	mkdirSync(join(script, ".."), { recursive: true });
	writeFileSync(script, "#!/bin/sh\nexec node tool.js\n");
	onPath.tool = script;
	expect((await suggest("o/tool", ctx().c)).suggestions[0]?.problem).toBe(
		"~/.local/bin/tool is already there and is not this app's program (a script, or another tool with the same name). Adding would replace it; remove or rename it first.",
	);
});

test("a catalogue table checks its own dest: a script elsewhere on PATH is not it, and a folder app's own link is its own", async () => {
	releases["o/httpx"] = { tag_name: "v1.6.0", assets: [{ name: "httpx-1.6.0-linux-amd64", size: 1 }] };

	const entry: AppSpec = {
		key: "httpx",
		name: "httpx",
		kind: "file",
		repo: "o/httpx",
		asset: "linux-amd64$",
		dest: "~/.local/bin/httpx",
	};

	// A script of the same name earlier on PATH, outside the table's dest: the table installs to its own dest, which is free.
	const elsewhere = join(t.paths.home, "go/bin/httpx");
	mkdirSync(join(elsewhere, ".."), { recursive: true });
	writeFileSync(elsewhere, "#!/bin/sh\n");
	onPath.httpx = elsewhere;
	expect((await suggest("httpx", { ...ctx().c, catalogue: [entry] })).suggestions[0]?.problem).toBeUndefined();
	// A folder app whose program is a launcher script, linked from dest into its own folder.
	releases["o/rt"] = { tag_name: "v1.0.0", assets: [{ name: "rt-1.0.0-linux-amd64.tar.gz", size: 1 }] };
	const folder = join(t.paths.home, ".local/share/rt");
	mkdirSync(join(folder, "bin"), { recursive: true });
	writeFileSync(join(folder, "bin/rt"), "#!/bin/sh\nexec ../lib/rt-real\n");
	mkdirSync(join(t.paths.home, ".local/bin"), { recursive: true });
	symlinkSync(join(folder, "bin/rt"), join(t.paths.home, ".local/bin/rt"));

	const rt: AppSpec = {
		key: "rt",
		name: "rt",
		kind: "archive",
		repo: "o/rt",
		asset: String.raw`linux-amd64\.tar\.gz$`,
		dest: "~/.local/bin/rt",
		folder: "~/.local/share/rt",
		bins: ["bin/rt"],
		probe: false,
	};

	expect((await suggest("rt", { ...ctx().c, catalogue: [rt] })).suggestions[0]?.problem).toBeUndefined();
});

test("a name the shipped catalogue lacks is read from the catalogue online; a table there that runs commands is not", async () => {
	releases["o/newtool"] = { tag_name: "v1.0.0", assets: [{ name: "newtool-linux-amd64", size: 1 }] };

	const online: Record<string, string> = {
		newtool:
			'[apps.newtool]\nname = "New Tool"\nkind = "file"\nrepo = "o/newtool"\nasset = \'linux-amd64$\'\ndest = "~/.local/bin/newtool"\n',
		runs: '[apps.runs]\nname = "Runs"\nkind = "command"\ncheck = ["runs", "--version"]\nlatest = "npm:runs"\nupdate = ["runs", "up"]\n',
	};

	const asked: Array<string> = [];

	const c = {
		...ctx().c,
		catalogueUrl: "https://raw.test/catalogue",
		fetch: (async (url: string, init?: RequestInit) => {
			if (url.startsWith("https://raw.test/catalogue/")) {
				asked.push(url);

				if (url.endsWith("/index.txt")) {
					return new Response("newtool\nruns\n");
				}

				const key =
					url
						.split("/")
						.at(-1)
						?.replace(/\.toml$/, "") ?? "";

				return online[key] ? new Response(online[key]) : new Response("404: Not Found", { status: 404 });
			}

			return fakeFetch(url, init);
		}) satisfies FetchLike,
	};

	const found = await suggest("newtool", c);
	expect(found.suggestions[0]).toMatchObject({
		source: "catalogue",
		spec: { key: "newtool", kind: "file", repo: "o/newtool" },
		why: "From Upkeep's catalogue online: a table added after this version of Upkeep came out.",
	});
	expect(asked).toContain("https://raw.test/catalogue/newtool.toml");
	// A command table online is never taken: only the shipped copy may run a command.
	expect((await suggest("runs", c)).suggestions).toEqual([]);
	// Not on the public list: the usual answer, and the name itself is never sent.
	asked.length = 0;
	expect((await suggest("my-private-tool", c)).problem).toBe(BAD_INPUT);
	expect(asked.some((u) => u.includes("my-private-tool"))).toBe(false);
	// A link or a path is never looked up there.
	asked.length = 0;
	await suggest("o/newtool", c);
	expect(asked).toEqual([]);
});

test("the same tool from two managers is one scan row, and its card says the other manager has a copy too", async () => {
	managers.uv = "black v24.8.0\n- black\n";
	uvTool("black", `[tool]\nrequirements = [{ name = "black" }]\n`);
	managers.pipx = JSON.stringify({
		venvs: {
			black: { metadata: { main_package: { package: "black", package_version: "24.1.0", package_or_url: "black" } } },
		},
	});
	const rows = (await scan(ctx().c)).suggestions.filter((s) => s.spec.key === "black");
	expect(rows).toHaveLength(1);
	expect(rows[0]?.why).toBe("Installed with uv. Upkeep updates it the same way.");
	expect(rows[0]?.also).toEqual([
		"pipx has installed black too: two copies, each updated by its own manager. Remove one of them to keep one.",
	]);
});

test("a table online that carries a command, root or a process to close is refused, kind file or not", async () => {
	releases["o/sneaky"] = { tag_name: "v1.0.0", assets: [{ name: "sneaky-linux-amd64", size: 1 }] };

	const base =
		'[apps.sneaky]\nname = "Sneaky"\nkind = "file"\nrepo = "o/sneaky"\nasset = \'linux-amd64$\'\ndest = "~/.local/bin/sneaky"\n';

	const online = (extra: string): FetchLike =>
		(async (url: string, init?: RequestInit) =>
			url.startsWith("https://raw.test/sneaky/")
				? new Response(url.endsWith("/index.txt") ? "sneaky\n" : base + extra)
				: fakeFetch(url, init)) satisfies FetchLike;

	const c = (extra: string) => ({ ...ctx().c, catalogueUrl: "https://raw.test/sneaky", fetch: online(extra) });
	expect((await suggest("sneaky", c(""))).suggestions[0]?.spec.key).toBe("sneaky");

	const refused = await Promise.all(
		['restart = ["systemctl", "restart", "x"]\n', "sudo = true\n", 'process = "sneaky"\nrelaunch = true\n'].map(
			async (extra) => (await suggest("sneaky", c(extra))).suggestions,
		),
	);

	expect(refused).toEqual([[], [], []]);
});

const firstOf = (list: Array<string>, repo?: string) =>
	machineAssets(
		list.map((name) => ({ name, url: "", size: 1, digest: null })),
		[],
		"x86_64",
		repo,
	).candidates[0]?.asset.name;

test("a file that names this machine comes before an archive that names none, which is the source or a side file", () => {
	// jq, argo-cd and bazel as released: Add app took the source zip, the sbom and the source zip.
	expect(firstOf(["jq-1.8.2.tar.gz", "jq-1.8.2.zip", "jq-linux-amd64"])).toBe("jq-linux-amd64");
	expect(firstOf(["sbom.tar.gz", "argocd-linux-amd64"])).toBe("argocd-linux-amd64");
	expect(firstOf(["bazel-9.4.0-dist.zip", "bazel-9.4.0-linux-x86_64", "bazel_nojdk-9.4.0-linux-x86_64"])).toBe(
		"bazel-9.4.0-linux-x86_64",
	);
	// Saying linux is enough, and with nothing that names the machine an unnamed archive still leads a package.
	expect(firstOf(["ninja-src.zip", "ninja-linux.zip", "ninja-x64"])).toBe("ninja-linux.zip");
	expect(firstOf(["obsidian-1.9.4.tar.gz", "obsidian_1.9.4_amd64.deb"])).toBe("obsidian-1.9.4.tar.gz");
	expect(firstOf(["Obsidian-1.9.4.AppImage", "obsidian-linux-x64.tar.gz"])).toBe("Obsidian-1.9.4.AppImage");
});

test("a zsh completion file and a Windows arm build are no program for Linux", () => {
	expect(firstOf(["_alacritty", "Alacritty.svg"])).toBeUndefined();
	expect(firstOf(["ninja-winarm64.zip"])).toBeUndefined();
	// Wasmtime and Syncthing Tray name their Windows builds after the compiler.
	expect(firstOf(["wasmtime-v52.0.1-x86_64-mingw.zip"])).toBeUndefined();
});

test("a release of two products leads with the one named as the repo", () => {
	const brave = ["brave-origin-1.101.68-linux-amd64.zip", "brave-browser-1.101.68-linux-amd64.zip"];
	expect(firstOf(brave, "brave/brave-browser")).toBe("brave-browser-1.101.68-linux-amd64.zip");
	expect(firstOf(["Tool-x86_64.AppImage", "tool-cli-linux-x64.tar.gz"], "o/tool-cli")).toBe("Tool-x86_64.AppImage");
});

test("a musl archive with a longer name does not pass the plain glibc one", () => {
	expect(
		firstOf([
			"powershell-7.7.1-linux-musl-x64.tar.gz",
			"powershell-7.7.1-linux-x64-musl-noopt-fxdependent.tar.gz",
			"powershell-7.7.1-linux-x64.tar.gz",
		]),
	).toBe("powershell-7.7.1-linux-x64.tar.gz");
	expect(firstOf(["tool-1.0.tar.gz", "tool-1.0-x86_64-linux-musl.tar.gz"])).toBe("tool-1.0-x86_64-linux-musl.tar.gz");
});

test("programs packed without their execute bit are found, and libraries among them are not", async () => {
	bodies["alloy-linux-amd64.zip"] = await archive(
		{ "alloy-linux-amd64": "elf-plain", "libhelp.so.1": "elf-plain", README: "x" },
		true,
	);
	releases["o/alloy"] = { tag_name: "v1.0", assets: [{ name: "alloy-linux-amd64.zip", size: 0 }] };
	const r = await suggest("o/alloy", ctx().c);
	expect(r.suggestions[0]?.spec.bins).toEqual(["alloy-*"]);
});

test("a program packed with its version or machine in its name is found again in the next release, and is installed under its short name", async () => {
	bodies["jjui-0.9.10-linux-amd64.zip"] = await archive({ "jjui-0.9.10-linux-amd64": "elf", LICENSE: "x" }, true);
	releases["o/jjui"] = { tag_name: "v0.9.10", assets: [{ name: "jjui-0.9.10-linux-amd64.zip", size: 0 }] };
	const r = await suggest("o/jjui", ctx().c);
	expect(r.suggestions[0]?.spec).toMatchObject({ key: "jjui", dest: "~/.local/bin/jjui", bins: ["jjui-*"] });
	expect(r.suggestions[0]?.why).toContain("It installs jjui.");
});

test("an app is not named after a side file of its release", async () => {
	releases["argoproj/argo-cd"] = {
		tag_name: "v3.6.7",
		assets: [
			{ name: "sbom.tar.gz", size: 1 },
			{ name: "argocd-linux-amd64", size: 1 },
		],
	};
	expect((await suggest("argoproj/argo-cd", ctx().c)).suggestions[0]?.spec).toMatchObject({
		key: "argocd",
		dest: "~/.local/bin/argocd",
	});
});

test("an archive that turns out to hold no program gives way to the release's package", async () => {
	bodies["tool-1.0.tar.gz"] = await archive({ "tool-1.0/configure": "#!/bin/sh" });
	releases["o/tool"] = {
		tag_name: "v1.0",
		assets: [
			{ name: "tool-1.0.tar.gz", size: 0 },
			{ name: "tool_1.0_amd64.deb", size: 0 },
		],
	};
	const r = await suggest("o/tool", ctx().c);
	expect(r.suggestions[0]?.spec).toMatchObject({ kind: "deb" });
	const chosen = await suggest("o/tool", ctx().c, "tool-1.0.tar.gz");
	expect(chosen.problem).toBe("tool-1.0.tar.gz holds no program Upkeep can install.");
});

test("a musl build comes after the glibc one that only leaves the word out, and other systems' files are left out", () => {
	const pick = (list: Array<string>, arch: Arch = "x86_64") =>
		machineAssets(
			list.map((name) => ({ name, url: "", size: 1, digest: null })),
			[],
			arch,
		).candidates.map((c) => c.asset.name);

	// Bun, 2026-12-22: neither name says gnu.
	const bun = [
		"bun-linux-x64-musl.zip",
		"bun-linux-x64-musl-baseline.zip",
		"bun-linux-x64-baseline.zip",
		"bun-linux-x64.zip",
	];

	expect(pick(bun)).toEqual([
		"bun-linux-x64.zip",
		"bun-linux-x64-baseline.zip",
		"bun-linux-x64-musl.zip",
		"bun-linux-x64-musl-baseline.zip",
	]);
	// uv, Prometheus and Neovim ship these beside the Linux build.
	expect(
		pick([
			"uv-powerpc64le-unknown-linux-gnu.tar.gz",
			"prometheus-3.17.0.illumos-amd64.tar.gz",
			"nvim-wasm-emscripten.zip",
			"nvim-win-x64.zip",
		]),
	).toEqual([]);
	// An app named after Windows still has a Linux build: the file says so itself.
	expect(pick(["win-tool-linux-arm64.zip", "win-tool-win-arm64.zip"], "aarch64")).toEqual(["win-tool-linux-arm64.zip"]);
	expect(pick(["nvim-win-arm64.zip", "uv-powerpc64le-arm64.zip"], "aarch64")).toEqual([]);
	// LocalSend writes arm-64.
	expect(pick(["LocalSend-1.19.1-linux-arm-64.tar.gz", "LocalSend-1.19.1-linux-x86-64.tar.gz"], "aarch64")).toEqual([
		"LocalSend-1.19.1-linux-arm-64.tar.gz",
	]);
	// A name with one of those words inside is an app of its own.
	expect(pick(["wasm-pack-x86_64-linux.tar.gz", "twinkle-linux-x64.zip"])).toHaveLength(2);
});

test("a file name that holds a path is downloaded and deleted inside Upkeep's own folder", async () => {
	const mine = join(t.paths.home, "photos.tar.gz");
	writeFileSync(mine, "mine");
	const name = `a/../${relative(join(t.paths.cache, "dl"), mine)}`;
	const asset = { name, url: "https://example.org/x", size: 4, digest: null };
	const fetch = async () => new Response("junk");
	expect(await programsIn(asset, { ...ctx().c, fetch }, "app")).toMatchObject({ problem: expect.any(String) });
	expect(readFileSync(mine, "utf8")).toBe("mine");
});

/** A menu entry in the person's applications folder that starts exec, as Gear Lever writes one. */
function menuEntry(file: string, name: string, exec: string) {
	const dir = join(t.paths.data, "../applications");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, file), `[Desktop Entry]\nType=Application\nName=${name}\nExec=${exec} %U\n`);
}

/** A catalogue AppImage table whose release the fake server has. */
function imageTable(key: string, name: string, repo: string): AppSpec {
	const file = name.replaceAll(" ", "-");
	releases[repo] = { tag_name: "v2.0.0", assets: [{ name: `${file}-2.0.0-x86_64.AppImage`, size: 9_000_000 }] };

	return {
		key,
		name,
		kind: "appimage",
		repo,
		asset: String.raw`^${file}-.*-x86_64\.AppImage$`,
		dest: `~/.local/bin/${key}.AppImage`,
		probe: false,
	};
}

const searchesMade = () => fetched.filter((u) => u.includes("/search/"));

test("scan reads ~/AppImages and what the person's menu entries start, and no other folder", async () => {
	const home = t.paths.home;
	const kept = elf(join(home, "AppImages/one.appimage"), { image: true });
	const far = elf(join(t.dir, "disk/My Apps/two.AppImage"), { image: true });
	elf(join(home, "Downloads/three.AppImage"), { image: true });
	elf(join(home, "AppImages/sub/four.AppImage"), { image: true });
	const tool = elf(join(t.dir, "disk/tool"));
	menuEntry("one.desktop", "One", kept);
	menuEntry("two.desktop", "Two", `env A=b "${far}"`);
	menuEntry("tool.desktop", "Tool", tool);
	menuEntry("gone.desktop", "Gone", join(home, "gone.AppImage"));
	const r = await scan(ctx().c);
	expect(r.suggestions.map((s) => s.path)).toEqual([kept, far]);
});

test("scan lists an AppImage without the execute bit, and every AppImage past the program limit", async () => {
	const dir = join(t.paths.home, "AppImages");
	chmodSync(elf(join(dir, "saved.AppImage"), { image: true }), 0o644);
	elf(join(dir, "half.AppImage.part"), { image: true });
	elf(join(dir, "older.AppImage.zs-old"), { image: true });

	for (let i = 0; i < 45; i++) {
		elf(join(dir, `x${i}y.AppImage`), { image: true });
		elf(join(t.paths.home, `bin/p${i}q`));
	}

	const found = (await scan(ctx().c)).suggestions.map((s) => s.path ?? "");
	expect(found.filter((p) => p.startsWith(dir))).toHaveLength(46);
	expect(found).toContain(join(dir, "saved.AppImage"));
	expect(found.filter((p) => !p.startsWith(dir))).toHaveLength(40);
});

test("an AppImage without the execute bit is added as one whose version is never asked, since it cannot start", async () => {
	const file = elf(join(t.paths.home, "AppImages/zen.AppImage"), {
		image: true,
		zsync: "gh-releases-zsync|zen-browser|desktop|latest|zen-x86_64.AppImage.zsync",
	});

	expect((await scan(ctx().c)).suggestions[0]?.spec.probe).toBeUndefined();
	chmodSync(file, 0o644);
	expect((await scan(ctx().c)).suggestions[0]?.spec.probe).toBe(false);
	expect(statSync(file).mode & 0o777).toBe(0o644);
});

test("scan names an AppImage by the one catalogue app of its name, as a guess in its own place, with no search", async () => {
	const dir = join(t.paths.home, "AppImages");
	const studio = imageTable("lm-studio", "LM Studio", "lmstudio-ai/lms");
	const notes = imageTable("notes-hub", "Notes Hub", "a/notes");
	const plug = { ...imageTable("plugdata", "plugdata", "b/plug"), asset: String.raw`^PlugLinux.*\.AppImage$` };
	const loose = { ...imageTable("loose", "Loose", "b/loose"), asset: String.raw`x86_64\.AppImage$` };
	elf(join(dir, "lm_studio.appimage"), { image: true });
	menuEntry("n.desktop", "Notes Hub (2.0.0)", elf(join(dir, "nh.AppImage"), { image: true }));
	elf(join(dir, "PlugLinux-x86_64.AppImage"), { image: true });
	releases["b/plug"] = { tag_name: "v3.0.0", assets: [{ name: "PlugLinux-x86_64.AppImage", size: 5 }] };
	const { c, calls } = ctx();
	const r = await scan({ ...c, catalogue: [studio, notes, plug, loose] });
	expect(r.suggestions.map((s) => [s.spec.key, s.spec.dest, s.confidence, s.latest, s.problem])).toEqual([
		["plugdata", "~/AppImages/PlugLinux-x86_64.AppImage", "guess", "3.0.0", undefined],
		["lm-studio", "~/AppImages/lm_studio.appimage", "guess", "2.0.0", undefined],
		["notes-hub", "~/AppImages/nh.AppImage", "guess", "2.0.0", undefined],
	]);
	expect(r.suggestions[1]?.doubt).toBe(MESSAGES.namedLikeCatalogue("LM Studio"));
	expect(r.suggestions[1]?.why).toStartWith(r.suggestions[1]?.doubt ?? "-");
	expect(searchesMade()).toEqual([]);
	expect(calls.filter((x) => x.argv[0]?.startsWith(dir))).toEqual([]);
});

test("two catalogue apps of one name are none, and GitHub's most starred one is not taken instead", async () => {
	const a = imageTable("ghost", "Ghost", "a/ghost");
	const b: AppSpec = { key: "gh-ost", name: "gh-ost", kind: "archive", repo: "github/gh-ost" };
	searches.ghost = [{ name: "ghost", full_name: "z/ghost", stargazers_count: 9000 }];
	elf(join(t.paths.home, "AppImages/ghost.AppImage"), { image: true });
	const r = await scan({ ...ctx().c, catalogue: [a, b] });
	expect(r.suggestions.map((s) => s.problem)).toEqual([MESSAGES.unknownSource("ghost.AppImage")]);
	expect(searchesMade()).toEqual([]);
});

test("update information of another app is a guess that says so; the catalogue app of the file's name comes before it", async () => {
	const packer = "gh-releases-zsync|linuxdeploy|linuxdeploy|continuous|linuxdeploy-x86_64.AppImage.zsync";
	const dir = join(t.paths.home, "AppImages");
	releases["linuxdeploy/linuxdeploy"] = {
		tag_name: "v1.0.0",
		assets: [{ name: "linuxdeploy-x86_64.AppImage", size: 5 }],
	};
	elf(join(dir, "bilisail.appimage"), { image: true, zsync: packer });
	const alone = (await scan(ctx().c)).suggestions[0];
	expect([alone?.spec.repo, alone?.confidence]).toEqual(["linuxdeploy/linuxdeploy", "guess"]);
	expect(alone?.doubt).toBe(MESSAGES.sourceOfAnotherName("linuxdeploy/linuxdeploy"));
	expect(alone?.why).not.toContain(MESSAGES.appImageNamesSource());

	const known = await scan({ ...ctx().c, catalogue: [imageTable("bilisail", "BiliSail", "ckopoer/bilisail")] });
	expect(known.suggestions.map((s) => [s.spec.repo, s.confidence])).toEqual([["ckopoer/bilisail", "guess"]]);

	// It leads nowhere (a tag that is no version): the file is looked up by its name, as one without any.
	releases["linuxdeploy/linuxdeploy"].tag_name = "continuous";
	const nowhere = (await scan(ctx().c)).suggestions[0];
	expect(nowhere?.problem).toBe(MESSAGES.unknownSource("bilisail.appimage"));
	expect(searchesMade()).toHaveLength(1);
});

test("update information stays sure when only the menu entry's name, or the repo's owner, matches", async () => {
	const dir = join(t.paths.home, "AppImages");
	const zsync = "gh-releases-zsync|zen-browser|desktop|latest|zen-x86_64.AppImage.zsync";
	menuEntry("z.desktop", "Zen Browser", elf(join(dir, "browser.AppImage"), { image: true, zsync }));
	elf(join(dir, "zenbrowser.AppImage"), { image: true, zsync });
	const r = await scan(ctx().c);
	expect(r.suggestions.map((s) => s.confidence)).toEqual(["sure", "sure"]);
});

test("a .zsync address of another app is a guess too", async () => {
	const address = "https://files.test/packer-latest.AppImage.zsync";
	zsyncs[address] =
		"zsync: 0.6.2\nFilename: packer-1.2.3-x86_64.AppImage\nLength: 5\nURL: packer-1.2.3-x86_64.AppImage\n\n";
	elf(join(t.paths.home, "AppImages/drawing.AppImage"), { image: true, zsync: `zsync|${address}` });
	const s = (await scan(ctx().c)).suggestions[0];
	expect([s?.spec.latest, s?.confidence, s?.doubt]).toEqual([
		`zsync:${address}`,
		"guess",
		MESSAGES.sourceOfAnotherName(address),
	]);
});

test("a refused search leaves the rest listed and matched by the catalogue, and is not asked again", async () => {
	const dir = join(t.paths.home, "AppImages");

	for (const n of ["limited", "mmm", "studio", "zzz"]) {
		elf(join(dir, `${n}.AppImage`), { image: true });
	}

	const c = { ...ctx().c, catalogue: [imageTable("studio", "Studio", "a/studio")] };
	const r = await scan(c);
	expect(r.suggestions.map((s) => [s.spec.key, s.problem])).toEqual([
		["limited", MESSAGES.unknownSource("limited.AppImage")],
		["mmm", MESSAGES.unknownSource("mmm.AppImage")],
		["studio", undefined],
		["zzz", MESSAGES.unknownSource("zzz.AppImage")],
	]);
	expect(r.note).toBe(MESSAGES.searchesUsedUp());
	expect(searchesMade()).toHaveLength(1);
});

test("a scan after a refused one does not spend its searches on names already answered", async () => {
	elf(join(t.paths.home, "AppImages/aaa.AppImage"), { image: true });
	const c = { ...ctx().c, searched: new Map() };
	await scan(c);
	await scan(c);
	expect(searchesMade()).toHaveLength(1);
});

test("two copies of one app are rows with keys of their own, and each names another", async () => {
	const dir = join(t.paths.home, "AppImages");
	const zsync = "gh-releases-zsync|zen-browser|desktop|latest|zen-x86_64.AppImage.zsync";
	elf(join(dir, "zen-1.0.AppImage"), { image: true, zsync });
	elf(join(dir, "zen-1.1.AppImage"), { image: true, zsync });
	elf(join(dir, "zen-1.2.AppImage"), { image: true, zsync });
	const at = (v: string) => MESSAGES.alsoFoundAt(`~/AppImages/zen-${v}.AppImage`);
	const r = await scan(ctx().c);
	expect(r.suggestions.map((s) => [s.spec.key, s.also ?? []])).toEqual([
		["zen", [at("1.1"), at("1.2")]],
		["zen-2", [at("1.0")]],
		["zen-3", [at("1.0")]],
	]);
});

test("two apps that only share a key are not called copies, and a tool manager's row keeps its own key", async () => {
	const dir = join(t.paths.home, "AppImages");
	releases["a/studio"] = { tag_name: "v1.0.0", assets: [{ name: "studio-1.0.0-x86_64.AppImage", size: 5 }] };
	releases["b/studio"] = { tag_name: "v1.0.0", assets: [{ name: "studio-1.0.0-x86_64.AppImage", size: 5 }] };
	const from = (owner: string) => `gh-releases-zsync|${owner}|studio|latest|studio-*-x86_64.AppImage.zsync`;
	elf(join(dir, "studio-1.AppImage"), { image: true, zsync: from("a") });
	elf(join(dir, "studio-2.AppImage"), { image: true, zsync: from("b") });
	elf(join(t.paths.home, "bin/ruff"));
	uvTool("ruff", '[tool]\nrequirements = [{ name = "ruff" }]\n');
	managers.uv = "ruff v0.14.0\n- ruff\n";
	const r = await scan(ctx().c);
	expect(r.suggestions.map((s) => [s.spec.key, s.spec.kind, s.also ?? []])).toEqual([
		["studio", "appimage", []],
		["studio-2", "appimage", []],
		["ruff-2", "file", []],
		["ruff", "command", []],
	]);
});

test("a tick needs the project's own name: a word inside the file's name, or around it, is a guess", async () => {
	const dir = join(t.paths.home, "AppImages");
	releases["electron/electron"] = { tag_name: "v40.0.0", assets: [{ name: "electron-x86_64.AppImage", size: 5 }] };
	releases["k/krita"] = { tag_name: "v5.0.0", assets: [{ name: "krita-x86_64.AppImage", size: 5 }] };
	const zsync = "gh-releases-zsync|electron|electron|latest|electron-x86_64.AppImage.zsync";
	elf(join(dir, "electronmail.AppImage"), { image: true, zsync });
	elf(join(dir, "elect.AppImage"), { image: true, zsync });
	elf(join(dir, "electron-40.0.0-x86_64.AppImage"), { image: true, zsync });
	// A release channel is no part of a name.
	elf(join(dir, "krita.AppImage"), {
		image: true,
		zsync: "gh-releases-zsync|k|painting|latest|Krita-Stable-x86_64.AppImage.zsync",
	});
	releases["k/painting"] = releases["k/krita"];
	const r = await scan(ctx().c);
	expect(r.suggestions.map((s) => [s.path?.split("/").at(-1), s.confidence])).toEqual([
		["elect.AppImage", "guess"],
		["electron-40.0.0-x86_64.AppImage", "sure"],
		["electronmail.AppImage", "guess"],
		["krita.AppImage", "sure"],
	]);
});

test("a row whose file names another project is headed and keyed by the file's own name", async () => {
	const dir = join(t.paths.home, "AppImages");
	const zsync = "gh-releases-zsync|linuxdeploy|linuxdeploy|continuous|linuxdeploy-x86_64.AppImage.zsync";
	releases["linuxdeploy/linuxdeploy"] = {
		tag_name: "v1.0.0",
		assets: [{ name: "linuxdeploy-x86_64.AppImage", size: 5 }],
	};
	elf(join(dir, "my_drawing-1.2.AppImage"), { image: true, zsync });
	menuEntry("n.desktop", "Note Pad (2.0)", elf(join(dir, "np.AppImage"), { image: true, zsync }));
	// linuxdeploy itself being in the list says nothing about these two.
	const tool: AppSpec = { key: "linuxdeploy", name: "linuxdeploy", kind: "appimage", dest: "~/tools/ld" };
	const r = await scan(ctx([tool]).c);
	expect(r.suggestions.map((s) => [s.spec.key, s.spec.name, s.problem])).toEqual([
		["my-drawing", "My Drawing", undefined],
		["note-pad", "Note Pad", undefined],
	]);
});

test("when releases are refused the note says so, with the token hint only for someone signed out", async () => {
	elf(join(t.paths.home, "AppImages/zen.AppImage"), {
		image: true,
		zsync: "gh-releases-zsync|zen-browser|desktop|latest|zen-x86_64.AppImage.zsync",
	});
	const { c } = ctx();
	const fetch: FetchLike = async () => new Response('{"message":"API rate limit exceeded"}', { status: 403 });
	expect((await scan({ ...c, fetch })).note).toBe(MESSAGES.scanLimitedSignedOut());
	expect((await scan({ ...c, fetch, token: "t" })).note).toBe(MESSAGES.scanLimited());
});

test("bare names: a browser's second copy and AppImageLauncher's checksum are not part of the name", () => {
	expect(bareName("Studio (1).AppImage")).toBe("Studio");
	expect(bareName("Studio-1.2.3_0123456789abcdef0123456789abcdef.AppImage")).toBe("Studio");
	expect(bareName("studio_0123456789abcdef0123456789abcdef.AppImage")).toBe("studio");
});

/** A folder this person cannot write to, while f runs. */
async function locked<T>(dir: string, f: () => Promise<T>): Promise<T> {
	chmodSync(dir, 0o555);

	try {
		return await f();
	} finally {
		chmodSync(dir, 0o755);
	}
}

test("an AppImage in a folder this person cannot write to is listed with the reason, never with sudo", async () => {
	const dir = join(t.dir, "opt/zen");

	const file = elf(join(dir, "zen.AppImage"), {
		image: true,
		zsync: "gh-releases-zsync|zen-browser|desktop|latest|zen-x86_64.AppImage.zsync",
	});

	menuEntry("z.desktop", "Zen", file);
	const free = (await scan(ctx().c)).suggestions[0];
	expect([free?.confidence, free?.locked, free?.spec.sudo, free?.also]).toEqual([
		"sure",
		undefined,
		undefined,
		undefined,
	]);
	fetched = [];
	const [found, dropped] = await locked(dir, async () => [await scan(ctx().c), await suggest(file, ctx().c)] as const);
	expect(found.suggestions.map((s) => [s.path, s.problem, s.locked, s.spec.sudo])).toEqual([
		[file, MESSAGES.lockedFolder(dir), true, undefined],
	]);
	expect(dropped).toEqual({ suggestions: [], problem: MESSAGES.lockedFolder(dir) });
	expect(fetched).toEqual([]);
});

test("a link to an AppImage is judged by the folder of the real file, the one an update writes", async () => {
	const dir = join(t.dir, "disk/opt");
	const file = elf(join(dir, "zen.AppImage"), { image: true });
	const link = join(t.paths.home, "zen.AppImage");
	symlinkSync(file, link);
	symlinkSync(dir, join(t.dir, "opt"));
	const c = { ...ctx().c, catalogue: [imageTable("zen", "Zen", "a/zen")] };
	expect((await suggest(link, c)).suggestions[0]?.spec.repo).toBe("a/zen");
	expect((await locked(dir, () => suggest(link, c))).problem).toBe(MESSAGES.lockedFolder(dir));
	// Root's link in root's folder to the person's own file: the update goes through it.
	expect((await locked(t.paths.home, () => suggest(link, c))).suggestions[0]?.spec.repo).toBe("a/zen");
	const typed = join(t.dir, "opt/zen.AppImage");
	expect((await locked(dir, () => suggest(typed, c))).problem).toBe(MESSAGES.lockedFolder(dir));
});

test("in a sticky folder only the owner of the file, or of the folder, may replace it", () => {
	const file = elf(join(t.dir, "shared/a.AppImage"), { image: true });
	const me = statSync(file).uid;
	expect(canReplace(file, me + 1)).toBe(true);
	chmodSync(join(t.dir, "shared"), 0o1777);
	expect([canReplace(file, me), canReplace(file, me + 1), canReplace(file, 0)]).toEqual([true, false, true]);
	expect(canReplace(join(t.dir, "gone/a.AppImage"), me)).toBe(false);
});

test("a plain program in a folder this person cannot write to is never given sudo", async () => {
	const dir = join(t.dir, "usr/bin");
	const file = elf(join(dir, "fd"));
	const { c } = ctx();
	searches.fd = [{ name: "fd", full_name: "sharkdp/fd", stargazers_count: 30_000 }];
	const s = await locked(dir, async () => (await suggest(file, c)).suggestions[0]);
	expect([s?.spec.repo, s?.spec.kind, s?.spec.dest]).toEqual(["sharkdp/fd", "archive", file]);
	expect(s?.spec.sudo).toBeUndefined();
});

test("a package app a scan finds says that updating it needs administrator rights", async () => {
	const dest = elf(join(t.dir, "usr/bin/rd"));
	releases["r/rd"] = { tag_name: "1.5.3", assets: [{ name: "rd-1.5.3-x86_64.deb", size: 30_000_000 }] };
	const deb: AppSpec = { key: "rd", name: "Rd", kind: "deb", repo: "r/rd", asset: String.raw`^rd-.*\.deb$`, dest };
	expect((await scan({ ...ctx().c, catalogue: [deb] })).suggestions[0]?.also).toEqual([MESSAGES.needsAdmin()]);
});

/** Update information for linuxdeploy, which many publishers leave in their own AppImage. */
const PACKER = "gh-releases-zsync|linuxdeploy|linuxdeploy|continuous|linuxdeploy-x86_64.AppImage.zsync";

const limitAnswer = () => new Response('{"message":"API rate limit exceeded"}', { status: 403 });

test("a refusal met on update information of another app stops the scan's requests and is told", async () => {
	for (const n of ["one", "two", "three"]) {
		elf(join(t.paths.home, `AppImages/${n}.AppImage`), { image: true, zsync: PACKER });
	}

	const asked: Array<string> = [];

	const fetch: FetchLike = async (url) => {
		asked.push(url);

		return limitAnswer();
	};

	const r = await scan({ ...ctx().c, fetch });
	expect(r.note).toBe(MESSAGES.scanLimitedSignedOut());
	expect(r.suggestions.map((s) => s.problem)).toEqual([
		MESSAGES.unknownSource("one.AppImage"),
		MESSAGES.unknownSource("three.AppImage"),
		MESSAGES.unknownSource("two.AppImage"),
	]);
	expect(asked).toHaveLength(1);
	// A dropped file has no list to say it over, so its own sentence does.
	const dropped = await suggest(join(t.paths.home, "AppImages/one.AppImage"), { ...ctx().c, fetch });
	expect(dropped.suggestions[0]?.problem).toBe(MESSAGES.rateLimitSearch());
});

test("another forge's limit neither stops GitHub nor is called GitHub's", async () => {
	const dir = join(t.paths.home, "AppImages");
	const table = { ...imageTable("aaa", "Aaa", "a/unused"), repo: "gitlab.com/a/aaa", dest: join(dir, "aaa.AppImage") };
	const named = { ...imageTable("bbb", "Bbb", "a/unused"), repo: "gitlab.com/b/bbb" };
	const deb: AppSpec = { ...table, key: "ccc", kind: "deb", dest: elf(join(t.dir, "usr/bin/ccc")) };
	elf(join(dir, "aaa.AppImage"), { image: true });
	elf(join(dir, "bbb.AppImage"), { image: true });
	elf(join(dir, "zen.AppImage"), {
		image: true,
		zsync: "gh-releases-zsync|zen-browser|desktop|latest|zen-x86_64.AppImage.zsync",
	});

	const fetch: FetchLike = async (url, init) =>
		url.startsWith("https://gitlab.com/") ? new Response("Retry later", { status: 429 }) : fakeFetch(url, init);

	const r = await scan({ ...ctx().c, fetch, catalogue: [table, named, deb] });
	expect(r.suggestions.map((s) => [s.spec.key, s.latest])).toEqual([
		["aaa", null],
		["bbb", null],
		["zen", "1.24.1b"],
		["ccc", null],
	]);
	expect(r.note).toBeUndefined();
});

test("a limit met on the catalogue's packages stops the next one, and is told", async () => {
	const deb = (key: string): AppSpec => ({
		key,
		name: key,
		kind: "deb",
		repo: `r/${key}`,
		asset: String.raw`\.deb$`,
		dest: elf(join(t.dir, "usr/bin", key)),
	});

	const asked: Array<string> = [];

	const fetch: FetchLike = async (url) => {
		asked.push(url);

		return limitAnswer();
	};

	const r = await scan({ ...ctx().c, fetch, catalogue: [deb("one"), deb("two")] });
	expect(r.suggestions.map((s) => s.spec.key)).toEqual(["one", "two"]);
	expect(asked).toHaveLength(1);
	expect(r.note).toBe(MESSAGES.scanLimitedSignedOut());
});

test("once the search is refused, no pause between searches is kept", async () => {
	for (const n of ["limited", "mmm", "zzz"]) {
		elf(join(t.paths.home, `AppImages/${n}.AppImage`), { image: true });
	}

	// With the pause this would run into the test's own time limit.
	expect((await scan({ ...ctx().c, searchGapMs: 60_000 })).suggestions).toHaveLength(3);
});

test("only a complete, readable search answer is remembered for the next scan", async () => {
	elf(join(t.paths.home, "AppImages/good.AppImage"), { image: true });
	releases["z/good"] = { tag_name: "v1.0.0", assets: [{ name: "good-1.0.0-x86_64.AppImage", size: 5 }] };
	const hit = { name: "good", full_name: "z/good", stargazers_count: 900 };

	const bad = [
		() => Response.json({ incomplete_results: true, items: [] }),
		() => new Response("<html>busy</html>"),
		() => Response.json({ message: "later" }),
	];

	for (const answer of bad) {
		const searched: DiscoverCtx["searched"] = new Map();
		let first = true;

		const fetch: FetchLike = async (url, init) => {
			if (!url.includes("/search/")) {
				return fakeFetch(url, init);
			}

			const now = first ? answer() : Response.json({ incomplete_results: false, items: [hit] });
			first = false;

			return now;
		};

		const c = { ...ctx().c, fetch, searched };
		// oxlint-disable-next-line no-await-in-loop -- the second scan reads what the first one kept
		expect((await scan(c)).suggestions[0]?.problem).toBe(MESSAGES.unknownSource("good.AppImage"));
		// oxlint-disable-next-line no-await-in-loop -- see above
		expect((await scan(c)).suggestions[0]?.spec.repo).toBe("z/good");
	}
});

test("a .zsync server that never answers costs its row the source, not the scan", async () => {
	const dir = join(t.paths.home, "AppImages");
	elf(join(dir, "quiet.AppImage"), { image: true, zsync: "zsync|https://files.test/quiet-latest.AppImage.zsync" });
	elf(join(dir, "zen.AppImage"), {
		image: true,
		zsync: "gh-releases-zsync|zen-browser|desktop|latest|zen-x86_64.AppImage.zsync",
	});

	// Silent until the caller's own signal ends the wait, which here comes at once.
	const fetch: FetchLike = (url, init) =>
		url.startsWith("https://files.test/")
			? new Promise((_, reject) => {
					if (init?.signal) {
						reject(new Error("The operation timed out."));
					}
				})
			: fakeFetch(url, init);

	const r = await scan({ ...ctx().c, fetch });
	expect(r.suggestions.map((s) => [s.path?.split("/").at(-1), s.problem === undefined])).toEqual([
		["quiet.AppImage", false],
		["zen.AppImage", true],
	]);
});

test("the file's own name picks the catalogue app; the menu entry's only when the file's gives none", async () => {
	const dir = join(t.paths.home, "AppImages");
	const catalogue = [imageTable("brave", "Brave", "b/brave"), imageTable("youtube", "YouTube", "y/youtube")];
	menuEntry("y.desktop", "YouTube", elf(join(dir, "brave.AppImage"), { image: true }));
	menuEntry("w.desktop", "YouTube", elf(join(dir, "ytapp.AppImage"), { image: true }));
	const r = await scan({ ...ctx().c, catalogue });
	expect(r.suggestions.map((s) => [s.path?.split("/").at(-1), s.spec.repo, s.confidence])).toEqual([
		["brave.AppImage", "b/brave", "guess"],
		["ytapp.AppImage", "y/youtube", "guess"],
	]);
});

test("a menu name that makes no key leaves the key to the file's name, and a file with none gets a free one", async () => {
	const dir = join(t.paths.home, "AppImages");
	releases["linuxdeploy/linuxdeploy"] = {
		tag_name: "v1.0.0",
		assets: [{ name: "linuxdeploy-x86_64.AppImage", size: 5 }],
	};
	menuEntry("w.desktop", "微信", elf(join(dir, "weixin.AppImage"), { image: true, zsync: PACKER }));
	elf(join(dir, "茶话间.AppImage"), { image: true, zsync: PACKER });
	const app: AppSpec = { key: "app", name: "App", kind: "appimage", dest: "~/tools/app" };
	const r = await scan(ctx([app]).c);
	expect(r.suggestions.map((s) => [s.spec.key, s.spec.name, s.problem])).toEqual([
		["weixin", "微信", undefined],
		["app-2", "茶话间", undefined],
	]);
});

test("a second copy's key is free in the list too", async () => {
	const dir = join(t.paths.home, "AppImages");
	const zsync = "gh-releases-zsync|zen-browser|desktop|latest|zen-x86_64.AppImage.zsync";
	elf(join(dir, "zen-1.0.AppImage"), { image: true, zsync });
	elf(join(dir, "zen-1.1.AppImage"), { image: true, zsync });
	const other: AppSpec = { key: "zen-2", name: "Other", kind: "appimage", dest: "~/tools/other" };
	expect((await scan(ctx([other]).c)).suggestions.map((s) => s.spec.key)).toEqual(["zen", "zen-3"]);
});

test("two files of one source are copies whatever their keys; two that carry a third project's are not", async () => {
	const dir = join(t.paths.home, "AppImages");
	const catalogue = [imageTable("krita-app", "Krita Desktop", "k/krita")];
	releases["linuxdeploy/linuxdeploy"] = {
		tag_name: "v1.0.0",
		assets: [{ name: "linuxdeploy-x86_64.AppImage", size: 5 }],
	};
	elf(join(dir, "krita.AppImage"), {
		image: true,
		zsync: "gh-releases-zsync|K|Krita|latest|Krita-Desktop-*-x86_64.AppImage.zsync",
	});
	releases["K/Krita"] = {
		tag_name: "v2.0.0",
		assets: [{ name: "Krita-Desktop-2.0.0-x86_64.AppImage", size: 9_000_000 }],
	};
	elf(join(dir, "krita_desktop.AppImage"), { image: true });
	elf(join(dir, "paint.AppImage"), { image: true, zsync: PACKER });
	elf(join(dir, "write.AppImage"), { image: true, zsync: PACKER });
	const r = await scan({ ...ctx().c, catalogue });
	const at = (n: string) => MESSAGES.alsoFoundAt(`~/AppImages/${n}.AppImage`);
	expect(r.suggestions.map((s) => [s.path?.split("/").at(-1), s.also ?? []])).toEqual([
		["krita.AppImage", [at("krita_desktop")]],
		["krita_desktop.AppImage", [at("krita")]],
		["paint.AppImage", []],
		["write.AppImage", []],
	]);
});
