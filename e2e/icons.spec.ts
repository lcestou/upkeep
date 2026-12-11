import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright/test";
import { expect, load, test } from "./helpers";

/** Where the name's own words start on screen: the text node after any icon or slot, not the name's box. */
const textLeft = (page: Page, key: string) =>
	page.locator(`#name-${key}`).evaluate((el) => {
		const range = document.createRange();
		range.selectNodeContents(el.lastChild ?? el);

		return range.getBoundingClientRect().left;
	});

/** The name's left edge against the mark cell's right edge plus the row's column gap, for the same row. */
const markEdge = (page: Page, key: string) =>
	page.getByTestId(`row-${key}`).evaluate((row) => {
		const mark = row.querySelector(".cell.mark")?.getBoundingClientRect().right ?? Number.NaN;
		const gap = Number.parseFloat(getComputedStyle(row.querySelector(".hit") ?? row).columnGap);
		const name = row.querySelector(".tag-name")?.getBoundingClientRect().left ?? Number.NaN;

		return { mark: mark + gap, name };
	});

test("an app's own icon sits at the start of its name, and rows without one keep its slot so names line up", async ({
	page,
}) => {
	await load(page);
	const zen = page.getByTestId("icon-zen");

	await expect(zen).toBeVisible();
	expect(await zen.evaluate((el) => el.tagName)).toBe("IMG");
	await expect(zen).toHaveAttribute("alt", "");
	await expect(zen).toHaveAttribute("src", /^data:image\//);
	// The image is decorative and sits inside the name, so the name is still what the row says.
	await expect(page.locator("#name-zen")).toHaveText("Zen Browser");

	expect(Math.abs((await textLeft(page, "fd")) - (await textLeft(page, "zen")))).toBeLessThan(0.5);
	await expect(page.getByTestId("icon-slot-fd")).toHaveCount(1);
	await expect(page.locator("#name-fd img")).toHaveCount(0);

	// A reason under the name starts where the name's words start, beside an icon or the empty slot alike.
	const offsets = await page.locator(".cell.name").evaluateAll((cells) =>
		cells.flatMap((cell) => {
			const name = cell.querySelector(".tag-name");
			const sentence = cell.querySelector(".sentence");

			if (!name?.lastChild || !sentence) {
				return [];
			}

			const range = document.createRange();
			range.selectNodeContents(name.lastChild);
			const words = range.getBoundingClientRect().left;
			range.selectNodeContents(sentence);

			return [Math.abs(range.getBoundingClientRect().left - words)];
		}),
	);

	expect(offsets.length).toBeGreaterThan(0);
	expect(Math.max(...offsets)).toBeLessThan(0.5);

	// The icon lines up with the name's words: their vertical centres agree within a pixel.
	const centres = await page.locator("#name-zen").evaluate((el) => {
		const img = el.querySelector("img")?.getBoundingClientRect();
		const range = document.createRange();
		range.selectNodeContents(el.lastChild ?? el);
		const text = range.getBoundingClientRect();

		return { img: (img?.top ?? 0) + (img?.height ?? 0) / 2, text: text.top + text.height / 2 };
	});

	expect(Math.abs(centres.img - centres.text)).toBeLessThanOrEqual(1);

	await page.getByTestId("open-zen").click();
	await expect(page.getByTestId("pane-icon")).toBeVisible();
	await expect(page.getByTestId("pane-icon")).toHaveAttribute("alt", "");
	await expect(page.getByTestId("pane-icon")).toHaveAttribute("width", "20");

	// Fresh rows dim the picture with opacity only; their group is folded until opened, and its rows ask on showing.
	await page.getByTestId("group-fresh-toggle").click();
	await expect(page.getByTestId("icon-ghostty")).toHaveCSS("opacity", "0.55");
	await expect(page.getByTestId("icon-ghostty")).toHaveCSS("filter", "none");
});

test("with no icon in the list there is no slot and the name starts where it always did", async ({ page }) => {
	await load(page, "fixture&icons=none");
	await expect(page.locator('[data-testid^="icon-"]')).toHaveCount(0);
	const fd = await markEdge(page, "fd");

	expect(Math.abs(fd.name - fd.mark)).toBeLessThan(0.5);
	expect(Math.abs((await textLeft(page, "fd")) - fd.mark)).toBeLessThan(0.5);
	await page.getByTestId("open-zen").click();
	await expect(page.getByTestId("detail-zen")).toBeVisible();
	await expect(page.getByTestId("pane-icon")).toHaveCount(0);
});

test("a changed icon reaches the row and the pane with no reload", async ({ page }) => {
	await load(page, "fixture&iconswap=cursor");
	const icon = page.getByTestId("icon-cursor");
	await expect(icon).toHaveAttribute("src", /^data:/);
	const before = await icon.getAttribute("src");

	await page.getByTestId("open-cursor").click();
	await expect(page.getByTestId("pane-icon")).toHaveAttribute("src", before ?? "");
	// A mark on the page that a reload would wipe.
	await page.evaluate(() => (document.body.dataset.stay = "yes"));
	await expect(icon).not.toHaveAttribute("src", before ?? "");
	await expect(page.getByTestId("pane-icon")).toHaveAttribute("src", (await icon.getAttribute("src")) ?? "");
	await expect(page.locator("body")).toHaveAttribute("data-stay", "yes");
});

test.describe("at 760 by 520", () => {
	test.use({ viewport: { width: 760, height: 520 } });

	test("a long name with an icon still ends in an ellipsis, the icon kept at its start", async ({ page }) => {
		await load(page);
		// The fixture has no long-named app with an icon, so the name's words grow in place; the CSS is what is tested.
		const name = page.locator("#name-zen");
		await name.evaluate((el) => {
			if (el.lastChild) {
				el.lastChild.textContent = "Zen Browser Twilight Nightly Developer Edition With A Very Long Name Indeed";
			}
		});
		await expect(name).toHaveCSS("text-overflow", "ellipsis");
		expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
		const [box, img] = await Promise.all([name.boundingBox(), page.getByTestId("icon-zen").boundingBox()]);
		expect(Math.abs((img?.x ?? 0) - (box?.x ?? 1))).toBeLessThan(0.5);
	});
});

test("axe finds nothing in the list with icons", async ({ page }) => {
	await load(page);
	await page.getByTestId("group-fresh-toggle").click();
	await expect(page.getByTestId("icon-ghostty")).toBeVisible();
	await page.waitForTimeout(400);
	const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();

	expect(r.violations.flatMap((v) => v.nodes.map((n) => `${v.id} | ${n.target.join(" ")}`))).toEqual([]);
});
