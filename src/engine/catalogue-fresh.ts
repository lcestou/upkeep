import type { AppSpec } from "../shared/types";
import type { Arch } from "./arch";
import { assetFor } from "./arch";
import { forgeOf } from "./forge";
import type { Failure, FetchLike, Release } from "./github";
import { GITHUB_API, isFailure, parseRelease, pickAsset, record, str } from "./github";
import { canList } from "./kinds/release";

// The catalogue freshness check (scripts/catalogue-fresh.ts): every table's repo and latest release read from GitHub
// in batched GraphQL queries, then judged with the engine's own release parser and asset pick, so a table graded
// sound here is one a check would accept.

/**
 * security: the owner's name is free, so whoever registers it decides what the table installs. broken: a check would
 * not offer the latest release. notice: works today but wants a look. unchecked: GitHub did not answer for it.
 */
export type Grade = "security" | "broken" | "notice" | "unchecked";

export type Finding = { key: string; repo: string; grade: Grade; reason: string };

export type FreshReport = {
	tables: number;
	/** Tables judged against a GitHub release. */
	checked: number;
	/** Release tables on GitLab, Codeberg or a self-hosted forge. */
	otherForge: number;
	/** Tables with no release to judge: commands, sources, a latest: source, or a pre-release pick. */
	noRelease: number;
	requests: number;
	findings: Array<Finding>;
};

export type FreshOpts = {
	fetch: FetchLike;
	token: string;
	api?: string;
	/** Repos per GraphQL query: 50 keeps each query well under GitHub's node and time limits. */
	batch?: number;
	/** Pauses between queries and for the rate limit; tests pass one that returns at once. */
	sleep?: (ms: number) => Promise<void>;
};

/** One repo's answer, as much of it as the grades need. */
type RepoAnswer = {
	nameWithOwner: string;
	isArchived: boolean;
	release: Release | null;
	/** latestRelease listed more files than the first 100 GraphQL returns, so the list is read again over REST. */
	truncated: boolean;
};

/** null: GitHub says not found. A failure: it could not say, for the reason in its detail. */
type Lookup = { repos: Map<string, RepoAnswer | null | Failure>; owners: Map<string, boolean | Failure> };

const ASSETS_PER_QUERY = 100;

/** Below this many points left in the hour, the check waits for the reset rather than spend the rest. */
const RATE_FLOOR = 50;

/** The longest wait for a rate-limit reset; past it the remaining tables are reported unchecked. */
const MAX_WAIT_MS = 15 * 60_000;

/**
 * Checks every table that installs from a GitHub release and grades what it finds. A table on another forge or with no
 * release to judge is only counted. Each repo is asked once, however many tables share it, and each owner once.
 */
export async function checkCatalogue(apps: Array<AppSpec>, opts: FreshOpts): Promise<FreshReport> {
	const report: FreshReport = {
		tables: apps.length,
		checked: 0,
		otherForge: 0,
		noRelease: 0,
		requests: 0,
		findings: [],
	};

	const github: Array<AppSpec & { repo: string }> = [];

	for (const app of apps) {
		const forge = app.repo ? forgeOf(app.repo, app.forge) : null;

		if (!app.repo || !canList(app) || app.latest !== undefined || app.prerelease === true) {
			report.noRelease++;
		} else if (forge?.kind === "github") {
			// The path, so a table written as github.com/owner/name asks for owner/name.
			github.push({ ...app, repo: forge.path });
		} else {
			report.otherForge++;
		}
	}

	const lookup = await lookUp(
		github.map((a) => a.repo),
		opts,
		report,
	);

	for (const app of github) {
		report.checked++;
		// oxlint-disable-next-line no-await-in-loop -- a release over 100 files is read over REST, one request at a time
		report.findings.push(...(await judge(app, lookup, opts, report)));
	}

	return report;
}

/**
 * The findings for one table. A gone owner is the only security grade: a repo that is gone while its owner still
 * exists can only come back from that owner, and a moved repo still answers through GitHub's redirect.
 */
