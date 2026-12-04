import type { fitLine, fitWords } from "../src/mainview/lib/fit";
import { expect, load, sentence, test } from "./helpers";

declare global {
	/** How many times a spec saw a list line's box read. */
	var upkeepItemReads: number | undefined;
}

/**
 * How much layout work the list does while apps change in place. These read the work itself (layout reads per row),
 * not what is shown: the other specs hold what is shown.
 */

test("a check that moves no row leaves the list's rows unmeasured", async ({ page }) => {
	await load(page);
	await page.evaluate(() => {
		const read = Element.prototype.getBoundingClientRect;
		globalThis.upkeepItemReads = 0;
		Element.prototype.getBoundingClientRect = function (this: Element) {
			if (this.classList.contains("item")) {
				globalThis.upkeepItemReads = (globalThis.upkeepItemReads ?? 0) + 1;
			}

			return read.call(this);
		};
	});
	const rows = await page.locator("[data-row]").count();
	await page.getByTestId("check").click();
	await expect(sentence(page)).toHaveText(/^Checking/);
	await expect(sentence(page)).not.toHaveText(/^Checking/, { timeout: 10_000 });
	// Every app sends an event or two; were the list rebuilt each time, flip would measure every row at each one.
	expect(rows).toBeGreaterThan(5);
	expect(await page.evaluate(() => globalThis.upkeepItemReads)).toBe(0);
});

/** lib/fit.ts as the dev server serves it, for a spec to run on nodes of its own. */
type Fit = { fitWords: typeof fitWords; fitLine: typeof fitLine };

test("a command cut to fit keeps the most whole words that fit, at every width", async ({ page }) => {
	await load(page);

	const misses = await page.evaluate(async () => {
		// The page's own server serves the source; a URL keeps the dead-code check from resolving it as a file path.
		const where = new URL("/lib/fit.ts", location.href).href;
		const { fitWords }: Fit = await import(/* @vite-ignore */ where);
		const text = "sudo apt-get install --only-upgrade some-package another-one and more words";
		const words = text.split(" ");
		const node = document.createElement("span");
		node.style.cssText = "display:block;white-space:nowrap;overflow:hidden;font:13px monospace";
		document.body.append(node);
		const out: Array<string> = [];

		for (let width = 20; width <= 700; width += 7) {
			node.style.width = `${width}px`;
			// Word by word, as the old fit did: the most words whose cut fits.
			let want = `${words[0]}…`;

			for (let n = words.length - 1; n > 0; n--) {
				node.textContent = `${words.slice(0, n).join(" ")}…`;

				if (node.scrollWidth <= node.clientWidth) {
					want = node.textContent;
					break;
				}
			}

			node.textContent = text;

			if (node.scrollWidth <= node.clientWidth) {
				want = text;
			}

			const off = fitWords(text)(node);
			const got = node.textContent;

			if (typeof off === "function") {
				off();
			}

			if (got !== want) {
				out.push(`${width}: ${got} != ${want}`);
			}
		}

		node.remove();

		return out;
	});

	expect(misses).toEqual([]);
});

test("a name line re-fits when its words change in place, and many lines fit in one go", async ({ page }) => {
	await load(page);

	const classes = await page.evaluate(async () => {
		// The page's own server serves the source; a URL keeps the dead-code check from resolving it as a file path.
		const where = new URL("/lib/fit.ts", location.href).href;
		const { fitLine }: Fit = await import(/* @vite-ignore */ where);

		const make = () => {
			const line = document.createElement("span");
			line.style.cssText = "display:block;width:120px;white-space:nowrap;overflow:hidden;font:13px sans-serif";
			const name = document.createElement("span");
			name.textContent = "short";
			line.append(name);
			document.body.append(line);
			fitLine(line);

			return { line, name };
		};

		const rows = [make(), make()];

		const frame = () =>
			new Promise((r) => {
				requestAnimationFrame(() => requestAnimationFrame(r));
			});

		await frame();
		const before = rows.map((r) => r.line.className);
		const first = rows[0]?.name.firstChild;

		if (first) {
			// A language switch rewrites a text node in place: the line's box keeps its size.
			first.nodeValue = "a name far too long for the line it sits in";
		}

		await frame();
		const after = rows.map((r) => r.line.className);

		return { before, after };
	});

	expect(classes.before).toEqual(["", ""]);
	expect(classes.after).toEqual(["no-repo compact", ""]);
});

