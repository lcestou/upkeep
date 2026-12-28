import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright/test";
import { AIMED, expect, load, test } from "./helpers";

/** What the fixture recorded of the window's presses; a power action at zero only lands here. */
const ops = (page: Page) => page.evaluate(() => (globalThis as { upkeepOps?: Array<string> }).upkeepOps ?? []);

/** The labels the when-done box offers, in order. */
const offered = (page: Page) => page.getByTestId("when-done").locator("option").allTextContents();

test("during a run the When done choice offers every action logind allows, and lasts that run only", async ({
	page,
}) => {
	await load(page, "fixture&speed=2");
	// Not before a run: there is nothing for it to wait on.
	await expect(page.getByTestId("when-done")).toHaveCount(0);
	await page.getByTestId("install").click();
	await expect(page.getByTestId("when-done")).toHaveValue("nothing");
	await expect(page.getByText("When done", { exact: true })).toBeVisible();
	expect(await offered(page)).toEqual(["Nothing", "Quit Upkeep", "Suspend", "Shut down"]);
	await page.getByTestId("when-done").selectOption("poweroff");
	await expect(page.getByTestId("when-done")).toHaveValue("poweroff");
	// wrangler fails on the first pass: the PC is not shut down, and the window says why.
	await expect(page.getByTestId("when-note")).toHaveText("The PC was not shut down. An app did not update.", {
		timeout: 20_000,
	});
	await expect(page.getByTestId("when-countdown")).toHaveCount(0);
	// The summary's own Done takes the note with it.
	await expect(page.getByTestId("when-note-done")).toHaveCount(0);
	await page.getByTestId("retry-one").click();
	// The next run starts at Nothing again.
	await expect(page.getByTestId("when-done")).toHaveValue("nothing");
	expect(await ops(page)).not.toContain("poweroff");
});

test("a run where every app updated counts down, and Cancel stops it", async ({ page }) => {
	await load(page, "fixture&speed=2");
	await page.getByTestId("install").click();
	await expect(page.getByTestId("retry-one")).toBeVisible({ timeout: 20_000 });
	await page.getByTestId("retry-one").click();
	await page.getByTestId("when-done").selectOption("suspend");
	await expect(page.getByTestId("when-countdown")).toHaveText(/^Suspending in \d+ s$/, { timeout: 20_000 });
	await expect(page.getByTestId("when-cancel")).toHaveText("Cancel");
	await page.getByTestId("when-cancel").click();
	await expect(page.getByTestId("when-countdown")).toHaveCount(0);
	await expect(page.getByTestId("when-note")).toHaveCount(0);
	expect(await ops(page)).not.toContain("suspend");
	await page.getByTestId("done").click(AIMED);
	await expect(page.getByTestId("when-note")).toHaveCount(0);
});

test("a shut-down counts down too, in its own words", async ({ page }) => {
	await load(page, "fixture&speed=2");
	await page.getByTestId("install").click();
	await expect(page.getByTestId("retry-one")).toBeVisible({ timeout: 20_000 });
	await page.getByTestId("retry-one").click();
	await page.getByTestId("when-done").selectOption("poweroff");
	await expect(page.getByTestId("when-countdown")).toHaveText(/^Shutting down in \d+ s$/, { timeout: 20_000 });
	await page.getByTestId("when-cancel").click();
	await expect(page.getByTestId("when-countdown")).toHaveCount(0);
	expect(await ops(page)).not.toContain("poweroff");
});

test("where logind allows neither, Suspend and Shut down are not offered", async ({ page }) => {
	await load(page, "fixture&speed=2&power=no");
	await page.getByTestId("install").click();
	await expect(page.getByTestId("when-done")).toBeVisible();
	expect(await offered(page)).toEqual(["Nothing", "Quit Upkeep"]);
});

test("Stop now cancels a power action, and the summary's Done takes the note away", async ({ page }) => {
	await load(page, "fixture&speed=0.5");
	await page.getByTestId("install").click();
	await page.getByTestId("when-done").selectOption("suspend");
	await page.getByTestId("stop").click(AIMED);
	await page.getByTestId("stop-now").click();
	await expect(page.getByTestId("when-note")).toHaveText("The PC was not suspended. The run was stopped.", {
		timeout: 10_000,
	});
	expect(await ops(page)).not.toContain("suspend");
	await page.getByTestId("done").click();
	await expect(page.getByTestId("when-note")).toHaveCount(0);
});

/** Runs every app to the end, then picks suspend for the retry run, so a countdown starts once it ends. */
async function countDown(page: Page) {
	await load(page, "fixture&speed=2");
	await page.getByTestId("install").click();
	await expect(page.getByTestId("retry-one")).toBeVisible({ timeout: 20_000 });
	await page.getByTestId("retry-one").click();
	await page.getByTestId("when-done").selectOption("suspend");
	await expect(page.getByTestId("when-countdown")).toBeVisible({ timeout: 20_000 });
}

test("a countdown takes focus on Cancel, Escape cancels it, and focus goes to Done", async ({ page }) => {
	await countDown(page);
	await expect(page.getByTestId("when-cancel")).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("when-countdown")).toHaveCount(0);
	await expect(page.getByTestId("done")).toBeFocused();
	expect(await ops(page)).not.toContain("suspend");
});

test("Cancel pressed with the mouse puts focus on Done, not on the page", async ({ page }) => {
	await countDown(page);
	await page.getByTestId("when-cancel").click();
	await expect(page.getByTestId("when-countdown")).toHaveCount(0);
	await expect(page.getByTestId("done")).toBeFocused();
});

test("a screen reader is told the countdown at its start, not at every second", async ({ page }) => {
	await countDown(page);
	const said = page.getByTestId("when-said");
	await expect(said).toHaveAttribute("role", "status");
	await expect(said).toHaveText(/^Suspending in \d+ s$/);
	const first = await said.textContent();
	const shown = await page.getByTestId("when-countdown").textContent();
	// The visible line counts on; the live region keeps the start until 10 s are left.
	await expect(page.getByTestId("when-countdown")).not.toHaveText(shown ?? "", { timeout: 5000 });
	await expect(said).toHaveText(first ?? "");
	// The visible line is not itself a live region, so it is not read on every tick.
	await expect(page.locator('[role="status"]:has([data-testid="when-countdown"])')).toHaveCount(0);
	await page.getByTestId("when-cancel").click();
	await expect(said).toHaveText("");
});

test("the countdown passes the WCAG 2.2 AA scan", async ({ page }) => {
	// The buttons fade in after the countdown shows: a scan during the fade measures half-transparent text.
	await page.emulateMedia({ reducedMotion: "reduce" });
	await countDown(page);
	const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();

	expect(r.violations.flatMap((v) => v.nodes.map((n) => `${v.id} | ${n.target.join(" ")}`))).toEqual([]);
	await page.getByTestId("when-cancel").click();
});
