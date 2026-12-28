import type { Page } from "playwright/test";
import { expect, load, sentence, test } from "./helpers";

test("the three tabs, with arrow keys", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-history").click();
	await expect(page.getByTestId("tab-history")).toHaveAttribute("aria-selected", "true");
	await expect(page.getByTestId("history")).toContainText("Ghostty Terminal");
	await expect(page.getByTestId("history")).toContainText("Put back");
	await page.keyboard.press("ArrowRight");
	await expect(page.getByTestId("tab-settings")).toBeFocused();
	await expect(page.getByTestId("settings")).toBeVisible();
	await page.keyboard.press("Home");
	await expect(page.getByTestId("tab-updates")).toHaveAttribute("aria-selected", "true");
	await expect(page.getByTestId("app-list")).toBeVisible();
});

test("each Settings control", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	const notify = page.getByTestId("setting-notify");
	await expect(notify).toBeChecked();
	await notify.uncheck();
	await expect(notify).not.toBeChecked();
	await expect(page.getByTestId("setting-login-label")).toHaveText("Start at login");
	await expect(page.getByTestId("setting-login-hint")).toHaveText("Opens in the tray and checks for updates.");
	const login = page.getByTestId("setting-login");
	await login.check();
	await expect(login).toBeChecked();
	await page.getByTestId("setting-keep").selectOption("3");
	await expect(page.getByTestId("setting-keep")).toHaveValue("3");
	await page.getByTestId("open-manifest").click();
	await expect(page.getByTestId("rate")).toHaveText("GitHub requests left this hour: 4977 of 5000");
	await expect(page.getByTestId("version")).toHaveText("Version 0.1.0");
});

test("Settings groups its rows under headings, in order", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	const headings = page.locator('[data-testid^="settings-group-"]');
	await expect(headings).toHaveText([
		"General",
		"Updates",
		"Notices",
		"Safety",
		"System",
		"Browser access",
		"Window",
		"About",
	]);
	await expect(page.getByTestId("settings").getByRole("heading", { level: 2 })).toHaveCount(8);

	// Each heading's sheet is the element right after it, and holds that group's rows.
	const groups = {
		general: ["setting-login", "setting-command", "setting-language"],
		updates: ["setting-check-every", "setting-wait", "setting-wait-days", "setting-token-label", "setting-self-auto"],
		notices: ["setting-notify", "setting-webhook-label"],
		safety: ["setting-keep", "export-setup", "import-setup"],
		system: ["setting-system", "setting-cleanup"],
		browser: ["setting-browser"],
		window: ["setting-frame"],
		about: ["version", "uninstall"],
	};

	await Promise.all(
		Object.entries(groups).flatMap(([key, ids]) => {
			const sheet = page.getByTestId(`settings-group-${key}`).locator("xpath=following-sibling::div[1]");

			return ids.map((id) => expect(sheet.getByTestId(id)).toHaveCount(1));
		}),
	);
});

test("the upkeep command switch starts off, says where the command goes, and keeps its state", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("setting-command-label")).toHaveText("Add the upkeep command");
	await expect(page.getByTestId("setting-command-hint")).toHaveText("Lets you run upkeep in a terminal.");
	await expect(page.getByTestId("setting-command-more-text")).toHaveText(
		"Puts upkeep in ~/.local/bin for the terminal and scripts. A file already there that Upkeep did not write is left alone.",
	);
	const box = page.getByTestId("setting-command");
	await expect(box).not.toBeChecked();
	await box.check();
	await page.getByTestId("tab-updates").click();
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("setting-command")).toBeChecked();
});

test("the wait-for-unmetered switch starts off, says what waits, and keeps its state", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("setting-wait-label")).toHaveText(
		"Hold automatic app updates on mobile data or battery",
	);
	await expect(page.getByTestId("setting-wait-hint")).toHaveText(
		"Only automatic updates wait. Checks still run, and Install always works.",
	);
	await expect(page.getByTestId("setting-wait-more-text")).toHaveText(
		"A metered connection is one the system marks as costly, such as a phone's hotspot. Upkeep's own update is not held.",
	);
	const box = page.getByTestId("setting-wait");
	await expect(box).not.toBeChecked();
	// More opens the full account under the line; inside the row's label it must not flip the switch.
	await expect(page.getByTestId("setting-wait-more-text")).toBeHidden();
	await page.getByTestId("setting-wait-more-toggle").click();
	await expect(page.getByTestId("setting-wait-more-text")).toBeVisible();
	await expect(box).not.toBeChecked();
	// Reading the opened account (a click or a selection on its text) does not flip the switch either.
	await page.getByTestId("setting-wait-more-text").click();
	await expect(box).not.toBeChecked();
	await box.check();
	await page.getByTestId("tab-updates").click();
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("setting-wait")).toBeChecked();
});

