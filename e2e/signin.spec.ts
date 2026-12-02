import { expect, test } from "./helpers";

const PAGES: Array<[string, string, string]> = [
	[
		"no-link",
		"Sign in to Upkeep",
		"Open the sign-in link from Upkeep's Settings, under Browser access, on the PC where Upkeep runs. The link signs this browser in.",
	],
	[
		"wrong-link",
		"Sign in to Upkeep",
		"This link is not the current one. Someone pressed New link, or browser access was turned off and on again. Copy the link Settings shows now.",
	],
	[
		"wait",
		"Sign in to Upkeep",
		"Too many wrong links in a row. Upkeep takes no sign-ins for 10 minutes. Browsers already signed in keep working.",
	],
	[
		"signed-out",
		"Sign in to Upkeep",
		"This browser was signed out: a new sign-in link was made, or browser access was turned off. Open the current link from Upkeep's Settings.",
	],
	[
		"unknown-address",
		"Sign in to Upkeep",
		"Upkeep does not accept sign-ins at this address. Use the link from Settings, or add this address in Settings, Browser access, Address through a proxy.",
	],
	[
		"lost",
		"Upkeep is not answering",
		"Upkeep may have quit or restarted, or the PC may be asleep. This page tries again every few seconds and opens Upkeep when it answers.",
	],
];

for (const [reason, title, text] of PAGES) {
	test(`the sign-in page for ${reason} says what to do, and shows nothing of the window`, async ({ page }) => {
		await page.goto(`/?signin=${reason}`);
		await expect(page.getByTestId("signin")).toHaveAttribute("data-reason", reason);
		await expect(page.getByTestId("signin-title")).toHaveText(title);
		await expect(page.getByTestId(`signin-${reason}`)).toHaveText(text);
		await expect(page.getByTestId("header")).toHaveCount(0);
	});
}

test("the sign-in page takes focus on its heading, which carries the page's sentence", async ({ page }) => {
	await page.goto("/?signin=lost");
	const title = page.getByTestId("signin-title");
	await expect(title).toBeFocused();
	await expect(title).toHaveAccessibleName("Upkeep is not answering");
	await expect(title).toHaveAccessibleDescription(
		"Upkeep may have quit or restarted, or the PC may be asleep. This page tries again every few seconds and opens Upkeep when it answers.",
	);
});
