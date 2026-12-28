import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CATALOGUE_URL, HOME } from "../bun/about";
import { createEngine } from "./engine";
import type { FetchLike } from "./github";
import { recordingRun, script, tempHome } from "./testkit";

// What README's "If Upkeep stops being updated" promises: with Upkeep's own repo gone, the apps still check, install
// and restore.

const MANIFEST = `
[apps.tool]
name = "Tool"
kind = "file"
repo = "o/tool"
asset = 'tool-linux$'
dest = "~/.local/bin/tool"
`;

/** Upkeep's owner and repo as every address of it holds them: the site, the API and the raw files. */
const OWN = new URL(HOME).pathname;

const PROGRAM = new TextEncoder().encode('#!/bin/sh\necho "tool 1.1.0"\n');

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("engine-gone");
	mkdirSync(join(t.dir, "proc"));
});

afterEach(() => t.cleanup());

/** The app's own project, up and well. */
const appFetch: FetchLike = async (url) => {
	if (url === "https://api.github.com/repos/o/tool") {
		return Response.json({ id: 7, full_name: "o/tool", owner: { id: 1 } });
	}

	if (url === "https://api.github.com/repos/o/tool/releases/latest") {
		return Response.json({
			tag_name: "v1.1.0",
			html_url: "https://github.com/o/tool/releases/tag/v1.1.0",
			published_at: "2026-11-09T00:00:00Z",
			body: "",
			assets: [
				{
					name: "tool-linux",
					browser_download_url: "https://dl.test/tool-linux",
					size: PROGRAM.length,
					digest: null,
				},
			],
		});
	}

	return url === "https://dl.test/tool-linux" ? new Response(PROGRAM) : new Response("{}", { status: 404 });
};

// The failed connection goes first: an index.txt answered 404 is kept for an hour, a failed connection is not.
test.each<[string, () => Response]>([
	[
		"cannot be reached",
		() => {
			throw new TypeError("Unable to connect. Is the computer able to access the url?");
		},
	],
	["answers 404", () => new Response("404: Not Found", { status: 404 })],
])("with Upkeep's own repo gone (%s), an app still checks, installs and restores", async (_how, gone) => {
	writeFileSync(join(t.dir, "seed.toml"), MANIFEST);
	script(join(t.paths.home, ".local/bin/tool"), 'echo "tool 1.0.0"');
	const refused: Array<string> = [];

	const { run } = recordingRun(t.paths, (argv) =>
		["gh", "flatpak", "snap", "apt-cache"].includes(argv[0] ?? "")
			? { code: 127, stdout: "", stderr: "", timedOut: false }
			: undefined,
	);

	const engine = createEngine({
		paths: t.paths,
		seedManifest: join(t.dir, "seed.toml"),
		catalogueUrl: CATALOGUE_URL,
		fetch: async (url, init) => {
			if (url.includes(OWN)) {
				refused.push(url);

				return gone();
			}

			return appFetch(url, init);
		},
		run,
		now: () => new Date(),
		procRoot: join(t.dir, "proc"),
		retryMs: 1,
		pollMs: 10,
		version: "9.9.9",
		freeBytes: () => 1e12,
	});

	/** Every row there is, so one added for an error would show. */
	const rows = () => engine.snapshot().apps.map((a) => [a.key, a.status, a.installed, a.detail]);

	await engine.check();
	expect(rows()).toEqual([["tool", "ready", "1.0.0", undefined]]);

	expect(await engine.install(["tool"])).toEqual({ started: true });
	await engine.idle();
	expect(engine.snapshot().run.results.map((r) => [r.key, r.result])).toEqual([["tool", "updated"]]);
	engine.dismissSummary();
	expect(rows()).toEqual([["tool", "fresh", "1.1.0", undefined]]);

	// A restore skips the version it leaves, so the row reads held, as with the repo up.
	expect(await engine.restore("tool", "1.0.0")).toEqual({ ok: true });
	expect(rows()).toEqual([["tool", "held", "1.0.0", undefined]]);
	// None of it asked Upkeep's repo for anything.
	expect(refused).toEqual([]);

	// Add app is what asks it, for a name the shipped catalogue lacks: nothing is found, and the list stays well.
	expect((await engine.suggest("newtool")).suggestions).toEqual([]);
	expect(refused).toEqual([`${CATALOGUE_URL}/index.txt`]);
	await engine.check();
	expect(rows()).toEqual([["tool", "held", "1.0.0", undefined]]);
});