test("About offers what's new, a bug report and the repo, and each asks the main process for its page", async ({
	page,
}) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("about-changelog")).toHaveText("What's new");
	await expect(page.getByTestId("about-bug")).toHaveText("Report a bug");
	await expect(page.getByTestId("about-repo")).toHaveText("Upkeep on GitHub");

	for (const what of ["changelog", "bug", "repo"]) {
		await page.getByTestId(`about-${what}`).click();
	}

	// The request leaves on the next tick, so the list is polled.
	await expect
		.poll(() =>
			page.evaluate(() =>
				((globalThis as { upkeepOps?: Array<string> }).upkeepOps ?? []).filter((o) => o.startsWith("open ")),
			),
		)
		.toEqual(["open changelog", "open bug", "open repo"]);
});

test("the Log drawer fills during a run and History gains the run", async ({ page }) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("log-toggle").click();
	await expect(page.getByTestId("log-drawer")).toContainText("No log lines yet.");
	// Nothing to pause yet, and the empty drawer is only as tall as its sentence.
	await expect(page.getByTestId("log-follow")).toHaveCount(0);
	expect((await page.getByTestId("log-drawer").boundingBox())?.height).toBeLessThan(120);
	await page.getByTestId("install").click();
	await expect(page.getByTestId("log-drawer")).toContainText("Run started: 4 apps.");
	await expect(page.getByTestId("log-drawer")).toContainText("Downloading Zen Browser 1.24.1b.");
	// It follows new lines from the start; Pause scrolling holds the place, and following again jumps to the newest line.
	const follow = page.getByTestId("log-follow");
	await expect(follow).toHaveText("Pause scrolling");
	await follow.click();
	await expect(follow).toHaveText("Resume scrolling");
	await follow.click();
	await expect(follow).toHaveText("Pause scrolling");
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("log-drawer")).toHaveCount(0);
	await expect(page.getByTestId("log-toggle")).toBeFocused();
	await expect(sentence(page)).toHaveText("3 updated, 1 failed", { timeout: 20_000 });
	await page.getByTestId("tab-history").click();
	await expect(page.getByTestId("history").locator("section").first()).toContainText("3 updated, 1 failed");
});

test("Check for updates offers every 6 hours, once a day or only when asked, and keeps the choice", async ({
	page,
}) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("setting-check-every-label")).toHaveText("Check for updates");
	const every = page.getByTestId("setting-check-every");
	await expect(every).toHaveValue("6h");
	await expect(every.locator("option")).toHaveText(["Every 6 hours", "Once a day", "Only when I ask"]);
	await every.selectOption("ask");
	await expect(every).toHaveValue("ask");
	await page.getByTestId("tab-updates").click();
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("setting-check-every")).toHaveValue("ask");
});

/** Pours a build's lines into a fresh window's Log and returns the longest wait between two painted frames, in ms. */
async function floodFreeze(page: Page): Promise<number> {
	await load(page, "fixture");
	await page.getByTestId("log-toggle").click();
	// A CUDA compile's warnings, 4 lines a turn as the engine sends them: fill to 2000, then keep pouring and click.
	await page.evaluate(() => globalThis.upkeepFlood?.(2000));

	// The longest wait between two painted frames while the lines pour, measured in the page: it reads the window's
	// own freeze, not Playwright's round trips, which a busy machine (a local model generating) stretches past 2 s.
	// Healthy it is about 100 ms even then; drawing every row again per line (rows keyed by position) froze the window
	// for a minute, and one 1.2 s block on the main thread is enough to fail it.
	const meter = await page.evaluateHandle(() => {
		const w = { frameGap: 0, framing: true };
		let last = performance.now();

		const tick = () => {
			const now = performance.now();
			w.frameGap = Math.max(w.frameGap, now - last);
			last = now;

			if (w.framing) {
				requestAnimationFrame(tick);
			}
		};

		requestAnimationFrame(tick);

		return w;
	});

	const pouring = page.evaluate(() => globalThis.upkeepFlood?.(1200));
	await page.getByTestId("log-follow").click();
	await expect(page.getByTestId("log-follow")).toHaveText("Resume scrolling");
	await pouring;

	return meter.evaluate((w) => {
		w.framing = false;

		return w.frameGap;
	});
}

test("a build that floods the Log keeps the window answering, and the Log keeps the newest 2000 lines", async ({
	page,
}) => {
	// A frozen window freezes on every try; a machine busy with something else can hold back one frame of one try.
	await expect(async () => expect(await floodFreeze(page)).toBeLessThan(1000)).toPass({
		intervals: [0],
		timeout: 120_000,
	});
	await expect(page.getByTestId("log-drawer").locator("li")).toHaveCount(2000);
	await expect(page.getByTestId("log-drawer").locator("li").last()).toContainText("(1199)");
});
