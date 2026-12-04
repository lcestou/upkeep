/**
 * The language the window shows. It switches wuchale's catalogs and `<html lang>`, and gives dates and counts their
 * locale. The choice itself lives in Upkeep's settings (`language`), so the tray follows it too; this module only
 * shows what the settings say.
 */
import { resolveLanguage } from "../../shared/languages";
import type { LanguageCode, LanguageSetting } from "../../shared/languages";
import { commitLocale, loadLocale } from "wuchale/load-utils";

let current = $state<LanguageCode>("en");

/** The language last asked for: a slower load of an earlier pick is dropped, and a repeat ask loads nothing. */
let wanted: LanguageCode | null = null;

/** The chain of catalog loads; it never rejects. */
let loading = Promise.resolve();

/** The language shown now. Reading `language.code` or `language.locale` inside a component follows changes. */
export const language = {
	get code(): LanguageCode {
		return current;
	},
	/**
	 * The locale for dates and numbers. English keeps day-before-month ("Mon 10 Nov"), as Upkeep always showed it.
	 * Chinese is Simplified and Portuguese is Brazil's, as the catalogs are.
	 */
	get locale(): string {
		return current === "en" ? "en-GB" : current === "zh" ? "zh-CN" : current === "pt" ? "pt-BR" : current;
	},
};

/**
 * Shows a language: the catalogs, `<html lang>`, and every date and count drawn from now on. The catalog chunk loads
 * first and the old language stays on screen until it is in, so no string shows empty or in English between the two.
 * Asking for the language already asked for loads nothing (every `meta` event asks). Loads run one after another,
 * because wuchale keeps one set of loaded catalogs and two at once could commit one language with the other's
 * strings; a load whose pick was overtaken is skipped. If the chunk fails to load, the old language stays and the
 * next ask tries again. Under bun test no catalog is registered and only the code changes.
 */
export function showLanguage(code: LanguageCode): Promise<void> {
	if (code === wanted) {
		return loading;
	}

	wanted = code;
	loading = swapAfter(loading, code);

	return loading;
}

/**
 * Loads one language's catalog once `before` has settled, then shows it, unless another pick came in meanwhile. A
 * failed load keeps what is shown and clears the pick, so the next ask tries again.
 */
async function swapAfter(before: Promise<void>, code: LanguageCode): Promise<void> {
	await before;

	if (wanted !== code) {
		return;
	}

	try {
		await loadLocale(code, false);
	} catch {
		// The chunk did not arrive (a browser tab that lost the server): keep what is shown.
		wanted = wanted === code ? null : wanted;

		return;
	}

	if (wanted !== code) {
		return;
	}

	commitLocale(code);
	current = code;
	// No document under bun test.
	globalThis.document?.documentElement.setAttribute("lang", code);
}

/**
 * Shows what a setting asks for. "system" follows the desktop's languages as the main process reads them from its
 * environment (the list the tray uses); with none given, the webview's own list, which comes from the C locale.
 */
export function followSetting(setting: LanguageSetting, desktop: ReadonlyArray<string> = []): Promise<void> {
	const nav = globalThis.navigator;
	const own = [...(nav?.languages ?? [nav?.language])].filter((tag): tag is string => Boolean(tag));

	return showLanguage(resolveLanguage(setting, desktop.length > 0 ? desktop : own));
}
