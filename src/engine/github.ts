import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { MESSAGES } from "../shared/messages";
import type { Run } from "./run";
import { tagVersion } from "./version";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type Asset = {
	name: string;
	url: string;
	size: number;
	digest: string | null;
	/** GitHub's API address for the file: the way in to a private repo's file, with a token. Set for GitHub only. */
	api?: string;
	/** The hash the release's own checksum file lists for this file, read at check time when there is no digest. */
	sum?: Sum;
};

/** A hash a release's checksum file lists for one asset, as lowercase hex, and that file's name. */
export type Sum = { algo: "sha256" | "sha512"; hex: string; file: string };

export type Release = {
	tag: string;
	/** The tag's version, or null when it is not a tracked version (no dot). */
	version: string | null;
	url: string;
	publishedAt: string;
	notes: string;
	assets: Array<Asset>;
	/** The forge marks it a pre-release. Only a release list says so; releases/latest never answers with one. */
	prerelease?: boolean;
	/** GitHub says the release is immutable: its files cannot change after it was published. */
	immutable?: boolean;
};

/** How many releases a list asks for: the newest few, for a pre-release pick and the versions a person may install. */
export const RELEASE_LIST = 10;

export type Failure = { failure: "rate" | "network" | "http"; detail: string; resetAt?: string };

/** GitHub's budget from an answer's headers; resetAt is when the hour starts over, when GitHub says. */
export type Rate = { limit: number; remaining: number; resetAt?: string };

export type ReleaseOpts = {
	cacheDir: string;
	token?: string | null;
	fetch: FetchLike;
	/** Called with the budget headers of each GitHub answer. */
	onRate?: (rate: Rate) => void;
	/** Tests point this at a local server. The token is only ever sent to the real one. */
	api?: string;
	/** npm-tags: the installed version, so the pick is never older than it. */
	installed?: string;
	/** A release by its tag instead of the latest one: the installed version's, for its restore point. */
	tag?: string;
};

export const GITHUB_API = "https://api.github.com";

/** Tells a failure from a result by its failure field, which no result type carries. */
export function isFailure(v: unknown): v is Failure {
	return isObject(v) && "failure" in v;
}

/** ms since 1970 as an ISO time, or undefined past the last date there is, where toISOString throws. */
export function isoAt(ms: number): string | undefined {
	const d = new Date(ms);

	return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** Anything that is not a string reads as empty, so a missing field and a wrong-typed one are the same. */
export function str(v: unknown): string {
	return typeof v === "string" ? v : "";
}

/** The top-level "version" of a JSON text, never one nested deeper; undefined when it is not JSON or has none. */
export function jsonVersion(text: string): string | undefined {
	try {
		// A file saved with a byte-order mark is still JSON to the app that wrote it.
		return str(record(JSON.parse(text.replace(/^\uFEFF/, ""))).version).trim() || undefined;
	} catch {
		return undefined;
	}
}

/** A JSON value read as a table of fields. Anything that is not an object, null included, reads as an empty one. */
export function record(v: unknown): Record<string, unknown> {
	return isObject(v) ? v : {};
}

/** Any non-null object, an array included: reading any key of one gives a value or undefined, never a throw. */
function isObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null;
}

/**
 * Null when the body has no tag. An asset that is not an object is skipped; a missing field reads as empty. Gitea and
 * Forgejo answer in this same shape, without the digest.
 */
export function parseRelease(body: unknown): Release | null {
	if (typeof body !== "object" || body === null) {
		return null;
	}

	const b = record(body);
	const tag = str(b.tag_name);

	if (!tag) {
		return null;
	}

	const assets: Array<Asset> = [];

	if (Array.isArray(b.assets)) {
		for (const item of b.assets) {
			if (typeof item !== "object" || item === null) {
				continue;
			}

			const a = record(item);
			assets.push({
				name: str(a.name),
				url: str(a.browser_download_url),
				api: str(a.url).startsWith(`${GITHUB_API}/`) ? str(a.url) : undefined,
				size: typeof a.size === "number" ? a.size : 0,
				digest: typeof a.digest === "string" && a.digest ? a.digest : null,
			});
		}
	}

	const release: Release = {
		tag,
		version: tagVersion(tag),
		url: str(b.html_url),
		publishedAt: str(b.published_at),
		notes: str(b.body),
		assets,
		prerelease: b.prerelease === true,
	};

	if (b.immutable === true) {
		release.immutable = true;
	}

	return release;
}

