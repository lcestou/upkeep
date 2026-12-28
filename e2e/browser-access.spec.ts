import type { Page } from "playwright/test";
import { expect, load, test } from "./helpers";

/** Settings, with browser access turned on. */
async function turnOn(page: Page, query = "fixture") {
	await load(page, query);
	await page.getByTestId("tab-settings").click();
	await page.getByTestId("setting-browser").check();
}

test("browser access starts off, says what it lets a browser do, and shows nothing else until on", async ({ page }) => {
	await load(page);
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("settings-group-browser")).toHaveText("Browser access");
	await expect(page.getByTestId("setting-browser-label")).toHaveText("Open Upkeep in a browser");
	await expect(page.getByTestId("setting-browser-hint")).toHaveText(
		"Use Upkeep from a web browser on this PC or another device. Turn on to get a sign-in link.",
	);
	await expect(page.getByTestId("setting-browser-more-text")).toHaveText(
		"A browser signed in this way shows this window and does its update work, installs, restarts and administrator steps included.",
	);
	await expect(page.getByTestId("setting-browser")).not.toBeChecked();
	await expect(page.getByTestId("setting-browser-port")).toHaveCount(0);
	await expect(page.getByTestId("browser-link")).toHaveCount(0);
});

test("on, Settings shows the link masked, copies it whole, and New link replaces it", async ({ page }) => {
	await turnOn(page);
	await expect(page.getByTestId("browser-listen-label")).toHaveText("Reachable from");
	await expect(page.getByTestId("setting-browser-listen-local")).toHaveText("This PC only");
	await expect(page.getByTestId("setting-browser-listen-local")).toHaveAttribute("aria-checked", "true");
	await expect(page.getByTestId("setting-browser-port-label")).toHaveText("Port");
	await expect(page.getByTestId("setting-browser-port")).toHaveValue("8753");
	await expect(page.getByTestId("browser-link-label")).toHaveText("Sign-in link");
	await expect(page.getByTestId("browser-link")).toHaveText("http://127.0.0.1:8753/?token=••••••••");
	await expect(page.getByTestId("browser-browsers")).toHaveText("Browsers connected now: 0");
	await expect(page.getByTestId("browser-link-copy")).toHaveText("Copy link");
	await page.getByTestId("browser-link-copy").click();
	await expect(page.getByTestId("browser-link-copied")).toHaveText("Copied");
	const copied = () => page.evaluate(() => globalThis.upkeepCopied);
	expect(await copied()).toBe("http://127.0.0.1:8753/?token=FIXTURE0TOKEN0FOR0SPECS0ONLY0000000000000");
	await expect(page.getByTestId("browser-link-new")).toHaveText("New link");
	await expect(page.getByTestId("browser-link-new-help")).toHaveText(
		"Makes a new sign-in link and signs out every browser, yours included; this window stays. Press it when the link may have leaked, such as in a chat or on a lost phone, then open the new link on each device you still want.",
	);
	await page.getByTestId("browser-link-new").click();
	await expect(page.getByTestId("browser-link-copied")).toHaveCount(0);
	await page.getByTestId("browser-link-copy").click();
	await expect(page.getByTestId("browser-link-copied")).toBeVisible();
	expect(await copied()).toBe("http://127.0.0.1:8753/?token=FIXTURE1TOKEN1FOR1SPECS1ONLY1111111111111");
});

test("the network choice warns about plain http and links through the PC's address", async ({ page }) => {
	await turnOn(page);
	await expect(page.getByTestId("browser-network-warn")).toHaveCount(0);
	await page.getByTestId("setting-browser-listen-network").click();
	await expect(page.getByTestId("setting-browser-listen-network")).toHaveText("Devices on my network");
	await expect(page.getByTestId("browser-network-warn")).toHaveText(
		"Devices on your network connect over plain http, so anyone else on that network can read what passes, the sign-in link included. Use it on a network you trust, or reach Upkeep through a proxy with https.",
	);
	await expect(page.getByTestId("browser-link")).toHaveText("http://192.168.1.20:8753/?token=••••••••");
});

