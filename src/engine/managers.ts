import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AppSpec } from "../shared/types";
import { isRecord, keyFrom } from "./manifest";
import type { Paths } from "./paths";
import type { Run } from "./run";
import { readHistory } from "./store";

/**
 * The one place that names the tool managers Upkeep reads: uv, pipx, npm and cargo. Each lists what it installed;
 * a listed tool becomes a "command" table that checks, finds the latest and updates through that same manager.
 * The scan only reads these lists. It never runs a tool a manager installed.
 */

/** A tool manager. */
export type Manager = "uv" | "pipx" | "npm" | "cargo";

/** One tool a manager installed, as the manager's own record names it. */
export type Tool = {
	manager: Manager;
	name: string;
	/** The version the manager reported. */
	version: string;
	/** uv and pipx: the requirement's extras written as "[github]", or empty. */
	extras: string;
	/** uv: the Python the tool was installed with, when it was pinned. */
	python: string | null;
	/** uv: the GitHub repo "owner/name" a tool was installed from, or null for a package index. */
	repo: string | null;
	/** uv and cargo: the options the install was given that an update has to give again, or it loses them without a word. */
	options?: Array<string>;
};

/**
 * A name safe to hand to a shell script and an argv: it starts with a letter, a digit or "@", holds only letters,
 * digits and ". _ @ / -", and has no "..". Names come from a manager's own records; one that fails is dropped.
 */
export function safeName(name: string): boolean {
	return /^[A-Za-z0-9@][A-Za-z0-9._@/-]*$/.test(name) && !name.includes("..");
}

/** How a manager's tools are listed. Names are passed to the shell scripts as arguments, never spliced into them. */
const UV_LIST = ["uv", "tool", "list"];
const PIPX_LIST = ["pipx", "list", "--json"];
const NPM_LIST = ["npm", "ls", "-g", "--json", "--depth=0"];

/** Prints the version uv lists for the tool named $1. */
const UV_CHECK = `v=$(uv tool list 2>/dev/null | awk -v n="$1" '$1==n{print $2}' | sed 's/^v//' | head -1); [ -n "$v" ] || exit 127; echo "$v"`;

/** Prints the git tag a uv tool was installed at, without a leading v; falls back to what uv lists. Exits 127 when the tool is gone. */
const UV_REV_CHECK =
	`f="$HOME/.local/share/uv/tools/$1/uv-receipt.toml"; [ -f "$f" ] || exit 127; ` +
	`v=$(grep -oP 'rev=v?\\K[^"]+' "$f" | head -1); ` +
	`[ -n "$v" ] || v=$(uv tool list 2>/dev/null | awk -v n="$1" '$1==n{print $2}' | sed 's/^v//'); ` +
	`[ -n "$v" ] || exit 127; echo "$v"`;

/** Prints the version pipx lists for the venv named $1. */
const PIPX_CHECK = `v=$(pipx list --short 2>/dev/null | awk -v n="$1" '$1==n{print $2}' | head -1); [ -n "$v" ] || exit 127; echo "$v"`;

/** Prints the version in the package.json of the global npm package named $1. */
const NPM_CHECK = `f="$(npm root -g 2>/dev/null)/$1/package.json"; [ -f "$f" ] || exit 127; grep -m1 -oP '"version":\\s*"\\K[^"]+' "$f"`;

/** Prints the version cargo lists for the crate named $1; its program lines are indented and skipped. */
const CARGO_CHECK = `v=$(cargo install --list 2>/dev/null | awk -v n="$1" '/^[^ ]/ && $1==n{v=$2; sub(/^v/,"",v); sub(/:$/,"",v); print v; exit}'); [ -n "$v" ] || exit 127; echo "$v"`;

/** A check argv that runs script with the tool name as its $1. */
const shCheck = (script: string, name: string) => ["sh", "-c", script, "sh", name];

/** The names a requirement and a tool share, with case and "-", "_" and "." treated as one. */
const norm = (name: string) => name.toLowerCase().replaceAll(/[-_.]+/g, "-");

/** The tools "uv tool list" prints: "name vX.Y.Z" lines. Entrypoint lines ("- name") and anything else are skipped. */
export function parseUvList(text: string): Array<{ name: string; version: string }> {
	const out: Array<{ name: string; version: string }> = [];

	for (const line of text.split("\n")) {
		const m = /^(\S+) v(\S+)$/.exec(line.trim());

		if (m?.[1] && m[2] && !line.startsWith("-") && safeName(m[1])) {
			out.push({ name: m[1], version: m[2] });
		}
	}

	return out;
}

