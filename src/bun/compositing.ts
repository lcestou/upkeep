/** WebKitGTK's switch for compositing on the processor: set, its web process holds no graphics memory. Named only here. */
export const NO_COMPOSITING = "WEBKIT_DISABLE_COMPOSITING_MODE";

/**
 * Set beside the switches Upkeep set, naming them comma-separated, so a copy of Upkeep that inherits them (a restart
 * after its own update starts from its environment) knows they are not the person's. "1", from a copy before the list,
 * means NO_COMPOSITING alone.
 */
export const SET_BY_UPKEEP = "UPKEEP_SET_COMPOSITING";

/** The person's own compositing choices: either one set means Upkeep leaves compositing as it is. */
const OWN_COMPOSITING = [NO_COMPOSITING, "WEBKIT_FORCE_COMPOSITING_MODE"];

/** Reads and writes the C environment WebKit reads (cEnv, setCEnv and unsetCEnv in production, a map in tests). */
export type CEnvAccess = {
	get: (name: string) => string | null;
	set: (name: string, value: string) => boolean;
	unset: (name: string) => void;
};

/**
 * The switches set while acceleration is off, each skipped when the person set that variable: compositing on the
 * processor, and no DMA-BUF renderer, a graphics-card path a processor-drawn window never uses (about 8 MB less).
 * Measured and dropped (2026-12-01): WEBKIT_WEB_RENDER_DEVICE_FILE, with DMA-BUF off, keeps the card's EGL out of
 * Upkeep's process, but on a 2x display the page then lays out as if the window were narrower than 760 px, whatever
 * the path; glvnd's vendor list set to Mesa's EGL alone made the page render through Mesa's software GL and grow by
 * 70 MB; and GDK_GL=disable comes too late here, as the framework starts GTK before this runs.
 */
const SWITCHES: Array<[string, string]> = [
	[NO_COMPOSITING, "1"],
	["WEBKIT_DISABLE_DMABUF_RENDERER", "1"],
];

/**
 * Keeps Upkeep off the graphics card unless the hardware acceleration setting is on (SWITCHES). It must run
 * before the first window opens: WebKit and GTK read these once, so a later change waits for the next start. A
 * setting that cannot be read counts as off. A variable the person set is left alone, even when it disagrees with the
 * setting; ones an earlier Upkeep set are cleared first, so the new copy follows the setting as it is now. Returns the
 * setting as read, which the window reports as gpuAtStart.
 */
export function applyAcceleration(readGpu: () => boolean, env: CEnvAccess): boolean {
	let gpu: boolean;

	try {
		gpu = readGpu();
	} catch {
		gpu = false;
	}

	const earlier = env.get(SET_BY_UPKEEP);

	if (earlier !== null) {
		// Only Upkeep's own switches are ever unset: the marker comes from the environment, and a crafted one must not
		// clear PATH or anything else Upkeep did not set.
		const own = new Set(SWITCHES.map(([name]) => name));

		for (const name of earlier === "1" ? [NO_COMPOSITING] : earlier.split(",")) {
			if (own.has(name)) {
				env.unset(name);
			}
		}

		env.unset(SET_BY_UPKEEP);
	}

	if (gpu) {
		return gpu;
	}

	const set: Array<string> = [];

	for (const [name, value] of SWITCHES) {
		const own = name === NO_COMPOSITING ? OWN_COMPOSITING.some((n) => env.get(n) !== null) : env.get(name) !== null;

		if (!own && env.set(name, value)) {
			set.push(name);
		}
	}

	if (set.length > 0) {
		env.set(SET_BY_UPKEEP, set.join(","));
	}

	return gpu;
}
