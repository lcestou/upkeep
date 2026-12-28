import type { LanguageSetting } from "./languages";

export type AppKind =
	| "appimage" // one AppImage file from a GitHub release
	| "archive" // one or more binaries inside a release tarball (gzip, xz, bzip2 or zstd) or zip
	| "file" // a single binary that is itself the release asset
	| "deb" // a .deb from a GitHub release, installed with dpkg
	| "rpm" // an .rpm from a GitHub release, installed with rpm -U
	| "source" // built from a git checkout or a clone of the release tag, with the steps in its table
	| "command" // a tool that updates itself with its own command
	| "claude-plugins" // every plugin in Claude Code's registry, through claude plugin update
	| "manual"; // tracked only; the owner runs the update

/** One table in apps.toml. Paths may start with ~/. */
export type AppSpec = {
	key: string;
	name: string;
	kind: AppKind;
	/**
	 * Where the releases are: owner/name on GitHub, or host/owner/name on GitLab (gitlab.com/group/sub/name), Codeberg
	 * or a self-hosted forge. Required for archive, file, deb and rpm unless latest is a links: page.
	 */
	repo?: string;
	/** The forge a repo on a host Upkeep does not know runs: GitLab, or Gitea and Forgejo. */
	forge?: "gitlab" | "gitea";
	/** Regular expression matched against release asset names, on an x86_64 machine. */
	asset?: string;
	/** The same pattern for an aarch64 machine. A release kind with none is not offered or checked there. */
	asset_aarch64?: string;
	/** The installed file the version probe runs. */
	dest?: string;
	/**
	 * A PNG or SVG file (`~/` allowed), or an icon name looked up in the hicolor theme, shown beside the app's name.
	 * Without it Upkeep finds the app's own icon: an AppImage's, or its menu entry's.
	 */
	icon?: string;
	/**
	 * archive: paths inside the archive; each installs into dest's directory under its base name. A * in the base name
	 * stands for a version (ipatool-*-linux-amd64), and that bin installs under dest's name; one such bin per table.
	 */
	bins?: Array<string>;
	/**
	 * archive: a folder under home the whole archive unpacks into (inside its one top folder, when it has one), for a
	 * program that needs the files around it. bins are then paths inside it, each linked from dest's directory.
	 */
	folder?: string;
	/** Arguments after dest for the version probe. Default ["--version"]. */
	version_args?: Array<string>;
	/** appimage: a metainfo or .desktop path inside the image, read instead of running a probe. */
	meta_path?: string;
	/**
	 * A release kind, false: dest is never run to ask its version, for a program that starts its window or names no version when asked.
	 * The version is the one Upkeep installed there, kept while the file is unchanged; a copy put there some other way is
	 * offered the latest, since installing it is what makes the version known.
	 */
	probe?: boolean;
	/** Install with sudo. */
	sudo?: boolean;
	/** source: shell steps run in dir (or the clone, or stage), in order. {dir}, {stage}, {tag}, {version} and {needs} are filled in. */
	build?: Array<string>;
	/** command: argv that prints the installed version. */
	check?: Array<string>;
	/**
	 * command, manual or source: where the latest version comes from: "npm:<pkg>", "npm-tags:<pkg>", "pypi:<pkg>",
	 * "crates:<crate>", "github:<owner>/<repo>", "json:<url>#<field>" (that field of the answer) or "text:<url>" (the
	 * answer's first line). An appimage, archive or file may take "json:<url>" with no field, the answer naming its
	 * download. A release kind may take "links:<https page>", whose links matching asset are its downloads; an appimage may take "zsync:<https address>",
	 * whose .zsync header names its download.
	 */
	latest?: string;
	/** command: argv that performs the update. */
	update?: Array<string>;
	/** A command app: puts {version} (and {tag}) back, e.g. ["npm", "i", "-g", "pkg@{version}"]; it makes a restore point possible. */
	restore?: Array<string>;
	/** claude-plugins: no version to show. Ready when a marketplace holds a newer version of a plugin, runs in every background run when auto is set, and has "Run now" on its row. */
	versionless?: boolean;
	/** manual: the command the owner runs. */
	run?: string;
	/** Exact process name for the running check when the path match cannot see it. */
	process?: string;
	/** argv that restarts the app, offered as Restart now once an update waits on a restart, e.g. ["systemctl", "restart", "rustdesk"] for a service. */
	restart?: Array<string>;
	/** A desktop app Upkeep may close and open again from dest to finish an update. Needs process, which names what to close. */
	relaunch?: boolean;
	/** The background run installs this app without asking. */
	auto?: boolean;
	/** A file kind with a repo: the check takes the newest release of its forge's list, pre-releases included, instead of the latest stable one. */
	prerelease?: boolean;
	/** One line shown in the row's details. */
	note?: string;
	/**
	 * An http or https address that answers when the app is healthy. Read with one GET at each check while the app is
	 * on probation after an update; two misses in a row put up a sign. Never in a catalogue table.
	 */
	health?: string;
	/** Versions never offered: a check passes over them to the newest release that is not listed. Needs bad_reason. */
	bad_versions?: Array<string>;
	/** Why bad_versions are listed, shown in the row's details whenever one is passed over. */
	bad_reason?: string;
	/** List the app as ready to install when nothing is at dest yet. Set when the owner adds an app that is not installed. */
	install_if_missing?: boolean;
	/**
	 * Settings and data under home (~/.config/<app>, ~/.<app>) copied into each restore point before an update and put
	 * back with it, so an old version never meets a config the new one migrated. Over 200 MB a path is left out.
	 */
	keep_with_restore?: Array<string>;
	// The source fields below are all optional and read only when kind is "source".
	/** An existing git checkout, updated in place to the release tag. Without it the tag is cloned into the cache, as today. */
	dir?: string;
	/** How dir moves to the release tag. "ff": fast-forward its branch. "reset": hard reset, refused when HEAD is neither inside the release tag nor on a remote branch. "detach": check the tag out detached. Default "ff". */
	move?: "ff" | "reset" | "detach";
	/** argv printing the commit the installed copy was built from. When set, the row is ready when the release tag is ahead of it on GitHub, and the pane lists the newest commits. Needs repo. */
	commit?: Array<string>;
	/** A directory the build writes into beside the live copy. {tag} and {version} are filled in. Steps see it as {stage}. */
	stage?: string;
	/** argv printing, one per line, the directories the installed copy needs at run time. Run before the build (its first line is {needs} in steps) and again after verify (what is live). Kept while a restore point names them. */
	needs?: Array<string>;
	/** Globs of build directories that may be deleted after a verified update: never what needs prints after verify, never what a kept point names. Directories only. */
	prune?: Array<string>;
	/** Paths in dir (globs allowed) saved in the restore point before the build and put back on a rollback, by rename, never by copying over a live path. A symlink is kept as a link. */
	keep?: Array<string>;
	/** Directories a running process executes from that the build rewrites. Before the build each is renamed to <path>.upkeep-live and copied back, so the running process keeps its open files. Anything it starts or imports later reads the new tree. */
	hold?: Array<string>;
	/** Command output saved in the restore point as {point}/<file>. Runs after the fetch and before the build, so {tag} is fetched. */
	record?: Array<{ file: string; run: Array<string> }>;
	/** Shell steps run in dir on a rollback, after the files are back. {point} is the restore point's directory. */
	undo?: Array<string>;
	/** Shell steps that must exit 0 after the build, before anything in serve is stopped. */
	check_built?: Array<string>;
	/** Values written into JSON config files after the build: key (top level), or array plus flag (the value after flag in that array). Symlinks are skipped. */
	config?: Array<{ file: string; key?: string; array?: string; flag?: string; value: string | number | boolean }>;
	/** Files or directories moved into place while serve is stopped. The replaced one goes into the restore point. */
	place?: Array<{ from: string; to: string }>;
	/** What must not be happening for the update to go ahead. Checked before and after pause; when "stopped", after serve stops. */
	busy?: Array<{ process?: string; run?: Array<string>; say: string; when?: "stopped" }>;
	/** Units held off for the whole update, each only when it was running. No start means stop only (a oneshot run in progress). */
	pause?: Array<Service>;
	/** Services the update stops and starts, each only when it was running. */
	serve?: Array<Serve>;
	/** Tests run after serve is back, or after the build when nothing in serve was running (url tests are then skipped). */
	test?: Array<Test>;
};

