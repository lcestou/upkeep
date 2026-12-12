import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MESSAGES } from "../../shared/messages";
import { isRecord } from "../manifest";
import { isNewer } from "../version";
import { stageClock, stopPressed } from "./context";
import type { Checked, KindCtx, Outcome } from "./context";

// The one place the code names Claude Code: this kind drives its plugin CLI, as package.ts drives dpkg and rpm.
const REGISTRY = ".claude/plugins/installed_plugins.json";
const MARKETS = ".claude/plugins/known_marketplaces.json";
const MARKET_DIR = ".claude/plugins/marketplaces";
const CLAUDE = "claude";
const STEP_MS = 120_000;

/** One installed copy of a plugin: its scope, the project a local one belongs to, and what it was installed at. */
type Entry = { id: string; scope: string; cwd: string; version: string; sha: string };

/** A file's JSON, or null when it is missing or is not JSON. */
function readJson(file: string): unknown {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

/** A string field, or "" when it is missing or is not a string. */
const str = (r: Record<string, unknown>, k: string): string => (typeof r[k] === "string" ? r[k] : "");

/**
 * Every (plugin, install) pair in the registry, in its order. A missing scope is "user"; a project or local entry
 * runs in its project's folder, as claude plugin update needs, else in home. An unreadable registry gives none.
 * Claude Code records a local install for each folder whose settings turn a plugin on and keeps it after the folder
 * is renamed or deleted (a removed worktree leaves one each time). Those are left out with one log line for all, since
 * no update can run in a folder that is gone (the spawn fails with ENOENT naming the command).
 */
function entries(file: string, home: string, log: (line: string) => void): Array<Entry> {
	const reg = readJson(file);
	const plugins = isRecord(reg) && isRecord(reg.plugins) ? reg.plugins : {};

	const all = Object.entries(plugins).flatMap(([id, list]) =>
		(Array.isArray(list) ? list : []).filter(isRecord).map((e) => ({
			id,
			scope: str(e, "scope") || "user",
			cwd: str(e, "projectPath") || home,
			version: str(e, "version"),
			sha: str(e, "gitCommitSha"),
		})),
	);

	const gone = all.filter((e) => !existsSync(e.cwd));

	if (gone.length > 0) {
		log(
			`Skipped ${gone.length} install(s) whose project folder is gone: ${gone.map((e) => label(e, home)).join(", ")}. ` +
				"To drop one, make its folder again and run claude plugin uninstall <plugin> --scope <scope> in it.",
		);
	}

	return all.filter((e) => !gone.includes(e));
}

/** A plugin's id, with its scope and folder when it is not the one in home, so two installs of one plugin read apart. */
function label(e: Entry, home: string): string {
	return e.cwd === home ? e.id : `${e.id} (${e.scope}, ${e.cwd})`;
}

/** Where a marketplace's clone lives: its installLocation in known_marketplaces.json, else Claude Code's default folder. */
function marketDir(home: string, market: string): string {
	const known = readJson(join(home, MARKETS));
	const m = isRecord(known) ? known[market] : null;

	return (isRecord(m) && str(m, "installLocation")) || join(home, MARKET_DIR, market);
}

/**
 * What a marketplace clone offers for a plugin: a version, or the plugin's folder in the clone when it has no version
 * anywhere, so Claude Code versions it by the clone's commit. A plugin.json version beats the marketplace entry's, as
 * in Claude Code. Null when the plugin is not listed, or its source is another repo whose entry names no version:
 * only claude plugin update can answer that one, so such a plugin is never reported as waiting.
 */
function offerOf(dir: string, name: string): { version: string } | { folder: string } | null {
	const mk = readJson(join(dir, ".claude-plugin/marketplace.json"));
	const listed = isRecord(mk) && Array.isArray(mk.plugins) ? mk.plugins.filter(isRecord) : [];
	const p = listed.find((x) => x.name === name);

	if (!p) {
		return null;
	}

	const inClone = typeof p.source === "string";
	const manifest = inClone ? readJson(join(dir, str(p, "source"), ".claude-plugin/plugin.json")) : null;
	const version = (isRecord(manifest) && str(manifest, "version")) || str(p, "version");

	if (version) {
		return { version };
	}

	return inClone ? { folder: str(p, "source") } : null;
}

/**
 * True when the plugin's own folder in the clone changed between the commit it was installed from and the clone's
 * HEAD. Only that folder counts: one marketplace repo holds many plugins, and a commit to another plugin moves HEAD
 * without changing this one. False when git cannot tell (no such commit in a shallow clone, no git).
 */
async function folderChanged(ctx: KindCtx, dir: string, sha: string, folder: string): Promise<boolean> {
	const argv = ["git", "-C", dir, "diff", "--quiet", sha, "HEAD", "--", folder];

	return (await ctx.run(argv, { timeoutMs: STEP_MS, cwd: ctx.paths.home })).code === 1;
}

/** The marketplace part of a plugin id ("name@market"), or "" for an id that names none. */
function marketOf(id: string): string {
	const at = id.lastIndexOf("@");

	return at > 0 ? id.slice(at + 1) : "";
}

/**
 * Whether a marketplace clone's branch moved on its remote: one rev-parse in the clone, one git ls-remote. A clone git
 * cannot read (missing, not a repo, detached at a pinned commit) or a remote that does not answer counts as moved, so
 * Claude Code's own update decides; only a branch whose remote names the commit the clone holds is skipped.
 */
async function marketMoved(ctx: KindCtx, dir: string): Promise<boolean> {
	const opts = { timeoutMs: 30_000, cwd: ctx.paths.home, env: { GIT_TERMINAL_PROMPT: "0" } };
	const local = await ctx.run(["git", "-C", dir, "rev-parse", "HEAD", "--symbolic-full-name", "HEAD"], opts);
	const [sha, ref] = local.stdout.trim().split("\n");

	if (local.code !== 0 || !sha || !ref?.startsWith("refs/heads/")) {
		return true;
	}

	const remote = await ctx.run(["git", "-C", dir, "ls-remote", "origin", ref], opts);
	const line = remote.stdout.split("\n").find((l) => l.trim().split(/\s+/)[1] === ref);

	return remote.code !== 0 || line?.trim().split(/\s+/)[0] !== sha;
}

/**
 * Pulls the clones of the marketplaces these plugins come from, through Claude Code's own update, as it does at its own
 * start. Every remote is asked side by side first and only a clone whose branch moved is pulled, one at a time, as
 * Claude Code writes one known_marketplaces.json. A failure is logged and the old clone stands.
 */
async function refreshMarkets(ctx: KindCtx, list: Array<Entry>): Promise<void> {
	const markets = [...new Set(list.map((e) => marketOf(e.id)))].filter(Boolean);
	const moved = await Promise.all(markets.map((m) => marketMoved(ctx, marketDir(ctx.paths.home, m))));

	for (const m of markets.filter((_, i) => moved[i])) {
		ctx.log(`$ ${CLAUDE} plugin marketplace update ${m}`);

		// oxlint-disable-next-line no-await-in-loop -- one pull at a time, as Claude Code writes one known_marketplaces.json
		const r = await ctx.run([CLAUDE, "plugin", "marketplace", "update", m], {
			timeoutMs: STEP_MS,
			cwd: ctx.paths.home,
		});

		if (r.code !== 0) {
			ctx.log(`Marketplace ${m} refresh failed.`);
		}
	}
}

/**
 * Every plugin in Claude Code's registry, after a marketplace refresh: ready, naming each plugin whose marketplace
 * holds a newer version (or, for one versioned by commit, new commits in its own folder), else fresh. An install with no version
 * in the registry, or a plugin from another repo with none in its entry, cannot be compared and counts as current.
 * Null without a registry.
 */
export async function checkClaudePlugins(ctx: KindCtx): Promise<Checked | null> {
	const file = join(ctx.paths.home, REGISTRY);

	if (!existsSync(file)) {
		ctx.log(`Claude Code plugins: no registry at ${file}, skipped.`);

		return null;
	}

	const list = entries(file, ctx.paths.home, ctx.log);
	await refreshMarkets(ctx, list);

	const rows = list.map((e) => {
		const at = e.id.lastIndexOf("@");
		const name = at > 0 ? e.id.slice(0, at) : e.id;
		const dir = marketDir(ctx.paths.home, e.id.slice(at + 1));

		return { e, name, dir, offer: at > 0 ? offerOf(dir, name) : null };
	});

	const flags = await Promise.all(
		rows.map(({ e, dir, offer }) => {
			if (offer === null) {
				return false;
			}

			if ("version" in offer) {
				return isNewer(e.version || null, offer.version);
			}

			return e.sha !== "" && folderChanged(ctx, dir, e.sha, offer.folder);
		}),
	);

	const behind = rows.filter((_, i) => flags[i]);

	for (const { e, offer } of behind) {
		ctx.log(
			`${label(e, ctx.paths.home)}: ${offer && "version" in offer ? `${e.version} to ${offer.version}` : "new commits"} in its marketplace`,
		);
	}

	const target = { from: null, version: "", tag: "" };

	if (behind.length === 0) {
		return { installed: null, latest: null, status: "fresh", target };
	}

	const names = [...new Set(behind.map((r) => r.name))].join(", ");

	return { installed: null, latest: null, status: "ready", detail: MESSAGES.pluginsWaiting(names), target };
}

/** What one plugin's update came to, with Claude Code's own message. */
type PluginOutcome = { kind: "up_to_date" | "updated" | "failed"; message: string };

/**
 * The outcome of one claude plugin update --json run, from its last non-empty stdout line: "up_to_date", "updated"
 * with its message, or a failure with the message, the line, stderr's last line, or "no output".
 */
function outcomeOf(stdout: string, stderr: string): PluginOutcome {
	const last = stdout.trim().split("\n").findLast(Boolean) ?? "";
	let o: unknown = null;

	try {
		o = JSON.parse(last);
	} catch {
		// not JSON: a failure, said with the line itself
	}

	const r = isRecord(o) ? o : {};
	const message = typeof r.message === "string" ? r.message : "";

	if (r.updateOutcome === "up_to_date") {
		return { kind: "up_to_date", message };
	}

	if (r.updateOutcome === "updated") {
		return { kind: "updated", message };
	}

	// Claude Code, or a run that could not start, may say why on stderr only.
	const why = stderr.trim().split("\n").findLast(Boolean) ?? "";

	return { kind: "failed", message: message || last || why || "no output" };
}

/**
 * Refreshes the marketplaces, then updates each plugin install one by one. Never passes -y: a marketplace that
 * declares a command must be seen by a person, so such a plugin fails here every run until it is updated by hand.
 * A failed refresh is logged and the updates still run.
 */
export async function installClaudePlugins(ctx: KindCtx): Promise<Outcome> {
	const clock = stageClock(ctx);
	clock.start("install", 0);
	const list = entries(join(ctx.paths.home, REGISTRY), ctx.paths.home, ctx.log);
	await refreshMarkets(ctx, list);
	const failed: Array<string> = [];
	let updated = 0;

	for (const [i, e] of list.entries()) {
		// Stop now waits out the plugin in progress (Claude Code's registry write is not known to be atomic) and skips the rest.
		if (stopPressed(ctx)) {
			break;
		}

		// oxlint-disable-next-line no-await-in-loop -- one plugin at a time, as Claude Code writes one registry
		const r = await ctx.run([CLAUDE, "plugin", "update", e.id, "--scope", e.scope, "--json"], {
			timeoutMs: STEP_MS,
			cwd: e.cwd,
		});

		// A run stopped at its limit is a failure whatever it printed before.
		const out = r.timedOut
			? { kind: "failed", message: `ran past ${STEP_MS / 1000} s and was stopped` }
			: outcomeOf(r.stdout, r.stderr);

		if (out.kind === "up_to_date") {
			ctx.log(`${label(e, ctx.paths.home)} is up to date`);
		} else if (out.kind === "updated") {
			updated += 1;
			ctx.log(out.message || `${label(e, ctx.paths.home)} updated`);
		} else {
			ctx.log(`${label(e, ctx.paths.home)} update failed: ${out.message}`);
			failed.push(e.id);
		}

		ctx.stage("install", Math.round(((i + 1) / list.length) * 100));
	}

	const stages = clock.stop();

	if (stopPressed(ctx)) {
		return {
			result: "stopped",
			installed: null,
			detail:
				failed.length > 0
					? MESSAGES.couldNotUpdatePlugins([...new Set(failed)].join(", "))
					: updated > 0
						? MESSAGES.pluginsUpdated(updated)
						: undefined,
			restartToApply: false,
			stages,
		};
	}

	if (failed.length > 0) {
		return {
			result: "failed",
			installed: null,
			detail: MESSAGES.couldNotUpdatePlugins([...new Set(failed)].join(", ")),
			restartToApply: false,
			stages,
		};
	}

	return {
		result: "done",
		installed: null,
		detail: updated > 0 ? MESSAGES.pluginsUpdated(updated) : undefined,
		restartToApply: false,
		stages,
	};
}
