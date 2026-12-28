// The fixture's half of Add app: canned suggestions shaped like the engine's discover.ts answers.
import { MESSAGES } from "../../shared/messages";
import type { AppSpec, Suggestion } from "../../shared/types";

const SYSTEM_RG =
	" A copy at /usr/bin/rg comes from the system's packages, so Upkeep will keep its own at ~/.local/bin/rg, which comes first on your PATH.";

/** The canned ripgrep card. An asset name containing musl picks that build, anything else the gnu one; the other is listed as an alternative. */
function ripgrep(asset?: string): Suggestion {
	const musl = asset?.includes("musl") ?? false;

	const name = musl
		? "ripgrep-15.2.0-x86_64-unknown-linux-musl.tar.gz"
		: "ripgrep-15.2.0-x86_64-unknown-linux-gnu.tar.gz";

	const other = musl
		? "ripgrep-15.2.0-x86_64-unknown-linux-gnu.tar.gz"
		: "ripgrep-15.2.0-x86_64-unknown-linux-musl.tar.gz";

	return {
		spec: {
			key: "ripgrep",
			name: "ripgrep",
			kind: "archive",
			repo: "BurntSushi/ripgrep",
			asset: musl
				? String.raw`^ripgrep-.*-x86_64-unknown-linux-musl\.tar\.gz$`
				: String.raw`^ripgrep-.*-x86_64-unknown-linux-gnu\.tar\.gz$`,
			dest: "~/.local/bin/rg",
			bins: ["rg"],
			install_if_missing: true,
		},
		installed: null,
		latest: "15.2.0",
		asset: { name, size: musl ? 2_840_113 : 2_611_405 },
		alternatives: [other],
		source: "repo",
		confidence: "sure",
		why: `Matched ${name} for this machine. It installs rg. Nothing is installed at ~/.local/bin/rg yet, so Install will put it there.${SYSTEM_RG}`,
	};
}

/** The canned Obsidian card. A .deb asset picks the system package (needs sudo); anything else picks the AppImage, and the card lists the other as its alternative. */
function obsidian(asset?: string): Suggestion {
	const deb = asset?.endsWith(".deb") ?? false;
	const name = deb ? "obsidian_1.9.4_amd64.deb" : "Obsidian-1.9.4.AppImage";

	return {
		spec: {
			key: "obsidian",
			name: "Obsidian",
			kind: deb ? "deb" : "appimage",
			repo: "obsidianmd/obsidian-releases",
			asset: deb ? String.raw`^obsidian_.*_amd64\.deb$` : String.raw`^Obsidian-.*\.AppImage$`,
			dest: deb ? "/usr/bin/obsidian" : "~/.local/bin/obsidian.AppImage",
			sudo: deb ? true : undefined,
			install_if_missing: true,
		},
		installed: null,
		latest: "1.9.4",
		asset: { name, size: deb ? 98_221_004 : 121_640_448 },
		alternatives: [deb ? "Obsidian-1.9.4.AppImage" : "obsidian_1.9.4_amd64.deb"],
		source: "repo",
		confidence: "sure",
		why: `Matched ${name} for this machine. Nothing is installed at ${deb ? "/usr/bin/obsidian" : "~/.local/bin/obsidian.AppImage"} yet, so Install will put it there.`,
	};
}

/** The canned card for a file picked from disk; the app's key and name come from the file name. */
function fromFile(path: string): Suggestion {
	const spec: AppSpec = {
		key: "obsidian",
		name: "Obsidian",
		kind: "appimage",
		repo: "obsidianmd/obsidian-releases",
		asset: String.raw`^Obsidian-.*\.AppImage$`,
		dest: path,
	};

	return {
		spec,
		installed: "1.9.4",
		latest: "1.9.4",
		asset: { name: "Obsidian-1.9.4.AppImage", size: 121_640_448 },
		alternatives: [],
		source: "file",
		path,
		confidence: "sure",
		why: `The AppImage names its own release source. Matched Obsidian-1.9.4.AppImage for this machine. Found it installed at ${path}.`,
	};
}

/** Where the fixture's list has Cursor's file. */
export const CURSOR_DEST = "~/.local/bin/cursor.appimage";

