import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright/test";
import { AIMED, expect, load, test } from "./helpers";

// A walk holds up to a dozen scans, and each takes WebKit 20 s and more on a busy machine: 180 s was too short for some.
test.describe.configure({ timeout: 600_000 });

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** Runs axe over the page as it is now; each violation comes back as "screen | rule | target". */
async function scan(page: Page, screen: string): Promise<Array<string>> {
	// Past any fade still running, so colour contrast reads the settled colours.
	await page.waitForTimeout(400);
	const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();

	return r.violations.flatMap((v) => v.nodes.map((n) => `${screen} | ${v.id} | ${n.target.join(" ")}`));
}

/**
 * A new person's empty list, the Add pane its Scan this computer opens with the scan done, and Settings in a copy a
 * package manager installed. press is click on a desktop and tap on a phone.
 */
async function firstRunAndManaged(page: Page, press: "click" | "tap"): Promise<Array<string>> {
	const found: Array<string> = [];
	await load(page, "fixture=none", { wait: "sentence" });
	found.push(...(await scan(page, "empty list")));
	await page.getByTestId("empty-scan")[press]();
	await page.getByTestId("scan-tick-btop").waitFor();
	found.push(...(await scan(page, "scan from the empty list")));
	await load(page, "fixture&self=managed");
	await page.getByTestId("tab-settings")[press]();
	await page.getByTestId("setting-self-managed").waitFor();
	found.push(...(await scan(page, "managed settings")));

	return found;
}

for (const locale of ["en-US", "de-DE"]) {
	for (const colorScheme of ["dark", "light"] as const) {
		for (const size of [
			{ width: 980, height: 720 },
			{ width: 760, height: 520 },
		]) {
			test.describe(`${locale}, ${colorScheme}, ${size.width}x${size.height}`, () => {
				test.use({ locale, colorScheme, viewport: size, contextOptions: { reducedMotion: "reduce" } });

				test("the empty list, the scan it starts, and Settings in a managed copy", async ({ page }) => {
					expect(await firstRunAndManaged(page, "click")).toEqual([]);
				});

				test("an app's pane showing its last run's log, with Copy log", async ({ page }) => {
					await load(page);
					await page.getByTestId("group-fresh-toggle").click();
					await page.getByTestId("open-claude").click();
					await page.getByTestId("past-log").waitFor();
					expect(await scan(page, "pane last run's log")).toEqual([]);
				});

				test("Stop now's screens: quiet row, pane, footer, summary, History", async ({ page }) => {
					const found: Array<string> = [];
					await load(page, "fixture&speed=2&quiet=cut");
					await page.getByTestId("install").click();
					await page.getByTestId("stop-now-zen").waitFor();
					found.push(...(await scan(page, "quiet row")));
					await page.getByTestId("open-zen").click();
					await page.getByTestId("pane-quiet").waitFor();
					found.push(...(await scan(page, "pane quiet")));
					await page.getByTestId("stop").click(AIMED);
					await page.getByTestId("stop-now").waitFor();
					found.push(...(await scan(page, "footer Stop now")));
					await page.getByTestId("stop-now").click();
					await page.getByTestId("done").waitFor({ timeout: 10_000 });
					found.push(...(await scan(page, "summary")));
					await page.getByTestId("tab-history").click();
					await page.getByTestId("history").waitFor();
					found.push(...(await scan(page, "History")));
					expect(found).toEqual([]);
				});

				test("Stop now waiting on a step it never cuts", async ({ page }) => {
					await load(page, "fixture&speed=1&quiet=root");
					await page.getByTestId("install").click();
					await page.getByTestId("stop-now-zen").click();
					await page.getByTestId("wait-zen").waitFor();
					const found = await scan(page, "waiting row");
					expect(found).toEqual([]);
				});

				test("the notes reader: its Settings fields with a key open, and its box in an app's pane", async ({
					page,
				}) => {
					const found: Array<string> = [];
					await load(page, "fixture&reader=on");
					await page.getByTestId("open-zen").click();
					await page.getByTestId("notes-reader-line").first().waitFor();
					found.push(...(await scan(page, "pane reader box")));
					await page.getByTestId("tab-settings").click();
					await page.getByTestId("notes-reader-address").fill("https://models.example.com/v1");
					await page.getByTestId("notes-reader-address").blur();
					await page.getByTestId("notes-reader-where").waitFor();
					await page.getByTestId("notes-reader-test").click();
					await page.getByTestId("notes-reader-pick").first().waitFor();
					await page.getByTestId("notes-reader-key-toggle").check();
					await page.getByTestId("notes-reader-key").waitFor();
					found.push(...(await scan(page, "Settings reader")));
					expect(found).toEqual([]);
				});
			});
		}
	}
}

// A phone through browser access: the narrow layout, in each language and theme, with every view and open state.
for (const locale of ["en-US", "de-DE"]) {
	for (const colorScheme of ["dark", "light"] as const) {
		test.describe(`${locale}, ${colorScheme}, phone 390x844`, () => {
			test.use({
				locale,
				colorScheme,
				viewport: { width: 390, height: 844 },
				isMobile: true,
				hasTouch: true,
				contextOptions: { reducedMotion: "reduce" },
			});

			test("the phone layout: the empty list, the scan it starts, and Settings in a managed copy", async ({ page }) => {
				expect(await firstRunAndManaged(page, "tap")).toEqual([]);
			});

			test("the phone layout: list, detail sheet, log, each tab, a run and a sign-in page", async ({ page }) => {
				const found: Array<string> = [];
				await load(page, "fixture&browser=on&cleanup=on&system=show");
				found.push(...(await scan(page, "list")));
				await page.getByTestId("open-fd").tap();
				await page.getByTestId("inspector").waitFor();
				found.push(...(await scan(page, "detail sheet")));
				await page.getByTestId("inspector-close").tap();
				await page.getByTestId("group-fresh-toggle").tap();
				await page.getByTestId("open-claude").tap();
				await page.getByTestId("past-log").waitFor();
				found.push(...(await scan(page, "detail sheet, last run's log")));
				await page.getByTestId("inspector-close").tap();
				await page.getByTestId("group-fresh-toggle").tap();
				await page.getByTestId("log-toggle").tap();
				found.push(...(await scan(page, "log open")));
				await page.getByTestId("log-toggle").tap();

				for (const tab of ["history", "settings", "cleanup"]) {
					await page.getByTestId(`tab-${tab}`).tap();
					await expect(page.getByTestId(`tab-${tab}`)).toHaveAttribute("aria-selected", "true");
					found.push(...(await scan(page, tab)));
				}

				await page.getByTestId("tab-updates").tap();
				await page.getByTestId("install").tap();
				await page.getByTestId("stop").waitFor();
				found.push(...(await scan(page, "run")));
				await page.goto("/?signin=wrong-link");
				await page.getByTestId("signin").waitFor();
				found.push(...(await scan(page, "sign-in")));
				expect(found).toEqual([]);
			});
		});
	}
}
