import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autostartEntry, autostartFile, syncAutostart, syncMenuExec, tidyShortcuts } from "./autostart";
import { entryArgv } from "./self-shim";

const dirs: Array<string> = [];

function configDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "upkeep-autostart-"));
	dirs.push(dir);

	return join(dir, ".config", "upkeep");
}

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the entry sits beside Upkeep's config directory, under autostart", () => {
	expect(autostartFile("/h/.config/upkeep")).toBe("/h/.config/autostart/upkeep.desktop");
});

test("the entry starts the launcher in background mode through the environment", () => {
	const text = autostartEntry("/h/.local/share/dev.afk.upkeep/stable/app/bin/launcher", "/h/icon.png");
	expect(text).toContain('Exec=env UPKEEP_BACKGROUND=1 "/h/.local/share/dev.afk.upkeep/stable/app/bin/launcher"\n');
	expect(text).toContain("X-Upkeep-Managed=true\n");
	// A path with characters the Desktop Entry spec reserves is escaped for the quoted argument and then for the value.
	expect(autostartEntry('/x/a"b$c`d\\e%f', "/i")).toContain(
		'Exec=env UPKEEP_BACKGROUND=1 "/x/a\\\\"b\\\\$c\\\\`d\\\\\\\\e%%f"\n',
	);
	expect(text).toContain("Icon=/h/icon.png\n");
	expect(text).toContain("X-GNOME-Autostart-Delay=45\n");
	expect(text.startsWith("[Desktop Entry]\n")).toBe(true);
});

test("on writes the file once, off removes it, and neither repeats work", () => {
	const dir = configDir();
	const file = autostartFile(dir);
	expect(syncAutostart(dir, false, "/l", "/i")).toBe(false);
	expect(syncAutostart(dir, true, "/l", "/i")).toBe(true);
	expect(readFileSync(file, "utf8")).toBe(autostartEntry("/l", "/i"));
	expect(syncAutostart(dir, true, "/l", "/i")).toBe(false);
	// A moved install rewrites the entry.
	expect(syncAutostart(dir, true, "/elsewhere", "/i")).toBe(true);
	expect(readFileSync(file, "utf8")).toContain('"/elsewhere"');
	expect(syncAutostart(dir, false, "/l", "/i")).toBe(true);
	expect(existsSync(file)).toBe(false);
});

test("a login entry the owner wrote by hand is never rewritten or removed", () => {
	const dir = configDir();
	const file = autostartFile(dir);
	mkdirSync(join(dir, "..", "autostart"), { recursive: true });
	writeFileSync(file, "[Desktop Entry]\nExec=my-own-launcher\n");
	expect(syncAutostart(dir, false, "/l", "/i")).toBe(false);
	expect(syncAutostart(dir, true, "/l", "/i")).toBe(false);
	expect(readFileSync(file, "utf8")).toBe("[Desktop Entry]\nExec=my-own-launcher\n");
});

test("an entry can start Upkeep through the start script, and what it writes runs with odd paths", () => {
	const dir = configDir();
	mkdirSync(dir, { recursive: true });
	const root = join(dir, 'a "quoted" $root `x`');
	const argv = entryArgv(root);
	const text = autostartEntry(argv, "/i");
	const exec = text.split("\n").find((l) => l.startsWith("Exec=")) ?? "";
	expect(exec.startsWith('Exec=env UPKEEP_BACKGROUND=1 "sh" "-c" "')).toBe(true);

	// Undo the two escapes a desktop entry applies, then let a shell read the line as the session would.
	const line = exec
		.slice("Exec=".length)
		.replaceAll("%%", "%")
		.replaceAll(String.raw`\\`, "\\");

	mkdirSync(join(root, "app", "bin"), { recursive: true });
	const log = join(dir, "started");
	writeFileSync(join(root, "app", "bin", "launcher"), `#!/bin/sh\necho "bg=$UPKEEP_BACKGROUND" >> "${log}"\n`, {
		mode: 0o755,
	});
	expect(Bun.spawnSync(["sh", "-c", line]).exitCode).toBe(0);
	expect(readFileSync(log, "utf8")).toBe("bg=1\n");
});

test("a plain root gives an Exec line with no escapes, which dex and every desktop read the same, and it starts", () => {
	const dir = configDir();
	const root = join(dir, "dev.afk.upkeep", "stable");

	const exec = (
		autostartEntry(entryArgv(root), "/i")
			.split("\n")
			.find((l) => l.startsWith("Exec=")) ?? ""
	).slice(5);

	expect(exec).not.toMatch(/[\\$`]/);
	mkdirSync(join(root, "app", "bin"), { recursive: true });
	const log = join(dir, "started");
	writeFileSync(join(root, "app", "bin", "launcher"), `#!/bin/sh\necho "bg=$UPKEEP_BACKGROUND" >> "${log}"\n`, {
		mode: 0o755,
	});
	expect(Bun.spawnSync(["sh", "-c", exec]).exitCode).toBe(0);
	expect(readFileSync(log, "utf8")).toBe("bg=1\n");
});

