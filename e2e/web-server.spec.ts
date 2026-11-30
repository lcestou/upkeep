import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { expect, test } from "./helpers";

type Served = { port: number; link: string; lure: number; other: number };

let server: ChildProcess | null = null;
let served: Served = { port: 0, link: "", lure: 0, other: 0 };

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
	const child = spawn("bun", ["--preload", "./src/mainview/lib/runes-plugin.ts", "e2e/web-serve.ts"], {
		stdio: ["pipe", "pipe", "inherit"],
	});

	server = child;
	const out = child.stdout;

	if (!out) {
		throw new Error("no stdout from the harness");
	}

	const first = await new Promise<string>((resolve) => {
		createInterface({ input: out }).once("line", resolve);
	});

	served = JSON.parse(first);
});

test.afterAll(() => {
	server?.stdin?.end();
});

test("the link signs in, leaves the address bar without the token, and shows the list", async ({ page }) => {
	await page.goto(served.link);
	await page.getByTestId("install").waitFor();
	expect(new URL(page.url()).search).toBe("");
	expect(await page.evaluate(() => localStorage.getItem("upkeep-signin"))).toMatch(/^[A-Za-z0-9_-]{43}$/);
	await expect(page.getByTestId("window-buttons")).toHaveCount(0);

	// The tab's icon and a phone's home-screen icon are the app icon, served from the built view.
	for (const [rel, type] of [
		["icon", "image/svg+xml"],
		["apple-touch-icon", "image/png"],
	]) {
		const href = await page.locator(`link[rel="${rel}"]`).getAttribute("href");
		const answer = await page.request.get(new URL(href ?? "", page.url()).href);
		expect(answer.status(), rel).toBe(200);
		expect(answer.headers()["content-type"], rel).toContain(type);
	}
});

test("the link signs in when clicked on another site, as a chat app opens it", async ({ page }) => {
	await page.goto(`http://localhost:${served.lure}/`);
	await page.locator("#go").click();
	await page.getByTestId("install").waitFor();
	expect(new URL(page.url()).pathname).toBe("/");
});

test("a second browser sees the run the first one started", async ({ browser }) => {
	const context = await browser.newContext();
	const one = await context.newPage();
	await one.goto(served.link);
	await one.getByTestId("install").waitFor();
	const two = await context.newPage();
	await two.goto(`http://127.0.0.1:${served.port}/`);
	await two.getByTestId("install").waitFor();

	// Every sentence page two shows from now on, from the run page one starts.
	const said = await two.evaluateHandle(() => {
		const said: Array<string> = [];
		const h1 = document.querySelector('[data-testid="state-sentence"]');

		if (h1) {
			new MutationObserver(() => said.push(h1.textContent ?? "")).observe(h1, {
				subtree: true,
				childList: true,
				characterData: true,
			});
		}

		return said;
	});

	await one.getByTestId("check").click();
	await expect.poll(() => said.jsonValue()).toContainEqual(expect.stringMatching(/^Checking/));
	await context.close();
});

test("another service on the same host is sent no sign-in", async ({ page }) => {
	await page.goto(served.link);
	await page.getByTestId("install").waitFor();
	await page.goto(`http://127.0.0.1:${served.other}/`);
	const seen: Array<Record<string, string>> = await (await fetch(`http://127.0.0.1:${served.other}/seen`)).json();
	expect(seen.length).toBeGreaterThan(0);

	for (const headers of seen) {
		expect(headers.cookie).toBeUndefined();
		expect(headers["x-upkeep-signin"]).toBeUndefined();
	}
});

test("a wrong link shows the wrong-link page in a browser that never signed in", async ({ browser }) => {
	const context = await browser.newContext();
	const page = await context.newPage();
	await page.goto(`http://127.0.0.1:${served.port}/?token=${"A".repeat(43)}`);
	await expect(page.getByTestId("signin-wrong-link")).toBeVisible();
	expect(new URL(page.url()).hash).toBe("");
	await context.close();
});
