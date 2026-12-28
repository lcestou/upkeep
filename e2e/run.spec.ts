import { AIMED, expect, expectFocusKept, load, recordStatuses, sentence, test } from "./helpers";

test("a full run walks every stage to 3 updated, 1 failed and opens the pane on the failure", async ({ page }) => {
	await load(page, "fixture&speed=3");
	const seen = await recordStatuses(page);
	await page.getByTestId("install").click();
	await expect(sentence(page)).toHaveText(/^Installing Zen Browser, 1 of 4$/);
	await expect(sentence(page)).toHaveText("3 updated, 1 failed", { timeout: 20_000 });
	const texts = await seen();

	for (const word of [
		"Waiting",
		"Backing up",
		"Installing",
		"Verifying",
		// The row names the app already, so its restart reminder leaves the name out.
		"Restart to finish",
		"Updated to 10.5.2",
		"Failed",
	]) {
		expect(texts, word).toContain(word);
	}

	expect(texts.some((t) => /^Downloading [\d.]+ of [\d.]+ (kB|MB)$/.test(t))).toBe(true);
	await expect(page.getByTestId("group-run")).toHaveText("This run");
	// The footer's Restart says it after the run; the header keeps the summary alone.
	await expect(page.getByTestId("restart-run")).toBeVisible();
	await expect(page.getByTestId("restart-line")).toHaveCount(0);
	await expect(sentence(page).locator(".failed")).toHaveText("1 failed");
	await expect(page.getByTestId("inspector")).toBeVisible();
	await expect(page.getByTestId("detail-wrangler")).toBeVisible();
	await expect(page.getByTestId("pane-detail")).toHaveText("Still at 4.157.0 after the update.");

	// The pane's version pair stays neutral; only its status says Failed in the fail colour.
	const colour = (sel: string) =>
		page
			.getByTestId("detail-wrangler")
			.locator(sel)
			.evaluate((el) => getComputedStyle(el).color);

	expect(await colour(".latest")).not.toBe(await colour("[data-testid=pane-status]"));
	// A failed version stays neutral in the row too: not struck, not red; the glyph, band and "Failed" carry it.
	const latest = page.getByTestId("row-wrangler").locator(".latest");
	await expect(latest).toHaveCSS("text-decoration-line", "none");
	expect(await latest.evaluate((el) => getComputedStyle(el).color)).not.toBe(
		await page.getByTestId("status-wrangler").evaluate((el) => getComputedStyle(el).color),
	);
	await expect(page.getByTestId("status-wrangler")).toHaveText("Failed");
});

test("one failure's pane has its own Retry and the footer keeps its; Retry reruns only the failed app", async ({
	page,
}) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("install").click();
	await expect(sentence(page)).toHaveText("3 updated, 1 failed", { timeout: 20_000 });
	// The pane gives the plain next step, Retry beside See the log; the footer keeps its own, so it never jumps.
	await expect(page.getByTestId("fail-next")).toHaveText(
		"Retry once. If it fails again, copy the log and report a bug.",
	);
	await expect(page.getByTestId("fail-report")).toHaveText("report a bug");
	await expect(page.getByTestId("retry")).toHaveText("Retry 1 app");
	await page.getByTestId("retry-one").click();
	await expect(sentence(page)).toHaveText("Retrying wrangler, 1 of 1");
	await expect(page.getByTestId("status-fd")).toHaveCount(0);
	await expectFocusKept(page);
	await expect(sentence(page)).toHaveText("4 updated", { timeout: 10_000 });
	await expect(page.getByTestId("runbar").locator("li")).toHaveCount(4);
	await expect(page.getByTestId("count-run")).toHaveText("4");
});

test("with the pane closed the footer Retry counts the failures, reruns only them, Done returns to the list", async ({
	page,
}) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("install").click();
	await expect(page.getByTestId("retry-one")).toBeVisible({ timeout: 20_000 });
	await page.getByTestId("inspector-close").click();
	await expect(page.getByTestId("retry")).toHaveText("Retry 1 app");
	await page.getByTestId("retry").click(AIMED);
	await expect(sentence(page)).toHaveText("4 updated", { timeout: 10_000 });
	await page.getByTestId("done").click();
	// LRCGET, BUN and FZF: the header counts the whole Needs a look group.
	await expect(sentence(page)).toHaveText("3 need a look");
	await expect(page.getByTestId("group-run")).toHaveCount(0);
	await expectFocusKept(page);
});

