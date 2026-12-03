import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../engine/manifest";

/**
 * Writes `<prefix>-update-v2.json` beside each `<prefix>-update.json` in a build's artifact folder, from that file and
 * its `<prefix>-checksum.json`. Electrobun 2.0.8 writes the archive digest to the checksum file and no v2 document;
 * Upkeep 0.1.8 (Electrobun 2.0.6) asks for the v2 document first and checks the archive digest only when it finds one,
 * so without it that copy would update unchecked. The shape is 2.0.6's own: the update document with `tarSha256` and
 * `tarSize` added to `artifact`. Throws when a checksum file is missing, malformed or names another build, so a release
 * never goes out with a v2 document that would send old copies a wrong digest; every document is checked before any is
 * written, so a throw leaves none. An empty dir (the hook run without Electrobun's artifact folder) throws too. Returns
 * the files written.
 */
export function writeUpdateV2(dir: string): Array<string> {
	if (!dir) {
		throw new Error("update-v2: no artifact folder (ELECTROBUN_ARTIFACT_DIR is not set)");
	}

	const out: Array<[string, string]> = [];

	for (const name of readdirSync(dir)) {
		const prefix = name.endsWith("-update.json") ? name.slice(0, -"-update.json".length) : "";

		if (!prefix) {
			continue;
		}

		const update: unknown = JSON.parse(readFileSync(join(dir, name), "utf8"));
		const sum: unknown = JSON.parse(readFileSync(join(dir, `${prefix}-checksum.json`), "utf8"));

		if (!isRecord(update) || !isRecord(update.artifact) || !isRecord(sum)) {
			throw new Error(`update-v2: ${name} or its checksum file is not an object`);
		}

		if (typeof update.hash !== "string" || update.hash !== sum.hash) {
			throw new Error(`update-v2: ${name} and ${prefix}-checksum.json name different builds`);
		}

		const { tarSha256, tarSize } = sum;

		// The checks 2.0.6 applies; a document that fails them would stop every 0.1.8 copy from updating.
		if (
			typeof tarSha256 !== "string" ||
			!/^[a-f0-9]{64}$/.test(tarSha256) ||
			!Number.isSafeInteger(tarSize) ||
			Number(tarSize) <= 0
		) {
			throw new Error(`update-v2: ${prefix}-checksum.json has no valid tarSha256 and tarSize`);
		}

		out.push([
			join(dir, `${prefix}-update-v2.json`),
			JSON.stringify({ ...update, artifact: { ...update.artifact, tarSha256, tarSize } }),
		]);
	}

	for (const [file, text] of out) {
		writeFileSync(file, text);
	}

	return out.map(([file]) => file);
}
