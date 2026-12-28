import { expect, load, test } from "./helpers";

/** The waiting sentence, on screen and for screen readers alike. */
const WAITING = "Asking qwen3-8b to read these notes. This can take a minute.";

test("the notes reader is off by default; on, it shows its address, Test fills the model, and a key hides behind Uses a key", async ({
	page,
}) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("setting-notes-reader-label")).toHaveText("Read release notes with a model");
	await expect(page.getByTestId("setting-notes-reader-hint")).toHaveText(
		"Asks an AI model you run which lines in an update's notes may break something.",
	);
	await expect(page.getByTestId("setting-notes-reader-more-text")).toHaveText(
		"It asks only when you open an app. A server that loads models on demand will load one when asked.",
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
	// Every model found is one press away, whatever the field holds; the one in use is marked.
	const picks = page.getByTestId("notes-reader-pick");
	await expect(picks).toHaveText(["qwen3-8b", "llama3.1-8b"]);
	await expect(picks.first()).toHaveAttribute("aria-pressed", "true");
	await picks.nth(1).click();
	await expect(page.getByTestId("notes-reader-model")).toHaveValue("llama3.1-8b");
	await expect(picks.nth(1)).toHaveAttribute("aria-pressed", "true");
	await expect(picks.first()).toHaveAttribute("aria-pressed", "false");
	// A name typed by hand still goes in, and no button is marked.
	await page.getByTestId("notes-reader-model").fill("my-model");
	await page.getByTestId("notes-reader-model").blur();
	await expect(picks.and(page.locator('[aria-pressed="true"]'))).toHaveCount(0);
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
	// Closing the key field takes its refusal with it.
	await page.getByText("Uses a key").click();
	await expect(page.getByTestId("notes-reader-key-refused")).toHaveCount(0);
	await page.getByText("Uses a key").click();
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
	await load(page, "fixture&reader=on&speed=0.3");
	await page.getByTestId("open-zen").click();
	const pane = page.getByTestId("detail-zen");
	// The notes and the keyword box never wait for the model.
	await expect(pane.getByTestId("breaking-line")).toHaveCount(1);
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveText(WAITING);
	await expect(pane.getByTestId("notes-reader-heading")).toHaveText("May need action");
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveCount(0);
	await expect(pane.getByTestId("notes-reader-line")).toHaveText([
		"1.24.1b 'My Review Request' option for Pull Requests live folder now searches for 'user-review-requested:@me' instead of 'review-requested:@me' A live folder built on this option will list different pull requests.",
		"1.24.0.1b Workspaces made before 1.20 must be migrated: open Settings, Workspaces once. Older workspaces need one visit to Settings after the update.",
	]);
	// Each quote is the notes' own words, set in the language's quote marks, with the model's reason under it.
	await expect(pane.getByTestId("notes-reader-line").first().locator("q")).toHaveCount(1);
	// The footer names the model and the time it answered, with Ask again beside it.
	await expect(pane.getByTestId("notes-reader-by")).toHaveText(
		/^Read by qwen3-8b at \d{1,2}:\d{2}(\s?[AP]M)?\. A model can miss things\.$/,
	);
	await expect(pane.getByTestId("notes-reader-again")).toHaveText("Ask again");
	// Every release in the span was read, so nothing says otherwise; and nothing ever says "safe".
	await expect(pane.getByTestId("notes-reader-read")).toHaveCount(0);
	await expect(pane).not.toContainText("safe");
});

test("a screen reader hears the waiting sentence, then what the model found, from one status line", async ({
	page,
}) => {
	await load(page, "fixture&reader=on&speed=0.3");
	await page.getByTestId("open-zen").click();
	const pane = page.getByTestId("detail-zen");
	const said = pane.getByTestId("notes-reader-said");
	await expect(said).toHaveAttribute("role", "status");
	await expect(said).toHaveText(WAITING);
	await expect(said).toHaveText("2 lines may need action.");
	// The card itself is not a live region, so nothing is read twice.
	await expect(pane.getByTestId("notes-reader-card")).not.toHaveAttribute("aria-live");
});

test("a model that flags nothing says it read the notes, and never that the update is safe", async ({ page }) => {
	await load(page, "fixture&reader=none");
	await page.getByTestId("open-zen").click();
	const pane = page.getByTestId("detail-zen");
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveText(WAITING);
	await expect(pane.getByTestId("notes-reader-none")).toHaveText(
		"Nothing in these notes was flagged. That does not mean nothing changed.",
	);
	await expect(pane.getByTestId("notes-reader-said")).toHaveText(
		"Nothing in these notes was flagged. That does not mean nothing changed.",
	);
	await expect(pane.getByTestId("notes-reader-by")).toHaveText(/^Read by qwen3-8b at .+\. A model can miss things\.$/);
	await expect(pane.getByTestId("notes-reader-again")).toHaveText("Ask again");
	await expect(pane.getByTestId("notes-reader")).toHaveCount(0);
	await expect(pane.getByTestId("notes-reader-failed")).toHaveCount(0);
	await expect(pane.getByTestId("breaking-line")).toHaveCount(1);
	await expect(pane).not.toContainText("safe");
});

