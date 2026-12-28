import { expect, test } from "bun:test";
import { SCAN_DIRS } from "../../engine/discover";
import type { AppState, RunResult, RunState } from "../../shared/types";
import {
	canRestoreTo,
	READER,
	READER_PROBLEM,
	readerBy,
	readerFailed,
	readerFlagged,
	readerFound,
	readerHeading,
	readerNothing,
	readerOutside,
	readerReadOf,
	readerWaiting,
	BROWSER,
	browserFailed,
	browserPortTaken,
	browsersNow,
	SIGNIN,
	SELF,
	WATCH,
	goBackLabel,
	watchLine,
	WHEN,
	refusedText,
	shutDownIn,
	suspendIn,
	CHECKED,
	CHECKED_SHORT,
	IMPORT,
	importAutoOffNote,
	importPlain,
	CLEAN,
	heldAt,
	installVersionLabel,
	GO_BACK,
	goBackDownload,
	goBackProblem,
	goBackVersions,
	copiesLine,
	deleteLabel,
	finalLine,
	freedLine,
	freedShort,
	kernelsLine,
	measuredLine,
	reviewLabel,
	snapshotsLine,
	totalLine,
	typeLabel,
	aboutManifest,
	ADD,
	addApps,
	addedMany,
	addedOne,
	allFreshLine,
	byHandLine,
	CHECK_EVERY,
	checkedTitle,
	CHIP,
	COLUMN,
	commitsHeading,
	failedPart,
	putBackPart,
	historyCounts,
	foundApps,
	glLine,
	GROUP_LABEL,
	installedText,
	installLabel,
	KIND_LABEL,
	lastTryFailed,
	moreCommits,
	NO_RESTORE,
	noMatch,
	noMint,
	notInstalledLine,
	PACKAGES_FROM,
	rateText,
	releasedLabel,
	removeAsk,
	removedNote,
	RESTART,
	restartAllLabel,
	restartAsk,
	restartedNote,
	restartLine,
	restoredText,
	restoreLabel,
	resultCounts,
	retryLabel,
	RUN_TEXT,
	runSentence,
	selectionText,
	skipLabel,
	STAGE_NAME,
	stepOf,
	stateSentence,
	settlesLine,
	statusText,
	tokenKeptLine,
	webhookKeptLine,
	stoppingLabel,
	stopSkipLabel,
	SYS,
	systemAbsent,
	systemChecked,
	systemProblem,
	systemSources,
	TEXT,
	tomlWriteFailed,
	versionText,
	WIN,
	workingText,
	restartRunLabel,
	runPosition,
} from "./copy";

const run = (patch: Partial<RunState>): RunState => ({
	id: null,
	phase: "idle",
	index: 0,
	total: 0,
	currentKey: null,
	stopping: false,
	retry: false,
	results: [],
	...patch,
});

const sentence = (p: Partial<RunState>, ready = 0, problems = 0, currentName: string | null = null) =>
	stateSentence({ run: run(p), ready, problems, currentName });

const result = (r: RunResult["result"]): RunResult => ({ key: "k", name: "n", from: null, to: null, result: r, ms: 1 });

const app = (patch: Partial<AppState>): AppState => ({
	key: "fd",
	name: "fd",
	kind: "archive",
	installed: "10.5.1",
	latest: "10.5.2",
	status: "ready",
	running: false,
	restartToApply: false,
	restorePoints: [],
	canRestore: true,
	auto: false,
	sudo: false,
	versionless: false,
	stages: [],
	held: false,
	iconKey: null,
	...patch,
});

test("state sentence", () => {
	expect(sentence({ phase: "checking", index: 20, total: 32 })).toBe("Checking 20 of 32");
	expect(sentence({}, 1)).toBe("1 update ready");
	expect(sentence({}, 7)).toBe("7 updates ready");
	expect(sentence({})).toBe("Everything is fresh");
	expect(sentence({}, 0, 3)).toBe("3 need a look");
	expect(sentence({}, 0, 1)).toBe("1 needs a look");
	expect(sentence({ phase: "installing", index: 2, total: 4 }, 0, 0, "Zen Browser")).toBe(
		"Installing Zen Browser, 2 of 4",
	);
	expect(sentence({ phase: "summary", results: [result("updated"), result("updated")] })).toBe("2 updated");
	expect(sentence({ phase: "summary", results: [result("updated"), result("failed"), result("rolled_back")] })).toBe(
		"1 updated, 1 put back, 1 failed",
	);
});

