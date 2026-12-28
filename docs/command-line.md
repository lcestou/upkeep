# Command line

Settings has **Add the upkeep command**, off until you turn it on. It writes a small script to `~/.local/bin/upkeep` that runs the command line with the installed Upkeep's own Bun, and turning the switch off removes it. A file already called `upkeep` there that Upkeep did not write, or a link, is never changed or removed; the switch then does nothing. `~/.local/bin` is on the `PATH` of most desktops once it exists; if `upkeep` is not found, log out and in once, or add the folder to `PATH`. The script outlives Upkeep's own updates. After Upkeep is uninstalled it prints where Upkeep used to be and exits 127; delete the file then.

From a checkout of this repo, `bun run cli` takes the same commands as `upkeep`.

```sh
upkeep check                 # one line per app: OK, UPDATE, HELD, SKIP or BROKEN
upkeep check --json          # the same as JSON, one app per line
upkeep status                # what the last check found, without checking: no network, nothing installed
upkeep status --metrics      # the same numbers in Prometheus text format
upkeep install fd zen        # install named apps, even inside the release wait set in Settings
upkeep install --all         # everything that is ready (a release still inside the wait is not)
upkeep install --auto        # only apps marked auto
upkeep install --all --then poweroff   # shut the PC down after, only if every app updated
upkeep restore fd            # put back the newest restore point
upkeep restore fd 10.2.0     # put back the restore point of that version
upkeep history
upkeep recover               # finish or undo an interrupted update; for an app of one program, how to go back
upkeep list                  # the apps in apps.toml, without a check
upkeep add sharkdp/fd        # add an app: a catalogue name, a repo, a GitHub, GitLab or Codeberg link, or a file
upkeep remove fd             # take it off the list; the app itself stays installed
upkeep hold fd on            # hold its updates; "off" releases a hold, also one Upkeep put on a changed release
upkeep pause fd 14           # pause its updates for 1 to 365 days, then offer them again by themselves; "off" ends it now
upkeep export upkeep.json    # settings and app list as one file (to stdout without a name)
upkeep import upkeep.json    # replace them from such a file; add --yes when its apps run commands
```

With Settings' **Hold automatic app updates on mobile data or battery** on, `install --auto` installs nothing while NetworkManager says the connection is metered or UPower says the machine is on battery: it prints `Automatic updates wait: the connection is metered.` (or `on battery.`) and exits 0; nothing retries it, so run it again later from your own timer. In the window and the tray, Upkeep tries the waiting apps again after each scheduled check until they install. `--json` prints `{"started": false, "wait": "metered", "reason": …}`. Installing named apps or `--all` never waits.

During `upkeep install`, the first Ctrl-C (or SIGTERM, or closing the terminal, which sends SIGHUP) is Stop now: Upkeep prints "Stopping: putting fd back. Press Ctrl-C again to quit at once, which can leave fd half-installed.", puts the app back as the window's Stop now does, and the apps behind it do not start. A step it must wait out prints what it waits for. A second Ctrl-C quits without putting the app back: it ends the step in progress (TERM, then KILL five seconds later) and exits. A step that runs as root (`sudo dpkg -i`, `sudo make install`) cannot be ended from there, so it keeps running, and Upkeep says so; run `upkeep recover` once it has finished. Ctrl-C during the check before an install quits at once, since nothing has changed yet. If the install starts by finishing or undoing an earlier interrupted update, a Ctrl-C then waits for that to end and installs nothing; a second one quits in the middle of it, and `upkeep recover` takes it up again. `recover` puts back a source build, or an app of several programs that was cut off between two of them; for any other app that was cut off it names the app and the `upkeep restore` command that brings the old version back, and exits 1.

During `upkeep restore`, the first Ctrl-C lets the restore end, because an app stopped half way is of two versions. A second one quits at once; run `upkeep recover` then.

`--then suspend` or `--then poweroff` asks logind to suspend or shut down the PC once the install ends, and only when every app it ran ended updated. It prints `Shutting down in 60 s. Press Ctrl-C to cancel.` (or `Suspending in 60 s.`) and waits. Ctrl-C, SIGTERM or SIGHUP during that wait cancels it and leaves the PC on. When an app failed, was stopped, or nothing was installed (automatic apps waiting for mains power included), it prints `Not shutting down: not every app updated.` and does nothing else. logind may ask for a password first, as it would for the desktop's own Shut Down. If it refuses, the command prints what it said and exits 1. Any other value after `--then` is a usage error, and nothing is installed.

With **Wait before offering a new release** on in Settings, a release younger than the wait is a HELD line, `(offered from 2026-11-27)` with the local day. Naming the app (`upkeep install zen`) installs it at once, as Install now anyway does in the window; `--all` and `--auto` leave it waiting. When the wait runs out, the window's row turns Ready and the ready notice goes out on its own, but an app marked to install automatically installs the next time Upkeep starts in the tray, or at the next `upkeep install --auto`, not at that moment.