test("a model that does not answer says so, and no box shows", async ({ page }) => {
	await load(page, "fixture&reader=fail");
	await page.getByTestId("open-zen").click();
	const pane = page.getByTestId("detail-zen");
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveText(WAITING);
	await expect(pane.getByTestId("notes-reader-failed")).toHaveText(
		"qwen3-8b gave no answer Upkeep could use. The log below says why.",
	);
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveCount(0);
	await expect(pane.getByTestId("notes-reader-said")).toHaveText(
		"qwen3-8b gave no answer Upkeep could use. The log below says why.",
	);
	// No answer, so no line names a reader or a time; Ask again is there to try once more.
	await expect(pane.getByTestId("notes-reader-by")).toHaveCount(0);
	await expect(pane.getByTestId("notes-reader-again")).toHaveText("Ask again");
	await expect(pane.getByTestId("notes-reader")).toHaveCount(0);
	await expect(pane.getByTestId("notes-reader-none")).toHaveCount(0);
});

test("with the reader off, an app's pane asks nothing", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-zen").click();
	const pane = page.getByTestId("detail-zen");
	await expect(pane.getByTestId("breaking-line")).toHaveCount(1);
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveCount(0);
	await expect(pane.getByTestId("notes-reader")).toHaveCount(0);
	await expect(pane.getByTestId("notes-reader-said")).toHaveText("");
});

test("the reader's address, where it sends notes, Test's result and the kept key follow a change made in another tab", async ({
	page,
}) => {
	await load(page, "fixture&reader=on&speed=0.3");
	await page.getByTestId("tab-settings").click();
	const address = page.getByTestId("notes-reader-address");
	await expect(address).toHaveValue("http://127.0.0.1:11434/v1");
	await page.getByTestId("notes-reader-test").click();
	await expect(page.getByTestId("notes-reader-status")).toHaveText("Found 2 models.");
	await expect(page.getByTestId("notes-reader-pick")).toHaveCount(2);
	// Another tab points the reader at a server on the home network: this one follows, and drops the old server's Test.
	await page.evaluate(() => globalThis.upkeepAsTab?.setSettings({ notesReaderAddress: "http://192.168.1.9:8080/v1" }));
	await expect(address).toHaveValue("http://192.168.1.9:8080/v1");
	await expect(page.getByTestId("notes-reader-where")).toHaveText("Notes go to your home network.");
	await expect(page.getByTestId("notes-reader-status")).toHaveCount(0);
	await expect(page.getByTestId("notes-reader-pick")).toHaveCount(0);
	await expect(page.getByTestId("notes-reader-model")).toHaveValue("");
	// A key kept or forgotten there shows here.
	await expect(page.getByTestId("notes-reader-key-kept")).toHaveCount(0);
	await page.evaluate(() => globalThis.upkeepAsTab?.setModelKey({ key: "sk-there" }));
	await expect(page.getByTestId("notes-reader-key-kept")).toHaveText("A key is kept.");
	await page.evaluate(() => globalThis.upkeepAsTab?.setModelKey({ key: null }));
	await expect(page.getByTestId("notes-reader-key-kept")).toHaveCount(0);
	// An address half typed here stays while another setting changes elsewhere, and is saved when the field changes.
	await address.fill("http://127.0.0.1:9");
	await page.evaluate(() => globalThis.upkeepAsTab?.setSettings({ notify: false }));
	await expect(page.getByTestId("setting-notify")).not.toBeChecked();
	await expect(address).toHaveValue("http://127.0.0.1:9");
	await address.blur();
	await expect(page.getByTestId("notes-reader-where")).toHaveText("Notes go to this computer.");
});

test("an open pane keeps the reader's answer on screen when a setting changes elsewhere, and drops it when the reader is switched off", async ({
	page,
}) => {
	await load(page, "fixture&reader=on&speed=0.3");
	await page.getByTestId("open-zen").click();
	const pane = page.getByTestId("detail-zen");
	await expect(pane.getByTestId("notes-reader-heading")).toHaveText("May need action");

	// A setting changed elsewhere sends a meta event: the answer stays, with no waiting line in its place. Read inside
	// the page, since a waiting line that blinked in would be gone again before a polling expect gave up.
	const shown = await page.evaluate(async () => {
		await globalThis.upkeepAsTab?.setSettings({ notify: false });
		await new Promise((r) => {
			setTimeout(r, 150);
		});

		const has = (id: string) => document.querySelector(`[data-testid="${id}"]`) !== null;

		return { heading: has("notes-reader-heading"), waiting: has("notes-reader-waiting") };
	});

	expect(shown).toEqual({ heading: true, waiting: false });
	// The reader switched off elsewhere takes the box away at once.
	await page.evaluate(() => globalThis.upkeepAsTab?.setSettings({ notesReader: false }));
	await expect(pane.getByTestId("notes-reader")).toHaveCount(0);
});