/** since: argv whose output must differ after the start from before the stop, proving a new process. */
export type Service = {
	name: string;
	active: Array<string>;
	stop: Array<string>;
	start?: Array<string>;
	since?: Array<string>;
};

/** health: polled every 2 s until it answers status (default 200) with expect in the body, within wait_s (default 120). */
export type Serve = Service & {
	start: Array<string>;
	health?: string;
	status?: number;
	expect?: string;
	wait_s?: number;
	test?: Array<Test>;
};

/** A command (run) or an HTTP POST (url plus body). Fails on a non-zero exit or status, a missing expect, or a fail_on match. required false only logs. */
export type Test = {
	name?: string;
	run?: Array<string>;
	url?: string;
	body?: string;
	expect?: string;
	fail_on?: string;
	timeout_s?: number;
	required?: boolean;
};

/**
 * What an imported file would run or turn on, shown before it is written: each app whose table carries commands,
 * with every command as one line, how many apps come in that only install their release files, and each setting or
 * extra the file turns on that is off on this machine.
 */
export type ImportAsk = {
	apps: Array<{ key: string; name: string; commands: Array<string> }>;
	plain: number;
	turnsOn: Array<ImportSwitch>;
	/** Each protection the file turns off that is on on this machine: off, it would let automatic updates run. */
	turnsOff: Array<ImportProtection>;
	/** Set when the file shortens the wait before a new release is offered (a protection); lengthening it is not asked. */
	waitDays?: { from: Settings["waitDays"]; to: Settings["waitDays"] };
	/**
	 * Where the file's notice address sends (maskAddress: scheme, host and port; user info, path, query and fragment
	 * masked), when it differs from this machine's: it would start sending the app list there.
	 */
	webhook?: string;
};

/** A setting that holds something back, which an import asks before turning off. */
export type ImportProtection = "waitUnmetered";

/** A setting or extra an import would turn on that is off here: each one acts (writes a file, installs, shows a group). */
export type ImportSwitch =
	| "notify"
	| "checkAtLogin"
	| "selfAuto"
	| "upkeepCommand"
	| "waitExceptSecurity"
	| "notesReader"
	| "system"
	| "systemInstall"
	| "cleanup"
	| "devCaches"
	| "snapshotBeforeSystem";

/** One app Upkeep proposes to add, with everything needed to add it in one press. */
export type Suggestion = {
	/** The table that would be written to apps.toml. */
	spec: AppSpec;
	/** The version found on disk, when the app is already installed. */
	installed: string | null;
	latest: string | null;
	/** The release asset the spec's pattern matches today. */
	asset: { name: string; size: number } | null;
	/** Other assets of that release that would also run on this machine, by name, for a picker. */
	alternatives: Array<string>;
	source: "repo" | "file" | "scan" | "catalogue";
	/** The file found on disk, for file and scan suggestions. */
	path?: string;
	/** "sure" when the file or the release names its source; "guess" when the repo came from a name search. */
	confidence: "sure" | "guess";
	/** One sentence on how this was worked out. */
	why: string;
	/** Why a file's source is only a guess, as one engine sentence: its scan row shows it. */
	doubt?: string;
	/** Set when the suggestion cannot be added as it stands. */
	problem?: string;
	/** The problem is where the file is, in a folder this person cannot change: naming its source would not help. */
	locked?: boolean;
	/** Other copies or tables that already keep this app up to date: engine sentences. Adding is still allowed. */
	also?: Array<string>;
	/**
	 * Set when the file is an app of the list that is not at its dest any more: that dest, as the list has it. spec is
	 * then the listed table with the file's path as dest, and moveApp corrects it; there is nothing to add.
	 */
	moved?: string;
};

export type Stage = "download" | "backup" | "build" | "install" | "verify";

