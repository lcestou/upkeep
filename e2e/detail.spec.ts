import { expect, load, test } from "./helpers";

test("Skip moves the app to Held back and Stop skipping brings it back", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-fd").click();
	await page.getByTestId("skip-fd").click();
	await expect(page.getByTestId("group-held")).toHaveText("Held back");
	await expect(page.getByTestId("status-fd")).toHaveText("Skipping 10.5.2");
	await expect(page.getByTestId("install")).toHaveText("Install 3 updates");
	await expect(page.getByTestId("skip-fd")).toHaveText("Stop skipping 10.5.2");
	await expect(page.getByTestId("skip-fd")).toBeFocused();
	await page.getByTestId("skip-fd").click();
	await expect(page.getByTestId("status-fd")).toHaveText("Ready");
	await expect(page.getByTestId("group-held")).toHaveCount(0);
});

test("an app whose installed copy cannot be read offers Hold but no Skip, since no release brought the trouble", async ({
	page,
}) => {
	await load(page);
	await page.getByTestId("open-lrcget").click();
	await expect(page.getByTestId("not-now-lrcget")).toBeVisible();
	await expect(page.getByTestId("hold-lrcget")).toBeVisible();
	await expect(page.getByTestId("skip-lrcget")).toHaveCount(0);
});

test("Hold updates and Release hold", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-zen").click();
	await page.getByTestId("hold-zen").click();
	await expect(page.getByTestId("status-zen")).toHaveText("Held by you");
	await expect(page.getByTestId("hold-zen")).toHaveText("Release hold");
	await page.getByTestId("hold-zen").click();
	await expect(page.getByTestId("status-zen")).toHaveText("Ready");
});

test("Restore swaps the point, lands in Held back unticked, and the pane stays open", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-fd").click();
	await page.getByTestId("restore-fd-10.5.0").click();
	await expect(page.getByTestId("restore-result")).toHaveText("Restored 10.5.0.");
	await expect(page.getByTestId("restore-result")).toBeFocused();
	await expect(page.getByTestId("detail-fd")).toBeVisible();
	await expect(page.getByTestId("group-held")).toHaveText("Held back");
	await expect(page.getByTestId("status-fd")).toHaveText("Skipping 10.5.2");
	await expect(page.getByTestId("tick-fd")).toHaveCount(0);
	await expect(page.getByTestId("install")).toHaveText("Install 3 updates");
	// The whole row, once it has slid to its new group: the list ends where the footer starts.
	await expect(page.getByTestId("row-fd")).toBeInViewport({ ratio: 0.95 });
	// The replaced version is now the restore point, and the same button undoes the restore.
	await expect(page.getByTestId("restore-fd-10.5.1")).toHaveText("Restore 10.5.1");
	await page.getByTestId("tab-history").click();
	await expect(page.getByTestId("history").locator("section").first()).toContainText("Restored");
});

test("a restore point that holds settings says so, and the swap keeps them with the replaced version", async ({
	page,
}) => {
	await load(page);
	// Both are up to date, so their rows sit in the folded group.
	await page.getByTestId("group-fresh-toggle").click();
	await page.getByTestId("open-yazi").click();
	const tag = page.getByTestId("point-config-yazi-25.5.31");
	await expect(tag).toHaveText("with settings");
	await expect(tag).toHaveAttribute(
		"title",
		"Restoring puts its saved settings back too. The settings it replaces are kept aside.",
	);
	await page.getByTestId("restore-yazi-25.5.31").click();
	await expect(page.getByTestId("restore-result")).toHaveText("Restored 25.5.31.");
	await expect(page.getByTestId("point-config-yazi-26.1.22")).toHaveText("with settings");
});

test("a running app's settings are not swapped under it: the restore asks to close it first", async ({ page }) => {
	await load(page);
	await page.getByTestId("group-fresh-toggle").click();
	await page.getByTestId("open-ghostty").click();
	await expect(page.getByTestId("point-config-ghostty-1.3.0")).toHaveText("with settings");
	await page.getByTestId("restore-ghostty-1.3.0").click();
	await expect(page.getByTestId("restore-result")).toHaveText(
		"Close Ghostty Terminal first: its settings go back with this restore, and it could write over them when it quits.",
	);
	await expect(page.getByTestId("restore-ghostty-1.3.0")).toBeVisible();
	// A refusal has the colour of the pane's other failures, a restore that went through the green one.
	const colour = () => page.getByTestId("restore-result").evaluate((e) => getComputedStyle(e).color);
	const refused = await colour();
	await page.getByTestId("open-lrcget").click();
	expect(refused).toBe(await page.getByTestId("pane-detail").evaluate((e) => getComputedStyle(e).color));
	await page.getByTestId("open-fd").click();
	await page.getByTestId("restore-fd-10.5.0").click();
	await expect(page.getByTestId("restore-result")).toHaveText("Restored 10.5.0.");
	expect(await colour()).not.toBe(refused);
});

