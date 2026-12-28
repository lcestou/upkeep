// Every string a person reads, pasted from the plan's copy table (F5).
import type {
	AppKind,
	AppState,
	CleanupId,
	CleanupOutcome,
	ModelTestProblem,
	RunResult,
	RunState,
	Settings,
	Stage,
	SystemRow,
	SystemOutcome,
	SystemState,
} from "../../shared/types";
import { formatBytes, isToday, oneDecimal, plural, shortDate, shortTime } from "./format";
import { language } from "./language.svelte";

/** The mark in a list cell that does not apply to the row; its title says why. A mark, not words, so it is not translated. */
export const NOT_APPLICABLE = "—";

export const KIND_LABEL = {
	get appimage() {
		// @wc-ignore
		return "AppImage";
	},
	get archive() {
		return "Binary";
	},
	get file() {
		return "Binary";
	},
	get deb() {
		return ".deb";
	},
	get rpm() {
		return ".rpm";
	},
	get source() {
		return "Source build";
	},
	get command() {
		return "Own updater";
	},
	get "claude-plugins"() {
		return "Plugins";
	},
	get manual() {
		return "By hand";
	},
} satisfies Record<AppKind, string>;

export const STAGE_NAME = {
	get download() {
		return "Download";
	},
	get backup() {
		return "Back up";
	},
	get build() {
		return "Build";
	},
	get install() {
		return "Install";
	},
	get verify() {
		return "Verify";
	},
} satisfies Record<Stage, string>;

export type GroupId = "run" | "restart" | "ready" | "manual" | "problem" | "held" | "missing" | "checking" | "fresh";

export const GROUP_LABEL = {
	get ready() {
		return "Ready to install";
	},
	get installing() {
		return "Installing";
	},
	get thisRun() {
		return "This run";
	},
	get restart() {
		return "Restart to finish";
	},
	get manual() {
		return "By hand";
	},
	get problem() {
		return "Needs a look";
	},
	get held() {
		return "Held back";
	},
	get missing() {
		return "Not found";
	},
	get checking() {
		return "Checking";
	},
	get fresh() {
		return "Fresh";
	},
} satisfies Record<Exclude<GroupId, "run"> | "installing" | "thisRun", string>;

export const COLUMN = {
	get app() {
		return "App";
	},
	get kind() {
		return "Kind";
	},
	get version() {
		return "Version";
	},
	get size() {
		return "Size";
	},
	get restore() {
		return "Restore point";
	},
	get status() {
		return "Status";
	},
} as const;

export const CHIP = {
	running: {
		get text() {
			return "In use";
		},
		get title() {
			return "In use now. The update applies when you restart it.";
		},
	},
	root: {
		get text() {
			return "Root";
		},
		get title() {
			return "Installs with sudo.";
		},
	},
	auto: {
		get text() {
			return "Auto";
		},
		get title() {
			return "Installed without asking when Upkeep starts in the tray at login.";
		},
	},
	security: {
		get text() {
			return "Security fix";
		},
		get title() {
			return "This update fixes a security problem. Open the row to see which.";
		},
	},
} as const;

