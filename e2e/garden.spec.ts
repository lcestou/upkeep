import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright/test";
import { expect, load, test } from "./helpers";

/** The garden's plants that are drawn now (the small ones drop out on a narrow list). */
async function plantsShown(page: Page): Promise<number> {
	return page
		.locator('[data-testid="garden"] .plant')
		.evaluateAll((plants) => plants.filter((p) => getComputedStyle(p).display !== "none").length);
}

test("the garden grows behind a calm list: every app fresh, and no apps yet", async ({ page }) => {
	await load(page, "fixture=empty", { wait: "sentence" });
	await expect(page.getByTestId("garden")).toHaveCount(1);
	expect(await plantsShown(page)).toBe(8);
	await load(page, "fixture=none", { wait: "sentence" });
	await expect(page.getByTestId("garden")).toHaveCount(1);
});

test("the garden steps aside while there is something to do or something open", async ({ page }) => {
	await load(page, "fixture");
	await expect(page.getByTestId("garden")).toHaveCount(0);
	await load(page, "fixture=empty", { wait: "sentence" });
	await page.getByTestId("group-fresh-toggle").click();
	await expect(page.getByTestId("garden")).toHaveCount(0);
	await page.getByTestId("group-fresh-toggle").click();
	await expect(page.getByTestId("garden")).toHaveCount(1);
});

test("the garden sits behind the list and never takes a click", async ({ page }) => {
	await load(page, "fixture=empty", { wait: "sentence" });
	const garden = page.getByTestId("garden");
	await expect(garden).toHaveCSS("pointer-events", "none");
	await expect(garden).toHaveCSS("z-index", "-1");
	await expect(garden).toHaveAttribute("aria-hidden", "true");
	// The wrap is its own stacking context, so -1 is behind the list, not behind the window.
	await expect(page.locator(".wrap")).toHaveCSS("isolation", "isolate");
});

test.describe("a narrow list", () => {
	test.use({ viewport: { width: 860, height: 720 } });

	test("keeps the four big plants and drops the small ones", async ({ page }) => {
		await load(page, "fixture=empty", { wait: "sentence" });
		expect(await plantsShown(page)).toBe(4);
	});
});

test.describe("a phone through browser access", () => {
	test.use({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });

	test("draws no plant", async ({ page }) => {
		await load(page, "fixture=empty&browser=on", { wait: "sentence" });
		expect(await plantsShown(page)).toBe(0);
	});
});

test("a calm list with the garden passes the WCAG 2.2 AA scan", async ({ page }) => {
	await load(page, "fixture=empty", { wait: "sentence" });
	await page.waitForTimeout(400);
	const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
	expect(r.violations.flatMap((v) => v.nodes.map((n) => `${v.id} | ${n.target.join(" ")}`))).toEqual([]);
});