test("an app whose updates are not started as a test says so over its restore points, and no other does", async ({
	page,
}) => {
	await load(page);
	await page.getByTestId("group-fresh-toggle").click();
	await page.getByTestId("open-ghostty").click();
	await expect(page.getByTestId("start-untested")).toHaveText(
		"Upkeep does not open this app to test an update. If a new version does not open, restore the old one here.",
	);
	await expect(page.getByTestId("restore-ghostty-1.3.0")).toBeVisible();
	await page.getByTestId("open-yazi").click();
	await expect(page.getByTestId("restore-yazi-25.5.31")).toBeVisible();
	await expect(page.getByTestId("start-untested")).toHaveCount(0);
});

test("a kind with no restore point says why in the pane", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-wrangler").click();
	await expect(page.getByTestId("no-restore")).toHaveText(
		"This app updates itself, and its table has no command that brings an old version back.",
	);
	await page.getByTestId("group-fresh-toggle").click();
	await page.getByTestId("open-claude-plugins").click();
	await expect(page.getByTestId("no-restore")).toHaveText("Claude Code keeps no older plugin to go back to.");
});

test("an app that can have a restore point but has none yet says so, as the list does", async ({ page }) => {
	await load(page, "fixture=problems", { wait: "sentence" });
	await page.getByTestId("open-cursor").click();
	await expect(page.getByTestId("no-restore")).toHaveText("No restore point yet.");
});

test("release notes are rendered: headings, lists and code, no markdown marks", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-fd").click();
	const notes = page.getByTestId("notes");
	await expect(notes.locator("li")).toHaveCount(3);
	await expect(notes.locator(".nh, p").first()).toHaveText("Bugfixes");
	expect(await notes.textContent()).not.toContain("- ");
});

test("the By hand row copies its command", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-strata").click();
	await expect(page.getByTestId("detail-strata")).toContainText("Run it yourself");
	await page.getByTestId("copy-strata").click();
	await expect(page.getByTestId("copy-strata")).toHaveText("Copied");
	// A second copy restarts the two seconds: the first copy's timer does not clear it early.
	await page.waitForTimeout(1500);
	await page.getByTestId("copy-strata").click();
	await page.waitForTimeout(900);
	await expect(page.getByTestId("copy-strata")).toHaveText("Copied", { timeout: 1 });
	await expect(page.getByTestId("copy-strata")).toHaveText("Copy", { timeout: 4000 });
});

test("the log copies every line with what the app is, and a pane opened before any run shows the last run's", async ({
	page,
}) => {
	await load(page);
	await page.getByTestId("open-fd").click();
	await expect(page.getByTestId("detail-fd")).toContainText("No log lines yet.");
	await expect(page.getByTestId("copy-log-fd")).toHaveCount(0);
	await page.getByTestId("inspector-close").click();
	await page.getByTestId("group-fresh-toggle").click();
	await page.getByTestId("open-claude").click();
	await expect(page.getByTestId("past-log")).toHaveText(/^From the last run, .+\.$/);
	await expect(page.getByTestId("pane-log").locator("li")).toHaveCount(3);
	await page.getByTestId("copy-log-claude").click();
	await expect(page.getByTestId("copy-log-claude")).toHaveText("Copied");
	const text = await page.evaluate(() => globalThis.upkeepCopied);
	expect(text).toContain("log for Claude Code (claude)\nKind: command\nInstalled: 2.4.12\n");
	expect(text).toContain("```\n08:12:03 Updating Claude Code from 2.4.10 to 2.4.12\n08:12:03 $ claude update\n");
	await expect(page.getByTestId("copy-log-claude")).toHaveText("Copy log", { timeout: 4000 });
});

test("Install automatically adds the Auto chip", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-fd").click();
	await page.getByTestId("auto-fd").check();
	await expect(page.getByTestId("row-fd").getByTestId("chip-auto")).toHaveText("Auto");
	await page.getByTestId("auto-fd").uncheck();
	await expect(page.getByTestId("row-fd").getByTestId("chip-auto")).toHaveCount(0);
});

