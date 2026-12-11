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
