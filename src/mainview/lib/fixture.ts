// The dev bridge: the 32 seeded apps with the real pending list of 2026-11-10, and a scripted run.
import type {
	NotesAdvice,
	NotesSpan,
	ReaderState,
	VersionChoice,
	AppKind,
	AppState,
	AppStatus,
	Bridge,
	CleanupId,
	CleanupOutcome,
	CleanupPick,
	CleanupState,
	DownloadCheck,
	EngineEvent,
	ExtrasSettings,
	GoBackItem,
	ExtrasSnapshot,
	HistoryRow,
	LogLine,
	Requests,
	RequestHandlers,
	BrowserAccessView,
	RestorePoint,
	RunResult,
	RunState,
	SecurityFix,
	SelfState,
	WhenDoneState,
	Settings,
	Snapshot,
	Stage,
	Suggestion,
	TokenState,
	SystemState,
	Watch,
	WatchSign,
	WindowButton,
	WindowChrome,
} from "../../shared/types";
import { SNAPSHOT_HISTORY_KEY } from "../../shared/types";
import { CURSOR_DEST, PICKED, goneCursor, scanResults, suggestFor } from "./fixture-add";
import type { ScanVariant } from "./fixture-add";
import { afterClean, fixtureCleanupItems, fixtureReview } from "./fixture-cleanup";
import { lastTryFailed, tomlWriteFailed } from "./copy";
import { MESSAGES } from "../../shared/messages";
import { fixtureInstallable, fixtureOutcome, fixturePlan, systemFor } from "./fixture-system";
import type { SystemVariant } from "./fixture-system";

export type FixtureVariant =
	| "default"
	| "empty"
	| "checking"
	| "problems"
	| "many"
	| "built"
	| "none"
	| "calm"
	| "waits";

type Seed = {
	key: string;
	name: string;
	kind: AppKind;
	repo?: string;
	installed: string | null;
	latest?: string | null;
	status?: AppStatus;
	size?: number;
	detail?: string;
	running?: boolean;
	sudo?: boolean;
	auto?: boolean;
	versionless?: boolean;
	run?: string;
	note?: string;
	dest?: string;
	restore?: Array<string>;
	/** Its table names keep_with_restore, so every restore point also holds its settings. */
	restoreConfig?: boolean;
	stages?: Array<[Stage, number]>;
	notes?: string;
	publishedDaysAgo?: number;
	/** Read in place of CAN_RESTORE for the kind: a source row with dir or stage keeps a restore point. */
	canRestore?: boolean;
	/** Its updates are never started as a test: the pane says so over the restore points. */
	startUntested?: boolean;
	/** How the table restarts the app: relaunch closes and reopens it, restart runs an argv. */
	restarts?: "relaunch" | "restart";
	commits?: Array<{ sha: string; title: string }>;
	ahead?: number;
	/** What else keeps it up to date, as the engine words it. */
	also?: Array<string>;
	/** An AppImage's menu switch; "off" when left out. */
	menu?: "on" | "off" | "elsewhere";
	/** On probation with a sign: updated a day ago to installed, from its first restore point's version unless from says. */
	watch?: { sign: WatchSign; crashes?: number; from?: string };
	/** The waiting update fixes a security problem. */
	security?: SecurityFix;
};

/** The entry another tool wrote for Ghostty's AppImage, which the fixture's elsewhere row names. */
const OTHER_ENTRY = "~/.local/share/applications/appimagekit_ghostty.desktop";

export const ZEN_NOTES =
	"# Zen Stable Release\n\n\n## Security\n- https://www.mozilla.org/en-US/security/advisories/mfsa2026-123/\n\n## New Features\n- Updated to Firefox 159.0.1\n- New grain options have been added to the theme picker. You can cycle through different grain effects by clicking on the circle inside the dial.\n\n## Fixes\n- Fixed a command prompt window briefly appearing on Windows when Zen restarts to apply an update.\n- Fixed passkey sign-in failing on websites that share passkeys across related sites, such as Facebook and Instagram.\n- Fixed crashes on Windows that could occur with some antivirus or other security software installed, in some cases also leaving WebGL disabled.\n- Fixed red and blue colors appearing swapped on some websites that use WebGL on Linux, including video call background effects.\n- More bug fixes and improvements.\n\n## Changes\n- On macOS, icons on the UI will now start using SF Symbols.\n- The 'About Zen' window has been redesigned.\n- 'My Review Request' option for Pull Requests live folder now searches for 'user-review-requested:@me' instead of 'review-requested:@me'";

const NOTE_SESSIONS = "Open sessions keep the old version until restarted.";

/** How the fixture says an app's download was checked after an update; an app not named downloads no release file. */
function fixtureChecked(key: string): DownloadCheck | undefined {
	return key === "zen" ? "digest" : key === "fd" ? "sums" : key === "cursor" ? "none" : undefined;
}

const SEEDS: Array<Seed> = [
	{
		key: "zen",
		name: "Zen Browser",
		kind: "appimage",
		repo: "zen-browser/desktop",
		installed: "1.24b",
		latest: "1.24.1b",
		status: "ready",
		size: 108_940_288,
		running: true,
		dest: "~/.local/bin/zen-browser.AppImage",
		also: [MESSAGES.alsoFlatpak("Zen Browser", "app.zen_browser.zen")],
		restore: ["1.23.4b"],
		restarts: "relaunch",
		stages: [
			["download", 72],
			["backup", 8],
			["install", 12],
			["verify", 8],
		],
		// Zen's real release body, fetched 2026-11-10.
		notes: ZEN_NOTES,
		publishedDaysAgo: 2,
	},
	{
		key: "ghostty",
		name: "Ghostty Terminal",
		kind: "appimage",
		repo: "pkgforge-dev/ghostty-appimage",
		installed: "1.3.1",
		running: true,
		dest: "~/.local/bin/ghostty.appimage",
		restore: ["1.3.0"],
		menu: "elsewhere",
		restoreConfig: true,
		startUntested: true,
	},
	{
		key: "lrcget",
		name: "LRCGET",
		kind: "appimage",
		repo: "tranxuanthang/lrcget",
		installed: null,
		latest: "1.0.2",
		status: "problem",
		detail: MESSAGES.versionProbeFailedWithDetail(MESSAGES.metaNoVersion("usr/share/metainfo/lrcget.metainfo.xml")),
		dest: "~/.local/bin/lrcget",
	},
	{
		key: "starship",
		name: "Starship",
		kind: "archive",
		repo: "starship/starship",
		installed: "1.24.1",
		sudo: true,
		dest: "/usr/local/bin/starship",
		restore: ["1.24.0"],
	},
	{
		key: "yazi",
		name: "Yazi",
		kind: "archive",
		repo: "sxyazi/yazi",
		installed: "26.1.22",
		restore: ["25.5.31"],
		restoreConfig: true,
	},
	{ key: "zoxide", name: "Zoxide", kind: "archive", repo: "ajeetdsouza/zoxide", installed: "0.9.9" },
	{ key: "bat", name: "bat", kind: "archive", repo: "sharkdp/bat", installed: "0.26.1", restore: ["0.26.0"] },
	{
		key: "fd",
		name: "fd",
		kind: "archive",
		repo: "sharkdp/fd",
		installed: "10.5.1",
		latest: "10.5.2",
		status: "ready",
		size: 1_203_456,
		dest: "~/.local/bin/fd",
		restore: ["10.5.0"],
		security: {
			ids: [
				{ id: "CVE-2026-31337", url: "https://www.cve.org/CVERecord?id=CVE-2026-31337" },
				{ id: "GHSA-q4w7-2v5m-9xjc", url: "https://github.com/advisories/GHSA-q4w7-2v5m-9xjc" },
			],
			confirmed: true,
		},
		stages: [
			["download", 44],
			["backup", 12],
			["install", 26],
			["verify", 18],
		],
		notes:
			"Bugfixes\n- Fix --exec-batch when combined with --max-results.\n- Respect .ignore files in parent directories again.\n\nChanges\n- Colorize symlinks to directories like ls does.",
		publishedDaysAgo: 3,
	},
	{
		key: "fzf",
		name: "fzf",
		kind: "archive",
		repo: "junegunn/fzf",
		installed: "0.68.0",
		restore: ["0.67.0"],
		watch: { sign: "crash", crashes: 2 },
	},
	{ key: "rtk", name: "rtk", kind: "archive", repo: "rtk-ai/rtk", installed: "0.31.2", restore: ["0.31.0"] },
	{ key: "uv", name: "uv", kind: "archive", repo: "astral-sh/uv", installed: "0.10.4", restore: ["0.10.2"] },
	{
		key: "bun",
		name: "Bun",
		kind: "archive",
		repo: "oven-sh/bun",
		installed: "1.4.4",
		restore: ["1.4.3"],
		// Its update came from 1.4.1, whose restore point is gone: the pane has nothing to go back to.
		watch: { sign: "health", from: "1.4.1" },
	},
	{
		key: "borg",
		name: "BorgBackup",
		kind: "file",
		repo: "borgbackup/borg",
		installed: "1.4.3",
		dest: "~/.local/bin/borg",
	},
	{ key: "rustdesk", name: "RustDesk", kind: "deb", repo: "rustdesk/rustdesk", installed: "1.4.4", sudo: true },
	{ key: "lutris", name: "Lutris", kind: "deb", repo: "lutris/lutris", installed: "0.5.21", sudo: true },
	{ key: "tmux", name: "tmux", kind: "source", repo: "tmux/tmux", installed: "3.6a", sudo: true },
	{ key: "cava", name: "CAVA", kind: "source", repo: "karlstav/cava", installed: "0.10.6", sudo: true },
	{ key: "claude", name: "Claude Code", kind: "command", installed: "2.4.12", auto: true, note: NOTE_SESSIONS },
	{ key: "omp", name: "omp", kind: "command", installed: "14.2.0", auto: true, note: NOTE_SESSIONS },
	{ key: "opencode", name: "opencode", kind: "command", installed: "1.3.8", auto: true, note: NOTE_SESSIONS },
	{
		key: "wrangler",
		name: "wrangler",
		kind: "command",
		installed: "4.157.0",
		latest: "4.160.0",
		status: "ready",
		auto: true,
		stages: [
			["install", 82],
			["verify", 18],
		],
		notes: "Minor Changes\n- Add `wrangler deploy --strict` to refuse a deploy that would delete bindings.",
		publishedDaysAgo: 1,
	},
	{
		key: "cursor",
		name: "Cursor",
		kind: "appimage",
		installed: "3.29.9",
		latest: "3.29.15",
		status: "ready",
		dest: "~/.local/bin/cursor.appimage",
		restarts: "relaunch",
	},
	{
		key: "dsh",
		name: "dsh",
		kind: "manual",
		installed: "0.1.7",
		run: "dsh-update",
		note: "Never installed unattended. dsh-update asks, stops dsh-web, smoke-tests and rolls back.",
	},
	{ key: "pr-agent", name: "pr-agent", kind: "command", installed: "0.48.2", auto: true },
	{ key: "headroom", name: "headroom", kind: "command", installed: "0.9.1", auto: true },
	{
		key: "claude-code-telegram",
		name: "claude-code-telegram",
		kind: "manual",
		installed: "1.6.0",
		run: "uv tool install --reinstall claude-code-telegram",
	},
	{
		key: "claude-plugins",
		name: "Claude Code plugins",
		kind: "claude-plugins",
		installed: null,
		versionless: true,
		auto: true,
	},
	{ key: "omp-ponytail", name: "omp plugin ponytail", kind: "command", installed: "5.3.3", auto: true },
	{ key: "whisper", name: "whisper.cpp", kind: "manual", installed: "1.8.2", run: "whisper-update" },
	{
		key: "llama",
		name: "llama.cpp",
		kind: "manual",
		installed: "b7712",
		latest: "b7790",
		status: "manual",
		run: "llama-update",
	},
	{
		key: "strata",
		name: "Strata",
		kind: "manual",
		installed: "0.2.10",
		latest: "0.2.13",
		status: "manual",
		run: "strata-update",
	},
	{
		key: "comfyui",
		name: "ComfyUI",
		kind: "manual",
		installed: "0.43.0",
		latest: "0.44.0",
		status: "manual",
		run: "comfyui-update",
	},
];

