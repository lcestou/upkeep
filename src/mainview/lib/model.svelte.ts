import type {
	BrowserAccessView,
	AppState,
	AppStatus,
	Bridge,
	EngineEvent,
	ExtrasSettings,
	ExtrasSnapshot,
	SelfState,
	HistoryRow,
	LogLine,
	Requests,
	RunState,
	Settings,
	Snapshot,
	SystemRow,
	TokenState,
	WhenDone,
	WhenDoneState,
	WindowButton,
	WindowChrome,
} from "../../shared/types";
import { untrack } from "svelte";
import { followSetting } from "./language.svelte";
import { rangeClicks } from "./range";
import { GROUP_LABEL, stateSentence } from "./copy";
import type { GroupId } from "./copy";

export type View = "updates" | "history" | "cleanup" | "settings";

export const GROUP_ORDER: Array<GroupId> = [
	"run",
	"ready",
	"manual",
	"problem",
	"held",
	"missing",
	"checking",
	"restart",
	"fresh",
];

/**
 * Apps in a run form their own group until the summary is dismissed, so rows do not jump mid-run.
 * A row being checked again stays in the group of what it was before the check (prior). A fresh row with a watch
 * sign goes to Needs a look.
 */
export function groupOf(app: AppState, prior?: AppStatus): GroupId {
	const status = app.status === "checking" && prior ? prior : app.status;

	// An app with a sign since its update needs a look: folded away in Fresh, the sign would go unseen.
	if (status === "fresh" && app.watch) {
		return "problem";
	}

	// An update that waits on a restart keeps its own group, open above Fresh, until the app restarts.
	if (status === "fresh" && app.restartToApply) {
		return "restart";
	}

	switch (status) {
		case "manual":
		case "problem":
		case "held":
		case "missing":
		case "checking":
		case "fresh":
		case "ready":
			return status;
		default:
			return "run";
	}
}

/** A newly ready app is ticked; one that was ready before (before the check began, for a re-check) keeps the owner's choice. */
export function newlyReady(was: AppStatus | undefined, after: AppState): boolean {
	return after.status === "ready" && was !== "ready";
}

/** True when the lower-cased filter text is in the app's name or its repo; an app with no repo matches on name only. */
const matches = (app: AppState, text: string) =>
	app.name.toLowerCase().includes(text) || (app.repo ?? "").toLowerCase().includes(text);

/** The heading of the run group: "installing" while the run is going, the neutral "this run" label in any other phase. */
export function runLabel(phase: RunState["phase"]): string {
	return phase === "installing" ? GROUP_LABEL.installing : GROUP_LABEL.thisRun;
}

export type Group = { id: GroupId; label: string; apps: Array<AppState> };

/** Name order that ignores case and accents; one collator, as localeCompare with options builds a new one per call. */
const byName = new Intl.Collator(undefined, { sensitivity: "base" }).compare;

// The window keeps the newest lines only; the whole run is in its log file (Open log file). Each row's pane reads
// its own lines from these, so a quiet app's early lines last as long as 2000 do.
const LOG_CAP = 2000;

/** About how many history rows History lists (see loadHistory). */
const HISTORY_ROWS = 200;

/** How long log lines gather before the log changes: as the main process's 50 ms batching of rows. */
const LOG_BATCH_MS = 50;

export const IN_RUN: ReadonlySet<AppStatus> = new Set([
	"queued",
	"working",
	"done",
	"failed",
	"rolled_back",
	"stopped",
]);

/** An empty run state, used before the first snapshot and as the reset value; a fresh object each call so callers never share one. */
const idleRun = (): RunState => ({
	id: null,
	phase: "idle",
	index: 0,
	total: 0,
	currentKey: null,
	stopping: false,
	results: [],
	retry: false,
});

/** A log line as the window keeps it: the engine's line and its number in this window's run of lines. */
export type ShownLine = LogLine & { id: number };

/** Where a browser tab keeps the ready apps the person left unticked, for as long as the tab is open. */
const UNTICKED_KEY = "upkeep.unticked";

/** The apps this tab left unticked before it loaded again; none when storage is blocked. */
function tabUnticks(): Array<string> {
	try {
		return sessionStorage.getItem(UNTICKED_KEY)?.split("\n") ?? [];
	} catch {
		return [];
	}
}

/** Keeps this tab's unticked apps; a blocked storage only costs the memory. */
function keepTabUnticks(keys: Array<string>): void {
	try {
		sessionStorage.setItem(UNTICKED_KEY, keys.join("\n"));
	} catch {
		// Storage can be blocked; the ticks still work for this page.
	}
}