test("install and selection labels", () => {
	expect(installLabel(0)).toBe("Install updates");
	expect(installLabel(1)).toBe("Install 1 update");
	expect(installLabel(4)).toBe("Install 4 updates");
	expect(selectionText(0, null)).toBe("Nothing selected");
	expect(selectionText(2, null)).toBe("2 selected");
	expect(selectionText(4, 110_143_744)).toBe("4 selected · 110 MB");
	expect(selectionText(4, 110_143_744, true, 1)).toBe("4 selected · at least 110 MB · 1 hidden");
});

test("status text", () => {
	expect(statusText(app({ status: "working", stage: "download", stagePct: 41.6 }))).toBe("Downloading 42%");
	expect(statusText(app({ status: "working", stage: "download", stagePct: 40, size: 30_000_000 }))).toBe(
		"Downloading 12.0 of 30 MB",
	);
	expect(statusText(app({ status: "working", stage: "backup" }))).toBe("Backing up");
	expect(statusText(app({ status: "working", stage: "verify" }))).toBe("Verifying");
	expect(statusText(app({ status: "done", installed: "10.5.2" }))).toBe("Updated to 10.5.2");
	expect(statusText(app({ status: "done", restartToApply: true }))).toBe("Close and reopen fd to finish");
	expect(statusText(app({ status: "done", restartToApply: true, canRestart: true }))).toBe("Restart fd to finish");
	expect(statusText(app({ status: "rolled_back", installed: "10.5.1" }))).toBe("Put back 10.5.1");
	expect(statusText(app({ status: "held", skipped: "10.5.2" }))).toBe("Skipping 10.5.2");
	expect(statusText(app({ status: "held" }))).toBe("Held");
	expect(canRestoreTo("1.4.3")).toBe("Can restore 1.4.3");
	// The day reads in the window's locale: "Nov 27" or "27 Nov".
	expect(statusText(app({ status: "held", settles: "2026-11-27T12:00:00.000Z" }))).toMatch(
		/^Offered from (Nov 27|27 Nov)$/,
	);
	expect(settlesLine("3.2.0", "2026-11-27T12:00:00.000Z")).toMatch(
		/^3\.2\.0 is offered from (Nov 27|27 Nov), after the wait set in Settings\.$/,
	);
	// Later today: the hour, not today's date, which would read as already due.
	const soon = new Date(Date.now() + 1000).toISOString();
	expect(statusText(app({ status: "held", settles: soon }))).toMatch(/^Offered at \d\d:\d\d$/);
	expect(settlesLine("3.2.0", soon)).toMatch(
		/^3\.2\.0 is offered at \d\d:\d\d today, after the wait set in Settings\.$/,
	);
	expect(tokenKeptLine("wxyz")).toBe("A token ending in wxyz is saved.");
});

test("the System group's problem lines name the source and end cleanly without a detail", () => {
	expect(systemProblem({ code: "missing", command: "dpkg-query -W" })).toBe(
		"dpkg-query -W is not installed, so this part of the list is empty.",
	);
	expect(systemProblem({ code: "failed", command: "mintupdate-cli list", detail: "E: lock" })).toBe(
		"Could not read the Update Manager list: E: lock",
	);
	expect(systemProblem({ code: "failed", command: "flatpak remote-ls --updates", detail: "" })).toBe(
		"Could not read the Flatpak list.",
	);
	expect(systemProblem({ code: "failed", command: "fwupdmgr get-updates --json", detail: "" })).toBe(
		"Could not read the fwupd list.",
	);
	expect(systemChecked("2 minutes ago", false)).toBe("From Update Manager, checked 2 minutes ago");
	expect(systemChecked(null, true)).toBe("From Update Manager, checking");
	expect(systemChecked(null, false)).toBe("From Update Manager");
	expect(systemChecked("just now", false, "Flatpak")).toBe("From Flatpak, checked just now");
	// A tool the system does not have is said quietly; anything else missing is still a problem.
	expect(systemAbsent({ code: "missing", command: "mintupdate-cli list" })).toBe(
		"No package list Upkeep can read is installed (Update Manager, apt, dnf, pacman or zypper). Flatpak updates still show here.",
	);
	expect(systemAbsent({ code: "missing", command: "flatpak remote-ls --updates --columns=ref,name,version" })).toBe(
		"Flatpak is not installed, so only package updates are listed.",
	);
	expect(systemAbsent({ code: "missing", command: "dpkg-query -W" })).toBeNull();
	expect(systemAbsent({ code: "failed", command: "mintupdate-cli list", detail: "x" })).toBeNull();
});