/** A release list's body as releases, newest first as the forge lists them. A draft or an entry with no tag is left out. */
export function parseReleases(body: unknown, parse: (item: unknown) => Release | null = parseRelease): Array<Release> {
	if (!Array.isArray(body)) {
		return [];
	}

	return body.flatMap((item) => {
		const r = record(item).draft === true ? null : parse(item);

		return r ? [r] : [];
	});
}

type Cached = { etag: string; body: string };

/** Null for a missing, unreadable or malformed cache file, which then costs one full request. */
function readCache(file: string): Cached | null {
	try {
		const c = record(JSON.parse(readFileSync(file, "utf8")));

		return typeof c.etag === "string" && typeof c.body === "string" ? { etag: c.etag, body: c.body } : null;
	} catch {
		return null;
	}
}

/** One answer of a revalidated GET: fromCache when the server said 304 and text is what was cached. */
export type Revalidated = { res: Response; text: string; fromCache: boolean };

/**
 * A GET sent with the etag cached in cacheFile, so an unchanged answer costs no budget. A fresh 2xx answer with an
 * etag is cached through a temp name and a rename; any other answer is returned as it came and never cached. Throws
 * what fetch throws.
 */
export async function revalidate(
	url: string,
	cacheFile: string,
	headers: Record<string, string>,
	fetch: FetchLike,
): Promise<Revalidated> {
	const cached = readCache(cacheFile);
	const sent = cached ? { ...headers, "If-None-Match": cached.etag } : headers;
	const res = await fetch(url, { headers: sent });

	if (res.status === 304 && cached) {
		return { res, text: cached.body, fromCache: true };
	}

	const text = await res.text();
	const etag = res.headers.get("etag");

	if (res.ok && etag) {
		const tmp = `${cacheFile}.${process.pid}.tmp`;

		try {
			mkdirSync(dirname(cacheFile), { recursive: true });
			writeFileSync(tmp, JSON.stringify({ etag, body: text }));
			renameSync(tmp, cacheFile);
		} catch {
			// A full disk: the answer is good without its copy, which only saves budget next time.
			rmSync(tmp, { force: true });
		}
	}

	return { res, text, fromCache: false };
}

type RateRead = { hasRate: boolean; remaining: number; resetAt?: string };

/** The budget headers of one GitHub answer, passed on to onRate. Absent headers read as no budget known. */
function readRate(res: Response, opts: ReleaseOpts): RateRead {
	const limit = Number(res.headers.get("x-ratelimit-limit"));
	const remaining = Number(res.headers.get("x-ratelimit-remaining"));
	const hasRate = res.headers.has("x-ratelimit-remaining") && Number.isFinite(limit) && Number.isFinite(remaining);
	const reset = Number(res.headers.get("x-ratelimit-reset"));
	const resetAt = reset > 0 ? isoAt(reset * 1000) : undefined;

	if (hasRate) {
		opts.onRate?.(resetAt ? { limit, remaining, resetAt } : { limit, remaining });
	}

	return { hasRate, remaining, resetAt };
}

/** Only an error answer can be a rate limit: release notes may quote the phrase. */
function rateFailure(res: Response, text: string, rate: RateRead): Failure | null {
	if (
		!res.ok &&
		(text.includes("API rate limit exceeded") ||
			text.includes("secondary rate limit") ||
			((res.status === 403 || res.status === 429) && rate.hasRate && rate.remaining === 0))
	) {
		return {
			failure: "rate",
			detail: MESSAGES.rateLimitSearch(),
			resetAt: rate.resetAt,
		};
	}

	return null;
}