test("Show in the app menu is offered on an AppImage row, says why it is refused, and not on other kinds", async ({
	page,
}) => {
	await load(page);
	await page.getByTestId("open-cursor").click();
	await expect(page.getByTestId("menu-switch-cursor")).toHaveText("Show in the app menu");
	await expect(page.getByTestId("menu-cursor")).not.toBeChecked();
	await page.getByTestId("menu-cursor").check();
	await expect(page.getByTestId("menu-cursor")).toBeChecked();
	await page.getByTestId("menu-cursor").uncheck();
	await expect(page.getByTestId("menu-cursor")).not.toBeChecked();
	await page.getByTestId("inspector-close").click();
	// Nothing installed: the box goes back and the engine's reason shows.
	await page.getByTestId("open-lrcget").click();
	await page.getByTestId("menu-lrcget").click();
	await expect(page.getByTestId("menu-lrcget")).not.toBeChecked();
	await expect(page.getByTestId("menu-result-lrcget")).toHaveText(
		"Nothing is installed at ~/.local/bin/lrcget yet, so there is no menu entry to read. Install it first.",
	);
	await page.getByTestId("inspector-close").click();
	// Another tool's entry: no switch, the row says where the entry is. Ghostty is up to date, so its group is folded.
	await page.getByTestId("group-fresh-toggle").click();
	await page.getByTestId("open-ghostty").click();
	await expect(page.getByTestId("menu-ghostty")).toHaveCount(0);
	await expect(page.getByTestId("menu-elsewhere-ghostty")).toHaveText(
		"Already in the app menu through ~/.local/share/applications/appimagekit_ghostty.desktop, so Upkeep adds no second entry.",
	);
	await page.getByTestId("inspector-close").click();
	await page.getByTestId("open-fd").click();
	await expect(page.getByTestId("menu-switch-fd")).toHaveCount(0);
});

test("a restore that runs out of time leaves the buttons usable and says nothing false", async ({ page }) => {
	await load(page, "fixture&fail=restore&speed=0.2");
	await page.getByTestId("open-fd").click();
	const button = page.getByTestId("restore-fd-10.5.0");
	await button.click();
	await expect(button).toBeDisabled();
	await expect(button).toBeEnabled();
	await expect(page.getByTestId("restore-result")).toHaveText("");
	await expect(page.getByTestId("status-fd")).toHaveText("Ready");
});

// Native builds, chunk 8: a source row without a checkout or a stage is built in a fresh clone.
test("a source app without a restore point says it is built in a fresh clone", async ({ page }) => {
	await load(page);
	await page.getByTestId("group-fresh-toggle").click();
	await page.getByTestId("open-tmux").click();
	await expect(page.getByTestId("no-restore")).toHaveText(
		"Upkeep builds this app fresh each time, so it keeps no copy to go back to.",
	);
});

test("an app's pane says what else keeps it up to date, as the Add card did", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-zen").click();
	await expect(page.getByTestId("detail-also")).toHaveText(
		"Zen Browser is also installed as a Flatpak (app.zen_browser.zen), which updates on its own: two copies, each with its own menu entry.",
	);
	await page.getByTestId("open-fd").click();
	await expect(page.getByTestId("detail-also")).toHaveCount(0);
});

test("the pane says the status once and tells the three ways to put an update off apart", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-strata").click();
	await expect(page.getByTestId("pane-status")).toHaveText("By hand");
	await expect(page.getByTestId("pane-sub")).toHaveCount(0);
	await expect(page.getByTestId("run-yourself-heading")).toHaveText("Run it yourself");
	await page.getByTestId("open-fd").click();
	await expect(page.getByTestId("pane-sub")).toHaveText("sharkdp/fd Binary");
	const notNow = page.getByTestId("not-now-fd");
	await expect(notNow.getByRole("heading")).toHaveText("Not now");
	await expect(page.getByTestId("skip-hint")).toHaveText("This version only. A newer one is still offered.");
	await expect(page.getByTestId("hold-hint")).toHaveText("No updates until you release the hold.");
	await expect(page.getByTestId("pause-hint")).toHaveText("No updates for the days you pick, then they come again.");
	await expect(page.getByTestId("hold-fd")).toHaveAccessibleDescription("No updates until you release the hold.");
	// Each undo button says what undoing does, not what the first press did.
	await page.getByTestId("skip-fd").click();
	await expect(page.getByTestId("skip-hint")).toHaveText("Offers the skipped version again.");
	await page.getByTestId("skip-fd").click();
	await page.getByTestId("hold-fd").click();
	await expect(page.getByTestId("hold-hint")).toHaveText("Updates are offered again as usual.");
	await expect(page.getByTestId("hold-fd")).toHaveAccessibleDescription("Updates are offered again as usual.");
	await page.getByTestId("hold-fd").click();
	await page.getByTestId("pause-fd").selectOption({ index: 1 });
	await expect(page.getByTestId("pause-hint")).toHaveText("Updates are offered again now.");
});

test("a by-hand app's pane says when Upkeep sees the new version and checks only that app", async ({ page }) => {
	await load(page, "fixture&speed=0.01");
	await page.getByTestId("open-strata").click();
	await expect(page.getByTestId("seen-at-next-check")).toHaveText("Upkeep sees the new version at its next check.");
	const check = page.getByTestId("check-one-strata");
	await expect(check).toHaveText("Check this app");
	await check.click();
	// Only this app checks; the rest of the list stays as it was, and the button waits out the check.
	await expect(check).toBeDisabled();
	await expect(check).toHaveAttribute("title", "Wait for the check to finish.");
	await expect(page.getByTestId("status-fd")).toHaveText("Ready");
	await expect(check).toBeEnabled();
});