test("the build stage is named Build and reads Building while it runs", () => {
	expect(STAGE_NAME.build).toBe("Build");
	expect(workingText("build", null)).toBe("Building");
});

test("short labels carry the value they are given", () => {
	expect(restoreLabel("1.2.3")).toBe("Restore 1.2.3");
	expect(skipLabel("1.2.3")).toBe("Skip 1.2.3");
	expect(stopSkipLabel("1.2.3")).toBe("Stop skipping 1.2.3");
	expect(releasedLabel("Nov 12", "last month")).toBe("Released Nov 12, last month");
	expect(checkedTitle("just now")).toBe("Checked just now");
	expect(restoredText("1.2.3")).toBe("Restored 1.2.3.");
	expect(stoppingLabel("fd")).toBe("Stopping after fd");
	expect(retryLabel(2)).toBe("Retry 2 apps");
	expect(retryLabel(1)).toBe("Retry 1 app");
	expect(rateText(40, 60)).toBe("GitHub requests left this hour: 40 of 60");
	expect(versionText("0.1.0")).toBe("Version 0.1.0");
	expect(notInstalledLine("2.0")).toBe("Not installed. 2.0 is the latest.");
	expect(installedText("2.0")).toBe("Installed 2.0");
	expect(lastTryFailed("Timed out.")).toBe("Last try failed. Timed out.");
});

test("list lines name what is left and quote the filter as typed", () => {
	expect(commitsHeading(1, "abc123")).toBe("1 commit since abc123");
	expect(commitsHeading(3, null)).toBe("3 commits since the installed build");
	expect(moreCommits(30, 20)).toBe("All 30 on GitHub (10 not shown)");
	expect(
		restartLine([
			{ name: "Zen", canRestart: true },
			{ name: "Cursor", canRestart: true },
		]),
	).toBe("Restart Zen, Cursor to finish.");
	// One Upkeep cannot restart: the plain step that is true for both.
	expect(restartLine([{ name: "Zen", canRestart: true }, { name: "Cursor" }])).toBe(
		"Close and reopen Zen, Cursor to finish.",
	);
	expect(byHandLine(3)).toBe("3 more by hand");
	expect(allFreshLine(5)).toBe("All 5 apps are up to date.");
	expect(noMatch("fd")).toBe('No app matches "fd".');
});

test("the add pane says one app or many", () => {
	expect(ADD.button).toBe("Add app");
	expect(addedOne("fd")).toBe("Added fd.");
	expect(addedMany(1)).toBe("Added 1 app.");
	expect(addedMany(3)).toBe("Added 3 apps.");
	expect(foundApps(1)).toBe("Found 1 app not in the list");
	expect(foundApps(2)).toBe("Found 2 apps not in the list");
	expect(addApps(1)).toBe("Add 1 app");
	expect(addApps(2)).toBe("Add 2 apps");
	expect(removeAsk("fd")).toBe("Remove fd from the list? The app itself stays installed.");
	expect(removedNote("fd")).toBe("Removed fd.");
});

test("a run's sentence counts failures apart from put back apps and says when it was a retry", () => {
	expect(resultCounts([{ result: "updated" }, { result: "rolled_back" }, { result: "failed" }])).toBe(
		"1 updated, 1 put back, 1 failed",
	);
	expect(historyCounts([{ result: "updated" }, { result: "rolled_back" }, { result: "failed" }])).toBe(
		"1 updated, 1 put back, 1 failed",
	);
	expect(runSentence([{ result: "rolled_back" }])).toBe("0 updated, 1 put back");
	expect(stepOf(3, 5)).toBe("Step 3 of 5");
	expect(runSentence([{ result: "updated" }])).toBe("1 updated");
	expect(runSentence([{ result: "failed", retry: true }])).toBe("Retry: 0 updated, 1 failed");
});