/**
 * What Add app answers for a file given while Cursor's own is gone: the offer to correct its path, or, for a file
 * named nightly, the refusal for one that names another source; one named unsure may be another app's. Null for any other file.
 */
export function goneCursor(path: string): Suggestion | null {
	const base = path.split("/").pop() ?? path;

	if (!/^cursor.*\.AppImage$/i.test(base)) {
		return null;
	}

	const card = {
		spec: { key: "cursor", name: "Cursor", kind: "appimage", dest: path } satisfies AppSpec,
		installed: null,
		latest: null,
		asset: null,
		alternatives: [],
		source: "file",
		path,
		confidence: "sure",
	} as const;

	const problem = base.includes("nightly")
		? MESSAGES.movedOther("Cursor", CURSOR_DEST)
		: base.includes("unsure")
			? MESSAGES.movedUnclear("Cursor, Cursor Preview")
			: null;

	return problem
		? { ...card, alternatives: [], why: "", problem }
		: { ...card, alternatives: [], why: MESSAGES.movedHere("Cursor", CURSOR_DEST), moved: CURSOR_DEST };
}

/** The card for a file the fixture has no recipe for: kind file, nothing installed, nothing to compare. */
const unknown = (path: string): Suggestion => {
	const base = path.split("/").pop() ?? path;

	return {
		spec: { key: base.toLowerCase().replaceAll(/[^a-z0-9-]/g, "-"), name: base, kind: "file", dest: path },
		installed: null,
		latest: null,
		asset: null,
		alternatives: [],
		source: "scan",
		path,
		confidence: "guess",
		why: "",
		problem: MESSAGES.unknownSource(base),
	};
};

const BTOP_PATH = "/home/owner/.local/bin/btop";

/** The scanned program with a second asset to pick: the card's select asks for it again by its path. */
function btop(asset?: string): Suggestion {
	const gnu = asset?.includes("gnu") ?? false;
	const name = gnu ? "btop-x86_64-linux-gnu.tar.gz" : "btop-x86_64-linux-musl.tar.gz";

	return {
		spec: {
			key: "btop",
			name: "btop",
			kind: "archive",
			repo: "aristocratic/btop",
			asset: gnu ? String.raw`^btop-x86_64-linux-gnu\.tar\.gz$` : String.raw`^btop-x86_64-linux-musl\.tar\.gz$`,
			dest: "~/.local/bin/btop",
			bins: ["btop"],
		},
		installed: null,
		latest: "1.4.5",
		asset: { name, size: gnu ? 1_511_904 : 1_402_210 },
		alternatives: [gnu ? "btop-x86_64-linux-musl.tar.gz" : "btop-x86_64-linux-gnu.tar.gz"],
		source: "scan",
		path: BTOP_PATH,
		confidence: "sure",
		why: `The release names this file. Matched ${name} for this machine. Found it installed at ~/.local/bin/btop.`,
	};
}

/** A catalogue answer: the tested table as written, with today's release looked up. */
function glow(): Suggestion {
	return {
		spec: {
			key: "glow",
			name: "Glow",
			kind: "archive",
			repo: "charmbracelet/glow",
			asset: String.raw`Linux_x86_64\.tar\.gz$`,
			dest: "~/.local/bin/glow",
			bins: ["glow"],
		},
		installed: null,
		latest: "2.1.1",
		asset: { name: "glow_2.1.1_Linux_x86_64.tar.gz", size: 5_212_160 },
		alternatives: [],
		source: "catalogue",
		confidence: "sure",
		why: MESSAGES.catalogueWhy(),
	};
}

export const PICKED = "/home/owner/Downloads/Obsidian-1.9.4.AppImage";