const DEFAULT_STAGES = {
	appimage: [
		["download", 60],
		["backup", 10],
		["install", 20],
		["verify", 10],
	],
	archive: [
		["download", 60],
		["backup", 10],
		["install", 20],
		["verify", 10],
	],
	file: [
		["download", 60],
		["backup", 10],
		["install", 20],
		["verify", 10],
	],
	deb: [
		["download", 50],
		["install", 40],
		["verify", 10],
	],
	rpm: [
		["download", 50],
		["install", 40],
		["verify", 10],
	],
	source: [
		["download", 10],
		["install", 80],
		["verify", 10],
	],
	command: [
		["install", 85],
		["verify", 15],
	],
	"claude-plugins": [["install", 100]],
	manual: [],
} satisfies Record<AppKind, Array<[Stage, number]>>;

const CAN_RESTORE = {
	appimage: true,
	archive: true,
	file: true,
	deb: true,
	rpm: true,
	source: false,
	command: false,
	"claude-plugins": false,
	manual: false,
} satisfies Record<AppKind, boolean>;

const NOW = Date.parse("2026-11-10T09:41:00Z");
const DAY = 86_400_000;

/** An epoch time in the ISO form the engine sends. */
const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Zen's span from 1.24b: the latest release, an invented hotfix between with a migration and a breaking heading, one
 * release left out for size, and a list that did not reach 1.24b. Any other app answers with no span, so its pane keeps the latest's notes.
 */
/**
 * What the fixture's model finds in Zen's span: one line from each release, quoted as the notes have it. The time it
 * answered is stamped when the fixture answers, as the engine does.
 */
const ZEN_ADVICE: Omit<NotesAdvice, "at"> = {
	model: "qwen3-8b",
	read: 2,
	of: 2,
	items: [
		{
			version: "1.24.1b",
			quote:
				"'My Review Request' option for Pull Requests live folder now searches for 'user-review-requested:@me' instead of 'review-requested:@me'",
			why: "A live folder built on this option will list different pull requests.",
		},
		{
			version: "1.24.0.1b",
			quote: "Workspaces made before 1.20 must be migrated: open Settings, Workspaces once.",
			why: "Older workspaces need one visit to Settings after the update.",
		},
	],
};

/** Where the fixture's reader address sends notes: a rough stand-in for the engine's readerWhere, enough for the specs. */
function fixtureWhere(address: string): Pick<ReaderState, "where" | "host"> {
	try {
		const url = new URL(address);
		const host = url.hostname;

		if (host === "localhost" || host.startsWith("127.")) {
			return { where: "computer", host: url.host };
		}

		return { where: /^192\.168\.|\.lan$/.test(host) ? "home" : "outside", host: url.host };
	} catch {
		return { where: null, host: "" };
	}
}

const ZEN_SPAN: NotesSpan = {
	releases: [
		{ version: "1.24.1b", tag: "1.24.1b", publishedAt: iso(NOW - 2 * DAY), notes: ZEN_NOTES },
		{
			version: "1.24.0.1b",
			tag: "1.24.0.1b",
			publishedAt: iso(NOW - 6 * DAY),
			notes:
				"## Breaking changes\n- Workspaces made before 1.20 must be migrated: open Settings, Workspaces once.\n- Fixed the sidebar flicker on Wayland.",
		},
	],
	breaking: [
		{ version: "1.24.0.1b", line: "Workspaces made before 1.20 must be migrated: open Settings, Workspaces once." },
	],
	older: 1,
	more: true,
};

/** A fixture restore point; config marks one that holds the app's settings, as keep_with_restore makes them. */
function pointOf(version: string, at: string, config = false): RestorePoint {
	const p: RestorePoint = { version, at };

	if (config) {
		p.config = true;
	}

	return p;
}

/** Fills an AppState from a seed, taking the engine's defaults for anything the seed leaves out. */
function toApp(seed: Seed): AppState {
	const restore = seed.restore ?? [];

	return {
		key: seed.key,
		name: seed.name,
		kind: seed.kind,
		repo: seed.repo,
		installed: seed.installed,
		latest: seed.versionless ? null : (seed.latest ?? seed.installed),
		status: seed.status ?? "fresh",
		detail: seed.detail,
		size: seed.size,
		notes: seed.notes,
		also: seed.also,
		security: seed.security,
		menu: seed.kind === "appimage" ? (seed.menu ?? "off") : undefined,
		menuDetail: seed.menu === "elsewhere" ? MESSAGES.menuElsewhere(OTHER_ENTRY) : undefined,
		releaseUrl: seed.repo ? `https://github.com/${seed.repo}/releases/latest` : undefined,
		publishedAt: seed.publishedDaysAgo === undefined ? undefined : iso(NOW - seed.publishedDaysAgo * DAY),
		running: seed.running ?? false,
		restartToApply: false,
		restorePoints: restore.map((version, i) => pointOf(version, iso(NOW - (12 + i * 20) * DAY), seed.restoreConfig)),
		canRestore: seed.canRestore ?? CAN_RESTORE[seed.kind],
		startUntested: seed.startUntested,
		canRestart: seed.restarts !== undefined,
		closes: seed.restarts === "relaunch",
		commits: seed.commits,
		ahead: seed.ahead,
		auto: seed.auto ?? false,
		prerelease: seed.repo && EARLY_KINDS.has(seed.kind) ? false : undefined,
		sudo: seed.sudo ?? false,
		versionless: seed.versionless ?? false,
		run: seed.run,
		note: seed.note,
		dest: seed.dest,
		// The engine's iconKey with no override: dest and installed, null without a dest.
		iconKey: seed.dest ? `|${seed.dest}|${seed.installed ?? ""}` : null,
		stages: (seed.stages ?? DEFAULT_STAGES[seed.kind]).map(([id, weight]) => ({ id, weight })),
		watch: seed.watch
			? { ...seed.watch, from: seed.watch.from ?? restore[0] ?? null, to: seed.installed, at: iso(NOW - DAY) }
			: undefined,
		held: false,
	};
}

/** The last part of a dotted version, one up: 1.3.1 gives 1.3.2. A version with no number at its end is kept. */
function bump(version: string): string {
	return version.replace(/(\d+)([a-z]*)$/, (_, n: string, s: string) => `${Number(n) + 1}${s}`);
}

/**
 * The fixture's release list of an app, newest first as a forge lists it: a release candidate of the next version,
 * the latest, what is installed and each restore point's version.
 */
export function fixtureVersions(app: AppState, stable: string | null): Array<VersionChoice> {
	const latest = stable ?? app.installed;

	if (!latest) {
		return [];
	}

	const list = [`${bump(latest)}-rc.1`, latest, ...(app.installed ? [app.installed] : [])];

	return [...new Set([...list, ...app.restorePoints.map((p) => p.version)])].map((version, i) => ({
		tag: `v${version}`,
		version,
		publishedAt: iso(NOW - (i * 18 + 3) * DAY),
		prerelease: version.includes("-rc."),
	}));
}

/** The kinds the engine downloads ahead of their turn (canFetchEarly in src/engine/ahead.ts). */
const EARLY_KINDS: ReadonlySet<AppKind> = new Set(["appimage", "archive", "file", "deb", "rpm"]);

/** The five stages of a built app, weighted as the engine weighs them (plan 5 E); they sum to 100. */
const BUILT_STAGES: Array<[Stage, number]> = [
	["download", 5],
	["backup", 5],
	["build", 60],
	["install", 15],
	["verify", 15],
];

/** Thirty commit titles shaped like llama.cpp's, newest first, one long enough to be cut in the pane. */
const LLAMA_TITLES = [
	"server : add --reasoning-budget-message to the chat template path",
	"CUDA : fuse rms_norm and mul for the Ampere tile path",
	"ggml : fix a race in the threadpool when n_threads changes between graphs, seen with speculative decoding on two GPUs at once",
	"model : add support for Qwen3.8 MoE routing",
	"vulkan : skip the coopmat path on drivers older than 1.3.280",
	"server : stream usage in the final chunk when stream_options is set",
	"llama : refactor the KV cache defrag heuristics",
	"CUDA : FA kernels for head size 576",
	"common : accept --no-mmap in the presets file",
	"convert : handle tied embeddings in the HF converter",
	"server : return 503 while the model is loading",
	"ggml-cpu : AVX-512 path for q4_K dot products",
	"metal : fix the argsort kernel for large rows",
	"llama-bench : print the build commit",
	"sampling : add top-n-sigma",
	"server : fix the /slots endpoint when slots are disabled",
	"CUDA : reduce register pressure in mmq for sm_86",
	"docs : describe the tool-call grammar",
	"ggml : add ggml_set_rows for quantized types",
	"server : keep the prompt cache across model reloads",
	"llama : fix the chat template for gpt-oss",
	"cmake : find CUDA 13.1 on Debian layouts",
	"tests : cover the new rope scaling types",
	"server : expose n_ctx_train in /props",
	"vocab : fix the pre-tokenizer for Kimi",
	"CUDA : enable graphs for batch size 1 decoding",
	"common : log the effective sampler chain",
	"ggml : speed up get_rows for f16",
	"server : honour cache_prompt=false in the OAI endpoint",
	"llama : print the device split at load time",
];

/** A distinct made-up 40-character sha per position, starting from the real newest commit's short form. */
const fakeSha = (i: number) =>
	(i === 0 ? "cd959bae9" : (0xc_d9_59_ba_e9 - i * 0x1_f3_a7).toString(16).padStart(9, "0")).padEnd(40, "0");

const LLAMA_COMMITS = LLAMA_TITLES.map((title, i) => ({ sha: fakeSha(i), title }));

/** The built-from-source rows the native-builds plan moves into Upkeep, as the engine reports them once their tables are live. */
const BUILT_SEEDS: Array<Seed> = [
	{
		key: "llama",
		name: "llama.cpp",
		kind: "source",
		repo: "ggml-org/llama.cpp",
		installed: "f2918cabb",
		latest: "v0.9.0",
		status: "ready",
		canRestore: true,
		restore: ["a41d0c7e2"],
		ahead: 569,
		commits: LLAMA_COMMITS,
		stages: BUILT_STAGES,
		note: "Updating restarts the llama-server services that are running.",
	},
	{
		key: "whisper",
		name: "whisper.cpp",
		kind: "source",
		repo: "ggml-org/whisper.cpp",
		installed: "v1.8.2",
		latest: "v1.8.3",
		status: "ready",
		canRestore: true,
		ahead: 3,
		commits: [
			{ sha: "7be3f0a1c".padEnd(40, "0"), title: "cli : print the model's language list with --help" },
			{ sha: "4d91e2b06".padEnd(40, "0"), title: "ggml : sync with llama.cpp" },
			{ sha: "e05c13f87".padEnd(40, "0"), title: "release : v1.8.3" },
		],
		stages: BUILT_STAGES,
	},
	{
		key: "strata",
		name: "Strata",
		kind: "source",
		repo: "Niko1221/Strata",
		installed: "0.2.10",
		latest: "0.2.13",
		status: "ready",
		canRestore: true,
		stages: BUILT_STAGES,
	},
	{
		key: "comfyui",
		name: "ComfyUI",
		kind: "source",
		repo: "comfyanonymous/ComfyUI",
		installed: "0.43.0",
		latest: "0.44.0",
		status: "ready",
		canRestore: true,
		stages: BUILT_STAGES,
	},
	{
		key: "cava",
		name: "CAVA",
		kind: "source",
		repo: "karlstav/cava",
		installed: "0.10.6",
		latest: "0.10.7",
		status: "ready",
		canRestore: true,
		stages: BUILT_STAGES,
	},
	{
		key: "dsh",
		name: "dsh",
		kind: "source",
		repo: "dsh-dev/dsh",
		installed: "0.2.2-alpha.3",
		latest: "0.2.2-rc.1",
		status: "ready",
		canRestore: true,
		stages: BUILT_STAGES,
	},
	{
		key: "tmux",
		name: "tmux",
		kind: "source",
		repo: "tmux/tmux",
		installed: "3.6a",
		latest: "3.6b",
		status: "ready",
		canRestore: true,
		stages: BUILT_STAGES,
	},
	{
		key: "btop",
		name: "btop",
		kind: "source",
		repo: "aristocratos/btop",
		installed: "1.4.3",
		latest: "1.4.4",
		status: "ready",
		canRestore: true,
		restore: ["1.4.2"],
		stages: BUILT_STAGES,
	},
	{
		key: "neovim",
		name: "Neovim",
		kind: "source",
		repo: "neovim/neovim",
		installed: "0.11.4",
		latest: "0.11.5",
		status: "ready",
		canRestore: true,
		stages: BUILT_STAGES,
	},
];