test("a menu entry's own Exec line is replaced once; the person's line, other sections and line endings are left alone", () => {
	const dir = configDir();
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "Upkeep.desktop");
	const launcher = "/h/stable/app/bin/launcher";
	const sync = (command: Array<string>) => syncMenuExec(file, command, launcher, "upkeep-start.sh");
	expect(sync(["sh", "-c", "x"])).toBe(false);
	// As the installer writes it: the line starts this install's launcher.
	writeFileSync(file, `[Desktop Entry]\nName=Upkeep\nExec=${launcher}\nIcon=/i\n`);
	expect(sync(["sh", "-c", 'echo "$0" upkeep-start.sh', "/root dir"])).toBe(true);
	const mine = String.raw`Exec="sh" "-c" "echo \\"\\$0\\" upkeep-start.sh" "/root dir"`;
	expect(readFileSync(file, "utf8")).toBe(`[Desktop Entry]\nName=Upkeep\n${mine}\nIcon=/i\n`);
	expect(sync(["sh", "-c", 'echo "$0" upkeep-start.sh', "/root dir"])).toBe(false);
	// A line that already runs the start script is Upkeep's too, and follows a moved install.
	expect(sync(["sh", "-c", "upkeep-start.sh", "/moved"])).toBe(true);

	// A line the person wrote themselves is never replaced, even when it wraps this install's launcher or
	// mentions the start script.
	for (const exec of [
		"env GDK_SCALE=2 /opt/my-upkeep-wrapper",
		`env GDK_SCALE=2 "${launcher}"`,
		`${launcher} --flag`,
		"/opt/run-upkeep-start.sh",
	]) {
		const theirs = `[Desktop Entry]\nName=Upkeep\nExec=${exec}\n`;
		writeFileSync(file, theirs);
		expect(sync(["sh"]), exec).toBe(false);
		expect(readFileSync(file, "utf8")).toBe(theirs);
	}

	// The installer quotes the path; both spellings are its line.
	writeFileSync(file, `[Desktop Entry]\nExec="${launcher}"\n`);
	expect(sync(["sh"])).toBe(true);

	// Only the main section's line: an action listed first keeps its own command.
	writeFileSync(
		file,
		`[Desktop Action Check]\nExec=${launcher} --check\n\n[Desktop Entry]\nName=Upkeep\nExec=${launcher}\n`,
	);
	expect(sync(["sh", "x"])).toBe(true);
	expect(readFileSync(file, "utf8")).toBe(
		`[Desktop Action Check]\nExec=${launcher} --check\n\n[Desktop Entry]\nName=Upkeep\nExec="sh" "x"\n`,
	);

	// Windows line endings stay as they were, on the changed line too.
	writeFileSync(file, `[Desktop Entry]\r\nName=Upkeep\r\nExec=${launcher}\r\nIcon=/i\r\n`);
	expect(sync(["sh"])).toBe(true);
	expect(readFileSync(file, "utf8")).toBe('[Desktop Entry]\r\nName=Upkeep\r\nExec="sh"\r\nIcon=/i\r\n');

	writeFileSync(file, "[Desktop Entry]\nName=Upkeep\n");
	expect(sync(["sh"])).toBe(false);
});

test("after an update, a shortcut that was absent and starts Upkeep goes; a kept one is pointed at the start script", () => {
	const dir = configDir();
	mkdirSync(join(dir, "Desktop"), { recursive: true });
	mkdirSync(join(dir, "Escritorio"), { recursive: true });
	const launcher = "/h/stable/app/bin/launcher";
	const command = ["sh", "-c", "upkeep-start.sh", "/h/stable"];
	const ours = `[Desktop Entry]\nName=Upkeep\nExec=${launcher}\n`;
	const created = join(dir, "Desktop", "Upkeep.desktop");
	const kept = join(dir, "Escritorio", "Upkeep.desktop");
	writeFileSync(created, ours);
	writeFileSync(kept, ours);
	const tidy = (absent: Array<string>) => tidyShortcuts([created, kept], absent, command, launcher, "upkeep-start.sh");

	expect(tidy([created, "/elsewhere/Upkeep.desktop"])).toEqual([
		`removed the desktop shortcut the update put back: ${created}`,
		`pointed the desktop shortcut at the start script: ${kept}`,
	]);
	expect(existsSync(created)).toBe(false);
	expect(readFileSync(kept, "utf8")).toContain('Exec="sh" "-c" "upkeep-start.sh" "/h/stable"\n');
	// Already pointed, and nothing absent: nothing more to do.
	expect(tidy([])).toEqual([]);

	// No record of what was absent: a shortcut the framework wrote again is only pointed, never removed.
	writeFileSync(created, ours);
	expect(tidy([])).toEqual([`pointed the desktop shortcut at the start script: ${created}`]);
	expect(existsSync(created)).toBe(true);

	// A desktop file of the person's own, absent before or not, is never touched.
	const theirs = "[Desktop Entry]\nName=Upkeep\nExec=env GDK_SCALE=2 /opt/my-upkeep\n";
	writeFileSync(created, theirs);
	expect(tidy([created])).toEqual([]);
	expect(readFileSync(created, "utf8")).toBe(theirs);
});
