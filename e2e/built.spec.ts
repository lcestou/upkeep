import { AIMED, expect, load, sentence, test } from "./helpers";

// Chunk 8 of the native-builds plan: what a built app is behind by, its build stage, and how its failures read.

test("a built app's pane lists the commits it is behind by, capped, with the rest counted", async ({ page }) => {
	await load(page, "fixture=built");
	await page.getByTestId("open-llama").click();
	await expect(page.getByTestId("commits-heading-llama")).toHaveText("569 commits since f2918cabb");
	const items = page.getByTestId("commits-list-llama").locator("li");
	await expect(items).toHaveCount(30);
	await expect(items.first()).toContainText("cd959bae9");
	await expect(page.getByTestId("commits-more-llama")).toHaveText("All 569 on GitHub (539 not shown)");
	// The note names the skill that weighs the commits.
	await expect(page.getByTestId("detail-llama")).toContainText("restarts the llama-server services");
});

test("a list with every commit shown has no All line", async ({ page }) => {
	await load(page, "fixture=built");
	await page.getByTestId("open-whisper").click();
	await expect(page.getByTestId("commits-heading-whisper")).toHaveText("3 commits since v1.8.2");
	await expect(page.getByTestId("commits-list-whisper").locator("li")).toHaveCount(3);
	await expect(page.getByTestId("commits-more-whisper")).toHaveCount(0);
});

test("the commits list is a labelled tab stop, scrolls past twelve lines, and cuts long titles with the whole one in title", async ({
	page,
}) => {
	await load(page, "fixture=built");
	await page.getByTestId("open-llama").click();
	const list = page.getByTestId("commits-list-llama");
	await expect(list).toHaveAttribute("tabindex", "0");
	await expect(list).toHaveAccessibleName("569 commits since f2918cabb");
	await list.focus();
	await expect(list).toBeFocused();
	const box = await list.evaluate((el) => ({ client: el.clientHeight, scroll: el.scrollHeight }));
	expect(box.client).toBeLessThanOrEqual(12 * 22 + 1);
	expect(box.scroll).toBeGreaterThan(box.client);
	await page.keyboard.press("End");
	await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
	const long = page.getByTestId("commits-list-llama").locator("li", { hasText: "ggml : fix a race" });
	const title = await long.getAttribute("title");
	expect(title).toMatch(/on two GPUs at once$/);
	const cut = await long.locator(".ct").evaluate((el) => el.scrollWidth > el.clientWidth);
	expect(cut).toBe(true);

	// Nothing in the pane scrolls sideways.
	const side = await page.getByTestId("detail-llama").evaluate((el) => {
		const scroller = el.closest(".scroll") ?? el;

		return scroller.scrollWidth - scroller.clientWidth;
	});

	expect(side).toBeLessThanOrEqual(0);
});

test("a built row's stem has five equal stages, each dot named, and shows Build while it builds", async ({ page }) => {
	await load(page, "fixture=built&speed=0.4");
	await page.getByTestId("select-none").click();
	await page.getByTestId("tick-llama").check();
	await page.getByTestId("install").click();
	const stem = page.getByTestId("stem-llama");
	const spans = stem.locator(".span");
	await expect(spans).toHaveCount(5);
	const widths = await spans.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
	expect(new Set(widths).size).toBe(1);
	await expect(spans.nth(2)).toHaveAttribute("title", "Build");
	await expect(spans.nth(2).locator(".node")).toHaveAttribute("aria-label", "Build");
	await expect(page.getByTestId("row-llama")).toContainText("Building", { timeout: 10_000 });
	await expect(stem.locator('.span.active[title="Build"]')).toHaveCount(1);
	await expect(sentence(page)).toHaveText("1 updated", { timeout: 20_000 });
});

test("each starred failure of the plan reads its decided sentence on its row", async ({ page }) => {
	await load(page, "fixture=built&speed=4");
	await page.getByTestId("install").click();
	// btop's put-back could not stop its unit, so the run stops there and Neovim, queued after it, never starts.
	await expect(sentence(page)).toHaveText("1 updated, 2 put back, 5 failed, 1 not started", { timeout: 30_000 });
	await page.keyboard.press("Escape");

	const said = {
		strata: "sudo needs a password here, so nothing was stopped or changed.",
		comfyui: "The image queue has a job waiting. Nothing was changed.",
		cava: "Build step failed: cmake --build build -j 6. Nothing was changed.",
		dsh: "Would not start after the update. Restored 0.2.2-alpha.3.",
		whisper: "Failed its test after the update: whisper-cli starts. Restored v1.8.2.",
		tmux: "Would not start after the update, and putting 3.6a back failed: tmux did not answer. See the log.",
		btop: "Could not stop btop to put 1.4.3 back. See the log.",
	};

	for (const [key, text] of Object.entries(said)) {
		await expect(page.getByTestId(`sentence-${key}`)).toHaveText(text);
	}
});