export type AppStatus =
	| "checking" // no result yet
	| "fresh" // installed equals latest
	| "ready" // an update is available and can be installed here
	| "manual" // an update is available and the owner runs it
	| "held" // the owner is holding this app or skipping this version
	| "problem" // could not be checked
	| "missing" // seen installed here before, and its file is not at dest any more
	| "queued" // ticked, waiting its turn in a run
	| "working" // being installed now
	| "done" // updated in this run
	| "failed" // this run could not update it; nothing was changed or the change was undone
	| "rolled_back" // installed, would not start, previous copy restored
	| "stopped"; // the person pressed Stop now: what was changed was put back, or the detail says what is there

/** config: the point also holds the settings keep_with_restore named, and a restore puts them back. */
export type RestorePoint = { version: string; at: string; config?: boolean };

export type AppState = {
	key: string;
	name: string;
	kind: AppKind;
	repo?: string;
	installed: string | null;
	latest: string | null;
	status: AppStatus;
	/** A sentence for problem, failed and rolled_back, and for a passed row that needs a note. */
	detail?: string;
	/** After an install this session: how its downloaded file was checked. */
	checked?: DownloadCheck;
	/** What else keeps this app up to date (a Flatpak, a Snap, another table on its dest or repo), as of the last check: engine sentences. */
	also?: Array<string>;
	/** Bytes of the release asset, when known. */
	size?: number;
	/** Release notes body, plain text. */
	notes?: string;
	releaseUrl?: string;
	publishedAt?: string;
	/** The newest commits up to the release tag, newest first, at most 30 and never more than ahead. */
	commits?: Array<{ sha: string; title: string }>;
	/** How many commits the release is ahead of the installed build. */
	ahead?: number;
	/** The app has a live process right now. */
	running: boolean;
	/** Set after a run replaced a running app. */
	restartToApply: boolean;
	/** Newest first. Empty when none. */
	restorePoints: Array<RestorePoint>;
	/** False for a source build with no dir or stage, a command with no restore argv, Claude Code's plugins and a manual app. */
	canRestore: boolean;
	/** An update of it is never started as a test: only its version is read, from the file or from Upkeep's own record. */
	startUntested?: boolean;
	/** The table says how to restart it (restart or relaunch), so a waiting restart offers Restart now. */
	canRestart?: boolean;
	/** relaunch: Restart now closes the app's windows, so it asks first. */
	closes?: boolean;
	auto: boolean;
	/** Set only for an app whose releases can be listed (a file kind with a repo): whether its check follows pre-releases. */
	prerelease?: boolean;
	/**
	 * AppImage rows only: whether Upkeep keeps a menu entry for it ("on"), could ("off"), or another tool already has
	 * one for the same file ("elsewhere", with menuDetail saying which).
	 */
	menu?: "on" | "off" | "elsewhere";
	/** The engine sentence for menu: "elsewhere". */
	menuDetail?: string;
	sudo: boolean;
	versionless: boolean;
	/** manual: the command to run. */
	run?: string;
	note?: string;
	dest?: string;
	/**
	 * What the app's icon depends on (its `icon` override, `dest` and installed version), or null when there is nothing
	 * to look up; the view asks for the icon again when this changes.
	 */
	iconKey: string | null;
	/** The stages this app's install walks, with widths that sum to 100. */
	stages: Array<{ id: Stage; weight: number }>;
	/** While working: the stage in progress and its percent, 0 to 100, or null when it cannot be measured. */
	stage?: Stage;
	stagePct?: number | null;
	/**
	 * While working: when the app last wrote a log line or moved its download (ISO). The quiet line counts silence from
	 * this or from the newest log line the window holds for the app, whichever is later.
	 */
	activeAt?: string;
	/** While working: the step running now, when it started (ISO) and its own limit in ms, null when it has none. */
	step?: { at: string; limitMs: number | null };
	/**
	 * While working: what the run waits for (an engine sentence), until the waited step returns. Set when a step waits for
	 * the disk longer than a moment, and after Stop now when a step has to finish before the app is put back. Its own field, so a note the row carried from its check never reads as one.
	 */
	waiting?: string;
	/**
	 * Read while queued: the file came down ahead of the app's turn and matched the release. Cleared when the row
	 * leaves the run and when Stop is pressed; a working row may still carry it.
	 */
	downloaded?: boolean;
	/** The version a skip is set for, when status is held because of a skip. */
	skipped?: string;
	/** When the release is offered, as an ISO time, while status is held because it is younger than the wait in Settings. */
	settles?: string;
	/** The waiting update fixes a security problem; absent when it does not, or when the app is up to date. */
	security?: SecurityFix;
	/** When the person's pause ends, as an ISO time, while status is held because of it. */
	paused?: string;
	/** Set while the app is on probation and a sign is up; absent otherwise. */
	watch?: Watch;
	held: boolean;
};

/** What Upkeep saw in the days after it updated an app: crashes, a failing service, or a health address gone quiet. */
export type WatchSign = "crash" | "service" | "health";

/**
 * An app on probation with a sign up: what was seen, the versions before and after the update, when the update ended
 * (ISO), and for a crash how many since.
 */
export type Watch = { sign: WatchSign; from: string | null; to: string | null; at: string; crashes?: number };

/** One release a person may install from Install another version. */
export type VersionChoice = { tag: string; version: string; publishedAt: string; prerelease: boolean };

/**
 * One app in the plan to go back to before a run. to: the version it had just before (null when the run first installed
 * it). route: how it gets that back: point, a kept restore point; command, its restore command run for that version;
 * download, the release of tag fetched again; none, no way, and why says which (detail: the forge's answer when it
 * has one). settingsStay: its settings are left as they are now, which only a point that kept them puts back.
 */
export type GoBackItem = {
	key: string;
	name: string;
	from: string | null;
	to: string | null;
	route: "point" | "command" | "download" | "none";
	tag?: string;
	settingsStay: boolean;
	why?: "gone" | "new" | "noWay" | "notListed";
	detail?: string;
};

/** One release's notes in the span a person skips over. */
export type ReleaseNotes = { version: string; tag: string; publishedAt: string; notes: string };