/** The view's state: the engine's snapshot, applied events and the choices the person has made in the window. It never talks to the engine except through the bridge it is given. */
export class Model {
	apps = $state<Array<AppState>>([]);
	run = $state<RunState>(idleRun());
	/** The desktop's languages from the main process, most preferred first; empty until start() has them. */
	desktopLanguages: Array<string> = [];
	settings = $state<Settings>({
		keepBackups: 1,
		notify: true,
		checkAtLogin: false,
		checkEvery: "6h",
		frame: "own",
		buttons: "auto",
		corners: "rounded",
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
		notesReader: false,
		notesReaderAddress: "",
		notesReaderModel: "",
	});
	/** How the window is dressed; null until the main process answers (a system frame then). */
	chrome = $state<WindowChrome | null>(null);
	/**
	 * True from a close or minimize until the pointer comes into the window buttons again. Either hides the window with
	 * the pointer where it was, and a hidden webview never hears it leave, so a button would open in its hover colour.
	 */
	buttonsCold = $state(false);
	rate = $state<Snapshot["rate"]>(null);
	checkedAt = $state<string | null>(null);
	/** The kept GitHub token's hint; null until Settings first asks, then kept current by meta events. */
	token = $state<TokenState | null>(null);
	/** The kept notice address, masked; undefined until Settings first asks, then kept current by meta events. */
	webhook = $state<string | null | undefined>(undefined);
	version = $state("");
	ticked = $state.raw<ReadonlySet<string>>(new Set());
	/** The app shown in the inspector; null means the inspector is closed. */
	openKey = $state<string | null>(null);
	/** Set when the owner picks a row during a run, so the inspector stops following the queue until it ends. */
	pinned = $state(false);
	/** The run was started by another tab, the tray or the schedule, or before this page loaded: an open pane stays on what the person reads. */
	#elsewhere = false;
	/** True from a click on Install or Retry until the engine answers, so a second click cannot start a second run. */
	starting = $state(false);
	// A window rebuilt for a frame or corner change is opened with #settings, so the owner stays where he was.
	view = $state<View>(globalThis.location?.hash === "#settings" ? "settings" : "updates");
	/** The run's log lines, each with a number that never repeats, so a list keyed on it draws only the lines that came and went. */
	/** Replaced whole, never changed in place: a build prints hundreds of lines a second, and a deep proxy over 2000. */
	log = $state.raw<Array<ShownLine>>([]);
	#logSeq = 0;
	/** Lines come one message each; they reach the log together every LOG_BATCH_MS, so the drawer and rows redraw once. */
	#logPending: Array<ShownLine> = [];
	#logTimer: ReturnType<typeof setTimeout> | undefined;
	history = $state<Array<HistoryRow>>([]);
	loaded = $state(false);
	/** The status each app had when a re-check began, so its row and its tick survive the check. */
	prior = $state<Record<string, AppStatus>>({});
	/** The inspector shows the add pane instead of an app. */
	adding = $state(false);
	/** Text handed to the add pane from outside it (a drop); findSeq asks the pane to find it. */
	addInput = $state("");
	findSeq = $state(0);
	/** Set when the pane should scan the computer as it opens (the empty list's first button); the pane clears it. */
	scanOnOpen = $state(false);
	/** Bumped after an add, so the list opens Fresh when an added app landed there. */
	reveal = $state(0);
	/** Said in the add pane when a drop carried no path the window can read. */
	dropProblem = $state<string | null>(null);
	/** A short line the header shows for five seconds (Removed fd.). */
	notice = $state<string | null>(null);
	/** Added {name}. at the top of an app's pane for five seconds after it was added. */
	addedNote = $state<{ key: string; text: string } | null>(null);
	/** The text in the filter field. */
	filter = $state("");
	/** The read-only System group; null until the main process answers. */
	extras = $state<ExtrasSnapshot | null>(null);
	/** Upkeep's own update; "none" until the main process says otherwise. */
	self = $state<SelfState>({ phase: "none" });
	/** Browser access as the window's Settings shows it; null until Settings asks, then kept by browser events. */
	browserAccess = $state<BrowserAccessView | null>(null);
	/** What happens when this run ends, as the main process holds it: Nothing, and no power action, until it answers. */
	whenDone = $state<WhenDoneState>({
		choice: "nothing",
		can: { suspend: false, poweroff: false },
		countdown: null,
		cancelled: null,
	});
	/** True while a check, a run, a system install or a cleanup is going: Upkeep's own update waits for it. */
	get selfBusy(): boolean {
		return (
			this.run.phase === "checking" ||
			this.run.phase === "installing" ||
			this.extras?.system.phase === "installing" ||
			this.extras?.cleanup.phase === "cleaning"
		);
	}
	/** The engine's reason when it refused a request, shown until the next request. */
	refusal = $state<string | null>(null);

