import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	chmodSync,
	cpSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { restoreBackup, takeBackup } from "./backup";
import { realRun, tempHome } from "./testkit";

// The copies went from cpSync to fs/promises cp so a big folder never stalls the main process. These pin that the
// awaited copy keeps what the synchronous one kept, with each call's own options, against cpSync itself.

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("backup-copy");
});

afterEach(() => t.cleanup());

const OLD = new Date("2020-01-02T00:00:00.000Z");

/** A folder with what a copy can get wrong: links of each kind, modes, an empty and a private folder, dotfiles, an old file time. */
function fixture(root: string): string {
	mkdirSync(join(root, "bin"), { recursive: true });
	mkdirSync(join(root, "empty"));
	mkdirSync(join(root, "private"));
	writeFileSync(join(root, "private", "key"), "k");
	chmodSync(join(root, "private"), 0o700);
	writeFileSync(join(root, "bin", "tool"), "#!/bin/sh\necho tool\n");
	chmodSync(join(root, "bin", "tool"), 0o755);
	writeFileSync(join(root, ".hidden"), "dot");
	chmodSync(join(root, ".hidden"), 0o600);
	writeFileSync(join(root, "readonly"), "ro");
	chmodSync(join(root, "readonly"), 0o444);
	symlinkSync("bin/tool", join(root, "relative"));
	symlinkSync(join(root, "bin"), join(root, "absolute"));
	symlinkSync("nowhere", join(root, "dangling"));
	utimesSync(join(root, "bin", "tool"), OLD, OLD);

	return root;
}

/** Each entry under root as one line: type, mode, link target or bytes, and the file's mtime when times counts. */
function listing(root: string, times: boolean, rel = "", out: Array<string> = []): Array<string> {
	for (const name of readdirSync(join(root, rel)).toSorted()) {
		const r = join(rel, name);
		const p = join(root, r);
		const st = lstatSync(p);
		const mode = (st.mode & 0o7777).toString(8);

		if (st.isSymbolicLink()) {
			out.push(`${r} link ${readlinkSync(p)}`);
		} else if (st.isDirectory()) {
			out.push(`${r} dir ${mode}`);
			listing(root, times, r, out);
		} else {
			out.push(`${r} file ${mode} ${readFileSync(p, "utf8")}${times ? ` ${st.mtimeMs}` : ""}`);
		}
	}

	return out;
}

test("a folder app's point is the copy cpSync made: links as links, modes, empty and private folders, dotfiles", async () => {
	const app = fixture(join(t.paths.home, "apps/tool"));
	cpSync(app, join(t.dir, "oracle"), { recursive: true, verbatimSymlinks: true });
	await takeBackup(t.paths, { key: "tool" }, "1.0", [app], "2026-11-01T10:00:00.000Z");
	const copy = join(t.paths.data, "backups/tool/1.0/folder-tool");
	expect(listing(copy, false)).toEqual(listing(join(t.dir, "oracle"), false));
	expect(listing(copy, false)).toContain("relative link bin/tool");
	expect(listing(copy, false)).toContain("dangling link nowhere");
	expect(listing(copy, false)).toContain("bin/tool file 755 #!/bin/sh\necho tool\n");
});

test("saved settings are the copy cpSync made with their times kept", async () => {
	const settings = fixture(join(t.paths.home, ".config/tool"));
	const bin = join(t.dir, "tool");
	writeFileSync(bin, "t");
	cpSync(settings, join(t.dir, "oracle"), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
	await takeBackup(t.paths, { key: "tool", keep_with_restore: ["~/.config/tool"] }, "1.0", [bin], "x");
	const copy = join(t.paths.data, "backups/tool/1.0/upkeep-config/0");
	expect(listing(copy, true)).toEqual(listing(join(t.dir, "oracle"), true));
	expect(lstatSync(join(copy, "bin/tool")).mtimeMs).toBe(OLD.getTime());
});

test("restoring a folder app puts back the copy cpSync would, and settings with their times", async () => {
	const app = fixture(join(t.paths.home, "apps/tool"));
	const settings = fixture(join(t.paths.home, ".config/tool"));
	cpSync(app, join(t.dir, "app-oracle"), { recursive: true, verbatimSymlinks: true });
	cpSync(settings, join(t.dir, "settings-oracle"), {
		recursive: true,
		verbatimSymlinks: true,
		preserveTimestamps: true,
	});
	const spec = { key: "tool", keep_with_restore: ["~/.config/tool"] };
	await takeBackup(t.paths, spec, "1.0", [app], "x");
	writeFileSync(join(app, "bin", "tool"), "new");
	writeFileSync(join(settings, ".hidden"), "changed");
	expect(await restoreBackup(t.paths, spec, "1.0", realRun(t.paths), spec.keep_with_restore)).toEqual({ ok: true });
	// The absolute link names the live folder, so it reads the same after the swap.
	expect(listing(app, false)).toEqual(listing(join(t.dir, "app-oracle"), false));
	expect(listing(settings, true)).toEqual(listing(join(t.dir, "settings-oracle"), true));
});
