import type { Page } from "playwright/test";
import { AIMED, expect, load, sentence, test } from "./helpers";

const centreY = (page: Page) =>
	sentence(page).evaluate((el) => {
		const r = el.getBoundingClientRect();

		return r.top + r.height / 2;
	});

// 1. The title never hops between states.
for (const width of [980, 1400]) {
	test(`the state sentence sits on the tabs' centre in every state at ${width}`, async ({ page }) => {
		await page.setViewportSize({ width, height: 720 });
		await load(page, "fixture&speed=0.5");
		const tab = await page.getByTestId("tab-updates").boundingBox();
		const tabs = (tab?.y ?? 0) + (tab?.height ?? 0) / 2;
		const ys: Record<string, number> = { idle: await centreY(page) };
		await page.getByTestId("check").click();
		await expect(sentence(page)).toHaveText(/^Checking/);
		ys.checking = await centreY(page);
		await expect(sentence(page)).toHaveText("4 updates ready", {
			timeout: 20_000,
		});
		await page.getByTestId("install").click();
		await expect(sentence(page)).toHaveText(/^Installing/);
		ys.running = await centreY(page);
		await expect(sentence(page)).toHaveText("3 updated, 1 failed", {
			timeout: 40_000,
		});
		ys.summary = await centreY(page);

		for (const [state, y] of Object.entries(ys)) {
			expect(Math.abs(y - tabs), state).toBeLessThanOrEqual(1);
		}
	});
}

// 2. At 760 the by-hand count stays whole beside the title (work waiting outranks the check time), and title carries
// the whole line.
test("at 760 the subline keeps the by-hand count whole on the title's line", async ({ page }) => {
	await page.setViewportSize({ width: 760, height: 520 });
	await load(page);
	const sub = page.getByTestId("subline");
	await expect(sub).toHaveAttribute("title", "3 more by hand · Checked 2 minutes ago");

	const box = await page.getByTestId("by-hand-line").evaluate((el) => {
		const r = el.getBoundingClientRect();
		const more = el.parentElement?.getBoundingClientRect();

		return {
			inside: !!more && r.top >= more.top - 0.5 && r.bottom <= more.bottom + 0.5 && r.right <= more.right + 0.5,
			w: el.scrollWidth - el.clientWidth,
		};
	});

	expect(box.inside, "the by-hand count is on the visible line").toBe(true);
	expect(box.w, "the by-hand count is not cut").toBeLessThanOrEqual(0);
	const head = await sentence(page).boundingBox();
	const byHand = await page.getByTestId("by-hand-line").boundingBox();
	expect(
		Math.abs((byHand?.y ?? 0) + (byHand?.height ?? 0) - ((head?.y ?? 0) + (head?.height ?? 0))),
	).toBeLessThanOrEqual(4);
});

// 3. During a run at 760 only the name gives way.
test("at 760 a run's sentence keeps its verb and count, and title is the whole sentence", async ({ page }) => {
	await page.setViewportSize({ width: 760, height: 520 });
	await load(page, "fixture&speed=0.3");
	await page.getByTestId("install").click();
	await expect(sentence(page)).toHaveText(/^Installing .+, 1 of 4$/);
	await expect(sentence(page)).toHaveAttribute("title", (await sentence(page).textContent()) ?? "");

	const cut = await sentence(page).evaluate((h1) =>
		[...h1.querySelectorAll(".fixed")].map((el) => ({
			text: el.textContent,
			clipped: el.scrollWidth > el.clientWidth + 0.5,
		})),
	);

	expect(cut.map((c) => c.text)).toEqual(["Installing ", ", 1 of 4"]);

	for (const c of cut) {
		expect(c.clipped, c.text ?? "").toBe(false);
	}

	const lead = await page.locator("header .inner > .lead").boundingBox();
	const post = await sentence(page).locator(".fixed").last().boundingBox();
	expect((post?.x ?? 0) + (post?.width ?? 0)).toBeLessThanOrEqual((lead?.x ?? 0) + (lead?.width ?? 0) + 0.5);
});

