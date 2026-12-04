import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

/** Reads one key of a KDE config file; null when it is unset or there is no kreadconfig. */
export type KdeRead = (file: string, group: string, key: string) => string | null;

/**
 * True when the panel the tray sits on is light, so the tray needs its dark pictures. Only Plasma is read: its default
 * panel follows a light colour scheme, while GNOME's top bar and Cinnamon's default panel stay dark whatever the
 * theme, and those desktops keep the light pictures. In order: a Plasma theme named dark or light ("breeze-dark")
 * decides; else the colour scheme's window background, which the panel is drawn in (Bazzite's and SteamOS's Vapor is
 * dark though its name says nothing); else a scheme named dark; else light, Plasma's own default. Xfce is read by
 * xfceLightPanel; a light panel on another desktop (MATE, LXQt) still gets the light set.
 */
export function lightPanel(env: Record<string, string | undefined>, read: KdeRead): boolean {
	if (!onPlasma(env)) {
		return false;
	}

	const theme = read("plasmarc", "Theme", "name") ?? "";

	if (/dark/i.test(theme)) {
		return false;
	}

	if (/light/i.test(theme)) {
		return true;
	}

	const rgb = /^(\d+),(\d+),(\d+)/.exec(read("kdeglobals", "Colors:Window", "BackgroundNormal") ?? "");

	if (rgb) {
		return 0.2126 * Number(rgb[1]) + 0.7152 * Number(rgb[2]) + 0.0722 * Number(rgb[3]) > 127.5;
	}

	return !/dark/i.test(read("kdeglobals", "General", "ColorScheme") ?? "");
}

/** True on a KDE Plasma session, by XDG_CURRENT_DESKTOP. */
export const onPlasma = (env: Record<string, string | undefined>) => /\bKDE\b/i.test(env.XDG_CURRENT_DESKTOP ?? "");

/** KDE's own reader, kreadconfig6 (Plasma 6) then kreadconfig5; an empty answer counts as unset. */
export function kreadconfig(file: string, group: string, key: string): string | null {
	for (const tool of ["kreadconfig6", "kreadconfig5"]) {
		try {
			// A hung settings service must not hold the tray, which reads this every minute.
			const out = Bun.spawnSync([tool, "--file", file, "--group", group, "--key", key], {
				env: process.env,
				timeout: 2000,
				stdin: "ignore",
				stderr: "ignore",
			});

			if (out.exitCode === 0) {
				return out.stdout.toString().trim() || null;
			}
		} catch {
			// Not installed: try the next one.
		}
	}

	return null;
}

/** True on an Xfce session, by XDG_CURRENT_DESKTOP. */
export const onXfce = (env: Record<string, string | undefined>) => /\bXFCE\b/i.test(env.XDG_CURRENT_DESKTOP ?? "");

/**
 * True when Xfce's panel is light. The panel takes the GTK theme's colours, and its dark mode (on by default) only
 * darkens it where the theme has a dark variant: Xubuntu's Greybird has one and its panel is dark, Debian's default
 * "Xfce" theme has none and its panel is light (both checked 2026-11-17). A theme named dark is dark either way.
 * theme is xsettings' /Net/ThemeName, darkMode xfce4-panel's /panels/dark-mode.
 */
export function xfceLightPanel(
	theme: string | null,
	darkMode: string | null,
	hasDark: (theme: string) => boolean,
): boolean {
	if (/dark/i.test(theme ?? "")) {
		return false;
	}

	return !(darkMode === "true" && theme !== null && hasDark(theme));
}

/** One Xfce setting through xfconf-query; null when it is unset or there is no xfconf-query. */
export function xfconfQuery(channel: string, property: string): string | null {
	try {
		// The env given explicitly, so the PATH it is looked up in is the current one.
		const out = Bun.spawnSync(["xfconf-query", "-c", channel, "-p", property], {
			env: process.env,
			timeout: 2000,
			stdin: "ignore",
			stderr: "ignore",
		});

		return out.exitCode === 0 ? out.stdout.toString().trim() || null : null;
	} catch {
		return null;
	}
}

/**
 * Whether a GTK theme has a dark variant, gtk-3.0/gtk-dark.css, in any of the folders GTK reads themes from: the
 * person's own (~/.themes, the data home) and the system's (XDG_DATA_DIRS, else /usr/local/share and /usr/share).
 */
export function themeHasDark(env: Record<string, string | undefined>, theme: string): boolean {
	const home = env.HOME ?? "";
	const dataHome = env.XDG_DATA_HOME || join(home, ".local/share");
	const dataDirs = (env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":").filter(Boolean);
	const roots = [join(home, ".themes"), ...[dataHome, ...dataDirs].map((d) => join(d, "themes"))];

	return roots.some((r) => existsSync(join(r, theme, "gtk-3.0", "gtk-dark.css")));
}