export const TEXT = {
	get groupGeneral() {
		return "General";
	},
	get groupUpdates() {
		return "Updates";
	},
	get groupNotices() {
		return "Notices";
	},
	get groupSafety() {
		return "Safety";
	},
	get groupSystem() {
		// A heading over Settings' system and Cleanup switches, apart from the ledger's System group, which some languages inflect.
		// @wc-context: Settings heading
		return "System";
	},
	get updates() {
		return "Updates";
	},
	get history() {
		return "History";
	},
	get settings() {
		return "Settings";
	},
	get check() {
		return "Check again";
	},
	get selectAll() {
		return "Select all";
	},
	get selectNone() {
		return "Select none";
	},
	get nothingSelected() {
		return "Nothing selected";
	},
	get stop() {
		return "Stop after this one";
	},
	get stopNow() {
		return "Stop now";
	},
	get done() {
		return "Done";
	},
	get none() {
		return "None";
	},
	/** The pane's restore points when the app can have one and none is kept yet. */
	/** In the pane of an app whose file is gone: what ends that state, and for an AppImage what to do after moving it. */
	get goneBack() {
		return "Once the file is back, the next check shows the app as before.";
	},
	get goneMoved() {
		return "If you moved or renamed it, give Add app the file where it is now. A file that does not say which project it comes from is refused.";
	},
	get noRestoreYet() {
		return "No restore point yet.";
	},
	/** Over the restore points of an app whose updates are never started as a test. */
	get startUntested() {
		return "Upkeep does not open this app to test an update. If a new version does not open, restore the old one here.";
	},
	/** Why a row's restore point cell is empty, when its kind has no reason of its own (NO_RESTORE). */
	get noCopyKept() {
		return "Upkeep keeps no copy of this app to go back to.";
	},
	/** Why a row's size cell is empty: the app is fresh, so there is nothing to download. */
	get nothingToDownload() {
		return "Nothing to download";
	},
	/** Why a row's size cell is empty while an update waits: the source does not say how big it is. */
	get sizeUnknown() {
		return "Download size not known";
	},
	/** The Status of a row held by a plain hold (no pause, skip or wait): the owner chose it, nothing else holds it. */
	get heldByYou() {
		return "Held by you";
	},
	/** The Status of a row Upkeep held because its release's file or repository changed; the reason line says which. */
	get heldByUpkeep() {
		return "Held by Upkeep";
	},
	get versionless() {
		// @wc-include
		return "checks itself when run";
	},
	get runNow() {
		return "Run now";
	},
	get whatChanged() {
		return "What changed";
	},
	get noNotes() {
		return "No release notes.";
	},
	/** Over the lines of skipped releases' notes that read as a breaking change. */
	get breakingChanges() {
		return "Breaking changes";
	},
	/** Under those lines: they were found by plain word rules, so the notes stay the thing to read. */
	get breakingHint() {
		return "Lines in these notes that mention a breaking change or a migration. Read them before you update.";
	},
	/** Over the advisories a waiting update fixes. */
	get securityFix() {
		return "Security fix";
	},
	/** In place of advisory IDs, when only the release notes' words said the update fixes a security problem. */
	get securityInNotes() {
		return "Mentioned in the release notes";
	},
	/** Under the IDs: where they came from, and that each opens a page. */
	get securityHint() {
		return "Found in the release notes, the project's advisories on GitHub, or OSV.dev. Each opens its page in your browser.";
	},
	/** Under the notes of skipped releases when the forge's list stops before the installed version. */
	get olderNotListed() {
		return "Older releases are not listed here. The release page has them all.";
	},
	get installedAt() {
		return "Installed at";
	},
	get source() {
		return "Source";
	},
	get restorePoints() {
		return "Restore points";
	},
	get withSettings() {
		// @wc-include
		return "with settings";
	},
	get withSettingsTitle() {
		return "Restoring puts its saved settings back too. The settings it replaces are kept aside.";
	},
	get holdUpdates() {
		return "Hold updates";
	},
	get releaseHold() {
		return "Release hold";
	},
	get pauseFor() {
		return "Pause for…";
	},
	get resumeNow() {
		return "Resume now";
	},
	get openRelease() {
		return "Open release page";
	},
	get installAuto() {
		return "Install automatically";
	},
	get followPrerelease() {
		return "Follow pre-releases";
	},
	get otherVersions() {
		return "Other versions";
	},
	get showVersions() {
		return "Show releases";
	},
	get loadingVersions() {
		return "Asking for the releases…";
	},
	get noVersions() {
		return "No releases listed.";
	},
	/** Under Other versions: what installing an older one does, said before it is pressed. */
	get versionsHint() {
		return "Going back to an older release skips the latest, so the next check offers only a newer one.";
	},
	get prereleaseTag() {
		// @wc-include
		return "pre-release";
	},
	get installedTag() {
		// @wc-include
		return "installed";
	},
	get showInMenu() {
		return "Show in the app menu";
	},
	get runItYourself() {
		return "Run it yourself";
	},
	/** Under the by-hand command: when Upkeep will notice the person ran it. */
	get seenAtNextCheck() {
		return "Upkeep sees the new version at its next check.";
	},
	/** Checks only the app whose pane is open, for a by-hand update just run. */
	get checkThisApp() {
		return "Check this app";
	},
	/** The heading over the pane's three ways to put an update off. */
	get notNow() {
		return "Not now";
	},
	get skipHint() {
		return "This version only. A newer one is still offered.";
	},
	get holdHint() {
		return "No updates until you release the hold.";
	},
	get pauseHint() {
		return "No updates for the days you pick, then they come again.";
	},
	get unskipHint() {
		return "Offers the skipped version again.";
	},
	get releaseHint() {
		return "Updates are offered again as usual.";
	},
	get resumeHint() {
		return "Updates are offered again now.";
	},
	get runCommand() {
		return "Run";
	},
	get copy() {
		return "Copy";
	},
	get copied() {
		return "Copied";
	},
	get copyLog() {
		return "Copy log";
	},
	get seeLog() {
		return "See the log";
	},
	/** The plain next step under a failure's reason; it fits every failure because the reason is the engine's. */
	get failNext() {
		return "Retry once. If it fails again, copy the log and report a bug.";
	},
	/** The words in failNext that open the bug report page; a catalog that words them otherwise gets them after it. */
	get failReport() {
		// @wc-include
		return "report a bug";
	},
	/** A row's restart reminder: the row already names the app, the header and the pane say whose restart. */
	get restartToFinish() {
		return "Restart to finish";
	},
	/** The same reminder for an app Upkeep cannot restart: its table names no way, so the person does it. */
	get reopenToFinish() {
		return "Close and reopen to finish";
	},
	get log() {
		return "Show log";
	},
	get logTitle() {
		return "Log";
	},
	get hideLog() {
		return "Hide log";
	},
	get backToList() {
		return "Back to list";
	},
	get retry() {
		return "Retry";
	},
	get filter() {
		return "Filter apps";
	},
	get clearFilter() {
		return "Clear filter";
	},
	get sizesUnknown() {
		return "Some sizes are not known until they download.";
	},
	get whyTick() {
		return "Tick an update to install.";
	},
	get whyChecking() {
		return "Wait for the check to finish.";
	},
	get whyNothing() {
		return "Nothing to install.";
	},
	get whySystem() {
		return "Wait for the system updates to finish.";
	},
	get openLog() {
		return "Open log file";
	},
	get logPause() {
		return "Pause scrolling";
	},
	get logFollow() {
		return "Resume scrolling";
	},
	get noLog() {
		return "No log lines yet.";
	},
	get noRuns() {
		return "No runs yet.";
	},
	get updated() {
		return "Updated";
	},
	get failed() {
		return "Failed";
	},
	get putBack() {
		return "Put back";
	},
	get stoppedByYou() {
		return "Stopped by you";
	},
	get restored() {
		return "Restored";
	},
	get notify() {
		return "Notify when updates are ready";
	},
	get startAtLogin() {
		return "Start at login";
	},
	get startAtLoginHint() {
		return "Opens in the tray and checks for updates.";
	},
	get upkeepCommand() {
		return "Add the upkeep command";
	},
	get upkeepCommandHint() {
		return "Puts upkeep in ~/.local/bin for the terminal and scripts. A file already there that Upkeep did not write is left alone.";
	},
	/** The one plain line under the upkeep command; upkeepCommandHint is its More. */
	get upkeepCommandShort() {
		return "Lets you run upkeep in a terminal.";
	},
	get waitUnmetered() {
		return "Hold automatic app updates on mobile data or battery";
	},
	get waitUnmeteredHint() {
		return "A metered connection is one the system marks as costly, such as a phone's hotspot. Upkeep's own update is not held.";
	},
	/** The one plain line under the hold switch; waitUnmeteredHint is its More. */
	get waitUnmeteredShort() {
		return "Only automatic updates wait. Checks still run, and Install always works.";
	},
	get keepBackups() {
		return "Restore points to keep";
	},
	get watchUpdates() {
		return "Watch updated apps for 3 days";
	},
	get watchUpdatesHint() {
		return "Each check reads crash reports, service state and an app's health address, and flags an app that started failing after its update. It never changes an app.";
	},
	/** The one plain line under Watch; watchUpdatesHint is its More. */
	get watchUpdatesShort() {
		return "Flags an app that starts failing after an update.";
	},
	get waitDays() {
		return "Wait before offering a new release";
	},
	get waitDaysHint() {
		return "Counted from when a release came out. Upkeep's own updates do not wait.";
	},
	/** The one plain line under Wait; waitDaysHint is its More. */
	get waitDaysShort() {
		return "New releases often get a quick fix in their first days.";
	},
	/** The small disclosure under a setting's line that shows its full account. */
	get more() {
		return "More";
	},
	/** Under the wait row, shown while there is a wait. */
	get waitExceptSecurity() {
		return "Except security fixes";
	},
	get waitExceptSecurityHint() {
		return "An update whose fix a security advisory lists, on GitHub or OSV.dev, is offered at once. One only its release notes mention still waits. It installs by itself only for an app set to Auto.";
	},
	/** The one plain line under the security exception; waitExceptSecurityHint is its More. */
	get waitExceptSecurityShort() {
		return "Security fixes are offered at once.";
	},
	get installNowAnyway() {
		return "Install now anyway";
	},
	get githubToken() {
		return "GitHub token";
	},
	get githubTokenHint() {
		return "GitHub allows 5,000 requests an hour with a token instead of 60. Used before gh's own sign-in. Kept on this computer, readable by you alone.";
	},
	/** The one plain line under GitHub token; githubTokenHint is its More. */
	get githubTokenShort() {
		return "Optional. Lets Upkeep check more often and read private repos.";
	},
	/** An example of a token's start in the empty GitHub token field. */
	get githubTokenPlaceholder() {
		return "ghp_...";
	},
	get saveToken() {
		return "Save token";
	},
	get removeToken() {
		return "Remove token";
	},
	get tokenRefused() {
		return "That does not look like a GitHub token.";
	},
	get tokenGithubRefused() {
		return "GitHub refused this token. It may have expired or been revoked.";
	},
	get tokenFallbackGh() {
		return "GitHub refused the saved token; using the gh sign-in.";
	},
	get tokenFallbackNone() {
		return "GitHub refused the saved token, and gh is not signed in. Paste a new token.";
	},
	get webhook() {
		return "Send a notice to a web address";
	},
	get webhookHint() {
		return "Upkeep posts a short JSON message there, such as to an ntfy topic or a home server. The address may hold a token: it is kept on this computer, readable by you alone, and never exported.";
	},
	/** The one plain line under the notice address; webhookHint is its More. */
	get webhookShort() {
		return "Sends a short message to a web address, such as a phone notice app.";
	},
	/** An example address in the empty notice field. */
	get webhookPlaceholder() {
		return "https://ntfy.sh/your-topic";
	},
	get saveWebhook() {
		return "Save address";
	},
	get removeWebhook() {
		return "Remove address";
	},
	get webhookBadAddress() {
		return "That is not a web address. It starts with https://.";
	},
	get webhookPlain() {
		return "Plain http only goes to this computer or the home network. Use https for anywhere else.";
	},
	get webhookReady() {
		return "When updates are ready";
	},
	get webhookRun() {
		return "After each run, with its result";
	},
	get checkEvery() {
		return "Check for updates";
	},
	get appList() {
		return "App list";
	},
	get language() {
		return "Language";
	},
	get languageSystem() {
		return "Same as the system";
	},
	get exportSetup() {
		return "Export";
	},
	get importSetup() {
		return "Import";
	},
	get setupHelp() {
		return "Export saves the settings and the app list as one file, for another computer or a script. Import replaces them from such a file.";
	},
	get openManifest() {
		return "Open apps.toml";
	},
} as const;

/** The question before an import whose list has apps that run commands: what they run, read before anything is written. */
export const IMPORT = {
	get ask() {
		return "This file has apps that run these commands on this computer. Import it only if you trust where it came from.";
	},
	get autoOff() {
		return "Automatic installs come in off for every app that is new to this computer or differs from its table here. You can turn them on again for each app.";
	},
	get turnsOn() {
		return "It turns on these settings, which are off on this computer:";
	},
	get waitShorter() {
		return "It shortens the wait before a new release is offered:";
	},
	get turnsOff() {
		return "It turns off these settings, which are on on this computer:";
	},
	get webhook() {
		return "It sends Upkeep's notices, with the app list, to this address:";
	},
	get yes() {
		return "Import";
	},
	get no() {
		return "Cancel";
	},
} as const;

/** Under the commands: the apps in the file that only install their release files, with no command and no root. */
export const importPlain = (n: number) =>
	plural(n, [
		"It also has # app that only installs its release files, without root.",
		"It also has # apps that only install their release files, without root.",
	]);

/** After Import, beside importedNote: apps the file wanted installed automatically that came in off, being new or changed. */
export const importAutoOffNote = (n: number) =>
	plural(n, [
		"Automatic installs came in off for # app that is new here or changed.",
		"Automatic installs came in off for # apps that are new here or changed.",
	]);

/** After Export: the file it wrote. */
export const exportedNote = (file: string) => `Saved ${file}.`;

/** After Import: how many apps the new list holds. */
export const importedNote = (n: number) => plural(n, ["Imported a list of # app.", "Imported a list of # apps."]);

/** Why an Export or Import did nothing; the reason comes from the engine or the system, so it has no final stop. */
export const setupFailed = (reason: string) => `Nothing was changed: ${reason}`;

/** The row's chip and the pane's words for an app that misbehaves since Upkeep updated it. */
export const WATCH = {
	chip: {
		get crash() {
			return "Crashed since update";
		},
		get service() {
			return "Service failing since update";
		},
		get health() {
			return "Not answering since update";
		},
	},
	get title() {
		return "Seen since Upkeep updated it. Open the app to go back or to keep this version.";
	},
	get fine() {
		return "It's fine";
	},
	get noPoint() {
		return "No restore point of the version before is left, so there is nothing to go back to.";
	},
} as const;

