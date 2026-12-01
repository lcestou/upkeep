import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright/test";
import { expect, load, test } from "./helpers";

/** The garden's plants that are drawn now (the small ones drop out on a narrow list). */
async function plantsShown(page: Page): Promise<number> {
	return page
		.locator('[data-testid="garden"] .plant')
		.evaluateAll((plants) => plants.filter((p) => getComputedStyle(p).display !== "none").length);
}

test("the garden is always there: with updates ready, with Needs a look, with Fresh open, empty, and through a run", async ({
	page,
}) => {
	for (const query of ["fixture", "fixture=empty", "fixture=calm", "fixture=none"]) {
		await load(page, query, { wait: "sentence" });
		await expect(page.getByTestId("garden"), query).toHaveCount(1);
	}

	expect(await plantsShown(page)).toBe(8);
	await load(page, "fixture=calm", { wait: "sentence" });
	await page.getByTestId("group-fresh-toggle").click();
	await expect(page.getByTestId("garden")).toHaveCount(1);
	await load(page, "fixture&speed=0.4");
	await page.getByTestId("install").click();
	await expect(page.getByTestId("state-sentence")).toHaveText(/^Installing /);
	expect(await page.getByTestId("garden").count()).toBe(1);
});

test("the garden sits behind the list and never takes a click, rows included", async ({ page }) => {
	await load(page, "fixture", { wait: "sentence" });
	const garden = page.getByTestId("garden");
	await expect(garden).toHaveCSS("pointer-events", "none");
	await expect(garden).toHaveCSS("z-index", "-1");
	await expect(garden).toHaveAttribute("aria-hidden", "true");
	// The wrap is its own stacking context, so -1 is behind the list, not behind the window.
	await expect(page.locator(".wrap")).toHaveCSS("isolation", "isolate");
	// Over the biggest plant the list is on top. elementFromPoint skips pointer-events none, so the art takes hits
	// for this one probe: if it sat above the list, the probe would meet a plant.
	const box = await page.locator('[data-testid="garden"] .plant').first().boundingBox();
	const point = { x: (box?.x ?? 0) + (box?.width ?? 0) / 2, y: (box?.y ?? 0) + (box?.height ?? 0) / 3 };

	const hit = await page.evaluate(({ x, y }) => {
		const garden = document.querySelector<HTMLElement>('[data-testid="garden"]');
		const plants = [...document.querySelectorAll<SVGElement>('[data-testid="garden"] .plant')];

		garden?.style.setProperty("pointer-events", "auto");
		plants.forEach((p) => p.style.setProperty("pointer-events", "auto"));
		const top = document.elementFromPoint(x, y);
		garden?.style.removeProperty("pointer-events");
		plants.forEach((p) => p.style.removeProperty("pointer-events"));

		return top?.closest('[data-testid="app-list"]') !== null;
	}, point);

	expect(hit).toBe(true);
});

test.describe("a short window", () => {
	test.use({ viewport: { width: 980, height: 400 } });

	test("draws no plant", async ({ page }) => {
		await load(page, "fixture=calm", { wait: "sentence" });
		expect(await plantsShown(page)).toBe(0);
	});
});

test.describe("a narrow list", () => {
	test.use({ viewport: { width: 860, height: 720 } });

	test("keeps the four big plants and drops the small ones", async ({ page }) => {
		await load(page, "fixture=calm", { wait: "sentence" });
		expect(await plantsShown(page)).toBe(4);
	});
});

test.describe("a phone through browser access", () => {
	test.use({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });

	test("draws no plant", async ({ page }) => {
		await load(page, "fixture=calm&browser=on", { wait: "sentence" });
		expect(await plantsShown(page)).toBe(0);
	});
});

for (const query of ["fixture=calm", "fixture"]) {
	test(`the list with the garden passes the WCAG 2.2 AA scan (${query})`, async ({ page }) => {
		await load(page, query, { wait: "sentence" });
		await page.waitForTimeout(400);

		const r = await new AxeBuilder({ page })
			.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
			.analyze();

		expect(r.violations.flatMap((v) => v.nodes.map((n) => `${v.id} | ${n.target.join(" ")}`))).toEqual([]);
	});
}
