import { expect, test } from "bun:test";
import { workingText } from "./copy";
import { formatBytes, formatDuration, relativeTime } from "./format";
import { followSetting, language, showLanguage } from "./language.svelte";

test("a shown language sets the locale dates use; English keeps day before month", async () => {
	await showLanguage("en");
	expect([language.code, language.locale]).toEqual(["en", "en-GB"]);
	await showLanguage("pt");
	expect(language.locale).toBe("pt-BR");
	await showLanguage("zh");
	expect(language.locale).toBe("zh-CN");
	await showLanguage("de");
	expect(language.locale).toBe("de");
	// Relative times are read at each call, so they switch with the language.
	const now = Date.parse("2026-11-12T12:00:00Z");
	expect(relativeTime("2026-11-10T12:00:00Z", now)).toBe("vorgestern");
	await showLanguage("en");
	expect(relativeTime("2026-11-10T12:00:00Z", now)).toBe("2 days ago");
});

test("a setting of system follows the webview's languages; a pick is shown as is", async () => {
	await followSetting("ja");
	expect(language.code).toBe("ja");
	// bun test reports no languages, so system falls back to English.
	await followSetting("system");
	expect(language.code).toBe("en");
	// The desktop's list from the main process wins over the webview's own, LANGUAGE included.
	await followSetting("system", ["ja", "en_US.UTF-8"]);
	expect(language.code).toBe("ja");
	await followSetting("pl", ["ja"]);
	expect(language.code).toBe("pl");
	await showLanguage("en");
});

test("a pick overtaken before its catalog is in never shows; a repeat ask loads nothing", async () => {
	await showLanguage("en");
	const first = showLanguage("de");
	const second = showLanguage("fr");
	await Promise.all([first, second]);
	expect(language.code).toBe("fr");
	// The same pick again resolves without a second load and keeps the language.
	await showLanguage("fr");
	expect(language.code).toBe("fr");
	await showLanguage("en");
});

test.each([
	["en", "."],
	["ja", "."],
	["de", ","],
	["es", ","],
	["fr", ","],
	["it", ","],
	["pl", ","],
	["pt", ","],
	["ru", ","],
] as const)("%s: sizes and durations take the decimal mark %s", async (code, mark) => {
	await showLanguage(code);

	expect([
		formatBytes(1_203_456),
		formatDuration(2400),
		workingText("download", 40, 30_000_000),
		// Over a thousand of the largest unit: no thousands mark, which would read as a decimal mark in another language.
		formatBytes(1_234_500_000_000_000),
	]).toEqual([`1${mark}2 MB`, `2${mark}4 s`, `Downloading 12${mark}0 of 30 MB`, "1235 TB"]);

	await showLanguage("en");
});