/** Button text that restores the version from before the update the watch is about. */
export const goBackLabel = (v: string) => `Go back to ${v}`;

/**
 * What the watch saw, for the pane: the sign, the version it came with and when that was installed, relative being
 * a phrase such as "yesterday" or "3 hours ago".
 */
export function watchLine(sign: "crash" | "service" | "health", crashes: number, to: string, relative: string): string {
	if (sign === "crash") {
		const times = plural(crashes, ["# time", "# times"]);

		return `Crashed ${times} since ${to} was installed ${relative}.`;
	}

	if (sign === "service") {
		return `Its service has been failing since ${to} was installed ${relative}.`;
	}

	return `Its health address has stopped answering since ${to} was installed ${relative}.`;
}

/** Button text for a restore point; the version is the one it restores to. */
export const restoreLabel = (v: string) => `Restore ${v}`;

/** Button text that skips one version without holding the app. */
export const skipLabel = (v: string) => `Skip ${v}`;

/** Button text that undoes a skip of that version. */
export const stopSkipLabel = (v: string) => `Stop skipping ${v}`;

/** Button text that installs one release from Other versions. */
export const installVersionLabel = (v: string) => `Install ${v}`;

/** The pane's line for a held app: the version it stays at. */
export const heldAt = (v: string) => `Held at ${v}.`;

/** The release line in the pane: the date in the language shown, then the relative phrase ("3 days ago"), since "last month" alone is vague. */
export const releasedLabel = (date: string, relative: string) => `Released ${date}, ${relative}`;

/** Under the notes of skipped releases: how many were left out because the notes shown are already long. */
export const olderNotes = (n: number) => plural(n, ["# older release not shown.", "# older releases not shown."]);

/** The pane's sentence on a release still settling: the day it is offered, or the hour when that is later today. */
export const settlesLine = (version: string, iso: string) =>
	isToday(iso)
		? `${version} is offered at ${shortTime(iso)} today, after the wait set in Settings.`
		: `${version} is offered from ${shortDate(iso)}, after the wait set in Settings.`;

/** A watched row's Status when a restore point exists: the way out, by the point's version (a commit reads as is). */
export const canRestoreTo = (version: string) => `Can restore ${version}`;

/** The pane's sentence on a paused app: the day its pause ends. */
export const pausedLine = (iso: string) => `Paused until ${shortDate(iso)}, then offered again by itself.`;

/** What Settings shows for a kept GitHub token: only its last four characters. */
export const tokenKeptLine = (last: string) => `A token ending in ${last} is saved.`;

/** The kept notice address, masked past its host. */
export const webhookKeptLine = (masked: string) => `Notices go to ${masked}`;

/** Tooltip over the checked time; relative is already a phrase such as "2 hours ago". */
export const checkedTitle = (relative: string) => `Checked ${relative}`;

/** The note after a restore finishes. It ends with a full stop, unlike the button label. */
export const restoredText = (v: string) => `Restored ${v}.`;

/** Shown on the Stop button once pressed, while the running app finishes. */
export const stoppingLabel = (name: string) => `Stopping after ${name}`;

/** Shown on Stop now once pressed, while the running app is cut or waited out and put back. */
export const stoppingNowLabel = (name: string) => `Stopping ${name}…`;

/** The Retry button when n apps failed; always reads "failed", even for a rolled-back app. */
export const retryLabel = (n: number) => plural(n, ["Retry # app", "Retry # apps"]);

/** An updated app's restart reminder with its name: Restart when its table says how, else the person closes and reopens it. */
export const finishLine = (app: { name: string; canRestart?: boolean }) =>
	app.canRestart ? `Restart ${app.name} to finish` : `Close and reopen ${app.name} to finish`;

/** The run footer's Restart for the updated apps whose running copy is old: names one app, counts several. */
export const restartRunLabel = (names: Array<string>) =>
	names.length === 1 ? `Restart ${names[0]}` : plural(names.length, ["Restart # apps", "Restart # apps"]);

/** The rate-limit line in Settings. Counts requests, not apps. */
export const rateText = (remaining: number, limit: number) =>
	`GitHub requests left this hour: ${remaining} of ${limit}`;

/** The bar shown while GitHub's hourly budget is used up; time is when it starts over. */
export const rateOutText = (time: string) =>
	`GitHub's hourly limit for this network is used up. Checks resume at ${time}.`;

/** The bar's second sentence, only without a GitHub sign-in: gh's token raises the limit. */
export const RATE = {
	get signIn() {
		return "Paste a GitHub token in Settings, or run gh auth login in a terminal, to raise it to 5,000 an hour.";
	},
	get dismiss() {
		return "Dismiss";
	},
};

/** The version shown in About, with no leading v. */
export const versionText = (v: string) => `Version ${v}`;

/** Install button text. Zero reads as the generic label, because the button is disabled then. */
export function installLabel(n: number): string {
	if (n === 0) {
		return "Install updates";
	}

	return plural(n, ["Install # update", "Install # updates"]);
}

/** A size that is a floor: some ticked app has no known size yet. */
// @wc-include
const atLeast = (size: string) => `at least ${size}`;

/** partial: some ticked app has no known size, so the total is a floor. hidden: ticked apps the filter hides. */
export function selectionText(n: number, bytes: number | null, partial = false, hidden = 0): string {
	if (n === 0) {
		return TEXT.nothingSelected;
	}

	const size = bytes === null ? "" : ` · ${partial ? atLeast(formatBytes(bytes)) : formatBytes(bytes)}`;
	const tail = hidden > 0 ? ` · ${plural(hidden, ["# hidden", "# hidden"])}` : "";

	return `${plural(n, ["# selected", "# selected"])}${size}${tail}`;
}

/** How an install's download was checked, said in the pane after it. */
export const CHECKED = {
	get digest() {
		return "Download checked: SHA-256 matches the forge's record.";
	},
	get sums() {
		return "Download checked: matches the release's checksum file.";
	},
	get size() {
		return "Download not verified: no checksum published. Its size matches.";
	},
	get none() {
		return "Download not checked: the release lists no size or checksum.";
	},
};

/** How a download was checked, as the short line under a History row. */
export const CHECKED_SHORT = {
	get digest() {
		return "SHA-256 matches the forge";
	},
	get sums() {
		return "Matches the checksum file";
	},
	get size() {
		return "Download not verified: no checksum published";
	},
	get none() {
		return "Download not checked";
	},
};

/** Why a kind keeps no restore point, said in the pane only. */
export const NO_RESTORE = {
	appimage: undefined,
	archive: undefined,
	file: undefined,
	manual: undefined,
	deb: undefined,
	rpm: undefined,
	get source() {
		return "Upkeep builds this app fresh each time, so it keeps no copy to go back to.";
	},
	get command() {
		return "This app updates itself, and its table has no command that brings an old version back.";
	},
	get "claude-plugins"() {
		return "Claude Code keeps no older plugin to go back to.";
	},
} satisfies Record<AppKind, string | undefined>;

/** A row's version cell when nothing is installed, read in place of "to". */
export const notInstalledLine = (latest: string) => `Not installed. ${latest} is the latest.`;

/** Version cell text for an installed app. */
export const installedText = (v: string) => `Installed ${v}`;

/** The detail of a row whose last try failed; the fixture matches the text before the reason to clear it. */
export const lastTryFailed = (why: string) => `Last try failed. ${why}`;

/** The pane's heading over a built app's commits; from is the installed build's commit, when it is known. */
export const commitsHeading = (n: number, from: string | null) =>
	from === null
		? plural(n, ["# commit since the installed build", "# commits since the installed build"])
		: `${plural(n, ["# commit", "# commits"])} ${sinceCommit(from)}`;

/** The tail of the commits heading when the installed build's commit is known. */
// @wc-include
const sinceCommit = (from: string) => `since ${from}`;

/** The line under a capped commits list. Text, not a link: the pane's release link already opens the project. */
export const moreCommits = (n: number, shown: number) => `All ${n} on GitHub (${n - shown} not shown)`;

/** The restart sentence over the list; names are joined with commas and never trimmed. */
/**
 * The header's line for apps still running their old copy. "Restart" only when Upkeep can restart every one of them;
 * otherwise "Close and reopen", which is true for any app, as the footer's Restart covers the ones it can.
 */
export const restartLine = (apps: Array<{ name: string; canRestart?: boolean }>) => {
	const names = apps.map((a) => a.name).join(", ");

	return apps.every((a) => a.canRestart) ? `Restart ${names} to finish.` : `Close and reopen ${names} to finish.`;
};

/** How many apps are updated by hand; the number is not pluralised. */
export const byHandLine = (n: number) => plural(n, ["# more by hand", "# more by hand"]);

export const RUN_TEXT = {
	get inProgress() {
		return "A run is in progress.";
	},
	get retry() {
		return "Retry";
	},
	get restartPending() {
		return "Restart pending";
	},
} as const;

/** The all-fresh line. English reads "All 1 apps" for a list of one; other languages may use their own forms. */
export const allFreshLine = (n: number) => plural(n, ["All # apps are up to date.", "All # apps are up to date."]);

