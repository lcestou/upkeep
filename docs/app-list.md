# The app list

`~/.config/upkeep/apps.toml`. On first run it is copied from `manifest/apps.toml`, which holds no apps, so a new list starts empty and fills from Add app. Adding and removing in the window edits this file, one table at a time, and keeps the previous version as `apps.toml.bak`. You can also edit it by hand. One table per app:

```toml
[apps.fd]
name = "fd"
kind = "archive"
repo = "sharkdp/fd"
asset = 'x86_64-unknown-linux-gnu\.tar\.gz$'
dest = "~/.local/bin/fd"
bins = ["fd"]
```

| Kind             | What it installs                                                                                                                                                                                                                                                                                                                                                                                                    | Needs                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `appimage`       | one AppImage from a release, or from a vendor's update API that answers a version and a download (`latest = "json:<url>"`, https only in the catalogue)                                                                                                                                                                                                                                                             | `repo` or `latest`, `asset`, `dest`                            |
| `archive`        | binaries inside a release `.tar.gz`, `.tar.xz`, `.tar.bz2`, `.tar.zst` or `.zip` (a `*` in a `bins` name stands for a version)                                                                                                                                                                                                                                                                                      | `repo` or `latest`, `asset`, `dest`, `bins`                    |
| `file`           | a binary that is itself the release asset                                                                                                                                                                                                                                                                                                                                                                           | `repo` or `latest`, `asset`, `dest`                            |
| `deb`            | a `.deb` from a release, through `dpkg -i`                                                                                                                                                                                                                                                                                                                                                                          | `repo` or `latest`, `asset`, `dest`                            |
| `rpm`            | a `.rpm` from a release, through `rpm -U --oldpackage --replacepkgs`                                                                                                                                                                                                                                                                                                                                                | `repo` or `latest`, `asset`, `dest`                            |
| `source`         | a checkout or a clone of the release tag, built with your steps, restarted and tested                                                                                                                                                                                                                                                                                                                               | `build`, `check` or `dest`, `repo` or `latest`                 |
| `command`        | a tool that updates itself                                                                                                                                                                                                                                                                                                                                                                                          | `check`, `latest`, `update`, and `restore` for a restore point |
| `claude-plugins` | every plugin in Claude Code's registry, through `claude plugin update`. Its check asks each marketplace the plugins come from whether its branch moved, has Claude Code pull only those, and turns the row ready, naming the plugins, when a marketplace holds a newer version (or, for a plugin with no version, new commits in its own folder); it also runs on Run now and in background runs when `auto` is set | nothing beyond `name`                                          |
| `manual`         | tracked only: checked like a self-updating tool, and you run the update                                                                                                                                                                                                                                                                                                                                             | `check`, `latest`, `run`                                       |

Other fields: `version_args` (default `["--version"]`; a program that does not know that flag is asked with `version`), `meta_path` (read an AppImage's version from a metainfo, `.desktop` or `.json` file inside it instead of running it), `probe = false` (never run the program to ask its version, for one that opens its window or names no version when asked: the version is the one Upkeep installed, kept while the file is unchanged, and a copy put there some other way is offered the latest so installing it makes the version known), `folder` (an archive whose program needs the files around it, such as a `lib/` folder: the whole archive unpacks into this folder under home, swapped in by rename, and each `bins` entry is a path inside it, linked from `dest`'s directory; a restore point keeps the whole folder, without sockets and pipes, which hold no data; a file or folder of your own at the top of it, such as VS Code's `data`, stays through updates and restores, and an update that brings one with the same name stops and says so, or, when the app has updated itself since Upkeep installed it, goes on and keeps the old one beside it as `<name>.upkeep-kept` (in a folder 0.1.11 or earlier put in place, the first update may put the new one in instead, and yours is in the restore point); a change inside a file or folder that came with the app is replaced; a folder you moved to another disk behind a link stays there), `sudo`, `process` (the process name to look for when deciding whether the app is running), `auto` (install without asking when Upkeep starts in the tray, and with `upkeep install --auto`), `install_if_missing = true` (list the app under Ready to install while nothing is at `dest`; Add app writes it for an app you do not have yet, and a table without it stays out of the list, with a SKIP line in `upkeep check`, until its program is there; an app Upkeep has seen installed at `dest` keeps its row when the file goes, as Not found, until the file is back or you remove the app), `prerelease = true` (an AppImage, archive, file, `.deb` or `.rpm` with a `repo`: the check takes the highest version among the forge's ten newest releases that hold a file `asset` matches, pre-releases included, instead of the release the project marked latest; a repo that ships another product under the same releases is ranked by version too, so a precise `asset` keeps it out; a table of another kind, or without a `repo`, is refused when it loads; the switch Follow pre-releases in the app's pane sets the same thing for you and wins over the table), `note`, `bad_versions` with `bad_reason` (versions a check never offers, with the reason the row shows: see [the catalogue](catalogue.md)), `restart` (a command that restarts the app, such as `["systemctl", "restart", "rustdesk"]` for a service; `systemctl` asks for a password through the desktop's own prompt when it needs one) and `relaunch = true` (Upkeep may close the app and start `dest` again; it needs `process`, the name of the process it closes, which must be the app's own: the top processes with that name are asked to quit and their children go with them, so an interpreter's name such as `python` or `node` is refused). `icon`: a PNG or SVG file of up to 64 KB (`~/` allowed) or an icon name looked up in the hicolor theme and pixmaps folders, shown beside the name in the app's pane. Without it Upkeep shows the app's own icon when it finds one: an AppImage's built-in icon, or the icon of a menu entry that starts the installed program. When the release the project marked latest has no file `asset` matches (a Windows-only one, say), a check offers the newest stable one of the ten that does, and the app's pane says which release it passed over. With nothing newer to offer, a latest release that has another file for your machine is shown as a problem instead: its file was probably renamed, and `asset` needs a new pattern.