// 4. Double-clicks select nothing in the title bar or the column header.
test("double-clicking the title bar's text or a column header selects nothing", async ({ page }) => {
	await load(page);

	for (const target of [
		sentence(page),
		page.getByTestId("checked"),
		page.locator(".h-kind"),
		page.locator(".h-status"),
	]) {
		await target.dblclick();
		expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
	}
});

// 5. The close button's hover keeps its cross readable.
test("the close button's hover cross measures 4.5:1 or better", async ({ page }) => {
	await load(page);
	await page.getByTestId("win-close").hover();
	await page.waitForTimeout(250);

	const ratio = await page.getByTestId("win-close").evaluate((el) => {
		const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });

		if (!ctx) {
			return 0;
		}

		const rgb = (css: string) => {
			ctx.clearRect(0, 0, 1, 1);
			ctx.fillStyle = css;
			ctx.fillRect(0, 0, 1, 1);

			return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
		};

		const lum = (c: Array<number>) =>
			c
				.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
				.reduce((s, v, i) => s + v * ([0.2126, 0.7152, 0.0722][i] ?? 0), 0);

		const s = getComputedStyle(el);
		const [a = 0, b = 0] = [lum(rgb(s.color)), lum(rgb(s.backgroundColor))].toSorted((x, y) => y - x);

		return (a + 0.05) / (b + 0.05);
	});

	expect(ratio).toBeGreaterThanOrEqual(4.5);
});

// 6. Each Settings segment is one radio group: one tab stop, the arrows move and select, Home and End.
test("the Settings segments are radio groups with one tab stop and arrow keys", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	const frame = page.getByTestId("setting-frame");
	await expect(frame.locator('[tabindex="0"]')).toHaveCount(1);
	await expect(page.getByTestId("setting-buttons").locator('[tabindex="0"]')).toHaveCount(1);
	await expect(page.getByTestId("setting-corners").locator('[tabindex="0"]')).toHaveCount(1);
	const buttons = page.getByTestId("setting-buttons");
	await page.getByTestId("setting-buttons-auto").focus();
	await page.keyboard.press("ArrowRight");
	await expect(page.getByTestId("setting-buttons-left")).toBeFocused();
	await expect(page.getByTestId("setting-buttons-left")).toHaveAttribute("aria-checked", "true");
	await expect(buttons.locator('[tabindex="0"]')).toHaveAttribute("data-testid", "setting-buttons-left");
	await page.keyboard.press("End");
	await expect(page.getByTestId("setting-buttons-right")).toHaveAttribute("aria-checked", "true");
	await page.keyboard.press("ArrowDown");
	await expect(page.getByTestId("setting-buttons-auto")).toHaveAttribute("aria-checked", "true");
	await page.keyboard.press("ArrowUp");
	await expect(page.getByTestId("setting-buttons-right")).toBeFocused();
	await page.keyboard.press("Home");
	await expect(page.getByTestId("setting-buttons-auto")).toHaveAttribute("aria-checked", "true");
	// Tab leaves the group in one step, onto the next group's checked option.
	await page.keyboard.press("Tab");
	await expect(page.getByTestId("setting-corners-rounded")).toBeFocused();
});

// 7. The Add error is announced and tied to the field.
test("the Add pane's error is an alert and describes the field while it shows", async ({ page }) => {
	await load(page, "fixture&fail=suggest");
	await page.getByTestId("add-app").click();
	const input = page.getByTestId("add-input");
	await expect(input).not.toHaveAttribute("aria-invalid", "true");
	await input.fill("sharkdp/bat");
	await input.press("Enter");
	const error = page.getByTestId("add-error");
	await expect(error).toHaveAttribute("role", "alert");
	await expect(input).toHaveAttribute("aria-invalid", "true");
	const ids = ((await input.getAttribute("aria-describedby")) ?? "").split(" ");
	expect(ids).toContain(await error.getAttribute("id"));
	expect(ids).toContain("add-hint");
});

