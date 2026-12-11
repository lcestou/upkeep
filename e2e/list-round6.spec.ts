import { expect, load, test } from "./helpers";

test("a group heading sticks only over its own rows, and never covers a focused row", async ({ page }) => {
	await page.setViewportSize({ width: 980, height: 720 });
	await load(page);
	await page.getByTestId("group-fresh-toggle").click();
	const list = page.locator(".list");

	for (const at of [0, 120, 200, 260, 400, 600, 900, 2000]) {
		await list.evaluate((el, y) => (el.scrollTop = y), at);

		// Every heading stays inside its own group's box: past its last row it leaves with it.
		const out = await page.evaluate(() =>
			[...document.querySelectorAll(".group")].flatMap((g) => {
				const head = g.querySelector(".item.head")?.getBoundingClientRect();
				const box = g.getBoundingClientRect();

				return head && head.bottom > box.bottom + 0.5 ? [g.textContent?.trim().slice(0, 20)] : [];
			}),
		);

		expect(out, `scrolled to ${at}`).toEqual([]);
	}

	// A row reached from the keyboard sits below the column header and its heading.
	await list.evaluate((el) => (el.scrollTop = 0));
	await page.getByTestId("open-cursor").focus();

	for (let i = 0; i < 12; i++) {
		await page.keyboard.press("ArrowDown");

		const covered = await page.evaluate(() => {
			const row = document.activeElement?.closest(".item")?.getBoundingClientRect();
			const head = document.activeElement?.closest(".group")?.querySelector(".item.head")?.getBoundingClientRect();

			return row && head ? row.top < head.bottom - 0.5 && head.top < row.top : false;
		});

		expect(covered).toBe(false);
	}
});

test("the off Select all is an outlined box, never a filled square", async ({ page }) => {
	await load(page, "fixture=checking");
	const all = page.getByTestId("tick-all");
	await expect(all).toBeDisabled();
	await expect(all).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
	await expect(all).not.toHaveCSS("border-color", "rgba(0, 0, 0, 0)");
});

test("Add app reads as pressed while its panel is open", async ({ page }) => {
	await load(page);
	const add = page.getByTestId("add-app");
	await expect(add).toHaveAttribute("aria-expanded", "false");
	await add.click();
	await expect(page.getByTestId("add-pane")).toBeVisible();
	await expect(page.getByTestId("add-app")).toHaveAttribute("aria-expanded", "true");
});

test("restore points: one dash when empty, and a watched row says the way out", async ({ page }) => {
	await load(page, "fixture=problems", { wait: "sentence" });
	await expect(page.locator('[data-testid^="none-yet-"]')).toHaveCount(0);
	await expect(page.getByTestId("restore-na-cursor")).toHaveText("—");
	await expect(page.getByTestId("restore-na-cursor")).toHaveAttribute("title", "No restore point yet.");
	await expect(page.getByTestId("status-fzf")).toHaveText("Can restore 0.67.0");
	await expect(page.getByTestId("status-fzf")).toBeVisible();
});

test("a long path in a reason is cut to its last part, the advice after it stays", async ({ page }) => {
	await load(page, "fixture=problems", { wait: "sentence" });
	const line = page.getByTestId("sentence-lrcget");
	await expect(line).toContainText("…/lrcget.metainfo.xml");
	await expect(line).toHaveAttribute("title", /usr\/share\/metainfo\/lrcget\.metainfo\.xml/);
});

test("on a wide window the name column stops at 380 px", async ({ page }) => {
	await page.setViewportSize({ width: 1400, height: 900 });
	await load(page);

	const name = await page
		.getByTestId("row-cursor")
		.locator(".name")
		.evaluate((el) => el.getBoundingClientRect().width);

	expect(name).toBeLessThanOrEqual(380);
});

test.describe("German", () => {
	test.use({ locale: "de-DE" });

	test("Show log keeps the footer's right inset", async ({ page }) => {
		await load(page);
		await page.getByTestId("tab-history").click();

		const gap = await page.evaluate(() => {
			const bar = document.querySelector("footer.bar")?.getBoundingClientRect();
			const log = document.querySelector('[data-testid="log-toggle"]')?.getBoundingClientRect();

			return (bar?.right ?? 0) - (log?.right ?? 0);
		});

		expect(Math.round(gap)).toBe(16);
	});
});