/** A GitHub API GET with the token, the budget headers and the rate rules of fetchRelease. */
async function githubJson(path: string, opts: ReleaseOpts): Promise<{ status: number; body: unknown } | Failure> {
	const api = opts.api ?? GITHUB_API;
	const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "upkeep" };

	if (opts.token && api === GITHUB_API) {
		headers.Authorization = `Bearer ${opts.token}`;
	}

	let res: Response;

	try {
		res = await opts.fetch(`${api}${path}`, { headers });
	} catch (error) {
		return {
			failure: "network",
			detail: MESSAGES.couldNotReachGithubSearch(error instanceof Error ? error.message : String(error)),
		};
	}

	const text = await res.text();
	const limited = rateFailure(res, text, readRate(res, opts));

	if (limited) {
		return limited;
	}

	try {
		return { status: res.status, body: res.ok ? JSON.parse(text) : null };
	} catch {
		return { failure: "http", detail: MESSAGES.githubNotJson(path) };
	}
}

export type Comparison = {
	status: "ahead" | "behind" | "identical" | "diverged";
	ahead: number;
	commits: Array<{ sha: string; title: string }>;
};

/**
 * The last comparison per cache folder, API and repo: a check that finds the same build and the same tag spends no
 * budget and does not fetch GitHub's large compare answer again. One per repo, so a new build or tag replaces it.
 * shortcut: a tag force-moved onto other commits keeps its old count until the build or tag changes or Upkeep restarts;
 * revalidate with an etag if that ever matters.
 */
const compared = new Map<string, { base: string; head: string; result: Comparison }>();

/**
 * How far head is ahead of base on GitHub, with up to 30 of the newest commits up to head. base is a sha or a tag. The
 * same pair asked again answers from memory; a failure is never kept.
 */
export async function compareRefs(
	repo: string,
	base: string,
	head: string,
	opts: ReleaseOpts,
): Promise<Comparison | Failure> {
	const key = `${opts.cacheDir}\n${opts.api ?? GITHUB_API}\n${repo}`;
	const last = compared.get(key);

	if (last?.base === base && last.head === head) {
		// Copies down to each commit, so a caller that changes its answer never changes the one kept.
		return { ...last.result, commits: last.result.commits.map((c) => ({ sha: c.sha, title: c.title })) };
	}

	const r = await askCompare(repo, base, head, opts);

	if (!isFailure(r)) {
		compared.set(key, { base, head, result: r });
	}

	return r;
}

/** compareRefs's two GETs: the compare for status and count, then the commit list newest first. */
async function askCompare(repo: string, base: string, head: string, opts: ReleaseOpts): Promise<Comparison | Failure> {
	const cmp = await githubJson(`/repos/${repo}/compare/${base}...${head}?per_page=1`, opts);

	if (isFailure(cmp)) {
		return cmp;
	}

	if (cmp.status === 404) {
		return { failure: "http", detail: MESSAGES.githubUnknownRef(base, repo) };
	}

	if (cmp.status !== 200) {
		return { failure: "http", detail: MESSAGES.githubAnsweredSearch(cmp.status, repo) };
	}

	const c = record(cmp.body);
	const status = c.status;

	if (status !== "ahead" && status !== "behind" && status !== "identical" && status !== "diverged") {
		return { failure: "http", detail: MESSAGES.githubNoComparison(repo) };
	}

	const ahead = typeof c.ahead_by === "number" ? c.ahead_by : 0;

	if (ahead === 0) {
		return { status, ahead, commits: [] };
	}

	// Compare lists oldest first and stops at 250; the commits endpoint is newest first.
	const list = await githubJson(`/repos/${repo}/commits?sha=${head}&per_page=30`, opts);

	if (isFailure(list)) {
		return list;
	}

	if (list.status !== 200 || !Array.isArray(list.body)) {
		return { failure: "http", detail: MESSAGES.githubAnsweredSearch(list.status, repo) };
	}

	const commits = list.body.slice(0, Math.min(30, ahead)).map((item) => {
		const x = record(item);
		const commit = record(x.commit);

		return { sha: str(x.sha), title: str(commit.message).split("\n")[0] ?? "" };
	});

	return { status, ahead, commits };
}