`keep_with_restore` names an app's settings and data, so they go back with an older version. Many apps rewrite their config the first time a new version starts, and the old version cannot read it afterwards. With this field, the config from before the update comes back too:

```toml
keep_with_restore = ["~/.config/tool", "~/.toolrc"]
```

- Before each update, Upkeep copies these paths into the restore point, beside the app's files. Links inside a folder stay links. A missing path is skipped.
- Some paths are left out of the point, with a line in the log: one over 200 MB, one that is itself a link (a dotfiles folder linked in; name the folder it points to), a mount point, and one that cannot be read. The update goes ahead either way. The copy is taken while the app may be running, so a file it writes at that moment can be caught half-written.
- Restoring the point from the row's details puts the app and these paths back together, and the window shows "with settings" beside such a point. Only the paths the table names at the time of the restore go back: a path you removed from the list stays as it is.
- While the app is running, that restore is refused with "Close <app> first": many apps save their settings when they quit and would write over the ones put back. A source build with `serve` units is stopped by the restore itself.
- The settings a restore replaces are moved first to `~/.local/share/upkeep/config-aside/<app>/<number>-<time>/`. The three made last are kept. If Upkeep is cut off in the instant between moving a folder aside and renaming the saved copy in, the folder is missing: the settings it replaced are whole in `config-aside`, and pressing Restore again finishes the restore. A restore from the window of an `appimage`, `archive`, `file` or `command` app also takes a restore point of the version it replaces, settings included, so pressing Restore on that point undoes it. A `deb`, `rpm` or `source` restore keeps no such point, so for those the replaced settings are only in `config-aside`.
- An automatic rollback puts settings back only when the new version ran: after it would not start, after Stop now ends an update once the new version's version check ran, or after a source build's services were stopped. When an install step failed before that, the settings are left as they are.
- Each path must be under your home and written `~/…`. Refused: home itself, a shared folder (`~/.config`, `~/.local`, `~/.local/share`, `~/.local/state`, `~/.local/bin`, `~/.cache`, `~/Desktop`, `~/Documents`, `~/Downloads`, `~/Music`, `~/Pictures`, `~/Public`, `~/Templates`, `~/Videos`), anything at or under Upkeep's own folders, `~/.local/share/applications`, `~/.config/autostart`, `~/.config/systemd`, `~/.ssh`, `~/.gnupg` or `~/.local/share/keyrings`, and any path with `..`. A folder inside a shared one, such as `~/Documents/notes`, is fine. Upkeep never touches a path the table does not name.
- It works for `appimage`, `archive`, `file`, `deb` and `rpm` apps, a `source` build with `dir` or `stage`, and a `command` app with `restore`. Other apps keep no restore points, so the field is refused there. Points holding settings are packed with zstd once older than the newest, whatever their kind.

`repo` says where the releases are:

- `owner/name` is a GitHub repo, as every table before forges had it.
- `gitlab.com/group/name` is a GitLab project, with as many groups as it has (`gitlab.com/group/sub/name`). Its files are the release's links, each named by the file it points at.
- `codeberg.org/owner/name` is a Codeberg repo, read through the Gitea and Forgejo API.
- Any other host needs `forge = "gitlab"` or `forge = "gitea"` (Gitea and Forgejo), such as `repo = "git.example.org/me/tool"` with `forge = "gitea"`. Only such a repo may carry `forge`.

