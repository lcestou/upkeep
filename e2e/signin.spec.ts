import { expect, test } from "./helpers";

const PAGES: Array<[string, string, string]> = [
	[
		"no-link",
		"Sign in to Upkeep",
		"Open the sign-in link from Upkeep's Settings, under Browser access, on the PC where Upkeep runs. The link signs this browser in.",
	],
	[
		"wrong-link",
		"This link no longer works",
		"Open Upkeep on the PC, go to Settings, Browser access, and copy the new link.",
	],
	[
		"wait",
		"Sign-ins are paused",
		"Too many wrong links in 10 minutes. Upkeep takes no sign-ins for 10 minutes. Browsers already signed in keep working.",
	],
	[
		"signed-out",
		"This browser was signed out",
		"A new sign-in link was made, or browser access was turned off. Open Upkeep on the PC, go to Settings, Browser access, and copy the new link.",
	],
	[
		"unknown-address",
		"This address is not set up",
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

test("only the not-answering page offers an action, Try now, which asks Upkeep again", async ({ page }) => {
	await page.goto("/?signin=wrong-link");
	await expect(page.getByTestId("signin-try")).toHaveCount(0);
	await page.goto("/?signin=lost");
	await expect(page.getByTestId("signin-try")).toHaveText("Try now");
	await Promise.all([page.waitForEvent("load"), page.getByTestId("signin-try").click()]);
	await expect(page.getByTestId("signin-title")).toHaveText("Upkeep is not answering");
});
