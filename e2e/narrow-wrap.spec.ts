import { expect, load, test } from "./helpers";
import { LANGUAGES } from "../src/shared/languages";

test.use({ locale: "de-DE" });

test("beside the pane, a long German status wraps and a by-hand command shows whole", async ({ page }) => {
	await load(page, "fixture=problems", { wait: "sentence" });
	await page.getByTestId("open-fd").click();

	// Every visible status in the narrowed list shows all its words: none is clipped or ends in an ellipsis.
	const cut = await page
		.locator('[data-testid^="status-"]:visible:not(.sr-only)')
		.evaluateAll((els) =>
			els.flatMap((el) =>
				el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1 ? [el.textContent] : [],
			),
		);

	expect(cut).toEqual([]);
	await expect(page.getByTestId("status-bun")).toHaveText("1.4.3 wiederherstellbar");

	await load(page);
	await page.getByTestId("open-fd").click();
	const command = page.getByTestId("status-comfyui");

	await expect(command).toHaveText("comfyui-update");
});

// 490 px is a 980 px browser window at 200% zoom.
test.describe("a German window at 200% zoom", () => {
	test.use({ locale: "de-DE", viewport: { width: 490, height: 720 } });

	test("the buttons after a run show their whole words", async ({ page }) => {
		await load(page, "fixture&browser=on&speed=8");
		await page.getByTestId("install").click();
		await expect(page.getByTestId("retry")).toBeVisible({ timeout: 20_000 });

		const cut = await page
			.locator("footer button:visible")
			.evaluateAll((all) => all.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent?.trim()));

		expect(cut).toEqual([]);
	});
});

test("text set to 200% in the browser gets the narrow layout, so nothing in the footer or the list runs together", async ({
	page,
	browserName,
}) => {
	test.skip(browserName === "webkit", "only Chromium lets a test set the browser's own text size");
	const browser = await page.context().newCDPSession(page);
	await browser.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
	await load(page, "fixture&browser=on");
	const count = await page.getByTestId("selection").boundingBox();
	const log = await page.getByTestId("log-toggle").boundingBox();
	expect(count && log && (count.x + count.width <= log.x || count.y + count.height <= log.y)).toBe(true);
	const versions = page.getByTestId("row-cursor").locator(".ver");
	expect(await versions.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
	await expect(page.getByTestId("row-cursor")).toContainText("3.29.15");

	// A line box lower than its text cuts the tops of the letters.
	const low = await page
		.locator(".tag-name, .row .chip")
		.evaluateAll(
			(els) =>
				els.filter(
					(el) => el.clientHeight > 0 && el.clientHeight < Number.parseFloat(getComputedStyle(el).fontSize) * 1.1,
				).length,
		);

	expect(low).toBe(0);
	const row = await page.getByTestId("row-cursor").boundingBox();
	const name = await page.getByTestId("row-cursor").locator(".tag-name").boundingBox();
	const ver = await versions.boundingBox();
	expect(row && name && ver && name.y + name.height <= ver.y + 1 && ver.y + ver.height <= row.y + row.height + 1).toBe(
		true,
	);
});

test.describe("a Russian window at its smallest", () => {
	test.use({ locale: "ru-RU", viewport: { width: 760, height: 520 } });

	test("after a run, the run bar's marks do not sit on each other", async ({ page }) => {
		await load(page, "fixture&speed=8");
		await page.getByTestId("install").click();
		await expect(page.getByTestId("done")).toBeVisible({ timeout: 20_000 });

		const lefts = await page
			.locator('[data-testid="runbar"] svg:visible')
			.evaluateAll((marks) => marks.map((m) => m.getBoundingClientRect().left));

		expect(lefts.every((x, i) => i === 0 || x - (lefts[i - 1] ?? 0) >= 12)).toBe(true);
	});
});

for (const { code } of LANGUAGES) {
	test.describe(code, () => {
		test.use({ locale: code, viewport: { width: 390, height: 780 } });

		// The body hides what sticks out, but focus() may still scroll it, which slides the whole window sideways.
		test("the tabs of a narrow window with its own buttons fit, so nothing can slide it sideways", async ({ page }) => {
			await load(page);
			await expect(page.locator("html")).toHaveAttribute("lang", new RegExp(`^${code}`));
			expect(await page.evaluate(() => document.body.scrollWidth - document.body.clientWidth)).toBe(0);
		});
	});
}