// 8. Focus lands on a row after Add and after Remove, never on the page.
test("after Add focus is on the new row; after Remove on the next row, or the one before for the last", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1200, height: 800 });
	await load(page, "fixture&speed=4");
	await page.getByTestId("add-app").click();
	await page.getByTestId("add-input").fill("BurntSushi/ripgrep");
	await page.keyboard.press("Enter");
	await page.getByTestId("suggestion-ripgrep").getByTestId("sug-add").click();
	await expect(page.getByTestId("open-ripgrep")).toBeFocused();

	const order = () => page.locator("[data-row]").evaluateAll((els) => els.map((e) => e.getAttribute("data-row")));
	const before = await order();
	const victim = before[1] ?? "";
	await page.getByTestId(`open-${victim}`).click();
	await page.getByTestId("remove-app").click();
	await page.getByTestId("remove-confirm").click();
	await expect(page.getByTestId(`open-${before[2]}`)).toBeFocused();

	const ready = await order();
	const last = ready.at(-1) ?? "";
	await page.getByTestId("group-fresh-toggle").click();
	const all = await order();
	const lastAll = all.at(-1) ?? last;
	await page.getByTestId(`open-${lastAll}`).click();
	await page.getByTestId("remove-app").click();
	await page.getByTestId("remove-confirm").click();
	await expect(page.getByTestId(`open-${all.at(-2)}`)).toBeFocused();
});

// 9. PageDown and PageUp move row focus by a page of rows.
test("PageDown and PageUp move row focus by the rows that fit in the list", async ({ page }) => {
	await page.setViewportSize({ width: 980, height: 720 });
	await load(page, "fixture=many", { wait: "sentence" });
	await page.getByTestId("group-fresh-toggle").click();
	const rows = await page.locator("[data-row]").evaluateAll((els) => els.map((e) => e.getAttribute("data-row")));
	const fit = await page.getByTestId("app-list").evaluate((el) => Math.max(1, Math.floor((el.clientHeight - 34) / 44)));
	await page.getByTestId(`open-${rows[0]}`).focus();
	await page.keyboard.press("PageDown");
	await expect(page.getByTestId(`open-${rows[fit]}`)).toBeFocused();
	await page.keyboard.press("PageDown");
	await expect(page.getByTestId(`open-${rows[2 * fit]}`)).toBeFocused();
	await page.keyboard.press("PageUp");
	await expect(page.getByTestId(`open-${rows[fit]}`)).toBeFocused();
	await expect(page.getByTestId(`open-${rows[fit]}`)).toBeInViewport({
		ratio: 1,
	});
});

// 10. Problem rows use the same cells as every row.
test("problem rows show their kind and keep the version column", async ({ page }) => {
	await load(page, "fixture=problems", { wait: "sentence" });
	const borg = page.getByTestId("row-borg");
	await expect(borg.locator(".cell.kind")).toBeVisible();
	await expect(borg.locator(".cell.kind")).toHaveText("Binary");
	const ver = async (key: string) => page.getByTestId(`row-${key}`).locator(".cell.ver").boundingBox();
	const [b, z] = [await ver("borg"), await ver("zen")];
	expect(b?.x).toBe(z?.x);
	expect(b?.width).toBe(z?.width);
	const name = await borg.locator(".cell.name").boundingBox();
	const kind = await borg.locator(".cell.kind").boundingBox();
	expect((name?.x ?? 0) + (name?.width ?? 0)).toBeLessThanOrEqual((kind?.x ?? 0) + 0.5);
});

// 11. Nothing installed reads "→ 15.2.0" with a sentence for assistive tech, and History says Installed.
test("a row with nothing installed reads an arrow and the latest, and History says Installed", async ({ page }) => {
	await page.setViewportSize({ width: 1200, height: 800 });
	await load(page, "fixture&speed=4");
	await page.getByTestId("add-app").click();
	await page.getByTestId("add-input").fill("BurntSushi/ripgrep");
	await page.keyboard.press("Enter");
	await page.getByTestId("suggestion-ripgrep").getByTestId("sug-add").click();
	const ver = page.getByTestId("row-ripgrep").locator(".cell.ver");
	// The empty installed slot holds a dash, so the arrow column holds; the screen reader hears the sentence.
	await expect(ver.locator(".installed")).toHaveText("—");
	await expect(ver.locator(".installed")).toHaveAttribute("aria-hidden", "true");
	await expect(ver.locator(".arrow")).toHaveCount(1);
	await expect(ver.locator(".latest")).toHaveText("15.2.0");
	await expect(ver.locator(".sr-only")).toHaveText("Not installed. 15.2.0 is the latest.");
	await expect(ver).not.toContainText("?");
	await page.keyboard.press("Escape");
	await page.getByTestId("select-none").click();
	await page.getByTestId("tick-ripgrep").check();
	await page.getByTestId("install").click();
	await expect(sentence(page)).toHaveText("1 updated", { timeout: 20_000 });
	await page.getByTestId("tab-history").click();
	const row = page.getByTestId("history").locator("li", { hasText: "ripgrep" }).first();
	await expect(row.getByTestId("history-vers")).toHaveText("Installed 15.2.0");
});