/** The names of the files and folders at a repo's root at ref, as GitHub lists them. */
export async function rootNames(repo: string, ref: string, opts: ReleaseOpts): Promise<Array<string> | Failure> {
	const r = await githubJson(`/repos/${repo}/contents?ref=${encodeURIComponent(ref)}`, opts);

	if (isFailure(r)) {
		return r;
	}

	if (r.status !== 200 || !Array.isArray(r.body)) {
		return { failure: "http", detail: MESSAGES.githubAnsweredSearch(r.status, repo) };
	}

	return r.body.map((item) => str(record(item).name)).filter(Boolean);
}

/** One small text file of a repo at ref, or null when it cannot be read: a draft does without it. */
export async function repoText(repo: string, path: string, ref: string, opts: ReleaseOpts): Promise<string | null> {
	const r = await githubJson(`/repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`, opts);

	if (isFailure(r) || r.status !== 200) {
		return null;
	}

	const f = record(r.body);

	return f.encoding === "base64" && typeof f.content === "string"
		? Buffer.from(f.content, "base64").toString("utf8")
		: null;
}

/** Null for an empty list. Throws, as Bun.semver.order does, when a string is not a semver version. */
const highest = (vs: Array<string>) => vs.toSorted((a, b) => Bun.semver.order(b, a))[0] ?? null;

/**
 * The dist-tags pick: the highest stable version at or above installed, else the highest prerelease at or above it.
 * A tag whose value is not semver is skipped, so one odd tag cannot fail the whole check.
 */
export function pickDistTag(tags: Record<string, unknown>, installed?: string): string | null {
	const ok = (v: string) => {
		try {
			return Bun.semver.order(v, installed ?? v) >= 0;
		} catch {
			return false;
		}
	};

	const versions = [...new Set(Object.values(tags).filter((v): v is string => typeof v === "string"))].filter(ok);

	return highest(versions.filter((v) => !v.includes("-"))) ?? highest(versions);
}

/**
 * releases/latest for owner/repo, or the release of opts.tag, revalidated with the cached etag so an unchanged
 * release costs no budget. Each tag has a cache file of its own.
 */
export async function fetchRelease(repo: string, opts: ReleaseOpts): Promise<Release | Failure> {
	const which = opts.tag === undefined ? "latest" : `tags/${encodeURIComponent(opts.tag)}`;
	const at = opts.tag === undefined ? "" : `@${encodeURIComponent(opts.tag)}`;

	return cachedGithub(`/repos/${repo}/releases/${which}`, at, repo, opts, (body) =>
		body === undefined
			? { failure: "http", detail: MESSAGES.githubReleaseNotJson(repo) }
			: (parseRelease(body) ?? { failure: "http", detail: MESSAGES.githubNoReleaseTag(repo) }),
	);
}

/**
 * The newest RELEASE_LIST releases of owner/repo, pre-releases included and drafts left out, revalidated with its own
 * cached etag as fetchRelease is. An empty list is an answer, not a failure.
 */
export async function fetchReleases(repo: string, opts: ReleaseOpts): Promise<Array<Release> | Failure> {
	// "#" never starts an encoded tag, so the list never shares a cache file with a release by its tag.
	return cachedGithub(`/repos/${repo}/releases?per_page=${RELEASE_LIST}`, "#list", repo, opts, (body) =>
		Array.isArray(body) ? parseReleases(body) : { failure: "http", detail: MESSAGES.githubReleaseNotJson(repo) },
	);
}

/**
 * The published security advisories of owner/repo, newest first, as GitHub's repository advisories list gives them,
 * revalidated with its own cached etag as fetchReleases is. A repo with none answers an empty list.
 */