/** The list with no apps yet, as a new person first sees it. */
export const emptyLine = () => "Upkeep can find the apps already on this computer, or add one by name, repo or link.";

/** The first run's short list of what Upkeep keeps current, under its heading; and the hint while Add app is open. */
export const FIRST_RUN = {
	get keepsTitle() {
		return "Upkeep keeps these current:";
	},
	get keepsReleases() {
		return "Apps you got from GitHub, GitLab or Codeberg";
	},
	get keepsFiles() {
		return "AppImages, .deb and .rpm files, and programs built from source";
	},
	get keepsSystem() {
		return "Your system's own updates, when you turn them on";
	},
};

/** The empty-filter message; the text is quoted exactly as typed after trimming by the caller. */
export const noMatch = (text: string) => `No app matches "${text}".`;

/**
 * The quiet line on a working row: how long it has printed nothing, and when its step's own limit ends it. It states
 * the two facts and never says stuck: many steps (tar, git, a health poll) are silent by design.
 */
export const quietLine = (m: number, n: number | null) =>
	n === null ? `No output for ${m} min.` : `No output for ${m} min. It stops on its own in ${n} min.`;

/** The text in a row's status cell. While working, the stem shows it beside the stem. */
export function statusText(app: AppState): string {
	switch (app.status) {
		case "checking":
			return "Checking";
		case "ready":
			return "Ready";
		case "fresh":
			return app.restartToApply ? finishLine(app) : "Fresh";
		case "manual":
			return "By hand";
		case "held":
			if (app.paused) {
				return `Paused until ${shortDate(app.paused)}`;
			}

			if (app.skipped) {
				return `Skipping ${app.skipped}`;
			}

			if (!app.settles) {
				return "Held";
			}

			return isToday(app.settles) ? `Offered at ${shortTime(app.settles)}` : `Offered from ${shortDate(app.settles)}`;
		case "problem":
			return "Needs a look";
		case "missing":
			return "Not found";
		case "queued":
			return app.downloaded ? "Waiting, downloaded" : "Waiting";
		case "working":
			return workingText(app.stage, app.stagePct, app.size);
		case "done":
			return app.restartToApply ? finishLine(app) : `Updated to ${app.installed ?? app.latest ?? ""}`;
		case "failed":
			return "Failed";
		case "rolled_back":
			return `Put back ${app.installed ?? ""}`;
		case "stopped":
			return "Stopped";
		default:
			// Every status has its case above; one a newer engine adds reads as nothing.
			app.status satisfies never;

			return "";
	}
}

/** "12.1 of 30 MB": the received part in the total's own unit, derived from the percent. */
function partOf(pct: number, total: number): string {
	const whole = formatBytes(total);
	const unit = whole.split(" ")[1] ?? "B";
	const scale = 1000 ** Math.max(0, ["B", "kB", "MB", "GB", "TB"].indexOf(unit));

	return `${oneDecimal((total * pct) / 100 / scale)} of ${whole}`;
}

/** The status cell while an app works: the stage's verb, or for a download the percent, or the received part of the total when the size is known. */
export function workingText(stage: Stage | undefined, pct: number | null | undefined, size?: number): string {
	switch (stage) {
		case "backup":
			return "Backing up";
		case "build":
			return "Building";
		case "install":
			return "Installing";
		case "verify":
			return "Verifying";
		default:
			if (pct === null || pct === undefined) {
				return "Downloading";
			}

			return size !== undefined ? `Downloading ${partOf(pct, size)}` : `Downloading ${Math.round(pct)}%`;
	}
}

/** "1 failed", in the language shown; the summary marks the part equal to this with the failure colour. */
const failedCount = (n: number) => plural(n, ["# failed", "# failed"]);

/** The failed part of a run's summary as resultCounts words it, or null when nothing failed. */
export function failedPart(results: ReadonlyArray<{ result: RunResult["result"] }>): string | null {
	const failed = results.filter((r) => r.result === "failed").length;

	return failed === 0 ? null : failedCount(failed);
}

/** The put back part of a run's summary ("1 put back"), or null when no app was put back on its old version. */
export function putBackPart(results: ReadonlyArray<{ result: RunResult["result"] }>): string | null {
	const n = results.filter((r) => r.result === "rolled_back").length;

	return n === 0 ? null : plural(n, ["# put back", "# put back"]);
}

/**
 * Whether a failure is about writing the app list, so the pane can offer to open apps.toml. The file name is the
 * same in every language and in the engine's own English messages, so it is what is looked for.
 */
export const aboutManifest = (failure: string | null | undefined) => Boolean(failure?.includes("apps.toml"));

/** "3 updated, 1 put back, 1 failed": the run summary sentence in the header, worded as History words the run. */
export function resultCounts(results: ReadonlyArray<{ result: RunResult["result"] }>): string {
	return historyCounts(results);
}

/** "3 updated, 1 put back, 1 failed": a run's counts, in History and the live header alike. An app put back safely on
 * its old version is counted apart from a failure, as its row says Put back. */
export function historyCounts(results: ReadonlyArray<{ result: RunResult["result"] }>): string {
	const count = (r: RunResult["result"]) => results.filter((x) => x.result === r).length;
	const parts = [plural(count("updated"), ["# updated", "# updated"])];

	if (count("rolled_back") > 0) {
		parts.push(plural(count("rolled_back"), ["# put back", "# put back"]));
	}

	if (count("failed") > 0) {
		parts.push(failedCount(count("failed")));
	}

	return parts.join(", ");
}

/** "Step 3 of 5": where the working stage sits on a row's step track; index counts from 1. */
export const stepOf = (index: number, total: number) => `Step ${index} of ${total}`;

/** A History run's sentence; a retry says so first. */
export const runSentence = (rows: ReadonlyArray<{ result: RunResult["result"]; retry?: boolean }>) =>
	`${rows.some((r) => r.retry) ? "Retry: " : ""}${historyCounts(rows)}`;

/** The line shown when saving apps.toml fails. The reason comes from the engine, so it has no final stop. */
export const tomlWriteFailed = (reason: string) => `Could not write apps.toml: ${reason}. Nothing was changed.`;

export type SentenceInput = {
	run: RunState;
	ready: number;
	problems: number;
	currentName: string | null;
	notStarted?: number;
	/** How many apps the list holds; zero says so instead of calling an empty list fresh. */
	total?: number;
};

/** The phone footer's one run line: the working app and its place in the queue; index counts from 1, as the engine sends it. */
export const runPosition = (name: string, index: number, total: number) => `${name}, ${index} of ${total}`;

/** The one-line state of the whole list in the header. A run phase wins over ready and problem counts; an empty list says so, and a list with nothing to do says everything is fresh. */
export function stateSentence({ run, ready, problems, currentName, notStarted = 0, total }: SentenceInput): string {
	if (run.phase === "checking") {
		return `Checking ${run.index} of ${run.total}`;
	}

	if (run.phase === "installing") {
		return `${run.retry ? "Retrying" : "Installing"} ${currentName ?? ""}, ${run.index} of ${run.total}`;
	}

	if (run.phase === "summary") {
		return (
			resultCounts(run.results) + (notStarted > 0 ? `, ${plural(notStarted, ["# not started", "# not started"])}` : "")
		);
	}

	if (total === 0) {
		return "No apps yet";
	}

	if (ready > 0) {
		return plural(ready, ["# update ready", "# updates ready"]);
	}

	if (problems > 0) {
		return plural(problems, ["# needs a look", "# need a look"]);
	}

	return "Everything is fresh";
}

/** Add app and Remove from Upkeep, as the add-app view spec writes them. */
export const ADD = {
	get button() {
		return "Add app";
	},
	get title() {
		return "Add an app";
	},
	get label() {
		return "App name, repo, link or file";
	},
	get placeholder() {
		// @wc-include
		return "fd, or owner/repo";
	},
	get find() {
		return "Find";
	},
	get runs() {
		return "Updates by running";
	},
	get finding() {
		return "Finding";
	},
	get hint() {
		return "Type an app's name, paste a repo such as sharkdp/fd or a GitHub, GitLab or Codeberg link, or drop a file anywhere on this window.";
	},
	get pick() {
		return "Choose a file";
	},
	get scan() {
		return "Scan this computer";
	},
	get scanning() {
		return "Scanning";
	},
	get lookingRelease() {
		return "Looking at the latest release";
	},
	get lookingDisk() {
		return "Looking through ~/.local/bin, ~/Applications, ~/bin, ~/AppImages and your menu entries, and asking uv, pipx, npm and cargo";
	},
	get asset() {
		return "Asset";
	},
	get installedAt() {
		return "Install to";
	},
	/** The disclosure over the engine's full account of how a found app was matched. */
	get whyMore() {
		return "Why?";
	},
	get notInstalled() {
		return "Not installed";
	},
	get add() {
		return "Add to Upkeep";
	},
	get nothingNew() {
		return "Nothing new found.";
	},
	/** Under an empty scan: the folders are SCAN_DIRS in the engine's discover.ts, and change with it. */
	get lookedIn() {
		return "Upkeep looked in ~/.local/bin, ~/Applications, ~/bin and ~/AppImages, at the AppImages your menu entries start, and at what uv, pipx, npm and cargo installed. An AppImage kept anywhere else can be dropped on this window.";
	},
	get tickToAdd() {
		return "Tick an app to add it.";
	},
	/** On the card of a file that is a listed app's new place. */
	get correctPath() {
		return "Correct the path";
	},
	get pasteRepo() {
		return "Paste its repo";
	},
	get drop() {
		return "Drop to add it to Upkeep";
	},
	get unreadable() {
		return "Could not read where that file is. Use Choose a file.";
	},
	get slow() {
		return "That took too long. Try again.";
	},
	get remove() {
		return "Remove from Upkeep";
	},
	get removeYes() {
		return "Remove";
	},
	get keep() {
		return "Keep";
	},
	get waitRun() {
		return "Wait for the run to finish.";
	},
} as const;