/** The recorded window and System operations the specs read back from the page, and the log flood a spec sends. */
declare global {
	var upkeepOps: Array<string> | undefined;
	/** The unticked list the window last sent, as the main process would keep it. */
	var upkeepUnticked: Array<string> | undefined;
	var upkeepSysOps: Array<string> | undefined;
	var upkeepFlood: ((lines: number) => Promise<void>) | undefined;
	var upkeepCopied: string | undefined;
	/** The fixture's own request handlers, for a spec to make a change as another browser tab would. */
	var upkeepAsTab: RequestHandlers | undefined;
	/** Changes something as another tab, an import or a restore would, so a spec sees the window follow it. */
	var upkeepElsewhere: ((what: "token" | "webhook" | "history" | "measure") => void) | undefined;
}

/** How each built row's scripted run ends in the built variant: the starred sentences of plan 5 E. */
type BuiltEnd = { result: "failed" | "rolled_back"; detail: (from: string | null) => string };

const BUILT_ENDS = {
	strata: { result: "failed", detail: () => "sudo needs a password here, so nothing was stopped or changed." },
	comfyui: { result: "failed", detail: () => "The image queue has a job waiting. Nothing was changed." },
	cava: { result: "failed", detail: () => "Build step failed: cmake --build build -j 6. Nothing was changed." },
	dsh: { result: "rolled_back", detail: (from) => `Would not start after the update. Restored ${from ?? ""}.` },
	whisper: {
		result: "rolled_back",
		detail: (from) => `Failed its test after the update: whisper-cli starts. Restored ${from ?? ""}.`,
	},
	tmux: {
		result: "failed",
		detail: (from) =>
			`Would not start after the update, and putting ${from ?? ""} back failed: tmux did not answer. See the log.`,
	},
	btop: { result: "failed", detail: (from) => `Could not stop btop to put ${from ?? ""} back. See the log.` },
	neovim: {
		result: "failed",
		detail: () =>
			"Refused /home/you/src/neovim/runtime/link/doc: a link inside it leads outside what this table may change. Nothing was changed.",
	},
} satisfies Record<string, BuiltEnd>;

/** The rows whose scripted end keeps the in-flight marker, as a put-back that failed does; Install waits on them. */
const KEPT_MARKER = new Set(["btop"]);
const REASON_UNRECOVERED = MESSAGES.reasonUnrecovered();

/** The waits variant: a failed update of btop could not be put back, since a person's folder stands in the way. */
const WAITS = MESSAGES.putBackWaits(
	"/home/you/src/btop/themes/my-own-themes-with-a-long-name-and-no-place-to-break-it/my-gruvbox-dark-theme-with-a-long-name.theme",
	"1.4.3",
);

/** The scripted end for a built row's key, or undefined for a row whose run succeeds. */
const builtEnd = (key: string): BuiltEnd | undefined => Object.entries(BUILT_ENDS).find(([k]) => k === key)?.[1];

/**
 * Builds the app list for a fixture variant; built swaps in the source rows, adds the ones the default list lacks at
 * the end, and rests every other pending row.
 */
function seedsFor(variant: FixtureVariant): Array<AppState> {
	const apps = SEEDS.map(toApp);

	if (variant === "waits") {
		const rows = seedsFor("built");
		const btop = rows.find((a) => a.key === "btop");

		if (btop) {
			btop.status = "problem";
			btop.detail = WAITS;
			btop.restorePoints.unshift(pointOf("1.4.3", iso(Date.now() - 60_000)));
		}

		return rows;
	}

	if (variant === "built") {
		const built = new Map(BUILT_SEEDS.map((s) => [s.key, toApp(s)]));
		const added = BUILT_SEEDS.flatMap((s) => (SEEDS.some((d) => d.key === s.key) ? [] : [toApp(s)]));

		return [
			...apps.map(
				(a): AppState =>
					built.get(a.key) ?? (a.status === "ready" ? { ...a, status: "fresh", installed: a.latest } : a),
			),
			...added,
		];
	}

	// A new person's first run: the list that ships holds no apps.
	if (variant === "none") {
		return [];
	}

	if (variant === "empty" || variant === "calm") {
		return apps.map((a) => {
			const fresh: AppState = {
				...a,
				status: "fresh",
				installed: a.versionless ? null : (a.latest ?? a.installed),
				detail: undefined,
			};

			// calm: nothing to do at all, so no app carries a sign since its update either.
			if (variant === "calm") {
				fresh.watch = undefined;
			}

			return fresh;
		});
	}

	if (variant === "problems") {
		return apps.map((a) => {
			if (a.key === "lrcget") {
				return a;
			}

			if (a.key === "borg") {
				return {
					...a,
					status: "problem",
					detail: MESSAGES.willNotStart("BorgBackup", "~/.local/bin/borg"),
				};
			}

			if (a.key === "pr-agent") {
				return {
					...a,
					status: "problem",
					detail: MESSAGES.rateLimitSearch(),
				};
			}

			if (a.key === "zen") {
				return { ...a, status: "held", skipped: "1.24.1b" };
			}

			// Updated this session from a release that lists a size and no checksum.
			if (a.key === "bat") {
				return { ...a, checked: "size" };
			}

			// Held by Upkeep: the file behind fd's tag changed after the first check saw it.
			if (a.key === "fd") {
				return { ...a, status: "held", held: true, detail: MESSAGES.releaseChanged("v10.5.2") };
			}

			// Held by Upkeep: cursor's repo name now answers with another repository than the first check saw.
			if (a.key === "cursor") {
				return { ...a, status: "held", held: true, detail: MESSAGES.repoReplaced("github.com/cursor/cursor") };
			}

			// Resting where it is: the only newer release is listed in its table's bad_versions.
			if (a.key === "llama") {
				return {
					...a,
					status: "fresh",
					installed: a.latest,
					detail: MESSAGES.badVersionPassed("0.9.1", "crashes on start under Wayland"),
				};
			}

			if (a.status === "ready" || a.status === "manual") {
				return { ...a, status: "fresh", installed: a.latest };
			}

			return a;
		});
	}

	if (variant === "many") {
		const extra = SEEDS.slice(3, 31).map((s) =>
			toApp({ ...s, key: `${s.key}-2`, name: `${s.name} nightly`, status: s.status === "ready" ? "fresh" : s.status }),
		);

		return [...apps, ...extra];
	}

	return apps;
}

/** The engine's rule for what a run takes: Ready, or with now (Install now anyway) a row still settling. */
function takesRow(a: AppState | undefined, now: boolean): boolean {
	return a?.status === "ready" || (now && a?.settles !== undefined);
}

/** The state a self-update variant starts in: 0.1.0 running, 0.1.1 offered. */
function selfStart(phase: FixtureOptions["self"]): SelfState {
	if (!phase) {
		return { phase: "none" };
	}

	// A copy pacman installed: no offer, only who updates it.
	if (phase === "managed") {
		return { phase, by: "pacman" };
	}

	const base = { from: "0.1.0", version: "0.1.1" };

	if (phase === "failed") {
		return { phase, ...base, why: MESSAGES.selfDownload() };
	}

	return { phase, ...base };
}

/** Resolves after ms; the fixture's stand-in for engine work taking time. */
const sleep = (ms: number) =>
	new Promise<void>((r) => {
		setTimeout(r, ms);
	});