`upkeep restore fd` also skips the newest version, so the next `install --all` or `--auto` does not bring it straight back: `check` shows `(skipping 10.3.0)` until a newer release comes out, and `upkeep install fd` leaves it too. To take the skipped version after all, run `upkeep restore fd 10.3.0` while its restore point is kept, or press **Stop skipping** in the app's pane. A `.deb`, `.rpm` or source app keeps no such point. Without the window, export the setup, delete the app's line under `"skip"` and import that file.

`check` exits 0; an app it could not check is a SKIP line, not a failure. One that is not installed is a SKIP line too, but has no line under `--json`. One that was installed here and whose file is gone says where it was (`Not found at ~/.local/bin/fd.`), and has a line under `--json` with `"status": "missing"`. A table `apps.toml` cannot read is named after the rows (`apps.toml: …`, as `list` names it) and makes `check` exit 1. `install` exits 0 when every app it ran ended updated, and 1 when there was nothing to install (it prints `Nothing to install.`), so a timer that runs `install --auto` sees 1 on a day without updates. An app you update by hand is an UPDATE line in `check`, but `install` never runs it. Every other command exits 0 when it did what was asked and 1 when it did not, and prints why. A name `install` does not find in the list exits 1. A command Upkeep cannot read (an unknown command or option, a bad `--then` or a `pause` outside 1 to 365 days) does nothing, exits 2 and prints the usage or the reason. `upkeep --help` prints the usage and exits 0.

## Status for a home server or a panel

`upkeep status` prints what the last check found, read from what Upkeep saved after it: when it ran, how many apps are up to date, ready, held and failing, each ready, held and failing app with its versions and the row's reason (a held app's line reads as `check` prints it, with a pause's end, a skipped version or a release wait's end, and why Upkeep held it itself), an up-to-date app whose row says something (a bad version it kept clear of) as a `NOTE` line, whether an install, restore or import is under way (another process holds the run lock), and Upkeep's version. It never uses the network and never starts a check, so it is cheap enough for a panel widget that runs it every few seconds. Apps an install updated count as up to date at once, before the next check. Before the first check it prints `No check has run yet.` and exits 1; otherwise it exits 0.

```text
Upkeep 0.1.9
Last check: 2026-11-25T10:00:00.000Z
12 apps: 10 up to date, 1 ready, 1 held, 0 failing
  UPDATE: fd 10.2.0 -> 10.3.0
  HELD:   Zen Browser 1.17b -> 1.18b
```