export async function fetchAdvisories(repo: string, opts: ReleaseOpts): Promise<Array<unknown> | Failure> {
	return cachedGithub(
		`/repos/${repo}/security-advisories?state=published&per_page=100`,
		"#advisories",
		repo,
		opts,
		(body) => (Array.isArray(body) ? body : { failure: "http", detail: MESSAGES.githubReleaseNotJson(repo) }),
	);
}

/** A GitHub repo as its own endpoint names it: full_name, and the numeric ids that stay through a rename or a transfer. */
export type RepoId = { name: string; id: number; owner: number };

/**
 * GET /repos/owner/repo, revalidated with its own cached etag, so asking again while nothing changed costs no budget.
 * GitHub answers a renamed repo's old name with the repo under its new name and the same id.
 */
export async function fetchRepoId(repo: string, opts: ReleaseOpts): Promise<RepoId | Failure> {
	return cachedGithub(`/repos/${repo}`, "#repo", repo, opts, (body) => {
		const b = record(body);
		const owner = record(b.owner).id;

		return typeof b.id === "number" && typeof owner === "number" && str(b.full_name)
			? { name: str(b.full_name), id: b.id, owner }
			: { failure: "http", detail: MESSAGES.githubReleaseNotJson(repo) };
	});
}

/**
 * A GitHub GET of path with the token and the rate rules, its answer kept in the cache file named for repo and suffix.
 * read gets the parsed body, or undefined when the text is not JSON; a cached answer read as a failure is deleted, so a
 * corrupt cache does not stick until upstream's etag changes.
 */
async function cachedGithub<T extends object>(
	path: string,
	suffix: string,
	repo: string,
	opts: ReleaseOpts,
	read: (body: unknown) => T | Failure,
): Promise<T | Failure> {
	const api = opts.api ?? GITHUB_API;
	const cacheFile = join(opts.cacheDir, `${repo.replace("/", "__")}${suffix}.json`);
	const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "upkeep" };

	if (opts.token && api === GITHUB_API) {
		headers.Authorization = `Bearer ${opts.token}`;
	}

	let got: Revalidated;

	try {
		got = await revalidate(`${api}${path}`, cacheFile, headers, opts.fetch);
	} catch (error) {
		return {
			failure: "network",
			detail: MESSAGES.couldNotReachGithubSearch(error instanceof Error ? error.message : String(error)),
		};
	}

	const rate = readRate(got.res, opts);

	if (got.fromCache) {
		const r = read(parseJson(got.text));

		if (isFailure(r)) {
			rmSync(cacheFile, { force: true });
		}

		return r;
	}

	const limited = rateFailure(got.res, got.text, rate);

	if (limited) {
		return limited;
	}

	if (!got.res.ok) {
		return { failure: "http", detail: MESSAGES.githubAnsweredSearch(got.res.status, repo) };
	}

	return read(parseJson(got.text));
}

/** The parsed text, or undefined when it is not JSON. */
function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** One repository of a search answer, with the fields discovery decides on. */
export type RepoHit = { name: string; fullName: string; stars: number };

/** The items of a repository search answer. An item without a string name and full name and a numeric star count is dropped. */
export function parseRepoSearch(body: unknown): Array<RepoHit> {
	const items = record(body).items;

	if (!Array.isArray(items)) {
		return [];
	}

	const hits: Array<RepoHit> = [];

	for (const item of items) {
		const i = record(item);

		if (typeof i.name === "string" && typeof i.full_name === "string" && typeof i.stargazers_count === "number") {
			hits.push({ name: i.name, fullName: i.full_name, stars: i.stargazers_count });
		}
	}

	return hits;
}

/** Checksum and signature files beside a release file: never the file to install, whatever the pattern matches. */
const SIDE_FILES = /\.(sha256|sha256sum|sha512|sha512sum|sig|asc|minisig|zsync)$/i;

/**
 * The first asset matching pattern, skipping checksum and signature files and source rpms (which install only sources),
 * with the number of matches.
 */
