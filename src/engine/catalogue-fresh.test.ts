import { describe, expect, test } from "bun:test";
import type { AppSpec } from "../shared/types";
import type { FreshOpts, FreshReport } from "./catalogue-fresh";
import { checkCatalogue, exitCode, markdown } from "./catalogue-fresh";

// A fake GitHub: repos by lowercase owner/name and the owner logins that exist (lowercase, as the check asks). The fake reads the aliases out of the
// GraphQL query the check sends, so a test sees the batching and the owner lookups as GitHub would.
type FakeRepo = {
	nameWithOwner?: string;
	isArchived?: boolean;
	tag?: string;
	assets?: Array<string>;
	/** totalCount when it differs from assets: more files than GraphQL lists. */
	total?: number;
	/** The full list REST answers for releases/latest. */
	rest?: Array<string>;
};

type World = { repos: Record<string, FakeRepo>; owners: Array<string> };

type Call = { url: string; body: string; auth: string };

const app = (key: string, over: Partial<AppSpec> = {}): AppSpec => ({
	key,
	name: key,
	kind: "appimage",
	repo: `own/${key}`,
	asset: String.raw`x86_64\.AppImage$`,
	...over,
});

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** The GraphQL answer the world gives a query, with NOT_FOUND errors for what it lacks, as GitHub answers. */
function answer(world: World, query: string): Response {
	const data: Record<string, unknown> = { rateLimit: { cost: 1, remaining: 4999 } };
	const errors: Array<unknown> = [];

	for (const m of query.matchAll(/(r\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\)/g)) {
		const [, alias = "", owner = "", name = ""] = m;
		const repo = world.repos[`${owner}/${name}`.toLowerCase()];

		if (!repo) {
			data[alias] = null;
			errors.push({ type: "NOT_FOUND", path: [alias], message: "Could not resolve" });
			continue;
		}

		const assets = repo.assets ?? [];
		data[alias] = {
			nameWithOwner: repo.nameWithOwner ?? `${owner}/${name}`,
			isArchived: repo.isArchived ?? false,
			latestRelease:
				repo.tag === undefined
					? null
					: {
							tagName: repo.tag,
							publishedAt: "2026-11-01T00:00:00Z",
							url: "https://github.com/x",
							releaseAssets: { totalCount: repo.total ?? assets.length, nodes: assets.map((name) => ({ name })) },
						},
		};
	}

	for (const m of query.matchAll(/(o\d+): repositoryOwner\(login: "([^"]+)"\)/g)) {
		const [, alias = "", login = ""] = m;

		if (world.owners.includes(login)) {
			data[alias] = { login };
		} else {
			// As GitHub answers it: null, with no error, for a login nobody holds.
			data[alias] = null;
		}
	}

	return json({ data, errors });
}

/** A fetch over the world that records every call; REST releases/latest answers from rest. */
function fakeFetch(world: World, calls: Array<Call> = []): FreshOpts["fetch"] {
	return async (url, init) => {
		const headers = new Headers(init?.headers);
		const body = typeof init?.body === "string" ? init.body : "";
		calls.push({ url, body, auth: headers.get("Authorization") ?? "" });

		if (url.endsWith("/graphql")) {
			return answer(world, String(JSON.parse(body).query));
		}

		const repo = /\/repos\/(.+)\/releases\/latest$/.exec(url)?.[1] ?? "";
		const full = world.repos[repo.toLowerCase()];

		return full?.rest
			? json({ tag_name: full.tag, assets: full.rest.map((name) => ({ name })) })
			: json({ message: "Not Found" }, 404);
	};
}

const opts = (fetch: FreshOpts["fetch"], over: Partial<FreshOpts> = {}): FreshOpts => ({
	fetch,
	token: "t0k",
	sleep: async () => {},
	...over,
});

/** The findings as "key grade: reason" lines, the shape the assertions read best in. */
const lines = (r: FreshReport) => r.findings.map((f) => `${f.key} ${f.grade}: ${f.reason}`);

