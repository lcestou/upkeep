import { expect, load, test } from "./helpers";

test("round 5 list checks", async ({ page }) => {
	await load(page);

	// One dash glyph in one font in every not-applicable cell.
	const fonts = await page.evaluate(() =>
		[...document.querySelectorAll(".na")].map((el) => `${el.textContent}|${getComputedStyle(el).fontFamily}`),
	);

	expect(new Set(fonts).size).toBe(1);
	// The command takes a CSS ellipsis, not a bare clip, beside the pane, and keeps "Run" before it.
	await page.getByTestId("open-comfyui").click();
	const cmd = page.getByTestId("status-comfyui");
	await expect(cmd).toHaveCSS("text-overflow", "ellipsis");
	await expect(page.getByTestId("row-comfyui").locator(".run-label")).toBeVisible();
	// The group heading sticks under the column header.
	await page.locator(".list").evaluate((el) => (el.scrollTop = 100));

	const top = await page
		.locator(".item.head")
		.first()
		.evaluate((el) => el.getBoundingClientRect().top - (el.closest(".list")?.getBoundingClientRect().top ?? 0));

	expect(Math.round(top)).toBe(34);
	// One footer height on every view, down to the window's bottom edge.
	await page.getByTestId("tab-history").click();
	await expect(page.locator("footer.bar")).toHaveCSS("height", "64px");
	const bottom = await page.locator("footer.bar").evaluate((el) => el.getBoundingClientRect().bottom);
	expect(Math.round(bottom)).toBe(page.viewportSize()?.height);
});
