import { expect, test } from "bun:test";
import { parseCatalog } from "../../../scripts/i18n/po";
import { LANGUAGES } from "../../shared/languages";

/** A catalog's entries, read from src/mainview/locales. */
const catalog = async (code: string) =>
	parseCatalog(await Bun.file(new URL(`../locales/${code}.po`, import.meta.url)).text());

/** What a translation must keep: the placeholders, in any order. */
const marks = (s: string) => [...s.matchAll(/\{\d+\}/g)].map((m) => m[0]).toSorted();

/**
 * English words a language writes the same, so a translation equal to the English is right there: names, codes and
 * words the language borrows. Anything else equal to its English was left untranslated (pewtron's test).
 */
const SAME_IN: Record<string, ReadonlyArray<string>> = {
	zh: ["Snap", "Cinnamon", "Timeshift", "Snapper", "Root"],
	es: [
		"Snap",
		"Cinnamon",
		"Timeshift",
		"Snapper",
		"Plugins",
		"App",
		"Root",
		"Auto",
		"Extras",
		"Kernel",
		"General",
		"Firmware",
	],
	pt: [
		"Snap",
		"Cinnamon",
		"Timeshift",
		"Snapper",
		"Plugins",
		"App",
		"Status",
		"Root",
		"Auto",
		"Extras",
		"Kernel",
		"Driver",
		"Firmware",
	],
	de: [
		"Port",
		"Snap",
		"Cinnamon",
		"Timeshift",
		"Snapper",
		"Firmware",
		"Name",
		"Plugins",
		"App",
		"Version",
		"Status",
		"Root",
		"Auto",
		"Version {0}",
		"System",
		"Extras",
		"Kernel",
	],
	fr: [
		"Port",
		"Snap",
		"Cinnamon",
		"Timeshift",
		"Snapper",
		"Plugins",
		"Version",
		"Root",
		"Auto",
		"Source",
		"Version {0}",
		"Extras",
	],
	it: ["Snap", "Cinnamon", "Timeshift", "Snapper", "Download", "App", "Root", "Auto", "Kernel", "Driver", "Firmware"],
	pl: ["Snap", "Cinnamon", "Timeshift", "Snapper", "Root", "Auto", "System", "Port", "Model"],
	ru: ["Snap", "Cinnamon", "Timeshift", "Snapper", "Root"],
	ja: ["Snap", "Cinnamon", "Timeshift", "Snapper", "Root"],
};