`--json` prints one object: `{"version", "checkedAt", "running", "counts": {"apps", "upToDate", "ready", "manual", "held", "failing", "unchecked"}, "ready", "manual", "held", "failing", "noted", "unchecked", "watch"}`, each list holding `{"key", "name", "installed", "latest"}` with `"detail"` when the row has a reason, and a held app also `"paused"`, `"skipped"` or `"settles"` when one holds it. An app whose waiting update fixes a security problem also has `"security": {"ids": [{"id", "url"}]}`, its text line ends with `(security fix: CVE-…)`, or `(security fix)` when only its release notes say so, and `--metrics` counts such apps in `upkeep_security_fixes`. A paused app counts as held. An update you run by hand (a manual app) is not ready, as in the window: it has its own count, a `BY HAND:` line, `"manual"` under `--json` and `upkeep_apps{state="manual"}`. An app in `apps.toml` that the last check left no row for (added since, or found not installed), or whose file is not at its path any more, counts in `apps` and as `unchecked`, listed by key and name; the text line then ends with "N not checked yet or not installed", and `--metrics` has `upkeep_apps{state="unchecked"}`. `checkedAt` is `null` before the first check. `"watch"` lists each app with a sign since Upkeep updated it, as `{"key", "name", "installed", "watch": {"sign", "from", "to", "at"}}` with `"crashes"` for a crash sign; the text prints a `WATCH:` line for each (see [watching an app after an update](app-list.md#watching-an-app-after-an-update)).

`--metrics` prints the same numbers in Prometheus's text format and always exits 0 (before the first check, `upkeep_last_check_timestamp_seconds` is 0):

```text
upkeep_info{version="0.1.9"} 1
upkeep_last_check_timestamp_seconds 1795600800
upkeep_run_in_progress 0
upkeep_apps{state="up_to_date"} 10
upkeep_apps{state="ready"} 1
upkeep_apps{state="held"} 1
upkeep_apps{state="failing"} 0
upkeep_security_fixes 0
upkeep_update_ready{app="fd",installed="10.2.0",latest="10.3.0"} 1
```

For node_exporter's textfile collector, write the file from a timer of your own and rename it into place, so the collector never reads half of it. The folder is whatever `--collector.textfile.directory` names on your machine; it must be writable by you:

```sh
upkeep status --metrics > /var/lib/node_exporter/textfile/upkeep.prom.tmp \
  && mv /var/lib/node_exporter/textfile/upkeep.prom.tmp /var/lib/node_exporter/textfile/upkeep.prom
```

`upkeep_update_ready` exists only while an app is ready, so an alert on it clears once the update is in. An alert on a stale check can use `time() - upkeep_last_check_timestamp_seconds`. The numbers are as fresh as the last check: Upkeep in the tray checks on the schedule set in Settings, and `upkeep check` from a timer does the same without the window.

## For scripts and agents

Every command takes `--json` and then prints one JSON value per line instead of text: `check` and `list` an app each, `status` one object, `install` each engine event, `history` each run, `export` the document itself on one line (or, writing a file, `{"ok", "file"}`), and `add`, `remove`, `hold`, `pause`, `restore`, `recover` and `import` one answer object. A `HELD` line from `check` says `(paused until <day>)` for a paused app and ends with the reason when Upkeep held the app itself, and each `history` line of an update ends with how its download was checked. An agent can manage Upkeep with these alone and never has to edit a file:

- `add` writes only a sure match: a catalogue app by its name, a repo, a link, or a file that names its source. A file whose repo could only be guessed from its name is named in the answer (`candidate`) and not added; add that repo by name instead.
- `export` writes one file: `{"upkeep": 1, "exportedAt", "apps", "settings", "skip", "hold", "pause", "auto", "extras"}`, where `apps` is `apps.toml` as written, comments included, and `upkeep` is the format's version. Restore points, history and run state stay on the machine.
- `import` reads the whole file before it writes anything. It refuses a file of another format version and a list with any table that does not load, and refuses while an install runs. It keeps each file it replaces beside it as `<file>.pre-import-<time>`, and if a write fails midway it puts them back and removes any file the import created, or names each file it could not put back and where its copy is. Skips, holds and pauses are kept only for apps the new list has (a pause only holds an app back, so it comes in without asking), and a pre-release switch is never taken from the file (an app whose table matches the one here keeps this machine's); a setting out of range reads as its default. A list with any app whose table makes Upkeep run a command or act for it (`check`, `update`, `restore`, `restart`, `relaunch`, a source build's steps, git moves of its `dir`, services, tests and HTTP checks, its `place` and `config` writes, the settings in `keep_with_restore`, any install as root: every `deb` and `rpm` and any table with `sudo`, and `version_args` other than one plain token such as `["version"]` on a `dest` under home) writes nothing without `--yes`: it prints each such app with where its code comes from and every command it runs, and exits 1, or under `--json` answers `{"ok": false, "ask": {"apps": [{"key", "name", "commands"}], "plain", "turnsOn", "turnsOff"}}`, where `plain` counts the apps that only install their release files, without root. A file that turns on a setting or extra that is off here (Notify, Start at login, Update Upkeep automatically, the upkeep command, Read release notes with a model, Except security fixes, Show system updates, installing them and the snapshot before them, Cleanup and its developer caches) asks the same way, listing each one (`"turnsOn"` under `--json`). So does a file that turns off **Hold automatic app updates on mobile data or battery** where it is on here (`"turnsOff"`), since that lets automatic updates run, and a file that shortens **Wait before offering a new release** (`"waitDays": {"from", "to"}`). An export never carries the notice address (see [Notices to a web address](window.md#notices-to-a-web-address)) or the GitHub token or the notes reader's key, but a file written by hand may name an address in `"webhook"`: when it differs from this machine's, the import prints where it sends and asks (`"webhook"` under `--json`), since it would start sending the app list there. Only its scheme, host and port are shown; user info and any path, query or fragment show as `…` (`https://ntfy.sh/…`), since a token can sit in any of them, as a Discord or Slack webhook keeps its own in the path. The refusal of an unsafe address masks it the same way. An address that is not https, or http to a host off this computer and the home network, is refused with the whole file. Turning anything else off, or changing a neutral choice (language, window frame, check interval, restore points to keep), does not ask. With `--yes` it prints the same list, then the result. Automatic installs come in off for every app that is not on this machine's list with the same table, release apps too, since a shared file chooses each app's repo; an app whose table matches the one here keeps this machine's pick, never the file's, so no import turns an automatic install on. The answer names those apps (`autoOff`); turn them on again per app. A list whose apps only install their release files, without root, imports in one step. The window asks the same question before it writes.

An open window, the tray and signed-in browser tabs show what the command line or a hand edit of `apps.toml` changed within about a second, or once a check or run there is over and its summary is closed with **Done**. While `apps.toml` has an error they keep what they had. `import` holds the run lock, so it never lands during an install; it can still race an app added in the window at the same moment, and the later write wins.

The command line works on this computer only and opens no port. To use Upkeep from another device, turn on [browser access](browser-access.md): it serves the window to a signed-in browser, and that page says what a browser can and cannot do. Some things stay in the window on the PC, such as adding an app, updating Upkeep itself and switching System installs on; the browser-access guide lists them.