test("a port or address that does not read as one says so; a good address becomes the link", async ({ page }) => {
	await turnOn(page);
	await page.getByTestId("setting-browser-port").fill("80");
	await page.getByTestId("setting-browser-port").blur();
	await expect(page.getByTestId("browser-port-problem")).toHaveText("Pick a port from 1024 to 65535.");
	await expect(page.getByTestId("setting-browser-address-label")).toHaveText("Address through a proxy (optional)");
	await expect(page.getByTestId("browser-address-help")).toHaveText(
		"Only needed when a proxy serves Upkeep at its own address.",
	);
	await expect(page.getByTestId("browser-address-more-text")).toHaveText(
		"The address a reverse proxy, or a name on your network, serves Upkeep at. Upkeep then accepts sign-ins from it. The proxy has to pass WebSockets through, and a proxy on another machine needs Devices on my network.",
	);
	await page.getByTestId("setting-browser-address").fill("ftp://x");
	await page.getByTestId("setting-browser-address").blur();
	await expect(page.getByTestId("browser-address-problem")).toHaveText(
		"Give a whole address with no path, like https://upkeep.example.com.",
	);
	await page.getByTestId("setting-browser-address").fill("https://upkeep.example.com");
	await page.getByTestId("setting-browser-address").blur();
	await expect(page.getByTestId("browser-address-problem")).toHaveCount(0);
	await expect(page.getByTestId("browser-link")).toHaveText("https://upkeep.example.com/?token=••••••••");
});

for (const [port, id, text] of [
	["taken", "browser-status-taken", "Port 8753 is in use by another program. Pick another port."],
	["failed", "browser-status-failed", "Browser access could not start: EACCES"],
	["starting", "browser-status-starting", "Starting…"],
] as const) {
	test(`a server that is ${port} says so under the port`, async ({ page }) => {
		await turnOn(page, `fixture&browserport=${port}`);
		await expect(page.getByTestId(id)).toHaveText(text);
	});
}

test("in a browser, the window-only parts are gone and each says where it is", async ({ page }) => {
	await load(page, "fixture&browser=on&self=available&system=show");
	await expect(page.getByTestId("self-elsewhere")).toHaveText("Update Upkeep from its window on the PC.");
	await expect(page.getByTestId("self-update")).toHaveCount(0);
	await expect(page.getByTestId("window-buttons")).toHaveCount(0);
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("settings-group-window")).toHaveCount(0);
	await expect(page.getByTestId("browser-elsewhere")).toHaveText("Change browser access in Upkeep's window on the PC.");
	await expect(page.getByTestId("general-elsewhere")).toHaveText(
		"Start at login and the upkeep command are set in Upkeep's window on the PC.",
	);
	await expect(page.getByTestId("system-install-elsewhere")).toHaveText(
		"Installing system updates from Upkeep is turned on or off in its window on the PC.",
	);
	await expect(page.getByTestId("setup-note-browser")).toHaveText(
		"Opening the app list, Export and Import work only in Upkeep's window on the PC.",
	);
	await expect(page.getByTestId("uninstall-elsewhere")).toHaveText("Uninstall Upkeep from its window on the PC.");

	for (const id of [
		"setting-browser",
		"setting-login",
		"setting-command",
		"setting-self-auto",
		"setting-system-install",
		"export-setup",
		"import-setup",
		"open-manifest",
		"uninstall",
	]) {
		await expect(page.getByTestId(id)).toHaveCount(0);
	}

	await expect(page.getByTestId("setting-language-label")).toBeVisible();
});

test("in a browser, adding an app is the window's: no Add app and no add pane, a line instead", async ({ page }) => {
	await load(page, "fixture&browser=on");
	await expect(page.getByTestId("add-app")).toHaveCount(0);
	await expect(page.getByTestId("add-elsewhere")).toHaveText("Add apps in Upkeep's window on the PC.");
	await page.getByTestId("app-list").focus();
	await page.keyboard.press("a");
	await expect(page.getByTestId("add-pick")).toHaveCount(0);
	await expect(page.getByTestId("add-scan")).toHaveCount(0);
	await page.getByTestId("log-toggle").click();
	await expect(page.getByTestId("open-log")).toHaveCount(0);
});