// 12. A re-checked row keeps its versions and its tick, disabled, until its answer arrives.
test("rows being re-checked keep their versions and their ticks", async ({ page }) => {
	await load(page, "fixture&speed=0.05");
	await expect(page.getByTestId("tick-cursor")).toBeChecked();
	await page.getByTestId("check").click();
	// Cursor is answered last of the four ready rows, so it is still being checked here.
	await expect(page.getByTestId("status-cursor")).toHaveText("Checking");
	await expect(page.getByTestId("tick-cursor")).toBeChecked({ timeout: 1000 });
	await expect(page.getByTestId("tick-cursor")).toBeDisabled({ timeout: 1000 });
	await expect(page.getByTestId("row-cursor").locator(".arrow")).toHaveCount(1, { timeout: 1000 });
	await expect(page.getByTestId("status-cursor")).toHaveText("Checking");
});

// 13. After Done a failed app is ready again, ticked, and says why its last try ended.
test("after Done a failed app is back in Ready to install with its last try's reason", async ({ page }) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("install").click();
	await expect(sentence(page)).toHaveText("3 updated, 1 failed", {
		timeout: 20_000,
	});
	await page.getByTestId("done").click(AIMED);
	const row = page.getByTestId("row-wrangler");
	await expect(page.getByTestId("tick-wrangler")).toBeChecked();
	await expect(page.getByTestId("sentence-wrangler")).toHaveText(/^Last try failed\. .+/);
	await expect(sentence(page)).toHaveText("1 update ready");
	await expect.poll(async () => (await row.boundingBox())?.height).toBe(56);

	const group = await row.evaluate((el) => {
		let n: Element | null = el.closest(".item");

		while (n && !n.classList.contains("head")) {
			n = n.previousElementSibling;
		}

		return n?.textContent?.trim() ?? "";
	});

	// Ready to install, not Needs a look, which means it could not be checked.
	expect(group).toMatch(/^Ready to install/);
});

// 14. Every empty restore point is one dash; its title says whether none is kept yet or the kind keeps none.
test("an empty restore point is a dash whose title says why", async ({ page }) => {
	await load(page);
	await page.getByTestId("group-fresh-toggle").click();
	await expect(page.getByTestId("restore-na-zoxide")).toHaveText("—");
	await expect(page.getByTestId("restore-na-zoxide")).toHaveAttribute("title", "No restore point yet.");
	const na = page.getByTestId("restore-na-wrangler");
	await expect(na).toHaveText("—");
	await expect(na).toHaveAttribute(
		"title",
		"This app updates itself, and its table has no command that brings an old version back.",
	);
	await expect(page.getByTestId("row-wrangler").locator(".restore .sr-only")).toHaveText(["Restore point", "None"]);
});

// 15. In use keeps its name when only its dot shows.
test("a narrowed In use chip keeps its dot, its title and its words for assistive tech", async ({ page }) => {
	// The name column takes the free width now, so a narrower window with the pane open is needed to squeeze the chips.
	await page.setViewportSize({ width: 900, height: 720 });
	await load(page);
	await page.getByTestId("open-fd").click();
	await expect(page.getByTestId("row-zen").locator(".line")).toHaveClass(/compact/);
	const chip = page.getByTestId("row-zen").getByTestId("chip-running");
	// The title keeps the chip's explanation, which starts with its words.
	await expect(chip).toHaveAttribute("title", /^In use/);
	await expect(chip.locator(".dot")).toBeVisible();

	const ct = await chip.locator(".ct").evaluate((el) => ({
		display: getComputedStyle(el).display,
		text: el.textContent,
	}));

	expect(ct.text).toBe("In use");
	expect(ct.display).not.toBe("none");
});