/** A small coloured square as an SVG data URI, the stand-in for an app's own icon. */
const square = (fill: string): string =>
	`data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="${fill}"/></svg>`)}`;

/** The apps the fixture finds an icon for; every other app with a dest gets null, as one with no menu entry does. */
const ICONS = new Map([
	["zen", square("#e8743b")],
	["cursor", square("#3b6fe8")],
	["ghostty", square("#3be87a")],
]);

/** Cursor's icon after ?iconswap=cursor changes it, so a spec can see the new picture arrive with no refresh. */
const SWAPPED_ICON = square("#b03be8");

/** A deep copy, so a caller changing a reply cannot reach the fixture's own state. */
const clone = <T>(v: T): T => structuredClone(v);

/** What the engine says over a scan GitHub cut short, by scan variant. */
const SCAN_NOTES = {
	limited: MESSAGES.searchesUsedUp(),
	refused: MESSAGES.scanLimitedSignedOut(),
} satisfies Partial<Record<ScanVariant, string>>;

/** fail names one request that rejects, as a request that ran past its time limit does. */
export type FixtureOptions = {
	variant?: FixtureVariant;
	speed?: number;
	fail?: string;
	buttons?: "left" | "right";
	frame?: "own" | "system";
	corners?: "rounded" | "square";
	/** Start with no recorded runs, as on a first launch. */
	noHistory?: boolean;
	/** "unknown" makes a scan find only programs whose source it cannot tell; "also" finds Obsidian, which is a Flatpak too; "appimages" a folder of them; "limited" the same with GitHub refusing the searches; "refused" with it refusing the releases, every row still with a source; "empty" nothing. */
	scan?: ScanVariant;
	/** The System group's starting state; off unless asked. */
	system?: SystemVariant;
	/** "on" starts with the Cleanup tab switched on. */
	cleanup?: "on";
	/** The phase Upkeep's own update starts in; none unless asked. */
	self?: Exclude<SelfState["phase"], "none">;
	/** The offered version fails its start test, so a press on Update ends failed and never ready. */
	selfTestFails?: boolean;
	/** "refused": a token is saved and the last check found GitHub refused it, so gh's sign-in stood in. */
	token?: "refused";
	/** "import": the picked export names a notice address, so Import asks before keeping it. */
	webhook?: "import";
	/** GitHub's budget is used up for the next half hour: "out" with no sign-in (60), "signed" with one (5,000); "soon" starts over in 6 s. */
	rate?: "out" | "signed" | "soon";
	/**
	 * The run's first app goes quiet at once: no output for 3 minutes, its step limited to 10, until Stop now. "cut" is
	 * a step Stop now cuts; "root" one it waits out (dpkg), saying so on the row first.
	 */
	quiet?: "cut" | "root";
	/** The run's first app does not finish before Stop is pressed, so a slow machine cannot be late with the press. */
	hold?: boolean;
	/** "long": Zen's newest notes alone fill the notes budget, so its span holds one release and says older ones are left out. */
	notes?: "long";
	/**
	 * The notes reader is on with a model set: "on" answers Zen's pane with two lines after a moment, "none" with an
	 * answer that flags nothing, "fail" with no answer.
	 */
	reader?: "on" | "none" | "fail";
	/** "no": logind allows neither suspend nor power-off, so the when-done choice offers Nothing and Quit only. */
	power?: "no";
	/** On: the bridge says it is a browser's, so window-only parts hide. */
	browser?: true;
	/** taken, failed (detail EACCES) or starting: browser access reports that status once on. */
	browserPort?: "taken" | "failed" | "starting";
	/** fail: New link answers that the new token could not be saved. */
	newLink?: "fail";
	/** Apps an earlier window left unticked this session, as the main process answers them to a new window. */
	unticked?: Array<string>;
	/** "none": no app has an icon, so rows keep no icon slot. */
	icons?: "none";
	/** "cursor": one second after its icon is first asked for, Cursor's iconKey changes and answers a different picture. */
	iconSwap?: "cursor";
	/**
	 * Cursor was seen installed and its file is not there: "file" is missing alone, "folder" with the folder it was in,
	 * "drops" takes its row away at the next check, as for an app never installed here.
	 */
	gone?: "file" | "folder" | "drops";
};

// Cinnamon can put the window buttons on the left: close, maximize, minimize.
/** The window button order for the side the buttons sit on. */
const orderFor = (side: "left" | "right"): Array<WindowButton> =>
	side === "left" ? ["close", "maximize", "minimize"] : ["minimize", "maximize", "close"];

/**
 * The fixture's twin of the engine's onHomeNetwork, as regular expressions the browser can run: loopback, the private
 * ranges (10/8, 172.16/12, 192.168/16), link-local, CGNAT 100.64/10, IPv6 loopback, unique-local and link-local, a
 * name with no dot, and the home-only suffixes. Only what the specs type needs to agree; the engine's tests hold the rules.
 */
function homeHost(hostname: string): boolean {
	const h = hostname.toLowerCase().replaceAll(/^\[|\]$/g, "");

	return (
		/^(127|10)\./.test(h) ||
		/^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
		h.startsWith("192.168.") ||
		h.startsWith("169.254.") ||
		/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) ||
		h === "::1" ||
		/^f[cd]/.test(h) ||
		/^fe[89ab]/.test(h) ||
		h === "localhost" ||
		!h.includes(".") ||
		[".localhost", ".local", ".lan", ".home", ".home.arpa", ".internal"].some((s) => h.endsWith(s))
	);
}

/** A bridge that answers from canned data, with timers standing in for the engine; speed scales them. Also records window and System operations on globalThis for the specs to read. */
export function createFixture(opts: FixtureOptions = {}): Bridge {
	const variant = opts.variant ?? "default";
	const speed = opts.speed && opts.speed > 0 ? opts.speed : 1;
	const listeners = new Set<(e: EngineEvent) => void>();
	let apps = seedsFor(variant);

	if (opts.gone === "file" || opts.gone === "folder") {
		const detail = opts.gone === "file" ? MESSAGES.missingFile(CURSOR_DEST) : MESSAGES.missingFolder("~/.local/bin");

		apps = apps.map((a): AppState =>
			a.key === "cursor" ? { ...a, status: "missing", latest: null, size: undefined, iconKey: null, detail } : a,
		);
	}

	/** Whether the fixture keeps a model-server key. */
	let readerKey = false;

	let settings: Settings = {
		keepBackups: 1,
		notify: true,
		checkAtLogin: false,
		checkEvery: "6h",
		frame: opts.frame ?? "own",
		buttons: "auto",
		corners: opts.corners ?? "rounded",
		language: "system",
		selfAuto: false,
		upkeepCommand: false,
		waitDays: 0,
		waitExceptSecurity: true,
		waitUnmetered: false,
		webhookReady: true,
		webhookRun: false,
		watchUpdates: true,
		hardwareAcceleration: false,
		notesReader: opts.reader !== undefined,
		notesReaderAddress: opts.reader ? "http://127.0.0.1:11434/v1" : "",
		notesReaderModel: opts.reader ? "qwen3-8b" : "",
	};

	let chrome: WindowChrome = {
		own: settings.frame === "own" && !opts.browser,
		side: opts.buttons ?? "left",
		order: orderFor(opts.buttons ?? "left"),
		maximized: false,
		rounded: settings.frame === "own" && settings.corners === "rounded" && !opts.browser,
		gpuAtStart: settings.hardwareAcceleration,
	};

	let run: RunState = {
		id: null,
		phase: "idle",
		index: 0,
		total: 0,
		currentKey: null,
		stopping: false,
		results: [],
		retry: false,
	};

	const resetAt = iso(Date.now() + (opts.rate === "soon" ? 6000 : 30 * 60_000));

	const rate =
		opts.rate === "out" || opts.rate === "soon"
			? { limit: 60, remaining: 0, resetAt }
			: opts.rate === "signed"
				? { limit: 5000, remaining: 0, resetAt }
				: { limit: 5000, remaining: 4977 };

	let checkedAt: string | null = iso(Date.now() - 2 * 60_000);
	const history: Array<HistoryRow> = opts.noHistory ? [] : pastHistory();
	// The past run's file, so a pane opened before any run here shows that run's lines, as after a restart.
	const logs = new Map<string, Array<LogLine>>(opts.noHistory ? [] : [["run-3", pastLog()]]);
	let attempts = 0;
	// A built row whose put-back failed: as the engine's recover() refuses Install until it is restored by hand.
	let kept = variant === "waits";
	// The first press of Restore finds the folder still there; by the second the person has moved it away.
	let inWay = kept;
	globalThis.upkeepOps = [];
	const offered = new Map<string, Suggestion>();
	const sysOps: Array<string> = [];
	globalThis.upkeepSysOps = sysOps;
	// A build's compiler warnings as the engine sends them: a few lines per event-loop turn, each turn drawn on its own.
	// That is the load that froze the window when rows were keyed by position.
	globalThis.upkeepFlood = async (lines) => {
		for (let i = 0; i < lines; i += 4) {
			for (let j = i; j < Math.min(lines, i + 4); j++) {
				emit({
					type: "log",
					line: { at: iso(Date.now()), key: null, text: `warning #128-D: loop is not reachable (${j})` },
				});
			}

			// oxlint-disable-next-line no-await-in-loop -- one turn per batch is the point: each is drawn before the next
			await new Promise((r) => {
				setTimeout(r, 0);
			});
		}
	};

	const installing =
		opts.system === "install" ||
		opts.system === "refuse" ||
		opts.system === "firmware" ||
		opts.system === "snapshot-fail";

	const systemSettings: ExtrasSettings =
		!opts.system || opts.system === "off"
			? { system: "off" }
			: opts.system === "snapshot-fail"
				? { system: "show", systemInstall: true, snapshotBeforeSystem: true }
				: installing
					? { system: "show", systemInstall: true }
					: { system: "show" };

	// The person's answer to a failed snapshot's ask, while the fake install waits for one.
	let snapshotAnswer: ((go: boolean) => void) | null = null;

	let extras: ExtrasSnapshot = {
		settings: opts.cleanup === "on" ? { ...systemSettings, cleanup: true } : systemSettings,
		system: systemFor(opts.system ?? "off", iso(Date.now() - 5 * 60_000)),
		cleanup: { phase: opts.cleanup === "on" ? "idle" : "off", items: [], measuredAt: null, last: null },
	};

	/** What the main process sends: the installable ids worked out from the rows, as the engine does, only while installing is on. */
	const extrasNow = (): ExtrasSnapshot =>
		clone(
			extras.settings.systemInstall && extras.system.mode === "show"
				? { ...extras, system: { ...extras.system, installable: fixtureInstallable(extras.system) } }
				: extras,
		);

	const setExtras = (system: SystemState) => {
		extras = { ...extras, system };
		emit({ type: "extras", extras: extrasNow() });
	};

	const setCleanup = (cleanup: CleanupState) => {
		extras = { ...extras, cleanup };
		emit({ type: "extras", extras: extrasNow() });
	};

	/** A fake measure: the items land after a moment. Nothing is read from disk. */
	async function runMeasure() {
		setCleanup({ ...extras.cleanup, phase: "measuring", items: [] });
		await sleep(400 / speed);

		if (!extras.settings.cleanup) {
			return;
		}

		setCleanup({
			...extras.cleanup,
			phase: "idle",
			items: fixtureCleanupItems(extras.settings.devCaches === true),
			measuredAt: iso(Date.now()),
		});
	}

	/** A fake delete: each picked item works for a moment and is cleaned, then the list drops what went. Nothing is deleted. */
	async function runClean(picks: Array<CleanupPick>, ids: Array<CleanupId>) {
		const at = iso(Date.now());

		const sizes = new Map(
			extras.cleanup.items.map((it) => [
				it.id,
				it.parts
					.filter((p) => picks.some((k) => k.id === it.id && k.partIds.includes(p.id)))
					.reduce((a, p) => a + p.bytes, 0),
			]),
		);

		const outcomes: Array<CleanupOutcome> = ids.map((id) => ({ id, status: "queued", freed: 0 }));
		setCleanup({ ...extras.cleanup, phase: "cleaning", last: { at, outcomes, refused: null } });

		for (const o of outcomes) {
			o.status = "working";
			setCleanup({ ...extras.cleanup, last: { at, outcomes: clone(outcomes), refused: null } });
			// oxlint-disable-next-line no-await-in-loop -- one item at a time is the point, as the engine cleans them
			await sleep(300 / speed);
			o.status = "done";
			o.freed = sizes.get(o.id) ?? 0;
		}

		for (const o of outcomes) {
			history.unshift({
				key: `cleanup:${o.id}`,
				name: o.id,
				from: null,
				to: null,
				result: "cleaned",
				ms: 300,
				runId: `${at}-cleanup`,
				at,
				stages: {},
				freed: o.freed,
			});
		}

		setCleanup({
			...extras.cleanup,
			phase: "idle",
			items: afterClean(extras.cleanup.items, picks),
			measuredAt: iso(Date.now()),
			last: { at, outcomes: clone(outcomes), refused: null },
		});
	}

	/**
	 * A fake System install: the refuse variant is refused by its sudo check; any other runs each ticked row for a
	 * moment, then libsoup3 stays pending and the rest are installed and leave the list. Nothing real runs.
	 */
	async function runSystemInstall(ids: Array<string>, commands: Array<Array<string>>) {
		const at = iso(Date.now());
		const picked = extras.system.rows.filter((r) => ids.includes(r.id));
		await sleep(300 / speed);

		if (opts.system === "refuse") {
			setExtras({
				...extras.system,
				phase: "idle",
				install: { at, commands, outcomes: [], refused: MESSAGES.systemSudo() },
			});

			return;
		}

		const queued = { at, commands, refused: null, outcomes: picked.map((r) => fixtureOutcome(r, "queued")) };

		if (extras.settings.snapshotBeforeSystem && extras.system.snapshotSetup) {
			setExtras({ ...extras.system, install: { ...queued, snapshot: { phase: "taking" } } });
			await sleep(900 / speed);

			if (opts.system === "snapshot-fail") {
				const reason = MESSAGES.snapshotFailed("E: Not enough disk space on the backup device");
				setExtras({ ...extras.system, install: { ...queued, snapshot: { phase: "asking", reason } } });

				const go = await new Promise<boolean>((resolve) => {
					snapshotAnswer = resolve;
				});

				snapshotAnswer = null;

				if (!go) {
					setExtras({
						...extras.system,
						phase: "idle",
						install: { at, commands, outcomes: [], refused: MESSAGES.snapshotStopped() },
					});

					return;
				}
			} else {
				history.unshift({
					key: SNAPSHOT_HISTORY_KEY,
					name: "Timeshift",
					from: null,
					to: null,
					result: "updated",
					detail: MESSAGES.snapshotTaken("2026-11-26_10-00-00"),
					ms: 900,
					runId: `${at}-system`,
					at,
					stages: {},
				});
			}
		}

		setExtras({
			...extras.system,
			install: { at, commands, refused: null, outcomes: picked.map((r) => fixtureOutcome(r, "working")) },
		});
		await sleep(1200 / speed);

		const outcomes = picked.map((r) =>
			r.id === "apt:libsoup3"
				? fixtureOutcome(r, "failed", MESSAGES.systemStillPending())
				: r.note === "restart-needed"
					? fixtureOutcome(r, "done", MESSAGES.firmwareRestart())
					: fixtureOutcome(r, "done"),
		);

		const done = new Set(outcomes.filter((o) => o.status === "done").map((o) => o.id));
		setExtras({
			...extras.system,
			phase: "idle",
			rows: extras.system.rows.filter((r) => !done.has(r.id)),
			checkedAt: iso(Date.now()),
			install: { at, commands, refused: null, outcomes },
		});
	}

	/** A check that ends with the full list after a short wait; the checking variant never ends, so specs can read it. */
	async function runSystemCheck() {
		setExtras({ ...extras.system, phase: "checking" });

		if (opts.system === "checking") {
			return;
		}

		await sleep(900 / speed);

		if (extras.settings.system !== "show") {
			return;
		}

		setExtras(systemFor(opts.system && opts.system !== "off" ? opts.system : "show", iso(Date.now())));
	}

	if (variant === "checking") {
		const tail = new Set(apps.slice(-12).map((a) => a.key));
		apps = apps.map((a) => (tail.has(a.key) ? { ...a, status: "checking", installed: null, latest: null } : a));
		run = { ...run, id: null, phase: "checking", index: 20, total: apps.length };
		checkedAt = null;
	}

	/** Upkeep's own update, as the main process would report it. */
	let selfNow: SelfState = selfStart(opts.self);

	const setSelf = (next: SelfState) => {
		selfNow = next;
		emit({ type: "self", self: clone(next) });
	};

	/** What happens when the run ends, as the main process would hold it; at zero the fixture only records the call. */
	let whenDone: WhenDoneState = {
		choice: "nothing",
		can: { suspend: opts.power !== "no", poweroff: opts.power !== "no" },
		countdown: null,
		cancelled: null,
	};

	let powerTimer: ReturnType<typeof setTimeout> | undefined;

	const setWhenDone = (patch: Partial<WhenDoneState>) => {
		whenDone = { ...whenDone, ...patch };
		emit({ type: "whenDone", whenDone: clone(whenDone) });
	};

	/** The main process's end of a run: Quit is recorded, a power action counts down only when every app updated. */
	const runEndedWhenDone = (results: Array<RunResult>, queue: Array<string>) => {
		const choice = whenDone.choice;

		if (choice === "nothing") {
			return;
		}

		setWhenDone({ choice: "nothing" });

		if (choice === "quit") {
			globalThis.upkeepOps?.push("quit");

			return;
		}

		const done = new Set(results.flatMap((r) => (r.result === "updated" ? [r.key] : [])));

		const why = results.some((r) => r.result === "failed" || r.result === "rolled_back")
			? "failed"
			: queue.some((k) => !done.has(k)) || results.some((r) => !done.has(r.key))
				? "stopped"
				: null;

		if (why) {
			setWhenDone({ cancelled: { action: choice, why } });

			return;
		}

		setWhenDone({ countdown: { action: choice, at: Date.now() + 60_000 / speed } });
		powerTimer = setTimeout(() => {
			globalThis.upkeepOps?.push(choice);
			setWhenDone({ countdown: null });
		}, 60_000 / speed);
	};

	const emit = (e: EngineEvent) => {
		const copy = clone(e);
		queueMicrotask(() => listeners.forEach((l) => l(copy)));
	};

	const put = (app: AppState) => {
		apps = apps.map((a) => (a.key === app.key ? app : a));
		emit({ type: "app", app });
	};

	const get = (key: string) => apps.find((a) => a.key === key);

	/** Whether ?iconswap=cursor has changed Cursor's icon yet. */
	let iconSwapped = false;

	const swapIconLater = () => {
		setTimeout(() => {
			const cursor = get("cursor");

			if (cursor) {
				iconSwapped = true;
				put({ ...cursor, iconKey: `${cursor.iconKey ?? ""}|swapped` });
			}
		}, 1000);
	};

	/**
	 * The fixture's plan to go back to before a run, as the engine's goBackPlan works it out from history: each app
	 * changed in the run or since goes back to the from of its first change. A kept point comes first, then a release
	 * downloaded again for a kind that has a list; a command app here has no restore command, a source build no release.
	 */
	function goBackItems(runId: string): Array<GoBackItem> {
		const before = new Map<string, HistoryRow>();

		for (let i = history.findLastIndex((r) => r.runId === runId); i >= 0; i--) {
			const r = history[i];

			if (
				r &&
				!r.key.includes(":") &&
				!before.has(r.key) &&
				["updated", "restored"].includes(r.result) &&
				r.from !== r.to
			) {
				before.set(r.key, r);
			}
		}

		return [...before.values()].flatMap((r): Array<GoBackItem> => {
			const app = get(r.key);

			const base = {
				key: r.key,
				name: app?.name ?? r.name,
				from: app?.installed ?? null,
				to: r.from,
				settingsStay: false,
			};

			if (!app) {
				return [{ ...base, route: "none", why: "gone" }];
			}

			if (r.from === null) {
				return [{ ...base, route: "none", why: "new" }];
			}

			if (app.installed === r.from) {
				return [];
			}

			const point = app.restorePoints.find((p) => p.version === r.from);

			if (point) {
				return [{ ...base, route: "point", settingsStay: point.config !== true }];
			}

			return EARLY_KINDS.has(app.kind)
				? [{ ...base, route: "download", tag: `v${r.from}`, settingsStay: true }]
				: [{ ...base, route: "none", why: "noWay" }];
		});
	}

	// Signs hidden while Watch updated apps is off, as the engine keeps them in state, by key.
	const hiddenWatch = new Map<string, Watch>();

	const setRun = (patch: Partial<RunState>) => {
		run = { ...run, ...patch };
		emit({ type: "run", run });
	};

	const log = (runId: string, key: string | null, text: string) => {
		// A quiet run's lines are three minutes old, so a row that spoke in an earlier run still reads quiet now.
		const line: LogLine = { at: iso(Date.now() - (opts.quiet ? 3 * 60_000 : 0)), key, text };
		const lines = logs.get(runId) ?? [];
		lines.push(line);
		logs.set(runId, lines);
		emit({ type: "log", line });
	};

	async function installOne(runId: string, key: string): Promise<RunResult> {
		const start = Date.now();
		const app = get(key);

		if (!app) {
			throw new Error(`No app ${key}`);
		}

		const from = app.installed;
		const to = picked.get(key) ?? app.latest;
		const total = 3000 / speed;
		const early = app.downloaded === true;
		put({ ...app, status: "working", detail: undefined, stage: app.stages[0]?.id, stagePct: early ? 100 : 0 });

		/** As the engine does at Stop now: the app is put back and the row says so. */
		const stopped = (): RunResult => {
			const now = get(key) ?? app;
			const detail = from ? MESSAGES.stoppedPutBack(from) : undefined;

			if (detail) {
				log(runId, key, detail);
			}

			put({
				...now,
				status: "stopped",
				stage: undefined,
				stagePct: undefined,
				activeAt: undefined,
				step: undefined,
				waiting: undefined,
				detail,
			});

			return { key, name: app.name, from, to, result: "stopped", detail, ms: Date.now() - start };
		};

		if (opts.quiet && run.index === 1) {
			const ago = iso(Date.now() - 3 * 60_000);
			const first = app.stages[0]?.id;
			put({
				...app,
				status: "working",
				detail: undefined,
				stage: first,
				stagePct: null,
				activeAt: ago,
				step: { at: ago, limitMs: 10 * 60_000 },
			});

			while (!run.stoppingNow) {
				// oxlint-disable-next-line no-await-in-loop -- the scripted stall waits for the press
				await sleep(50);
			}

			if (opts.quiet === "root") {
				const now = get(key) ?? app;
				const waiting = MESSAGES.waitingThenPutBack("dpkg", from ?? "");
				log(runId, key, waiting);
				put({ ...now, waiting });
				await sleep(1500 / speed);
			}

			return stopped();
		}

		for (const { id, weight } of app.stages) {
			// As the engine does: early downloads start once the current app is past its own download.
			if (id !== "download") {
				fetchAhead(key);
			}

			// A file that came down ahead of its turn shows its download full and moves on.
			if (id === "download" && early) {
				log(runId, key, "Downloaded ahead of its turn.");
				continue;
			}

			const ms = (total * weight) / 100;
			const steps = Math.max(2, Math.round(ms / 80));
			const measured = id === "download";
			log(runId, key, stageLog(app, id));

			for (let i = 0; i <= steps; i++) {
				if (run.stoppingNow) {
					return stopped();
				}

				const current = get(key);

				if (!current) {
					break;
				}

				put({ ...current, stage: id, stagePct: measured ? Math.round((i / steps) * 100) : null });
				// oxlint-disable-next-line no-await-in-loop -- the scripted run is sequential on purpose
				await sleep(ms / steps);
			}
		}

		while (opts.hold && run.index === 1 && !run.stopping) {
			// oxlint-disable-next-line no-await-in-loop -- the scripted run waits for the press
			await sleep(50);
		}

		const after = get(key);

		if (!after) {
			throw new Error(`No app ${key}`);
		}

		const ms = Date.now() - start;
		const end = variant === "built" ? builtEnd(key) : undefined;

		if (end) {
			if (KEPT_MARKER.has(key)) {
				kept = true;
			}

			const detail = end.detail(from);
			log(runId, key, detail);
			put({ ...after, status: end.result, stage: undefined, stagePct: undefined, detail });

			return { key, name: app.name, from, to, result: end.result, detail, ms };
		}

		if (key === "wrangler" && attempts === 1) {
			const detail = "Still at 4.157.0 after the update.";
			log(runId, key, `wrangler --version printed 4.157.0. ${detail}`);
			put({ ...after, status: "failed", stage: undefined, stagePct: undefined, detail });

			return { key, name: app.name, from, to, result: "failed", detail, ms };
		}

		const restorePoints =
			app.canRestore && from
				? [{ version: from, at: iso(Date.now()) }, ...after.restorePoints].slice(0, settings.keepBackups)
				: after.restorePoints;

		log(runId, key, `${app.name} reports ${to}.`);
		// As the engine does: a picked version older than the latest skips the latest.
		const order = fixtureVersions(after, stableOf(after)).map((v) => v.version);
		const older = to !== null && after.latest !== null && order.indexOf(to) > order.indexOf(after.latest);
		const skipped = picked.delete(key) && older ? (after.latest ?? undefined) : after.skipped;
		put({
			...after,
			skipped,
			status: "done",
			installed: to,
			stage: undefined,
			stagePct: undefined,
			detail: undefined,
			restartToApply: after.running,
			restorePoints,
			checked: fixtureChecked(key),
		});

		return { key, name: app.name, from, to, result: "updated", ms, checked: fixtureChecked(key) };
	}

	/** Versions the person picked from the release list, until their install is in. */
	const picked = new Map<string, string>();
	/** The latest stable release of an app that follows pre-releases, so switching back finds it. */
	const stableLatest = new Map<string, string | null>();
	/** The latest stable release of an app: the one kept when it follows pre-releases, else its latest. */
	const stableOf = (app: AppState) => (stableLatest.has(app.key) ? (stableLatest.get(app.key) ?? null) : app.latest);

	/** keep: results from the pass a retry continues; the engine keeps them in the summary. */
	/** The run under way's order, which joinRun appends to; null outside a run. */
	let running: Array<string> | null = null;

	/** As the engine does: the next two release-kind apps waiting behind key get their file, unless Stop is pending. */
	function fetchAhead(key: string): void {
		if (!running || run.stopping) {
			return;
		}

		const next = running
			.slice(running.indexOf(key) + 1)
			.map((k) => get(k))
			.filter((a) => a?.status === "queued" && EARLY_KINDS.has(a.kind) && !a.downloaded)
			.slice(0, 2);

		for (const a of next) {
			if (a) {
				put({ ...a, downloaded: true });
			}
		}
	}

	/** A retry's first-pass order, kept on screen. */
	let base: Array<string> = [];

	async function runQueue(keys: Array<string>, keep: Array<RunResult> = [], retry = false) {
		attempts++;
		const runId = `run-${Date.now()}`;
		const order = keys.toSorted((a, b) => queueRank(a) - queueRank(b));
		// As the engine does: any run started from the summary keeps the first pass's order on screen.
		const fromSummary = run.phase === "summary";

		for (const key of order) {
			const app = get(key);

			// As the engine does: a row that joins the run drops its note, so one that never starts does not keep it.
			if (app) {
				put({ ...app, status: "queued", detail: undefined, settles: undefined });
			}
		}

		setRun({
			id: runId,
			phase: "installing",
			index: 1,
			total: order.length,
			currentKey: order[0] ?? null,
			stopping: false,
			stoppingNow: false,
			results: keep,
			retry,
			// A retry keeps the first pass's order on screen, as the engine does.
			queue: fromSummary ? [...(run.queue ?? []), ...order.filter((k) => !run.queue?.includes(k))] : [...order],
		});
		base = fromSummary ? (run.queue ?? []) : [];
		running = order;
		clearTimeout(powerTimer);
		setWhenDone({ choice: "nothing", countdown: null, cancelled: null });
		log(runId, null, `Run started: ${order.length} apps.`);
		const results: Array<RunResult> = [...keep];

		for (let i = 0; i < order.length; i++) {
			const key = order[i];

			if (key === undefined) {
				break;
			}

			if (run.stopping && i > 0) {
				for (const rest of order.slice(i)) {
					const app = get(rest);

					if (app) {
						put({ ...app, status: "ready" });
					}
				}

				log(runId, null, "Stopped after the current app.");
				break;
			}

			setRun({ index: i + 1, currentKey: key });
			// oxlint-disable-next-line no-await-in-loop -- the scripted run is sequential on purpose
			const result = await installOne(runId, key);
			results.push(result);
			setRun({ results: [...results] });

			// As the engine does: a kept marker stops the run, so the next app cannot erase it.
			if (kept && KEPT_MARKER.has(key)) {
				for (const rest of order.slice(i + 1)) {
					const app = get(rest);

					if (app) {
						put({ ...app, status: "ready" });
					}
				}

				log(runId, null, REASON_UNRECOVERED);
				break;
			}

			// oxlint-disable-next-line no-await-in-loop -- the scripted run is sequential on purpose
			await sleep(200 / speed);
		}

		const at = iso(Date.now());
		// Newest run first, and within a run the apps in the order they ran.
		// A retry records only what it ran, marked as a retry.
		const ran = results.filter((r) => !keep.includes(r));
		history.unshift(...ran.map((r) => Object.assign({}, r, { runId, at, stages: {}, retry: retry || undefined })));
		log(runId, null, "Run finished.");
		running = null;
		setRun({ phase: "summary", currentKey: null, results, stoppingNow: false });
		runEndedWhenDone(results, run.queue ?? order);
	}

	/** The engine's addToRun: ready apps go after the apps waiting. */
	function joinRun(order: Array<string>, keys: Array<string>, now: boolean): Requests["install"]["response"] {
		if (run.stopping) {
			return { started: false, reason: MESSAGES.reasonStopping() };
		}

		const add = keys.filter((k) => !order.includes(k) && takesRow(get(k), now));

		if (add.length === 0) {
			return { started: false, reason: MESSAGES.reasonNothing() };
		}

		order.push(...add);

		for (const k of add) {
			const app = get(k);

			if (app) {
				put({ ...app, status: "queued", detail: undefined, settles: undefined });
			}
		}

		setRun({ total: order.length, queue: [...base, ...order.filter((k) => !base.includes(k))] });

		return { started: true };
	}

	function queueRank(key: string): number {
		return apps.findIndex((a) => a.key === key);
	}

	async function runCheck(keys?: Array<string>) {
		const targets = apps.filter((a) => !keys || keys.includes(a.key)).map((a) => a.key);
		const before = new Map(apps.map((a) => [a.key, clone(a)]));

		for (const key of targets) {
			const app = get(key);

			if (app) {
				put({ ...app, status: "checking" });
			}
		}

		setRun({ id: null, phase: "checking", index: 0, total: targets.length, currentKey: null, results: [] });

		for (let i = 0; i < targets.length; i++) {
			// oxlint-disable-next-line no-await-in-loop -- the scripted run is sequential on purpose
			await sleep(45 / speed);
			const key = targets[i];
			const prev = key === undefined ? undefined : before.get(key);

			if (prev && opts.gone === "drops" && prev.key === "cursor") {
				apps = apps.filter((a) => a.key !== prev.key);
				emit({ type: "removed", key: prev.key });
			} else if (prev) {
				put(resolveCheck(prev));
			}

			setRun({ index: i + 1 });
		}

		checkedAt = iso(Date.now());
		setRun({ phase: "idle", index: 0, total: 0 });
		meta();
	}

	/** The token pasted in Settings; the fixture keeps it in memory only. */
	let tokenKept: string | null = opts.token ? `ghp_${"f".repeat(32)}dead` : null;
	/** The notice address Settings kept; the fixture masks it as the main process does. */
	let webhookKept: string | null = null;

	/**
	 * The kept address as maskAddress shows it in the main process: scheme, host and port, then "/…" when a path,
	 * query or fragment follows. The fixture cannot import the engine's (it reads node:net), so this mirrors it.
	 */
	const webhookState = () => {
		if (webhookKept === null) {
			return { masked: null };
		}

		const url = new URL(webhookKept);
		const rest = url.pathname !== "/" || url.search !== "" || url.hash !== "";

		return { masked: `${url.protocol}//${url.host}${rest ? "/…" : "/"}` };
	};

	/** As the engine's meta event: settings, budget, and the kept token's hint and notice address, masked. */
	const meta = () =>
		emit({ type: "meta", rate, checkedAt, settings, token: tokenState(), webhook: webhookState().masked });

	globalThis.upkeepElsewhere = (what) => {
		if (what === "measure") {
			void runMeasure();

			return;
		}

		if (what === "history") {
			history.unshift(row("run-elsewhere", 0, "zen", "Zen Browser", "1.18.2b", "1.18.1b", 1800, "restored"));
			emit({ type: "history" });

			return;
		}

		if (what === "token") {
			tokenKept = `ghp_${"e".repeat(32)}else`;
		} else {
			webhookKept = "https://hooks.example.org/elsewhere/42";
		}

		meta();
	};

	/** As the engine's last check: GitHub refused the kept token and gh stood in. */
	let tokenFallback: TokenState["refused"] = opts.token === "refused" ? "gh" : null;

	const tokenState = (): TokenState => ({
		hint: tokenKept?.slice(-4) ?? null,
		refused: tokenKept ? tokenFallback : null,
	});

	/**
	 * The engine's wait, on the fixture's clock: a Ready row whose release is younger than days is held until it
	 * settles, and a settling row that is old enough by now goes back to Ready. A security fix does not wait while
	 * Except security fixes is on.
	 */
	function settleRows(days: number): void {
		for (const a of apps) {
			const at = Date.parse(a.publishedAt ?? "");
			const skips = a.security?.confirmed === true && settings.waitExceptSecurity;
			const until = days > 0 && !skips && !Number.isNaN(at) && at + days * DAY > NOW ? iso(at + days * DAY) : undefined;

			if (a.status === "ready" && until) {
				put({ ...a, status: "held", settles: until });
			} else if (a.settles) {
				put(until ? { ...a, settles: until } : { ...a, status: "ready", settles: undefined });
			}
		}
	}

	let browserToken = "FIXTURE0TOKEN0FOR0SPECS0ONLY0000000000000";

	/** Browser access on: the status the spec asked for, and the link through the address, the network or loopback. */
	const withLink = (b: BrowserAccessView, token: string): BrowserAccessView => {
		const status = opts.browserPort ?? "listening";
		const host = b.address ?? `http://${b.listen === "network" ? "192.168.1.20" : "127.0.0.1"}:${b.port}`;
		const next: BrowserAccessView = { ...b, status, link: `${host}/?token=${token}` };

		if (status === "failed") {
			next.detail = "EACCES";
		} else {
			delete next.detail;
		}

		return next;
	};

	let browser: BrowserAccessView = {
		on: false,
		port: 8753,
		listen: "local",
		address: null,
		status: "off",
		link: null,
		browsers: 0,
	};

	const handlers: RequestHandlers = {
		snapshot: () =>
			({
				apps: clone(apps),
				run: clone(run),
				settings: clone(settings),
				rate,
				checkedAt,
				version: "0.1.0",
			}) satisfies Snapshot,
		check: ({ keys }) => {
			if (run.phase === "checking" || run.phase === "installing") {
				return { started: false };
			}

			void runCheck(keys);

			return { started: true };
		},
		install: ({ keys, now = false }) => {
			if (run.phase === "checking") {
				return { started: false, reason: MESSAGES.reasonChecking() };
			}

			// A System install holds the run lock, as in the engine.
			if (extras.system.phase === "installing") {
				return { started: false, reason: MESSAGES.reasonBusy() };
			}

			if (run.phase === "installing") {
				return running ? joinRun(running, keys, now) : { started: false, reason: MESSAGES.reasonBusy() };
			}

			if (kept) {
				return { started: false, reason: REASON_UNRECOVERED };
			}

			const ok = keys.filter((k) => {
				const s = get(k)?.status;

				return takesRow(get(k), now) || s === "failed" || s === "rolled_back" || s === "stopped";
			});

			if (ok.length === 0) {
				return { started: false, reason: MESSAGES.reasonNothing() };
			}

			// A retry from the summary keeps the first pass: done rows stay done and their results stay counted.
			const keep = run.phase === "summary" ? run.results.filter((r) => !ok.includes(r.key)) : [];

			const retry =
				run.phase === "summary" && ok.every((k) => ["failed", "rolled_back"].includes(get(k)?.status ?? ""));

			void runQueue(ok, keep, retry);

			return { started: true };
		},
		stopAfterCurrent: () => {
			if (run.phase !== "installing") {
				return { stopping: false };
			}

			setRun({ stopping: true });

			// As the engine does: Stop drops the files that came down ahead.
			for (const a of apps) {
				if (a.downloaded) {
					put({ ...a, downloaded: undefined });
				}
			}

			return { stopping: true };
		},
		stopNow: () => {
			if (run.phase !== "installing") {
				return { stopping: false };
			}

			setRun({ stopping: true, stoppingNow: true });

			for (const a of apps) {
				if (a.downloaded) {
					put({ ...a, downloaded: undefined });
				}
			}

			return { stopping: true };
		},
		dismissSummary: () => {
			for (const app of apps) {
				if (app.status === "done") {
					put({ ...app, status: app.skipped && app.installed !== app.latest ? "held" : "fresh" });
				}
			}

			picked.clear();

			// As the engine does: a failed app is ready to try again and says why its last try ended, until the next check.
			for (const app of apps) {
				if (app.status === "failed" || app.status === "rolled_back") {
					put({ ...app, status: "ready", detail: app.detail ? lastTryFailed(app.detail) : undefined });
				}
			}

			// A stopped app did not fail: it is ready again and keeps its own sentence.
			for (const app of apps) {
				if (app.status === "stopped") {
					put({ ...app, status: "ready" });
				}
			}

			// As the engine's resting(): a release still inside the wait goes back to waiting.
			settleRows(settings.waitDays);
			setRun({
				id: null,
				phase: "idle",
				index: 0,
				total: 0,
				currentKey: null,
				stopping: false,
				results: [],
				retry: false,
			});

			return { ok: true };
		},
		restartApp: ({ key }) => {
			const app = get(key);

			if (!app || run.phase === "installing") {
				return { ok: false, detail: MESSAGES.reasonBusy() };
			}

			put({ ...app, restartToApply: false });
			log(`restart-${Date.now()}`, key, `Restarted ${app.name}.`);

			return { ok: true };
		},
		restore: async ({ key, version }) => {
			const app = get(key);

			if (!app || run.phase === "installing") {
				return { ok: false, detail: MESSAGES.reasonBusy() };
			}

			// The kept marker is put back by restoring its own app; every other restore waits, as Install does.
			if (kept && !KEPT_MARKER.has(key)) {
				return { ok: false, detail: REASON_UNRECOVERED };
			}

			if (inWay) {
				inWay = false;

				return { ok: false, detail: WAITS };
			}

			// As the engine: settings swapped under a running app would be written over when it quits.
			if (app.running && app.restorePoints.some((p) => p.version === version && p.config)) {
				return { ok: false, detail: MESSAGES.closeBeforeSettingsRestore(app.name) };
			}

			kept = false;
			// A swap, as the engine does it: the replaced version becomes the restore point, and latest is skipped.
			const replaced = app.installed;
			const points = app.restorePoints.filter((p) => p.version !== version);
			// The point taken of the replaced version holds its settings too when the table names them.
			const config = app.restorePoints.some((p) => p.config);
			const restorePoints = replaced ? [pointOf(replaced, iso(Date.now()), config), ...points] : points;
			const skip = app.latest && app.latest !== version ? app.latest : undefined;
			put({
				...app,
				installed: version,
				status: skip ? "held" : "fresh",
				skipped: skip,
				detail: undefined,
				// Going back answers the watch, as the engine's restore ends the probation.
				watch: undefined,
				restartToApply: app.running,
				restorePoints,
			});
			log(`restore-${Date.now()}`, key, `Restored ${version}.`);
			history.unshift({
				runId: `restore-${Date.now()}`,
				at: iso(Date.now()),
				key,
				name: app.name,
				from: replaced,
				to: version,
				result: "restored",
				ms: 400,
				stages: {},
			});
			// The engine's answer comes after its row, never in the same frame: the row is already sliding to its new group.
			await sleep(50);

			return { ok: true };
		},
		setSkip: ({ key, version }) => {
			const app = get(key);

			if (!app) {
				return { ok: false };
			}

			put(
				version
					? { ...app, status: "held", skipped: version }
					: { ...app, status: app.held ? "held" : "ready", skipped: undefined },
			);

			return { ok: true };
		},
		setHold: ({ key, held }) => {
			const app = get(key);

			if (!app) {
				return { ok: false };
			}

			const pending = app.latest !== null && app.latest !== app.installed;
			const status: AppStatus = held ? "held" : app.skipped ? "held" : pending ? "ready" : "fresh";
			// As the engine does: releasing a hold Upkeep put on a changed release drops the reason with it, and either
			// way a pause ends.
			put({ ...app, held, status, paused: undefined, detail: held || app.status !== "held" ? app.detail : undefined });

			return { ok: true };
		},
		setPause: ({ key, days }) => {
			const app = get(key);

			// As the engine does: a hold wins over a pause, so pausing a held app is refused.
			if (!app || (days !== null && app.held)) {
				return { ok: false };
			}

			const pending = app.latest !== null && app.latest !== app.installed;

			if (days !== null) {
				put({ ...app, status: pending ? "held" : app.status, paused: iso(NOW + days * DAY) });
			} else {
				put({ ...app, status: app.held || app.skipped ? "held" : pending ? "ready" : "fresh", paused: undefined });
			}

			return { ok: true };
		},
		endWatch: ({ key }) => {
			const app = get(key);

			if (!app) {
				return { ok: false };
			}

			put({ ...app, watch: undefined });

			return { ok: true };
		},
		setAuto: ({ key, auto }) => {
			const app = get(key);

			if (!app) {
				return { ok: false };
			}

			put({ ...app, auto });

			return { ok: true };
		},
		setPrerelease: ({ key, prerelease }) => {
			const app = get(key);

			if (!app || app.prerelease === undefined) {
				return { ok: false };
			}

			// As the engine's check would answer: on, the newest release is the next version's candidate.
			const stable = stableOf(app);

			if (prerelease) {
				stableLatest.set(key, stable);
			} else {
				stableLatest.delete(key);
			}

			const latest = prerelease ? (fixtureVersions(app, stable)[0]?.version ?? stable) : stable;
			const pending = latest !== null && latest !== app.installed;
			const status: AppStatus = app.held || app.skipped ? "held" : pending ? "ready" : "fresh";
			put({ ...app, prerelease, latest, status });

			return { ok: true };
		},
		versions: async ({ key }) => {
			const app = get(key);

			if (!app || app.prerelease === undefined) {
				return { versions: [], problem: MESSAGES.noApp(key) };
			}

			// A forge takes a moment to answer; zoxide's takes long enough to see the waiting label, and lists nothing this table installs.
			if (key === "zoxide") {
				await sleep(1500);

				return { versions: [] };
			}

			await sleep(120 / speed);

			return { versions: fixtureVersions(app, stableOf(app)) };
		},
		releaseNotes: async ({ key }) => {
			const app = get(key);
			const none = { releases: [], breaking: [], older: 0, more: false };

			if (!app) {
				return { ...none, problem: MESSAGES.noApp(key) };
			}

			// As the engine: an app with no release list has its newest release's notes as the span.
			if (app.prerelease === undefined) {
				const text = app.notes?.trim();

				return text && app.latest
					? {
							...none,
							releases: [{ version: app.latest, tag: app.latest, publishedAt: app.publishedAt ?? "", notes: text }],
						}
					: none;
			}

			await sleep(80 / speed);

			if (key !== "zen" || app.installed !== "1.24b" || app.latest !== "1.24.1b") {
				return none;
			}

			return opts.notes === "long"
				? { ...ZEN_SPAN, releases: ZEN_SPAN.releases.slice(0, 1), breaking: [], older: 2 }
				: ZEN_SPAN;
		},
		notesAdvice: async ({ key }) => {
			globalThis.upkeepOps?.push(`advice ${key}`);
			// Long enough for the waiting line to be seen; the notes are already on screen. A low speed holds it longer.
			await sleep(800 / Math.min(1, speed));

			if (!settings.notesReader || opts.reader === "fail" || !get(key)?.notes) {
				return null;
			}

			const answer = { ...ZEN_ADVICE, at: iso(Date.now()) };

			// Only Zen's notes hold lines the fixture's model flags; any other app's notes it reads and flags nothing.
			if (key !== "zen") {
				return { ...answer, read: 1, of: 1, items: [] };
			}

			if (opts.reader === "none") {
				return { ...answer, items: [] };
			}

			return answer;
		},
		modelTest: async ({ address }) => {
			await sleep(120 / speed);

			return /^https?:\/\/\S+$/.test(address)
				? { ok: true, models: ["qwen3-8b", "llama3.1-8b"] }
				: { ok: false, problem: "address" };
		},
		readerState: () => ({ keyKept: readerKey, ...fixtureWhere(settings.notesReaderAddress) }),
		setModelKey: ({ key }) => {
			const ok = key === null || /^\S+$/.test(key);

			if (ok) {
				readerKey = key !== null;
				// As the engine does: open windows and tabs read the reader again.
				meta();
			}

			return { ok, kept: readerKey };
		},
		installVersion: ({ key, tag }) => {
			const app = get(key);

			if (!app) {
				return { started: false, reason: MESSAGES.noApp(key) };
			}

			if (run.phase === "checking") {
				return { started: false, reason: MESSAGES.reasonChecking() };
			}

			if (run.phase === "installing") {
				return { started: false, reason: MESSAGES.reasonBusy() };
			}

			if (variant === "problems") {
				return { started: false, reason: MESSAGES.rateLimitSearch() };
			}

			const version = fixtureVersions(app, stableOf(app)).find((v) => v.tag === tag)?.version;

			if (!version || version === app.installed) {
				return { started: false, reason: MESSAGES.reasonNothing() };
			}

			picked.set(key, version);
			void runQueue([key]);

			return { started: true };
		},
		goBackPlan: ({ runId }) => {
			globalThis.upkeepOps?.push(`plan ${runId}`);

			return { apps: goBackItems(runId) };
		},
		goBack: async ({ runId, keys }) => {
			if (run.phase === "checking") {
				return { started: false, reason: MESSAGES.reasonChecking(), problems: [] };
			}

			if (run.phase === "installing") {
				return { started: false, reason: MESSAGES.reasonBusy(), problems: [] };
			}

			const plan = goBackItems(runId).filter((a) => keys.includes(a.key) && a.to !== null);
			const problems: Array<{ key: string; detail: string }> = [];

			for (const a of plan) {
				if (a.route === "point" && a.to) {
					// oxlint-disable-next-line no-await-in-loop -- each restore swaps one app, one after the other, as the engine's
					const r = await handlers.restore({ key: a.key, version: a.to });

					if (!r.ok) {
						problems.push({ key: a.key, detail: r.detail ?? "" });
					}
				}
			}

			const downloads = plan.filter((a) => a.route === "download");

			for (const a of downloads) {
				picked.set(a.key, a.to ?? "");
			}

			if (downloads.length > 0) {
				void runQueue(downloads.map((a) => a.key));
			}

			return { started: downloads.length > 0, problems };
		},
		setMenu: ({ key, menu }) => {
			const app = get(key);

			if (!app?.menu) {
				return { ok: false };
			}

			if (app.menu === "elsewhere") {
				return { ok: false, detail: app.menuDetail };
			}

			// Nothing is installed at a row with no version, so there is no AppImage to read the entry from.
			if (menu && app.installed === null) {
				return { ok: false, detail: MESSAGES.menuNotInstalled(app.dest ?? "") };
			}

			put({ ...app, menu: menu ? "on" : "off" });

			return { ok: true };
		},
		setSettings: (patch) => {
			// The real main process rebuilds the window for a new frame or corners; the fixture just re-dresses it.
			if (patch.corners || patch.frame) {
				const frame = patch.frame ?? settings.frame;
				const corners = patch.corners ?? settings.corners;
				chrome = { ...chrome, own: frame === "own", rounded: frame === "own" && corners === "rounded" };
				emit({ type: "chrome", chrome });
			}

			if (patch.buttons && patch.buttons !== "auto") {
				chrome = { ...chrome, side: patch.buttons, order: orderFor(patch.buttons) };
				emit({ type: "chrome", chrome });
			}

			// As the engine: a new reader address clears the model the old server listed.
			const moved =
				patch.notesReaderAddress !== undefined &&
				patch.notesReaderModel === undefined &&
				patch.notesReaderAddress.trim() !== settings.notesReaderAddress;

			settings = {
				...settings,
				...patch,
				keepBackups: Math.min(5, Math.max(1, patch.keepBackups ?? settings.keepBackups)),
			};

			if (moved) {
				settings.notesReaderModel = "";
			}

			if (patch.waitDays !== undefined || patch.waitExceptSecurity !== undefined) {
				settleRows(settings.waitDays);
			}

			// As the engine: off takes every sign down at once, on puts the kept ones back.
			if (patch.watchUpdates === false) {
				for (const a of apps) {
					if (a.watch) {
						hiddenWatch.set(a.key, a.watch);
						put({ ...a, watch: undefined });
					}
				}
			}

			if (patch.watchUpdates === true) {
				for (const [key, watch] of hiddenWatch) {
					const a = get(key);

					if (a) {
						put({ ...a, watch });
					}
				}

				hiddenWatch.clear();
			}

			meta();

			return clone(settings);
		},
		token: () => tokenState(),
		setToken: ({ token }) => {
			const t = token?.trim() ?? null;

			if (t !== null && !/^\w{20,255}$/.test(t)) {
				return { ok: false, problem: "shape", ...tokenState() };
			}

			// A token ending in "dead" stands for one GitHub answers 401.
			if (t?.endsWith("dead")) {
				return { ok: false, problem: "refused", ...tokenState() };
			}

			tokenKept = t;
			tokenFallback = null;
			meta();

			return { ok: true, ...tokenState() };
		},
		webhook: () => webhookState(),
		// As the main process: an address that is no URL is refused, and plain http only goes to a home-network host.
		setWebhook: ({ address }) => {
			const a = address?.trim() || null;

			if (a !== null) {
				let url: URL | null = null;

				try {
					url = new URL(a);
				} catch {
					// not a URL
				}

				if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
					return { ok: false, problem: "address", ...webhookState() };
				}

				if (url.protocol === "http:" && !homeHost(url.hostname)) {
					return { ok: false, problem: "plain", ...webhookState() };
				}
			}

			webhookKept = a;
			meta();

			return { ok: true, ...webhookState() };
		},
		history: ({ limit }) => clone(history.slice(0, limit)),
		runLog: ({ runId }) => clone(logs.get(runId) ?? []),
		open: ({ what, id }) => {
			globalThis.upkeepOps?.push(id === undefined ? `open ${what}` : `open ${what} ${id}`);

			return { ok: true };
		},
		self: () => clone(selfNow),
		// As the main process: the press is taken at once and the phases arrive as events.
		selfUpdate: () => {
			globalThis.upkeepOps?.push("self update");
			void (async () => {
				setSelf({ phase: "preparing", from: "0.1.0", version: "0.1.1" });
				await sleep(900 / speed);
				setSelf(
					opts.selfTestFails
						? { phase: "failed", from: "0.1.0", version: "0.1.1", why: MESSAGES.selfTestFailed("0.1.1") }
						: { phase: "ready", from: "0.1.0", version: "0.1.1" },
				);
			})();

			return { ok: true };
		},
		selfRestart: () => {
			globalThis.upkeepOps?.push("self restart");
			void (async () => {
				setSelf({ phase: "restarting", from: "0.1.0", version: "0.1.1" });
				await sleep(900 / speed);
				// The real window goes away here and the new version's comes back saying this.
				setSelf({ phase: "updated", from: "0.1.0", version: "0.1.1" });
			})();

			return { ok: true };
		},
		selfDismiss: () => {
			setSelf({ phase: "none" });

			return { ok: true };
		},
		whenDone: () => clone(whenDone),
		setWhenDone: ({ choice }) => {
			const power = choice === "suspend" || choice === "poweroff";

			if (run.phase !== "installing" || (power && !whenDone.can[choice])) {
				return { ok: false };
			}

			setWhenDone({ choice });

			return { ok: true };
		},
		cancelWhenDone: () => {
			if (!whenDone.countdown && !whenDone.cancelled) {
				return { ok: false };
			}

			clearTimeout(powerTimer);
			setWhenDone({ countdown: null, cancelled: null });

			return { ok: true };
		},
		// The fixture never quits: it records the press for the specs.
		uninstall: ({ purge }) => {
			globalThis.upkeepOps?.push(`uninstall ${purge}`);

			return { ok: true };
		},
		copy: ({ text }) => {
			globalThis.upkeepCopied = text;

			return { ok: true };
		},
		suggest: async ({ input, asset }) => {
			// An archive is opened to find its programs, so it answers slower than an AppImage.
			await sleep((/ripgrep/i.test(input) ? 1500 : 600) / speed);
			const moved = get("cursor")?.status === "missing" ? goneCursor(input.trim()) : null;

			const res = moved ? { suggestions: [moved] } : suggestFor(input, asset, (key) => apps.some((a) => a.key === key));

			for (const s of res.suggestions) {
				offered.set(s.spec.key, s);
			}

			return res;
		},
		scan: async () => {
			await sleep(1500 / speed);
			const suggestions = scanResults(opts.scan);

			for (const s of suggestions) {
				offered.set(s.spec.key, s);
			}

			return {
				suggestions,
				note: opts.scan === "limited" || opts.scan === "refused" ? SCAN_NOTES[opts.scan] : undefined,
			};
		},
		addApps: async ({ specs }) => {
			await sleep(400 / speed);
			const added: Array<string> = [];
			const problems: Array<{ key: string; detail: string }> = [];

			for (const spec of specs) {
				if (apps.some((a) => a.key === spec.key)) {
					problems.push({ key: spec.key, detail: `${spec.key} is already in the list.` });
					continue;
				}

				if (spec.key === "btop") {
					problems.push({ key: spec.key, detail: tomlWriteFailed("permission denied") });
					continue;
				}

				const from = offered.get(spec.key);
				const installed = from?.installed ?? null;
				const latest = from?.latest ?? null;

				const app: AppState = {
					...toApp({ key: spec.key, name: spec.name, kind: spec.kind, repo: spec.repo, installed, dest: spec.dest }),
					latest,
					status: installed === null || installed !== latest ? "ready" : "fresh",
					size: from?.asset?.size,
				};

				apps = [...apps, app];
				emit({ type: "app", app });
				added.push(spec.key);
			}

			return { added, problems };
		},
		appIcon: ({ key }) => {
			if (opts.icons === "none" || !get(key)) {
				return { url: null };
			}

			if (opts.iconSwap === key && !iconSwapped) {
				swapIconLater();
			}

			return { url: key === "cursor" && iconSwapped ? SWAPPED_ICON : (ICONS.get(key) ?? null) };
		},
		removeApp: ({ key }) => {
			if (run.phase === "installing") {
				return { ok: false, detail: MESSAGES.reasonBusy() };
			}

			if (!get(key)) {
				return { ok: false, detail: MESSAGES.noAppInList(key) };
			}

			apps = apps.filter((a) => a.key !== key);
			emit({ type: "removed", key });

			return { ok: true };
		},
		moveApp: ({ key, path }) => {
			const app = get(key);

			if (!app) {
				return { ok: false, detail: MESSAGES.noAppInList(key) };
			}

			put({ ...app, status: "ready", latest: "3.29.15", dest: path, detail: undefined });

			return { ok: true };
		},
		chrome: () => clone(chrome),
		browserAccess: () => clone(browser),
		setBrowserAccess: (patch) => {
			const port = patch.port;

			if (port !== undefined && !(Number.isInteger(port) && port >= 1024 && port <= 65_535)) {
				return { ...clone(browser), problem: "port" as const };
			}

			const address = patch.address?.trim();
			let origin: string | null = null;

			if (address) {
				// The fixture's twin of the main process's addressOrigin: a whole http(s) origin, no path.
				const m = /^(https?:\/\/[^/?#@\s]+)\/?$/.exec(address);

				if (!m?.[1]) {
					return { ...clone(browser), problem: "address" as const };
				}

				origin = m[1];
			}

			const next = { ...browser, ...patch, address: "address" in patch ? origin : browser.address };
			browser = next.on ? withLink(next, browserToken) : { ...next, status: "off", link: null };

			return clone(browser);
		},
		newBrowserLink: () => {
			if (!browser.on) {
				return clone(browser);
			}

			if (opts.newLink === "fail") {
				return { ...clone(browser), problem: "write" as const };
			}

			browserToken = "FIXTURE1TOKEN1FOR1SPECS1ONLY1111111111111";
			browser = withLink(browser, browserToken);

			return clone(browser);
		},
		// The browser's languages stand in for the desktop's, so a spec can set them with its locale.
		languages: () => [...(globalThis.navigator?.languages ?? [])],
		window: ({ op }) => {
			// Recorded so specs can see which window op a control sent.
			globalThis.upkeepOps?.push(op);

			// Close goes to the tray in the real window; the fixture has nowhere to go, so it only answers.
			if (op === "maximize") {
				chrome = { ...chrome, maximized: !chrome.maximized };
				emit({ type: "chrome", chrome });
			}

			return { ok: true };
		},
		unticked: () => [...(opts.unticked ?? [])],
		setUnticked: ({ keys }) => {
			globalThis.upkeepUnticked = [...keys];

			return { ok: true };
		},
		extras: () => extrasNow(),
		setExtras: (patch) => {
			const merged = { ...extras.settings, ...patch };

			// As the engine's clamp: installing is on only while the list is shown, developer caches only with Cleanup.
			const next: ExtrasSettings =
				merged.system !== "show"
					? { system: "off" }
					: merged.systemInstall
						? { system: "show", systemInstall: true }
						: { system: "show" };

			if (next.systemInstall && merged.snapshotBeforeSystem) {
				next.snapshotBeforeSystem = true;
			}

			if (merged.cleanup) {
				next.cleanup = true;
			}

			if (merged.cleanup && merged.devCaches) {
				next.devCaches = true;
			}

			const turnedOn = next.system === "show" && extras.settings.system !== "show";
			const cleanupWas = extras.settings.cleanup === true;
			extras = { ...extras, settings: next };

			if (next.cleanup !== cleanupWas || merged.devCaches !== undefined) {
				if (!next.cleanup) {
					setCleanup({ phase: "off", items: [], measuredAt: null, last: null });
				} else {
					void runMeasure();
				}
			}

			if (next.system === "off") {
				setExtras(systemFor("off", ""));
			} else if (turnedOn) {
				void runSystemCheck();
			} else {
				setExtras(extras.system);
			}

			return clone(next);
		},
		systemCheck: () => {
			sysOps.push("systemCheck");

			if (extras.settings.system !== "show" || extras.system.phase === "checking") {
				return { started: false };
			}

			void runSystemCheck();

			return { started: true };
		},
		openTool: ({ what }) => {
			sysOps.push(`openTool:${what}`);

			return { ok: true };
		},
		cleanupMeasure: () => {
			sysOps.push("cleanupMeasure");

			if (!extras.settings.cleanup || extras.cleanup.phase !== "idle") {
				return { started: false };
			}

			void runMeasure();

			return { started: true };
		},
		cleanupReview: ({ picks }) => {
			sysOps.push(`cleanupReview:${picks.map((p) => p.id).join(",")}`);
			const r = fixtureReview(extras.cleanup.items, picks);

			return r.parts === 0
				? { bytes: 0, commands: [], reason: MESSAGES.cleanNothing() }
				: { bytes: r.bytes, commands: r.commands };
		},
		cleanupRun: ({ picks, commands, typed }) => {
			sysOps.push(`cleanupRun:${picks.map((p) => p.id).join(",")}`);

			if (extras.cleanup.phase !== "idle") {
				return { started: false, reason: MESSAGES.reasonBusy() };
			}

			const r = fixtureReview(extras.cleanup.items, picks);

			if (JSON.stringify(r.commands) !== JSON.stringify(commands)) {
				return { started: false, reason: MESSAGES.cleanListChanged() };
			}

			if (r.items.includes("autoremove") && typed?.trim() !== "remove") {
				return { started: false, reason: MESSAGES.cleanTypeFirst("remove") };
			}

			void runClean(picks, r.items);

			return { started: true };
		},
		systemPlan: ({ ids }) => {
			sysOps.push(`systemPlan:${ids.join(",")}`);
			const commands = fixturePlan(extras.system, ids);

			return commands.length > 0 ? { commands } : { commands, reason: MESSAGES.systemNothing() };
		},
		extrasDismiss: ({ what, at }) => {
			sysOps.push(`extrasDismiss:${what}`);

			if (what === "system") {
				if (extras.system.install?.at !== at) {
					return { ok: false };
				}

				const { install: _done, ...rest } = extras.system;
				setExtras(rest);
			} else {
				if (extras.cleanup.last?.at !== at) {
					return { ok: false };
				}

				setCleanup({ ...extras.cleanup, last: null });
			}

			return { ok: true };
		},
		systemSnapshotAnswer: ({ go }) => {
			sysOps.push(`systemSnapshotAnswer:${go}`);

			if (!snapshotAnswer) {
				return { ok: false };
			}

			snapshotAnswer(go);

			return { ok: true };
		},
		systemInstall: ({ ids, commands }) => {
			sysOps.push(`systemInstall:${ids.join(",")}`);

			if (extras.system.phase !== "idle") {
				return { started: false, reason: MESSAGES.reasonBusy() };
			}

			setExtras({ ...extras.system, phase: "installing" });
			void runSystemInstall(ids, commands);

			return { started: true };
		},
		// The file dialogs answer at once in the fixture; the real ones are the desktop's.
		exportSetup: async () => ({ ok: true, file: "/home/you/upkeep-settings-2026-11-12.json" }),
		// The built variant's file carries a source build, so Import asks first; the default one runs no commands.
		importSetup: async ({ sure }) => {
			if (variant === "built" && !sure) {
				return {
					ok: false,
					ask: {
						apps: [
							{
								key: "llama",
								name: "llama.cpp",
								commands: [
									"source: ggml-org/llama.cpp",
									"build: cmake -B build -DGGML_CUDA=ON",
									"build: cmake --build build -j",
									"restart: systemctl --user restart llama-server",
								],
							},
						],
						plain: apps.length - 1,
						turnsOn: ["selfAuto"],
						turnsOff: ["waitUnmetered"],
					},
				};
			}

			// A file that names a notice address asks first, and keeps it once the person says Import.
			if (opts.webhook === "import") {
				const address = "https://ntfy.example.net/upkeep-home?tpl=yes";

				// The ask carries where it sends, masked past its host, as the engine's maskAddress gives it.
				if (!sure) {
					return {
						ok: false,
						ask: {
							apps: [],
							plain: apps.length,
							turnsOn: [],
							turnsOff: [],
							webhook: "https://ntfy.example.net/…",
						},
					};
				}

				webhookKept = address;
			}

			// The default file's settings have no release wait: with one set here, Import asks before taking it off.
			if (variant !== "built" && settings.waitDays > 0) {
				if (!sure) {
					return {
						ok: false,
						ask: {
							apps: [],
							plain: apps.length,
							turnsOn: [],
							turnsOff: [],
							waitDays: { from: settings.waitDays, to: 0 },
						},
					};
				}

				settings = { ...settings, waitDays: 0 };
				settleRows(0);
			}

			meta();

			return variant === "built" ? { ok: true, apps: apps.length, autoOff: 1 } : { ok: true, apps: apps.length };
		},
		pickFile: async () => {
			await sleep(200 / speed);

			return { path: PICKED };
		},
	};

	globalThis.upkeepAsTab = handlers;

	return {
		browser: opts.browser === true ? true : undefined,
		async request(name, params) {
			await sleep(0);

			if (opts.fail === name) {
				await sleep(300 / speed);
				throw new Error(`${name} timed out`);
			}

			return handlers[name](params);
		},
		onEvent(listener) {
			listeners.add(listener);

			return () => {
				listeners.delete(listener);
			};
		},
	};
}

