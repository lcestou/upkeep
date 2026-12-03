import { expect, expectFocusKept, load, test } from "./helpers";

test("untick and tick update the count and the size", async ({ page }) => {
	await load(page);
	await page.getByTestId("tick-zen").click();
	await expect(page.getByTestId("install")).toHaveText("Install 3 updates");
	await expect(page.getByTestId("selection")).toHaveText("3 selected · at least 1.2 MB");
	await expect(page.getByTestId("tick-all")).toHaveJSProperty("indeterminate", true);
	await page.getByTestId("tick-fd").click();
	await expect(page.getByTestId("selection")).toHaveText("2 selected");
	await page.getByTestId("tick-zen").click();
	await expect(page.getByTestId("install")).toHaveText("Install 3 updates");
});

test("Select none disables Install and Select all brings the four back", async ({ page }) => {
	await load(page);
	await page.getByTestId("select-none").click();
	await expect(page.getByTestId("selection")).toHaveText("Nothing selected");
	await expect(page.getByTestId("install")).toBeDisabled();
	await expect(page.getByTestId("install")).toHaveText("Install updates");
	await expect(page.getByTestId("select-none")).toBeDisabled();
	await expectFocusKept(page);
	await expect(page.getByTestId("select-all")).toBeFocused();
	await page.getByTestId("select-all").click();
	await expect(page.getByTestId("install")).toHaveText("Install 4 updates");
	await expect(page.getByTestId("select-all")).toBeDisabled();
});

test("the header checkbox and Ctrl+A select all", async ({ page }) => {
	await load(page);
	await page.getByTestId("tick-all").click();
	await expect(page.getByTestId("selection")).toHaveText("Nothing selected");
	await page.getByTestId("open-fd").focus();
	await page.keyboard.press("Control+a");
	await expect(page.getByTestId("install")).toHaveText("Install 4 updates");
});

test.describe("German at the window's narrowest", () => {
	test.use({ locale: "de-DE", viewport: { width: 760, height: 520 } });

	test("Select all and none step aside while they would run under Show log, and come back when there is room", async ({
		page,
	}) => {
		await load(page);
		await page.getByTestId("open-zen").click();
		await expect(page.getByTestId("select-none")).toBeHidden();
		await expect(page.getByTestId("selection")).toBeVisible();
		await page.setViewportSize({ width: 1280, height: 720 });
		await expect(page.getByTestId("select-none")).toBeVisible();
		const none = await page.getByTestId("select-none").boundingBox();
		const log = await page.getByTestId("log-toggle").boundingBox();
		expect((none?.x ?? 0) + (none?.width ?? 0)).toBeLessThanOrEqual(log?.x ?? 0);
	});
});