test("a browser tab that loads again, after a restart or the phone's sleep, keeps what was unticked in it", async ({
	page,
}) => {
	await load(page, "fixture&browser=on");
	await page.getByTestId("tick-fd").click();
	await expect(page.getByTestId("install")).toHaveText("Install 3 updates");
	await page.reload();
	await expect(page.getByTestId("install")).toHaveText("Install 3 updates");
	await expect(page.getByTestId("tick-fd")).not.toBeChecked();
	// Ticked again, and another load keeps that too.
	await page.getByTestId("tick-fd").click();
	await page.reload();
	await expect(page.getByTestId("install")).toHaveText("Install 4 updates");
});

test("in a browser, an AppImage's menu entry shows its state and is changed in the window", async ({ page }) => {
	await load(page, "fixture&browser=on");
	await page.getByTestId("open-cursor").click();
	await expect(page.getByTestId("menu-cursor")).toBeDisabled();
	await expect(page.getByTestId("menu-cursor")).toHaveAttribute("title", "Change this in Upkeep's window on the PC.");
});

test("in the window, the same parts are all there", async ({ page }) => {
	await load(page, "fixture&speed=4");
	await expect(page.getByTestId("add-elsewhere")).toHaveCount(0);
	await page.getByTestId("add-app").click();
	await expect(page.getByTestId("add-pick")).toBeVisible();
	await page.getByTestId("log-toggle").click();
	await expect(page.getByTestId("open-log")).toBeVisible();
	await page.getByTestId("tab-settings").click();
	await expect(page.getByTestId("settings-group-window")).toBeVisible();
	await expect(page.getByTestId("browser-elsewhere")).toHaveCount(0);
});

test("the QR code of the link shows only when asked, black on white, and hides with a new link", async ({ page }) => {
	await turnOn(page);
	await expect(page.getByTestId("browser-link-qr")).toHaveCount(0);
	await expect(page.getByTestId("browser-link-qr-show")).toHaveText("Show QR code");
	await page.getByTestId("browser-link-qr-show").click();
	await expect(page.getByTestId("browser-link-qr")).toHaveAttribute("aria-label", "QR code of the sign-in link");
	await expect(page.getByTestId("browser-link-qr")).toHaveAttribute("viewBox", "-4 -4 45 45");
	await expect(page.getByTestId("browser-link-qr-hint")).toHaveText(
		"Scan it with a phone's camera to open the link there. Anyone who sees it can sign in too.",
	);
	await expect(page.getByTestId("browser-link-qr-show")).toHaveText("Hide QR code");
	await page.getByTestId("browser-link-new").click();
	await expect(page.getByTestId("browser-link-qr")).toHaveCount(0);
});

test("a taken port offers Try again; a new link that cannot be saved says the old one still works", async ({
	page,
}) => {
	await turnOn(page, "fixture&browserport=taken&newlink=fail");
	await expect(page.getByTestId("browser-try-again")).toHaveText("Try again");
	await page.getByTestId("browser-try-again").click();
	await expect(page.getByTestId("browser-status-taken")).toBeVisible();
	await page.getByTestId("browser-link-new").click();
	await expect(page.getByTestId("browser-link-new-failed")).toHaveText(
		"The new link could not be saved, so the old one still works.",
	);
});

test("the QR code does not come back by itself after Off then On", async ({ page }) => {
	await turnOn(page);
	await page.getByTestId("browser-link-qr-show").click();
	await expect(page.getByTestId("browser-link-qr")).toBeVisible();
	await page.getByTestId("setting-browser").uncheck();
	await page.getByTestId("setting-browser").check();
	await expect(page.getByTestId("browser-link")).toBeVisible();
	await expect(page.getByTestId("browser-link-qr")).toHaveCount(0);
	await expect(page.getByTestId("browser-link-qr-show")).toHaveText("Show QR code");
});

for (const width of [760, 980, 1280]) {
	test(`in a browser ${width} px wide, where to add apps is clear of the column names`, async ({ page }) => {
		await page.setViewportSize({ width, height: 720 });
		await load(page, "fixture&browser=on");
		const note = await page.getByTestId("add-elsewhere").boundingBox();

		for (const head of await page.locator(".heads > [aria-hidden]:visible").all()) {
			const box = await head.boundingBox();

			const apart =
				!note || !box || box.y + box.height <= note.y || note.y + note.height <= box.y || box.x + box.width <= note.x;

			expect(apart, `over ${await head.textContent()}`).toBe(true);
		}
	});
}