/** What a row becomes when a re-check finishes. Finished or queued work settles; a row never goes backwards to the stale failure text. */
function resolveCheck(app: AppState): AppState {
	if (app.status === "done") {
		return { ...app, status: "fresh" };
	}

	if (app.status === "ready" && app.detail?.startsWith(lastTryFailed(""))) {
		return { ...app, detail: undefined };
	}

	if (app.status === "queued" || app.status === "working") {
		return { ...app, status: "ready", downloaded: undefined };
	}

	return app;
}

/** The log line the fixture prints when a stage begins. */
function stageLog(app: AppState, stage: Stage): string {
	switch (stage) {
		case "download":
			return `Downloading ${app.name} ${app.latest ?? ""}.`;
		case "backup":
			return `Copied ${app.installed ?? ""} to restore point.`;
		case "build":
			return "Running the build steps.";
		case "install":
			return `Installing ${app.latest ?? ""}.`;
		case "verify":
			return "Probing the new version.";
		default: {
			// Every stage has its case above; a new one fails to type-check here.
			const missing: never = stage;

			return missing;
		}
	}
}

/** Builds one history row; daysAgo counts back from the fixture's fixed clock. */
const row = (
	runId: string,
	daysAgo: number,
	key: string,
	name: string,
	from: string,
	to: string,
	ms: number,
	result: RunResult["result"] = "updated",
	detail?: string,
): HistoryRow => ({
	runId,
	at: iso(NOW - daysAgo * DAY),
	key,
	name,
	from,
	to,
	result,
	detail,
	ms,
	stages: {},
});

