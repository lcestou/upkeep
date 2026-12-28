import type { Page } from "playwright/test";
import { expect, load, sentence, test } from "./helpers";

async function audit(page: Page) {
	return page.evaluate(() => {
		const problems: Array<string> = [];

		const nameOf = (el: Element): string => {
			const label = el.getAttribute("aria-label");

			if (label) {
				return label;
			}

			const by = el.getAttribute("aria-labelledby");

			if (by) {
				return by
					.split(" ")
					.map((id) => document.getElementById(id)?.textContent ?? "")
					.join(" ")
					.trim();
			}

			if (el.matches("input, select")) {
				const l = el.closest("label") ?? (el.id ? document.querySelector(`label[for="${el.id}"]`) : null);

				if (l) {
					return l.textContent?.trim() ?? "";
				}
			}

			return el.textContent?.trim() ?? "";
		};

		for (const el of document.querySelectorAll(
			"button, input, select, a[href], [role=tab], [tabindex]:not([tabindex='-1'])",
		)) {
			if (!nameOf(el)) {
				problems.push(`no name: ${el.outerHTML.slice(0, 90)}`);
			}

			const t = Number(el.getAttribute("tabindex") ?? "0");

			if (t > 0) {
				problems.push(`positive tabindex: ${el.outerHTML.slice(0, 90)}`);
			}
		}

		for (const svg of document.querySelectorAll("svg")) {
			const hidden = svg.closest("[aria-hidden='true']") !== null;
			const labelled = svg.getAttribute("role") === "img" && svg.getAttribute("aria-label");

			if (!hidden && !labelled) {
				problems.push(`svg not hidden: ${svg.outerHTML.slice(0, 90)}`);
			}
		}

		const ids = new Map<string, number>();

		for (const el of document.querySelectorAll("[id]")) {
			ids.set(el.id, (ids.get(el.id) ?? 0) + 1);
		}

		for (const [id, n] of ids) {
			if (n > 1) {
				problems.push(`duplicate id ${id}`);
			}
		}

		return problems;
	});
}

test("names, hidden glyphs and no positive tabindex in every main state", async ({ page }) => {
	await load(page, "fixture&speed=4");
	expect(await audit(page)).toEqual([]);
	await page.getByTestId("open-fd").click();
	expect(await audit(page)).toEqual([]);
	await page.getByTestId("log-toggle").click();
	expect(await audit(page)).toEqual([]);
	await page.keyboard.press("Escape");
	await page.getByTestId("install").click();
	await page.getByTestId("row-zen").getByTestId("stem-zen").waitFor();
	expect(await audit(page)).toEqual([]);
	await page.getByTestId("tab-history").click();
	expect(await audit(page)).toEqual([]);
	await page.getByTestId("tab-settings").click();
	expect(await audit(page)).toEqual([]);
});

test("tab order follows reading order across the header, list and footer", async ({ page }) => {
	await load(page);
	// Start before the header, so the walk covers header, list and footer in turn.
	await page.getByTestId("tab-updates").focus();
	await page.keyboard.press("Shift+Tab");
	const tops: Array<{ id: string; y: number; region: number }> = [];

	for (let i = 0; i < 8; i++) {
		await page.keyboard.press("Tab");

		const info = await page.evaluate(() => {
			const el = document.activeElement;

			if (!el || el === document.body) {
				return null;
			}

			const r = el.getBoundingClientRect();
			const region = el.closest("header") ? 0 : el.closest("footer") ? 2 : 1;

			return { id: el.getAttribute("data-testid") ?? el.tagName, y: r.top + r.height / 2, region };
		});

		expect(info, "focus fell to the page").not.toBeNull();

		if (info) {
			tops.push(info);
		}
	}

	for (let i = 1; i < tops.length; i++) {
		const a = tops[i - 1];
		const b = tops[i];

		if (!a || !b) {
			continue;
		}

		expect(b.region, `${a.id} then ${b.id}`).toBeGreaterThanOrEqual(a.region);

		if (a.region === b.region && a.region === 1) {
			expect(b.y, `${a.id} then ${b.id}`).toBeGreaterThanOrEqual(a.y - 1);
		}
	}
});

/** Starts a list of what the page's live regions say from now on, one entry for each change a screen reader hears. */
async function hearing(page: Page) {
	const heard = await page.evaluateHandle(() => {
		const said: Array<string> = [];
		const last = new Map<Element, string>();

		const listen = () => {
			for (const el of document.querySelectorAll('[aria-live], [role="status"], [role="alert"]')) {
				const text = el.textContent?.trim() ?? "";

				if (last.get(el) !== text) {
					last.set(el, text);

					if (el.getAttribute("aria-live") !== "off") {
						said.push(text);
					}
				}
			}
		};

		listen();
		said.length = 0;
		new MutationObserver(listen).observe(document.body, { subtree: true, childList: true, characterData: true });

		return said;
	});

	return () => heard.evaluate((said) => said.filter(Boolean));
}

test("a check is announced once, not once for every app it asks", async ({ page }) => {
	await load(page);
	const heard = await hearing(page);
	await page.getByTestId("check").click();
	await expect(sentence(page)).toHaveText(/^Checking \d+ of \d+$/);
	await expect(sentence(page)).toHaveText("4 updates ready");
	await expect.poll(async () => (await heard()).filter((s) => s.startsWith("Checking"))).toEqual(["Checking"]);
	expect((await heard()).at(-1)).toBe("4 updates ready");
});

test("a run announces each step of an app once: an app that is through is not said to download again", async ({
	page,
}) => {
	await load(page, "fixture&speed=4");
	const heard = await hearing(page);
	await page.getByTestId("install").click();
	await expect(sentence(page)).toHaveText("3 updated, 1 failed", { timeout: 20_000 });
	const zen = (await heard()).filter((s) => s.startsWith("Zen Browser: "));
	expect(zen).toEqual([
		"Zen Browser: Downloading",
		"Zen Browser: Backing up",
		"Zen Browser: Installing",
		"Zen Browser: Verifying",
	]);
	expect(await heard()).toContain("3 updated, 1 failed");
});

test("a row says what its last column's version is, and that it has none", async ({ page }) => {
	await load(page);
	await expect(page.getByRole("button", { name: /^fd .* Restore point 10\.5\.0 Ready$/ })).toHaveCount(1);
	await expect(page.getByRole("button", { name: /^wrangler .* Restore point None Ready$/ })).toHaveCount(1);
});

test("each run's button that goes back is described by the run it belongs to", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-history").click();
	const buttons = page.getByTestId("history-go-back");
	const heads = page.getByTestId("history").locator("section:has([data-testid='history-go-back']) h2");
	// Waits for the list: a count reads once, and History may not be drawn yet.
	await expect(buttons.nth(1)).toBeVisible();

	for (let i = 0; i < (await buttons.count()); i++) {
		const head = (await heads.nth(i).textContent())?.trim().replaceAll(/\s+/g, " ") ?? "";
		await expect(buttons.nth(i)).toHaveAccessibleDescription(head);
	}
});
