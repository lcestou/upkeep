import { mkdirSync, watch } from "node:fs";
import type { Engine } from "../engine/engine";
import type { Paths } from "../engine/paths";
import { logError } from "./log";

/** The files another process (the command line, a hand edit) may change under a running Upkeep. */
const FILES = /^(apps\.toml|(state|extras|rows)\.json|history\.jsonl|webhook|github-token)$/;

/**
 * Has the engine take in what another process changed on disk, so the window, the tray and browser tabs show it without
 * a check. The folders are watched, not the files: each write replaces its file by rename. A burst is one look, waitMs
 * after its last write; one that comes during a check, a run or its summary waits for idle. A folder that cannot be watched (no
 * watches left) is logged, and the next check shows the change as before. looking() is true while a look, or the check it asked for, is under way.
 * shortcut: a watched folder deleted while Upkeep runs is not followed again until the next start.
 */
export function startFollow(
	paths: Paths,
	engine: Pick<Engine, "subscribe">,
	look: () => Promise<boolean>,
	waitMs = 300,
) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let behind = false;
	let looks = 0;

	const take = async () => {
		behind = false;
		looks++;

		try {
			behind = !(await look()) || behind;
		} catch (error) {
			logError("follow", error);
		} finally {
			looks--;
		}
	};

	const soon = () => {
		behind = true;
		clearTimeout(timer);
		timer = setTimeout(() => void take(), waitMs);
	};

	const stops = [
		engine.subscribe((e) => {
			if (behind && e.type === "run" && e.run.phase === "idle") {
				soon();
			}
		}),
		() => clearTimeout(timer),
	];

	for (const dir of [paths.config, paths.state, paths.cache]) {
		try {
			mkdirSync(dir, { recursive: true });

			const w = watch(dir, { persistent: false }, (_event, name) => {
				if (name !== null && FILES.test(name)) {
					soon();
				}
			});

			w.on("error", (error) => logError("follow", error));
			stops.push(() => w.close());
		} catch (error) {
			logError("follow", error);
		}
	}

	return {
		looking: () => looks > 0,
		stop: () => stops.forEach((stop) => stop()),
	};
}