/** Answers the Add app field the way the engine's discover would. A repo already in the list gets a card under its own name rather than another app's assets. */
export function suggestFor(input: string, asset: string | undefined, has: (key: string) => boolean) {
	const text = input
		.trim()
		.replace(/^https?:\/\/github\.com\//, "")
		.replace(/\/+$/, "");

	// A repo already in the list answers with a card of its own name, not another app's assets.
	const name = text.split("/")[1] ?? "";

	if (name && has(name.toLowerCase())) {
		const key = name.toLowerCase();

		return {
			suggestions: [
				{
					spec: { key, name, kind: "archive", repo: text, dest: `~/.local/bin/${key}` },
					installed: null,
					latest: null,
					asset: null,
					alternatives: [],
					source: "repo",
					confidence: "sure",
					why: "",
					problem: `${name} is already in the list.`,
				} satisfies Suggestion,
			],
		};
	}

	if (text === "example/mac-only") {
		return { suggestions: [], problem: MESSAGES.noAssetForMachine("example/mac-only") };
	}

	if (/^burntsushi\/ripgrep/i.test(text)) {
		return { suggestions: [ripgrep(asset)] };
	}

	if (/^obsidianmd\/obsidian-releases/i.test(text)) {
		return { suggestions: [obsidian(asset)] };
	}

	// Obsidian with its Flatpak installed too: the card warns and Add stays available.
	if (text === "obsidian") {
		return { suggestions: [{ ...obsidian(asset), also: [OBSIDIAN_ALSO] }] };
	}

	// An AppImage whose release carries electron-updater's latest-linux.yml: the card notes it updates itself.
	if (text === "mattermost") {
		const o = obsidian(asset);

		return {
			suggestions: [
				{
					...o,
					spec: { ...o.spec, key: "mattermost", name: "Mattermost", repo: "mattermost/desktop" },
					also: [UPDATES_ITSELF],
				},
			],
		};
	}

	if (text === BTOP_PATH) {
		return { suggestions: [btop(asset)] };
	}

	if (text === "nobody/nothing") {
		return { suggestions: [], problem: "nobody/nothing has no published release." };
	}

	if (/\.AppImage$/i.test(text) && (text.startsWith("/") || text.startsWith("~/") || text.startsWith("file://"))) {
		return { suggestions: [fromFile(text.replace(/^file:\/\//, ""))] };
	}

	if (/^(glow|charmbracelet\/glow)$/i.test(text)) {
		return { suggestions: [glow()] };
	}

	if (/^gh$/i.test(text)) {
		return {
			suggestions: [
				{
					spec: {
						key: "gh",
						name: "GitHub CLI",
						kind: "command",
						check: ["gh", "--version"],
						latest: "github:cli/cli",
						update: ["gh", "upgrade"],
					},
					installed: null,
					latest: null,
					asset: null,
					alternatives: [],
					source: "catalogue",
					confidence: "sure",
					why: MESSAGES.catalogueWhy(),
				} satisfies Suggestion,
			],
		};
	}

	return {
		suggestions: [],
		problem:
			"Give an app's name, a repo like owner/name or gitlab.com/group/name, a GitHub, GitLab or Codeberg link, or a file path.",
	};
}

/** What the engine says of an AppImage whose release carries its own updater. */
const UPDATES_ITSELF = "It can also update itself while it runs: its release carries its own updater.";

/** What the engine says when Obsidian's Flatpak is installed too. */
const OBSIDIAN_ALSO =
	"Obsidian is also installed as a Flatpak (md.obsidian.Obsidian), which updates on its own: two copies, each with its own menu entry.";

export type ScanVariant = "unknown" | "also" | "appimages" | "limited" | "refused" | "twice" | "empty";

/** An AppImage the scan found: sure when doubt is null, else a guess whose doubt says why. */
function image(name: string, repo: string, path: string, version: string | null, doubt: string | null): Suggestion {
	const file = `${name.replaceAll(" ", "-")}-${version}-x86_64.AppImage`;

	return {
		spec: {
			key: name.toLowerCase().replaceAll(" ", "-"),
			name,
			kind: "appimage",
			repo,
			asset: String.raw`^${name.replaceAll(" ", "-")}-.*-x86_64\.AppImage$`,
			dest: path.replace("/home/owner/", "~/"),
		},
		installed: null,
		latest: version,
		asset: version ? { name: file, size: 121_640_448 } : null,
		alternatives: [],
		source: "scan",
		path,
		confidence: doubt ? "guess" : "sure",
		doubt: doubt ?? undefined,
		why: `${doubt ?? MESSAGES.appImageNamesSource()}${version ? ` ${MESSAGES.matchedAsset(file)}` : ""}`,
	};
}

/** A folder of AppImages as Gear Lever leaves one: two that name their source, one more in root's folder, guesses of each kind, and some unknown. */
function imageFolder(limited: boolean): Array<Suggestion> {
	const dir = "/home/owner/AppImages";
	const packer = "linuxdeploy/linuxdeploy";

	const drawing = image(
		"Drawing",
		packer,
		"/media/owner/disk/Apps/drawing.AppImage",
		"2.0.0",
		MESSAGES.sourceOfAnotherName(packer),
	);

	drawing.asset = { name: "linuxdeploy-x86_64.AppImage", size: 12_640_448 };
	drawing.spec.asset = String.raw`^linuxdeploy-x86_64\.AppImage$`;
	drawing.why = `${drawing.doubt} ${MESSAGES.matchedAsset("linuxdeploy-x86_64.AppImage")}`;

	// Its folder is root's, so an update could not be put there.
	const krita = unknown("/opt/krita/krita.appimage");
	krita.problem = MESSAGES.lockedFolder("/opt/krita");
	krita.locked = true;

	return [
		image("KeePassXC", "keepassxreboot/keepassxc", `${dir}/keepassxc.appimage`, "2.7.10", null),
		image("Helix", "helix-editor/helix", `${dir}/helix.appimage`, "25.7.1", null),
		krita,
		image(
			"LM Studio",
			"lmstudio-ai/lms",
			`${dir}/lm_studio.appimage`,
			"0.3.5",
			MESSAGES.namedLikeCatalogue("LM Studio"),
		),
		image(
			"Beekeeper Studio",
			"beekeeper-studio/beekeeper-studio",
			`${dir}/beekeeper_studio.appimage`,
			"5.3.4",
			MESSAGES.namedLikeCatalogue("Beekeeper Studio"),
		),
		limited
			? unknown(`${dir}/joplin.appimage`)
			: image(
					"Joplin",
					"laurent22/joplin",
					`${dir}/joplin.appimage`,
					"3.4.12",
					MESSAGES.guessedFromFileName("laurent22/joplin"),
				),
		drawing,
		unknown(`${dir}/family_tree.appimage`),
		...(limited ? [unknown(`${dir}/tide_clock.appimage`)] : []),
	];
}

/** What a scan finds, by variant. Without one: four files with no source found (the common case on a real box) and two sure ones. */
export function scanResults(variant?: ScanVariant): Array<Suggestion> {
	if (variant === "empty") {
		return [];
	}

	if (variant === "twice") {
		const other = btop();

		return [
			{ ...btop(), also: [MESSAGES.alsoFoundAt("~/bin/btop")] },
			{
				...other,
				spec: { ...other.spec, key: "btop-2", dest: "~/bin/btop" },
				path: "/home/owner/bin/btop",
				also: [MESSAGES.alsoFoundAt("~/.local/bin/btop")],
			},
		];
	}

	// GitHub refused the releases, yet every row has a source: the catalogue's tables needed none.
	if (variant === "refused") {
		return imageFolder(false).filter((x) => !x.problem);
	}

	if (variant === "appimages" || variant === "limited") {
		return imageFolder(variant === "limited");
	}

	if (variant === "unknown") {
		return [unknown("/home/owner/.local/bin/mytool"), unknown("/home/owner/bin/backup-sync")];
	}

	// Obsidian is also a Flatpak here: its row says so and starts unticked. glow notes it updates itself and stays
	// ticked. Three tickable rows, for a Shift-click range.
	if (variant === "also") {
		return [
			{ ...fromFile("/home/owner/Applications/Obsidian-1.9.4.AppImage"), source: "scan", also: [OBSIDIAN_ALSO] },
			btop(),
			{ ...glow(), source: "scan", path: "/home/owner/.local/bin/glow", also: [UPDATES_ITSELF] },
		];
	}

	return [
		{ ...fromFile("/home/owner/Applications/Obsidian-1.9.4.AppImage"), source: "scan" },
		btop(),
		unknown("/home/owner/.local/bin/mytool"),
		unknown("/home/owner/.local/bin/ytdl"),
		unknown("/home/owner/bin/backup-sync"),
		unknown("/home/owner/Applications/Notes.AppImage"),
	];
}