/** The GitHub "owner/name" a git URL points at, or null for any other host, a different shape, or a non-https URL. */
function githubRepo(url: string): string | null {
	const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[?#].*)?$/.exec(url);

	return m?.[1] && m[2] ? `${m[1]}/${m[2]}` : null;
}

/**
 * The options that ask uv again for the other packages in a tool's environment (its --with plugins); one whose programs
 * are linked too was asked for with --with-executables-from. Null when one came from a path, a URL or git, or cannot be
 * written as a plain requirement: an update by name would drop it.
 */
function withOthers(others: Array<unknown>, entrypoints: unknown): Array<string> | null {
	const linked = Array.isArray(entrypoints) ? entrypoints.map((e) => (isRecord(e) ? e.from : null)) : [];
	const out: Array<string> = [];

	for (const o of others) {
		if (!isRecord(o) || typeof o.name !== "string" || Object.keys(o).some((k) => !INDEX_KEYS.has(k))) {
			return null;
		}

		const extras = Array.isArray(o.extras) && o.extras.length > 0 ? `[${o.extras.join(",")}]` : "";
		const req = `${o.name}${extras}${typeof o.specifier === "string" ? o.specifier.replaceAll(" ", "") : ""}`;

		if (!/^[A-Za-z0-9][A-Za-z0-9._-]*(\[[A-Za-z0-9._,-]+\])?([<>=!~]=?=?[A-Za-z0-9.*+!_-]+,?)*$/.test(req)) {
			return null;
		}

		out.push(linked.includes(o.name) ? "--with-executables-from" : "--with", req);
	}

	return out;
}

/** What a uv receipt says of a requirement from a package index. */
const INDEX_KEYS = new Set(["name", "extras", "specifier"]);

/**
 * What a uv receipt says about how the tool called name was installed: its extras, its pinned Python, and the GitHub
 * repo of a git install (null for a package index). Null when the receipt is not TOML, holds no requirement for the
 * tool, or installs from a path, a URL or a git host other than GitHub, which Upkeep cannot update by name.
 */
export function parseUvReceipt(
	text: string,
	name: string,
): Pick<Tool, "extras" | "python" | "repo" | "options"> | null {
	let doc: unknown;

	try {
		doc = Bun.TOML.parse(text);
	} catch {
		return null;
	}

	const tool = isRecord(doc) ? doc.tool : null;

	if (!isRecord(tool) || !Array.isArray(tool.requirements)) {
		return null;
	}

	const requirements: Array<unknown> = tool.requirements;
	const req = requirements.find((r) => isRecord(r) && typeof r.name === "string" && norm(r.name) === norm(name));

	if (!isRecord(req)) {
		return null;
	}

	// A package in a repo's subfolder cannot be installed again from the repo's root, so it is left out.
	if (["path", "directory", "url", "editable", "subdirectory"].some((k) => req[k] !== undefined)) {
		return null;
	}

	if (typeof req.git === "string" && req.git.includes("subdirectory")) {
		return null;
	}

	const options = withOthers(
		requirements.filter((r) => r !== req),
		tool.entrypoints,
	);

	if (!options) {
		return null;
	}

	let repo: string | null = null;

	if (typeof req.git === "string") {
		repo = githubRepo(req.git);

		if (!repo) {
			return null;
		}
	}

	const extras = Array.isArray(req.extras)
		? req.extras.filter((e) => typeof e === "string" && /^[A-Za-z0-9._-]+$/.test(e))
		: [];

	const python = typeof tool.python === "string" && /^[0-9][0-9.a-z+-]*$/.test(tool.python) ? tool.python : null;

	const how = { extras: extras.length > 0 ? `[${extras.join(",")}]` : "", python, repo };

	return options.length > 0 ? { ...how, options } : how;
}

/**
 * True when pipx's package_or_url is a requirement for pkg from the package index that an update may move: its name,
 * optionally with extras or a range ("black[d]>=24"). An exact pin ("black==23.1.0") is the person's choice of
 * version, which an update would overwrite, so it is false unless ours says Upkeep's own update wrote it; false too are
 * a URL, a path and another package's name. Names compare as PEP 503 normalizes them; an environment marker is ignored.
 */
function fromIndex(spec: unknown, pkg: string, ours: () => boolean): boolean {
	// An environment marker after ";" (sys_platform=='linux') is not part of the version.
	const req = typeof spec === "string" ? (spec.split(";")[0] ?? "") : "";

	if (!req || /[/\\:]/.test(req) || (/===?/.test(req) && !ours())) {
		return false;
	}

	return norm(req.split(/[[\s<>=!~@,]/)[0] ?? "") === norm(pkg);
}

/**
 * The venvs "pipx list --json" holds whose main package came from the index: the venv name and the version. ours tells
 * whether Upkeep installed that version of that package: its own "pipx install name==version" leaves a pin in the record.
 * extras is the requirement's "[d]", which an update has to ask for again, or empty.
 */
export function parsePipxList(
	text: string,
	ours: (name: string, version: string) => boolean = () => false,
): Array<{ name: string; version: string; extras: string }> {
	let doc: unknown;

	try {
		doc = JSON.parse(text);
	} catch {
		return [];
	}

	const venvs = isRecord(doc) ? doc.venvs : null;

	if (!isRecord(venvs)) {
		return [];
	}

	const out: Array<{ name: string; version: string; extras: string }> = [];

	for (const venv of Object.values(venvs)) {
		const main = isRecord(venv) && isRecord(venv.metadata) ? venv.metadata.main_package : null;

		if (!isRecord(main) || typeof main.package !== "string" || typeof main.package_version !== "string") {
			continue;
		}

		// package_or_url is the requirement for an index install ("black", "black==23.1.0", "black[d]>=24") and a URL
		// or path for any other.
		const { package: name, package_version: version } = main;

		if (main.package_or_url !== undefined && !fromIndex(main.package_or_url, name, () => ours(name, version))) {
			continue;
		}

		if (safeName(name) && version) {
			const spec = typeof main.package_or_url === "string" ? main.package_or_url : "";
			out.push({ name, version, extras: /^[^\s[;]+(\[[A-Za-z0-9._,-]+\])/.exec(spec)?.[1] ?? "" });
		}
	}

	return out;
}

/** The global packages "npm ls -g --json --depth=0" lists, without npm itself and corepack, which ship with Node. */
export function parseNpmList(text: string): Array<{ name: string; version: string }> {
	let doc: unknown;

	try {
		doc = JSON.parse(text);
	} catch {
		return [];
	}

	const deps = isRecord(doc) ? doc.dependencies : null;

	if (!isRecord(deps)) {
		return [];
	}

	const out: Array<{ name: string; version: string }> = [];

	for (const [name, dep] of Object.entries(deps)) {
		if (name === "npm" || name === "corepack" || !isRecord(dep) || typeof dep.version !== "string") {
			continue;
		}

		if (safeName(name) && dep.version) {
			out.push({ name, version: dep.version });
		}
	}

	return out;
}

/** The cargo options a crate was installed with, from its record. Null for a feature name that is not a plain one. */
function crateOptions(how: unknown): Array<string> | null {
	const h = isRecord(how) ? how : {};
	const features: Array<unknown> = Array.isArray(h.features) ? h.features : [];

	if (!features.every((f) => typeof f === "string" && /^[A-Za-z0-9_][A-Za-z0-9_+.?/-]*$/.test(f))) {
		return null;
	}

	return [
		...(h.all_features === true ? ["--all-features"] : []),
		...(h.no_default_features === true ? ["--no-default-features"] : []),
		...(features.length > 0 ? ["--features", features.join(",")] : []),
	];
}

/** The crates from crates.io that cargo installed, read from .crates2.json. A crate from git, a path or another registry is skipped. */
export function parseCrates(text: string): Array<{ name: string; version: string; options?: Array<string> }> {
	let doc: unknown;

	try {
		doc = JSON.parse(text);
	} catch {
		return [];
	}

	const installs = isRecord(doc) ? doc.installs : null;

	if (!isRecord(installs)) {
		return [];
	}

	const out: Array<{ name: string; version: string; options?: Array<string> }> = [];

	for (const [id, how] of Object.entries(installs)) {
		// "ripgrep 14.1.0 (registry+https://github.com/rust-lang/crates.io-index)"
		const m =
			/^(\S+) (\S+) \((registry\+https:\/\/github\.com\/rust-lang\/crates\.io-index|sparse\+https:\/\/index\.crates\.io\/)\)$/.exec(
				id,
			);

		const options = crateOptions(how);

		if (m?.[1] && m[2] && safeName(m[1]) && options) {
			const crate = { name: m[1], version: m[2] };
			out.push(options.length > 0 ? { ...crate, options } : crate);
		}
	}

	return out;
}

/**
 * The "command" table that updates one managed tool through its own manager. Null when the name is not safe to put
 * in a script. The key is the caller's, so it follows the same rule as every other suggestion.
 */
export function toolSpec(tool: Tool, key: string): AppSpec | null {
	const { name, manager } = tool;

	if (!safeName(name)) {
		return null;
	}

	const base = { key, name, kind: "command" } as const;
	const options = tool.options ?? [];

	if (manager === "uv") {
		const req = `${name}${tool.extras}`;
		const py = tool.python ? ["--python", tool.python] : [];
		const install = ["uv", "tool", "install", "--reinstall", ...py, ...options];

		if (tool.repo) {
			const argv = [...install, `${req} @ git+https://github.com/${tool.repo}@{tag}`];

			return {
				...base,
				check: shCheck(UV_REV_CHECK, name),
				latest: `github:${tool.repo}`,
				update: argv,
				restore: argv,
			};
		}

		const argv = [...install, `${req}=={version}`];

		return { ...base, check: shCheck(UV_CHECK, name), latest: `pypi:${name}`, update: argv, restore: argv };
	}

	if (manager === "pipx") {
		const argv = ["pipx", "install", "--force", `${name}${tool.extras}=={version}`];

		return { ...base, check: shCheck(PIPX_CHECK, name), latest: `pypi:${name}`, update: argv, restore: argv };
	}

	if (manager === "npm") {
		const argv = ["npm", "install", "-g", `${name}@{version}`];

		return { ...base, check: shCheck(NPM_CHECK, name), latest: `npm:${name}`, update: argv, restore: argv };
	}

	const argv = ["cargo", "install", "--locked", ...options, `${name}@{version}`];

	return { ...base, check: shCheck(CARGO_CHECK, name), latest: `crates:${name}`, update: argv, restore: argv };
}

/**
 * What a manager's list printed; empty when the manager is missing (127) or times out. Any other exit keeps the output,
 * since npm ls exits 1 on a peer or extraneous warning and still prints the full list; a parser reads what it can.
 */
async function listed(run: Run, argv: Array<string>): Promise<string> {
	const r = await run(argv, { timeoutMs: 10_000 });

	return r.code === 127 || r.timedOut ? "" : r.stdout;
}

/** A file's text, or empty when it cannot be read. */
function read(path: string): string {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return "";
	}
}

/** Tools of a manager whose records carry no Python and no repo: a name, a version, pipx's extras and cargo's options. */
const bare = (
	manager: Manager,
	tools: Array<Pick<Tool, "name" | "version" | "options"> & { extras?: string }>,
): Array<Tool> => tools.map((t) => ({ manager, extras: "", ...t, python: null, repo: null }));

/**
 * The command table for every tool the managers report, keyed as the scan keys them (a scoped npm name drops its @).
 * The engine writes a command table from the window only when it equals one of these, so a caller cannot slip in
 * commands of its own.
 */
export async function managedSpecs(run: Run, paths: Paths): Promise<Array<AppSpec>> {
	return (await listTools(run, paths)).flatMap((t) => toolSpec(t, toolKey(t.name)) ?? []);
}

/** A tool's key in apps.toml, as the scan makes it: keyFrom's rules, so a scoped npm name drops its @. */
export const toolKey = (name: string) => keyFrom(name);

/**
 * Every tool the four managers report, in uv, pipx, npm, cargo order. A manager that is missing or fails gives
 * nothing. A uv tool needs its receipt, which tells where it came from; one with no usable receipt is left out.
 */
export async function listTools(run: Run, paths: Paths): Promise<Array<Tool>> {
	const { home } = paths;

	// Asked only for a pinned tool. The history outlives the app's row, so a tool removed from the list is known again.
	const ours = (name: string, version: string) =>
		readHistory(paths, Infinity).some(
			(h) => h.key === toolKey(name) && h.to === version && (h.result === "updated" || h.result === "restored"),
		);

	const [uv, pipx, npm] = await Promise.all([listed(run, UV_LIST), listed(run, PIPX_LIST), listed(run, NPM_LIST)]);
	const tools: Array<Tool> = [];

	for (const t of parseUvList(uv)) {
		const how = parseUvReceipt(read(join(home, ".local/share/uv/tools", t.name, "uv-receipt.toml")), t.name);

		if (how) {
			tools.push({ manager: "uv", ...t, ...how });
		}
	}

	tools.push(
		...bare("pipx", parsePipxList(pipx, ours)),
		...bare("npm", parseNpmList(npm)),
		...bare("cargo", parseCrates(read(join(home, ".cargo/.crates2.json")))),
	);

	return tools;
}
