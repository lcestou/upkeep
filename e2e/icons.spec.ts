import { AxeBuilder } from "@axe-core/playwright";
import { expect, load, test } from "./helpers";

test("an app's own icon shows in its pane beside the name, and never in the list", async ({ page }) => {
	await load(page);
	// The list stays a ledger: the state glyph is the only picture on a row.
	await expect(page.locator(".cell.name img")).toHaveCount(0);

	await page.getByTestId("open-zen").click();
	const icon = page.getByTestId("pane-icon");

	await expect(icon).toBeVisible();
	expect(await icon.evaluate((el) => el.tagName)).toBe("IMG");
	await expect(icon).toHaveAttribute("alt", "");
	await expect(icon).toHaveAttribute("width", "20");
	await expect(icon).toHaveAttribute("src", /^data:image\//);
	// The image is decorative and sits inside the heading, so the heading still reads as the name.
	await expect(page.locator("#pane-name-zen")).toHaveText("Zen Browser");

	// The icon lines up with the name's words: their vertical centres agree within a pixel.
	const centres = await page.locator("#pane-name-zen").evaluate((el) => {
		const img = el.querySelector("img")?.getBoundingClientRect();
		const range = document.createRange();
		range.selectNodeContents(el.lastChild ?? el);
		const text = range.getBoundingClientRect();

		return { img: (img?.top ?? 0) + (img?.height ?? 0) / 2, text: text.top + text.height / 2 };
	});

	expect(Math.abs(centres.img - centres.text)).toBeLessThanOrEqual(1);
});

test("an app with no icon has nothing before its name in the pane", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-fd").click();
	await expect(page.getByTestId("detail-fd")).toBeVisible();
	await expect(page.getByTestId("pane-icon")).toHaveCount(0);

	await load(page, "fixture&icons=none");
	await page.getByTestId("open-zen").click();
	await expect(page.getByTestId("detail-zen")).toBeVisible();
	await expect(page.getByTestId("pane-icon")).toHaveCount(0);
});

test("a changed icon reaches an open pane with no reload", async ({ page }) => {
	await load(page, "fixture&iconswap=cursor");
	await page.getByTestId("open-cursor").click();
	const icon = page.getByTestId("pane-icon");

	await expect(icon).toHaveAttribute("src", /^data:/);
	const before = await icon.getAttribute("src");
	// A mark on the page that a reload would wipe.
	await page.evaluate(() => (document.body.dataset.stay = "yes"));
	await expect(icon).not.toHaveAttribute("src", before ?? "");
	await expect(icon).toHaveAttribute("src", /^data:/);
	await expect(page.locator("body")).toHaveAttribute("data-stay", "yes");
});

test.describe("at 760 by 520", () => {
	test.use({ viewport: { width: 760, height: 520 } });

	test("a long name on a row ends in an ellipsis on its one line", async ({ page }) => {
		await load(page);
		// The fixture has no long-named app, so the name's words grow in place; the CSS is what is tested.
		const name = page.locator("#name-zen");
		await name.evaluate((el) => {
			el.textContent = "Zen Browser Twilight Nightly Developer Edition With A Very Long Name Indeed";
		});
		await expect(name).toHaveCSS("text-overflow", "ellipsis");
		await expect(name).toHaveCSS("white-space", "nowrap");
		expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
	});
});

test("axe finds nothing in a pane with an icon", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-zen").click();
	await expect(page.getByTestId("pane-icon")).toBeVisible();
	const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();

	expect(r.violations.flatMap((v) => v.nodes.map((n) => `${v.id} | ${n.target.join(" ")}`))).toEqual([]);
});