// 16. Working and done differ by shape: the working glyph is three rising dashes.
test("the working glyph is three dashes, not the leaf", async ({ page }) => {
	await load(page, "fixture&speed=0.3");
	await page.getByTestId("install").click();
	const working = page.locator(".row.s-working .mark svg path");
	await expect(working).toHaveAttribute("d", "M4.5 13h7M5.75 8.5h4.5M7 4h2");
});

// 25. A system row's new version is never cut, at 980 and 760.
for (const width of [980, 760]) {
	test(`system rows never cut the new version at ${width}`, async ({ page }) => {
		await page.setViewportSize({ width, height: 900 });
		await load(page, "fixture&system=show");
		const toggle = page.getByTestId("group-system-toggle");

		if ((await toggle.getAttribute("aria-expanded")) === "false") {
			await toggle.click();
		}

		const news = page.locator('[data-testid="sys-new"]');
		await expect(news.first()).toBeVisible();

		// Whole inside its own cell, and its cell inside the row: nothing clips it.
		const cut = await news.evaluateAll((els) =>
			els.flatMap((el) => {
				const r = el.getBoundingClientRect();
				const cell = el.closest(".cell")?.getBoundingClientRect();
				const row = el.closest(".row")?.getBoundingClientRect();
				const whole = el.scrollWidth <= el.clientWidth && r.width > 0;
				const inside = !!cell && !!row && r.right <= cell.right + 0.5 && r.right <= row.right + 0.5;

				return whole && inside ? [] : [el.textContent];
			}),
		);

		expect(cut).toEqual([]);
		await expect(page.getByTestId("sys-row-apt:openjdk-21").getByTestId("sys-new")).toHaveText(
			"21.0.13.0.3+1-1~24.04.1",
		);
		// The kernel note sits under the name, inside the name column, as an app row's reason does.
		const kernel = page.getByTestId("sys-row-apt:linux-generic");
		const name = await kernel.getByTestId("sys-name").boundingBox();
		const note = await kernel.getByTestId("sys-note").boundingBox();
		const nameCell = await kernel.locator(".cell.name").boundingBox();
		expect((note?.y ?? 0) >= (name?.y ?? 0) + (name?.height ?? 0) - 0.5).toBe(true);
		expect((note?.x ?? 0) + (note?.width ?? 0)).toBeLessThanOrEqual((nameCell?.x ?? 0) + (nameCell?.width ?? 0) + 0.5);
		// A long installed version is cut in its middle, keeping the end where two package versions differ.
		await expect(page.getByTestId("sys-row-apt:google-chrome-stable").getByTestId("sys-old")).toHaveText(/^\S+…\S+$/);
	});
}

// 26. Flatpak rows carry display names, not ids.
test("Flatpak system rows read their display names", async ({ page }) => {
	await load(page, "fixture&system=show");
	const toggle = page.getByTestId("group-system-toggle");

	if ((await toggle.getAttribute("aria-expanded")) === "false") {
		await toggle.click();
	}

	await expect(page.getByTestId("sys-row-flatpak:com.discordapp.Discord").getByTestId("sys-name")).toHaveText(
		"Discord",
	);
	await expect(page.getByTestId("sys-row-flatpak:org.gnome.Platform").getByTestId("sys-name")).toHaveText(
		"GNOME Application Platform",
	);
});

// 17. History keeps past runs during a run, with the live run's line on top.
test("History lists past runs under the live run's line", async ({ page }) => {
	await load(page, "fixture&speed=0.3");
	await page.getByTestId("install").click();
	await page.getByTestId("tab-history").click();
	await expect(page.getByTestId("history-empty")).toHaveText("A run is in progress.");
	await expect(page.getByTestId("history").locator("section")).not.toHaveCount(0);
	const first = await page.getByTestId("history").evaluate((el) => el.firstElementChild?.getAttribute("data-testid"));
	expect(first).toBe("history-empty");
});

