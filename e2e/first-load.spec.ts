import { expect, load, sentence, test } from "./helpers";

test("first load shows Install 4 updates with the four ready apps ticked", async ({ page }) => {
	await load(page);
	await expect(page.getByTestId("install")).toHaveText("Install 4 updates");
	await expect(sentence(page)).toHaveText("4 updates ready");

	for (const key of ["zen", "fd", "wrangler", "cursor"]) {
		await expect(page.getByTestId(`tick-${key}`)).toBeChecked();
	}

	await expect(page.locator('input[data-testid^="tick-"]:not([data-testid="tick-all"]):checked')).toHaveCount(4);
	await expect(page.getByTestId("selection")).toHaveText("4 selected · at least 110 MB");
	await expect(page.getByTestId("selection")).toHaveAttribute("title", "Some sizes are not known until they download.");
	await expect(page.getByTestId("checked")).toHaveText("Checked 2 minutes ago");
});

test("a Shift-click ticks or unticks every ready app since the last one clicked", async ({ page }) => {
	await load(page);
	// Ready to install lists Cursor, fd, wrangler, Zen Browser.
	await page.getByTestId("tick-cursor").click();
	await page.getByTestId("tick-wrangler").click({ modifiers: ["Shift"] });

	for (const key of ["cursor", "fd", "wrangler"]) {
		await expect(page.getByTestId(`tick-${key}`)).not.toBeChecked();
	}

	await expect(page.getByTestId("tick-zen")).toBeChecked();
	await page.getByTestId("tick-fd").click();
	await page.getByTestId("tick-cursor").click({ modifiers: ["Shift"] });

	for (const key of ["cursor", "fd", "zen"]) {
		await expect(page.getByTestId(`tick-${key}`)).toBeChecked();
	}

	await expect(page.getByTestId("tick-wrangler")).not.toBeChecked();
	await expect(page.getByTestId("install")).toHaveText("Install 3 updates");
	expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
});

test("Fresh is collapsed on first load and opens in place", async ({ page }) => {
	await load(page);
	const fold = page.getByTestId("group-fresh-toggle");
	await expect(fold).toHaveAttribute("aria-expanded", "false");
	await expect(fold).toContainText("Fresh");
	await expect(fold).toContainText("22");
	await expect(page.getByTestId("row-bat")).toHaveCount(0);
	await fold.click();
	await expect(fold).toHaveAttribute("aria-expanded", "true");
	await expect(page.getByTestId("row-bat")).toBeVisible();
	await page.reload();
	await page.getByTestId("install").waitFor();
	await expect(page.getByTestId("group-fresh-toggle")).toHaveAttribute("aria-expanded", "true");
});

test("group names and the restore column", async ({ page }) => {
	await load(page);
	await expect(page.getByTestId("group-ready")).toHaveText("Ready to install");
	await expect(page.getByTestId("group-manual")).toHaveText("By hand");
	await expect(page.getByTestId("group-problem")).toHaveText("Needs a look");
	await expect(page.getByTestId("row-fd").locator(".restore")).toHaveText("Restore point 10.5.0");
	await expect(page.getByTestId("row-wrangler").locator(".restore .sr-only")).toHaveText(["Restore point", "None"]);
	await expect(page.getByTestId("status-strata")).toHaveText("strata-update");
	await expect(page.getByTestId("row-zen").getByTestId("chip-running")).toHaveText("In use");
	await expect(page.getByTestId("row-zen").getByTestId("chip-running")).toHaveAttribute(
		"title",
		"In use now. The update applies when you restart it.",
	);
	await expect(page.getByTestId("row-wrangler").locator(".kind")).toHaveText("Own updater");
	await expect(page.getByTestId("row-cursor").locator(".kind")).toHaveText("AppImage");
});

test("Check again runs a check with a loading bar and ends Checked just now", async ({ page }) => {
	// Slow enough that the Checking sentence holds between the crossfades.
	await load(page, "fixture&speed=0.4");
	await page.getByTestId("check").click();
	await expect(page.getByTestId("state-sentence")).toHaveText(/^Checking \d+ of 32$/);
	await expect(page.getByTestId("check")).toHaveAttribute("aria-disabled", "true");
	await expect(page.getByTestId("state-sentence")).toHaveText("4 updates ready", { timeout: 10_000 });
	await expect(page.getByTestId("checked")).toHaveText("Checked just now");
	await expect(page.getByTestId("check")).toBeFocused();
});

test("a new person's empty list says No apps yet and offers Scan first, then Add app, not Everything is fresh", async ({
	page,
}) => {
	await load(page, "fixture=none", { wait: "sentence" });
	await expect(sentence(page)).toHaveText("No apps yet");
	await expect(page.getByTestId("empty-line")).toHaveText(
		"Upkeep can find the apps already on this computer, or add one by name, repo or link.",
	);
	await expect(page.getByTestId("empty-keeps")).toContainText("Upkeep keeps these current:");
	await expect(page.getByTestId("empty-keeps").locator("li")).toHaveCount(3);
	await expect(page.getByTestId("all-fresh")).toHaveCount(0);
	await expect(page.getByTestId("empty-scan")).toHaveText("Scan this computer");
	await page.getByTestId("add-app").click();
	await expect(page.getByTestId("add-input")).toBeFocused();
});

test("Scan this computer on the empty list opens Add app with the scan already run, sure finds ticked", async ({
	page,
}) => {
	await load(page, "fixture=none", { wait: "sentence" });
	await page.getByTestId("empty-scan").click();
	await expect(page.getByTestId("scan-tick-btop")).toBeChecked();
	await expect(page.getByTestId("add-input")).toBeVisible();
	// The pane holds the one Scan and the one yellow button, and with no apps yet it takes the whole window.
	await expect(page.getByTestId("empty-scan")).toHaveCount(0);
	await expect(page.getByTestId("app-list")).toBeHidden();
	const pane = await page.getByTestId("inspector").boundingBox();
	expect(pane?.width).toBe(page.viewportSize()?.width);
	await expect(page.getByTestId("scan-name-obsidian")).toHaveText("Obsidian");
	await expect(page.getByTestId("scan-add")).toBeInViewport();
	await page.getByTestId("inspector-close").click();
	await expect(page.getByTestId("empty-scan")).toBeVisible();
});