/** Reads one Xfce setting by channel and property; null when it is unset or there is no reader. */
export type XfconfRead = (channel: string, property: string) => string | null;

/**
 * Whether this desktop's panel is light, read from its own settings: Plasma's through kreadconfig, Xfce's through
 * xfconf-query and the GTK theme folders; every other desktop counts as dark.
 */
export function panelIsLight(
	env: Record<string, string | undefined>,
	kread: KdeRead = kreadconfig,
	xfconf: XfconfRead = xfconfQuery,
): boolean {
	if (lightPanel(env, kread)) {
		return true;
	}

	if (!onXfce(env)) {
		return false;
	}

	return xfceLightPanel(xfconf("xsettings", "/Net/ThemeName"), xfconf("xfce4-panel", "/panels/dark-mode"), (t) =>
		themeHasDark(env, t),
	);
}

/**
 * Where a config file named by its path under the config home can live: the person's own (XDG_CONFIG_HOME, else
 * ~/.config) and the system's (XDG_CONFIG_DIRS, else /etc/xdg), as both KConfig and xfconfd look them up.
 */
function configPlaces(env: Record<string, string | undefined>, names: Array<string>): Array<string> {
	const home = env.XDG_CONFIG_HOME || join(env.HOME ?? "", ".config");
	const dirs = (env.XDG_CONFIG_DIRS || "/etc/xdg").split(":").filter(Boolean);

	return [home, ...dirs].flatMap((d) => names.map((n) => join(d, n)));
}

/** A fingerprint of files: each one's change time, size and inode, or a dash where it is missing. */
function filesStamp(files: Array<string>): string {
	return files
		.map((f) => {
			try {
				const s = statSync(f);

				return `${s.mtimeMs}:${s.size}:${s.ino}`;
			} catch {
				return "-";
			}
		})
		.join("|");
}

/** How long an empty panel setting is believed before it is read again (an unset key, or a read that timed out). */
export const UNSET_KEEP_MS = 10 * 60_000;

/**
 * The reader, remembering each answer for as long as the files it reads keep their stamp. A changed stamp drops every
 * answer. An empty answer is kept only for UNSET_KEEP_MS: the reader cannot tell a key that is not set from a read that
 * timed out, and a timeout must not keep the tray's tone wrong until a file happens to change.
 */
function memoByFiles<A extends Array<string>>(
	files: Array<string>,
	read: (...args: A) => string | null,
	now: () => number = Date.now,
): (...args: A) => string | null {
	let seen = "";
	let answers = new Map<string, { value: string | null; at: number }>();

	return (...args: A) => {
		const stamp = filesStamp(files);

		if (stamp !== seen) {
			seen = stamp;
			answers = new Map();
		}

		const key = args.join("\0");
		const kept = answers.get(key);

		if (kept && (kept.value !== null || now() - kept.at < UNSET_KEEP_MS)) {
			return kept.value;
		}

		const value = read(...args);
		answers.set(key, { value, at: now() });

		return value;
	};
}

/**
 * panelIsLight for a caller that asks every minute: kreadconfig and xfconf-query are spawned, blocking, only when a file
 * they read changed since the last answer. Plasma's are plasmarc and kdeglobals; Xfce's are xfconfd's channel files,
 * which it writes a few seconds after a change, so a flip there shows at the next ask after that. The GTK theme folders
 * are checked at every ask, as they cost no spawn.
 */
export function panelWatch(
	env: Record<string, string | undefined>,
	kread: KdeRead = kreadconfig,
	xfconf: XfconfRead = xfconfQuery,
	now: () => number = Date.now,
): () => boolean {
	const kde = memoByFiles(configPlaces(env, ["plasmarc", "kdeglobals"]), kread, now);

	const xfce = memoByFiles(
		configPlaces(
			env,
			["xsettings.xml", "xfce4-panel.xml"].map((n) => join("xfce4/xfconf/xfce-perchannel-xml", n)),
		),
		xfconf,
		now,
	);

	return () => panelIsLight(env, kde, xfce);
}

/** KWin's title-bar buttons, left and right, as kwinrc holds them; null where unset (kdeButtonLayout's defaults). */
export function kwinButtons(): [string | null, string | null] {
	return [
		kreadconfig("kwinrc", "org.kde.kdecoration2", "ButtonsOnLeft"),
		kreadconfig("kwinrc", "org.kde.kdecoration2", "ButtonsOnRight"),
	];
}
