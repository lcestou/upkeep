import { AIMED, expect, load, sentence, test } from "./helpers";

test("Follow pre-releases offers the next candidate, and switching it off goes back to the stable release", async ({
	page,
}) => {
	await load(page);
	// The fresh group starts folded.
	await page.getByTestId("group-fresh-toggle").click();
	await page.getByTestId("open-yazi").click();
	const box = page.getByTestId("prerelease-yazi");
	await expect(box).not.toBeChecked();
	await expect(page.getByTestId("prerelease-label")).toHaveText("Follow pre-releases");
	await expect(page.getByTestId("pane-status")).toHaveText("Fresh");
	await box.check();
	await expect(page.getByTestId("status-yazi")).toHaveText("Ready");
	await expect(page.getByTestId("detail-yazi")).toContainText("26.1.23-rc.1");
	await box.uncheck();
	await expect(page.getByTestId("pane-status")).toHaveText("Fresh");
	// A hold says the version it keeps.
	await page.getByTestId("hold-yazi").click();
	await expect(page.getByTestId("held-at")).toHaveText("Held at 26.1.22.");
	await page.getByTestId("hold-yazi").click();
	await expect(page.getByTestId("held-at")).toHaveCount(0);
	// A command app has no release list: no switch and no other versions.
	await page.getByTestId("open-wrangler").click();
	await expect(page.getByTestId("prerelease-wrangler")).toHaveCount(0);
	await expect(page.getByTestId("versions-wrangler")).toHaveCount(0);
});

test("Other versions asks for the releases only on the press, and going back to an older one skips the latest", async ({
	page,
}) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("group-fresh-toggle").click();
	await page.getByTestId("open-yazi").click();
	const block = page.getByTestId("versions-yazi");
	await expect(block.getByTestId("versions-heading")).toHaveText("Other versions");
	await expect(block.getByTestId("versions-hint")).toHaveText(
		"Going back to an older release skips the latest, so the next check offers only a newer one.",
	);
	await expect(page.getByTestId("version-yazi-26.1.22")).toHaveCount(0);
	await expect(page.getByTestId("versions-show-yazi")).toHaveText("Show releases");
	await page.getByTestId("versions-show-yazi").click();
	await expect(page.getByTestId("version-pre-26.1.23-rc.1")).toHaveText("pre-release");
	await expect(page.getByTestId("version-installed-26.1.22")).toHaveText("installed");
	await expect(page.getByTestId("install-version-yazi-26.1.22")).toHaveCount(0);
	await expect(page.getByTestId("install-version-yazi-25.5.31")).toHaveText("Install 25.5.31");

	await page.getByTestId("install-version-yazi-25.5.31").click();
	await expect(page.getByTestId("version-yazi-25.5.31")).toHaveCount(0);
	await expect(sentence(page)).toHaveText("1 updated", { timeout: 10_000 });
	await expect(page.getByTestId("pane-status")).toHaveText("Updated to 25.5.31");
	await page.getByTestId("done").click(AIMED);
	await expect(page.getByTestId("group-held")).toHaveText("Held back");
	await expect(page.getByTestId("status-yazi")).toHaveText("Skipping 26.1.22");
	await expect(page.getByTestId("held-at")).toHaveCount(0);
	await expect(page.getByTestId("skip-yazi")).toHaveText("Stop skipping 26.1.22");
	await page.getByTestId("skip-yazi").click();
	await expect(page.getByTestId("status-yazi")).toHaveText("Ready");
});

test("Other versions says it is waiting, and says when no release fits this machine", async ({ page }) => {
	await load(page);
	await page.getByTestId("group-fresh-toggle").click();
	await page.getByTestId("open-zoxide").click();
	await page.getByTestId("versions-show-zoxide").click();
	await expect(page.getByTestId("versions-show-zoxide")).toHaveText("Asking for the releases…");
	await expect(page.getByTestId("versions-none")).toHaveText("No releases listed.");
});

test("a release that cannot be installed says why in view, though the reason comes under the list", async ({
	page,
}) => {
	await page.setViewportSize({ width: 980, height: 400 });
	await load(page, "fixture=problems", { wait: "sentence" });
	await page.getByTestId("open-zen").click();
	await page.getByTestId("versions-show-zen").click();
	const first = page.getByTestId(/^install-version-zen-/).first();
	const note = page.getByTestId("versions-note");

	for (let press = 0; press < 2; press += 1) {
		// The top of the list at the pane's end, as when a person reads down to it.
		await first.evaluate((b) => b.scrollIntoView({ block: "end" }));
		await first.dispatchEvent("click");
		await expect(note).toHaveText("GitHub's request limit is used up. Try again after it resets.");
		await expect(note).toBeInViewport({ ratio: 0.9 });
	}
});