export function pickAsset(
	release: Release,
	pattern: string,
): { asset: Asset; count: number; names: Array<string> } | null {
	const re = new RegExp(pattern);

	const matches = release.assets.filter(
		(a) => re.test(a.name) && !SIDE_FILES.test(a.name) && !/\.src\.rpm$/i.test(a.name),
	);

	const first = matches[0];

	return first ? { asset: first, count: matches.length, names: matches.map((m) => m.name) } : null;
}

/**
 * The token the person pasted in Settings when there is one, else the gh CLI's, else null when gh is missing or
 * logged out. gh is not asked at all once a token was pasted.
 */
export async function githubToken(run: Run, pasted: string | null = null): Promise<string | null> {
	if (pasted) {
		return pasted;
	}

	const r = await run(["gh", "auth", "token"], { timeoutMs: 10_000 });
	const token = r.stdout.trim();

	return r.code === 0 && token ? token : null;
}

/**
 * A vendor's own update endpoint that answers {"version", "downloadUrl"} (Cursor's does), as a release with that one
 * asset. It lists no size and no checksum, so the download is held to a floor instead (download.ts). Only an https
 * download URL is taken: the answer decides what gets installed.
 */
async function jsonRelease(url: string, opts: ReleaseOpts): Promise<{ version: string; release: Release } | Failure> {
	const got = await getJson(url, opts);

	if (isFailure(got)) {
		return got;
	}

	const b = got.body;

	// Cursor's shape names version and downloadUrl; VS Code's names productVersion and url, and its version field is a
	// commit hash, which is never taken for a version. Its sha256hash holds the download to that hash.
	// name is never read: a feed may hold the app's name there ("Cursor"), which is no version.
	const version = [str(b.productVersion), str(b.version)].find((v) => v && !/^[0-9a-f]{40}$/.test(v)) ?? "";

	const download = str(b.downloadUrl) || str(b.url);

	const sha = str(b.sha256hash)
		.toLowerCase()
		.replace(/^sha256:/, "");

	let at: URL | null;

	try {
		at = download ? new URL(download) : null;
	} catch {
		at = null;
	}

	if (!version || !at || at.protocol !== "https:") {
		return { failure: "http", detail: MESSAGES.urlSentNoVersion(url) };
	}

	const asset = {
		name: basename(at.pathname),
		url: at.href,
		size: 0,
		digest: /^[0-9a-f]{64}$/.test(sha) ? `sha256:${sha}` : null,
	};

	return { version, release: { tag: version, version, url: "", publishedAt: "", notes: "", assets: [asset] } };
}

/** The answer at url as an object; an answer that is not JSON, or not an object, is an empty one, said by the caller. */
async function getJson(url: string, opts: ReleaseOpts): Promise<{ body: Record<string, unknown> } | Failure> {
	let res: Response;

	try {
		res = await opts.fetch(url, { headers: { Accept: "application/json" } });
	} catch (error) {
		return {
			failure: "network",
			detail: MESSAGES.couldNotReachUrl(url, error instanceof Error ? error.message : String(error)),
		};
	}

	if (!res.ok) {
		return { failure: "http", detail: MESSAGES.urlAnswered(url, res.status) };
	}

	try {
		return { body: record(await res.json()) };
	} catch {
		return { body: {} };
	}
}

/**
 * The version in one top-level field of a vendor's JSON answer ("json:<url>#<field>"), for an app whose own updater
 * reads that answer. Only a value that starts with a digit and holds no space is a version, as for "text:".
 */
async function jsonField(url: string, field: string, opts: ReleaseOpts): Promise<{ version: string } | Failure> {
	const got = await getJson(url, opts);

	if (isFailure(got)) {
		return got;
	}

	const version = str(got.body[field]).trim();

	return /^\d[\w.+-]*$/.test(version) ? { version } : { failure: "http", detail: MESSAGES.urlSentNoVersion(url) };
}

/**
 * A latest version from a source string: "npm:<pkg>", "pypi:<pkg>", "crates:<crate>", "github:<owner>/<repo>", "npm-tags:<pkg>",
 * "json:<url>" (an object with "version" and "downloadUrl", or "productVersion" and "url"; an AppImage, archive or
 * file takes it in place of repo), "json:<url>#<field>" (the version in that field, for any other kind) or "text:<url>" (the
 * answer's first line is the version, for a tool whose own updater reads such a file rather than the registry it is on).
 */