test("a put-back that failed stops the run there, and Install waits until that app is restored by hand", async ({
	page,
}) => {
	await load(page, "fixture=built&speed=4");
	await page.getByTestId("select-none").click();
	await page.getByTestId("tick-neovim").check();
	await page.getByTestId("install").click();
	await expect(sentence(page)).toHaveText("0 updated, 1 failed", { timeout: 20_000 });

	// The row cuts the long path to its last part; its title keeps the whole sentence.
	const why =
		"Refused /home/you/src/neovim/runtime/link/doc: a link inside it leads outside what this table may change. Nothing was changed.";

	await expect(page.getByTestId("sentence-neovim")).toHaveText(
		"Refused …/doc: a link inside it leads outside what this table may change. Nothing was changed.",
	);
	await expect(page.getByTestId("sentence-neovim")).toHaveAttribute("title", why);
	await page.getByTestId("done").click(AIMED);
	// The summary's controls, with their own Install for a not-started row, fade out while the list's fade in.
	await expect(page.getByTestId("done")).toHaveCount(0);
	await page.getByTestId("select-none").click();
	await page.getByTestId("tick-btop").check();
	await page.getByTestId("tick-neovim").check();
	await page.getByTestId("install").click();
	await expect(sentence(page)).toHaveText("0 updated, 1 failed, 1 not started", { timeout: 20_000 });
	await expect(page.getByTestId("sentence-btop")).toHaveText("Could not stop btop to put 1.4.3 back. See the log.");
	await expect(page.getByTestId("row-neovim")).not.toContainText("Refused");
	await page.getByTestId("done").click(AIMED);
	// The summary's controls, with their own Install for a not-started row, fade out while the list's fade in.
	await expect(page.getByTestId("done")).toHaveCount(0);
	await expect(page.getByTestId("install")).toHaveCount(1);
	await page.getByTestId("install").click();
	const unrecovered = "An update was interrupted and could not be put back. Restore it from its row first.";
	await expect(page.getByTestId("refusal")).toHaveText(unrecovered);
	await page.getByTestId("row-btop").click();
	await page.getByTestId("restore-btop-1.4.2").click();
	await expect(page.getByTestId("restore-result")).toHaveText("Restored 1.4.2.");
	await page.keyboard.press("Escape");
	// The old button animates out for a moment after the pane closes.
	await expect(page.getByTestId("install")).toHaveCount(1);
	await page.getByTestId("install").click();
	await expect(page.getByTestId("refusal")).toHaveCount(0);
	await expect(sentence(page)).toHaveText(/updated|failed/, { timeout: 20_000 });
});

for (const width of [1100, 390]) {
	test(`a put-back that waits for a person names the path, and one press of Restore ends the wait, ${width} wide`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 844 });
		await load(page, "fixture=waits");

		const path =
			"/home/you/src/btop/themes/my-own-themes-with-a-long-name-and-no-place-to-break-it/my-gruvbox-dark-theme-with-a-long-name.theme";

		const waits = `Move ${path} away, then press Restore 1.4.3 here: it is in the way of putting 1.4.3 back. If it is a mounted disk, unmount it. No app installs until then.`;
		await expect(page.getByTestId("sentence-btop")).toHaveAttribute("title", waits);
		// What to press is on the row itself, above where its lines are cut.

		const pressed = await page.getByTestId("sentence-btop").evaluate((e) => {
			const text = e.firstChild;
			const end = (text?.textContent ?? "").indexOf("1.4.3 here") + "1.4.3".length;
			const range = document.createRange();

			if (text) {
				range.setStart(text, end - 1);
				range.setEnd(text, end);
			}

			return range.getBoundingClientRect().bottom <= e.getBoundingClientRect().bottom + 1;
		});

		expect(pressed).toBe(true);
		await page.getByTestId("install").click();
		await expect(page.getByTestId("refusal")).toHaveText(
			"An update was interrupted and could not be put back. Restore it from its row first.",
		);
		await page.getByTestId("open-btop").click();
		const said = page.getByTestId("pane-detail");
		await expect(said).toHaveText(waits);
		// The long path wraps: nothing is cut and nothing pushes the window wide.
		expect(await said.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

		// The row reads as 1.4.3 already, and its button is there all the same. Still in the way, then moved away.
		await expect(page.getByTestId("restore-btop-1.4.3")).toHaveText("Restore 1.4.3");
		await page.getByTestId("restore-btop-1.4.3").click();
		await expect(page.getByTestId("restore-result")).toHaveText(waits);
		await page.getByTestId("restore-btop-1.4.3").click();
		await expect(page.getByTestId("restore-result")).toHaveText("Restored 1.4.3.");
		await expect(page.getByTestId("pane-detail")).toHaveCount(0);
		await expect(page.getByTestId("restore-btop-1.4.3")).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("install")).toHaveCount(1);
		await page.getByTestId("install").click();
		await expect(page.getByTestId("refusal")).toHaveCount(0);
		await expect(sentence(page)).toHaveText(/^Installing /);
	});
}
