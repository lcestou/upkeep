import { MESSAGES } from "../shared/messages";
import type { ExtrasSettings, RequestHandlers, Requests, Settings } from "../shared/types";
import type { Desktop } from "./requests";

/**
 * Where each request may come from. "browser": a browser gets the window's answer. "changed": a browser gets a
 * different one (no link, no window frame, only some settings). "pc": refused from a browser, because it changes how
 * Upkeep itself runs on the PC or acts on the PC's desktop. A new request does not type-check until it is placed here.
 */
export const REQUEST_PLACE = {
	snapshot: "browser",
	check: "browser",
	install: "browser",
	stopAfterCurrent: "browser",
	stopNow: "browser",
	dismissSummary: "browser",
	restore: "browser",
	setSkip: "browser",
	setHold: "browser",
	setPause: "browser",
	setAuto: "browser",
	endWatch: "browser",
	setPrerelease: "browser",
	versions: "browser",
	releaseNotes: "browser",
	notesAdvice: "browser",
	modelTest: "browser",
	readerState: "browser",
	setModelKey: "browser",
	installVersion: "browser",
	goBackPlan: "browser",
	goBack: "browser",
	token: "browser",
	webhook: "browser",
	setWebhook: "browser",
	setToken: "browser",
	history: "browser",
	runLog: "browser",
	languages: "browser",
	suggest: "browser",
	scan: "browser",
	removeApp: "browser",
	appIcon: "browser",
	restartApp: "browser",
	extras: "browser",
	self: "browser",
	selfDismiss: "browser",
	whenDone: "browser",
	setWhenDone: "browser",
	cancelWhenDone: "browser",
	systemCheck: "browser",
	systemPlan: "browser",
	systemInstall: "browser",
	systemSnapshotAnswer: "browser",
	extrasDismiss: "browser",
	cleanupMeasure: "browser",
	cleanupReview: "browser",
	cleanupRun: "browser",
	open: "changed",
	chrome: "changed",
	setSettings: "changed",
	setExtras: "changed",
	browserAccess: "changed",
	window: "pc",
	unticked: "pc",
	setUnticked: "pc",
	pickFile: "pc",
	exportSetup: "pc",
	importSetup: "pc",
	uninstall: "pc",
	openTool: "pc",
	selfUpdate: "pc",
	selfRestart: "pc",
	setBrowserAccess: "pc",
	newBrowserLink: "pc",
	copy: "pc",
	// An added app's file can land anywhere in the home folder (autostart, a shell's rc file) and run at the next
	// login; a menu entry is written on the PC too. Both need the person at the PC.
	addApps: "pc",
	moveApp: "pc",
	setMenu: "pc",
} as const satisfies Record<keyof Requests, "browser" | "changed" | "pc">;

/**
 * The settings a browser may change. "pc" ones (start at login, the upkeep command, the frame, self-update) change how
 * Upkeep runs on the PC, so a browser's setSettings drops them. A new setting does not type-check until it is placed.
 */
export const SETTING_PLACE = {
	keepBackups: "browser",
	notify: "browser",
	checkEvery: "browser",
	language: "browser",
	waitDays: "browser",
	waitExceptSecurity: "browser",
	waitUnmetered: "browser",
	webhookReady: "browser",
	webhookRun: "browser",
	watchUpdates: "browser",
	notesReader: "browser",
	notesReaderAddress: "browser",
	notesReaderModel: "browser",
	checkAtLogin: "pc",
	frame: "pc",
	buttons: "pc",
	corners: "pc",
	selfAuto: "pc",
	upkeepCommand: "pc",
	hardwareAcceleration: "pc",
} as const satisfies Record<keyof Settings, "browser" | "pc">;

/** The extras a browser may change: never the switches that let Upkeep run root steps, which only the window turns on. */
export const EXTRAS_PLACE = {
	system: "browser",
	cleanup: "browser",
	devCaches: "browser",
	systemInstall: "pc",
	snapshotBeforeSystem: "pc",
} as const satisfies Record<keyof ExtrasSettings, "browser" | "pc">;

/** The keys of patch that place calls "browser"; a key place does not know (a hand-made request) is dropped too. */
function browserPart<T extends object>(
	patch: Partial<T>,
	place: { readonly [K in keyof T]: "browser" | "pc" },
): Partial<T> {
	const out: Partial<T> = {};

	// Walking place's keys leaves out a stray the patch carries.
	for (const key in place) {
		if (place[key] === "browser" && Object.hasOwn(patch, key)) {
			out[key] = patch[key];
		}
	}

	return out;
}

/**
 * The requests a browser may make: the window's answers, minus what changes how Upkeep runs on the PC or adds to it
 * (REQUEST_PLACE). No dialog opens on the PC's desktop, no file opens there and nothing is copied to its clipboard;
 * web links come back to the browser as `url` to open itself. The update work still acts on the PC: installs,
 * restores, restarting an app's service, System and Cleanup runs, and When done's suspend and shut down. Settings
 * that rebuild the window or write login entries are dropped (SETTING_PLACE). Call once per connection: each set
 * keeps its own import ask and its own last opened link.
 */
export function browserRequests(make: (desktop: Desktop) => RequestHandlers, osRelease: () => string): RequestHandlers {
	let opened: string | null = null;

	const desktop: Desktop = {
		openPath: () => false,
		openExternal: (url) => {
			opened = url;

			return true;
		},
		clipboardWriteText: () => {},
		pickFile: async () => [],
		pickFolder: async () => [],
		spawnDetached: () => {
			throw new Error("not from a browser");
		},
		osRelease,
	};

	const base = make(desktop);
	/** Browser access as the browser may see it: never the link. */
	const withoutLink = async () => ({ ...(await base.browserAccess({})), link: null });

	return {
		...base,
		open: async (p) => {
			opened = null;
			const r = await base.open(p);

			return opened ? { ok: r.ok, url: opened } : { ok: false };
		},
		chrome: async () => ({ ...(await base.chrome({})), own: false, rounded: false, order: [] }),
		setSettings: (patch) => base.setSettings(browserPart(patch, SETTING_PLACE)),
		setExtras: (patch) => base.setExtras(browserPart(patch, EXTRAS_PLACE)),
		browserAccess: withoutLink,
		window: () => ({ ok: false }),
		// A browser keeps its own ticks; the PC window's list is neither shown to it nor changed by it.
		unticked: () => [],
		setUnticked: () => ({ ok: false }),
		pickFile: () => ({ path: null }),
		exportSetup: () => ({ ok: false }),
		importSetup: () => ({ ok: false }),
		openTool: () => ({ ok: false }),
		copy: () => ({ ok: false }),
		selfUpdate: () => ({ ok: false }),
		selfRestart: () => ({ ok: false }),
		uninstall: () => ({ ok: false, problem: MESSAGES.uninstallFromWindow() }),
		addApps: ({ specs }) => ({
			added: [],
			problems: specs.map((s) => ({ key: s.key, detail: MESSAGES.onlyInWindow() })),
		}),
		moveApp: () => ({ ok: false, detail: MESSAGES.onlyInWindow() }),
		setMenu: () => ({ ok: false, detail: MESSAGES.onlyInWindow() }),
		setBrowserAccess: withoutLink,
		newBrowserLink: withoutLink,
	};
}