describe("checkCatalogue", () => {
	test("a table whose pattern picks one file of a versioned release has no finding", async () => {
		const calls: Array<Call> = [];

		const world = {
			repos: { "own/ok": { tag: "v1.2.3", assets: ["Ok-x86_64.AppImage", "Ok-aarch64.AppImage"] } },
			owners: ["own"],
		};

		const r = await checkCatalogue(
			[app("ok", { asset_aarch64: String.raw`aarch64\.AppImage$` })],
			opts(fakeFetch(world, calls)),
		);

		expect(lines(r)).toEqual([]);
		expect(r).toMatchObject({ tables: 1, checked: 1, otherForge: 0, noRelease: 0, requests: 1 });
		expect(calls[0]?.auth).toBe("Bearer t0k");
		expect(exitCode(r)).toBe(0);
	});

	test("a gone owner is a security finding, and only that, since anyone may claim the name", async () => {
		const world = { repos: {}, owners: [] };
		const r = await checkCatalogue([app("gone", { repo: "Ghost/gone" })], opts(fakeFetch(world)));

		expect(lines(r)).toEqual(["gone security: owner Ghost no longer exists on GitHub; anyone may register the name"]);
		expect(exitCode(r)).toBe(2);
	});

	test("a moved repo whose old owner is gone is still a security finding", async () => {
		const world = {
			repos: { "old/mv": { nameWithOwner: "new/mv", tag: "1.0", assets: ["x86_64.AppImage"] } },
			owners: ["new"],
		};

		const r = await checkCatalogue([app("mv", { repo: "old/mv" })], opts(fakeFetch(world)));

		expect(r.findings.map((f) => f.grade)).toEqual(["security"]);
	});

	test("a repo gone from an owner that still exists is broken, not security", async () => {
		const r = await checkCatalogue([app("nope")], opts(fakeFetch({ repos: {}, owners: ["own"] })));

		expect(lines(r)).toEqual(["nope broken: repo not found"]);
		expect(exitCode(r)).toBe(1);
	});

	test("moved and archived repos are notices and never fail the run", async () => {
		const world = {
			repos: {
				"own/mv": { nameWithOwner: "Other/mv", tag: "1.0", assets: ["x86_64.AppImage"] },
				"own/old": { isArchived: true, tag: "1.0", assets: ["x86_64.AppImage"] },
			},
			owners: ["own"],
		};

		const r = await checkCatalogue([app("mv"), app("old")], opts(fakeFetch(world)));

		expect(lines(r)).toEqual(["mv notice: moved to Other/mv", "old notice: archived"]);
		expect(exitCode(r)).toBe(0);
	});

	test("no release, no version, no match and two matches are each broken", async () => {
		const world = {
			repos: {
				"own/norel": {},
				"own/nover": { tag: "nightly", assets: ["x86_64.AppImage"] },
				"own/none": { tag: "1.0", assets: ["app.exe", "x86_64.AppImage.sha256"] },
				"own/two": { tag: "1.0", assets: ["a-x86_64.AppImage", "b-x86_64.AppImage"] },
				"own/arm": { tag: "1.0", assets: ["x86_64.AppImage"] },
			},
			owners: ["own"],
		};

		const r = await checkCatalogue(
			[app("norel"), app("nover"), app("none"), app("two"), app("arm", { asset_aarch64: "aarch64" })],
			opts(fakeFetch(world)),
		);

		expect(lines(r)).toEqual([
			"norel broken: no latest release",
			"nover broken: tag nightly holds no version",
			String.raw`none broken: x86_64: no file of 1.0 matches x86_64\.AppImage$`,
			"two broken: x86_64: 2 files of 1.0 match: a-x86_64.AppImage, b-x86_64.AppImage",
			"arm broken: aarch64: no file of 1.0 matches aarch64",
		]);
		expect(exitCode(r)).toBe(1);
		expect(exitCode(r, 5)).toBe(0);
		expect(exitCode(r, 4)).toBe(1);
	});

	test("a release with more than 100 files is read again over REST for the whole list", async () => {
		const calls: Array<Call> = [];

		const world = {
			repos: {
				"own/big": { tag: "2.0", assets: ["other.zip"], total: 150, rest: ["other.zip", "Big-x86_64.AppImage"] },
				"own/lost": { tag: "2.0", assets: ["other.zip"], total: 150 },
			},
			owners: ["own"],
		};

		const r = await checkCatalogue([app("big"), app("lost")], opts(fakeFetch(world, calls), { api: "http://gh.test" }));

		expect(lines(r)).toEqual(["lost unchecked: releases/latest answered 404"]);
		expect(calls.map((c) => c.url)).toEqual([
			"http://gh.test/graphql",
			"http://gh.test/repos/own/big/releases/latest",
			"http://gh.test/repos/own/lost/releases/latest",
		]);
	});

	test("REST answering without a tag leaves the table unchecked", async () => {
		const world = { repos: { "own/big": { tag: "2.0", assets: [], total: 150 } }, owners: ["own"] };

		const fetch: FreshOpts["fetch"] = async (url, init) =>
			url.endsWith("/graphql") ? fakeFetch(world)(url, init) : json({ assets: [] });

		const r = await checkCatalogue([app("big")], opts(fetch));

		expect(lines(r)).toEqual(["big unchecked: releases/latest answered no release"]);

		const down: FreshOpts["fetch"] = async (url, init) => {
			if (url.endsWith("/graphql")) {
				return fakeFetch(world)(url, init);
			}

			throw new Error("reset");
		};

		expect(lines(await checkCatalogue([app("big")], opts(down)))).toEqual([
			"big unchecked: could not reach GitHub: reset",
		]);
	});

	test("other forges and tables with no release to judge are counted, never asked", async () => {
		const calls: Array<Call> = [];

		const r = await checkCatalogue(
			[
				app("lab", { repo: "gitlab.com/g/lab" }),
				app("berg", { repo: "codeberg.org/o/berg" }),
				app("cmd", { kind: "command", repo: undefined }),
				app("links", { latest: "links:https://example.org/dl" }),
				app("pre", { kind: "file", prerelease: true }),
				app("norepo", { repo: undefined }),
			],
			opts(fakeFetch({ repos: {}, owners: [] }, calls)),
		);

		expect(r).toMatchObject({ tables: 6, checked: 0, otherForge: 2, noRelease: 4, requests: 0, findings: [] });
		expect(calls).toEqual([]);
	});

	test("repos go 50 to a query by default, each repo and owner asked once, with a pause between queries", async () => {
		const calls: Array<Call> = [];
		const pauses: Array<number> = [];
		const repos: Record<string, FakeRepo> = {};
		const apps: Array<AppSpec> = [];

		for (let i = 0; i < 60; i++) {
			repos[`own/a${i}`] = { tag: "1.0", assets: ["x86_64.AppImage"] };
			apps.push(app(`a${i}`));
		}

		apps.push(app("twin", { repo: "OWN/a0" }));

		const r = await checkCatalogue(
			apps,
			opts(fakeFetch({ repos, owners: ["own"] }, calls), { sleep: async (ms) => void pauses.push(ms) }),
		);

		expect(r.findings).toEqual([]);
		expect(r.checked).toBe(61);
		expect(calls.map((c) => (c.body.match(/repository\(/g) ?? []).length)).toEqual([50, 10]);
		expect(calls.map((c) => (c.body.match(/repositoryOwner\(/g) ?? []).length)).toEqual([1, 1]);
		expect(pauses).toEqual([1000]);
	});

	test("a batch GitHub fails on is split and asked again, down to one repo", async () => {
		const calls: Array<Call> = [];
		const world = { repos: { "own/a": { tag: "1.0", assets: ["x86_64.AppImage"] }, "own/b": {} }, owners: ["own"] };
		const inner = fakeFetch(world, calls);

		const fetch: FreshOpts["fetch"] = async (url, init) => {
			const res = await inner(url, init);
			const body = typeof init?.body === "string" ? init.body : "";

			// Fails any query that holds repo b, as a timeout on one slow repo would.
			return body.includes(String.raw`name: \"b\"`) ? json({ message: "Bad gateway" }, 502) : res;
		};

		const r = await checkCatalogue([app("a"), app("b")], opts(fetch));

		expect(lines(r)).toEqual(["b unchecked: GraphQL answered 502"]);
		expect(r.requests).toBe(3);
		expect(exitCode(r)).toBe(1);
	});

	test("an answer with no data is split like a server error, and says GitHub's reason when it gave one", async () => {
		const calls: Array<Call> = [];

		const inner = fakeFetch(
			{ repos: { "own/a": { tag: "1.0", assets: ["x86_64.AppImage"] } }, owners: ["own"] },
			calls,
		);

		const fetch: FreshOpts["fetch"] = async (url, init) =>
			calls.length === 0
				? (calls.push({ url, body: "", auth: "" }), json({ errors: [{ message: "timeout" }] }))
				: inner(url, init);

		const r = await checkCatalogue([app("a"), app("b")], opts(fetch));

		expect(lines(r)).toEqual(["b broken: repo not found"]);
		expect(calls).toHaveLength(3);

		const bare = await checkCatalogue(
			[app("a")],
			opts(async () => json({ data: null })),
		);

		expect(lines(bare)).toEqual(["a unchecked: GraphQL answered no data"]);

		const said = await checkCatalogue(
			[app("a")],
			opts(async () => json({ errors: [{ message: "timeout" }] })),
		);

		expect(lines(said)).toEqual(["a unchecked: timeout"]);
	});

	test("a refused token is not split: every table is unchecked after one request", async () => {
		const fetch: FreshOpts["fetch"] = async () => json({ message: "Bad credentials" }, 401);
		const r = await checkCatalogue([app("a"), app("b")], opts(fetch));

		expect(lines(r)).toEqual(["a unchecked: GraphQL answered 401", "b unchecked: GraphQL answered 401"]);
		expect(r.requests).toBe(1);
	});

	test("a network error leaves the batch unchecked", async () => {
		const fetch: FreshOpts["fetch"] = async () => {
			throw new Error("ECONNRESET");
		};

		const r = await checkCatalogue([app("a")], opts(fetch));

		expect(lines(r)).toEqual(["a unchecked: could not reach GitHub: ECONNRESET"]);
	});

	test("an error GitHub gives for one repo or owner other than not found leaves that table unchecked", async () => {
		const fetch: FreshOpts["fetch"] = async () =>
			json({
				data: {
					r0: null,
					r1: {
						nameWithOwner: "own/b",
						latestRelease: { tagName: "1.0", releaseAssets: { totalCount: 1, nodes: [{ name: "x86_64.AppImage" }] } },
					},
					o0: null,
				},
				errors: [
					{ type: "FORBIDDEN", path: ["r0"], message: "Repository access blocked" },
					{ type: "FORBIDDEN", path: ["o0"], message: "Owner blocked" },
				],
			});

		const r = await checkCatalogue([app("a"), app("b"), app("c")], opts(fetch));

		expect(lines(r)).toEqual([
			"a unchecked: Repository access blocked",
			"c unchecked: GraphQL answered nothing for it",
		]);
	});

	test("a secondary rate limit waits retry-after seconds and tries once more", async () => {
		const pauses: Array<number> = [];
		let n = 0;
		const world = { repos: { "own/a": { tag: "1.0", assets: ["x86_64.AppImage"] } }, owners: ["own"] };

		const fetch: FreshOpts["fetch"] = async (url, init) =>
			n++ === 0 ? json({}, 403, { "retry-after": "30" }) : fakeFetch(world)(url, init);

		const r = await checkCatalogue([app("a")], opts(fetch, { sleep: async (ms) => void pauses.push(ms) }));

		expect(r.findings).toEqual([]);
		expect(pauses).toEqual([30_000]);
		expect(r.requests).toBe(2);
	});

	test("a second rate limit, or one asking to wait too long, gives up on the batch", async () => {
		const again: FreshOpts["fetch"] = async () => json({}, 429, { "retry-after": "1" });
		const long: FreshOpts["fetch"] = async () => json({}, 403, { "retry-after": "3600" });

		expect(lines(await checkCatalogue([app("a")], opts(again)))).toEqual([
			"a unchecked: rate limited (retry-after 1s)",
		]);
		expect(lines(await checkCatalogue([app("a")], opts(long)))).toEqual([
			"a unchecked: rate limited (retry-after 3600s)",
		]);
	});

	test("a nearly spent budget waits for the reset, or gives up when the reset is far off", async () => {
		const world = { repos: { "own/a": { tag: "1.0", assets: ["x86_64.AppImage"] } }, owners: ["own"] };

		const lowSoon: FreshOpts["fetch"] = async (url, init) => {
			const res = await fakeFetch(world)(url, init);
			const reset = String(Math.floor(Date.now() / 1000) + 10);

			return new Response(res.body, { headers: { "x-ratelimit-remaining": "3", "x-ratelimit-reset": reset } });
		};

		const late = { repos: { ...world.repos, "own/b": { tag: "1.0", assets: ["x86_64.AppImage"] } }, owners: ["own"] };

		const lowLate: FreshOpts["fetch"] = async (url, init) => {
			const res = await fakeFetch(late)(url, init);
			const reset = String(Math.floor(Date.now() / 1000) + 3600);

			return new Response(res.body, { headers: { "x-ratelimit-remaining": "3", "x-ratelimit-reset": reset } });
		};

		const pauses: Array<number> = [];

		const soon = await checkCatalogue([app("a")], opts(lowSoon, { sleep: async (ms) => void pauses.push(ms) }));
		expect(soon.findings).toEqual([]);
		expect(pauses).toHaveLength(1);
		expect(pauses[0]).toBeGreaterThan(9000);

		// With the reset an hour off, the answer in hand still counts; only the next query is not sent.
		const late1 = await checkCatalogue([app("a"), app("b")], opts(lowLate, { batch: 1 }));
		expect(lines(late1)).toEqual(["b unchecked: rate limit nearly spent (3 left)"]);
		expect(late1.requests).toBe(1);
	});
});

describe("checkCatalogue, odd answers and repo forms", () => {
	test("an answer that is not JSON leaves its tables unchecked instead of ending the run", async () => {
		const html: FreshOpts["fetch"] = async () => new Response("<html>bad gateway</html>", { status: 200 });

		expect(lines(await checkCatalogue([app("a")], opts(html)))).toEqual([
			"a unchecked: GitHub answered 200 with no JSON",
		]);
	});

	test("a repo written with github.com in front is asked for as owner/name", async () => {
		const calls: Array<Call> = [];
		const world = { repos: { "own/a": { tag: "1.0", assets: ["x86_64.AppImage"] } }, owners: ["own"] };
		const report = await checkCatalogue([app("a", { repo: "github.com/own/a" })], opts(fakeFetch(world, calls)));

		expect(report.findings).toEqual([]);
		expect(calls[0]?.body).toContain(String.raw`owner: \"own\"`);
	});
});

describe("exitCode and markdown", () => {
	const report: FreshReport = {
		tables: 5,
		checked: 4,
		otherForge: 1,
		noRelease: 0,
		requests: 2,
		findings: [
			{ key: "n", repo: "o/n", grade: "notice", reason: "archived" },
			{ key: "b", repo: "o/b", grade: "broken", reason: "x86_64: 2 files of 1.0 match: a|b" },
			{ key: "b", repo: "o/b", grade: "broken", reason: "aarch64: no file" },
		],
	};

	test("one table with two broken findings counts once against the threshold", () => {
		expect(exitCode(report)).toBe(1);
		expect(exitCode(report, 1)).toBe(0);
		expect(exitCode({ ...report, findings: [report.findings[0]!] })).toBe(0);
	});

	test("the report gives the counts, then a table per grade worst first, pipes escaped", () => {
		const text = markdown(report);

		expect(text).toContain("- Tables: 5\n- Checked against GitHub: 4\n- Skipped, other forge: 1");
		expect(text).toContain("- security: 0\n- broken: 1\n- unchecked: 0\n- notice: 1\n- Requests: 2");
		expect(text).not.toContain("## Security");
		expect(text.indexOf("## Broken")).toBeLessThan(text.indexOf("## Notice"));
		expect(text).toContain(String.raw`| b | o/b | x86_64: 2 files of 1.0 match: a\|b |`);
	});
});