/** A line of release notes that reads as a breaking change, with the version whose notes hold it. */
export type BreakingLine = { version: string; line: string };

/**
 * The notes of every release after the installed one up to the latest, newest first. older counts releases left out
 * for size; more says the forge's list ran out before the installed version, so how many older ones exist is unknown.
 */
/** One published advisory a waiting update fixes: its ID (CVE-…, GHSA-… or OSV's own) and the page that describes it. */
export type Advisory = { id: string; url: string };

/**
 * A waiting update that fixes a security problem, as its release notes, its GitHub repo's advisories or OSV.dev say.
 * ids is empty when only the release notes' words said so, with no ID to show. confirmed is true when the GitHub
 * advisories or OSV.dev named one of the IDs: only then may the update skip the release wait, since whoever publishes a
 * hijacked release writes its notes too.
 */
export type SecurityFix = { ids: Array<Advisory>; confirmed?: true };

export type NotesSpan = { releases: Array<ReleaseNotes>; breaking: Array<BreakingLine>; older: number; more: boolean };

/**
 * What a model read in an update's notes: up to three lines that may need action, each quoted word for word from the
 * notes of version, with the model's reason. read is how many releases were sent, of how many the span holds. at is
 * the ISO time the answer arrived, so an answer the engine kept still shows when it was read.
 */
export type NotesAdvice = {
	model: string;
	at: string;
	read: number;
	of: number;
	items: Array<{ version: string; quote: string; why: string }>;
};

/**
 * Where the notes reader's saved address sends notes: this computer, the home network, or outside it (host names it),
 * null with no usable address. keyKept says a key is kept.
 */
export type ReaderState = { keyKept: boolean; where: "computer" | "home" | "outside" | null; host: string };

/** Why Settings' Test found no models: a refused address (see readerAddressProblem), no answer, the key refused, another status. */
export type ModelTestProblem = "address" | "plain" | "key" | "unreachable" | "refused" | "status";

export type RunPhase = "idle" | "checking" | "installing" | "summary";

/**
 * How a downloaded file was checked: "digest" against the forge's SHA-256, "sums" against the release's checksum
 * file, "size" against the listed size alone, "none" when the release listed neither.
 */
export type DownloadCheck = "digest" | "sums" | "size" | "none";

export type RunResult = {
	key: string;
	name: string;
	from: string | null;
	to: string | null;
	/**
	 * "restored", "cleaned" and "skipped" appear only in history: the owner put a restore point back by hand, Cleanup
	 * deleted something, or Cleanup left an item alone on purpose (changed since review, no sudo, polkit said no).
	 */
	result: "updated" | "failed" | "rolled_back" | "stopped" | "restored" | "cleaned" | "skipped";
	detail?: string;
	ms: number;
	/** How the downloaded file was checked; absent for an app that downloads no release file. */
	checked?: DownloadCheck;
};

export type RunState = {
	id: string | null;
	phase: RunPhase;
	/** checking: apps checked so far and in all. installing: position in the queue and its length. */
	index: number;
	total: number;
	currentKey: string | null;
	stopping: boolean;
	/** Stop now was pressed: the current app is being put back, and stopping is set too. */
	stoppingNow?: boolean;
	results: Array<RunResult>;
	/** This run was started from a summary to try the failed apps again. */
	retry: boolean;
	/** installing and summary: the run's apps in the order they run, apps added during the run included. */
	queue?: Array<string>;
};

/**
 * The token pasted in Settings as the window may see it: its last four characters (null when none is kept), and, when
 * GitHub refused it at the last check, whether gh's sign-in stood in ("gh") or nothing did ("none").
 */
export type TokenState = { hint: string | null; refused: "gh" | "none" | null };

/** The notice address as the window may see it: masked by maskAddress, null when none is kept. */
export type WebhookState = { masked: string | null };

export type Settings = {
	keepBackups: number;
	notify: boolean;
	checkAtLogin: boolean;
	/** How often Upkeep checks on its own while it runs, in the window or the tray. */
	checkEvery: "6h" | "daily" | "ask";
	/** "own": Upkeep draws its title bar inside its header. "system": the desktop's window frame. */
	frame: "own" | "system";
	/** Which side the window buttons sit on when the frame is Upkeep's own. "auto" follows the desktop. */
	buttons: "auto" | "left" | "right";
	/** The window's corners when the frame is Upkeep's own. A rounded window is see-through outside its corners, and the desktop draws no shadow under it. */
	corners: "rounded" | "square";
	/** The window's and the tray's language. "system" follows the desktop's; a code from LANGUAGES is the person's pick. */
	language: LanguageSetting;
	/** Upkeep installs its own new version while it sits in the tray, and restarts. Off: it tells the person and waits. */
	selfAuto: boolean;
	/** An `upkeep` command in ~/.local/bin that runs this install's command line. Off: no such file from Upkeep. */
	upkeepCommand: boolean;
	/** Days a new release waits before it is offered, counted from when it was published. 0 offers it at once. */
	waitDays: 0 | 1 | 3 | 7;
	/** While waitDays is above 0, an update that fixes a security problem is offered at once instead of waiting. */
	waitExceptSecurity: boolean;
	/** Automatic installs and early downloads wait while the connection is metered or the machine is on battery. A pressed Install never waits. */
	waitUnmetered: boolean;
	/** With a notice address kept: post when updates are ready, the moment the desktop notice would come. */
	webhookReady: boolean;
	/** With a notice address kept: post each run's result when it ends. */
	webhookRun: boolean;
	/** For 3 days after an update, each check reads the app's crash reports, service state and health address. */
	watchUpdates: boolean;
	/**
	 * The window draws with the graphics card. Off, WebKit composites on the processor and holds no graphics memory.
	 * Read once at start, before the first window: a change takes effect the next time Upkeep starts.
	 */
	hardwareAcceleration: boolean;
	/** A model server reads an app's release notes when its pane opens. Off sends nothing. */
	notesReader: boolean;
	/** The model server's OpenAI-compatible address, ending in /v1 for most. Empty until the person types one. */
	notesReaderAddress: string;
	/** The model the notes reader asks, as the server names it. */
	notesReaderModel: string;
};

