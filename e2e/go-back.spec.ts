import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "playwright/test";
import { expect, load, test } from "./helpers";

// The fixture's oldest run, nine days ago, took starship from 1.23.0 and fzf from 0.67.0; later runs moved Ghostty, uv,
// Yazi, Claude Code and bat on. Going back to before it plans every one of them.

/** Opens History and the Go back plan under the oldest run's heading. */
async function openPlan(page: Page) {
	await load(page, "fixture&speed=4");
	await page.getByTestId("tab-history").click();
	const oldest = page.getByTestId("history").locator("section").nth(2);
	const open = oldest.getByTestId("history-go-back");
	await expect(open).toHaveText("Go back to before this run");
	await expect(open).toHaveAttribute("aria-expanded", "false");
	await open.click();
	await expect(open).toHaveAttribute("aria-expanded", "true");
	await expect(page.getByTestId("go-back-intro")).toHaveText(
		"Each ticked app goes back to the version it had just before this run.",
	);

	return page.getByTestId("go-back-plan");
}

/** The plan's row for one app. */
const app = (page: Page, key: string) => page.locator(`[data-testid="go-back-app"][data-key="${key}"]`);

test("every run that changed an app has Go back on its heading", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-history").click();
	await expect(page.getByTestId("history-go-back")).toHaveCount(3);
	await expect(page.getByTestId("go-back-plan")).toHaveCount(0);
});

test("the plan lists each app with its versions, how it comes back and what stays", async ({ page }) => {
	await openPlan(page);
	await expect(page.getByTestId("go-back-app")).toHaveCount(7);

	const starship = app(page, "starship");
	await expect(starship.getByTestId("go-back-vers")).toHaveText("1.24.1 to 1.23.0");
	await expect(starship.getByTestId("go-back-route")).toHaveText("Downloads 1.23.0 again");
	await expect(starship.getByTestId("go-back-settings")).toHaveText("Its settings stay as they are now.");
	await expect(page.getByTestId("go-back-tick-starship")).toBeChecked();

	const fzf = app(page, "fzf");
	await expect(fzf.getByTestId("go-back-vers")).toHaveText("0.68.0 to 0.67.0");
	await expect(fzf.getByTestId("go-back-route")).toHaveText("From the kept copy");
	await expect(fzf.getByTestId("go-back-settings")).toHaveCount(1);

	// Ghostty's kept copy holds its settings too, so they come back with it.
	const ghostty = app(page, "ghostty");
	await expect(ghostty.getByTestId("go-back-route")).toHaveText("From the kept copy");
	await expect(ghostty.getByTestId("go-back-settings")).toHaveCount(0);

	// A command app with no restore command has no way back: shown, unticked and not tickable.
	const claude = app(page, "claude");
	await expect(claude.getByTestId("go-back-route")).toHaveText(
		"No kept copy of this version, and no way to fetch it again",
	);
	await expect(page.getByTestId("go-back-tick-claude")).toBeDisabled();
	// Each tick is described by how its app comes back, and whether its settings stay, for a screen reader.
	await expect(page.getByTestId("go-back-tick-starship")).toHaveAccessibleDescription(
		"Downloads 1.23.0 again Its settings stay as they are now.",
	);
	await expect(page.getByTestId("go-back-tick-ghostty")).toHaveAccessibleDescription("From the kept copy");
	await expect(page.getByTestId("go-back-tick-claude")).not.toBeChecked();

	await expect(page.getByTestId("go-back-run")).toHaveText("Go back");
	await expect(page.getByTestId("go-back-cancel")).toHaveText("Cancel");

	const middles = await page
		.getByTestId("go-back-plan")
		.locator(".actions .btn")
		.evaluateAll((els) =>
			els.map((el) => {
				const box = el.getBoundingClientRect();

				return Math.round(box.top + box.height / 2);
			}),
		);

	expect(new Set(middles).size).toBe(1);

	const r = await new AxeBuilder({ page })
		.include('[data-testid="history"]')
		.withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
		.analyze();

	expect(r.violations.flatMap((v) => v.nodes.map((n) => `${v.id} | ${n.target.join(" ")}`))).toEqual([]);
});

test("Cancel closes the plan and changes nothing", async ({ page }) => {
	await openPlan(page);
	await page.getByTestId("go-back-cancel").click();
	await expect(page.getByTestId("go-back-plan")).toHaveCount(0);
	await expect(page.getByTestId("history").locator("section")).toHaveCount(3);
});

test("one press puts back the ticked apps and starts the downloads as a run", async ({ page }) => {
	await openPlan(page);
	// Ghostty is running and its settings would come back, so it is left out here.
	await page.getByTestId("go-back-tick-ghostty").uncheck();
	await page.getByTestId("go-back-run").click();
	await expect(page.getByTestId("go-back-plan")).toHaveCount(0);
	const history = page.getByTestId("history");
	await expect(history.getByText("Restored").first()).toBeVisible();
	await expect(history.locator("li", { hasText: "fzf" }).first().getByTestId("history-vers")).toHaveText(
		"0.68.0 to 0.67.0",
	);
	await page.getByTestId("tab-updates").click();
	await expect(page.getByTestId("row-starship")).toBeVisible();
});

test("an app that cannot go back right now says why, and the rest still go", async ({ page }) => {
	const plan = await openPlan(page);

	for (const key of ["starship", "fzf", "uv", "yazi", "bat"]) {
		await page.getByTestId(`go-back-tick-${key}`).uncheck();
	}

	await page.getByTestId("go-back-run").click();
	await expect(plan.getByTestId("go-back-problem")).toHaveText(
		"Ghostty Terminal: Close Ghostty Terminal first: its settings go back with this restore, and it could write over them when it quits.",
	);
	await expect(plan).toBeVisible();
	// The plan is worked out again: Ghostty is still there and ticked, and the apps unticked here stay unticked.
	await expect(page.getByTestId("go-back-tick-ghostty")).toBeChecked();
	await expect(page.getByTestId("go-back-tick-starship")).not.toBeChecked();
});

test("an app put back from another tab leaves the open plan, and the person's unticks stay", async ({ page }) => {
	await openPlan(page);
	await page.getByTestId("go-back-tick-yazi").uncheck();
	await expect(app(page, "fzf")).toHaveCount(1);
	await page.evaluate(() => globalThis.upkeepAsTab?.restore({ key: "fzf", version: "0.67.0" }));
	await expect(app(page, "fzf")).toHaveCount(0);
	await expect(page.getByTestId("go-back-app")).toHaveCount(6);
	await expect(page.getByTestId("go-back-tick-yazi")).not.toBeChecked();
	await expect(page.getByTestId("go-back-tick-starship")).toBeChecked();
});

test("a check that changes nothing does not ask for the plan again", async ({ page }) => {
	await openPlan(page);
	const plans = () => page.evaluate(() => (globalThis.upkeepOps ?? []).filter((o) => o.startsWith("plan ")).length);
	await expect.poll(plans).toBe(1);
	await page.getByTestId("check").click();
	await expect(page.getByTestId("check")).not.toHaveAttribute("aria-disabled", "true", { timeout: 15_000 });
	await page.waitForTimeout(300);
	expect(await plans()).toBe(1);
});

test("a run header counts an app put back apart from failures, and every version arrow sits in one column", async ({
	page,
}) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("tab-history").click();
	await expect(page.getByTestId("history-counts").nth(2)).toHaveText("2 updated, 1 put back");

	const xs = await page
		.getByTestId("history-vers")
		.locator(".arrow")
		.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().x)));

	expect(xs.length).toBeGreaterThan(3);
	expect(new Set(xs).size).toBe(1);
});