/** Notice after one app was added. */
export const addedOne = (name: string) => `Added ${name}.`;

/** Notice after a batch of added apps, singular and plural. */
export const addedMany = (n: number) => plural(n, ["Added # app.", "Added # apps."]);

/** Heading over scan results. */
export const foundApps = (n: number) => plural(n, ["Found # app not in the list", "Found # apps not in the list"]);

/** Button text for adding the ticked scan results. */
export const addApps = (n: number) => plural(n, ["Add # app", "Add # apps"]);

/** The confirmation question before removing; says the app itself stays installed. */
export const removeAsk = (name: string) => `Remove ${name} from the list? The app itself stays installed.`;

/** The same question for an app whose file is gone: nothing of it is known to stay installed, so nothing is promised. */
export const removeGoneAsk = (name: string) => `Remove ${name} from the list?`;

/** Notice after a listed app's path was corrected to where its file is now. */
export const pathCorrected = (name: string) => `Corrected the path of ${name}.`;

/** Notice after an app was removed from the list. */
export const removedNote = (name: string) => `Removed ${name}.`;

/** Above an app's log when this window has no lines for it yet and shows its last run's, read from that run's file. */
export const pastRunLog = (when: string) => `From the last run, ${when}.`;

/** Restart now, for an app whose table says how to restart it. */
export const RESTART = {
	get now() {
		return "Restart now";
	},
	get yes() {
		return "Restart";
	},
	get notNow() {
		return "Not now";
	},
} as const;

/** The question before Upkeep closes apps to reopen them; unsaved work is the cost. */
export const restartAsk = (names: Array<string>) =>
	names.length === 1
		? `${names[0]} will close and reopen. Unsaved work in it is lost.`
		: `${names.join(", ")} will close and reopen. Unsaved work in them is lost.`;

/** The Restart to finish group's button: restarts every app in it whose table says how. */
export const restartAllLabel = (names: Array<string>) =>
	names.length === 1 ? `Restart ${names[0]} now` : plural(names.length, ["Restart # apps now", "Restart # apps now"]);

/** Notice after a restart worked. */
export const restartedNote = (names: Array<string>) => `Restarted ${names.join(", ")}.`;

/** The built-in window frame and About. */
export const WIN = {
	get close() {
		return "Close";
	},
	get minimize() {
		return "Minimize";
	},
	get maximize() {
		return "Maximize";
	},
	get restore() {
		return "Restore";
	},
	get group() {
		return "Window";
	},
	get frame() {
		return "Window frame";
	},
	get frameOwn() {
		return "Built in";
	},
	get frameSystem() {
		return "System";
	},
	get frameHelp() {
		return "Built in puts the title bar inside Upkeep's own header. System uses the desktop's.";
	},
	get buttons() {
		return "Window buttons";
	},
	get buttonsAuto() {
		return "Follow the desktop";
	},
	get buttonsLeft() {
		return "Left";
	},
	get buttonsRight() {
		return "Right";
	},
	get corners() {
		return "Window corners";
	},
	get cornersRounded() {
		return "Rounded";
	},
	get cornersSquare() {
		return "Square";
	},
	get cornersHelp() {
		return "A rounded window has no shadow from the desktop.";
	},
	get acceleration() {
		return "Use hardware acceleration";
	},
	get accelerationHint() {
		return "Draws the window with the graphics card. Off, Upkeep uses the processor and leaves the graphics card's memory to other apps. Takes effect the next time Upkeep starts.";
	},
	get accelerationRestart() {
		return "Quit Upkeep and open it again to use this.";
	},
	get about() {
		return "About";
	},
	get word() {
		return "UPKEEP";
	},
	get tagline() {
		return "Keeps the apps your package manager misses up to date.";
	},
	get whatsNew() {
		return "What's new";
	},
	get reportBug() {
		return "Report a bug";
	},
	get onGitHub() {
		return "Upkeep on GitHub";
	},
} as const;

/** Uninstall, at the end of Settings, under About. */
export const UNINSTALL = {
	get button() {
		return "Uninstall Upkeep";
	},
	get ask() {
		return "Uninstall Upkeep? Its menu entry, its login entry and the upkeep command go with it. The apps it keeps up to date stay installed, but the menu entries it made for AppImages go too.";
	},
	get purge() {
		return "Also delete Upkeep's settings, app list, history, restore points and saved source edits";
	},
	get yes() {
		return "Uninstall";
	},
	get keep() {
		return "Keep Upkeep";
	},
	get closing() {
		return "Uninstalling. Upkeep closes now.";
	},
};

/** Settings, Browser access, and the lines a browser shows where a window-only control would be. */
export const BROWSER = {
	get group() {
		return "Browser access";
	},
	get setting() {
		return "Open Upkeep in a browser";
	},
	get hint() {
		return "A browser signed in this way shows this window and does its update work, installs, restarts and administrator steps included.";
	},
	/** The one plain line under Browser access; hint is its More. */
	get short() {
		return "Use Upkeep from a web browser on this PC or another device. Turn on to get a sign-in link.";
	},
	get listen() {
		return "Reachable from";
	},
	get local() {
		return "This PC only";
	},
	get network() {
		return "Devices on my network";
	},
	get networkWarn() {
		return "Devices on your network connect over plain http, so anyone else on that network can read what passes, the sign-in link included. Use it on a network you trust, or reach Upkeep through a proxy with https.";
	},
	get port() {
		return "Port";
	},
	get portProblem() {
		return "Pick a port from 1024 to 65535.";
	},
	get starting() {
		return "Starting…";
	},
	get address() {
		return "Address through a proxy (optional)";
	},
	get addressHelp() {
		return "The address a reverse proxy, or a name on your network, serves Upkeep at. Upkeep then accepts sign-ins from it. The proxy has to pass WebSockets through, and a proxy on another machine needs Devices on my network.";
	},
	/** The one plain line under the proxy address; addressHelp is its More. */
	get addressShort() {
		return "Only needed when a proxy serves Upkeep at its own address.";
	},
	get addressProblem() {
		return "Give a whole address with no path, like https://upkeep.example.com.";
	},
	get link() {
		return "Sign-in link";
	},
	get copyLink() {
		return "Copy link";
	},
	get newLink() {
		return "New link";
	},
	get showQr() {
		return "Show QR code";
	},
	get hideQr() {
		return "Hide QR code";
	},
	get qrLabel() {
		return "QR code of the sign-in link";
	},
	get qrHint() {
		return "Scan it with a phone's camera to open the link there. Anyone who sees it can sign in too.";
	},
	get tryAgain() {
		return "Try again";
	},
	get newLinkFailed() {
		return "The new link could not be saved, so the old one still works.";
	},
	get addElsewhere() {
		return "Add apps in Upkeep's window on the PC.";
	},
	get menuElsewhere() {
		return "Change this in Upkeep's window on the PC.";
	},
	get newLinkHelp() {
		return "Makes a new sign-in link and signs out every browser, yours included; this window stays. Press it when the link may have leaked, such as in a chat or on a lost phone, then open the new link on each device you still want.";
	},
	get elsewhere() {
		return "Change browser access in Upkeep's window on the PC.";
	},
	get generalElsewhere() {
		return "Start at login and the upkeep command are set in Upkeep's window on the PC.";
	},
	get systemInstallElsewhere() {
		return "Installing system updates from Upkeep is turned on or off in its window on the PC.";
	},
	get setupElsewhere() {
		return "Opening the app list, Export and Import work only in Upkeep's window on the PC.";
	},
	get uninstallElsewhere() {
		return "Uninstall Upkeep from its window on the PC.";
	},
};

/** Browser access could not listen: another program holds the port. */
export const browserPortTaken = (port: number) => `Port ${port} is in use by another program. Pick another port.`;

/** Browser access could not start for another reason; detail is the system's error code, as data. */
export const browserFailed = (detail: string) => `Browser access could not start: ${detail}`;

/** How many browsers are connected right now. */
export const browsersNow = (n: number) => `Browsers connected now: ${n}`;