/**
 * Where Upkeep's own update stands. "ready" means downloaded, verified and started once as a test: only a restart is
 * left. "failed" changed nothing; "rolled-back" means the start script put the version before back.
 */
export type SelfState =
	| { phase: "none" }
	| { phase: "available"; from: string; version: string }
	| { phase: "preparing"; from: string; version: string }
	| { phase: "ready"; from: string; version: string }
	| { phase: "restarting"; from: string; version: string }
	| { phase: "failed"; from: string; version: string; why: string }
	| { phase: "rolled-back"; from: string; version: string }
	| { phase: "updated"; from: string; version: string }
	/** A package manager installed this copy (its managed-by file): Upkeep never updates or uninstalls itself. */
	| { phase: "managed"; by: string };

export type WindowButton = "close" | "minimize" | "maximize";

/** How the window is dressed right now. Answered by the main process, not the engine. */
export type WindowChrome = {
	/** True when Upkeep draws its own title bar and window buttons. */
	own: boolean;
	side: "left" | "right";
	/** The buttons to draw on that side, left to right. */
	order: Array<WindowButton>;
	maximized: boolean;
	/** True when the window was built see-through so the view can round its own corners. Never true with the desktop's frame. */
	rounded: boolean;
	/** The hardware acceleration setting as this run read it at start; the window draws that way until Upkeep starts again. */
	gpuAtStart: boolean;
};

export type Snapshot = {
	apps: Array<AppState>;
	run: RunState;
	settings: Settings;
	/** GitHub API budget after the last check; resetAt is when GitHub's hour starts over. */
	rate: { limit: number; remaining: number; resetAt?: string } | null;
	checkedAt: string | null;
	version: string;
};

export type HistoryRow = RunResult & {
	runId: string;
	at: string;
	stages: Partial<Record<Stage, number>>;
	retry?: boolean;
	/** A Cleanup row (key "cleanup:<id>"): the bytes it freed. */
	freed?: number;
};

export type LogLine = { at: string; key: string | null; text: string };

/** Opt-in areas beside the app list. Kept in extras.json, apart from state.json. */
export type ExtrasSettings = {
	/** "off": nothing runs. "show": list the system's own updates. */
	system: "off" | "show";
	/** True only while system is "show", and absent when off: the person may tick system rows and install them from Upkeep. */
	systemInstall?: boolean;
	/** True shows the Cleanup tab; absent when off. */
	cleanup?: boolean;
	/** True only while cleanup is on: the uv, bun, npm and pip download caches join Cleanup's list. */
	devCaches?: boolean;
	/** True only while systemInstall is on: a Timeshift or Snapper snapshot is taken before a System install. */
	snapshotBeforeSystem?: boolean;
};

/** History's key for the snapshot before a System install, which the engine writes and the view and CLI read. */
export const SNAPSHOT_HISTORY_KEY = "system:snapshot";

/** The snapshot tool set up on this machine: Timeshift (in rsync or btrfs mode) or Snapper (always btrfs). */
export type SnapshotSetup = { tool: "timeshift" | "snapper"; btrfs: boolean };

/** Every candidate Cleanup knows. Hugging Face's models are never one: they are hours of downloads, not a cache. */
export type CleanupId =
	| "thumbnails"
	| "trash"
	| "leftovers"
	| "restore-points"
	| "apt-cache"
	| "flatpak-gl"
	| "autoremove"
	| "uv"
	| "bun"
	| "npm"
	| "pip"
	| "tmp"
	| "journal"
	| "kernels"
	| "timeshift"
	| "browser"
	| "playwright"
	| "hand-backups"
	| "upkeep-cache";

/** One thing Cleanup can delete on its own: a folder's contents, a leftover copy, a restore point, a runtime, a cache. */
export type CleanupPart = {
	id: string;
	/** A path, a restore point's app and version, a runtime's name or the packages: data, never a sentence. */
	label: string;
	/** What deleting it frees: the bytes of files with no other hard link. */
	bytes: number;
	ticked: boolean;
	/** newer-copy: a leftover copy newer than the installed file, so it starts unticked. */
	note?: "newer-copy";
};

export type CleanupItem = {
	id: CleanupId;
	/** safe is ticked by default, unless it needs administrator; choice starts unticked; shown is measured and never deleted by Upkeep. */
	group: "safe" | "choice" | "shown";
	/** Bytes deleting it would free; null when it cannot be measured without root (packages, kernels, snapshots). */
	bytes: number | null;
	parts: Array<CleanupPart>;
	/** Runs a command as administrator. */
	root: boolean;
	undo: "regrows" | "redownload" | "none";
	/** Package removal: the person types a word before it runs. */
	typeToConfirm: boolean;
	/** Facts a shown item's sentence names: the running and newest kernel, or how many snapshots and the newest. */
	info?: { running?: string; newest?: string; count?: number };
};

/** What Cleanup should delete: an item and the parts of it that are ticked. */
export type CleanupPick = { id: CleanupId; partIds: Array<string> };

/** One picked item in a cleanup run: waiting, being deleted, or its result. detail is a MESSAGES sentence. */
export type CleanupOutcome = {
	id: CleanupId;
	status: "queued" | "working" | "done" | "skipped" | "failed";
	/** Bytes freed, measured before and after. */
	freed: number;
	detail?: string;
};

/** The last cleanup: refused before anything ran (refused set, outcomes empty), running, or finished. */
export type CleanupRun = { at: string; outcomes: Array<CleanupOutcome>; refused: string | null };

export type CleanupState = {
	phase: "off" | "measuring" | "idle" | "cleaning";
	/** In the order the tab lists them; while measuring, the ones measured so far. */
	items: Array<CleanupItem>;
	measuredAt: string | null;
	last: CleanupRun | null;
};

