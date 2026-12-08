// Electrobun's postBuild hook (electrobun.config.ts): runs after the app folder is built and before it is packed.
// It puts the tray library Upkeep carries, and what it links, beside the launcher (scripts/tray-libs.sh fetches them).
// Electrobun's native library links libayatana-appindicator3.so.1 by name and the launcher loads it before any app
// code runs, so on a system without it (Fedora Workstation, Silverblue, Bazzite) Upkeep would not start at all. The
// launcher's LD_LIBRARY_PATH is its own bin folder, which is why they go there and not in the app's resources. Copy
// targets outside the app's resources are refused by the build, hence a hook.
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CATALOGUE_PACK } from "../src/engine/manifest";

const buildDir = process.env.ELECTROBUN_BUILD_DIR ?? "";

// ELF e_machine, at byte 18: the launcher's own architecture picks the libraries, so a build never gets the other's.
const MACHINES = new Map([
	[0x3e, "x64"],
	[0xb7, "arm64"],
]);

// The app folder is the one holding the launcher: Upkeep, or Upkeep-dev for a dev build.
const bins = readdirSync(buildDir)
	.map((d) => join(buildDir, d, "bin"))
	.filter((b) => existsSync(join(b, "launcher")));

if (bins.length === 0) {
	throw new Error(`post-build: no app folder with bin/launcher in ${buildDir}`);
}

for (const bin of bins) {
	const machine = readFileSync(join(bin, "launcher")).readUInt16LE(18);
	const arch = MACHINES.get(machine);

	if (!arch) {
		throw new Error(`post-build: launcher machine 0x${machine.toString(16)} has no tray libraries`);
	}

	const libs = join(import.meta.dir, "../vendor/tray-libs", `linux-${arch}`);

	for (const lib of readdirSync(libs)) {
		copyFileSync(join(libs, lib), join(bin, lib));
	}

	console.log(`post-build: tray libraries (${arch}) copied to ${bin}`);
}

// The catalogue ships as one file: the installer and Upkeep's own update flush every file they write to disk, and at
// about 4 ms each the 3,000 single tables made an install take 15 s more (2026-12-08). loadCatalogue reads the pack.
for (const bin of bins) {
	const dir = join(bin, "../Resources/app/catalogue");

	const tables = readdirSync(dir)
		.filter((n) => n.endsWith(".toml"))
		.toSorted();

	if (tables.includes(CATALOGUE_PACK)) {
		throw new Error(`post-build: catalogue/${CATALOGUE_PACK} is the pack's own name, not an app's`);
	}

	writeFileSync(
		join(dir, CATALOGUE_PACK),
		tables.map((n) => readFileSync(join(dir, n), "utf8").trimEnd()).join("\n\n") + "\n",
	);

	for (const n of tables) {
		rmSync(join(dir, n));
	}

	console.log(`post-build: ${tables.length} catalogue tables packed into ${CATALOGUE_PACK}`);
}