/** The page a browser shows when it is not signed in to Upkeep, one paragraph per reason. */
export const SIGNIN = {
	get title() {
		return "Sign in to Upkeep";
	},
	get lostTitle() {
		return "Upkeep is not answering";
	},
	get wrongLinkTitle() {
		return "This link no longer works";
	},
	get waitTitle() {
		return "Sign-ins are paused";
	},
	get signedOutTitle() {
		return "This browser was signed out";
	},
	get unknownAddressTitle() {
		return "This address is not set up";
	},
	/** The lost page's one action: ask Upkeep now instead of waiting for the next try. */
	get tryNow() {
		return "Try now";
	},
	/** The field on a page a new link fixes: a phone pastes the link instead of retyping the address. */
	get pasteLabel() {
		return "Paste the new link";
	},
	get open() {
		return "Open";
	},
	get pasteRefused() {
		return "This is not a sign-in link for this Upkeep. Copy the link from Upkeep's Settings, under Browser access.";
	},
	get noLink() {
		return "Open the sign-in link from Upkeep's Settings, under Browser access, on the PC where Upkeep runs. The link signs this browser in.";
	},
	get wrongLink() {
		return "Open Upkeep on the PC, go to Settings, Browser access, and copy the new link.";
	},
	get wait() {
		return "Too many wrong links in 10 minutes. Upkeep takes no sign-ins for 10 minutes. Browsers already signed in keep working.";
	},
	get signedOut() {
		return "A new sign-in link was made, or browser access was turned off. Open Upkeep on the PC, go to Settings, Browser access, and copy the new link.";
	},
	get unknownAddress() {
		return "Upkeep does not accept sign-ins at this address. Use the link from Settings, or add this address in Settings, Browser access, Address through a proxy.";
	},
	get lost() {
		return "Upkeep may have quit or restarted, or the PC may be asleep. This page tries again every few seconds and opens Upkeep when it answers.";
	},
};

/** Upkeep's own update: the row above the list, and its switch in Settings. */
export const SELF = {
	get elsewhere() {
		return "Update Upkeep from its window on the PC.";
	},
	get available() {
		return "A new version of Upkeep is ready.";
	},
	get preparing() {
		return "Downloading the new version and testing that it starts";
	},
	get ready() {
		return "Restart Upkeep to finish.";
	},
	get restarting() {
		return "Restarting Upkeep";
	},
	get update() {
		return "Update Upkeep";
	},
	get again() {
		return "Try again";
	},
	get restart() {
		return "Restart now";
	},
	get dismiss() {
		return "Dismiss";
	},
	get busy() {
		return "Finish what is running first.";
	},
	get auto() {
		return "Update Upkeep automatically";
	},
	get autoHelp() {
		return "Installs a new version of Upkeep while it sits in the tray, and restarts it. Off: Upkeep tells you and waits.";
	},
} as const;

/** The row's sentence on the first start of a new version. */
export const selfUpdated = (version: string) => `Upkeep was updated to ${version}.`;

/** Settings, in place of the automatic-update switch, when a package manager installed this copy. */
export const selfManaged = (by: string) => `Upkeep's own updates come from ${by}.`;

/** Settings, in place of the Uninstall button, when a package manager installed this copy. */
export const uninstallManaged = (by: string) => `${by} installed Upkeep, so remove it with ${by}.`;

/** The row's sentence after the start script put the version before back. */
export const selfRolledBack = (version: string) =>
	`Upkeep ${version} would not start, so the version before it was put back.`;

/** The System group: the system's own pending updates, read-only unless installing is switched on. Flatpak anywhere; packages from Update Manager on Linux Mint, else apt, dnf, pacman or zypper. */
export const SYS = {
	get setting() {
		return "Show system updates";
	},
	get settingHelp() {
		return "Lists your system's own pending updates: Flatpak apps and runtimes, Snaps, Cinnamon's applets, desklets, extensions and themes, and the packages your package manager would install (Update Manager on Linux Mint, else apt, dnf, pacman or zypper). Not counted in the tray number.";
	},
	/** The one plain line under Show system updates; settingHelp is its More. */
	get settingShort() {
		return "Shows the system's own updates, such as Flatpak apps and packages, in their own group.";
	},
	get group() {
		return "System";
	},
	get open() {
		return "Open Update Manager";
	},
	get mintOnly() {
		return "No package list Upkeep can read is installed (Update Manager, apt, dnf, pacman or zypper). Flatpak updates still show here.";
	},
	get noFlatpak() {
		return "Flatpak is not installed, so only package updates are listed.";
	},
	get checking() {
		return "Checking system updates";
	},
	get none() {
		return "No system updates.";
	},
	get newBuild() {
		// @wc-include
		return "new build";
	},
	get restartNote() {
		return "Needs a restart after it installs.";
	},
	/** A firmware row whose device takes the new version only after a restart; Upkeep never restarts. */
	get restartNeeded() {
		return "Restart needed";
	},
	get snapshotSetting() {
		return "Take a snapshot before system updates";
	},
	get snapshotHintTimeshift() {
		return "Uses Timeshift. One is taken before system updates install, unless the newest snapshot is under 6 hours old; in btrfs mode, always. Upkeep keeps its own 3 newest and never deletes yours.";
	},
	get snapshotHintSnapper() {
		return "Uses Snapper: a pair of snapshots before and after system updates install. Snapper's own cleanup removes old ones.";
	},
	/** The one plain line under the snapshot switch; the tool's hint is its More. */
	get snapshotShort() {
		return "Takes a restore point of the system first.";
	},
	/** The line while the snapshot before a System install is being taken; it can take minutes. */
	get snapshotTaking() {
		return "Taking a snapshot";
	},
	/** After a failed snapshot's sentence: the question, with its two answers. */
	get snapshotGoOn() {
		return "Install the system updates anyway?";
	},
	get snapshotGo() {
		return "Install anyway";
	},
	get snapshotStop() {
		return "Stop";
	},
	/** History's result for the snapshot row when one was taken. */
	get snapshotTaken() {
		return "Taken";
	},
	/** The command sheet's line when firmware is ticked: fwupd asks polkit, not sudo. */
	get confirmFirmware() {
		return "Firmware updates may ask for your password in the system's own window.";
	},
	get installSetting() {
		return "Install system updates from Upkeep";
	},
	get installSettingHelp() {
		return "Tick rows in the System group and install them from there. Kernels and the NVIDIA driver stay with the system's own updater, because both need a restart. Packages and Snaps install through sudo, which must not ask for a password.";
	},
	/** The one plain line under Install system updates; installSettingHelp is its More. */
	get installSettingShort() {
		return "Install them here instead of in the system's own updater.";
	},
	get confirmIntro() {
		return "Upkeep runs these commands, in this order:";
	},
	get confirmRoot() {
		return "The commands that start with sudo need administrator rights and run as root.";
	},
	get confirmYes() {
		return "Install now";
	},
	get confirmNo() {
		return "Not now";
	},
	get dismiss() {
		return "Done";
	},
	/** A ticked row's place in a System install, then its result. */
	state: {
		get queued() {
			return "Waiting";
		},
		get working() {
			return "Installing";
		},
		get done() {
			return "Installed";
		},
		get failed() {
			return "Failed";
		},
	} satisfies Record<SystemOutcome["status"], string>,
	/** Cinnamon's updater updates a whole spice type at once, so a spice row says so. */
	spiceNote: {
		get applet() {
			return "Installs with every Cinnamon applet that has an update.";
		},
		get desklet() {
			return "Installs with every Cinnamon desklet that has an update.";
		},
		get extension() {
			return "Installs with every Cinnamon extension that has an update.";
		},
		get theme() {
			return "Installs with every Cinnamon theme that has an update.";
		},
	},
	type: {
		get security() {
			return "Security";
		},
		get package() {
			return "Package";
		},
		get kernel() {
			return "Kernel";
		},
		get driver() {
			return "Driver";
		},
		get app() {
			return "Flatpak app";
		},
		get runtime() {
			return "Flatpak runtime";
		},
		get applet() {
			return "Cinnamon applet";
		},
		get desklet() {
			return "Cinnamon desklet";
		},
		get extension() {
			return "Cinnamon extension";
		},
		get theme() {
			return "Cinnamon theme";
		},
		get snap() {
			return "Snap";
		},
		get firmware() {
			return "Firmware";
		},
	} satisfies Record<SystemRow["type"], string>,
} as const;

/** The group's subline: when it was checked, or that a check is under way. */
export function systemChecked(relative: string | null, checking: boolean, source = "Update Manager"): string {
	if (checking) {
		return `From ${source}, checking`;
	}

	return relative ? `From ${source}, checked ${relative}` : `From ${source}`;
}

/** True when the problem is a missing command that starts with the tool name; the arguments after the name do not matter. */
const absentTool = (problem: SystemState["problem"], tool: string) =>
	problem?.code === "missing" && problem.command.startsWith(tool);

/** True on a system without Linux Mint's Update Manager: no package list, no button for it, and nothing wrong. */
export const noMint = (problem: SystemState["problem"]) => absentTool(problem, "mintupdate-cli");

