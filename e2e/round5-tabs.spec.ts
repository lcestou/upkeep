import { expect, load, test } from "./helpers";

test("Settings: an address field fills its row, a short menu fits its choices, the rate sits under the GitHub token", async ({
	page,
}) => {
	await load(page);
	await page.getByTestId("tab-settings").click();

	const field = await page.getByTestId("webhook-input").boundingBox();
	const row = await page.locator(".row", { has: page.getByTestId("webhook-input") }).boundingBox();
	expect((field?.width ?? 0) / (row?.width ?? 1)).toBeGreaterThan(0.6);
	expect(
		await page.getByTestId("webhook-input").evaluate((el: HTMLInputElement) => el.scrollWidth <= el.clientWidth),
	).toBe(true);

	const keep = await page.getByTestId("setting-keep").boundingBox();
	expect(keep?.width ?? 999).toBeLessThan(56);

	const tokenRow = page.locator(".row", { has: page.getByTestId("setting-token-label") });
	await expect(tokenRow.getByTestId("rate")).toHaveText("GitHub requests left this hour: 4977 of 5000");
});

test("Cleanup: Review sits in the footer, and Cannot be undone reads apart from the harmless chips", async ({
	page,
}) => {
	await load(page, "fixture&cleanup=on");
	await page.getByTestId("tab-cleanup").click();
	await expect(page.getByTestId("cleanup-measured")).toHaveText(/^Measured /);

	await expect(page.locator("footer").getByTestId("cleanup-review")).toBeVisible();
	await expect(page.getByTestId("cleanup").getByTestId("cleanup-review")).toHaveCount(0);

	const colour = (id: string) => page.getByTestId(id).evaluate((el) => getComputedStyle(el).color);
	expect(await colour("cleanup-undo-restore-points")).not.toBe(await colour("cleanup-undo-thumbnails"));

	// Another view has no Review in its footer.
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("cleanup-review")).toHaveCount(0);
});

test("a sign-in page a new link fixes opens a pasted link to this Upkeep and refuses any other", async ({ page }) => {
	for (const reason of ["lost", "wait", "unknown-address"]) {
		await page.goto(`/?signin=${reason}`);
		await expect(page.getByTestId("signin")).toBeVisible();
		await expect(page.getByTestId("signin-paste")).toHaveCount(0);
	}

	await page.goto("/?signin=wrong-link");
	await expect(page.getByTestId("signin-paste-label")).toHaveText("Paste the new link");
	await expect(page.getByTestId("signin-open")).toBeDisabled();

	await page.getByTestId("signin-paste").fill("https://example.com/?token=abc");
	await page.getByTestId("signin-open").click();
	await expect(page.getByTestId("signin-paste-refused")).toHaveText(
		"This is not a sign-in link for this Upkeep. Copy the link from Upkeep's Settings, under Browser access.",
	);
	await expect(page).toHaveURL(/signin=wrong-link/);

	// Typing again clears the refusal.
	await page.getByTestId("signin-paste").fill("x");
	await expect(page.getByTestId("signin-paste-refused")).toHaveCount(0);

	const origin = new URL(page.url()).origin;
	// The link's own page is the server's to answer; here it would start the window with no main process behind it.
	await page.route(/\?token=abc$/, (route) => route.fulfill({ contentType: "text/html", body: "<p>signed in</p>" }));
	await page.getByTestId("signin-paste").fill(` ${origin}/?token=abc `);
	await Promise.all([page.waitForURL(/\?token=abc$/), page.getByTestId("signin-open").click()]);
});
