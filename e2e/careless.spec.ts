import type { Page } from "playwright/test";
import { LANGUAGES } from "../src/shared/languages";
import { expect, load, sentence, test } from "./helpers";

// A person who is quick, careless or interrupted: double presses, Escape at every question, focus after each close.

/**
 * Clicks the same spot twice, the second time as soon as `next` has taken the button's place. The second click carries
 * the time a hand would have made it, 150 ms after the first, however long a busy machine took to draw `next`.
 * detail 0 is a click from Enter.
 */
async function doubleClick(page: Page, id: string, next: string, detail = 1) {
	await page.evaluate(
		async ([first, second, count]) => {
			const find = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
			const box = find(first)?.getBoundingClientRect();

			if (!box) {
				throw new Error(`${first} is not on screen`);
			}

			const clientX = box.x + box.width / 2;
			const clientY = box.y + box.height / 2;

			const made = performance.now();

			const press = (timeStamp: number) => {
				const click = new MouseEvent("click", { bubbles: true, cancelable: true, detail: count, clientX, clientY });
				Object.defineProperty(click, "timeStamp", { value: timeStamp });
				document.elementFromPoint(clientX, clientY)?.dispatchEvent(click);
			};

			press(made);

			while (!find(second)) {
				await new Promise(requestAnimationFrame);
			}

			press(made + 150);
		},
		[id, next, detail] as const,
	);
	await page.waitForTimeout(300);
}

/** How many pixels the list's content runs past its side. */
const sideways = (page: Page) => page.getByTestId("app-list").evaluate((el) => el.scrollWidth - el.clientWidth);

/** Focuses a button and presses Enter on it. */
async function enter(page: Page, id: string) {
	await page.getByTestId(id).focus();
	await page.keyboard.press("Enter");
}

test("a double click on Install does not stop the run, and one on Done does not start another", async ({ page }) => {
	await load(page, "fixture&speed=2");
	await doubleClick(page, "install", "stop");
	await expect(page.getByTestId("stop")).toHaveText("Stop after this one");
	await expect(page.getByTestId("stop-now")).toHaveCount(0);
	await page.waitForTimeout(400);
	await page.getByTestId("stop").click();
	await expect(sentence(page)).toHaveText(/not started/, { timeout: 20_000 });
	await page.waitForTimeout(400);
	await doubleClick(page, "done", "install");
	// How many are left depends on how far the run got before a busy machine pressed Stop.
	await expect(sentence(page)).toHaveText(/^[1-3] updates? ready$/);
	await expect(page.getByTestId("stop")).toHaveCount(0);
});

test("Enter pressed twice on Install starts the run and leaves it going", async ({ page }) => {
	await load(page, "fixture&speed=2");
	await doubleClick(page, "install", "stop", 0);
	await expect(page.getByTestId("stop")).toHaveText("Stop after this one");
});

test("Enter held down on Install starts the run and leaves it going", async ({ page }) => {
	await load(page, "fixture&speed=2");
	await page.getByTestId("install").focus();
	await page.keyboard.down("Enter");
	await expect(page.getByTestId("stop")).toBeFocused();
	// Past the double-click time, so only the key's own repeat is left to stop it.
	await page.waitForTimeout(500);
	await page.keyboard.down("Enter");
	await page.waitForTimeout(300);
	await page.keyboard.up("Enter");
	await expect(page.getByTestId("stop")).toHaveText("Stop after this one");
});

test("a quick press on Stop, away from where Install was pressed, counts", async ({ page }) => {
	await load(page, "fixture&speed=2");
	await page.getByTestId("install").click({ position: { x: 8, y: 8 } });
	await page.getByTestId("stop").click({ position: { x: 60, y: 8 } });
	await expect(page.getByTestId("stop-now")).toBeVisible();
});