test("a failed apps.toml write says nothing was changed", () => {
	expect(tomlWriteFailed("disk full")).toBe("Could not write apps.toml: disk full. Nothing was changed.");
});

test("a download shows the received part in the total's own unit, or the percent when the size is unknown", () => {
	expect(workingText(undefined, null)).toBe("Downloading");
	expect(workingText(undefined, 50)).toBe("Downloading 50%");
	expect(workingText("download", 50, 30_000_000)).toBe("Downloading 15.0 of 30 MB");
	expect(workingText("install", 50)).toBe("Installing");
	expect(workingText("verify", null)).toBe("Verifying");
});

test("only a missing Update Manager counts as no Mint", () => {
	expect(noMint({ code: "missing", command: "mintupdate-cli list" })).toBe(true);
	expect(noMint({ code: "missing", command: "flatpak list" })).toBe(false);
	expect(noMint(null)).toBe(false);
});

test("the GPU line names the runtime version", () => {
	expect(glLine("580.1")).toContain("NVIDIA 580.1 runtime");
});

test("restart copy: one app or several, and what closing costs", () => {
	expect(restartAsk(["Zen Browser"])).toBe("Zen Browser will close and reopen. Unsaved work in it is lost.");
	expect(restartAsk(["Zen", "Lutris"])).toBe("Zen, Lutris will close and reopen. Unsaved work in them is lost.");
	expect(restartAllLabel(["RustDesk"])).toBe("Restart RustDesk now");
	expect(restartAllLabel(["RustDesk", "Zen"])).toBe("Restart 2 apps now");
	expect(restartedNote(["RustDesk", "Zen"])).toBe("Restarted RustDesk, Zen.");
});

test("a failed package list is named by its own tool", () => {
	expect(systemProblem({ code: "failed", command: "apt list --upgradable", detail: "E: x" })).toBe(
		"Could not read the apt list: E: x",
	);
	expect(systemProblem({ code: "failed", command: "dnf -q check-update", detail: "" })).toBe(
		"Could not read the dnf list.",
	);
	expect(systemProblem({ code: "failed", command: "checkupdates", detail: "" })).toBe(
		"Could not read the pacman list.",
	);
	expect(PACKAGES_FROM.pacman).toBe("pacman");
	expect(systemProblem({ code: "failed", command: "zypper -n -q --no-refresh list-updates", detail: "" })).toBe(
		"Could not read the zypper list.",
	);
});

