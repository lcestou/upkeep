import { expect, load, test } from "./helpers";

test("Settings has Use hardware acceleration under Window, off by default, and asks for a restart after a change", async ({
	page,
}) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	const sheet = page.locator('[data-testid="settings-group-window"] + .sheet');
	await expect(sheet.getByTestId("setting-acceleration-label")).toHaveText("Use hardware acceleration");
	await expect(sheet.getByTestId("setting-acceleration-hint")).toHaveText(
		"Draws the window with the graphics card. Off, Upkeep uses the processor and leaves the graphics card's memory to other apps. Takes effect the next time Upkeep starts.",
	);
	const box = sheet.getByTestId("setting-acceleration");
	await expect(box).not.toBeChecked();
	await expect(page.getByTestId("setting-acceleration-restart")).toHaveCount(0);
	await box.check();
	await expect(page.getByTestId("setting-acceleration-restart")).toHaveText(
		"Quit Upkeep and open it again to use this.",
	);
	// Back to how this run started: nothing is waiting for a restart.
	await box.uncheck();
	await expect(page.getByTestId("setting-acceleration-restart")).toHaveCount(0);
});

test("with the system frame the switch is still there", async ({ page }) => {
	await load(page, "fixture&frame=system");
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("setting-acceleration")).toBeVisible();
});