/** One pending update from the system's own lists. Upkeep installs one only when its id is in SystemState.installable. */
export type SystemRow = {
	/** "<source>:<package>", "flatpak:<ref>", "cinnamon:<spice type>:<uuid>", "snap:<name>" or "firmware:<fwupd device id>". */
	id: string;
	/** apt for Linux Mint's Update Manager and for apt; dnf; pacman; zypper; flatpak; cinnamon for Cinnamon's spices; snap; firmware for fwupd's devices. */
	source: "apt" | "dnf" | "pacman" | "zypper" | "flatpak" | "cinnamon" | "snap" | "firmware";
	name: string;
	type:
		| "security"
		| "package"
		| "kernel"
		| "driver"
		| "app"
		| "runtime"
		| "applet"
		| "desklet"
		| "extension"
		| "theme"
		| "snap"
		| "firmware";
	installed: string | null;
	latest: string;
	/** A Flatpak app with a process running now. */
	running: boolean;
	/**
	 * update-manager-only: a kernel or driver row, which the system's own updater installs. restart-needed: a firmware
	 * row whose new version takes effect only after a restart; Upkeep installs it and never restarts.
	 */
	note?: "update-manager-only" | "restart-needed";
};

/** One ticked row in a System install: waiting its turn, running, or its result. detail is a MESSAGES sentence. */
export type SystemOutcome = {
	id: string;
	name: string;
	from: string | null;
	to: string;
	status: "queued" | "working" | "done" | "failed";
	detail?: string;
};

/** The last System install: refused before anything ran (refused set, outcomes empty), running, or finished. */
export type SystemInstall = {
	at: string;
	/** The commands it ran or would have run, each as its literal argv. */
	commands: Array<Array<string>>;
	outcomes: Array<SystemOutcome>;
	/** Why nothing ran, as a MESSAGES sentence; null once it started. */
	refused: string | null;
	/**
	 * The snapshot before the steps: being taken, or failed and waiting for the person to go on or stop (reason is a
	 * MESSAGES sentence). Absent before it starts and once it is over.
	 */
	snapshot?: { phase: "taking" } | { phase: "asking"; reason: string };
};

export type SystemState = {
	mode: ExtrasSettings["system"];
	phase: "off" | "checking" | "idle" | "installing";
	rows: Array<SystemRow>;
	checkedAt: string | null;
	/** Codes, never sentences: the view words them. */
	problem: { code: "missing"; command: string } | { code: "failed"; command: string; detail: string } | null;
	/** The NVIDIA driver version whose Flatpak GL runtime is missing, or null. */
	glMissing: string | null;
	/** Which package list answered: Linux Mint's Update Manager, apt, dnf, pacman or zypper; null when none is installed, or on an image-based system (read-only /usr), where none is used. */
	packages: "mint" | "apt" | "dnf" | "pacman" | "zypper" | null;
	/** Ids of the rows Upkeep can install, present only while installing is switched on. Never a kernel or driver row. */
	installable?: Array<string>;
	/** The last System install since Upkeep started, if any. */
	install?: SystemInstall;
	/** The snapshot tool set up here, read at each check; absent or null when there is none. */
	snapshotSetup?: SnapshotSetup | null;
};

/** What happens when a run ends. Chosen for one run only and never saved, so a forgotten choice cannot power the PC off. */
export type WhenDone = "nothing" | "quit" | "suspend" | "poweroff";

/** The main process's when-done choice, which the window and the tray both show. */
export type WhenDoneState = {
	choice: WhenDone;
	/** Whether logind allows each power action here ("yes" or "challenge"); the choice offers only those it allows. */
	can: { suspend: boolean; poweroff: boolean };
	/** A suspend or power-off counting down: it acts at `at`, in epoch milliseconds, unless cancelled. */
	countdown: { action: "suspend" | "poweroff"; at: number } | null;
	/**
	 * Why the chosen suspend or power-off did not happen: an app that failed, a run that was stopped, a System step
	 * that failed, or logind refusing the call (`detail` holds what it said). Cleared when the next run starts.
	 */
	cancelled: {
		action: "suspend" | "poweroff";
		why: "failed" | "stopped" | "system" | "refused";
		detail?: string;
	} | null;
};

/** Browser access as kept in browser-access.json. Apart from Settings so an export never carries it and an import never turns it on. */
export type BrowserAccessSettings = {
	/** Off until the person turns it on. Turning it off forgets the token, so the next on makes a new link. */
	on: boolean;
	/** 1024 to 65535; any other value reads as 8753. */
	port: number;
	/** "local": 127.0.0.1 only. "network": 0.0.0.0, every IPv4 address this PC has. */
	listen: "local" | "network";
	/** An origin a proxy or a network name serves Upkeep at, like https://upkeep.example.com, or null. Never a path. */
	address: string | null;
};

/** Browser access as Settings shows it in the window. A browser asking gets link null and cannot change it. */
export type BrowserAccessView = BrowserAccessSettings & {
	/** starting: binding, with retries while a restarted Upkeep's old copy still holds the port. */
	status: "off" | "starting" | "listening" | "taken" | "failed";
	/** For failed: the error's code or message, as data. */
	detail?: string;
	/** The sign-in link with the token in it. Only the window sees it, and only while on. */
	link: string | null;
	/** Browsers connected now: open WebSocket connections. */
	browsers: number;
};

export type ExtrasSnapshot = { settings: ExtrasSettings; system: SystemState; cleanup: CleanupState };

export type EngineEvent =
	| { type: "app"; app: AppState }
	| { type: "run"; run: RunState }
	| { type: "log"; line: LogLine }
	| {
			type: "meta";
			rate: Snapshot["rate"];
			checkedAt: string | null;
			settings: Settings;
			/** The kept GitHub token's hint, never the token. */
			token: TokenState;
			/** The kept notice address, masked past its host, or null. */
			webhook: string | null;
	  }
	| { type: "removed"; key: string }
	/** history.jsonl gained rows: a restore, a run, a System install or a cleanup. */
	| { type: "history" }
	| { type: "chrome"; chrome: WindowChrome }
	| { type: "extras"; extras: ExtrasSnapshot }
	| { type: "self"; self: SelfState }
	| { type: "whenDone"; whenDone: WhenDoneState }
	/** Sent to the window only, never to a browser: it carries the sign-in link. */
	| { type: "browser"; browser: BrowserAccessView };