// 18. A retry run's sentence says so.
test("a retry run's History sentence starts with Retry:", async ({ page }) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("install").click();
	await expect(sentence(page)).toHaveText("3 updated, 1 failed", { timeout: 20_000 });
	await page.getByTestId("retry-one").click();
	await expect(sentence(page)).toHaveText(/^4 updated|^3 updated, 1 failed/, { timeout: 20_000 });
	await expect(sentence(page)).not.toHaveText(/^Retrying/, { timeout: 20_000 });
	await page.getByTestId("tab-history").click();
	const counts = page.getByTestId("history-counts");
	await expect(counts.first()).toHaveText(/^Retry: \d+ updated/);
	await expect(counts.nth(1)).not.toHaveText(/^Retry/);
});

// 19. An empty Find clears the last error and shows the hint alone.
test("Find with an empty field clears the previous error", async ({ page }) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("add-app").click();
	await page.getByTestId("add-input").fill("nobody/nothing");
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("add-problem")).toHaveText("nobody/nothing has no published release.");
	await page.getByTestId("add-input").fill("");
	await page.getByTestId("add-find").click();
	await expect(page.getByTestId("add-problem")).toHaveCount(0);
	await expect(page.getByTestId("add-error")).toHaveCount(0);
	await expect(page.locator("#add-hint")).toBeVisible();
	await expect(page.getByTestId("add-input")).not.toHaveAttribute("aria-invalid", "true");
});

// 20. Names in the scan list wear the tag caps.
test("scan names are set in the tag caps", async ({ page }) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("add-app").click();
	await page.getByTestId("add-scan").click();
	const name = page.getByTestId("scan-name-btop");
	await expect(name).toHaveClass(/tag-name/);
	expect(await name.evaluate((el) => getComputedStyle(el).textTransform)).toBe("uppercase");
});

// 21. A failed apps.toml write says nothing changed and offers the file.
test("a failed apps.toml write gives the reason, says nothing changed, and offers Open apps.toml", async ({ page }) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("add-app").click();
	await page.getByTestId("add-scan").click();
	await page.getByTestId("scan-add").click();
	await expect(page.getByTestId("scan-fail-btop")).toHaveText(
		"Could not write apps.toml: permission denied. Nothing was changed.",
	);
	await expect(page.getByTestId("scan-open-manifest-btop")).toHaveText("Open apps.toml");
});

// 22. The fixture's duplicate card is named for itself; no build for this machine; a scan of unknowns only.
test("a duplicate repo's card carries its own name, and the no-build and unknown-only cases read plainly", async ({
	page,
}) => {
	await load(page, "fixture&speed=4");
	await page.getByTestId("add-app").click();
	await page.getByTestId("add-input").fill("sharkdp/bat");
	await page.keyboard.press("Enter");
	const card = page.getByTestId("suggestion-bat");
	await expect(card.getByTestId("sug-name")).toHaveValue("bat");
	await expect(card).not.toContainText("rg");
	await expect(card).not.toContainText("ripgrep");
	await page.getByTestId("add-input").fill("example/mac-only");
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("add-problem")).toHaveText(
		"No asset of example/mac-only's latest release runs on this machine.",
	);
	await expect(page.getByTestId("sug-add")).toHaveCount(0);

	await load(page, "fixture&speed=4&scan=unknown");
	await page.getByTestId("add-app").click();
	await page.getByTestId("add-scan").click();
	const list = page.getByTestId("scan-results");
	await expect(list.locator("h3")).toHaveText("Found 2 apps not in the list");
	await expect(list.locator('input[type="checkbox"]')).toHaveCount(0);
	await expect(page.getByTestId("scan-add")).toHaveCount(0);
	await expect(page.getByTestId("paste-repo-mytool")).toBeVisible();
});

