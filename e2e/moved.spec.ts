import { expect, load, sentence, test } from "./helpers";
import type { Page } from "playwright/test";

// The fixture's Cursor was seen installed at ~/.local/bin/cursor.appimage; `gone` says what became of its file.

const DEST = "~/.local/bin/cursor.appimage";

/** Opens Add app on the given file and waits for its card. */
async function give(page: Page, path: string) {
	await page.getByTestId("add-app").click();
	await page.getByTestId("add-input").fill(path);
	await page.getByTestId("add-find").click();
}

test("an app whose file is gone keeps a quiet row that says where it was", async ({ page }) => {
	await load(page);
	await expect(page.getByTestId("tick-cursor")).toBeVisible();
	const before = Number.parseInt((await sentence(page).textContent()) ?? "", 10);
	await load(page, "fixture&gone=file");
	await expect(page.getByTestId("status-cursor")).toHaveText("Not found");
	await expect(page.getByTestId("row-cursor")).toContainText(`Not found at ${DEST}.`);
	await expect(page.getByTestId("group-missing")).toHaveText("Not found");
	await expect(page.getByTestId("tick-cursor")).toHaveCount(0);
	// One update less to install, and no problem more.
	await expect(sentence(page)).toHaveText(new RegExp(`^${before - 1} `));
});

test("a missing folder is named instead of the file", async ({ page }) => {
	await load(page, "fixture&gone=folder");
	await expect(page.getByTestId("row-cursor")).toContainText(
		"The folder ~/.local/bin is not there. A drive may not be connected.",
	);
});

test("its pane offers Remove from Upkeep and nothing else", async ({ page }) => {
	await load(page, "fixture&gone=file");
	await page.getByTestId("open-cursor").click();
	const pane = page.getByTestId("detail-cursor");
	await expect(pane).toContainText(`Not found at ${DEST}.`);
	// Not a problem: the sentence wears the plain note colour, not rust.
	const colour = (id: string) => page.getByTestId(id).evaluate((el) => getComputedStyle(el).color);
	expect(await colour("pane-detail")).toBe(await colour("gone-back"));
	await expect(page.getByTestId("gone-back")).toHaveText(
		"Once the file is back, the next check shows the app as before.",
	);
	await expect(page.getByTestId("gone-moved")).toHaveText(
		"If you moved or renamed it, give Add app the file where it is now. A file that does not say which project it comes from is refused.",
	);
	await expect(pane.getByRole("switch")).toHaveCount(0);
	await expect(pane.getByRole("checkbox")).toHaveCount(0);
	await expect(page.getByTestId("remove-app")).toHaveText("Remove from Upkeep");
	await page.getByTestId("remove-app").click();
	await expect(page.getByTestId("remove-ask")).toContainText("Remove Cursor from the list?");
	await page.getByTestId("remove-confirm").click();
	await expect(page.getByTestId("row-cursor")).toHaveCount(0);
});

test("a check leaves the row as it is", async ({ page }) => {
	await load(page, "fixture&gone=file");
	await page.getByTestId("check").click();
	await expect(page.getByTestId("status-cursor")).toHaveText("Checking");
	await expect(page.getByTestId("status-cursor")).toHaveText("Not found");
});

test("no row is left on Checking when a check drops an app", async ({ page }) => {
	await load(page, "fixture&gone=drops");
	await expect(page.getByTestId("row-cursor")).toBeVisible();
	await page.getByTestId("check").click();
	await expect(page.getByTestId("status-cursor")).toHaveText("Checking");
	await expect(page.getByTestId("row-cursor")).toHaveCount(0);
	await expect(page.locator('[data-testid^="status-"]', { hasText: "Checking" })).toHaveCount(0);
	await expect(page.getByTestId("install")).toBeEnabled();
});

test("Add app on the file's new place offers to correct the path, and does it on a press", async ({ page }) => {
	await load(page, "fixture&gone=file");
	await give(page, "~/Applications/Cursor-3.29.9.AppImage");
	await expect(page.getByTestId("moved-name")).toHaveText("Cursor");
	await expect(page.getByTestId("moved-why")).toHaveText(
		`Cursor is in the list, but its file is not at ${DEST} any more. This file comes from the same source.`,
	);
	await expect(page.getByTestId("moved-to")).toHaveText("~/Applications/Cursor-3.29.9.AppImage");
	await expect(page.getByTestId("sug-add")).toHaveCount(0);
	// Nothing changed yet.
	await expect(page.getByTestId("status-cursor")).toHaveText("Not found");
	await expect(page.getByTestId("sug-move")).toHaveText("Correct the path");
	await page.getByTestId("sug-move").click();
	await expect(page.getByTestId("detail-cursor")).toBeVisible();
	await expect(page.getByText("Corrected the path of Cursor.")).toBeVisible();
	await expect(page.getByTestId("status-cursor")).not.toHaveText("Not found");
});

test("a file of another source is refused with the way on, and offers nothing to press", async ({ page }) => {
	await load(page, "fixture&gone=file");
	await give(page, "~/Applications/Cursor-nightly.AppImage");
	await expect(page.getByTestId("sug-problem")).toHaveText(
		`Cursor is in the list, but its file is not at ${DEST} any more. This file does not name the same source, so the path stays as it is. To use this file, remove Cursor from the list first.`,
	);
	await expect(page.getByTestId("sug-move")).toHaveCount(0);
	await expect(page.getByTestId("sug-add")).toHaveCount(0);
});

test("a file that may be either of two apps is refused with both names", async ({ page }) => {
	await load(page, "fixture&gone=file");
	await give(page, "~/Applications/Cursor-unsure.AppImage");
	await expect(page.getByTestId("sug-problem")).toHaveText(
		"This file may be Cursor, Cursor Preview: it comes from the same source, but the file does not say so for certain. The path in the list stays as it is. If you know which app it is, write this file's path as dest in apps.toml.",
	);
	await expect(page.getByTestId("sug-move")).toHaveCount(0);
});

test.describe("on a phone", () => {
	test.use({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });

	test("the row, the pane and the card stay inside the screen", async ({ page }) => {
		const wide = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
		await load(page, "fixture&gone=file");
		const sentence = page.getByTestId("sentence-cursor");
		await expect(sentence).toHaveText(`Not found at ${DEST}.`);
		// A path that takes three lines still shows whole.
		const long = `Not found at ~/${"a-long-folder-name/".repeat(5)}cursor.appimage.`;

		const cut = await sentence.evaluate((el, text) => {
			el.textContent = text;

			return el.scrollHeight - el.clientHeight;
		}, long);

		expect(cut).toBeLessThanOrEqual(1);
		expect(await wide()).toBeLessThanOrEqual(0);
		await give(page, "~/Applications/a-folder-with-a-long-name/another-one/Cursor-3.29.9-x86_64.AppImage");
		await expect(page.getByTestId("sug-move")).toBeInViewport();
		expect(await wide()).toBeLessThanOrEqual(0);
	});
});