async function judge(
	app: AppSpec & { repo: string },
	lookup: Lookup,
	opts: FreshOpts,
	report: FreshReport,
): Promise<Array<Finding>> {
	const say = (grade: Grade, reason: string): Finding => ({ key: app.key, repo: app.repo, grade, reason });
	const owner = ownerOf(app.repo);
	const known = lookup.owners.get(owner);
	const answer = lookup.repos.get(app.repo.toLowerCase());

	if (known === false) {
		return [
			say("security", `owner ${app.repo.split("/")[0]} no longer exists on GitHub; anyone may register the name`),
		];
	}

	if (answer === undefined || isFailure(answer)) {
		return [say("unchecked", answer?.detail ?? "no answer")];
	}

	if (answer === null) {
		return [say("broken", "repo not found")];
	}

	const found: Array<Finding> = [];

	if (answer.nameWithOwner.toLowerCase() !== app.repo.toLowerCase()) {
		found.push(say("notice", `moved to ${answer.nameWithOwner}`));
	}

	if (answer.isArchived) {
		found.push(say("notice", "archived"));
	}

	let release = answer.release;

	if (release === null) {
		return [...found, say("broken", "no latest release")];
	}

	if (answer.truncated) {
		const full = await restRelease(answer.nameWithOwner, opts, report);

		if (isFailure(full)) {
			return [...found, say("unchecked", full.detail)];
		}

		release = full;
	}

	if (release.version === null) {
		found.push(say("broken", `tag ${release.tag} holds no version`));
	}

	for (const arch of ["x86_64", "aarch64"] satisfies Array<Arch>) {
		const pattern = assetFor(app, arch);

		if (pattern === undefined) {
			continue;
		}

		const pick = pickAsset(release, pattern);

		if (!pick) {
			found.push(say("broken", `${arch}: no file of ${release.tag} matches ${pattern}`));
		} else if (pick.count > 1) {
			found.push(say("broken", `${arch}: ${pick.count} files of ${release.tag} match: ${pick.names.join(", ")}`));
		}
	}

	return found;
}

/** The owner part of an owner/name repo, lowercased: GitHub logins are not case sensitive. */
function ownerOf(repo: string): string {
	return (repo.split("/")[0] ?? "").toLowerCase();
}

/**
 * Asks GitHub for every repo and its owner, a batch per query, one query at a time with a pause between. A batch that
 * fails on GitHub's side is split in two and asked again, so one slow repo does not cost the other 49 their answer.
 */
async function lookUp(repos: Array<string>, opts: FreshOpts, report: FreshReport): Promise<Lookup> {
	const lookup: Lookup = { repos: new Map(), owners: new Map() };
	const unique = [...new Map(repos.map((r) => [r.toLowerCase(), r])).values()];
	const size = opts.batch ?? 50;
	const queue: Array<Array<string>> = [];

	for (let i = 0; i < unique.length; i += size) {
		queue.push(unique.slice(i, i + size));
	}

	let batch = queue.shift();

	while (batch) {
		// One query at a time is the point: GitHub asks clients not to send them side by side.
		// oxlint-disable-next-line no-await-in-loop -- one request at a time, as GitHub's guidelines ask
		const failed = await askBatch(batch, opts, report, lookup);

		if (failed !== null) {
			if (batch.length > 1 && failed.split) {
				const half = Math.ceil(batch.length / 2);
				queue.unshift(batch.slice(0, half), batch.slice(half));
			} else {
				for (const repo of batch) {
					lookup.repos.set(repo.toLowerCase(), failed.reason);
				}
			}
		}

		batch = queue.shift();

		if (batch) {
			// oxlint-disable-next-line no-await-in-loop -- the pause between queries is the point
			await (opts.sleep ?? Bun.sleep)(1000);
		}
	}

	return lookup;
}

/**
 * One GraphQL query for a batch of repos and their owners, its answers written into lookup. Returns null when it
 * answered, else why not and whether a smaller batch may do better (a server error or timeout may; a refused token won't).
 */
