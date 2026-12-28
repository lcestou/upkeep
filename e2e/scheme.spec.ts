import type { Page } from "playwright/test";
import { expect, load, test } from "./helpers";

// The system webview can report a light scheme on a dark desktop; the window must stay dark regardless.
test.use({ colorScheme: "light" });

test("a light system scheme still renders the dark window", async ({ page }) => {
	await load(page);
	expect(await page.evaluate(() => matchMedia("(prefers-color-scheme: light)").matches)).toBe(true);

	// The engine may report oklch(); paint each colour on a canvas to read it back as sRGB.
	const lum = (el: string) =>
		page.evaluate((selector) => {
			const node = document.querySelector(selector);

			if (!node) {
				return -1;
			}

			const css = selector === "body" ? getComputedStyle(node).backgroundColor : getComputedStyle(node).color;
			const ctx = document.createElement("canvas").getContext("2d");

			if (!ctx) {
				return -1;
			}

			ctx.fillStyle = css;
			ctx.fillRect(0, 0, 1, 1);
			const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;

			return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
		}, el);

	expect(await lum("body")).toBeLessThan(0.15);
	expect(await lum('[data-testid="state-sentence"]')).toBeGreaterThan(0.85);
	expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("dark");
});

/** The share of an element's pixels that are light, measured on a picture: a computed style does not show forced colours. */
async function light(page: Page, id: string) {
	const shot = (await page.getByTestId(id).screenshot()).toString("base64");

	return page.evaluate(async (data) => {
		const image = new Image();
		image.src = `data:image/png;base64,${data}`;
		await image.decode();
		const canvas = document.createElement("canvas");
		canvas.width = image.width;
		canvas.height = image.height;
		const draw = canvas.getContext("2d");
		draw?.drawImage(image, 0, 0);
		const all = draw?.getImageData(0, 0, image.width, image.height).data ?? new Uint8ClampedArray();
		let lit = 0;

		for (let i = 0; i < all.length; i += 4) {
			lit += Math.max(all[i] ?? 0, all[i + 1] ?? 0, all[i + 2] ?? 0) > 100 ? 1 : 0;
		}

		return lit / (all.length / 4);
	}, shot);
}

test("in a dark contrast theme a ticked box and the open tab stand out from the others", async ({
	page,
	browserName,
}) => {
	test.skip(browserName === "webkit", "WebKit has no contrast themes");
	await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
	await load(page);
	await page.getByTestId("tick-fd").uncheck();
	await page.mouse.move(0, 0);
	expect(Math.abs((await light(page, "tick-cursor")) - (await light(page, "tick-fd")))).toBeGreaterThan(0.1);
	expect(Math.abs((await light(page, "tab-updates")) - (await light(page, "tab-history")))).toBeGreaterThan(0.3);
});
