import type { Page } from "playwright/test";
import { expect, expectFocusKept, load, sentence, test } from "./helpers";

const focused = (page: Page) =>
	page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName ?? "");

test("first focus is the list, and Install is at most six Tab presses away", async ({ page }) => {
	await load(page);
	expect(await focused(page)).toBe("open-cursor");
	let presses = 0;

	while ((await focused(page)) !== "install" && presses < 10) {
		await page.keyboard.press("Tab");
		presses++;
	}

	expect(await focused(page)).toBe("install");
	expect(presses).toBeLessThanOrEqual(6);
	// The list is one tab stop: no second row button and no row tick on the way.
	await page.getByTestId("open-cursor").focus();
	const stops: Array<string> = [];

	for (let i = 0; i < presses; i++) {
		await page.keyboard.press("Tab");
		stops.push(await focused(page));
	}

	expect(stops.filter((s) => s.startsWith("open-") || s.startsWith("tick-"))).toEqual([]);
});

test("keyboard only, from first focus to the summary and back", async ({ page }) => {
	await load(page, "fixture&speed=4");

	for (let i = 0; i < 8 && (await focused(page)) !== "install"; i++) {
		await page.keyboard.press("Tab");
	}

	await expect(page.getByTestId("install")).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("stop")).toBeFocused();
	await expect(sentence(page)).toHaveText("3 updated, 1 failed", { timeout: 20_000 });
	await expectFocusKept(page);
	// Focus lands on the summary's primary, Done; the failure's Retry is in its pane, which the run opened.
	await expect(page.getByTestId("done")).toBeFocused();
	await expect(page.getByTestId("retry-one")).toBeVisible();
	await page.keyboard.press("Enter");
	// Round three: the failed app is ready again after Done.
	await expect(sentence(page)).toHaveText("1 update ready");
	await expectFocusKept(page);
});

test("Space ticks the focused row, Enter and Right open it, Left closes it, Home and End jump", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-fd").focus();
	await page.keyboard.press(" ");
	await expect(page.getByTestId("tick-fd")).not.toBeChecked();
	await expect(page.getByTestId("inspector")).toHaveCount(0);
	await page.keyboard.press(" ");
	await expect(page.getByTestId("tick-fd")).toBeChecked();
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("detail-fd")).toBeVisible();
	await page.keyboard.press("ArrowLeft");
	await expect(page.getByTestId("inspector")).toHaveCount(0);
	await page.keyboard.press("ArrowRight");
	await expect(page.getByTestId("detail-fd")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("open-fd")).toBeFocused();
	await page.keyboard.press("End");
	await expect(page.getByTestId("open-lrcget")).toBeFocused();
	await page.keyboard.press("Home");
	await expect(page.getByTestId("open-cursor")).toBeFocused();
	await expect(page.getByTestId("tick-cursor")).toHaveAttribute("tabindex", "-1");
});

/** Focuses the last control the window's Tab loop counts, and reports whether the page then stops a Tab from leaving. */
async function tabPastLast(page: Page): Promise<boolean> {
	await page.evaluate(() => {
		const stops = [
			...document.querySelectorAll<HTMLElement>(
				'button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]), [tabindex="0"]',
			),
		].filter((el) => el.offsetParent !== null && !el.closest("[inert]"));

		stops.at(-1)?.focus();
		// Registered after the page's own handler, so it sees whether that one stopped the key.
		globalThis.addEventListener("keydown", (e) => {
			document.body.dataset.tabKept = String(e.defaultPrevented);
		});
	});
	await page.keyboard.press("Tab");

	return page.evaluate(() => document.body.dataset.tabKept === "true");
}

test("in the window, Tab past the last control comes back to the first", async ({ page }) => {
	await load(page);
	expect(await tabPastLast(page)).toBe(true);
});

test("in a browser, Tab past the last control leaves the page for the browser's own controls", async ({ page }) => {
	await load(page, "fixture&browser=on");
	expect(await tabPastLast(page)).toBe(false);
});
