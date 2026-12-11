import { expect, load, sentence, test } from "./helpers";

test("?fixture=empty: nothing to install, and the two apps with a sign since their update keep the list up", async ({
	page,
}) => {
	await load(page, "fixture=empty", { wait: "sentence" });
	await expect(sentence(page)).toHaveText("2 need a look");
	await expect(page.getByTestId("all-fresh")).toHaveCount(0);
	// Each has a restore point, so Status says the way out.
	await expect(page.getByTestId("status-bun")).toHaveText("Can restore 1.4.3");
	await expect(page.getByTestId("status-fzf")).toHaveText("Can restore 0.67.0");
});

test("?fixture=calm shows Everything is fresh", async ({ page }) => {
	await load(page, "fixture=calm", { wait: "sentence" });
	await expect(sentence(page)).toHaveText("Everything is fresh");
	// The block does not repeat the header: no sentence, no Checked line, no second Check again.
	const block = page.getByTestId("all-fresh");
	await expect(block).not.toContainText("Everything is fresh");
	await expect(page.getByTestId("all-fresh-line")).toHaveText("All 32 apps are up to date.");
	await expect(block.getByTestId("add-app")).toHaveText("Add app");
	await expect(page.getByTestId("all-fresh-check")).toHaveCount(0);

	for (const gone of ["install", "tick-all", "selection", "select-all", "filter"]) {
		await expect(page.getByTestId(gone)).toHaveCount(0);
	}

	await expect(page.getByTestId("log-toggle")).toHaveText("Show log");
	await expect(page.getByTestId("group-fresh-toggle")).toHaveAttribute("aria-expanded", "false");
});

test("?fixture=checking shows Checking 20 of 32", async ({ page }) => {
	await load(page, "fixture=checking");
	await expect(sentence(page)).toHaveText("Checking 20 of 32");
	await expect(page.getByTestId("group-checking")).toHaveText("Checking");
	await expect(page.getByTestId("install")).toBeDisabled();
});

test("?fixture=problems: the header and the Needs a look group give one count", async ({ page }) => {
	await load(page, "fixture=problems");
	await expect(sentence(page)).toHaveText("5 need a look");
	await expect(page.getByTestId("count-problem")).toHaveText("5");
	await expect(page.getByTestId("group-held")).toBeVisible();
});

test("?fixture=many renders 60 apps and scrolls", async ({ page }) => {
	await load(page, "fixture=many");
	await page.getByTestId("group-fresh-toggle").click();
	await expect(page.locator('[data-testid^="row-"]')).toHaveCount(60);
	const list = page.getByTestId("app-list");
	expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight * 2)).toBe(true);
	await page.getByTestId("open-omp-ponytail-2").scrollIntoViewIfNeeded();
	await expect(page.getByTestId("open-omp-ponytail-2")).toBeInViewport();
});
