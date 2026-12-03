// Electrobun's postPackage hook (electrobun.config.ts): runs after the release files are written to the artifact folder.
// It writes the update-v2 document that Upkeep 0.1.8 (Electrobun 2.0.6) reads, with the archive digest Electrobun 2.0.8
// moved to a checksum file (src/bun/update-v2.ts). release.sh, the arm64 workflow and the self-update trial read it too.
import { writeUpdateV2 } from "../src/bun/update-v2";

for (const file of writeUpdateV2(process.env.ELECTROBUN_ARTIFACT_DIR ?? "")) {
	console.log(`post-package: wrote ${file}`);
}