test("every label in the copy tables is words, read through its getter", () => {
	// JSON.stringify reads each getter, so every label is drawn the way the window draws it.
	const tables = [
		KIND_LABEL,
		STAGE_NAME,
		GROUP_LABEL,
		COLUMN,
		CHIP,
		TEXT,
		NO_RESTORE,
		RUN_TEXT,
		ADD,
		RESTART,
		WIN,
		SYS,
		PACKAGES_FROM,
		CHECK_EVERY,
	];

	const labels = [...JSON.stringify(tables).matchAll(/:"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1] ?? "");
	expect(labels.length).toBeGreaterThan(150);
	expect(labels.filter((l) => !/\p{L}/u.test(l))).toEqual([]);
});

test("Cleanup's labels are words, and its sentences carry their values", () => {
	const labels = [...JSON.stringify(CLEAN).matchAll(/:"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1] ?? "");
	expect(labels.length).toBeGreaterThan(60);
	expect(labels.filter((l) => !/\p{L}/u.test(l))).toEqual([]);
	expect(kernelsLine("6.8.0-149", "6.8.0-149")).toBe("Running 6.8.0-149.");
	expect(kernelsLine("6.8.0-147", "6.8.0-149")).toBe("Running 6.8.0-147, newest installed 6.8.0-149.");
	expect(snapshotsLine(1, "2026-11-12")).toBe("1 snapshot. Newest 2026-11-12.");
	expect(copiesLine(39)).toBe("39 copies.");
	expect(measuredLine("2 minutes ago")).toBe("Measured 2 minutes ago");
	expect(reviewLabel("2.4 GB")).toBe("Review 2.4 GB");
	expect(deleteLabel("2.4 GB")).toBe("Delete 2.4 GB");
	expect(totalLine("2.4 GB")).toBe("2.4 GB in all.");
	expect(finalLine(["Trash", "Restore points"])).toBe("Cannot be undone: Trash and Restore points.");
	expect(typeLabel("remove")).toBe("Type remove to also remove packages");
	expect(freedLine("43 MB")).toBe("Freed 43 MB.");
	expect(freedShort("43 MB")).toBe("43 MB freed");
});

test("the summary's failed part and an apps.toml failure are found without matching English words", () => {
	expect(failedPart([{ result: "updated" }, { result: "failed" }, { result: "rolled_back" }])).toBe("1 failed");
	expect(putBackPart([{ result: "updated" }, { result: "rolled_back" }])).toBe("1 put back");
	expect(putBackPart([{ result: "failed" }])).toBeNull();
	expect(failedPart([{ result: "updated" }])).toBeNull();
	expect(resultCounts([{ result: "updated" }, { result: "failed" }]).split(", ")).toEqual(["1 updated", "1 failed"]);
	expect(failedPart([{ result: "failed" }])).toBe("1 failed");
	// The engine's own message and the window's both name the file, in any language.
	expect(aboutManifest("Could not write fd to apps.toml.")).toBe(true);
	expect(aboutManifest(tomlWriteFailed("permission denied"))).toBe(true);
	expect(aboutManifest("無法寫入 apps.toml")).toBe(true);
	expect(aboutManifest("fd is already in the list.")).toBe(false);
	expect(aboutManifest(null)).toBe(false);
});

test("the System subline names every source it read; Update Manager already covers Cinnamon's spices", () => {
	const snap = { source: "snap" };
	const spice = { source: "cinnamon" };
	expect(systemSources("mint", [{ source: "apt" }, spice])).toBe("Update Manager");
	expect(systemSources("apt", [snap, spice])).toMatch(/^apt, Snap,? and Cinnamon$/);
	expect(systemSources(null, [snap])).toBe("Flatpak and Snap");
	expect(
		systemProblem({ code: "failed", command: "cinnamon-spice-updater --list-json applet", detail: "offline" }),
	).toBe("Could not read the Cinnamon list: offline");
});

test("Other versions and the held line name the version", () => {
	expect(installVersionLabel("1.2.0")).toBe("Install 1.2.0");
	expect(heldAt("1.0.0")).toBe("Held at 1.0.0.");
	expect([TEXT.followPrerelease, TEXT.prereleaseTag, TEXT.installedTag]).toEqual([
		"Follow pre-releases",
		"pre-release",
		"installed",
	]);
	expect([TEXT.otherVersions, TEXT.showVersions, TEXT.loadingVersions, TEXT.noVersions]).toEqual([
		"Other versions",
		"Show releases",
		"Asking for the releases…",
		"No releases listed.",
	]);
	expect(TEXT.versionsHint).toContain("skips the latest");
});

test("the import ask names its parts and counts plain apps and apps that came in off, one and many", () => {
	expect(IMPORT.ask).toStartWith("This file has apps that run these commands");
	expect(IMPORT.autoOff).toContain("new to this computer or differs");
	expect(IMPORT.turnsOn).toBe("It turns on these settings, which are off on this computer:");
	expect([IMPORT.yes, IMPORT.no]).toEqual(["Import", "Cancel"]);
	expect(importPlain(1)).toBe("It also has 1 app that only installs its release files, without root.");
	expect(importPlain(3)).toBe("It also has 3 apps that only install their release files, without root.");
	expect(importAutoOffNote(1)).toBe("Automatic installs came in off for 1 app that is new here or changed.");
	expect(importAutoOffNote(2)).toBe("Automatic installs came in off for 2 apps that are new here or changed.");
});

test("each way a download was checked has a pane sentence and a History line", () => {
	const ways = ["digest", "sums", "size", "none"] as const;
	expect(ways.map((w) => CHECKED[w])).toEqual([
		"Download checked: SHA-256 matches the forge's record.",
		"Download checked: matches the release's checksum file.",
		"Download not verified: no checksum published. Its size matches.",
		"Download not checked: the release lists no size or checksum.",
	]);
	expect(ways.map((w) => CHECKED_SHORT[w])).toEqual([
		"SHA-256 matches the forge",
		"Matches the checksum file",
		"Download not verified: no checksum published",
		"Download not checked",
	]);
});

test("the notice address copy, and the import ask's lines", () => {
	expect(webhookKeptLine("https://ntfy.sh/…")).toBe("Notices go to https://ntfy.sh/…");
	expect([TEXT.webhook, TEXT.saveWebhook, TEXT.removeWebhook, TEXT.webhookReady, TEXT.webhookRun]).toEqual([
		"Send a notice to a web address",
		"Save address",
		"Remove address",
		"When updates are ready",
		"After each run, with its result",
	]);
	expect(TEXT.webhookHint).toContain("never exported");
	expect(TEXT.webhookBadAddress).toBe("That is not a web address. It starts with https://.");
	expect(TEXT.webhookPlain).toContain("home network");
	expect(IMPORT.webhook).toBe("It sends Upkeep's notices, with the app list, to this address:");
	expect([IMPORT.turnsOn, IMPORT.turnsOff, IMPORT.waitShorter]).toEqual([
		"It turns on these settings, which are off on this computer:",
		"It turns off these settings, which are on on this computer:",
		"It shortens the wait before a new release is offered:",
	]);
});

test("the watch words: a chip per sign, the pane's line per sign with the crash count, and its buttons", () => {
	expect([WATCH.chip.crash, WATCH.chip.service, WATCH.chip.health]).toEqual([
		"Crashed since update",
		"Service failing since update",
		"Not answering since update",
	]);
	expect(WATCH.title).toContain("Seen since Upkeep updated it.");
	expect(WATCH.fine).toBe("It's fine");
	expect(WATCH.noPoint).toContain("No restore point");
	expect(goBackLabel("1.3.0")).toBe("Go back to 1.3.0");
	expect(watchLine("crash", 1, "1.4.0", "yesterday")).toBe("Crashed 1 time since 1.4.0 was installed yesterday.");
	expect(watchLine("crash", 2, "1.4.0", "yesterday")).toBe("Crashed 2 times since 1.4.0 was installed yesterday.");
	expect(watchLine("service", 0, "1.4.0", "2 hours ago")).toBe(
		"Its service has been failing since 1.4.0 was installed 2 hours ago.",
	);
	expect(watchLine("health", 0, "1.4.0", "yesterday")).toBe(
		"Its health address has stopped answering since 1.4.0 was installed yesterday.",
	);
});

test("the when-done words: the choices, the countdown and why nothing happened", () => {
	expect([WHEN.label, WHEN.nothing, WHEN.quit, WHEN.suspend, WHEN.poweroff, WHEN.cancel]).toEqual([
		"When done",
		"Nothing",
		"Quit Upkeep",
		"Suspend",
		"Shut down",
		"Cancel",
	]);
	expect([WHEN.notSuspended, WHEN.notShutDown, WHEN.failed, WHEN.stopped, WHEN.system]).toEqual([
		"The PC was not suspended.",
		"The PC was not shut down.",
		"An app did not update.",
		"The run was stopped.",
		"A System update failed.",
	]);
	expect(suspendIn(42)).toBe("Suspending in 42 s");
	expect(shutDownIn(1)).toBe("Shutting down in 1 s");
	expect(refusedText("Access denied")).toBe("The system refused: Access denied");
});

test("the sign-in page's words, and where a browser updates Upkeep", () => {
	expect(SIGNIN.title).toBe("Sign in to Upkeep");
	expect(SIGNIN.lostTitle).toBe("Upkeep is not answering");
	expect(SIGNIN.noLink).toContain("Open the sign-in link");
	expect(SIGNIN.wrongLinkTitle).toBe("This link no longer works");
	expect(SIGNIN.wrongLink).toContain("copy the new link");
	expect(SIGNIN.waitTitle).toBe("Sign-ins are paused");
	expect(SIGNIN.wait).toContain("10 minutes");
	expect(SIGNIN.signedOutTitle).toBe("This browser was signed out");
	expect(SIGNIN.signedOut).toContain("copy the new link");
	expect(SIGNIN.unknownAddressTitle).toBe("This address is not set up");
	expect(SIGNIN.tryNow).toBe("Try now");
	expect(SIGNIN.unknownAddress).toContain("Address through a proxy");
	expect(SIGNIN.lost).toContain("tries again");
	expect(SELF.elsewhere).toBe("Update Upkeep from its window on the PC.");
});

test("browser access's words, every one a sentence or a label, and its three lines with a value", () => {
	for (const [key, text] of Object.entries(Object.getOwnPropertyDescriptors(BROWSER))) {
		const value = text.get?.();
		expect(typeof value === "string" && value.length > 0, key).toBe(true);
	}

	expect(BROWSER.group).toBe("Browser access");
	expect(BROWSER.showQr).toBe("Show QR code");
	expect(browserPortTaken(8753)).toBe("Port 8753 is in use by another program. Pick another port.");
	expect(browserFailed("EACCES")).toBe("Browser access could not start: EACCES");
	expect(browsersNow(2)).toBe("Browsers connected now: 2");
});

test("the notes reader's words: every Settings line, every reason Test gives, and the pane's lines", () => {
	expect(Object.values(Object.getOwnPropertyDescriptors(READER)).every((d) => typeof d.get?.() === "string")).toBe(
		true,
	);
	expect(READER_PROBLEM.unreachable).toBe("No answer from this address.");
	expect(Object.keys(READER_PROBLEM)).toHaveLength(6);
	expect(Object.values(READER_PROBLEM).every((t) => t.endsWith("."))).toBe(true);
	expect([readerFound(1), readerFound(3)]).toEqual(["Found 1 model.", "Found 3 models."]);
	expect(readerOutside("api.example.com")).toBe(
		"Notes go to api.example.com, outside your network: it learns which apps and versions you run.",
	);
	expect(readerHeading()).toBe("May need action");
	expect(readerWaiting("m")).toBe("Asking m to read these notes. This can take a minute.");
	expect(readerNothing()).toBe("Nothing in these notes was flagged. That does not mean nothing changed.");
	expect(readerFailed("m")).toBe("m gave no answer Upkeep could use. The log below says why.");
	expect(readerBy("m", "10:05")).toBe("Read by m at 10:05. A model can miss things.");
	expect([readerFlagged(1), readerFlagged(3)]).toEqual(["1 line may need action.", "3 lines may need action."]);
	expect(readerReadOf(2, 5)).toBe("Read the newest 2 of 5 releases.");
});

test("Go back's plan words say how each app comes back, and why one cannot", () => {
	expect(goBackDownload("5.1.3")).toBe("Downloads 5.1.3 again");
	expect(goBackVersions("5.2.0", "5.1.3")).toBe("5.2.0 to 5.1.3");
	expect(goBackProblem("Zen", "Close Zen first.")).toBe("Zen: Close Zen first.");
	expect([GO_BACK.open, GO_BACK.loading, GO_BACK.intro, GO_BACK.nothing, GO_BACK.run, GO_BACK.cancel]).toEqual([
		"Go back to before this run",
		"Working out what to put back…",
		"Each ticked app goes back to the version it had just before this run.",
		"Every app is already at the version it had before this run.",
		"Go back",
		"Cancel",
	]);
	expect([GO_BACK.point, GO_BACK.command, GO_BACK.settings]).toEqual([
		"From the kept copy",
		"Runs its restore command",
		"Its settings stay as they are now.",
	]);
	expect([GO_BACK.why.gone, GO_BACK.why.new, GO_BACK.why.noWay, GO_BACK.why.notListed]).toEqual([
		"No longer in your list",
		"Not installed before this run",
		"No kept copy of this version, and no way to fetch it again",
		"This version is no longer among its releases",
	]);
});

test("the run's phone line names the app; the run's Restart names one app and counts several", () => {
	expect(runPosition("Zen Browser", 1, 4)).toBe("Zen Browser, 1 of 4");
	expect(restartRunLabel(["Zen Browser"])).toBe("Restart Zen Browser");
	expect(restartRunLabel(["Zen Browser", "Cursor"])).toBe("Restart 2 apps");
});

test("what a scan says it reads names every folder it does read, and the tool managers it asks", () => {
	for (const place of [...SCAN_DIRS.map((dir) => `~/${dir}`), "menu entries", "uv, pipx, npm and cargo"]) {
		expect(ADD.lookingDisk).toContain(place);
		expect(ADD.lookedIn).toContain(place);
	}
});