/** Claude Code's lines in run-3's file, as the engine reads them back: HH:MM:SS times, one key each. */
function pastLog(): Array<LogLine> {
	return [
		{ at: "08:12:03", key: "claude", text: "Updating Claude Code from 2.4.10 to 2.4.12" },
		{ at: "08:12:03", key: "claude", text: "$ claude update" },
		{ at: "08:12:24", key: "claude", text: "The update command exited 0." },
	];
}

/** The canned runs the History view shows before the person does anything. */
function pastHistory(): Array<HistoryRow> {
	return [
		{ ...row("run-3", 2, "bat", "bat", "0.26.0", "0.26.1", 2400), checked: "size" },
		row("run-3", 2, "claude", "Claude Code", "2.4.10", "2.4.12", 21_800),
		row("run-2", 6, "yazi", "Yazi", "25.5.31", "26.1.22", 5100),
		row("run-2", 6, "uv", "uv", "0.10.2", "0.10.4", 3900),
		row("run-2", 6, "ghostty", "Ghostty Terminal", "1.3.0", "1.3.1", 13_600),
		row(
			"run-1",
			9,
			"ghostty",
			"Ghostty Terminal",
			"1.3.0",
			"1.3.1",
			14_200,
			"rolled_back",
			"Would not start after the update. Restored 1.3.0.",
		),
		row("run-1", 9, "fzf", "fzf", "0.67.0", "0.68.0", 2100),
		row("run-1", 9, "starship", "Starship", "1.23.0", "1.24.0", 3300),
	];
}
