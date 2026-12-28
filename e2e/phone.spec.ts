import type { Page } from "playwright/test";
import { SIGNIN_REASONS } from "../src/mainview/lib/signin";
import { expect, load, test } from "./helpers";

// A phone through browser access: the narrow layout (under 760 px, app.css) at a common phone and the narrowest one.
const PHONES = [
	{ width: 390, height: 844 },
	{ width: 360, height: 740 },
];

const BROWSER = "fixture&browser=on";

/** The page never scrolls sideways: nothing reaches past the screen's right edge. */
async function expectNoSideScroll(page: Page) {
	const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
	expect(scroll, "page scrolls sideways").toBeLessThanOrEqual(inner);
}

/**
 * Every button, tab, select and tick a finger can reach measures 44 by 44 at least. Each one is scrolled into view
 * first; one that is still covered (a list behind the detail sheet, a row under the sticky head) is not a target.
 */
async function expectTouchTargets(page: Page) {
	const small = await page.evaluate(() => {
		const out: Array<string> = [];

		for (const el of document.querySelectorAll<HTMLElement>('button, [role="tab"], select, input[type="checkbox"]')) {
			// A link inside a sentence is exempt, as WCAG 2.5.8 has it: it is as tall as the line it sits in.
			if (el.closest("[inert]") || el.getClientRects().length === 0 || getComputedStyle(el).display === "inline") {
				continue;
			}

			el.scrollIntoView({ block: "center", inline: "nearest" });
			const r = el.getBoundingClientRect();
			const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);

			if (!hit || !(el === hit || el.contains(hit) || hit.contains(el))) {
				continue;
			}

			if (r.width < 44 || r.height < 44) {
				out.push(
					`${el.dataset.testid ?? el.textContent?.trim() ?? el.tagName} ${Math.round(r.width)}x${Math.round(r.height)}`,
				);
			}
		}

		return out;
	});

	expect(small, "touch targets under 44 by 44").toEqual([]);
}

/** Both checks, after the view has settled. */
async function expectFits(page: Page) {
	await page.waitForTimeout(350);
	await expectNoSideScroll(page);
	await expectTouchTargets(page);
	await expectNoSideScroll(page);
}

for (const phone of PHONES) {
	test.describe(`on a ${phone.width} px phone`, () => {
		test.use({ viewport: phone, isMobile: true, hasTouch: true });

		test("Updates fits the screen, with 14 px text at least and Install in reach", async ({ page }) => {
			await load(page, BROWSER);
			const size = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.body).fontSize));
			expect(size).toBeGreaterThanOrEqual(14);
			const status = page.getByTestId("status-fd");
			expect(await status.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(
				14,
			);
			await expectFits(page);
			const install = page.getByTestId("install");
			await expect(install).toBeInViewport({ ratio: 1 });
			const box = await install.boundingBox();
			expect(box?.width).toBeGreaterThan(phone.width / 2);
			await install.tap();
			await expect(page.getByTestId("runbar-brief")).toBeVisible();
			await expect(page.getByTestId("stop")).toBeInViewport({ ratio: 1 });
			await expectFits(page);
		});

		test("a row's detail opens over the whole list and Back to list closes it", async ({ page }) => {
			await load(page, BROWSER);
			await page.getByTestId("open-fd").tap();
			const pane = page.getByTestId("inspector");
			await expect(pane).toBeVisible();
			// Once its slide in has ended.
			await expect.poll(async () => (await pane.boundingBox())?.x).toBe(0);
			expect((await pane.boundingBox())?.width).toBe(phone.width);
			await expectFits(page);
			await page.getByTestId("inspector-close").tap();
			await expect(pane).toHaveCount(0);
			await expect(page.getByTestId("row-fd")).toBeInViewport();
		});

		test("History, Settings, Cleanup and the log fit the screen", async ({ page }) => {
			await load(page, `${BROWSER}&cleanup=on`);

			for (const tab of ["history", "settings", "cleanup"]) {
				await page.getByTestId(`tab-${tab}`).tap();
				await expect(page.getByTestId(`tab-${tab}`)).toHaveAttribute("aria-selected", "true");
				await expectFits(page);
			}

			await page.getByTestId("tab-updates").tap();
			await page.getByTestId("log-toggle").tap();
			await expect(page.getByTestId("log-toggle")).toHaveAttribute("aria-expanded", "true");
			await expectFits(page);
		});

		test("the System group fits the screen", async ({ page }) => {
			await load(page, `${BROWSER}&system=show`);
			await expectFits(page);
		});

		test("every sign-in page fits the screen", async ({ page }) => {
			for (const reason of SIGNIN_REASONS) {
				await page.goto(`/?signin=${reason}`);
				await expect(page.getByTestId("signin")).toBeVisible();
				await expectFits(page);
			}
		});
	});
}

// The longest tab labels among the ten languages fit a 320 px phone in full, never cut with an ellipsis.
for (const locale of ["de-DE", "pl-PL", "ru-RU"]) {
	test.describe(`${locale} on a 320 px phone`, () => {
		test.use({ locale, viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });

		test("every tab shows its whole label", async ({ page }) => {
			await load(page, BROWSER);

			const cut = await page
				.getByRole("tab")
				.evaluateAll((tabs) => tabs.filter((t) => t.scrollWidth > t.clientWidth).map((t) => t.textContent?.trim()));

			expect(cut).toEqual([]);
		});
	});
}

for (const phone of PHONES) {
	test.describe(`in German on a ${phone.width} px phone`, () => {
		test.use({ locale: "de-DE", viewport: phone, isMobile: true, hasTouch: true });

		test("the four tabs, Cleanup among them, show their whole labels on the screen", async ({ page }) => {
			await load(page, `${BROWSER}&cleanup=on`);
			await expect(page.getByRole("tab")).toHaveCount(4);

			const cut = await page
				.getByRole("tab")
				.evaluateAll((tabs) =>
					tabs
						.filter((t) => t.scrollWidth > t.clientWidth || t.getBoundingClientRect().right > innerWidth)
						.map((t) => t.textContent?.trim()),
				);

			expect(cut).toEqual([]);
		});

		test("Upkeep's own update row gives each of its texts a place", async ({ page }) => {
			await load(page, `${BROWSER}&self=available`);
			const parts = ["self-version", "self-sentence", "self-notes", "self-elsewhere"];
			const boxes = await Promise.all(parts.map((id) => page.getByTestId(id).boundingBox()));

			const over = parts.flatMap((id, i) =>
				boxes.slice(i + 1).flatMap((b, j) => {
					const a = boxes[i];

					const apart =
						!a || !b || a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

					return apart ? [] : [`${id} over ${parts[i + 1 + j]}`];
				}),
			);

			expect(over).toEqual([]);
			expect(boxes.every((b) => b !== null && b.x + b.width <= phone.width)).toBe(true);
			expect(boxes[1]?.width).toBeGreaterThan(phone.width / 2);
		});
	});
}
