import { expect, load, test } from "./helpers";

test("the notes reader is off by default; on, it shows its address, Test fills the model, and a key hides behind Uses a key", async ({
	page,
}) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("setting-notes-reader-label")).toHaveText("Read release notes with a model");
	await expect(page.getByTestId("setting-notes-reader-hint")).toHaveText(
		"Asks a model server you name which lines in an update's notes may break something. Only when you open an app. A server that loads models on demand will load one when asked.",
	);
	const box = page.getByTestId("setting-notes-reader");
	await expect(box).not.toBeChecked();
	await expect(page.getByTestId("notes-reader-address")).toHaveCount(0);
	await box.check();
	await expect(page.getByTestId("notes-reader-address-label")).toHaveText("Server address");
	const address = page.getByTestId("notes-reader-address");
	await expect(address).toHaveAttribute("placeholder", "http://127.0.0.1:11434/v1");
	await expect(page.getByTestId("notes-reader-test")).toBeDisabled();
	await address.fill("http://127.0.0.1:11434/v1");
	await address.blur();
	await expect(page.getByTestId("notes-reader-where")).toHaveText("Notes go to this computer.");
	await expect(page.getByTestId("notes-reader-test")).toHaveText("Test");
	await page.getByTestId("notes-reader-test").click();
	await expect(page.getByTestId("notes-reader-status")).toHaveText("Found 2 models.");
	await expect(page.getByTestId("notes-reader-model-label")).toHaveText("Model");
	await expect(page.getByTestId("notes-reader-model")).toHaveValue("qwen3-8b");
	await expect(page.locator("#reader-models option")).toHaveCount(2);
	// A server outside the home network is named, with what it learns.
	await address.fill("https://models.example.com/v1");
	await address.blur();
	await expect(page.getByTestId("notes-reader-where")).toHaveText(
		"Notes go to models.example.com, outside your network: it learns which apps and versions you run.",
	);
	await expect(page.getByTestId("notes-reader-status")).toHaveCount(0);
	// The key stays out of sight until asked for.
	await expect(page.getByTestId("notes-reader-key")).toHaveCount(0);
	await expect(page.getByTestId("notes-reader-key-toggle")).not.toBeChecked();
	await page.getByText("Uses a key").click();
	const key = page.getByTestId("notes-reader-key");
	await key.fill("two words");
	await page.getByTestId("notes-reader-key-save").click();
	await expect(page.getByTestId("notes-reader-key-refused")).toHaveText(
		"That is not a key: it is empty or has spaces in it.",
	);
	await key.fill("sk-local");
	await page.getByTestId("notes-reader-key-save").click();
	await expect(page.getByTestId("notes-reader-key-kept")).toHaveText("A key is kept.");
	await expect(page.getByTestId("settings")).not.toContainText("sk-local");
	await page.getByTestId("notes-reader-key-remove").click();
	await expect(page.getByTestId("notes-reader-key-kept")).toHaveCount(0);
	// Off hides the fields and keeps the address for next time.
	await box.uncheck();
	await expect(page.getByTestId("notes-reader-address")).toHaveCount(0);
	await box.check();
	await expect(page.getByTestId("notes-reader-address")).toHaveValue("https://models.example.com/v1");
});

test("Test says why an address cannot be listed", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	await page.getByTestId("setting-notes-reader").check();
	const address = page.getByTestId("notes-reader-address");
	await address.fill("models");
	await page.getByTestId("notes-reader-test").click();
	await expect(page.getByTestId("notes-reader-status")).toHaveText("Not an http or https address.");
	await expect(page.getByTestId("notes-reader-where")).toHaveCount(0);
});

test("an app's pane asks the model after the notes show, then quotes what may need action", async ({ page }) => {
	await load(page, "fixture&reader=on");
	await page.getByTestId("open-zen").click();
	const pane = page.getByTestId("detail-zen");
	// The notes and the keyword box never wait for the model.
	await expect(pane.getByTestId("breaking-line")).toHaveCount(1);
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveText("Asking qwen3-8b…");
	await expect(pane.getByTestId("notes-reader-heading")).toHaveText("May need action (read by qwen3-8b)");
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveCount(0);
	await expect(pane.getByTestId("notes-reader-line")).toHaveText([
		"1.24.1b 'My Review Request' option for Pull Requests live folder now searches for 'user-review-requested:@me' instead of 'review-requested:@me' A live folder built on this option will list different pull requests.",
		"1.24.0.1b Workspaces made before 1.20 must be migrated: open Settings, Workspaces once. Older workspaces need one visit to Settings after the update.",
	]);
	// Every release in the span was read, so nothing says otherwise; and nothing ever says "safe".
	await expect(pane.getByTestId("notes-reader-read")).toHaveCount(0);
	await expect(pane).not.toContainText("safe");
});

test("a model that finds nothing or does not answer shows no box at all", async ({ page }) => {
	await load(page, "fixture&reader=fail");
	await page.getByTestId("open-zen").click();
	const pane = page.getByTestId("detail-zen");
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveText("Asking qwen3-8b…");
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveCount(0);
	await expect(pane.getByTestId("notes-reader")).toHaveCount(0);
	await expect(pane.getByTestId("breaking-line")).toHaveCount(1);
});

test("with the reader off, an app's pane asks nothing", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-zen").click();
	const pane = page.getByTestId("detail-zen");
	await expect(pane.getByTestId("breaking-line")).toHaveCount(1);
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveCount(0);
	await expect(pane.getByTestId("notes-reader")).toHaveCount(0);
});