/** Strings that hold no word to translate: a number and a unit, or a placeholder alone. */
const NO_WORDS = /^[\s{}0-9#%:.,·()-]*(s|min)?$/u;

const english = await catalog("en");

for (const { code } of LANGUAGES.filter((l) => l.code !== "en")) {
	test(`${code}: every string is translated, keeps its placeholders and its count`, async () => {
		const entries = new Map((await catalog(code)).map((e) => [e.english, e]));
		const problems: Array<string> = [];

		for (const source of english) {
			const entry = entries.get(source.english);

			if (!entry) {
				problems.push(`missing: ${source.english}`);
				continue;
			}

			if (!entry.translation.trim()) {
				problems.push(`empty: ${source.english}`);
				continue;
			}

			for (const form of entry.forms ?? [entry.translation]) {
				if (marks(form).join() !== marks(source.english).join()) {
					problems.push(`marks: ${source.english} -> ${form}`);
				}

				if (source.plural && source.english.includes("#") && !form.includes("#")) {
					problems.push(`count: ${source.english} -> ${form}`);
				}
			}

			const same = entry.translation === source.english && !NO_WORDS.test(source.english);

			if (same && !(SAME_IN[code] ?? []).includes(source.english)) {
				problems.push(`left in English: ${source.english}`);
			}
		}

		expect(problems).toEqual([]);
	});
}

test("the catalog reader reads escapes in one pass: an escaped backslash before n is not a line break", () => {
	const [entry] = parseCatalog('header\n\nmsgid "a \\\\n b \\"q\\"\\nc"\nmsgstr "x"\n');
	expect(entry?.english).toBe('a \\n b "q"\nc');
});

/**
 * Words that mark European Portuguese in a catalog written in Brazilian Portuguese, and the feminine "app" Brazil does
 * not use. A new string translated in the other variant mixes the two in one window.
 */
const EUROPEAN_PT =
	/(?<!\p{L})(ligação|por isso|tem de|a consultar|vigiar|ecrã|ficheiro|utilizador|telemóvel|(a|as|da|das|na|nas|uma) (# )?apps?)(?!\p{L})/iu;

test("pt: the catalog and the tray words are Brazilian Portuguese", async () => {
	const { TRAY_TEXT } = await import("../../bun/tray-text");

	const strings = [
		...(await catalog("pt")).flatMap((e) => e.forms ?? [e.translation]),
		...Object.values(TRAY_TEXT.pt).filter((v) => typeof v === "string"),
	];

	expect(strings.filter((s) => EUROPEAN_PT.test(s))).toEqual([]);
});

/** Each language's name for Settings as the tab shows it, and the other name a translator may reach for. */
const SETTINGS_NAME: Record<string, { tab: string; other: string }> = {
	fr: { tab: "Paramètres", other: "Réglages" },
	pt: { tab: "Configurações", other: "Ajustes" },
};

for (const [code, { tab, other }] of Object.entries(SETTINGS_NAME)) {
	test(`${code}: a string that sends people to Settings names it as the tab does`, async () => {
		const entries = await catalog(code);
		expect(entries.find((e) => e.english === "Settings")?.translation).toBe(tab);
		expect(entries.filter((e) => e.translation.includes(other)).map((e) => e.english)).toEqual([]);
	});
}

/** One string's translation in a language, or "" when it has none. */
const translated = async (code: string, source: string) =>
	(await catalog(code)).find((e) => e.english === source)?.translation ?? "";

/** The languages whose verb for "go back" is the one for leaving a page; their button takes the restore verb. */
const SAME_VERB = new Set(["de", "es", "fr", "it", "pl", "pt"]);

for (const { code } of LANGUAGES.filter((l) => l.code !== "en")) {
	// The button puts every ticked app back to an older version. As the language's word for leaving a page ("Zurück",
	// "Voltar") it looks like the way out beside Cancel.
	test(`${code}: the button that puts a run's apps back names the restore, not a step back`, async () => {
		const button = (await translated(code, "Go back")).toLowerCase();
		const restore = (await translated(code, "Restore {0}")).replace("{0}", "").trim().toLowerCase();
		expect(button).not.toBe((await translated(code, "Back")).toLowerCase());

		if (SAME_VERB.has(code)) {
			expect(button).toBe(restore);
		}
	});
}

test("pl and pt: the questions before an uninstall and a new link say what happens to the apps and the browsers", async () => {
	const uninstall = (await catalog("pl")).find((e) => e.english.startsWith("Uninstall Upkeep? "))?.translation;
	// "zostaną zainstalowane" says the apps will be installed.
	expect(uninstall).toContain("Aplikacje, które aktualizuje, pozostaną zainstalowane");
	const link = (await catalog("pt")).find((e) => e.english.startsWith("Makes a new sign-in link"))?.translation;
	// "tira todos os navegadores" says it removes the browsers.
	expect(link).toStartWith("Cria um novo link de entrada e desconecta todos os navegadores");
});

for (const { code } of LANGUAGES) {
	// The pane makes these words of the advice the link. Worded otherwise, the link follows the sentence as a second,
	// loose copy of its end.
	test(`${code}: the words that open the bug report are part of a failed app's advice`, async () => {
		const link = await translated(code, "report a bug");
		expect(link).not.toBe("");
		const advice = await translated(code, "Retry once. If it fails again, copy the log and report a bug.");
		expect(advice).toContain(link);
	});
}

test("the words between two versions are read out, never an arrow", async () => {
	const words = await Promise.all(LANGUAGES.map(({ code }) => translated(code, "to")));
	expect(words.filter((w) => !/\p{L}/u.test(w))).toEqual([]);
});
