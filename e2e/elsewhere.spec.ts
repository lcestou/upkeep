import { expect, load, test } from "./helpers";

// A change made in a browser tab, by an import or by a restore reaches an open view without a refresh.

test("Settings follows a token and a notice address saved elsewhere", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("token-kept")).toHaveCount(0);
	await expect(page.getByTestId("webhook-kept")).toHaveCount(0);
	await expect(page.getByTestId("setting-webhook-ready")).toHaveCount(0);
	await page.evaluate(() => globalThis.upkeepElsewhere?.("token"));
	await expect(page.getByTestId("token-kept")).toHaveText("A token ending in else is saved.");
	await page.evaluate(() => globalThis.upkeepElsewhere?.("webhook"));
	await expect(page.getByTestId("webhook-kept")).toHaveText("Notices go to https://hooks.example.org/…");
	await expect(page.getByTestId("setting-webhook-ready")).toBeChecked();
});

test("an open History shows a restore made elsewhere without leaving the tab", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-history").click();
	await expect(page.getByTestId("history")).toContainText("Ghostty Terminal");
	await expect(page.getByTestId("history")).not.toContainText("Zen Browser");
	await page.evaluate(() => globalThis.upkeepElsewhere?.("history"));
	await expect(page.getByTestId("history")).toContainText("Zen Browser");
});

test("an open Cleanup review closes when another tab measures again", async ({ page }) => {
	await load(page, "fixture&cleanup=on");
	await page.getByTestId("tab-cleanup").click();
	await expect(page.getByTestId("cleanup-measured")).toHaveText(/^Measured /);
	await page.getByTestId("cleanup-review").click();
	await expect(page.getByTestId("cleanup-sheet")).toBeVisible();
	await page.evaluate(() => globalThis.upkeepElsewhere?.("measure"));
	await expect(page.getByTestId("cleanup-sheet")).toHaveCount(0);
	await expect(page.getByTestId("cleanup-measured")).toHaveText(/^Measured /);
	await expect(page.getByTestId("cleanup-review")).toBeEnabled();
});
