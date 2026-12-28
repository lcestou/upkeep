import { language } from "./language.svelte";

const UNITS = ["B", "kB", "MB", "GB", "TB"] as const;

/** A number with one decimal, in the decimal mark of the language shown ("1.2", "1,2") and with no thousands mark. */
export const oneDecimal = (value: number) =>
	value.toLocaleString(language.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });

/** Decimal units, as file managers on this desktop show them. */
export function formatBytes(bytes: number): string {
	let value = bytes;
	let unit = 0;

	while (unit < UNITS.length - 1 && Math.round(value * 10) / 10 >= 1000) {
		value /= 1000;
		unit++;
	}

	const text = unit === 0 || value >= 10 ? String(Math.round(value)) : oneDecimal(value);

	return `${text} ${UNITS[unit]}`;
}

const STEPS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
	["second", 60],
	["minute", 60],
	["hour", 24],
	["day", 30],
	["month", 12],
	["year", Number.POSITIVE_INFINITY],
];

/** Relative times in the language shown; read at each call, so a language switch shows at once. */
const rtf = () => new Intl.RelativeTimeFormat(language.locale, { numeric: "auto" });

/**
 * "3 days ago" style text, in whole units counted down: 1 minute 59 seconds is "1 minute ago", never rounded up to 2.
 * Anything under a minute reads "just now"; an unparseable date comes back unchanged.
 */
export function relativeTime(iso: string, now: number = Date.now()): string {
	const then = Date.parse(iso);

	if (Number.isNaN(then)) {
		return iso;
	}

	let value = (then - now) / 1000;

	// @wc-include
	if (Math.abs(value) < 60) {
		return "just now";
	}

	for (const [unit, size] of STEPS) {
		if (Math.abs(value) < size) {
			return rtf().format(Math.trunc(value), unit);
		}

		value /= size;
	}

	return rtf().format(Math.trunc(value), "year");
}

/** Every plural category, in the order wuchale lists a language's forms. */
const ORDER: Array<Intl.LDMLPluralRule> = ["zero", "one", "two", "few", "many", "other"];

/**
 * The wording a count takes: `plural(3, ["# app", "# apps"])` is "3 apps". Write the two English forms, for one and
 * for more; `#` stands for the number. wuchale reads a call by this name as one catalog entry with a form for each
 * plural category of a language, in the order of that catalog's `X-Plurals-Order`, and passes in the language's
 * forms and its code (svelte-wlm-tools' helper). A form missing for a category falls back to the last one.
 */
export function plural(count: number, forms: Array<string>, locale = "en"): string {
	const rules = new Intl.PluralRules(locale);
	const categories = ORDER.filter((c) => rules.resolvedOptions().pluralCategories.includes(c));
	const form = forms[categories.indexOf(rules.select(count))] ?? forms.at(-1) ?? "";

	return form.replace("#", String(count));
}

/** Seconds with one decimal under 10 s, whole seconds under a minute, whole minutes after that. */
export function formatDuration(ms: number): string {
	const s = ms / 1000;

	if (s < 10) {
		return `${oneDecimal(s)} s`;
	}

	if (s < 60) {
		return `${Math.round(s)} s`;
	}

	return `${Math.round(s / 60)} min`;
}

/** "Mon 10 Nov, 09:41", the heading of one run in History. */
export function formatRunTime(iso: string): string {
	const d = new Date(iso);

	if (Number.isNaN(d.getTime())) {
		return iso;
	}

	const day = d.toLocaleDateString(language.locale, { weekday: "short", day: "numeric", month: "short" });
	const time = d.toLocaleTimeString(language.locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

	return `${day}, ${time}`;
}

/** "Nov 27": a day and short month in the language shown, without the year. An unparseable date comes back unchanged. */
export function shortDate(iso: string): string {
	const d = new Date(iso);

	if (Number.isNaN(d.getTime())) {
		return iso;
	}

	return d.toLocaleDateString(language.locale, { month: "short", day: "numeric" });
}

/** Whether an ISO time falls on today's local calendar day. An unparseable date is not today. */
export function isToday(iso: string, now: number = Date.now()): boolean {
	const d = new Date(iso);

	return !Number.isNaN(d.getTime()) && d.toDateString() === new Date(now).toDateString();
}

/** "20:00": local 24-hour hours and minutes, for a moment later today. An unparseable date comes back unchanged. */
export function shortTime(iso: string): string {
	const d = new Date(iso);

	if (Number.isNaN(d.getTime())) {
		return iso;
	}

	return d.toLocaleTimeString(language.locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** Local 24-hour time with seconds, for log lines. An unparseable date comes back unchanged. */
export function clockTime(iso: string): string {
	const d = new Date(iso);

	if (Number.isNaN(d.getTime())) {
		return iso;
	}

	return d.toLocaleTimeString(language.locale, {
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hourCycle: "h23",
	});
}

/**
 * text cut in the middle to at most max characters, keeping its start and its end ("157.…50-1"): two versions of
 * a package differ at the end, which a cut at the end hides. Text that fits comes back unchanged.
 */
export function middle(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}

	// Under three characters there is no room for a start, the ellipsis and an end: keep the start.
	if (max < 3) {
		return text.slice(0, Math.max(0, max));
	}

	const tail = Math.floor((max - 1) / 2);

	return `${text.slice(0, max - 1 - tail)}…${text.slice(-tail)}`;
}

/**
 * text split for a cut in the middle that the layout makes: [start, end], where the end is at most about keep
 * characters and begins at a "-", "." or "/" so the cut never lands inside a word ("…-580-159-03/x86_64/1.4").
 * Text with no separator in its last keep characters keeps exactly the last keep; short text is all end.
 */
export function splitEnd(text: string, keep: number): [string, string] {
	const from = Math.max(0, text.length - keep);
	const at = text.slice(from).search(/[-./]/);
	const cut = from === 0 ? 0 : from + Math.max(0, at);

	return [text.slice(0, cut), text.slice(cut)];
}

/**
 * A reason line with each path-like token (one holding a slash) longer than 24 characters cut to "…/<last segment>", so
 * the advice after a long path stays on a two-line row; a last segment longer than that is cut in its middle. Punctuation ending the sentence stays outside the cut; a
 * short path and plain words come back unchanged. The row's title and the pane keep the whole sentence.
 */
export function shortPaths(text: string): string {
	return text.replaceAll(/\S*\/\S+/g, (token) => {
		const [, path = token, end = ""] = /^(.*?)([.,;:!?)]*)$/.exec(token) ?? [];
		const last = path.slice(path.lastIndexOf("/") + 1);

		const chars = Array.from(last);
		const name = chars.length > 24 ? `${chars.slice(0, 11).join("")}…${chars.slice(-12).join("")}` : last;

		return path.length > 24 && last !== "" ? `…/${name}${end}` : token;
	});
}
