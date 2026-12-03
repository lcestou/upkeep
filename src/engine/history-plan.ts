// What going back to before a run means, worked out from history rows alone. Pure: the engine reads and runs.
import type { AppSpec, GoBackItem, HistoryRow, RestorePoint } from "../shared/types";
import { canList, canRestore } from "./kinds/release";

/**
 * The version each app had just before the run, from rows newest first as readHistory gives them: the from of its first
 * updated or restored row in that run or after it, so a later run that changed the app again still counts. Failed,
 * rolled back and stopped rows changed nothing and are passed over. System and Cleanup rows have a colon in their key,
 * which no app key may hold, and are left out. Empty when the run is not in rows; a null version means the app was
 * first installed then.
 */
export function versionsBefore(
	rows: Array<HistoryRow>,
	runId: string,
): Map<string, { name: string; version: string | null }> {
	const out = new Map<string, { name: string; version: string | null }>();

	for (let i = rows.findLastIndex((r) => r.runId === runId); i >= 0; i--) {
		const r = rows[i];

		if (r && !r.key.includes(":") && !out.has(r.key) && changed(r)) {
			out.set(r.key, { name: r.name, version: r.from });
		}
	}

	return out;
}

/** True for a row that left another version installed; a restore that put the same version back changed nothing. */
const changed = (r: HistoryRow) => (r.result === "updated" || r.result === "restored") && r.from !== r.to;

/**
 * How an app gets version back, best first: a kept restore point of it (its settings come back only when the point kept
 * them); a command app's restore argv, which installs any version; the release downloaded again, for an app whose
 * releases can be listed (the engine still checks the tag exists). Anything else, a source build without that point
 * or an app with no release list, has no way.
 */
export function routeOf(
	spec: Pick<AppSpec, "kind" | "repo" | "dir" | "stage" | "restore">,
	version: string,
	points: Array<RestorePoint>,
): Pick<GoBackItem, "route" | "settingsStay" | "why"> {
	const point = points.find((p) => p.version === version);

	if (point) {
		return { route: "point", settingsStay: point.config !== true };
	}

	if (spec.kind === "command" && canRestore(spec)) {
		return { route: "command", settingsStay: true };
	}

	return canList(spec)
		? { route: "download", settingsStay: true }
		: { route: "none", settingsStay: false, why: "noWay" };
}
