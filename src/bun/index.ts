import { existsSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import Electrobun, { BrowserWindow, Screen, Tray, Utils } from "electrobun/main";
import pkg from "../../package.json";
import { createEngine } from "../engine/engine";
import { createExtras } from "../engine/extras/extras";
import { ensureManifest, loadManifest } from "../engine/manifest";
import { realDeps } from "../engine/real";
import { createNoticeSender } from "../engine/webhook";
import { loadState, updateState } from "../engine/store";
import type { BrowserAccessView, EngineEvent, RunPhase, WindowButton, WindowChrome } from "../shared/types";
import { syncAutostart, syncMenuExec } from "./autostart";
import { syncCommand } from "./command";
import { kdeButtonLayout, parseButtonLayout, windowChrome } from "./chrome";
import type { SystemLayout } from "./chrome";
import { createCoalescer } from "./coalesce";
import { applyAcceleration } from "./compositing";
import { cEnv, dropStrayIcuData, setCEnv, unsetCEnv } from "./icu";
import { kwinButtons, onPlasma, onXfce, panelWatch } from "./panel";
import { createRaiser, openX11 } from "./raise";
import { resolveLanguage, systemLanguages } from "../shared/languages";
import type { LanguageCode } from "../shared/languages";
import { isDevBuild, playDevScript } from "./dev-script";
import { mayCheck, startSchedule } from "./schedule";
import { checkAndRetry, checkAtStart } from "./start-check";
import { claimInstance, releaseInstance } from "./instance";
import { managedBy } from "./managed";
import { selfPorts } from "./self-electrobun";
import { countApps, ownHash } from "./self-starttest";
import type { TrayLike } from "./sni";
import { startSni } from "./sni";
import { entryArgv, SELF_FILES } from "./self-shim";
import { desktopShortcuts, uninstallUpkeep } from "./uninstall";
import { CATALOGUE_URL } from "./about";
import { MESSAGES } from "../shared/messages";
import { createSelf, startTestAnswer } from "./self-update";
import type { Self } from "./self-update";
import { upkeepRequests } from "./requests";
import type { WindowHooks } from "./requests";
import { defineUpkeepRpc, osRelease } from "./rpc";
import { DEFAULT_BROWSER_ACCESS, networkFacts } from "./web-access";
import { browserRequests } from "./web-handlers";
import { createBrowserAccess } from "./web-server";
import type { BrowserAccess } from "./web-server";
import { createWhenDone, WHEN_DONE } from "./when-done";
import { loadWindowFrame, saveWindowFrame } from "./window-size";
import { startFollow } from "./follow";
import { refuse, trayAction } from "./framework-event";
import { logError, logLine } from "./log";
import {
	afterEvent,
	createSettleWatch,
	noticeBody,
	readyFingerprint,
	readyNames,
	readyNotice,
	selfNotice,
	trayIcon,
	trayMenu,
	trayTitle,
	runNotices,
	webhookBody,
} from "./tray-model";

// Before any window opens: the launcher's ICU_DATA blanks the window where ICU keeps its data in a file (openSUSE).
dropStrayIcuData();

const VERSION = pkg.version;

// Started at login: no window, check, install what is marked automatic, stay in the tray.
// An environment variable, because the framework's launcher drops command-line arguments on Linux.
const background = process.env.UPKEEP_BACKGROUND === "1";

// A start test: the running version started this build from its staging folder, with copies of the person's files,
// to see that it comes up before anything is swapped. It answers in this file and leaves; it owns no socket and no
// tray, runs no check and touches nothing real.
const selftest = process.env.UPKEEP_SELFTEST ?? "";

const deps = {
	...realDeps(
		process.env,
		join(import.meta.dir, "../manifest/apps.toml"),
		join(import.meta.dir, "../catalogue"),
		CATALOGUE_URL,
	),
	version: VERSION,
};

/**
 * The settings as state.json holds them now, as the engine's snapshot reads them, without the snapshot's clone of
 * every row: a window drag asks at each resize event.
 */
const settingsNow = () => loadState(deps.paths).settings;

// Before the first window, which is when WebKit reads them: off, the window draws on the processor and leaves the
// graphics card's memory to other apps. The setting is read once; a change shows from the next start.
const gpuAtStart = applyAcceleration(() => loadState(deps.paths).settings.hardwareAcceleration, {
	get: cEnv,
	set: setCEnv,
	unset: unsetCEnv,
});

let win: BrowserWindow | null = null;
let quitting = false;

// Set when the quit handler gave the instance socket away, so a quit that then did not happen takes it back.
let socketFreed = false;

let rebuilding = false;

// The ready apps the person unticked in the window, kept here because a window closed to the tray is destroyed with
// its ticks. The next window starts from this list, and the tray's Install leaves these out.
let unticked: ReadonlySet<string> = new Set();
let builtFrame = "";
const sizeFile = join(deps.paths.state, "window.json");
let sizeTimer: ReturnType<typeof setTimeout> | null = null;

const raise = createRaiser(openX11());

/** Raises the window as a pager would, trying every 50 ms while a window just shown is not yet managed. */
function raiseSoon(tries: number): void {
	if (!raise(process.pid) && tries > 1) {
		setTimeout(() => raiseSoon(tries - 1), 50);
	}
}

/**
 * Writes the window's size and place unless it is maximised; one still waiting on the debounce is written now. Run on
 * every close too, not only after a move event: a window manager that sends none still gets its place kept.
 */
function saveSize(): void {
	if (sizeTimer) {
		clearTimeout(sizeTimer);
		sizeTimer = null;
	}

	// An exception in a timer ends the process, mid-run included; a size is not worth that.
	try {
		if (win && !win.isMaximized()) {
			saveWindowFrame(sizeFile, win.getFrame());
		}
	} catch {
		// disk full or read-only: keep the old size
	}
}

/** Restarts the half-second wait before the frame is written. */
function saveSoon(): void {
	if (sizeTimer) {
		clearTimeout(sizeTimer);
	}

	sizeTimer = setTimeout(saveSize, 500);
}

/** `tab` opens the view on that tab: a window rebuilt from Settings comes back on Settings. */
function openWindow(tab = ""): void {
	if (win) {
		win.show();
		win.activate();
		raiseSoon(10);

		return;
	}

	const now = chrome();
	builtFrame = frameKey(now);
	rpc = makeRpc();
	win = new BrowserWindow({
		title: "Upkeep",
		url: `views://mainview/index.html${tab ? `#${tab}` : ""}`,
		rpc,
		// "hiddenInset" drops the desktop's title bar and keeps the resize edges; the view then draws the bar itself.
		titleBarStyle: now.own ? "hiddenInset" : "default",
		// Rounded corners need a see-through window: the view paints everything but the four corner cut-offs.
		transparent: now.rounded,
		// The last size and place, on a display connected now; with no place the framework centres the window itself.
		frame: loadWindowFrame(
			sizeFile,
			Screen.getAllDisplays().map((d) => d.workArea),
		),
	});
	// A window made fresh (the first open after a start at login) meets the same focus guard, and takes longer to map.
	raiseSoon(20);
	// A drag fires many resize and move events; the frame is written once it has been still for half a second.
	win.on("resize", () => {
		tellChrome();
		saveSoon();
	});
	win.on("move", saveSoon);
	// The framework destroys the window unless a handler refuses. With a tray it is let go (closeToTray's reason);
	// without one, close quits, or during a run or a System install the window is kept, as nothing else can show it.
	win.on("will-close", (event) => {
		if (quitting || rebuilding) {
			return;
		}

		if (!tray.visible && !installing()) {
			quit();

			return;
		}

		if (!tray.visible) {
			refuse(event);

			return;
		}

		saveSize();

		win = null;
		leftForTray();
	});
}

/**
 * Closes the window to the tray. The window and its web view go, not only hide: the page holds about 115 MB, and Upkeep
 * spends most of the day in the tray. The next open builds a fresh window, as the first open after a start at login
 * does, so a scroll position or an open pane does not survive a close.
 */
function closeToTray(): void {
	saveSize();

	const old = win;
	win = null;
	rebuilding = true;

	try {
		old?.close();
	} finally {
		rebuilding = false;
	}

	leftForTray();
}

/** With the window out of the way, an update of Upkeep the person asked to be automatic may go ahead. */
function leftForTray(): void {
	void self?.auto();
}

/**
 * The desktop's own button layout, read once: the built-in frame puts its buttons where the owner expects them. Plasma
 * keeps its own in kwinrc; a GNOME schema installed beside it would only give GNOME's default there.
 */
function readSystemLayout(): SystemLayout {
	if (onPlasma(process.env)) {
		return parseButtonLayout(kdeButtonLayout(...kwinButtons()));
	}

	for (const schema of ["org.cinnamon.desktop.wm.preferences", "org.gnome.desktop.wm.preferences"]) {
		try {
			// A hung settings service must not stop the window and the tray from ever showing.
			const out = Bun.spawnSync(["gsettings", "get", schema, "button-layout"], {
				timeout: 2000,
				stdin: "ignore",
				stderr: "ignore",
			});

			if (out.exitCode === 0 && out.stdout.toString().includes(":")) {
				return parseButtonLayout(out.stdout.toString());
			}

			// Killed at the limit: the same service answers the next schema, so asking again would double the wait.
			if (out.exitCode === null) {
				break;
			}
		} catch {
			// No gsettings on this desktop: fall through to the default.
		}
	}

	return parseButtonLayout("");
}

const systemLayout = readSystemLayout();

/** The frame state the view should draw now: the settings, the desktop layout and whether the window is maximised. */
function chrome(): WindowChrome {
	return windowChrome(settingsNow(), systemLayout, win?.isMaximized() ?? false, gpuAtStart);
}

let toldChrome = "";

/** Tells the view when the frame, the button side or the maximised state changed. */
function tellChrome(): void {
	const now = chrome();
	const key = JSON.stringify(now);

	if (key === toldChrome) {
		return;
	}

	toldChrome = key;

	if (win) {
		rpc.send.event({ type: "chrome", chrome: now });
	}
}

/** What a window is built with and cannot change afterwards. */
function frameKey(c: WindowChrome): string {
	return `${c.own}/${c.rounded}`;
}

/** The frame and the corners are fixed when a window is created, so a change of either closes the window and opens a new one. */
function followFrameSetting(): void {
	if (win && frameKey(chrome()) !== builtFrame) {
		// The rebuilt window opens from the saved frame, so a move still waiting on the debounce is written first.
		saveSize();
		const old = win;
		win = null;
		rebuilding = true;

		try {
			old.close();
		} finally {
			rebuilding = false;
		}

		openWindow("settings");
	}

	tellChrome();
}

/** Runs a title-bar button the view drew. Does nothing before a window exists; close goes to the tray rather than ending the app. */
function windowOp(op: WindowButton): void {
	if (!win) {
		return;
	}

	if (op === "minimize") {
		win.minimize();
	} else if (op === "maximize") {
		if (win.isMaximized()) {
			win.unmaximize();
		} else {
			win.maximize();
		}

		tellChrome();
	} else if (!tray.visible && !installing()) {
		quit();
	}
	// Close goes to the tray, exactly as the desktop's own close button does.
	else if (tray.visible) {
		closeToTray();
	}
}

/**
 * True while an app install, a restore or a System install runs. A System install's root apt run must not be cut off by
 * a quit, nor a restore between two versions, so the window's close and the tray's Quit wait for all three.
 */
function installing(): boolean {
	return engine.phase() === "installing" || engine.restoring() !== null || extras.installing();
}

/** Starts argv with nothing attached and never waits on it. */
function detach(argv: Array<string>): void {
	Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
}

/** Ends the app for real: marks the close as wanted and frees the socket first so a new launch can start. */
function quit(): void {
	quitting = true;
	releaseInstance(deps.paths.socket);
	Utils.quit();
}

if (!selftest && (await claimInstance(deps.paths.socket, openWindow)) === "secondary") {
	// Another Upkeep is running and has been asked to show its window. The framework's process.exit starts a
	// graceful quit and returns; the promise never settles, so no second engine, tray or window is built.
	await new Promise<never>(() => {
		process.exit(0);
	});
}

// SIGTERM at logout and the framework's own quit paths skip quit(): let the window close and free the socket. A
// System install still running is ended with its whole process group, so no root command outlives Upkeep unseen.
Electrobun.events.on("before-quit", (event) => {
	// Upkeep's own restart was asked for a moment before an install began (the kept copy takes a second to make, and
	// a press made meanwhile is served right after it). The install wins: the restart is refused, self-update hears
	// that as "staying up" and takes its attempt back. Nothing else is ever refused here, logout least of all.
	if (selfApi.snapshot().phase === "restarting" && installing()) {
		refuse(event);

		return;
	}

	quitting = true;
	socketFreed = true;
	extras.stopSystem();
	releaseInstance(deps.paths.socket);
});

const engine = createEngine(deps);

// An update cut off by a crash or a power cut is finished or undone before the first check. Never in a start test:
// recovery acts on the installed apps themselves, and a test changes nothing real.
if (!selftest) {
	void engine.recover();
}

// The system updates list: same paths and runner, its own state, never awaited by the engine's check.
// The background run below never installs system updates and never cleans: only the window's confirmed press does.
const extras = createExtras({
	paths: deps.paths,
	run: deps.run,
	now: deps.now,
	// Cleanup looks for Upkeep's own leftovers beside each installed app.
	leftoverDirs: () => [...new Set(engine.snapshot().apps.flatMap((a) => (a.dest ? [dirname(a.dest)] : [])))],
});

// What happens when a run ends, for this run only: the window and the tray both read and set this one.
const whenDone = createWhenDone({
	run: deps.run,
	now: Date.now,
	later: (ms, fn) => {
		const timer = setTimeout(fn, ms);

		return () => clearTimeout(timer);
	},
	raise: () => openWindow(),
	quit: () => quit(),
	installing,
	restoring: () => engine.restoring(),
	tell: (state) => {
		toView.offer({ type: "whenDone", whenDone: state });
		refreshTray();
	},
	log: logLine,
});

// The launcher and icon of this very install, so a login entry always points at the copy that wrote it.
const launcher = join(import.meta.dir, "../../../bin/launcher");
const appIcon = join(import.meta.dir, "../../appIcon.png");

/** The package manager that owns this copy (a managed-by file beside bin/), or null for Upkeep's own install. */
const managed = selftest ? null : managedBy(dirname(dirname(launcher)));

/** The menu entry the installer writes, which Upkeep points at its start script and an uninstall removes. */
const menuEntry = join(dirname(deps.paths.data), "applications", "Upkeep.desktop");

/**
 * Makes the login entry, the menu entry and the `upkeep` command match the settings; skipped in dev and source runs.
 * Throws if the autostart folder cannot be written; a ~/.local/bin that cannot be written is logged instead.
 */
function applyLoginSetting(): void {
	// Only an installed build may own the login entry; a dev bundle or a source run would point it at a moving target.
	if (isDevBuild(import.meta.dir) || !existsSync(launcher)) {
		return;
	}

	// Both entries start Upkeep through the start script beside the app folder, which repairs an interrupted
	// self-update first; each falls back to the launcher when the script is not there.
	const root = dirname(dirname(dirname(launcher)));
	const command = entryArgv(root);
	syncAutostart(deps.paths.config, settingsNow().checkAtLogin, command, appIcon);
	syncMenuExec(menuEntry, command, launcher, SELF_FILES.shim);

	// Its own try: a ~/.local/bin that cannot be written must not stop the frame setting that is applied after this.
	try {
		syncCommand(deps.paths.home, settingsNow().upkeepCommand, root);
	} catch (error) {
		logError("upkeep command", error);
	}
}

/**
 * Upkeep's own update. Absent in a start test, which must not look for updates or settle anything, and in a copy a
 * package manager owns, whose files only that manager may replace.
 */
const self: Self | null =
	selftest || managed
		? null
		: createSelf(
				selfPorts({
					engine,
					extras,
					deps,
					env: process.env,
					windowOpen: () => win?.isVisible() ?? false,
					powerPending: () => whenDone.powerPending(),
					// The framework asked the quit handler before it gave up: undo what the handler did. The socket is
					// claimed again only when it was given away; asking for a socket Upkeep still owns would only make it
					// show its own window.
					stayUp: async () => {
						quitting = false;

						if (!socketFreed) {
							return;
						}

						socketFreed = false;
						await claimInstance(deps.paths.socket, openWindow);
					},
				}),
			);

/** What the view may ask of self-update; a start test answers that there is none, a managed copy who updates it. */
const selfApi: Pick<Self, "snapshot" | "prepare" | "restart" | "dismiss"> = self ?? {
	snapshot: () => (managed ? { phase: "managed", by: managed } : { phase: "none" }),
	prepare: async () => {},
	restart: async () => {},
	dismiss: () => {},
};

// One channel per window: a channel stays tied to the webview it was first given to, so a rebuilt window with the old one never hears from this process and stays blank.
/** Browser access once its server exists (set after the tray); null before, and always in a start test. */
let browserAccess: BrowserAccess | null = null;

/** Browser access before the server exists, and in a start test: off, with nothing to change. */
const BROWSER_OFF: BrowserAccessView = { ...DEFAULT_BROWSER_ACCESS, status: "off", link: null, browsers: 0 };

/**
 * What the requests ask of the main process, for the window's channel and, with onSnapshot left out, for each browser.
 * Built fresh per call, so the browser key reads the server as it is now.
 */
function windowHooks(onSnapshot?: () => void): WindowHooks {
	return {
		self: selfApi,
		onSnapshot,
		// The frame first: a login entry or menu entry that cannot be written throws, and must not keep the frame back.
		onSettings: () => {
			followFrameSetting();
			applyLoginSetting();
		},
		applyEntries: applyLoginSetting,
		uninstall: (purge) => {
			// The package manager installed these files and is the one to remove them.
			if (managed) {
				return { ok: false, problem: MESSAGES.uninstallManaged(managed) };
			}

			if (isDevBuild(import.meta.dir) || !existsSync(launcher)) {
				return { ok: false, problem: MESSAGES.uninstallInstalledOnly() };
			}

			// A run, or Upkeep's own update being prepared or swapped in: either would write into what the finish deletes.
			const own = selfApi.snapshot().phase;

			if (installing() || own === "preparing" || own === "restarting") {
				return { ok: false, problem: MESSAGES.uninstallWaitRun() };
			}

			const root = dirname(dirname(dirname(launcher)));

			const ctx = {
				root,
				launcher,
				menu: menuEntry,
				shortcuts: desktopShortcuts(deps.paths.home, dirname(deps.paths.config)),
				pid: process.pid,
				paths: deps.paths,
				purge,
				spawnDetached: detach,
			};

			if (!uninstallUpkeep(ctx)) {
				return { ok: false, problem: MESSAGES.uninstallRefused(root) };
			}

			// The answer reaches the window first; the finish waits for this process to end before it deletes anything.
			setTimeout(quit, 500);

			return { ok: true };
		},
		chrome,
		windowOp,
		unticked: () => [...unticked],
		setUnticked: (keys) => {
			unticked = new Set(keys);
			refreshTray();
		},
		// The webview's own list comes from the C locale, which ignores LANGUAGE and falls back to English when the
		// desktop's locale is not generated; the environment is what the tray reads, so both use it.
		languages: () => systemLanguages(process.env),
		extras,
		whenDone,
		env: process.env,
		// Read at each call, so a window built before the server sees it once it exists.
		browser: {
			view: () => browserAccess?.view() ?? BROWSER_OFF,
			set: (patch) => browserAccess?.set(patch) ?? BROWSER_OFF,
			newLink: () => browserAccess?.newLink() ?? BROWSER_OFF,
		},
	};
}

/** A fresh channel for a new window; see the note above on why one is never reused. `onSnapshot` hears each time the view asks for its snapshot. */
function makeRpc(onSnapshot?: () => void) {
	return defineUpkeepRpc(engine, deps, windowHooks(onSnapshot));
}

let rpc = makeRpc();

if (selftest) {
	const hash = ownHash(process.execPath);
	// The view asking for its snapshot proves the page loaded, its script ran and the channel works.
	rpc = makeRpc(() => {
		writeFileSync(selftest, startTestAnswer(hash, countApps(deps.paths.config)));
		process.exit(0);
	});
	win = new BrowserWindow({
		title: "Upkeep",
		url: "views://mainview/index.html",
		rpc,
		hidden: true,
		frame: { x: 0, y: 0, width: 980, height: 720 },
	});
	// The caller ends this process when it has its answer, or when the time is up.
	await new Promise<never>(() => {});
}

// Asked every minute on Plasma and Xfce: spawns its readers only when their config files changed.
const panelLight = panelWatch(process.env);

/** "-dark" for the tray's dark pictures on a light panel (panel.ts), "" for the light ones. */
const toneNow = () => (panelLight() ? "-dark" : "");
let trayTone = toneNow();

// The 22 px pictures on a 1x screen, where the 44 px ones scaled down go soft; a 2x or fractional screen keeps the 44 px
// ones. Read once at start, from the primary display as GTK sees it.
const traySize = Screen.getPrimaryDisplay().scaleFactor <= 1 ? "-22" : "";

/** Electrobun's tray, as a TrayLike: its pictures are files, in the screen's size. Its left click opens the menu. */
function legacyTray(): TrayLike {
	const t = new Tray({
		title: "Upkeep",
		image: `views://tray/idle${trayTone}${traySize}.png`,
		template: false,
		width: 22,
		height: 22,
	});

	t.on("tray-clicked", (event) => onTrayAction(trayAction(event)));

	return {
		get visible() {
			return t.visible;
		},
		setIcon: (name) => t.setImage(`views://tray/${name}${traySize}.png`),
		setTitle: (title) => t.setTitle(title),
		setMenu: (menu) => t.setMenu(menu),
	};
}

let shownIcon = "";
let shownTitle = "";
let shownMenu = "";

// Stands in while the tray item registers (2 s at most), so a redraw or a window closing to the tray meanwhile finds a
// tray; putTrayUp below draws the real one from scratch.
let tray: TrayLike = { visible: true, setIcon: () => {}, setTitle: () => {}, setMenu: () => {} };

/** Puts a tray up in place of the one before and draws its icon, title and menu from the engine. */
function putTrayUp(next: TrayLike): void {
	tray = next;
	shownIcon = "";
	shownTitle = "";
	shownMenu = "";
	refreshTray();
}

// Upkeep's own tray item where the panel has a StatusNotifierWatcher, so a left click opens the window; Electrobun's
// tray when it cannot start, and from the moment it stops. Only one of the two is ever up. Not awaited here: the rest
// of the start goes on with the stand-in, and the registration is awaited beside self-update's settle, before the
// window or the login check read tray.visible.
let sniLost = false;

const sniStart = startSni({
	env: process.env,
	pid: process.pid,
	uid: process.getuid?.() ?? 0,
	iconDir: join(import.meta.dir, "../views/tray"),
	onAction: onTrayAction,
	onLost: () => {
		// The bus closing as Upkeep quits is not a lost tray: a second icon must not flash up on the way out.
		if (quitting) {
			return;
		}

		sniLost = true;
		logLine("tray: the tray item lost its bus or watcher; using the framework tray");
		putTrayUp(legacyTray());
	},
});

// Plasma and Xfce switch between light and dark without a restart: their colours are read again each minute, and the
// icon redrawn when they flip. Other desktops keep the light pictures, so nothing is read there.
if (onPlasma(process.env) || onXfce(process.env)) {
	setInterval(() => {
		if (quitting) {
			return;
		}

		const tone = toneNow();

		if (tone === trayTone) {
			return;
		}

		trayTone = tone;

		if (shownIcon) {
			tray.setIcon(`${shownIcon}${trayTone}`);
		}
	}, 60_000);
}

/** The tray's and the notifications' language: the setting, or for "system" the desktop's from the environment. */
function trayLanguage(settings = settingsNow()): LanguageCode {
	return resolveLanguage(settings.language, systemLanguages(process.env));
}

/** Redraws the tray icon, title and menu from the engine, touching each only when it changed. */
function refreshTray(): void {
	clearTimeout(trayTimer);
	trayTimer = undefined;
	const snapshot = engine.snapshot();
	const code = trayLanguage(snapshot.settings);
	const icon = trayIcon(snapshot);

	if (icon !== shownIcon) {
		shownIcon = icon;
		tray.setIcon(`${icon}${trayTone}`);
	}

	const title = trayTitle(snapshot, code);

	if (title !== shownTitle) {
		shownTitle = title;
		tray.setTitle(title);
	}

	const menu = trayMenu(snapshot, extras.snapshot().system, code, selfApi.snapshot(), whenDone.snapshot(), unticked);
	const key = JSON.stringify(menu);

	if (key !== shownMenu) {
		shownMenu = key;
		tray.setMenu(menu);
	}
}

let trayTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Redraws the tray once for a burst of row events (a check sends about three per app, a run one per step): each redraw
 * takes a whole engine snapshot. 50 ms, as the window's own row batching.
 */
function refreshTraySoon(): void {
	trayTimer ??= setTimeout(refreshTray, 50);
}

/** Runs a tray menu item, or the item's left click ("open"). Unknown actions, from a stale menu, do nothing. */
function onTrayAction(action: string | undefined): void {
	if (action === "open") {
		openWindow();
	} else if (action === "check") {
		void engine.check();
	}
	// An open window shows the ticks, and its Install is the one to press; with none, the apps the person unticked
	// in an earlier window stay out.
	else if (action === "install") {
		if (win) {
			openWindow();
		} else {
			void engine.install(engine.readyKeys(false).filter((key) => !unticked.has(key)));
		}
	} else if (action === "quit") {
		// During a run the menu offers Quit as a when-done choice; a stale menu's Quit is taken the same way.
		if (engine.phase() === "installing") {
			whenDone.choose("quit");
		} else {
			whenDone.askQuit();
		}
	} else if (action === "cancel-power") {
		whenDone.cancel();
	} else if (action?.startsWith("then-")) {
		const choice = WHEN_DONE.find((c) => `then-${c}` === action);

		if (choice && engine.phase() === "installing") {
			whenDone.choose(choice);
		}
	}
}

/** Shows a desktop notice unless the owner turned notices off. */
function notify(body: string): void {
	if (settingsNow().notify) {
		Utils.showNotification({ title: "Upkeep", body: noticeBody(body) });
	}
}

/** Every app in apps.toml, read now, so a notice counts the ones with no row yet as status does. A broken file is the apps it can read. */
const listedApps = () => loadManifest(ensureManifest(deps.paths, deps.seedManifest)).apps;

// The notice address from Settings, if any: one try per notice, never awaited, so a slow receiver holds nothing up.
const notices = createNoticeSender({
	paths: deps.paths,
	fetch: deps.fetch,
	log: (line) => logError("notice", line),
});

// While a login start, or a scheduled check that retries waiting automatic apps, checks and starts its automatic
// installs, its checks say nothing: the one notice comes after, once the automatic apps are either queued (and get
// their own "Updated" notice) or waiting (and are named with what they wait for).
let noticeHeld = false;

// What the automatic apps wait for since a check held them back; each scheduled check tries them again.
let heldBack: "metered" | "battery" | undefined;

/** The schedule's check. While automatic apps wait, it tries them again after the check and sends one notice after. */
async function scheduledCheck(): Promise<void> {
	if (!heldBack) {
		await engine.check();

		return;
	}

	noticeHeld = true;

	try {
		heldBack = await checkAndRetry(engine, heldBack);
	} finally {
		noticeHeld = false;
	}

	announceReady(heldBack);
}

/**
 * One notice per ready set: the same pending list is announced once, not after every check. wait names what the
 * automatic apps wait for, on the notice that follows a login start that held them back.
 */
function announceReady(wait?: "metered" | "battery"): void {
	// A check that found no network learned nothing new; the next one speaks.
	if (noticeHeld || engine.offline()) {
		return;
	}

	const snapshot = engine.snapshot();
	const fingerprint = readyFingerprint(snapshot, wait);

	if (fingerprint === loadState(deps.paths).notified) {
		return;
	}

	updateState(deps.paths, (s) => {
		s.notified = fingerprint;
	});

	if (!fingerprint) {
		return;
	}

	const text = readyNotice(readyNames(snapshot), trayLanguage(), wait);

	// The address is told whether or not the window shows: it is read somewhere else.
	if (snapshot.settings.webhookReady) {
		void notices.send(webhookBody("ready", snapshot, text, hostname(), listedApps()));
	}

	// A visible window already shows the list.
	if (!win?.isVisible()) {
		notify(text);
	}
}

/** Says the outcome of an install with no window to read it: one notice for the updated apps, one per failure. */
function announceRun(): void {
	for (const text of runNotices(engine.snapshot().run.results, trayLanguage())) {
		notify(text);
	}
}

// Before the window exists there is nobody to tell; the view asks for a snapshot when it mounts.
const toView = createCoalescer((event: EngineEvent) => {
	if (win) {
		rpc.send.event(event);
	}

	browserAccess?.broadcast(event);
});

let phase: RunPhase = "idle";

// Checks on the owner's schedule for as long as Upkeep runs; any check, pressed or scheduled, restarts the wait.
const schedule = startSchedule({
	every: () => settingsNow().checkEvery,
	idle: () => mayCheck(phase),
	check: () => void scheduledCheck(),
});

// Through the same coalescer as the engine's events: a non-row event flushes pending rows first, so order holds.
extras.subscribe((event) => {
	toView.offer(event);
	whenDone.system(extras.snapshot().system);
	refreshTray();

	whenDone.quitIfWaiting();
});

self?.subscribe((state) => {
	toView.offer({ type: "self", self: state });
	refreshTray();
});

// Browser access: never in a start test (the code above never reaches here then), off until the person turns it on.
// After the tray, so nothing here can keep the tray from appearing.
try {
	browserAccess = createBrowserAccess({
		paths: deps.paths,
		viewDir: join(import.meta.dir, "../views/mainview"),
		handlersFor: () => browserRequests((d) => upkeepRequests(engine, deps, windowHooks(), d), osRelease),
		network: networkFacts,
		now: Date.now,
		log: logLine,
		retry: { tries: 10, ms: 1000 },
	});
	browserAccess.subscribe((browser) => {
		if (win) {
			rpc.send.event({ type: "browser", browser });
		}
	});
} catch (error) {
	logError("browser access", error);
}

/** After a check of the apps: looks for a new Upkeep too, says so once, and installs it when that is switched on. */
async function selfLook(): Promise<void> {
	if (!self) {
		return;
	}

	try {
		const version = await self.check();

		if (version && !win?.isVisible()) {
			notify(selfNotice(version, trayLanguage()));
		}

		await self.auto();
	} catch (error) {
		// Upkeep's own update must never take the app list's check down with it.
		logError("self-update", error);
	}
}

// What the command line or a hand edit changes shows here too, without a check pressed.
const follow = startFollow(deps.paths, engine, () => {
	extras.follow();

	return engine.follow();
});

const settled = createSettleWatch();

engine.subscribe((event) => {
	toView.offer(event);

	unticked = afterEvent(unticked, event);

	// A release whose wait ran out turned Ready without a check: say so as a check would. During a run or its summary
	// the notice waits for idle; while a login or scheduled check holds its notice, that check says it.
	if (event.type === "app" && settled.row(event.app, phase !== "idle" || noticeHeld)) {
		announceReady(heldBack);
	}

	if (event.type !== "run") {
		// A meta event carries the settings, which may switch the language the tray speaks; a removed app leaves the count.
		if (event.type === "app" || event.type === "meta" || event.type === "removed") {
			refreshTraySoon();
		}

		return;
	}

	const before = phase;
	phase = event.run.phase;

	if (phase === "installing" && before !== "installing") {
		whenDone.runStarted();
	}

	refreshTray();

	// A finished check or a dismissed run both just looked at every app: the schedule's wait starts again.
	if (phase === "idle" && (before === "checking" || before === "summary")) {
		schedule.checked(engine.offline());
	}

	// A wait that ran out during the run: its notice goes out now. After a check, that check's own notice covers it.
	if (phase === "idle" && settled.idle() && before === "summary") {
		announceReady(heldBack);
	}

	if (before === "checking" && phase === "idle") {
		announceReady(heldBack);

		// A check another process's change asked for never leads to an update of Upkeep itself.
		if (!follow.looking()) {
			void selfLook();
		}
	}

	if (before === "installing" && phase === "summary") {
		schedule.checked();
		const done = engine.snapshot();
		// A suspend or power-off raises the window here, before the hidden-window check below, so its summary stays.
		const quitAfterRun = whenDone.runEnded(done.run) === "quit";
		const said = runNotices(done.run.results, trayLanguage()).join("\n");

		// Never awaited by the run; a quit after it waits for it (10 s at most), so the POST is not cut off.
		const sent =
			done.settings.webhookRun && said
				? notices.send(webhookBody("run", done, said, hostname(), listedApps()))
				: Promise.resolve(false);

		// With no window to read the summary in, say it once and clear it.
		if (!win?.isVisible() || quitAfterRun) {
			announceRun();
			engine.dismissSummary();
		}

		if (quitAfterRun) {
			void sent.finally(() => whenDone.askQuitAgain());
		}
	}
});

refreshTray();

// Only an entry the owner asked for is kept: off removes a stale file, on repairs a moved install.
try {
	applyLoginSetting();
} catch (error) {
	// An autostart folder that cannot be written must not leave the app half started.
	logError("login entry", error);
}

/** What settling the last self-update said of the window; null without one, or when settling failed (logged). */
async function settleSelf(): Promise<boolean | null> {
	try {
		return (await self?.settle()) ?? null;
	} catch (error) {
		// Settling writes beside the app folder; a failure there must not stop Upkeep from starting.
		logError("self-update", error);

		return null;
	}
}

// What the last self-update attempt came to. After one, the window comes back as it was, whatever started this process.
// Settled after everything above, as before: its marker tells the start script this version came up. It runs while
// the tray item is still registering, and both are awaited before tray.visible is read below.
const [sni, wasOpen] = await Promise.all([sniStart, settleSelf()]);

// An item lost while settle ran has already put the framework's tray up in its place.
if (!sniLost) {
	putTrayUp(sni ?? legacyTray());
}

const startHidden = wasOpen === null ? background : !wasOpen;

if (startHidden && tray.visible) {
	noticeHeld = true;
	let wait: "metered" | "battery" | undefined;

	try {
		await checkAtStart(engine);
		wait = (await engine.installAuto()).wait;
		heldBack = wait;
	} finally {
		noticeHeld = false;
	}

	announceReady(wait);
} else {
	openWindow();
	const checked = engine.check();
	const script = process.env.UPKEEP_DEV_SCRIPT;

	if (script && isDevBuild(import.meta.dir)) {
		await checked;
		await playDevScript(
			script,
			(js) => win?.webview.executeJavascript(js),
			(index) => logLine(`[dev-script] step ${index} settled`),
		);
	}
}