async function askBatch(
	batch: Array<string>,
	opts: FreshOpts,
	report: FreshReport,
	lookup: Lookup,
): Promise<{ reason: Failure; split: boolean } | null> {
	const owners = [...new Set(batch.map(ownerOf))];

	const parts = [
		"rateLimit { cost remaining resetAt }",
		...batch.map((repo, i) => {
			const [owner, name] = repo.split("/");

			return `r${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { nameWithOwner isArchived latestRelease { tagName publishedAt url releaseAssets(first: ${ASSETS_PER_QUERY}) { totalCount nodes { name } } } }`;
		}),
		...owners.map((o, i) => `o${i}: repositoryOwner(login: ${JSON.stringify(o)}) { login }`),
	];

	const res = await send(`${opts.api ?? GITHUB_API}/graphql`, opts, report, {
		method: "POST",
		body: JSON.stringify({ query: `query { ${parts.join(" ")} }` }),
	});

	if (isFailure(res)) {
		return { reason: res, split: false };
	}

	if (!res.ok) {
		return { reason: http(`GraphQL answered ${res.status}`), split: res.status >= 500 };
	}

	// An HTML error page in place of JSON leaves this batch unchecked instead of ending the run.
	const body = await res.json().then(record, () => null);

	if (body === null) {
		return { reason: http(`GitHub answered ${res.status} with no JSON`), split: false };
	}

	const data = record(body.data);
	const notFound = new Set<string>();
	const otherErrors = new Map<string, Failure>();

	for (const e of Array.isArray(body.errors) ? body.errors : []) {
		const err = record(e);
		const alias = str(Array.isArray(err.path) ? err.path[0] : undefined);

		if (str(err.type) === "NOT_FOUND") {
			notFound.add(alias);
		} else {
			otherErrors.set(alias, http(str(err.message) || "GraphQL error"));
		}
	}

	if (body.data === undefined || body.data === null) {
		return { reason: otherErrors.get("") ?? http("GraphQL answered no data"), split: true };
	}

	for (const [i, repo] of batch.entries()) {
		const alias = `r${i}`;
		lookup.repos.set(repo.toLowerCase(), repoAnswer(data[alias], notFound.has(alias), otherErrors.get(alias)));
	}

	for (const [i, owner] of owners.entries()) {
		const alias = `o${i}`;
		const found = data[alias] !== null && data[alias] !== undefined;

		// GitHub answers a login nobody holds with null and no error, unlike a missing repo's NOT_FOUND.
		lookup.owners.set(owner, found || (otherErrors.get(alias) ?? false));
	}

	return null;
}

/** One repository field of the GraphQL answer read as a RepoAnswer: null for not found, a failure for another error. */
function repoAnswer(cause: unknown, notFound: boolean, error: Failure | undefined): RepoAnswer | null | Failure {
	const repo = record(cause);

	if (!str(repo.nameWithOwner)) {
		return notFound ? null : (error ?? http("GraphQL answered nothing for it"));
	}

	const latest = repo.latestRelease === null || repo.latestRelease === undefined ? null : record(repo.latestRelease);
	const files = record(latest?.releaseAssets);
	const names = Array.isArray(files.nodes) ? files.nodes.map((n) => ({ name: str(record(n).name) })) : [];

	const release = latest
		? parseRelease({ tag_name: latest.tagName, published_at: latest.publishedAt, html_url: latest.url, assets: names })
		: null;

	return {
		nameWithOwner: str(repo.nameWithOwner),
		isArchived: repo.isArchived === true,
		release,
		truncated: Number(files.totalCount) > names.length,
	};
}

/** The latest release over REST, whose answer lists every file; a failure says why it could not be read. */
async function restRelease(repo: string, opts: FreshOpts, report: FreshReport): Promise<Release | Failure> {
	const res = await send(`${opts.api ?? GITHUB_API}/repos/${repo}/releases/latest`, opts, report, { method: "GET" });

	if (isFailure(res)) {
		return res;
	}

	if (!res.ok) {
		return http(`releases/latest answered ${res.status}`);
	}

	const body = await res.json().then(record, () => null);

	if (body === null) {
		return http(`GitHub answered ${res.status} with no JSON`);
	}

	return parseRelease(body) ?? http("releases/latest answered no release");
}

/** Runs whose budget ran out with the reset too far off, and why: their next request is refused without being sent. */
const spent = new WeakMap<FreshReport, string>();

