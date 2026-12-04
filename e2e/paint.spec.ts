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
		const where = "/lib/fit.ts";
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
		const where = "/lib/fit.ts";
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