	groups: Array<Group> = $derived(
		GROUP_ORDER.flatMap((id) => {
			const apps = this.#ordered(
				id,
				this.shown.filter((a) => groupOf(a, this.prior[a.key]) === id),
			);

			// An empty group is not drawn.
			return apps.length > 0 ? [{ id, label: id === "run" ? runLabel(this.run.phase) : GROUP_LABEL[id], apps }] : [];
		}),
	);
	/**
	 * The run's group lists its apps in the order they run, which the engine gives. Every other group is alphabetical
	 * by name, so an app is easy to find; History says which ones changed lately.
	 */
	#ordered(id: GroupId, apps: Array<AppState>): Array<AppState> {
		const order = this.run.queue;

		if (id !== "run" || !order) {
			return apps.toSorted((a, b) => byName(a.name, b.name));
		}

		const at = (k: string) => {
			const i = order.indexOf(k);

			return i < 0 ? order.length : i;
		};

		return apps.toSorted((a, b) => at(a.key) - at(b.key));
	}
	/** The filter as matched: trimmed and lower case; empty means no filter. */
	get #needle(): string {
		return this.filter.trim().toLowerCase();
	}
	shown: Array<AppState> = $derived(this.#needle ? this.apps.filter((a) => matches(a, this.#needle)) : this.apps);
	/** System rows the filter shows; shown only while the setting is on. */
	systemShown: Array<SystemRow> = $derived(
		this.extras?.settings.system === "show"
			? (this.extras.system.rows ?? []).filter((r) => !this.#needle || r.name.toLowerCase().includes(this.#needle))
			: [],
	);
	/** The last ticks made in Cleanup, and the measure they were made on. Kept here, so another tab does not drop them. */
	#cleanupSet = $state.raw<{ at: string | null; on: ReadonlyMap<string, boolean> }>({ at: null, on: new Map() });
	/**
	 * The person's own ticks over each Cleanup part's default. A new measure drops what they ticked, as its size may have
	 * moved, and keeps what they unticked: a cleanup measures again, and Trash left out of it must not be in the next one.
	 */
	cleanupTicks: ReadonlyMap<string, boolean> = $derived(
		this.#cleanupSet.at === (this.extras?.cleanup.measuredAt ?? null)
			? this.#cleanupSet.on
			: new Map([...this.#cleanupSet.on].filter(([, on]) => !on)),
	);
	/** System rows the person ticked. Nothing is ticked until they tick it. */
	systemTicked = $state.raw<ReadonlySet<string>>(new Set());
	/** System rows Upkeep can install now: only while the install switch is on, and only the ones the main process names. */
	systemCan: ReadonlySet<string> = $derived(
		new Set(this.extras?.settings.systemInstall === true ? (this.extras.system.installable ?? []) : []),
	);
	/** Ticked System rows the footer's Install takes; a tick on a row that left the list or became uninstallable drops. */
	systemPicked: Array<string> = $derived(
		(this.extras?.system.rows ?? [])
			.filter((r) => this.systemTicked.has(r.id) && this.systemCan.has(r.id))
			.map((r) => r.id),
	);
	/** The commands the person reads before a System install starts; null while not asking. */
	systemPlan = $state.raw<{ ids: Array<string>; commands: Array<Array<string>> } | null>(null);
	/** Why the last System plan or start was refused, until the next press. */
	systemReason = $state<string | null>(null);
	/** The start time of the System install whose results were dismissed or replaced; the group hides that one. */
	systemSeen = $state<string | null>(null);
	/** True while Install now waits for the main process's answer; the footer's Install stays disabled meanwhile. */
	confirming = $state(false);
	/** True from a confirmed System install until it ends, when the ticked apps start: the two share one run lock. */
	#appsAfterSystem = false;
	ready: Array<AppState> = $derived(this.apps.filter((a) => a.status === "ready"));
	/**
	 * Nothing to decide: no run, nothing ready, by hand or needing a look, and no check under way. A fresh app with a
	 * sign since its update needs a look, so it keeps the list on screen instead of "All apps are up to date".
	 */
	allFresh: boolean = $derived(
		this.run.phase === "idle" &&
			this.apps.length > 0 &&
			this.apps.every((a) => a.status === "held" || (a.status === "fresh" && a.watch === undefined)),
	);
	/** Ticked apps that can go into a run; during a re-check, the ones that were ready before it began still count. */
	tickedApps: Array<AppState> = $derived(
		this.apps.filter(
			(a) =>
				this.ticked.has(a.key) && (a.status === "ready" || (a.status === "checking" && this.prior[a.key] === "ready")),
		),
	);
	/** Every app queued in the current run; the ones back at ready in the summary were never started. */
	runKeys = $state.raw<ReadonlySet<string>>(new Set());
	notStarted: number = $derived(
		this.run.phase === "summary" ? this.apps.filter((a) => this.runKeys.has(a.key) && a.status === "ready").length : 0,
	);
	/** Fresh apps whose running copy predates their update. */
	restarts: Array<AppState> = $derived(
		this.apps.filter((a) => a.restartToApply && (a.status === "fresh" || a.status === "done")),
	);
	/** Ticked apps and System rows the filter hides; Install still counts them. */
	hiddenTicked: number = $derived(
		this.#needle
			? this.tickedApps.filter((a) => !matches(a, this.#needle)).length +
					this.systemPicked.filter((id) => !this.systemShown.some((r) => r.id === id)).length
			: 0,
	);

	tickedBytes: number | null = $derived.by(() => {
		const sizes = this.tickedApps.flatMap((a) => (a.size === undefined ? [] : [a.size]));

		return sizes.length === 0 ? null : sizes.reduce((s, n) => s + n, 0);
	});
	// Every app in Needs a look, so the header and that group never give two counts.
	problems: number = $derived(this.apps.filter((a) => groupOf(a) === "problem").length);
	/** The app the run is installing now; null between apps and outside a run. */
	get current(): AppState | null {
		return this.apps.find((a) => a.key === this.run.currentKey) ?? null;
	}
	/** The app whose inspector is open; null when none is, or when its key left the list. */
	get openApp(): AppState | null {
		return this.apps.find((a) => a.key === this.openKey) ?? null;
	}
	sentence: string = $derived(
		stateSentence({
			run: this.run,
			ready: this.ready.length,
			problems: this.problems,
			currentName: this.current?.name ?? null,
			notStarted: this.notStarted,
			total: this.apps.length,
		}),
	);
	// A stopped app is the person's choice, not a failure: it is never offered as Retry. Nor is one removed from the list
	// since: the engine has nothing to install for it.
	failedKeys: Array<string> = $derived(
		this.run.results
			.filter((r) => r.result !== "updated" && r.result !== "stopped" && this.apps.some((a) => a.key === r.key))
			.map((r) => r.key),
	);
	/** The apps in this run in the engine's order: list order, with apps added during the run after them. */
	queue: Array<AppState> = $derived(
		this.run.phase === "installing" || this.run.phase === "summary"
			? this.#ordered(
					"run",
					this.apps.filter((a) => IN_RUN.has(a.status)),
				)
			: [],
	);

	/** Each app's icon as last answered, with the iconKey it was asked for; a rejected request stores nothing. */
	icons = $state.raw<ReadonlyMap<string, { iconKey: string; url: string | null }>>(new Map());
	/** The iconKey asked for per app, in flight or answered, so each (key, iconKey) pair is asked once. */
	#askedIcon = new Map<string, string>();

	#bridge: Bridge | null;
	#off: (() => void) | null = null;
	#untickOff: (() => void) | null = null;
	/** The unticked list as last sent, so a burst of row events during a check sends nothing new. */
	#sentAway = "";

	/** True when the view runs in a browser served by Upkeep rather than in the window: window-only parts hide. */
	readonly inBrowser: boolean;

	/** With no bridge the model stays empty and every request resolves to nothing, which the unit tests and the empty window rely on. */
	constructor(bridge: Bridge | null = null) {
		this.#bridge = bridge;
		this.inBrowser = bridge?.browser === true;
	}

	/** Subscribes to events before asking for the snapshot so none are missed. A chrome or extras request that fails leaves them null; the snapshot request itself is allowed to reject. */
	async start(): Promise<void> {
		const bridge = this.#bridge;

		if (!bridge) {
			return;
		}

		let heard = 0;
		this.#off = bridge.onEvent((e) => {
			heard++;
			this.apply(e);
		});
		// Events that come before the list loads are written over by the snapshot, which may be older than they are.
		const before = heard;

		const [first, chrome, extras, languages, self, whenDone, away] = await Promise.all([
			bridge.request("snapshot", {}),
			this.send("chrome", {}),
			this.send("extras", {}),
			this.send("languages", {}),
			this.send("self", {}),
			this.send("whenDone", {}),
			// A browser's ticks are its own; only the window keeps the PC's list.
			this.inBrowser ? tabUnticks() : this.send("unticked", {}),
		]);

		if (self) {
			this.self = self;
		}

		if (whenDone) {
			this.whenDone = whenDone;
		}

		this.desktopLanguages = languages ?? [];
		this.chrome = chrome;

		if (extras) {
			this.extras = extras;
		}

		// The list appears in its language: the catalog loads before `loaded` turns true. When events came meanwhile, a
		// fresh snapshot holds them.
		await followSetting(first.settings.language, this.desktopLanguages);
		const snap = heard === before ? first : await bridge.request("snapshot", {});
		this.load(snap, away ?? []);
		this.#sentAway = (away ?? []).join("\n");

		this.#keepUnticks();
	}

	/**
	 * Sends the main process the ready apps the person left unticked whenever that list changes, so a window closed to
	 * the tray, which is destroyed, and the tray's Install both honour them. A row being checked counts by what it was
	 * before the check, as tickedApps does. A browser tab keeps its own list, as it reloads when Upkeep answers again
	 * after a restart or the phone's sleep, and Install would then take what the person left out.
	 */
	#keepUnticks(): void {
		this.#untickOff = $effect.root(() => {
			$effect(() => {
				const away = this.apps
					.filter((a) => a.status === "ready" || (a.status === "checking" && this.prior[a.key] === "ready"))
					.filter((a) => !this.ticked.has(a.key))
					.map((a) => a.key);

				const key = away.join("\n");

				untrack(() => {
					if (key !== this.#sentAway) {
						this.#sentAway = key;

						if (this.inBrowser) {
							keepTabUnticks(away);
						} else {
							void this.send("setUnticked", { keys: away });
						}
					}
				});
			});
		});
	}

	/** Unsubscribes from engine events. Safe to call twice. */
	stop(): void {
		this.#off?.();
		this.#off = null;
		this.#untickOff?.();
		this.#untickOff = null;
	}

	/**
	 * Replaces the whole list from a snapshot. Ticks the apps that are ready, except the ones in `away` (the person
	 * unticked them in an earlier window this session), and discards earlier ticks.
	 */
	load(snap: Snapshot, away: ReadonlyArray<string> = []): void {
		this.apps = snap.apps;
		this.run = snap.run;
		this.#elsewhere = snap.run.phase === "installing";
		this.settings = snap.settings;
		void followSetting(this.settings.language, this.desktopLanguages);
		this.rate = snap.rate;
		this.checkedAt = snap.checkedAt;
		this.version = snap.version;
		this.ticked = new Set(snap.apps.filter((a) => newlyReady(undefined, a) && !away.includes(a.key)).map((a) => a.key));

		// A window opened during a check has no row from before it: an app left unticked was ready then, so it stays unticked.
		for (const a of snap.apps) {
			if (a.status === "checking" && away.includes(a.key)) {
				this.prior[a.key] = "ready";
			}
		}

		this.loaded = true;
	}

	/** Adds the lines that came since the last batch, keeping the newest LOG_CAP. */
	#flushLog(): void {
		this.#logTimer = undefined;
		const all = [...this.log, ...this.#logPending];
		this.#logPending = [];
		this.log = all.length > LOG_CAP ? all.slice(-LOG_CAP) : all;
	}

	/**
	 * Folds one engine event into the state. An app that is being checked again keeps its last known versions and its
	 * place in the list; a working app keeps the notes and commits its progress events leave out.
	 */
	apply(e: EngineEvent): void {
		switch (e.type) {
			case "app": {
				const key = e.app.key;
				const i = this.apps.findIndex((a) => a.key === key);
				const before = i === -1 ? undefined : this.apps[i];

				// A row being checked and a working row's progress come without their notes and commits (the engine does not send
				// them again), so they keep the ones they had. A row being checked also keeps its last known versions until the
				// answer arrives.
				const kept =
					before && (e.app.status === "checking" || e.app.status === "working")
						? { ...e.app, notes: e.app.notes ?? before.notes, commits: e.app.commits ?? before.commits }
						: e.app;

				const app: AppState =
					e.app.status === "checking" && before
						? { ...kept, installed: e.app.installed ?? before.installed, latest: e.app.latest ?? before.latest }
						: kept;

				if (i === -1) {
					this.apps.push(app);
				} else {
					this.apps[i] = app;
				}

				if (e.app.status === "queued" && !this.runKeys.has(key)) {
					this.runKeys = new Set([...this.runKeys, key]);
				}

				if (e.app.status === "checking") {
					// A re-check leaves the tick alone and remembers where the row was.
					if (before && before.status !== "checking" && !(key in this.prior)) {
						this.prior[key] = before.status;
					}

					return;
				}

				const was = key in this.prior ? this.prior[key] : before?.status;
				delete this.prior[key];

				if (newlyReady(was, e.app)) {
					this.#tick(key, true);
				} else if (e.app.status !== "ready" && this.ticked.has(key)) {
					this.#tick(key, false);
				}

				return;
			}

			case "run": {
				const before = this.run.phase;

				if (e.run.phase === "idle") {
					this.runKeys = new Set();
				}

				this.run = e.run;

				if (e.run.phase === "installing") {
					if (before !== "installing") {
						this.#elsewhere = !this.starting;
					}

					if (this.openKey && !this.pinned && !this.#elsewhere && e.run.currentKey) {
						this.openKey = e.run.currentKey;
					}

					return;
				}

				this.pinned = false;
				// A run that ends with failures opens the inspector on the first one; a clean run leaves it alone, and so does one
				// started elsewhere when it is open.
				const failed = e.run.results.find((r) => r.result !== "updated" && r.result !== "stopped");

				if (before === "installing" && e.run.phase === "summary" && failed && !(this.#elsewhere && this.openKey)) {
					this.openKey = failed.key;
				}

				return;
			}

			case "log":
				this.#logPending.push({ ...e.line, id: ++this.#logSeq });

				if (this.#logTimer === undefined) {
					this.#logTimer = setTimeout(() => this.#flushLog(), LOG_BATCH_MS);
				}

				return;
			case "chrome":
				this.chrome = e.chrome;

				return;
			case "self":
				this.self = e.self;
				break;
			case "whenDone":
				this.whenDone = e.whenDone;

				return;
			case "browser":
				this.browserAccess = e.browser;

				return;
			case "extras": {
				const was = this.extras?.system.phase;
				const checked = this.extras?.system.checkedAt;
				this.extras = e.extras;

				// A System check or install from another tab or the tray made the open command sheet's list old: it closes,
				// and the next press shows the commands for the rows as they are now.
				if (e.extras.system.phase !== "idle" || e.extras.system.checkedAt !== checked) {
					this.systemPlan = null;
				}

				// A System install confirmed with apps ticked has ended: the apps run now.
				if (this.#appsAfterSystem && was === "installing" && e.extras.system.phase !== "installing") {
					this.#appsAfterSystem = false;
					void this.install();
				}

				// Cleanup switched off while its tab shows: the tab is gone, so Settings, where the switch is, shows.
				if (this.view === "cleanup" && !e.extras.settings.cleanup) {
					this.view = "settings";
				}

				return;
			}

			case "removed": {
				this.apps = this.apps.filter((a) => a.key !== e.key);

				if (this.ticked.has(e.key)) {
					this.#tick(e.key, false);
				}

				if (this.openKey === e.key) {
					this.openKey = null;
				}

				delete this.prior[e.key];
				// The engine dropped its cached icon too, so an app added back under this key is asked afresh.
				this.#askedIcon.delete(e.key);

				if (this.icons.has(e.key)) {
					const icons = new Map(this.icons);
					icons.delete(e.key);
					this.icons = icons;
				}

				return;
			}

			case "meta":
				this.rate = e.rate;
				this.checkedAt = e.checkedAt;
				this.settings = e.settings;
				this.token = e.token;
				this.webhook = e.webhook;
				void followSetting(this.settings.language, this.desktopLanguages);

				return;

			// A restore, a System install or a cleanup writes history without a run of its own: an open History follows.
			case "history":
				if (this.view === "history") {
					void this.loadHistory();
				}

				return;
		}
	}

	/** Adds or removes one key by swapping in a new set, because the ticked set is raw state and a mutation would not notify. */
	#tick(key: string, on: boolean): void {
		const next = new Set(this.ticked);

		if (on) {
			next.add(key);
		} else {
			next.delete(key);
		}

		this.ticked = next;
	}

	#span = rangeClicks();
	/**
	 * Flips the tick of a ready app. Any other status is ignored, so a row that cannot be installed never gets ticked.
	 * With `range` (a Shift-click) every ready app listed between the last one clicked and this one takes its new
	 * tick, in the order the window lists them. During a run a Shift-click joins only the app clicked.
	 */
	toggle(key: string, range = false): void {
		if (this.apps.find((a) => a.key === key)?.status !== "ready") {
			return;
		}

		// During a run a tick is a request to join it, as in a download manager; the row turns Queued.
		if (this.run.phase === "installing") {
			if (!this.run.stopping) {
				void this.#join(key);
			}

			return;
		}

		const on = !this.ticked.has(key);
		const ids = this.groups.flatMap((g) => g.apps.filter((a) => a.status === "ready").map((a) => a.key));
		const next = new Set(this.ticked);

		for (const one of this.#span(ids, key, range)) {
			if (on) {
				next.add(one);
			} else {
				next.delete(one);
			}
		}

		this.ticked = next;
	}

	/** Ready apps the filter shows; Select all, Select none and the header tick act on these. */
	shownReady: Array<AppState> = $derived(this.ready.filter((a) => this.shown.includes(a)));

	/** Ticks the ready apps the filter shows, keeping the ticks already made. */
	selectAll(): void {
		this.ticked = new Set([...this.ticked, ...this.shownReady.map((a) => a.key)]);
	}

	/** Unticks the ready apps and the System rows the filter shows; ticks on rows the filter hides stay. */
	selectNone(): void {
		const hide = new Set(this.shownReady.map((a) => a.key));
		this.ticked = new Set([...this.ticked].filter((k) => !hide.has(k)));
		const shownSystem = new Set(this.systemShown.map((r) => r.id));
		this.systemTicked = new Set([...this.systemTicked].filter((id) => !shownSystem.has(id)));
		this.systemPlan = null;
	}

	#systemSpan = rangeClicks();
	/** Sets these Cleanup parts in one new map, since a mutation of plain state would not notify. */
	tickCleanup(keys: Array<string>, on: boolean): void {
		const next = new Map(this.cleanupTicks);

		for (const k of keys) {
			next.set(k, on);
		}

		this.#cleanupSet = { at: this.extras?.cleanup.measuredAt ?? null, on: next };
	}

	/**
	 * Ticks or unticks one System row, or with `range` (a Shift-click) every installable row shown since the last one
	 * clicked. An open command sheet closes, since its commands no longer match the ticks; the next press shows new
	 * ones. Swaps in a new set, because the ticked set is raw state and a mutation would not notify.
	 */
	tickSystem(id: string, on: boolean, range = false): void {
		const ids = this.systemShown.filter((r) => this.systemCan.has(r.id)).map((r) => r.id);
		const next = new Set(this.systemTicked);

		for (const one of this.#systemSpan(ids, id, range)) {
			if (on) {
				next.add(one);
			} else {
				next.delete(one);
			}
		}

		this.systemTicked = next;
		this.systemPlan = null;
	}

	/**
	 * The footer's Install. With System rows ticked it asks the main process for their commands and shows them, and
	 * nothing runs until the person confirms; with none it starts the app run. A plan that comes back empty shows its
	 * reason and still runs the ticked apps. A plan request with no answer runs nothing and keeps every tick, so the
	 * System rows are never dropped while the apps go ahead.
	 */
	async installTicked(): Promise<void> {
		if (this.starting || this.confirming) {
			return;
		}

		this.systemReason = null;
		const ids = this.systemPicked;

		if (ids.length === 0) {
			return this.install();
		}

		// An earlier install's result or refusal makes way for this one.
		this.systemSeen = this.extras?.system.install?.at ?? null;
		const answer = await this.send("systemPlan", { ids });

		if (!answer) {
			return;
		}

		if (answer.commands.length > 0) {
			this.systemPlan = { ids, commands: answer.commands };

			return;
		}

		this.systemReason = answer.reason ?? null;

		return this.install();
	}

	/**
	 * Starts the System install of exactly what the sheet showed (the main process refuses it if the list changed),
	 * then the ticked apps once it ends. A refused System install shows its reason and the apps start at once. Only the
	 * rows in the plan lose their tick: one ticked while the sheet was open waits for the next press.
	 */
	async confirmSystem(): Promise<void> {
		const p = this.systemPlan;
		this.systemPlan = null;

		if (!p) {
			return;
		}

		// Set before asking: the install could end before its answer arrives, and its end is what starts the apps.
		this.#appsAfterSystem = true;
		// The sheet is gone, so the footer's Install would enable again; `confirming` holds it until the answer. Not
		// `starting`, which would stop the apps from starting when the install ends before its answer.
		this.confirming = true;
		const answer = await this.send("systemInstall", p);
		this.confirming = false;

		if (answer?.started) {
			const ran = new Set(p.ids);
			this.systemTicked = new Set([...this.systemTicked].filter((id) => !ran.has(id)));

			return;
		}

		this.#appsAfterSystem = false;
		this.systemReason = answer?.reason ?? null;

		return this.install();
	}

	/**
	 * Answers the ask after a failed snapshot: go installs the system updates without one, otherwise nothing of
	 * them runs and the ticked apps follow as after any System install.
	 */
	async answerSnapshot(go: boolean): Promise<void> {
		await this.send("systemSnapshotAnswer", { go });
	}

	/** Opens an app in the inspector. During a run this pins the choice so the inspector stops following the queue. */
	select(key: string): void {
		this.adding = false;
		this.openKey = key;

		if (this.run.phase === "installing") {
			this.pinned = true;
		}
	}

	/** Closes the inspector and the add pane. */
	close(): void {
		this.openKey = null;
		this.adding = false;
	}

	/** Opens the add pane and has it scan the computer at once, as the empty list's first button does. */
	openScan(): void {
		if (this.inBrowser) {
			return;
		}

		this.openAdd();
		this.scanOnOpen = true;
	}

	/** Opens the add pane. When input is given it is handed over and findSeq is bumped to make the pane look it up; with none, what was typed before stays. */
	openAdd(input?: string): void {
		// Adding an app is the window's alone: its file can land anywhere in the home folder.
		if (this.inBrowser) {
			return;
		}

		this.openKey = null;
		this.adding = true;

		if (input !== undefined) {
			this.addInput = input;
			this.findSeq++;
		}
	}

	#timers = new Map<string, ReturnType<typeof setTimeout>>();
	/** Sets a field now and clears it after ms, restarting the clock when set again. */
	flash(which: "notice" | "added", value: string, key = ""): void {
		clearTimeout(this.#timers.get(which));

		if (which === "notice") {
			this.notice = value;
		} else {
			this.addedNote = { key, text: value };
		}

		this.#timers.set(
			which,
			setTimeout(() => {
				if (which === "notice") {
					this.notice = null;
				} else {
					this.addedNote = null;
				}
			}, 5000),
		);
	}

	/** Remembers why the engine refused a request, or clears the reason when it accepted. Returns the answer unchanged. */
	async #ask<T extends { started?: boolean; reason?: string }>(p: Promise<T>): Promise<T> {
		const res = await p;
		this.refusal = res.started === false ? (res.reason ?? null) : null;

		return res;
	}

	/** Starts a run for the keys, by default the ticked apps. Does nothing with no keys or while a start is in flight; a rejected request is swallowed and the run's events tell the story. */
	async install(keys: Array<string> = this.tickedApps.map((a) => a.key)): Promise<void> {
		const bridge = this.#bridge;

		if (!bridge || keys.length === 0 || this.starting) {
			return;
		}

		this.starting = true;

		try {
			await this.#ask(bridge.request("install", { keys }));
		} catch {
			// A run that did start reports itself through events; one that did not leaves the list as it was.
		} finally {
			this.starting = false;
		}
	}

	/**
	 * Install now anyway: installs one app whose release is still settling, the wait in Settings set aside for it. Starts
	 * a run, or joins the one under way, as a tick would.
	 */
	async installNow(key: string): Promise<void> {
		const bridge = this.#bridge;

		if (!bridge || this.starting) {
			return;
		}

		this.starting = true;

		try {
			await this.#ask(bridge.request("install", { keys: [key], now: true }));
		} catch {
			// The row stays as it was; the refusal, if any, is shown by #ask.
		} finally {
			this.starting = false;
		}
	}

	/** Asks for one app to join the run under way. Not held by `starting`, so a second quick tick is never dropped. */
	async #join(key: string): Promise<void> {
		const bridge = this.#bridge;

		if (!bridge) {
			return;
		}

		try {
			await this.#ask(bridge.request("install", { keys: [key] }));
		} catch {
			// The row stays Ready; the refusal, if any, is shown by #ask.
		}
	}

	/** Starts a run for the apps that did not update last time. */
	retry(): Promise<void> {
		return this.install(this.failedKeys);
	}

	/** Asks for a check, and the system list as well when that group is on. A refused check leaves the last refusal showing. */
	async check(): Promise<void> {
		// The system list checks beside the apps; nothing waits on it.
		if (this.extras?.settings.system === "show") {
			void this.send("systemCheck", {});
		}

		// A check that did not start (a run or a check already going) leaves what the last refusal said.
		if ((await this.send("check", {}))?.started) {
			this.refusal = null;
		}
	}

	/**
	 * Turning the group on shows it at once in its checking state; turning it off removes it. Switching installing
	 * on or off keeps the list as it is: which rows can be installed comes from the main process's event.
	 */
	async setExtras(patch: Partial<ExtrasSettings>): Promise<void> {
		const settings = await this.send("setExtras", patch);

		if (!settings) {
			return;
		}

		if (this.extras && patch.system === undefined) {
			this.extras = { ...this.extras, settings };

			return;
		}

		const system = this.extras?.system;
		const on = settings.system === "show";
		this.extras = {
			settings,
			cleanup: this.extras?.cleanup ?? { phase: "off", items: [], measuredAt: null, last: null },
			system: {
				mode: settings.system,
				phase: on ? (system?.phase === "idle" && system.mode === "show" ? "idle" : "checking") : "off",
				rows: on ? (system?.rows ?? []) : [],
				checkedAt: on ? (system?.checkedAt ?? null) : null,
				problem: on ? (system?.problem ?? null) : null,
				glMissing: on ? (system?.glMissing ?? null) : null,
				packages: on ? (system?.packages ?? null) : null,
			},
		};
	}

	/** Ends the run now: the engine cuts or waits out the current step and puts the app back. */
	async stopNow(): Promise<void> {
		await this.send("stopNow", {});
	}

	/** Picks what happens when this run ends; the main process's whenDone event brings the change back. */
	async setWhenDone(choice: WhenDone): Promise<void> {
		await this.send("setWhenDone", { choice });
	}

	/** Cancels a suspend or power-off counting down, or takes away the note on why one did not happen. */
	async cancelWhenDone(): Promise<void> {
		await this.send("cancelWhenDone", {});
	}

	/** Asks the engine to stop after the app now running; nothing waits on the answer. */
	async stopAfterCurrent(): Promise<void> {
		await this.send("stopAfterCurrent", {});
	}

	/**
	 * Done on the System install's results: hidden at once, and forgotten by the main process so a window opened
	 * later does not show them again (closing the window throws this page away, systemSeen with it).
	 */
	dismissSystem(): void {
		const at = this.extras?.system.install?.at;
		this.systemSeen = at ?? null;

		if (at) {
			void this.send("extrasDismiss", { what: "system", at });
		}
	}

	/** Done on Cleanup's results, kept by the main process as dismissSystem keeps the System install's. */
	dismissCleanup(at: string): void {
		void this.send("extrasDismiss", { what: "cleanup", at });
	}

	/** Clears the run summary on the engine's side, and the System install's results with it: one Done for the run. */
	async dismiss(): Promise<void> {
		this.dismissSystem();

		// A note on why the PC was not suspended or shut down belongs to this summary and goes with it.
		if (this.whenDone.cancelled && !this.whenDone.countdown) {
			void this.cancelWhenDone();
		}

		await this.send("dismissSummary", {});
	}

	/**
	 * Loads the newest 200 history rows, whole runs only: one more row is asked for, and the run it belongs to is left
	 * out, as its count would be short. A run longer than that is shown as far as it goes. A failed request leaves the
	 * rows already shown.
	 */
	async loadHistory(): Promise<void> {
		const rows = await this.send("history", { limit: HISTORY_ROWS + 1 });

		if (rows) {
			const cut = rows[HISTORY_ROWS]?.runId;
			const whole = cut === undefined ? rows : rows.filter((r) => r.runId !== cut);
			this.history = whole.length > 0 ? whole : rows;
		}
	}

	/**
	 * The app's icon to show: the last answer while a changed iconKey is being asked, so the picture does not blink,
	 * and none once iconKey is null (nothing left to look up, such as after the app's file is gone).
	 */
	iconOf(app: AppState): string | null {
		return app.iconKey === null ? null : (this.icons.get(app.key)?.url ?? null);
	}

	/**
	 * Asks the engine for the app's icon once per (key, iconKey), never when iconKey is null. An answer for an iconKey
	 * that has changed since is dropped; a rejected request stores nothing and is asked again when the pane next asks.
	 */
	async askIcon(app: AppState): Promise<void> {
		const { key, iconKey } = app;

		if (iconKey === null || this.#askedIcon.get(key) === iconKey) {
			return;
		}

		this.#askedIcon.set(key, iconKey);
		const answer = await this.send("appIcon", { key });

		if (this.#askedIcon.get(key) !== iconKey) {
			return;
		}

		if (!answer) {
			this.#askedIcon.delete(key);

			return;
		}

		this.icons = new Map(this.icons).set(key, { iconKey, url: answer.url });
	}

	/** Sends a title-bar op, from a button or a shortcut. Close and minimize mark the buttons cold (see buttonsCold). */
	windowOp(op: WindowButton): void {
		if (op !== "maximize") {
			this.buttonsCold = true;
		}

		void this.send("window", { op });
	}

	/**
	 * A request whose failure the view does not report: a rejection (a timeout, a lost window) resolves to null,
	 * and the row catches up through the engine's events.
	 */
	async send<K extends keyof Requests>(
		name: K,
		params: Requests[K]["params"],
	): Promise<Requests[K]["response"] | null> {
		try {
			return await this.request(name, params);
		} catch {
			return null;
		}
	}

	request: Bridge["request"] = (name, params) => {
		const bridge = this.#bridge;

		if (!bridge) {
			return Promise.reject(new Error("No bridge."));
		}

		return bridge.request(name, params);
	};
}