test("a row the list's bottom edge cuts is covered, measured once a frame however fast the list scrolls", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1200, height: 560 });
	await load(page);

	const seen = await page.evaluate(async () => {
		const list = document.querySelector<HTMLElement>('[data-testid="app-list"]');
		const wrap = list?.parentElement;

		if (!list || !wrap) {
			return null;
		}

		const frame = () =>
			new Promise((r) => {
				requestAnimationFrame(() => requestAnimationFrame(r));
			});

		await frame();
		const read = Element.prototype.getBoundingClientRect;
		let reads = 0;

		Element.prototype.getBoundingClientRect = function (this: Element) {
			reads += 1;

			return read.call(this);
		};

		// Ten scroll events in one frame, each stopping part way through a row.
		for (let i = 1; i <= 10; i++) {
			list.scrollTop = i * 13;
			list.dispatchEvent(new Event("scroll"));
		}

		await frame();
		Element.prototype.getBoundingClientRect = read;
		const bottom = list.getBoundingClientRect().bottom;
		let want = 0;

		for (const row of list.querySelectorAll(".row, .ghead")) {
			const r = row.getBoundingClientRect();

			if (r.top < bottom && r.bottom > bottom + 0.5) {
				want = Math.round(bottom - r.top);
			}
		}

		return {
			reads,
			rows: list.querySelectorAll(".row, .ghead").length,
			cut: wrap.style.getPropertyValue("--cut"),
			want,
		};
	});

	expect(seen).not.toBeNull();
	expect(seen?.want).toBeGreaterThan(0);
	expect(seen?.cut).toBe(`${seen?.want}px`);
	// One pass reads the list and at most every row once; ten passes would read ten times that.
	expect(seen?.reads).toBeLessThanOrEqual((seen?.rows ?? 0) + 1);
});

test("a pane whose content keeps growing reads its height once a frame, and still marks the hidden end", async ({
	page,
}) => {
	await load(page);
	await page.getByTestId("open-fd").click();
	await expect(page.getByTestId("inspector")).toBeVisible();

	const seen = await page.evaluate(async () => {
		const scroll = document.querySelector<HTMLElement>('[data-testid="inspector"] .scroll');

		if (!scroll) {
			return null;
		}

		const own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight");
		let reads = 0;

		Object.defineProperty(Element.prototype, "scrollHeight", {
			configurable: true,
			get(this: Element) {
				if (this === scroll) {
					reads += 1;
				}

				const height: unknown = own?.get?.call(this);

				return typeof height === "number" ? height : 0;
			},
		});

		const added: Array<HTMLElement> = [];

		// Fifty lines, each in a task of its own, as a log pours into the pane.
		for (let i = 0; i < 50; i++) {
			const line = document.createElement("p");
			line.textContent = `line ${i}`;
			line.style.height = "40px";
			scroll.append(line);
			added.push(line);

			await new Promise((r) => {
				setTimeout(r, 0);
			});
		}

		await new Promise((r) => {
			requestAnimationFrame(() => requestAnimationFrame(r));
		});

		if (own) {
			Object.defineProperty(Element.prototype, "scrollHeight", own);
		}

		const more = scroll.hasAttribute("data-more-bottom");

		for (const line of added) {
			line.remove();
		}

		return { reads, more };
	});

	expect(seen?.more).toBe(true);
	expect(seen?.reads).toBeLessThan(30);
});

test("the checking dots and version skeletons change a few times a cycle, not every frame", async ({ page }) => {
	await load(page, "fixture=checking", { wait: "sentence" });
	const dot = page.locator(".glyph.pulse").first();
	const skeleton = page.locator(".skeleton").first();
	await expect(dot).toBeVisible();
	await expect(skeleton).toBeVisible();
	expect(await dot.evaluate((el) => getComputedStyle(el).animationTimingFunction)).toBe("steps(4)");
	expect(await skeleton.evaluate((el) => getComputedStyle(el).animationTimingFunction)).toBe("steps(6)");

	// The dot over one whole cycle, sampled every frame: eight looks at most (the low point 0.85 among them).
	const looks = await dot.evaluate(async (el) => {
		const seen = new Set<string>();
		const end = performance.now() + 1300;

		while (performance.now() < end) {
			seen.add(getComputedStyle(el).opacity);

			await new Promise((r) => {
				requestAnimationFrame(r);
			});
		}

		return [...seen];
	});

	expect(looks.length).toBeLessThanOrEqual(8);
	expect(looks).toContain("0.85");
});
