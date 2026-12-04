import { expect, load, sentence, test } from "./helpers";

declare global {
	/** How many times a spec saw a list line's box read. */
	var upkeepItemReads: number | undefined;
}

/**
 * How much layout work the list does while apps change in place. These read the work itself (layout reads per row),
 * not what is shown: the other specs hold what is shown.
 */

test("a check that moves no row leaves the list's rows unmeasured", async ({ page }) => {
	await load(page);
	await page.evaluate(() => {
		const read = Element.prototype.getBoundingClientRect;
		globalThis.upkeepItemReads = 0;
		Element.prototype.getBoundingClientRect = function (this: Element) {
			if (this.classList.contains("item")) {
				globalThis.upkeepItemReads = (globalThis.upkeepItemReads ?? 0) + 1;
			}

			return read.call(this);
		};
	});
	const rows = await page.locator("[data-row]").count();
	await page.getByTestId("check").click();
	await expect(sentence(page)).toHaveText(/^Checking/);
	await expect(sentence(page)).not.toHaveText(/^Checking/, { timeout: 10_000 });
	// Every app sends an event or two; were the list rebuilt each time, flip would measure every row at each one.
	expect(rows).toBeGreaterThan(5);
	expect(await page.evaluate(() => globalThis.upkeepItemReads)).toBe(0);
});