test("the restart questions: Escape is Not now, the pane stays, and focus goes back to the button", async ({
	page,
}) => {
	await load(page, "fixture&speed=6");
	await page.getByTestId("install").click();
	await expect(sentence(page)).toHaveText(/updated/, { timeout: 20_000 });
	await enter(page, "restart-run");
	await expect(page.getByTestId("restart-all-cancel")).toBeFocused();
	await page.waitForTimeout(450);
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("restart-run")).toBeFocused();
	await page.waitForTimeout(450);
	await enter(page, "done");
	await enter(page, "restart-all");
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("restart-all")).toBeFocused();
	await page.getByTestId("open-zen").click();
	await enter(page, "restart-now-zen");
	await expect(page.getByTestId("restart-cancel")).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("restart-ask")).toHaveCount(0);
	await expect(page.getByTestId("restart-now-zen")).toBeFocused();
	await expect(page.getByTestId("detail-zen")).toBeVisible();
});

test("the system commands: Escape is Not now, and focus goes back to Install", async ({ page }) => {
	await load(page, "fixture&system=install");
	await page.getByTestId("group-system-toggle").click();
	await page.locator('[data-testid^="sys-tick-"]').first().click();
	await enter(page, "install");
	await expect(page.getByTestId("system-cancel")).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("system-confirm-sheet")).toHaveCount(0);
	await expect(page.getByTestId("install")).toBeFocused();
});

test("Settings' questions open on the safe answer, and Escape gives it", async ({ page }) => {
	await load(page, "fixture=built", { wait: "sentence" });
	await page.getByTestId("tab-settings").click();
	await enter(page, "uninstall");
	await expect(page.getByTestId("uninstall-cancel")).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("uninstall-ask")).toHaveCount(0);
	await expect(page.getByTestId("uninstall")).toBeFocused();
	await enter(page, "import-setup");
	await expect(page.getByTestId("import-cancel")).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("import-auto-off")).toHaveCount(0);
	await expect(page.getByTestId("import-setup")).toBeFocused();
	await page.getByTestId("token-input").fill(`ghp_${"a".repeat(36)}`);
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("token-remove")).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("token-input")).toBeFocused();
});

test("Escape in Settings leaves the pane open on Updates", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-fd").click();
	await page.getByTestId("tab-settings").click();
	await page.getByTestId("token-input").focus();
	await page.keyboard.press("Escape");
	await page.getByTestId("tab-updates").click();
	await expect(page.getByTestId("detail-fd")).toBeVisible();
});

test("Cleanup's review and History's plan give focus back when they close", async ({ page }) => {
	await load(page, "fixture&cleanup=on&speed=6");
	await page.getByTestId("tab-cleanup").click();
	await expect(page.getByTestId("cleanup-measured")).toHaveText(/^Measured /);
	await enter(page, "cleanup-review");
	await expect(page.getByTestId("cleanup-back")).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("cleanup-sheet")).toHaveCount(0);
	await expect(page.getByTestId("cleanup-review")).toBeFocused();
	await page.getByTestId("tab-history").click();
	const open = page.getByTestId("history-go-back").last();
	await open.focus();
	await page.keyboard.press("Enter");
	await enter(page, "go-back-cancel");
	await expect(open).toBeFocused();
});

test("the pane's buttons that leave when pressed keep focus in the pane", async ({ page }) => {
	await load(page);
	await page.getByTestId("open-fzf").click();
	await enter(page, "watch-fine-fzf");
	await expect(page.getByTestId("inspector-close")).toBeFocused();
	await page.getByTestId("open-fd").click();
	await page.getByTestId("pause-fd").focus();
	await page.getByTestId("pause-fd").selectOption({ index: 1 });
	await expect(page.getByTestId("resume-fd")).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("pause-fd")).toBeFocused();
});

test("a refused removal says why and gives focus back", async ({ page }) => {
	await load(page);
	await page.evaluate(() => {
		if (globalThis.upkeepAsTab) {
			globalThis.upkeepAsTab.removeApp = () => ({ ok: false, detail: "Nothing to install." });
		}
	});
	await page.getByTestId("open-fd").click();
	await enter(page, "remove-app");
	await enter(page, "remove-confirm");
	await expect(page.getByTestId("refusal")).toHaveText("Nothing to install.");
	await expect(page.getByTestId("remove-app")).toBeFocused();
});

