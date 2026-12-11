import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright/test";
import { expect, load, test } from "./helpers";

const ops = (page: Page) => page.evaluate(() => (globalThis as { upkeepOps?: Array<string> }).upkeepOps ?? []);

test("an update that fixes a security problem wears a chip, and its pane lists the IDs as links", async ({ page }) => {
	await load(page);
	const chip = page.getByTestId("row-fd").getByTestId("chip-security");
	await expect(chip).toHaveText("Security fix");
	await expect(chip).toHaveAttribute("title", "This update fixes a security problem. Open the row to see which.");
	// Only the row with a fix wears it.
	await expect(page.getByTestId("chip-security")).toHaveCount(1);
	await page.getByTestId("open-fd").click();
	const pane = page.getByTestId("detail-fd");
	await expect(pane.getByTestId("security-heading")).toHaveText("Security fix");
	await expect(pane.getByTestId("security-id")).toHaveText(["CVE-2026-31337", "GHSA-q4w7-2v5m-9xjc"]);
	await expect(pane.getByTestId("security-hint")).toHaveText(
		"Found in the release notes, the project's advisories on GitHub, or OSV.dev. Each opens its page in your browser.",
	);
	await expect(pane.getByTestId("security-notes")).toHaveCount(0);
	await pane.getByTestId("security-id").first().click();
	await expect.poll(() => ops(page)).toContain("open advisory CVE-2026-31337");
	// A row with no fix has no such block.
	await page.getByTestId("open-zen").click();
	await expect(page.getByTestId("detail-zen").getByTestId("security")).toHaveCount(0);
});

test("Except security fixes shows only while there is a wait, and lets a fix through it", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("setting-wait-security")).toHaveCount(0);
	await page.getByTestId("setting-wait-days").selectOption("7");
	await expect(page.getByTestId("setting-wait-security-label")).toHaveText("Except security fixes");
	await expect(page.getByTestId("setting-wait-security-hint")).toHaveText("Security fixes are offered at once.");
	await expect(page.getByTestId("setting-wait-security-more-text")).toHaveText(
		"An update whose fix a security advisory lists, on GitHub or OSV.dev, is offered at once. One only its release notes mention still waits. It installs by itself only for an app set to Auto.",
	);
	await expect(page.getByTestId("setting-wait-security")).toBeChecked();
	await page.getByTestId("tab-updates").click();
	// fd came out three days ago, inside the seven-day wait, but its security fix is offered at once.
	await expect(page.getByTestId("status-fd")).toHaveText("Ready");
	await page.getByTestId("tab-settings").click();
	await page.getByTestId("setting-wait-security").uncheck();
	await page.getByTestId("tab-updates").click();
	await expect(page.getByTestId("status-fd")).toHaveText(/^Offered from /);
	await page.getByTestId("tab-settings").click();
	await page.getByTestId("setting-wait-days").selectOption("0");
	await expect(page.getByTestId("setting-wait-security")).toHaveCount(0);
});

/**
 * Puts fd's row in the glyph-only layout lib/fit.ts gives a row whose words overflow. fd's short name never overflows
 * in the fixture at any width the desktop layout keeps, so the class is set by hand; fit.ts watches text, not classes.
 */
async function compact(page: Page) {
	const line = page.getByTestId("row-fd").locator(".line");

	await line.evaluate((el) => el.classList.add("compact"));
	await expect(line).toHaveClass(/compact/);
}

test("on a narrow row the Security fix chip shows its shield and keeps its words for assistive tech", async ({
	page,
}) => {
	await load(page);
	await compact(page);
	const chip = page.getByTestId("row-fd").getByTestId("chip-security");
	await expect(chip.locator(".shield")).toBeVisible();

	const ct = await chip
		.locator(".ct")
		.evaluate((el) => ({ display: getComputedStyle(el).display, width: el.getBoundingClientRect().width }));

	expect(ct.display).not.toBe("none");
	expect(ct.width).toBeLessThanOrEqual(1);
	await expect(page.getByTestId("open-fd")).toHaveAccessibleName(/Security fix/);
});

for (const width of [1280, 920]) {
	test(`a row with the Security fix chip passes the WCAG 2.2 AA scan at ${width} px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 720 });
		await load(page);

		if (width < 1000) {
			await compact(page);
		}

		const r = await new AxeBuilder({ page })
			.include('[data-testid="row-fd"]')
			.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
			.analyze();

		expect(r.violations.flatMap((v) => v.nodes.map((n) => `${v.id} | ${n.target.join(" ")}`))).toEqual([]);
	});
}
