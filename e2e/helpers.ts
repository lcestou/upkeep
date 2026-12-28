import { test as base, expect } from "playwright/test";
import type { Page } from "playwright/test";

/** What Chromium and WebKit call a request the page itself dropped by leaving or closing, a font still on its way. */
const DROPPED = new Set(["net::ERR_ABORTED", "Load request cancelled"]);

/**
 * What a browser reports when a size changed again while it was telling the page about sizes; it tells the rest in the
 * next frame. A slow frame can bring one. Layout that never settles reports it every frame, so only one passes.
 */
const RESIZED_AGAIN = "page: ResizeObserver loop completed with undelivered notifications.";

/** Every spec fails on a console error, an uncaught exception or a failed request. */
export const test = base.extend<{ errors: Array<string> }>({
	errors: [
		async ({ page }, use) => {
			const errors: Array<string> = [];
			page.on("console", (m) => {
				if (m.type() === "error") {
					errors.push(`console: ${m.text()}`);
				}
			});
			page.on("pageerror", (e) => errors.push(`page: ${e.message}`));
			page.on("requestfailed", (r) => {
				const why = r.failure()?.errorText ?? "";

				if (!DROPPED.has(why)) {
					errors.push(`request: ${r.url()} ${why}`);
				}
			});
			await use(errors);
			const resized = errors.indexOf(RESIZED_AGAIN);
			expect(errors.filter((_, i) => i !== resized)).toEqual([]);
		},
		{ auto: true },
	],
});

export { expect };

export async function load(page: Page, query = "fixture", opts: { wait?: "install" | "sentence" } = {}) {
	await page.goto(`/?${query}`);
	await page.getByTestId(opts.wait === "sentence" ? "state-sentence" : "install").waitFor();
	await page.evaluate(() => document.fonts.ready);
}

/**
 * Where to press a footer button that has just taken another's place. A press on the same spot within a double click's
 * time is dropped on purpose (one-press.ts), and a spec presses faster than a hand; off the middle it counts at once.
 */
export const AIMED = { position: { x: 12, y: 8 } };

export const sentence = (page: Page) => page.getByTestId("state-sentence");

/** Records every status and stem caption text the rows show, so a spec can assert the states a run walked. */
export async function recordStatuses(page: Page) {
	const seen = await page.evaluateHandle(() => {
		const seen = new Set<string>();

		const grab = () => {
			for (const el of document.querySelectorAll('[data-testid^="status-"], [data-testid^="stem-"] .said')) {
				seen.add(el.textContent?.trim() ?? "");
			}
		};

		new MutationObserver(grab).observe(document.body, { subtree: true, childList: true, characterData: true });

		return seen;
	});

	return () => seen.evaluate((s) => [...s]);
}

/** The element that has focus is never the page itself after an action. */
export async function expectFocusKept(page: Page) {
	await page.waitForTimeout(350);
	const tag = await page.evaluate(() => document.activeElement?.tagName ?? "NONE");
	expect(tag, "focus fell to the page").not.toBe("BODY");
}
