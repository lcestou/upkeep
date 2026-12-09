import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The file a package puts in Upkeep's app folder to say which package manager owns this copy (docs/updating-upkeep.md). */
export const MANAGED_FILE = "managed-by";

/**
 * The package manager that installed this copy, from the first line of the managed-by file in the app folder (the one
 * holding bin/ and Resources/), cut to 60 characters; null when there is no such file or it is empty, which is
 * Upkeep's own install. A copy a package manager owns never updates or uninstalls itself: its files are not its own.
 */
export function managedBy(appDir: string): string | null {
	let text: string;

	try {
		text = readFileSync(join(appDir, MANAGED_FILE), "utf8");
	} catch {
		return null;
	}

	const first = text.split("\n")[0]?.trim() ?? "";

	return first ? first.slice(0, 60) : null;
}