/** A source this system simply does not have is said quietly, not as a fault. Null when the problem is a real one. */
export function systemAbsent(problem: SystemState["problem"]): string | null {
	if (noMint(problem)) {
		return SYS.mintOnly;
	}

	return absentTool(problem, "flatpak") ? SYS.noFlatpak : null;
}

/** Who answered the System group's package rows, as the subline names it; Flatpak alone when no package list did. */
export const PACKAGES_FROM = {
	get mint() {
		return "Update Manager";
	},
	get apt() {
		return "apt";
	},
	get dnf() {
		return "dnf";
	},
	get pacman() {
		return "pacman";
	},
	get zypper() {
		return "zypper";
	},
} satisfies Record<NonNullable<SystemState["packages"]>, string>;

/** The sources the System group read beside the package list, by name, for its subline. */
export const ALSO_FROM = {
	get snap() {
		return "Snap";
	},
	get cinnamon() {
		return "Cinnamon";
	},
	get firmware() {
		return "fwupd";
	},
};

/**
 * The subline's "From …" names: the package list (or Flatpak when there is none), then Snap, Cinnamon and fwupd when the
 * group holds their rows, joined the way the language joins a list. On Linux Mint, Update Manager already shows
 * Cinnamon's spices, so it is not named twice.
 */
export function systemSources(packages: SystemState["packages"], rows: Array<{ source: string }>): string {
	const names = [packages ? PACKAGES_FROM[packages] : "Flatpak"];

	if (rows.some((r) => r.source === "snap")) {
		names.push(ALSO_FROM.snap);
	}

	if (packages !== "mint" && rows.some((r) => r.source === "cinnamon")) {
		names.push(ALSO_FROM.cinnamon);
	}

	if (rows.some((r) => r.source === "firmware")) {
		names.push(ALSO_FROM.firmware);
	}

	return new Intl.ListFormat(language.locale, { type: "conjunction" }).format(names);
}

/** Sentence for a System list problem. A missing tool says so; a failed read names the source and appends the detail when there is one. */
export function systemProblem(problem: NonNullable<SystemState["problem"]>): string {
	if (problem.code === "missing") {
		return `${problem.command} is not installed, so this part of the list is empty.`;
	}

	const tool = problem.command.split(" ")[0] ?? "";

	const source =
		tool === "flatpak"
			? "Flatpak"
			: tool === "cinnamon-spice-updater"
				? ALSO_FROM.cinnamon
				: tool === "fwupdmgr"
					? ALSO_FROM.firmware
					: tool === "apt" || tool === "dnf" || tool === "zypper"
						? tool
						: tool === "checkupdates" || tool === "pacman"
							? "pacman"
							: PACKAGES_FROM.mint;

	return problem.detail ? `Could not read the ${source} list: ${problem.detail}` : `Could not read the ${source} list.`;
}

/** The NVIDIA runtime warning; the version is the one the driver needs. */
export const glLine = (version: string) =>
	`Flatpak apps cannot use the GPU until the NVIDIA ${version} runtime is installed. A Flatpak update installs it.`;

/** The System command sheet's last line when apps are ticked too: they install once the commands finish. */
export function systemThenApps(n: number): string {
	return plural(n, ["Then Upkeep installs the # ticked app.", "Then Upkeep installs the # ticked apps."]);
}

/** The command sheet's line when a snapshot is taken first; the tool is Timeshift or Snapper. */
export const systemConfirmSnapshot = (tool: string) => `Upkeep takes a ${tool} snapshot first.`;

/** The same for Timeshift in rsync mode, which takes none when its newest snapshot is under 6 hours old. */
export const systemConfirmSnapshotFresh = (tool: string) =>
	`Upkeep takes a ${tool} snapshot first, unless one is under 6 hours old.`;

/** The line over a finished System install's results. */
export const systemSummary = (done: number, all: number) => `Installed ${done} of ${all}.`;

/** A row from a package list Upkeep only reads, while installing is on: the system's own tool installs it. */
export const systemToolNote = (tool: string) => `Install it with ${tool}.`;

/** The "Check for updates" choices, in the order Settings lists them. */
export const CHECK_EVERY = [
	{
		v: "6h",
		get label() {
			return "Every 6 hours";
		},
	},
	{
		v: "daily",
		get label() {
			return "Once a day";
		},
	},
	{
		v: "ask",
		get label() {
			return "Only when I ask";
		},
	},
] as const satisfies ReadonlyArray<{
	v: Settings["checkEvery"];
	label: string;
}>;

/** The waits Settings offers before a new release is offered, in days. */
export const WAIT_DAYS = [
	{
		v: 0,
		get label() {
			return "Off";
		},
	},
	{
		v: 1,
		get label() {
			// @wc-include
			return "1 day";
		},
	},
	{
		v: 3,
		get label() {
			// @wc-include
			return "3 days";
		},
	},
	{
		v: 7,
		get label() {
			// @wc-include
			return "7 days";
		},
	},
] as const satisfies ReadonlyArray<{ v: Settings["waitDays"]; label: string }>;

/** The pauses a row's pane offers, in days. A month is 30 days, so every pause is a plain count. */
export const PAUSE_DAYS = [
	{
		v: 7,
		get label() {
			// @wc-include
			return "1 week";
		},
	},
	{
		v: 14,
		get label() {
			// @wc-include
			return "2 weeks";
		},
	},
	{
		v: 30,
		get label() {
			// @wc-include
			return "1 month";
		},
	},
] as const;

/** The Cleanup tab: a fixed list of caches and leftovers, each deleted only after it is ticked and reviewed. */
export const CLEAN = {
	get tab() {
		return "Cleanup";
	},
	get setting() {
		return "Show Cleanup";
	},
	get settingHelp() {
		return "Adds a Cleanup tab. It measures caches and leftovers, and deletes only what you tick and then confirm.";
	},
	get devSetting() {
		return "Include developer caches";
	},
	get devSettingHelp() {
		return "The uv, bun, npm and pip download caches. They come back as downloads the next time a build needs them.";
	},
	get intro() {
		return "Upkeep deletes only what you tick, after one more look.";
	},
	get measure() {
		return "Measure again";
	},
	get measuring() {
		return "Measuring";
	},
	get notMeasured() {
		return "Not measured yet.";
	},
	get nothing() {
		return "Nothing to clean.";
	},
	get root() {
		return "Needs administrator";
	},
	get newerCopy() {
		return "This copy is newer than the installed file.";
	},
	get tickOne() {
		return "Tick something to clean.";
	},
	get reviewTitle() {
		return "Delete these?";
	},
	get commands() {
		return "Upkeep runs these commands:";
	},
	get back() {
		return "Back";
	},
	get dismiss() {
		return "Done";
	},
	get cleaned() {
		return "Cleaned";
	},
	group: {
		get safe() {
			return "Caches and leftovers";
		},
		get choice() {
			return "Your call";
		},
		get shown() {
			return "Shown only";
		},
	},
	undo: {
		get regrows() {
			return "Comes back on its own";
		},
		get redownload() {
			return "Downloads again";
		},
		get none() {
			return "Cannot be undone";
		},
	},
	state: {
		get queued() {
			return "Waiting";
		},
		get working() {
			return "Cleaning";
		},
		get done() {
			return "Cleaned";
		},
		get skipped() {
			return "Skipped";
		},
		get failed() {
			return "Failed";
		},
	} satisfies Record<CleanupOutcome["status"], string>,
	name: {
		get thumbnails() {
			return "Thumbnails";
		},
		get trash() {
			return "Trash";
		},
		get leftovers() {
			return "Upkeep's leftover copies";
		},
		get "restore-points"() {
			return "Restore points";
		},
		get "apt-cache"() {
			return "Downloaded packages";
		},
		get "flatpak-gl"() {
			return "Old NVIDIA runtimes for Flatpak";
		},
		get autoremove() {
			return "Packages nothing needs";
		},
		get uv() {
			// @wc-include
			return "uv cache";
		},
		get bun() {
			// @wc-include
			return "bun cache";
		},
		get npm() {
			// @wc-include
			return "npm cache";
		},
		get pip() {
			// @wc-include
			return "pip cache";
		},
		get tmp() {
			return "Temporary files (/tmp)";
		},
		get journal() {
			return "System logs";
		},
		get kernels() {
			return "Old kernels";
		},
		get timeshift() {
			return "Timeshift snapshots";
		},
		get browser() {
			return "Browser caches";
		},
		get playwright() {
			return "Playwright browsers";
		},
		get "hand-backups"() {
			return "Backup copies beside your apps";
		},
		get "upkeep-cache"() {
			return "Upkeep's own cache";
		},
	} satisfies Record<CleanupId, string>,
	what: {
		get thumbnails() {
			return "Small previews of pictures and videos. The file manager makes them again when it needs them.";
		},
		get trash() {
			return "Files you deleted in the file manager, in your home folder's Trash.";
		},
		get leftovers() {
			return "Copies Upkeep left beside an app when an install was cut off.";
		},
		get "restore-points"() {
			return "Upkeep's copies of replaced app versions. Deleting one means that version can no longer be put back.";
		},
		get "apt-cache"() {
			return "Package files apt keeps after installing them. apt downloads them again if it needs them.";
		},
		get "flatpak-gl"() {
			return "Flatpak GPU runtimes for NVIDIA driver versions no longer installed.";
		},
		get autoremove() {
			return "Packages apt installed as dependencies that nothing uses now.";
		},
		get uv() {
			return "Downloaded and built Python packages. Tools already installed keep working.";
		},
		get bun() {
			return "Downloaded JavaScript packages for bun.";
		},
		get npm() {
			return "Downloaded JavaScript packages for npm.";
		},
		get pip() {
			return "Downloaded Python packages for pip.";
		},
		get tmp() {
			return "The system clears this folder by itself, on most systems at every restart.";
		},
		get journal() {
			return "The system keeps these under the size its journald setting allows.";
		},
		get kernels() {
			return "Remove older ones with the system's own updater. On Linux Mint: Update Manager, View, Linux kernels.";
		},
		get timeshift() {
			return "Timeshift and its own schedule manage these. Delete one from Timeshift.";
		},
		get browser() {
			return "Clear these from the browser's own settings. Deleting them while it runs can break it.";
		},
		get playwright() {
			return "Test browsers that projects pin by version.";
		},
		get "hand-backups"() {
			return "Copies made by hand or by another tool. Upkeep leaves them alone.";
		},
		get "upkeep-cache"() {
			return "Saves GitHub lookups. Upkeep clears its downloads at the start of every run.";
		},
	} satisfies Record<CleanupId, string>,
} as const;

