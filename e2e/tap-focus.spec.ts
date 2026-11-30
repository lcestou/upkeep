import type { Page } from "playwright/test";
import { expect, load, test } from "./helpers";

// The focus ring shows for the keyboard only. Opening a row's detail moves focus to Back to list and closing it moves
// focus back to the row; after a tap or a click neither may draw a ring, after Enter and Escape both must.

const BROWSER = "fixture&browser=on";

/** What the focused element draws, and every element in the page that draws an outline at all. */
async function rings(page: Page) {
	return page.evaluate(() => {
		const drawn = [...document.querySelectorAll<HTMLElement>("*")].flatMap((el) =>
			getComputedStyle(el).outlineStyle === "none" ? [] : [el.dataset.testid ?? el.localName],
		);

		const active = document.activeElement;
		const style = active ? getComputedStyle(active) : null;

		return {
			active: active?.getAttribute("data-testid") ?? undefined,
			outline: style && style.outlineStyle !== "none" ? `${style.outlineStyle} ${style.outlineWidth}` : "none",
			drawn,
		};
	});
}

/**
 * Safari on a phone focuses no button it taps, so focus stays on nothing and the browser would draw the ring on the
 * focus Upkeep then moves by script. A mousedown that does nothing reproduces that in both engines here.
 */
async function tapLikeSafari(page: Page) {
	await page.addInitScript(() =>
		addEventListener(
			"mousedown",
			(e) => {
				e.preventDefault();
			},
			{ capture: true },
		),
	);
}

const SIZES = [
	{ name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
	{ name: "window", viewport: { width: 980, height: 720 }, isMobile: false, hasTouch: false },
];

for (const size of SIZES) {
	test.describe(`at ${size.name} width`, () => {
		test.use({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.hasTouch });

		for (const safari of [false, true]) {
			test(`a ${size.hasTouch ? "tap" : "click"} on a row, then Back, draws no ring${safari ? " (focus left on nothing)" : ""}`, async ({
				page,
			}) => {
				if (safari) {
					await tapLikeSafari(page);
				}

				await load(page, BROWSER);
				const press = (id: string) => (size.hasTouch ? page.getByTestId(id).tap() : page.getByTestId(id).click());
				await press("open-fd");
				await expect(page.getByTestId("inspector")).toBeVisible();
				await expect.poll(async () => (await rings(page)).drawn).toEqual([]);

				if (size.name === "phone") {
					expect((await rings(page)).active).toBe("inspector-close");
				}

				await press("inspector-close");
				await expect(page.getByTestId("inspector")).toHaveCount(0);
				await expect.poll(async () => (await rings(page)).active).toBe("open-fd");
				expect(await rings(page)).toMatchObject({ outline: "none", drawn: [] });
			});
		}

		test("nothing draws a ring at start, and Tab after a tap brings the ring back", async ({ page }) => {
			await load(page, BROWSER);
			expect(await page.evaluate(() => document.documentElement.dataset.input)).toBe("pointer");
			await expect.poll(async () => (await rings(page)).drawn).toEqual([]);
			await (size.hasTouch ? page.getByTestId("open-fd").tap() : page.getByTestId("open-fd").click());
			await expect(page.getByTestId("inspector")).toBeVisible();
			await page.keyboard.press("Tab");
			expect(await page.evaluate(() => document.documentElement.dataset.input)).toBe("key");
			expect((await rings(page)).outline).toBe("solid 2px");
		});

		test("Enter on a row, then Escape, shows the ring", async ({ page }) => {
			await load(page, BROWSER);
			await page.getByTestId("open-fd").focus();
			await page.keyboard.press("Enter");
			await expect(page.getByTestId("inspector")).toBeVisible();
			const open = await rings(page);
			expect(open.active).toBe(size.name === "phone" ? "inspector-close" : "open-fd");
			expect(open.outline).toBe("solid 2px");
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("inspector")).toHaveCount(0);
			await expect.poll(async () => (await rings(page)).active).toBe("open-fd");
			expect((await rings(page)).outline).toBe("solid 2px");
		});
	});
}