test("the filter field stays while it filters, though everything is up to date", async ({ page }) => {
	await load(page, "fixture&speed=6");
	await page.evaluate(async () => {
		const tab = globalThis.upkeepAsTab;
		const snap = await tab?.snapshot({});

		// Leaves fd as the one app with something to do.
		const others = (snap?.apps ?? []).filter((a) => a.key !== "fd" && (a.status !== "fresh" || a.watch));
		await Promise.all(others.map((a) => tab?.removeApp({ key: a.key })));
	});
	await page.getByTestId("filter").fill("f");
	await page.getByTestId("install").click();
	await expect(sentence(page)).toHaveText("1 updated", { timeout: 15_000 });
	await page.waitForTimeout(450);
	await page.getByTestId("done").click();
	await expect(page.getByTestId("filter")).toHaveValue("f");
	await page.getByTestId("filter").focus();
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("filter")).toBeFocused();
	// Tab goes on to Add app in the same row, which keeps the focus it was given.
	await page.keyboard.press("Tab");
	await expect(page.getByTestId("add-app")).toBeFocused();
	await page.waitForTimeout(450);
	await expect(page.getByTestId("add-app")).toBeFocused();
	await page.getByTestId("group-fresh-toggle").click();
	await expect(page.getByTestId("all-fresh")).toBeVisible();
	// The click that left the field landed on the group it was aimed at.
	await expect(page.getByTestId("group-fresh-toggle")).toHaveAttribute("aria-expanded", "true");
});

test("a long word in the filter wraps inside the list", async ({ page }) => {
	await load(page);
	await page.getByTestId("filter").fill("unbroken".repeat(30));
	await expect(page.getByTestId("no-match")).toBeVisible();
	expect(await sideways(page)).toBe(0);
});

/** Drops text on the window, as a file manager or another window does. */
const drop = (page: Page, text: string) =>
	page.evaluate((t) => {
		const data = new DataTransfer();
		data.setData("text/plain", t);
		globalThis.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
	}, text);

test("Add app: a drop during a Find wins, another file is asked for the app shown", async ({ page }) => {
	await load(page);
	await page.getByTestId("add-app").click();
	await page.getByTestId("add-input").fill("BurntSushi/ripgrep");
	await page.keyboard.press("Enter");
	await drop(page, "https://github.com/charmbracelet/glow");
	await expect(page.getByTestId("suggestion-glow")).toBeVisible();
	// Ripgrep's slower answer comes in meanwhile.
	await page.waitForTimeout(1800);
	await expect(page.getByTestId("suggestion-glow")).toBeVisible();
	await page.getByTestId("add-input").fill("BurntSushi/ripgrep");
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("suggestion-ripgrep")).toBeVisible();
	await page.getByTestId("add-input").fill("some/thing-else");
	await page.getByTestId("sug-asset").selectOption({ index: 1 });
	await page.waitForTimeout(1800);
	await expect(page.getByTestId("suggestion-ripgrep")).toBeVisible();
});

test("a dropped file with a stray % in its name is read as written", async ({ page }) => {
	await load(page);
	await drop(page, "file:///tmp/100%.AppImage");
	await expect(page.getByTestId("add-input")).toHaveValue("/tmp/100%.AppImage");
});

test("Upkeep's own ready row fits a phone in every language", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 720 });
	await load(page, "fixture&self=ready");
	await expect(page.getByTestId("self-restart")).toBeVisible();

	for (const { code } of LANGUAGES) {
		await page.evaluate((language) => globalThis.upkeepAsTab?.setSettings({ language }), code);
		await expect(page.locator("html")).toHaveAttribute("lang", code);
		await expect.poll(() => sideways(page), { message: code }).toBe(0);
	}
});

test("a very long version stays inside the list on a phone", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 720 });
	// The window's first look at the list already carries the long version.
	await page.addInitScript(() => {
		let handlers: typeof globalThis.upkeepAsTab;
		Object.defineProperty(globalThis, "upkeepAsTab", {
			get: () => handlers,
			set: (made: NonNullable<typeof globalThis.upkeepAsTab>) => {
				const { snapshot } = made;
				made.snapshot = async (p) => {
					const snap = await snapshot(p);

					for (const a of snap.apps.filter((app) => app.latest)) {
						a.latest = `2026.12.22-nightly+${"0123456789abcdef".repeat(4)}`;
					}

					return snap;
				};

				handlers = made;
			},
		});
	});
	await load(page);
	expect(await sideways(page)).toBe(0);
});