// 24. The checking dot measures 3:1 or better at its pulse's low point on the row's ground.
test("the checking dot's pulse low point measures 3:1 on its row", async ({ page }) => {
	await load(page, "fixture=checking", { wait: "sentence" });
	const dot = page.locator(".row.s-checking .mark svg.glyph").first();
	await expect(dot).toBeVisible();

	const res = await dot.evaluate((el) => {
		const low = Math.min(
			...el
				.getAnimations()
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a CSS animation's effect is a KeyframeEffect, typed as its base class
				.flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().map((k) => Number(k.opacity ?? 1))),
		);

		const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });

		if (!ctx) {
			return { low, ground: 0 };
		}

		const rgba = (css: string) => {
			ctx.clearRect(0, 0, 1, 1);
			ctx.fillStyle = "#000";
			ctx.fillStyle = css;
			ctx.fillRect(0, 0, 1, 1);
			const [r = 0, g = 0, b = 0, a = 255] = ctx.getImageData(0, 0, 1, 1).data;

			return [r, g, b, a / 255] as const;
		};

		const over = (top: ReadonlyArray<number>, a: number, under: ReadonlyArray<number>) =>
			[0, 1, 2].map((i) => (top[i] ?? 0) * a + (under[i] ?? 0) * (1 - a));

		const lum = (c: Array<number>) =>
			c
				.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
				.reduce((s, v, i) => s + v * ([0.2126, 0.7152, 0.0722][i] ?? 0), 0);

		const ratio = (x: Array<number>, y: Array<number>) => {
			const [hi, lo] = [lum(x), lum(y)].toSorted((p, q) => q - p);

			return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
		};

		let bg = [0, 0, 0];
		const chain: Array<Element> = [];

		for (let n: Element | null = el; n; n = n.parentElement) {
			chain.unshift(n);
		}

		for (const n of chain) {
			const [r, g, b, a] = rgba(getComputedStyle(n).backgroundColor);

			if (a > 0) {
				bg = over([r, g, b], a, bg);
			}
		}

		const [r, g, b] = rgba(getComputedStyle(el).color);
		const fg = over([r, g, b], low, bg);

		return { low, ground: ratio(fg, bg) };
	});

	expect(res.low).toBeCloseTo(0.85, 2);
	expect(res.ground).toBeGreaterThanOrEqual(3);
});

test("a first install that was stopped does not read as installed in History", async ({ page }) => {
	await load(page, "fixture&speed=1");
	await page.getByTestId("add-app").click();
	await page.getByTestId("add-input").fill("BurntSushi/ripgrep");
	await page.keyboard.press("Enter");
	await page.getByTestId("suggestion-ripgrep").getByTestId("sug-add").click();
	await page.keyboard.press("Escape");
	await page.getByTestId("select-none").click();
	await page.getByTestId("tick-ripgrep").check();
	await page.getByTestId("install").click();
	await page.getByTestId("stop").click(AIMED);
	await page.getByTestId("stop-now").click();
	await expect(page.getByTestId("done")).toBeVisible({ timeout: 20_000 });
	await page.getByTestId("tab-history").click();
	const row = page.getByTestId("history").locator("li", { hasText: "ripgrep" }).first();
	await expect(row.getByTestId("history-result")).toHaveText("Stopped by you");
	await expect(row.getByTestId("history-vers")).toContainText("15.2.0");
	await expect(row.getByTestId("history-vers")).not.toContainText("Installed");
});

test("a failed command in a History reason wraps at phone width", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 720 });
	await load(page, "fixture");
	await page.getByTestId("tab-history").click();
	const history = page.getByTestId("history");
	// The fixture's reasons are short; a failed system step names its command, with every package left out of it.
	await history
		.locator(".detail")
		.first()
		.evaluate(
			(e) =>
				(e.textContent =
					"sudo -n mintupdate-cli upgrade -y --keep-configuration -i linux,linux-signed*,nvidia-graphics-drivers-*,curl,firefox,libgphoto2,libnfs,libsoup3,perl,python3.12,thunderbird,tzdata exited 1."),
		);
	expect(await history.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
});

test("a run that holds the same app twice shows both rows, and History stays on screen", async ({ page }) => {
	await load(page, "fixture");
	await page.getByTestId("tab-history").click();
	const rows = page.getByTestId("history").locator("li");
	// A count reads once, and History may not be drawn yet.
	await expect(rows.first()).toBeVisible();
	const before = await rows.count();

	// The second row lands in the same run as the first.
	await page.evaluate(() => {
		window.upkeepElsewhere?.("history");
		window.upkeepElsewhere?.("history");
	});
	await expect(rows).toHaveCount(before + 2);
});