/** What the view can ask of the main process. */
export type Requests = {
	snapshot: { params: Record<string, never>; response: Snapshot };
	check: { params: { keys?: Array<string> }; response: { started: boolean } };
	/** now: a row held only because its release is still settling is installed too. */
	install: { params: { keys: Array<string>; now?: boolean }; response: { started: boolean; reason?: string } };
	stopAfterCurrent: { params: Record<string, never>; response: { stopping: boolean } };
	/** Ends the run now: the current app is put back, the rest stay ready. */
	stopNow: { params: Record<string, never>; response: { stopping: boolean } };
	dismissSummary: { params: Record<string, never>; response: { ok: boolean } };
	restore: { params: { key: string; version: string }; response: { ok: boolean; detail?: string } };
	setSkip: { params: { key: string; version: string | null }; response: { ok: boolean } };
	setHold: { params: { key: string; held: boolean }; response: { ok: boolean } };
	/** Pauses an app's updates for days, or ends its pause early with null. */
	setPause: { params: { key: string; days: number | null }; response: { ok: boolean } };
	setAuto: { params: { key: string; auto: boolean }; response: { ok: boolean } };
	/** It's fine: ends the app's probation and takes its sign down. */
	endWatch: { params: { key: string }; response: { ok: boolean } };
	/** Follows pre-releases or not, then checks the app again. */
	setPrerelease: { params: { key: string; prerelease: boolean }; response: { ok: boolean } };
	/** The newest releases of a listable app, asked only when the person opens the list. */
	versions: { params: { key: string }; response: { versions: Array<VersionChoice>; problem?: string } };
	/** The notes of every release between the installed version and the latest, asked for when the pane opens. */
	releaseNotes: { params: { key: string }; response: NotesSpan & { problem?: string } };
	/**
	 * With the notes reader on, what its model finds in the notes of the app's pending update, or null for nothing to
	 * show (off, no notes, no answer, nothing that passes the quote check). language is the window's, for the reasons.
	 * again drops the answer kept for this update and model and asks anew (Ask again).
	 */
	notesAdvice: { params: { key: string; language: string; again?: boolean }; response: NotesAdvice | null };
	/** Lists the models at address, for Settings' Test, with the kept key. */
	modelTest: {
		params: { address: string };
		response: { ok: true; models: Array<string> } | { ok: false; problem: ModelTestProblem };
	};
	/** Whether a model-server key is kept (the key never comes back), and where the saved address sends notes. */
	readerState: { params: Record<string, never>; response: ReaderState };
	/** Keeps the model server's key, or forgets it with null. Refused for empty text or text with white space in it. */
	setModelKey: { params: { key: string | null }; response: { ok: boolean; kept: boolean } };
	/** Installs the release of tag through the usual run; an older one than the latest skips the latest once it is in. */
	installVersion: { params: { key: string; tag: string }; response: { started: boolean; reason?: string } };
	/** What going back to just before a run would put back, app by app; asks the forge for releases fetched again. */
	goBackPlan: { params: { runId: string }; response: { apps: Array<GoBackItem> } };
	/**
	 * Goes back to just before a run for the ticked apps. reason: refused as a whole (a check or run under way);
	 * problems: an app whose restore or pick failed while the rest went ahead; started: the run for downloads began.
	 */
	goBack: {
		params: { runId: string; keys: Array<string> };
		response: { started: boolean; reason?: string; problems: Array<{ key: string; detail: string }> };
	};
	setMenu: { params: { key: string; menu: boolean }; response: { ok: boolean; detail?: string } };
	setSettings: { params: Partial<Settings>; response: Settings };
	/** The pasted GitHub token's last four characters and whether the last check found it refused. The token never comes back. */
	token: { params: Record<string, never>; response: TokenState };
	/** The kept notice address as Settings may show it (scheme and host, the rest masked), or null. The address never comes back. */
	webhook: { params: Record<string, never>; response: WebhookState };
	/**
	 * Keeps a notice address, or forgets it with null. Refused, and nothing changed, for text that is not an http(s)
	 * address ("address") or is http to a host off this computer and the home network ("plain").
	 */
	setWebhook: {
		params: { address: string | null };
		response: { ok: boolean; problem?: "address" | "plain" } & WebhookState;
	};
	/**
	 * Keeps a pasted GitHub token, or forgets it with null. Refused, and nothing changed, when it does not read as one
	 * ("shape") or GitHub answers it 401 ("refused").
	 */
	setToken: {
		params: { token: string | null };
		response: { ok: boolean; problem?: "shape" | "refused" } & TokenState;
	};
	history: { params: { limit: number }; response: Array<HistoryRow> };
	runLog: { params: { runId: string }; response: Array<LogLine> };
	open: {
		params: {
			what: "manifest" | "log" | "release" | "advisory" | "changelog" | "bug" | "repo" | "self-notes";
			key?: string;
			/** advisory: which of the app's security IDs to open. */
			id?: string;
		};
		/** url: in a browser, the web page the browser itself should open; the PC opens nothing. */
		response: { ok: boolean; url?: string };
	};
	copy: { params: { text: string }; response: { ok: boolean } };
	chrome: { params: Record<string, never>; response: WindowChrome };
	/** Asks for a folder and writes the settings and app list there as one file. Cancelled: ok false with no problem. */
	exportSetup: { params: Record<string, never>; response: { ok: boolean; file?: string; problem?: string } };
	/** Asks for an export file and replaces the settings and app list from it, then checks again. Refused during a run. */
	/** sure imports the file the last ask came from; without it a list that runs commands answers with ask and writes nothing. */
	importSetup: {
		params: { sure?: boolean };
		/** autoOff: how many apps the file wanted installed automatically that came in off, being new or changed here. */
		response: { ok: boolean; apps?: number; autoOff?: number; problems?: Array<string>; ask?: ImportAsk };
	};
	/** The desktop's languages, most preferred first, as the main process reads them from its environment; the tray uses the same list. */
	languages: { params: Record<string, never>; response: Array<string> };
	window: { params: { op: WindowButton }; response: { ok: boolean } };
	/**
	 * The ready apps the person unticked in the window this session, kept by the main process: a window closed to the
	 * tray is destroyed, and the one built at the next open, like the tray's Install, still honours them.
	 */
	unticked: { params: Record<string, never>; response: Array<string> };
	/** Replaces the main process's list of unticked apps; the window sends it after every change. */
	setUnticked: { params: { keys: Array<string> }; response: { ok: boolean } };
	suggest: {
		params: { input: string; asset?: string };
		response: { suggestions: Array<Suggestion>; problem?: string };
	};
	/** note: why some found files have no source, when GitHub refused to answer. */
	scan: { params: Record<string, never>; response: { suggestions: Array<Suggestion>; note?: string } };
	addApps: {
		params: { specs: Array<AppSpec> };
		response: { added: Array<string>; problems: Array<{ key: string; detail: string }> };
	};
	removeApp: { params: { key: string }; response: { ok: boolean; detail?: string } };
	/** Corrects the dest of a listed app whose file is gone from it to path, a file that names the same source. */
	moveApp: { params: { key: string; path: string }; response: { ok: boolean; detail?: string } };
	/** The app's own icon as a data URI, or null when none was found or the key is unknown. */
	appIcon: { params: { key: string }; response: { url: string | null } };
	restartApp: { params: { key: string }; response: { ok: boolean; detail?: string } };
	pickFile: { params: Record<string, never>; response: { path: string | null } };
	extras: { params: Record<string, never>; response: ExtrasSnapshot };
	/** Where Upkeep's own update stands. Changes come as self events. */
	self: { params: Record<string, never>; response: SelfState };
	/** Downloads, verifies and test-starts the offered version of Upkeep. Nothing the running one uses is changed. */
	selfUpdate: { params: Record<string, never>; response: { ok: boolean } };
	/** Swaps the tested version in and restarts Upkeep. Refused while anything is running. */
	selfRestart: { params: Record<string, never>; response: { ok: boolean } };
	/** Takes a finished self-update notice off the list. */
	selfDismiss: { params: Record<string, never>; response: { ok: boolean } };
	/** What happens when this run ends. Changes come as whenDone events. */
	whenDone: { params: Record<string, never>; response: WhenDoneState };
	/** Picks what happens when this run ends; refused outside a run, or for a power action logind does not allow. */
	setWhenDone: { params: { choice: WhenDone }; response: { ok: boolean } };
	/** Cancels a suspend or power-off counting down. */
	cancelWhenDone: { params: Record<string, never>; response: { ok: boolean } };
	/** Removes Upkeep's entries, command and install, and with purge its data too; Upkeep quits after ok. */
	uninstall: { params: { purge: boolean }; response: { ok: boolean; problem?: string } };
	setExtras: { params: Partial<ExtrasSettings>; response: ExtrasSettings };
	systemCheck: { params: Record<string, never>; response: { started: boolean } };
	openTool: { params: { what: "update-manager" }; response: { ok: boolean } };
	/** The commands a System install of these rows would run, each as its literal argv; nothing runs. */
	systemPlan: { params: { ids: Array<string> }; response: { commands: Array<Array<string>>; reason?: string } };
	/** Installs the rows, refused unless commands still equals what systemPlan answers now. Progress comes as extras events. */
	systemInstall: {
		params: { ids: Array<string>; commands: Array<Array<string>> };
		response: { started: boolean; reason?: string };
	};
	/** The person's answer when the snapshot before a System install failed: go on without it, or stop. */
	systemSnapshotAnswer: { params: { go: boolean }; response: { ok: boolean } };
	/**
	 * Done on a finished System install's or Cleanup's results: the main process forgets the result that started at
	 * at, so a window opened later, or a browser, does not show it again. Not ok while that run goes on, or when a
	 * newer result took its place.
	 */
	extrasDismiss: { params: { what: "system" | "cleanup"; at: string }; response: { ok: boolean } };
	/** Measures every candidate again; the sizes come as extras events. */
	cleanupMeasure: { params: Record<string, never>; response: { started: boolean } };
	/** What deleting these picks would free and the commands it would run, each as its literal argv; nothing runs. */
	cleanupReview: {
		params: { picks: Array<CleanupPick> };
		response: { bytes: number; commands: Array<Array<string>>; reason?: string };
	};
	/** Deletes the picks, refused unless commands still equals what cleanupReview answers now. Progress comes as extras events. */
	cleanupRun: {
		params: { picks: Array<CleanupPick>; commands: Array<Array<string>>; typed?: string };
		response: { started: boolean; reason?: string };
	};
	/** Browser access as Settings shows it. A browser gets link null. */
	browserAccess: { params: Record<string, never>; response: BrowserAccessView };
	/** Changes browser access and starts, restarts or stops the server. Refused from a browser; a port or address that does not read as one changes nothing. */
	setBrowserAccess: {
		params: Partial<BrowserAccessSettings>;
		response: BrowserAccessView & { problem?: "port" | "address" };
	};
	/** A new token: the old link stops working and every browser is signed out. Refused from a browser and while off. */
	newBrowserLink: { params: Record<string, never>; response: BrowserAccessView & { problem?: "write" } };
};

/** One answer per request, each taking that request's params: the main process's and the fixture's. */
export type RequestHandlers = {
	[K in keyof Requests]: (p: Requests[K]["params"]) => Requests[K]["response"] | Promise<Requests[K]["response"]>;
};

/** The surface the view programs against. The Electrobun bridge and the dev fixture both implement it. */
export type Bridge = {
	request<K extends keyof Requests>(name: K, params: Requests[K]["params"]): Promise<Requests[K]["response"]>;
	onEvent(listener: (event: EngineEvent) => void): () => void;
	/** True for the adapter a browser uses; the window's and the fixture's leave it out unless a spec asks. */
	browser?: boolean;
	/** In a browser: called once when the connection ends, signed out (a new link, or off) or lost (Upkeep quit or restarted, the PC slept, or the browser fell behind). */
	onClosed?(listener: (why: "signed-out" | "lost") => void): void;
};