test("a finished run offers Restart for the updated app still running its old copy, asking first", async ({ page }) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("install").click();
	const restart = page.getByTestId("restart-run");
	await expect(restart).toHaveText("Restart Zen Browser", { timeout: 20_000 });
	// Waiting on the person, so not in success green.
	const caption = page.getByTestId("stem-zen").locator(".caption");
	await expect(caption).toHaveText("Restart to finish");
	expect(await caption.evaluate((el) => getComputedStyle(el).color)).not.toBe(
		await page
			.getByTestId("stem-fd")
			.locator(".caption")
			.evaluate((el) => getComputedStyle(el).color),
	);
	await restart.click();
	await expect(page.getByTestId("restart-all-ask")).toBeVisible();
	await page.getByTestId("restart-all-cancel").click();
	await expect(restart).toBeVisible();
});

test("a clean run does not open the pane", async ({ page }) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("tick-wrangler").click();
	await page.getByTestId("install").click();
	await expect(sentence(page)).toHaveText("3 updated", { timeout: 20_000 });
	await expect(page.getByTestId("inspector")).toHaveCount(0);
});

test("Stop after this one returns the rest to ready", async ({ page }) => {
	// Slow, so the first app is still going when Stop is pressed on a busy machine.
	await load(page, "fixture&speed=0.5");
	await page.getByTestId("install").click();
	await expect(page.getByTestId("stop")).toHaveText("Stop after this one");
	await expect(page.getByTestId("stop")).toBeFocused();
	await page.getByTestId("stop").click(AIMED);
	await expect(page.getByTestId("stop")).toHaveText("Stopping after Zen Browser");
	await expect(sentence(page)).toHaveText("1 updated, 3 not started", { timeout: 30_000 });
	await expect(page.getByTestId("install")).toHaveText("Install 3 updates");
	await expect(page.getByTestId("done")).not.toHaveClass(/primary/);

	for (const key of ["fd", "wrangler", "cursor"]) {
		await expect(page.getByTestId(`status-${key}`)).toHaveText("Ready");
		await expect(page.getByTestId(`tick-${key}`)).toBeChecked();
	}
});

test("queued rows show their place and the rows outside the run step back", async ({ page }) => {
	await load(page, "fixture&speed=1");
	await page.getByTestId("install").click();
	await expect(page.getByTestId("place-cursor")).toHaveText("4");
	await expect(page.getByTestId("place-wrangler")).toHaveText("3");
	// The row being installed keeps its number too.
	await expect(page.getByTestId("place-zen")).toHaveText("1");
	// Its contents step back; the row's ground stays opaque, so the garden never shows through.
	await expect(page.getByTestId("row-strata")).toHaveCSS("opacity", "1");
	await expect(page.getByTestId("row-strata").locator(".hit")).toHaveCSS("opacity", "0.72");
	await expect(page.getByTestId("tick-all")).toBeDisabled();
	await expect(page.getByTestId("group-run")).toHaveText("Installing");
});

test("apps behind the one installing download early, wait with their file, and skip the download at their turn", async ({
	page,
}) => {
	await load(page, "fixture&speed=1");

	// Every value fd's stem reports, from the moment it first shows.
	const stem = await page.evaluateHandle(() => {
		const seen: Array<number> = [];
		new MutationObserver(() => {
			const now = document.querySelector('[data-testid="stem-fd"]')?.getAttribute("aria-valuenow");

			if (now) {
				seen.push(Number(now));
			}
		}).observe(document.body, { subtree: true, childList: true, attributes: true });

		return seen;
	});

	await page.getByTestId("install").click();
	await expect(page.getByTestId("status-fd")).toHaveText("Waiting, downloaded");
	await expect(page.getByTestId("status-cursor")).toHaveText("Waiting, downloaded");
	// A command app never downloads ahead.
	await expect(page.getByTestId("status-wrangler")).toHaveText("Waiting");
	expect(await page.getByTestId("status-cursor").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
	await expect(sentence(page)).toHaveText(/^Installing wrangler/, { timeout: 10_000 });
	const fd = await stem.jsonValue();
	expect(fd.length).toBeGreaterThan(0);
	// fd's download is 44 of its stem's 100 (its fixture stages): the stem starts past it, never at 0.
	expect(Math.min(...fd)).toBeGreaterThanOrEqual(44);
});

test("Stop drops the early files: the rows waiting say Waiting again, then Ready", async ({ page }) => {
	await load(page, "fixture&speed=1");
	await page.getByTestId("install").click();
	await expect(page.getByTestId("status-cursor")).toHaveText("Waiting, downloaded", { timeout: 10_000 });
	await page.getByTestId("stop").click(AIMED);
	await expect(page.getByTestId("status-cursor")).toHaveText("Waiting");
	// The run may have reached fd by the time a busy machine presses Stop; cursor never starts.
	await expect(sentence(page)).toHaveText(/^(1 updated, 3|2 updated, 2) not started$/, { timeout: 10_000 });
	await expect(page.getByTestId("status-cursor")).toHaveText("Ready");
});
