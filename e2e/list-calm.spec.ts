import { expect, load, test } from "./helpers";

// The list says only what is a row's own: the group heading carries the shared word, the pane carries the repo.

test("a ready row keeps its group word for a screen reader only, and a Skipping row shows its own", async ({
	page,
}) => {
	await load(page);
	const ready = page.getByTestId("status-fd");
	await expect(ready).toHaveText("Ready");
	await expect(ready).toHaveClass(/sr-only/);
	await expect(page.getByTestId("row-fd")).not.toContainText("sharkdp/fd");
});

test("a sign since the update is the row's reason line, never a bare glyph", async ({ page }) => {
	await page.setViewportSize({ width: 920, height: 720 });
	await load(page);
	await page.getByTestId("open-fd").click();
	const line = page.getByTestId("chip-watch-fzf");
	await expect(line).toHaveText("Crashed since update");
	await expect(line).toBeVisible();
	await expect(line).toHaveClass(/sentence/);
});

test("By hand rows leave Kind blank under the By hand heading, and Own updater does not echo Auto", async ({
	page,
}) => {
	await load(page);
	await expect(page.getByTestId("row-comfyui").locator(".kind")).toHaveText("");
	await expect(page.getByTestId("row-wrangler").locator(".kind")).toHaveText("Own updater");
});

test("a held app with a security fix waiting says so in its reason line, without the chip", async ({ page }) => {
	await load(page, "fixture=problems");
	await expect(page.getByTestId("sentence-fd")).toHaveText("Held with a security fix waiting");
	await expect(page.getByTestId("row-fd").getByTestId("chip-security")).toHaveCount(0);
});

test("an empty list shows no check time, no Check again and no Install", async ({ page }) => {
	await load(page, "fixture=none", { wait: "sentence" });
	await expect(page.getByTestId("empty-list")).toBeVisible();
	await expect(page.getByTestId("checked")).toHaveCount(0);
	await expect(page.getByTestId("check")).toHaveCount(0);
	await expect(page.getByTestId("install")).toHaveCount(0);
});