/** A shown kernel item's facts: the running kernel, and the newest when it is another. */
export const kernelsLine = (running: string, newest: string) =>
	running === newest ? `Running ${running}.` : `Running ${running}, newest installed ${newest}.`;

/** A shown Timeshift item's facts. */
export const snapshotsLine = (count: number, newest: string) =>
	`${plural(count, ["# snapshot.", "# snapshots."])} ${newestLine(newest)}`;

/** The newest snapshot, after the count. */
const newestLine = (newest: string) => `Newest ${newest}.`;

/** How many hand-made copies a shown item counted. */
export const copiesLine = (count: number) => plural(count, ["# copy.", "# copies."]);

/** When the list was last measured. */
export const measuredLine = (relative: string) => `Measured ${relative}`;

/** The footer button that opens the review: what the ticks free. */
export const reviewLabel = (size: string) => `Review ${size}`;

/** The review sheet's button, naming what it deletes. */
export const deleteLabel = (size: string) => `Delete ${size}`;

/** The review sheet's total line. */
export const totalLine = (size: string) => `${size} in all.`;

/** The review sheet's line naming what cannot come back. */
export const finalLine = (names: Array<string>) =>
	`Cannot be undone: ${new Intl.ListFormat(language.locale, { type: "conjunction" }).format(names)}.`;

/** The field label for removing packages; word is the literal word to type, never translated. */
export const typeLabel = (word: string) => `Type ${word} to also remove packages`;

/** A finished cleanup's line. */
export const freedLine = (size: string) => `Freed ${size}.`;

/** A History row for a cleanup: what it freed. */
export const freedShort = (size: string) => `${size} freed`;

/** What happens when a run ends: the choice beside the run controls, its countdown and why it did not happen. */
export const WHEN = {
	get label() {
		return "When done";
	},
	get nothing() {
		return "Nothing";
	},
	get quit() {
		return "Quit Upkeep";
	},
	get suspend() {
		return "Suspend";
	},
	get poweroff() {
		return "Shut down";
	},
	get cancel() {
		return "Cancel";
	},
	get notSuspended() {
		return "The PC was not suspended.";
	},
	get notShutDown() {
		return "The PC was not shut down.";
	},
	get failed() {
		return "An app did not update.";
	},
	get stopped() {
		return "The run was stopped.";
	},
	get system() {
		return "A System update failed.";
	},
};

/** The countdown to a suspend after a run, in whole seconds. */
export const suspendIn = (n: number) => `Suspending in ${n} s`;

/** The countdown to a shut-down after a run, in whole seconds. */
export const shutDownIn = (n: number) => `Shutting down in ${n} s`;

/** logind refused the call; its own words follow, untranslated. */
export const refusedText = (detail: string) => `The system refused: ${detail}`;

/** The notes reader: its Settings block and its box in an app's pane. */
export const READER = {
	get setting() {
		return "Read release notes with a model";
	},
	/** Says what is sent and when, and that asking can load a model. */
	get hint() {
		return "It asks only when you open an app. A server that loads models on demand will load one when asked.";
	},
	/** The one plain line under the notes reader switch; hint is its More. */
	get short() {
		return "Asks an AI model you run which lines in an update's notes may break something.";
	},
	get address() {
		return "Server address";
	},
	/** The only example address, here and never in code. */
	get placeholder() {
		return "http://127.0.0.1:11434/v1";
	},
	get test() {
		return "Test";
	},
	get testing() {
		return "Testing…";
	},
	/** The server listed no models, or does not serve a list: a typed name still works. */
	get noneListed() {
		return "The server lists no models. Type the model's name.";
	},
	get model() {
		return "Model";
	},
	/** Opens the key field; a server on this computer needs none. */
	get keyToggle() {
		return "Uses a key";
	},
	get key() {
		return "Key";
	},
	get saveKey() {
		return "Save key";
	},
	get removeKey() {
		return "Remove key";
	},
	get keyKept() {
		return "A key is kept.";
	},
	get keyRefused() {
		return "That is not a key: it is empty or has spaces in it.";
	},
	get whereComputer() {
		return "Notes go to this computer.";
	},
	get whereHome() {
		return "Notes go to your home network.";
	},
	/** Under the reader's answer in an app's pane: asks the model anew instead of showing the kept answer. */
	get again() {
		return "Ask again";
	},
};

/** How many models Test found. */
export const readerFound = (n: number) => plural(n, ["Found # model.", "Found # models."]);

/** Why Test found no models, by the engine's reason. */
export const READER_PROBLEM = {
	get address() {
		return "Not an http or https address.";
	},
	get plain() {
		return "Plain http reaches only this computer and your home network. Use https.";
	},
	get key() {
		return "Put a key in the key field, not in the address.";
	},
	get unreachable() {
		return "No answer from this address.";
	},
	get refused() {
		return "The server refused the key.";
	},
	get status() {
		return "The server answered with an error.";
	},
} satisfies Record<ModelTestProblem, string>;

/** Where notes go when the address is outside the home network: the host learns the app list. */
export const readerOutside = (host: string) =>
	`Notes go to ${host}, outside your network: it learns which apps and versions you run.`;

/** Over the lines the model found; the card's footer names the model. */
export const readerHeading = () => "May need action";

/** While the model reads: one sentence, no timer, so it reads the same to a screen reader as on screen. */
export const readerWaiting = (model: string) => `Asking ${model} to read these notes. This can take a minute.`;

/** When the model read the notes and none of its lines passed: said plainly, and never as "safe". */
export const readerNothing = () => "Nothing in these notes was flagged. That does not mean nothing changed.";

/** When the model gave no usable answer; the log line under the card says what happened. */
export const readerFailed = (model: string) => `${model} gave no answer Upkeep could use. The log below says why.`;

/** The card's footer: which model read the notes and when it answered (time already in the window's language). */
export const readerBy = (model: string, time: string) => `Read by ${model} at ${time}. A model can miss things.`;

/** What a screen reader hears when the model's lines arrive. */
export const readerFlagged = (n: number) => plural(n, ["# line may need action.", "# lines may need action."]);

/** When the model read fewer releases than the span holds. */
export const readerReadOf = (read: number, of: number) => `Read the newest ${read} of ${of} releases.`;

/** History's Go back to before a run: the heading's button, the plan under it and why an app cannot go back. */
export const GO_BACK = {
	get open() {
		return "Go back to before this run";
	},
	get loading() {
		return "Working out what to put back…";
	},
	get intro() {
		return "Each ticked app goes back to the version it had just before this run.";
	},
	get nothing() {
		return "Every app is already at the version it had before this run.";
	},
	get point() {
		return "From the kept copy";
	},
	get command() {
		return "Runs its restore command";
	},
	get settings() {
		return "Its settings stay as they are now.";
	},
	get run() {
		return "Go back";
	},
	get cancel() {
		return "Cancel";
	},
	why: {
		get gone() {
			return "No longer in your list";
		},
		get new() {
			return "Not installed before this run";
		},
		get noWay() {
			return "No kept copy of this version, and no way to fetch it again";
		},
		get notListed() {
			return "This version is no longer among its releases";
		},
	},
};

/** A plan row's route when the release is fetched again; the version is the one it goes back to. */
export const goBackDownload = (v: string) => `Downloads ${v} again`;

/** A plan row's versions: what is installed now, then what it goes back to. */
export const goBackVersions = (from: string, to: string) => `${from} to ${to}`;

/** An app the plan could not put back while the rest went ahead; the reason is the engine's sentence, already in the language shown. */
export const goBackProblem = (name: string, detail: string) => `${name}: ${detail}`;
