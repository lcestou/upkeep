// Checks every catalogue table against its GitHub repo's latest release, with the engine's own release parser and asset
// pick. Read-only: GraphQL queries in batches of 50 repos, about 65 for the whole catalogue, plus one REST read per
// release that lists more than 100 files.
//
//   bun scripts/catalogue-fresh.ts [--out report.md] [--json report.json] [--max-broken N]
//
// The markdown report goes to --out, else stdout. --json writes the full findings too, to its file, or to stdout in
// place of the markdown when the file is "-".
//
// Token: GITHUB_TOKEN, else `gh auth token`. Exit 2 when an owner is gone (security), 1 when more than N tables are
// broken or unchecked (N defaults to 0), 0 otherwise, 3 when the check could not run at all. docs/catalogue.md.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { checkCatalogue, exitCode, markdown } from "../src/engine/catalogue-fresh";
import { loadCatalogue } from "../src/engine/manifest";

/** gh's token, or "" when gh is missing or logged out. */
function ghToken(): string {
	try {
		const r = Bun.spawnSync(["gh", "auth", "token"]);

		return r.exitCode === 0 ? r.stdout.toString().trim() : "";
	} catch {
		return "";
	}
}

/** Runs the check and writes the report; the exit code, or 3 when there is no token or the catalogue does not load. */
async function main(): Promise<number> {
	const { values } = parseArgs({
		options: { out: { type: "string" }, json: { type: "string" }, "max-broken": { type: "string" } },
	});

	const maxBroken = Number(values["max-broken"] ?? "0");

	if (!Number.isInteger(maxBroken) || maxBroken < 0) {
		console.error("--max-broken takes a whole number, 0 or more.");

		return 3;
	}

	const token = process.env.GITHUB_TOKEN || ghToken();

	if (!token) {
		console.error("No GitHub token: set GITHUB_TOKEN or log in with `gh auth login`. GraphQL needs one.");

		return 3;
	}

	const { apps, errors } = loadCatalogue(join(import.meta.dir, "../catalogue"));

	if (errors.length > 0) {
		console.error(errors.join("\n"));

		return 3;
	}

	// A missing or unreadable catalogue/ loads as no tables and no errors; a run that checked nothing is not a pass.
	if (apps.length === 0) {
		console.error("No catalogue tables found.");

		return 3;
	}

	const report = await checkCatalogue(apps, { fetch, token });
	const data = `${JSON.stringify(report, null, "\t")}\n`;

	if (values.json === "-") {
		process.stdout.write(data);
	} else if (values.json) {
		writeFileSync(values.json, data);
	}

	if (values.out) {
		writeFileSync(values.out, markdown(report));
	} else if (values.json !== "-") {
		process.stdout.write(markdown(report));
	}

	return exitCode(report, maxBroken);
}

try {
	process.exitCode = await main();
} catch (error) {
	console.error(error);
	process.exitCode = 3;
}
