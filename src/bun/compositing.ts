/** WebKitGTK's switch for compositing on the processor: set, its web process holds no graphics memory. Named only here. */
export const NO_COMPOSITING = "WEBKIT_DISABLE_COMPOSITING_MODE";

/** Set beside NO_COMPOSITING when Upkeep set it, so a copy of Upkeep that inherits both knows the value is not the person's. */
export const SET_BY_UPKEEP = "UPKEEP_SET_COMPOSITING";

/** The person's own compositing choices: either one set means Upkeep leaves the environment as it is. */
const OWN_CHOICES = [NO_COMPOSITING, "WEBKIT_FORCE_COMPOSITING_MODE"];

/** Reads and writes the C environment WebKit reads (cEnv, setCEnv and unsetCEnv in production, a map in tests). */
export type CEnvAccess = {
	get: (name: string) => string | null;
	set: (name: string, value: string) => boolean;
	unset: (name: string) => void;
};

/**
 * Turns WebKit's graphics-card compositing off unless the hardware acceleration setting is on. It must run before the
 * first window opens: WebKit reads the variable once, when its first view starts, so a later change waits for the
 * next start. A setting that cannot be read counts as off. A compositing variable the person set is left alone, even
 * when it disagrees with the setting; one an earlier Upkeep set (a restart after its own update starts from its
 * environment) is cleared first, so the new copy follows the setting as it is now. Returns the setting as read, which
 * the window reports as gpuAtStart.
 */
export function applyAcceleration(readGpu: () => boolean, env: CEnvAccess): boolean {
	let gpu: boolean;

	try {
		gpu = readGpu();
	} catch {
		gpu = false;
	}

	if (env.get(SET_BY_UPKEEP) !== null) {
		env.unset(NO_COMPOSITING);
		env.unset(SET_BY_UPKEEP);
	}

	if (!gpu && !OWN_CHOICES.some((name) => env.get(name) !== null)) {
		env.set(NO_COMPOSITING, "1");
		env.set(SET_BY_UPKEEP, "1");
	}

	return gpu;
}
