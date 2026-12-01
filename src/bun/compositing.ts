/** WebKitGTK's switch for compositing on the processor: set, its web process holds no graphics memory. Named only here. */
export const NO_COMPOSITING = "WEBKIT_DISABLE_COMPOSITING_MODE";

/**
 * Set beside the switches Upkeep set, naming them comma-separated, so a copy of Upkeep that inherits them (a restart
 * after its own update starts from its environment) knows they are not the person's. "1", from a copy before the list,
 * means NO_COMPOSITING alone.
 */
export const SET_BY_UPKEEP = "UPKEEP_SET_COMPOSITING";

/**
 * glvnd's list of EGL vendor files, and Mesa's, where Debian, Ubuntu, Fedora and Arch put it. Pointing the list at
 * Mesa alone keeps the graphics card's own EGL out of Upkeep's processes: its libraries and the few MiB of card
 * memory it holds the moment it starts. Only used when the file exists: with no EGL at all WebKit draws a blank page.
 */
export const EGL_VENDORS = "__EGL_VENDOR_LIBRARY_FILENAMES";
export const MESA_EGL = "/usr/share/glvnd/egl_vendor.d/50_mesa.json";

/** The person's own compositing choices: either one set means Upkeep leaves compositing as it is. */
const OWN_COMPOSITING = [NO_COMPOSITING, "WEBKIT_FORCE_COMPOSITING_MODE"];

/** Reads and writes the C environment WebKit reads (cEnv, setCEnv and unsetCEnv in production, a map in tests). */
export type CEnvAccess = {
	get: (name: string) => string | null;
	set: (name: string, value: string) => boolean;
	unset: (name: string) => void;
};

/**
 * The switches set while acceleration is off, each skipped when the person set that variable. WebKit's DMA-BUF
 * renderer and GTK's GL context are both graphics-card paths a processor-drawn window never uses; together they
 * hold about 30 MB in the tray before the first window (measured 2026-12-01).
 */
function switches(mesaEgl: string | null): Array<[string, string]> {
	const out: Array<[string, string]> = [
		[NO_COMPOSITING, "1"],
		["WEBKIT_DISABLE_DMABUF_RENDERER", "1"],
		["GDK_GL", "disable"],
	];

	if (mesaEgl) {
		out.push([EGL_VENDORS, mesaEgl]);
	}

	return out;
}

/**
 * Keeps Upkeep off the graphics card unless the hardware acceleration setting is on: compositing on the processor,
 * no DMA-BUF renderer, no GTK GL context, and EGL from Mesa alone where `mesaEgl` names Mesa's vendor file. It must run
 * before the first window opens: WebKit and GTK read these once, so a later change waits for the next start. A
 * setting that cannot be read counts as off. A variable the person set is left alone, even when it disagrees with the
 * setting; ones an earlier Upkeep set are cleared first, so the new copy follows the setting as it is now. Returns the
 * setting as read, which the window reports as gpuAtStart.
 */
export function applyAcceleration(readGpu: () => boolean, env: CEnvAccess, mesaEgl: string | null = null): boolean {
	let gpu: boolean;

	try {
		gpu = readGpu();
	} catch {
		gpu = false;
	}

	const earlier = env.get(SET_BY_UPKEEP);

	if (earlier !== null) {
		for (const name of earlier === "1" ? [NO_COMPOSITING] : earlier.split(",")) {
			env.unset(name);
		}

		env.unset(SET_BY_UPKEEP);
	}

	if (gpu) {
		return gpu;
	}

	const set: Array<string> = [];

	for (const [name, value] of switches(mesaEgl)) {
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