export async function latestFromSource(
	source: string,
	opts: ReleaseOpts,
): Promise<{ version: string; release?: Release } | Failure> {
	const sep = source.indexOf(":");
	const scheme = source.slice(0, sep);
	const name = source.slice(sep + 1);

	if (scheme === "github") {
		const r = await fetchRelease(name, opts);

		if (isFailure(r)) {
			return r;
		}

		return r.version
			? { version: r.version, release: r }
			: { failure: "http", detail: MESSAGES.noTrackedVersionTag(name) };
	}

	if (scheme === "json") {
		const hash = name.indexOf("#");

		return hash === -1 ? jsonRelease(name, opts) : jsonField(name.slice(0, hash), name.slice(hash + 1), opts);
	}

	if (scheme === "text") {
		// The first line of a plain answer, read as a vendor's own updater reads it, so the two never disagree.
		let text: string;

		try {
			const res = await opts.fetch(name, { headers: { Accept: "text/plain" } });

			if (!res.ok) {
				return { failure: "http", detail: MESSAGES.urlAnswered(name, res.status) };
			}

			text = await res.text();
		} catch (error) {
			return {
				failure: "network",
				detail: MESSAGES.couldNotReachUrl(name, error instanceof Error ? error.message : String(error)),
			};
		}

		const first = text.trim().split("\n")[0]?.trim() ?? "";

		// An error page served with 200 is not a version: it has to start with a digit and hold no space or tag.
		return /^\d[\w.+-]*$/.test(first)
			? { version: first }
			: { failure: "http", detail: MESSAGES.urlSentNoVersion(name) };
	}

	if (scheme === "npm-tags") {
		const url = `https://registry.npmjs.org/-/package/${name}/dist-tags`;
		let tags: unknown;

		try {
			const res = await opts.fetch(url, { headers: { Accept: "application/json" } });

			if (!res.ok) {
				return { failure: "http", detail: MESSAGES.urlAnswered(url, res.status) };
			}

			tags = await res.json();
		} catch (error) {
			return {
				failure: "network",
				detail: MESSAGES.couldNotReachUrl(url, error instanceof Error ? error.message : String(error)),
			};
		}

		const pick = pickDistTag(record(tags), opts.installed);

		if (pick) {
			return { version: pick };
		}

		return opts.installed
			? { failure: "http", detail: MESSAGES.noVersionAtOrAbove(opts.installed) }
			: { failure: "http", detail: MESSAGES.urlSentNoVersion(url) };
	}

	const url =
		scheme === "npm"
			? `https://registry.npmjs.org/${name}/latest`
			: scheme === "pypi"
				? `https://pypi.org/pypi/${name}/json`
				: scheme === "crates"
					? `https://crates.io/api/v1/crates/${name}`
					: null;

	if (!url) {
		return { failure: "http", detail: MESSAGES.unknownVersionSource(source) };
	}

	let body: unknown;

	try {
		// crates.io refuses a request that names no client.
		const headers: Record<string, string> = { Accept: "application/json" };

		if (scheme === "crates") {
			headers["User-Agent"] = "upkeep";
		}

		const res = await opts.fetch(url, { headers });

		if (!res.ok) {
			return { failure: "http", detail: MESSAGES.urlAnswered(url, res.status) };
		}

		body = await res.json();
	} catch (error) {
		return {
			failure: "network",
			detail: MESSAGES.couldNotReachUrl(url, error instanceof Error ? error.message : String(error)),
		};
	}

	const b = record(body);
	const info = record(b.info);

	const version = str(
		scheme === "npm" ? b.version : scheme === "crates" ? record(b.crate).max_stable_version : info.version,
	);

	return version ? { version } : { failure: "http", detail: MESSAGES.urlSentNoVersion(url) };
}
