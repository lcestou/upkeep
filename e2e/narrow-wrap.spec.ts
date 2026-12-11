import { expect, load, test } from "./helpers";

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

test.describe("on a phone", () => {
	test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

	test("a long name with an icon wraps, and the icon stays on its first line", async ({ page }) => {
		await load(page);
		const name = page.locator("#name-zen");
		await expect(page.getByTestId("icon-zen")).toBeVisible();
		// The fixture has no long-named app with an icon, so the name's words grow in place; the wrapping is what is tested.
		await name.evaluate((el) => {
			if (el.lastChild) {
				el.lastChild.textContent = "Zen Browser Twilight Nightly Developer Edition With A Very Long Name";
			}
		});
		const [box, img] = await Promise.all([name.boundingBox(), page.getByTestId("icon-zen").boundingBox()]);
		const line = Number.parseFloat(await name.evaluate((el) => getComputedStyle(el).lineHeight));

		expect(box?.height ?? 0).toBeGreaterThan(line * 1.5);
		expect((img?.y ?? 0) - (box?.y ?? 0)).toBeLessThan(line);
		expect(Math.abs((img?.x ?? 0) - (box?.x ?? 1))).toBeLessThan(0.5);
	});
});
