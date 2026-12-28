import { basename, dirname, join } from "node:path";
import { MESSAGES } from "../../shared/messages";
import type { AppSpec } from "../../shared/types";
import { expandHome } from "../paths";
import type { ProcessResult } from "../run";

/** Every file an install of this app writes: the dest itself, or each of an archive's bins beside it, after a folder app's folder. */
export function installedFiles(spec: AppSpec, dest: string, home: string): Array<string> {
	if (spec.kind !== "archive") {
		return [dest];
	}

	const bins = (spec.bins ?? []).map((b) => join(dirname(dest), binName(b, dest)));

	return spec.folder ? [expandHome(spec.folder, home), ...bins] : bins;
}

/** The name a bin installs under: its base name, or dest's for one with a * in it (ipatool-*-linux-amd64 is ipatool). */
export function binName(bin: string, dest: string): string {
	return basename(bin).includes("*") ? basename(dest) : basename(bin);
}

/**
 * Why tar or unzip could not open an archive, as a sentence: the program it hands xz, bzip2 or zstd to is missing on a minimal
 * system (Ubuntu's cloud image has no xz), which GNU tar reports as "xz: Cannot exec"; unpacker itself (unzip, tar)
 * missing is exit 127 from the runner. Anything else is couldNotExtract.
 */
export function unpackProblem(asset: string, r: ProcessResult, unpacker: string): string {
	const tool = r.code === 127 ? unpacker : /(\w+): Cannot exec/.exec(r.stderr)?.[1];

	return tool ? MESSAGES.archiveNeedsTool(asset, tool) : MESSAGES.couldNotExtract(asset);
}