Upkeep's GitHub token goes to GitHub only. GitLab lists no size or checksum for a release file, so its download must be at least 1 MiB, as a `json:` one without a `sha256hash` must; Gitea and Forgejo list the size. On any forge, a checksum file in the release (`SHA256SUMS`, `checksums.txt`, `<file>.sha256`, `latest-linux.yml`) holds the download to its hash when the forge lists none. If the file behind a tag Upkeep already offered changes, the row is held with the reason until you release the hold; a GitHub release marked immutable cannot change and is never held this way. For a GitHub repo, the first check also remembers the repo's numeric id, and later checks ask again while an update is on offer (an unchanged answer costs no budget). A rename or a transfer keeps the id, so Upkeep follows it and logs the move. When `owner/name` answers with a different repository (the repo was deleted and made again, or someone took the name after a rename), the row is held with "github.com/owner/name now belongs to a different repository than the one Upkeep first saw." Look at the repo before you release the hold: releasing it takes the repository now under that name as the one to follow. If you had also held the app yourself, the first Release hold lifts only your hold, and the row stays held for the repository until you release it again. Pointing the table's `repo` at another repo starts afresh: its ids are read anew, never compared with the old repo's. A source build clones from the same host. `commit` compares commits on GitHub only, so it needs a GitHub repo.

An `appimage`, `archive` or `file` app can read a vendor's update feed in place of `repo`: `latest = "json:<url>"`, an https address that answers JSON with the version (`version`, or `productVersion` where `version` is a commit, as in VS Code's feed) and the download (`downloadUrl` or `url`). A `sha256hash` in the answer holds the download to that hash; without one the download must be at least 1 MiB. A `command`, `manual` or `source` app takes only a version from such an answer, with `latest = "json:<https URL>#<field>"` naming the field that holds it (see [source-builds.md](source-builds.md)).

An `appimage`, `archive`, `file`, `deb` or `rpm` app whose project publishes no releases can read a plain download page instead: `latest = "links:https://example.org/downloads/"` in place of `repo`. Upkeep reads the page's links, resolves each against the page, matches `asset` against the file name each one points at, and takes the newest version a matching name holds (2.10 is newer than 2.9). Only https pages and links are read, and like a GitLab file each download must be at least 1 MiB. A `.deb` or `.rpm` keeps its restore point from the same page, when it still lists the installed version.

```toml
[apps.hello]
name = "GNU Hello"
kind = "archive"
latest = "links:https://ftp.gnu.org/gnu/hello/"
asset = '^hello-[0-9.]+\.tar\.gz$'
dest = "~/.local/bin/hello"
bins = ["hello"]
```

An AppImage that publishes a `.zsync` file at an address that never changes can be followed through it: `latest = "zsync:https://example.org/app/App-latest-x86_64.AppImage.zsync"` in place of `repo`. Upkeep reads only the file's header: `Filename` names the latest AppImage and holds its version, `URL` says where it is (resolved against the `.zsync` address) and `Length` is the size the download must have. `asset` is matched against `Filename`. Only `appimage` takes this source, since the address gives no older version to go back to; the restore point is the old file. Add app writes it for an AppImage whose update information is a `zsync|` address that is not a release file on GitHub, GitLab, Codeberg or a forge a table already names (a forge's package registry counts as such an address).

`asset` is a regular expression matched against the release's asset names. If it matches more than one, the app is listed under "Needs a look" until you narrow it. Anchor it with `^` when a project ships several variants.

`asset` is the pattern for an x86_64 machine. `asset_aarch64` is the same for an aarch64 (arm64) machine, and a table needs one of the two:

```toml
asset = 'x86_64-unknown-linux-gnu\.tar\.gz$'
asset_aarch64 = 'aarch64-unknown-linux-gnu\.tar\.gz$'
```

Upkeep reads the machine's architecture once at start and uses only that machine's pattern. An app added on an arm64 machine is written with `asset_aarch64`. A list moved to a machine of the other architecture (Export and Import) keeps its tables, and an app whose table has no pattern for that machine shows "The table for … names no release file for … machines." instead of installing another architecture's file. Add the missing pattern by hand to fix it.

## An app on another machine

A server, a NAS or another PC can have a row too, through plain `ssh` with your own keys. Nothing is installed on the other machine. `HOST` below is a name from your `~/.ssh/config`.

Watch only, the safe start: the row shows the new version and the command to run, and you run it yourself.

```toml
[apps.nas-tool]
name = "Tool (NAS)"
kind = "manual"
check = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "HOST", "/usr/local/bin/tool", "--version"]
latest = "github:owner/tool"
run = "ssh HOST /usr/local/bin/tool-update"
```

Or let Upkeep run the update, as a `command` row:

```toml
[apps.nas-tool]
name = "Tool (NAS)"
kind = "command"
check = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "HOST", "/usr/local/bin/tool", "--version"]
latest = "github:owner/tool"
update = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "HOST", "/usr/local/bin/tool-update"]
```

- `BatchMode=yes` makes ssh fail at once instead of waiting for a password nobody can type. Use a key, and never `StrictHostKeyChecking=no`.
- The other machine's command must not ask for a sudo password, since no prompt can reach you.
- Give the full path of the remote program: a command run over ssh may not read the login profile that sets `PATH`. A wrong path reads as "not installed" and the row is skipped; the log names it.
- The check gets 10 seconds and the update 600. A machine that is off or asleep shows as a failed check, and nothing changes.
- To let one machine try a release first with `command` rows (a `manual` row never waits), set Settings, Updates, "Wait before offering a new release" to 0 days on that one and 7 on the others.

## Watching an app after an update

For 3 days after Upkeep updates an app, each check (the timer, or Check again) also looks at how the new version is doing. It starts no timer or process of its own, and it only reads. Settings, Safety, "Watch updated apps for 3 days" turns it off, and then nothing is read.

- **Crashes.** Upkeep reads the core dumps systemd-coredump logged in the journal (`journalctl`) for the app's own installed files. It counts the crashes since the update and the crashes in the same length of time before it, and flags the app only when there are more after than before. A crash of a Chromium or Electron helper process (its command line holds `--type=`) does not count. Where the journal holds no core dumps, or Upkeep may not read it, there is nothing to report. An AppImage runs from its own mount, so its crashes are not matched yet.
- **Service.** For a table whose `restart` or `serve` entries drive a unit with `systemctl`, Upkeep reads the unit's `ActiveState` and `NRestarts`. It flags the app when the unit is failed, or when it restarted 3 or more times since the update.
- **Health address.** `health` names an http or https address that answers while the app is healthy:

  ```toml
  health = "http://127.0.0.1:8080/health"
  ```

  Each check sends one GET with a 5-second limit. Two misses in a row flag the app, since one miss can be a restart. While every service unit the app's commands name is stopped (someone stopped it on purpose, say to free memory), the address is not asked and no miss counts. A table in the catalogue may not carry `health`, and an imported list that names one asks first.

A flagged row shows "Crashed since update", "Service failing since update" or "Not answering since update". Its details say what was seen and offer "Go back to <version>", which restores the restore point of the version before the update, and "It's fine", which ends the watch. Upkeep never goes back by itself. `upkeep status` and `upkeep check` print a `WATCH:` line for a flagged app. With `--json`, `status` lists them under `watch`, and `check` prints one `{"key": …, "watch": …}` object for each after the rows.

Once a sign is up, Upkeep stops reading that app. The sign stays until you answer it, restore, update the app again, or the 3 days end. A service that was already failed before the update is not counted as failing since it, until it has been seen running again. After the 3 days, the restore points in the app's pane still offer Restore, which is the way back.

## Menu entries for AppImages

An AppImage row's pane has a **Show in the app menu** switch, off until you turn it on. On, Upkeep reads the AppImage's own `.desktop` file and its icon with `--appimage-extract` into a temp folder, following a top-level file that links further into the image. It asks only a type-2 AppImage, and never starts the AppImage any other way. Each `Exec=` is pointed at the AppImage's `dest`, keeping an `env VAR=value` prefix and the arguments it had (such as `%U`). `TryExec=` and `DBusActivatable=` are dropped, since both would hide or break an entry that starts the AppImage. The entry is written as `upkeep-<key>.desktop` in `$XDG_DATA_HOME/applications` (`~/.local/share/applications` by default). The icon, a PNG or SVG, goes to `$XDG_DATA_HOME/icons/upkeep-<key>.<ext>`, and the entry names it by its full path. Upkeep then runs `update-desktop-database` on that folder when the system has it.

An AppImage whose own entry says `NoDisplay=true`, `Hidden=true` or `X-AppImage-Integrate=false` gets no entry, and the pane says why. Nothing installed at `dest` yet gets no entry either.

After each update or restore of that app, the entry and icon are written again from the new file, since a new version may change its name or icon. Turning the switch off, removing the app from the list, or Uninstall Upkeep deletes exactly the files Upkeep wrote, which it records in `state.json`. The AppImage itself stays.

When another tool already has an entry for the same file, the row says so and offers no switch, so the menu never shows the app twice. Such tools include AppImageLauncher, Gear Lever and the app's own prompt; they leave a `.desktop` in that folder whose `Exec=` starts the AppImage, matched through links on either side. Upkeep never takes over another tool's entry.