test("a setting changed elsewhere does not ask the model again, even after it found nothing", async ({ page }) => {
	await load(page, "fixture&reader=fail");
	await page.getByTestId("open-zen").click();
	const pane = page.getByTestId("detail-zen");
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveText(WAITING);
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveCount(0);
	await page.evaluate(() => globalThis.upkeepAsTab?.setSettings({ notify: false }));
	await page.waitForTimeout(300);
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveCount(0);
	const asks = await page.evaluate(() => (globalThis.upkeepOps ?? []).filter((o) => o === "advice zen").length);
	expect(asks).toBe(1);
});

test.describe("on a phone", () => {
	test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

	test("each field goes under its label, and its button stays inside the row", async ({ page }) => {
		await load(page, "fixture&reader=on&speed=0.3");
		await page.getByTestId("tab-settings").tap();
		await page.getByTestId("notes-reader-key-toggle").check();

		const rows = [
			{ label: "notes-reader-address-label", field: "notes-reader-address", button: "notes-reader-test" },
			{ label: "setting-token-label", field: "token-input", button: "token-save" },
		];

		for (const { label, field, button } of rows) {
			const l = await page.getByTestId(label).boundingBox();
			const f = await page.getByTestId(field).boundingBox();
			const b = await page.getByTestId(button).boundingBox();

			const row = await page.getByTestId(field).evaluate((el) => {
				const r = el.closest(".row");

				return r ? r.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(r).paddingRight) : 0;
			});

			expect(f?.y ?? 0).toBeGreaterThan((l?.y ?? 0) + (l?.height ?? 0) - 1);
			expect((b?.x ?? 0) + (b?.width ?? 0)).toBeLessThanOrEqual(row);
		}
	});
});

test("an app with no release list, a command or a source build, has its newest notes read too", async ({ page }) => {
	await load(page, "fixture&reader=on&speed=0.3");
	await page.getByTestId("open-wrangler").click();
	const pane = page.getByTestId("detail-wrangler");
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveText(WAITING);
	await expect(pane.getByTestId("notes-reader-none")).toHaveText(
		"Nothing in these notes was flagged. That does not mean nothing changed.",
	);
});

test("Ask again drops the kept answer and asks the model anew", async ({ page }) => {
	await load(page, "fixture&reader=on&speed=0.3");
	await page.getByTestId("open-zen").click();
	const pane = page.getByTestId("detail-zen");
	await expect(pane.getByTestId("notes-reader-heading")).toBeVisible();
	const asks = () => page.evaluate(() => (globalThis.upkeepOps ?? []).filter((o) => o === "advice zen").length);
	expect(await asks()).toBe(1);
	await expect(pane.getByTestId("notes-reader-again")).toHaveText("Ask again");
	const again = pane.getByTestId("notes-reader-again");
	await again.click();
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveText(WAITING);
	// The button stays while the model reads, marked unavailable, and a second press asks nothing more.
	await expect(again).toHaveAttribute("aria-disabled", "true");
	await expect(again).not.toHaveAttribute("disabled");
	// Playwright waits on aria-disabled before a click, so the press goes in as the browser would send it.
	await again.dispatchEvent("click");
	await expect(pane.getByTestId("notes-reader-heading")).toBeVisible();
	await expect(again).not.toHaveAttribute("aria-disabled");
	expect(await asks()).toBe(2);
});

test("keyboard focus stays on Ask again through a re-ask, and the card is in order: keyword box, reader, notes", async ({
	page,
}) => {
	await load(page, "fixture&reader=on&speed=0.3");
	await page.getByTestId("open-zen").click();
	const pane = page.getByTestId("detail-zen");
	await expect(pane.getByTestId("notes-reader-heading")).toBeVisible();

	const order = await pane.evaluate((el) =>
		["breaking", "notes-reader-card", "notes"].map((id) => {
			const all = [...el.querySelectorAll("[data-testid]")];

			return all.findIndex((n) => n.getAttribute("data-testid") === id);
		}),
	);

	expect(order[0]).toBeLessThan(order[1] ?? 0);
	expect(order[1]).toBeLessThan(order[2] ?? 0);
	await pane.getByTestId("notes-reader-again").focus();
	await page.keyboard.press("Enter");
	await expect(pane.getByTestId("notes-reader-waiting")).toHaveText(WAITING);
	await expect(pane.getByTestId("notes-reader-said")).toHaveText(WAITING);
	await expect(pane.getByTestId("notes-reader-heading")).toBeVisible();
	await expect(pane.getByTestId("notes-reader-said")).toHaveText("2 lines may need action.");
	expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("notes-reader-again");
});