/**
 * One request with the token, counted. It honours GitHub's limits: a 403 or 429 with retry-after waits that long and
 * tries once more, and an answer that leaves fewer than RATE_FLOOR points waits for the reset before the next request
 * goes out. A wait past MAX_WAIT_MS gives up with a reason instead of holding a CI runner for an hour.
 */
async function send(
	url: string,
	opts: FreshOpts,
	report: FreshReport,
	init: RequestInit,
	retried = false,
): Promise<Response | Failure> {
	const sleep = opts.sleep ?? Bun.sleep;
	const gaveUp = spent.get(report);

	if (gaveUp) {
		return { failure: "rate", detail: gaveUp };
	}

	let res: Response;
	report.requests++;

	try {
		res = await opts.fetch(url, {
			...init,
			headers: {
				Authorization: `Bearer ${opts.token}`,
				Accept: "application/vnd.github+json",
				"User-Agent": "upkeep-catalogue-fresh",
			},
		});
	} catch (error) {
		return {
			failure: "network",
			detail: `could not reach GitHub: ${error instanceof Error ? error.message : String(error)}`,
		};
	}

	const retryAfter = Number(res.headers.get("retry-after") ?? Number.NaN);

	if ((res.status === 403 || res.status === 429) && !Number.isNaN(retryAfter)) {
		if (retried || retryAfter * 1000 > MAX_WAIT_MS) {
			return { failure: "rate", detail: `rate limited (retry-after ${retryAfter}s)` };
		}

		await sleep(retryAfter * 1000);

		return send(url, opts, report, init, true);
	}

	const remaining = Number(res.headers.get("x-ratelimit-remaining") ?? Number.NaN);
	const reset = Number(res.headers.get("x-ratelimit-reset") ?? Number.NaN);

	if (remaining < RATE_FLOOR && !Number.isNaN(reset)) {
		const wait = Math.max(0, reset * 1000 - Date.now()) + 1000;

		if (wait > MAX_WAIT_MS) {
			// This answer is good; it is the next request that would have to wait too long.
			spent.set(report, `rate limit nearly spent (${remaining} left)`);

			return res;
		}

		await sleep(wait);
	}

	return res;
}

/** A failure GitHub answered, with what it said. */
function http(detail: string): Failure {
	return { failure: "http", detail };
}

/**
 * The script's exit code: 2 when any table has the security grade, 1 when more tables than maxBroken are broken or
 * unchecked (an unanswered table is not a sound one), else 0. A notice never fails the run.
 */
export function exitCode(report: FreshReport, maxBroken = 0): number {
	if (report.findings.some((f) => f.grade === "security")) {
		return 2;
	}

	const bad = new Set(report.findings.filter((f) => f.grade === "broken" || f.grade === "unchecked").map((f) => f.key));

	return bad.size > maxBroken ? 1 : 0;
}

const ORDER: Array<Grade> = ["security", "broken", "unchecked", "notice"];

const TITLES: Record<Grade, string> = {
	security: "Security: owner gone",
	broken: "Broken: a check would offer nothing",
	unchecked: "Unchecked: GitHub did not answer",
	notice: "Notice: moved or archived",
};

/** The report as markdown: the counts, then one table per grade, worst first. A grade with no findings is left out. */
export function markdown(report: FreshReport): string {
	const count = (g: Grade) => new Set(report.findings.filter((f) => f.grade === g).map((f) => f.key)).size;

	const lines = [
		"# Catalogue freshness",
		"",
		`- Tables: ${report.tables}`,
		`- Checked against GitHub: ${report.checked}`,
		`- Skipped, other forge: ${report.otherForge}`,
		`- Skipped, no release to judge: ${report.noRelease}`,
		...ORDER.map((g) => `- ${g}: ${count(g)}`),
		`- Requests: ${report.requests}`,
	];

	for (const grade of ORDER) {
		const rows = report.findings.filter((f) => f.grade === grade);

		if (rows.length === 0) {
			continue;
		}

		lines.push(
			"",
			`## ${TITLES[grade]}`,
			"",
			"| table | repo | finding |",
			"|---|---|---|",
			...rows.map((f) => `| ${f.key} | ${f.repo} | ${f.reason.replaceAll("|", String.raw`\|`)} |`),
		);
	}

	return `${lines.join("\n")}\n`;
}
