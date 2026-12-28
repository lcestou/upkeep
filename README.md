<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-horizontal-dark.svg">
    <img src="assets/brand/lockup-horizontal-light.svg" alt="Upkeep" width="320">
  </picture>
</p>

<p align="center">
  <strong>The update manager for the apps your package manager misses</strong>
</p>

<p align="center">
  AppImages, release binaries, .deb and .rpm files, source builds and tools that update themselves,<br>
  with the system's own updates and firmware beside them if you like.<br>
  One list, one press to install, and a way back when an update goes wrong.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Linux-f4d340?style=flat&labelColor=0d3324&logo=linux&logoColor=white" alt="Linux" />
  <img src="https://img.shields.io/badge/arch-x86__64%20%C2%B7%20aarch64-f4d340?style=flat&labelColor=0d3324" alt="x86_64 and aarch64" />
  <img src="https://img.shields.io/badge/catalogue-3165%20apps-f4d340?style=flat&labelColor=0d3324" alt="3165 apps in the catalogue" />
  <img src="https://img.shields.io/badge/languages-10-f4d340?style=flat&labelColor=0d3324" alt="10 languages" />
  <img src="https://img.shields.io/badge/license-GPL--3.0-f4d340?style=flat&labelColor=0d3324" alt="GPL-3.0 or later" />
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#tour">Tour</a> ·
  <a href="#check-it-from-your-phone">Phone</a> ·
  <a href="#what-it-updates">What it updates</a> ·
  <a href="#how-an-update-stays-safe">Safety</a> ·
  <a href="#works-on">Works on</a> ·
  <a href="#docs">Docs</a>
</p>

<p align="center">
  <img src="docs/media/hero.webp" width="820" alt="Upkeep's window: four updates ready with old and new versions, one marked as a security fix, one unticked, Install pressed, three apps downloading, backing up, installing and verifying in turn, ending at 3 updated">
</p>

Your distro's updater keeps its own packages current. Everything you installed yourself stays at the version it had that day: the AppImage from a release page, the binary you dropped in `~/.local/bin`, the tool you built from source. Upkeep checks all of them at once, shows the old and new version of each, and installs what you tick with one press.

## What it does

- **One list, one decision.** Every app is checked together. Tick what you want, press Install and walk away: no app asks a question once the run starts, and each row shows its own step and progress. System updates, if you turn them on, can stop to ask when a snapshot fails or firmware needs your password.
- **A way back.** The version an update replaces is kept as a restore point, where Upkeep can keep one (a tool with its own updater needs a `restore` command, and an app built in a fresh clone has none). Where an app can say its version, Upkeep runs the new one to ask, and one that will not run is undone on the spot. Many desktop apps would only open a window, so theirs is not started: if a new version does not open, **Restore** in the app's pane brings the old one back.
- **It works out the details.** Type an app's name, paste a repo or a link, drop a file, or scan the computer. Upkeep finds the release file that fits this machine, where the app is installed and which version you have. 3165 apps come ready-made in its catalogue.
- **It knows where apps come from.** Releases on GitHub, GitLab, Codeberg and self-hosted Gitea or Forgejo, plain download pages, and tools installed with uv, pipx, npm or cargo.
- **Quiet.** It sits in the tray, can start at login, and shows one count and one notification, which it can also send to ntfy or a web address. No app installs on its own until you mark it automatic; it then installs when Upkeep starts in the tray at login. A run keeps the computer awake, can wait for an unmetered connection and mains power, and can suspend or shut down when it ends.
- **On your phone too.** Switch on Browser access and the same window opens in a browser on your network, from a sign-in link or its QR code.
- **Light on the machine.** The window is drawn by the processor and holds no graphics card memory, unless you switch on hardware acceleration.
- **Extras you switch on.** The system's own updates in the same list (Flatpak, Snap, Cinnamon spices, and packages from Linux Mint's Update Manager, apt, dnf, pacman or zypper), firmware updates through fwupd, a Timeshift or Snapper snapshot before system updates, and a Cleanup tab for caches and leftovers. All are off until you turn them on.
- **Yours.** No account and no telemetry. Upkeep contacts where your apps are released, its own repo on GitHub (for its own updates and for catalogue tables newer than the copy it ships), OSV.dev to look up security fixes for tools from PyPI, npm and crates.io, and any address you give it, such as a notice address or an app's `health` address. The app list is one TOML file you can read, edit and move to another computer.
- **It updates itself, carefully.** A new version of Upkeep is downloaded and started once as a test beside the one you have. Only a version that came up is swapped in, and the old one comes back if the new one will not start.
- **Ten languages**, and a command line with JSON output for scripts.

## Install

In a terminal, as yourself (not root):

```sh
curl -fsSL https://raw.githubusercontent.com/lcestou/upkeep/main/install.sh | sh
```

It downloads the latest release's installer for your machine (x86_64 or arm64) and runs it. [`install.sh`](install.sh) is short; read it first if you like. Or do the same by hand: download it from the [latest release](../../releases/latest): `linux-x64-Upkeep-Setup.tar.gz`, or `linux-arm64-Upkeep-Setup.tar.gz` on an arm64 machine. Right-click it and choose **Extract Here**, then double-click **installer** in the new folder (if your file manager asks, choose **Run**). From a terminal:

```sh
tar -xzf linux-x64-Upkeep-Setup.tar.gz
./installer
```

It needs no root. Upkeep goes under `~/.local/share/dev.afk.upkeep/` with an entry in the menu. **Uninstall Upkeep** at the end of Settings removes it with its menu and login entries and the `upkeep` command, and can delete its settings, app list, history, restore points and saved source edits too; the apps it kept up to date stay, without the menu entries Upkeep made for AppImages. The window needs WebKitGTK 4.1. Most desktops have it already; KDE ones such as Kubuntu may not, and `install.sh` then names the package to install.

The list starts empty. Press **Scan this computer** to find what is already installed, or **Add app** to type a name or paste a repo or link.

<details>
<summary>Build it from source</summary>

```sh
bun install
bun run build        # writes artifacts/linux-x64-Upkeep-Setup.tar.gz
```

Unpack that file and run `./installer`. [docs/develop.md](docs/develop.md) has the rest.

</details>

## Tour

### Read what changed before you install it

<p><img src="docs/media/detail.png" width="760" alt="The Updates tab with fd selected: four apps ready to install, three updated by hand, one that needs a look, and a pane showing fd's restore point, Skip, Hold and Install automatically, and the release notes"></p>

Ready updates are ticked, apps you update yourself show the command you use, and anything Upkeep could not read says why. An app's pane has its release notes (for GitHub, GitLab and Codeberg, those of up to ten releases you skipped, with any line that reads as a breaking change quoted on top) and its restore points, and lets you skip one version, hold the app where it is, or let it install on its own each time Upkeep starts in the tray at login. An app from GitHub, GitLab or Codeberg releases can also follow pre-releases, and Other versions lists its newest releases and installs the one you pick.

### Add an app without writing a config

<p><img src="docs/media/add.png" width="760" alt="Add an app with BurntSushi/ripgrep typed in: a card names the release file for this machine, where it will be installed, and how Upkeep worked that out"></p>

Give Upkeep a name, a repo, a link or a file. The card says which release file fits this machine, where it will go and what is already installed, in one plain sentence. Nothing is added until you press Add, and removing an app from the list never uninstalls it.

### See every run, and every rollback

<p><img src="docs/media/history.png" width="760" alt="History: three past runs, one where Ghostty would not start after its update and was restored to 1.3.0"></p>

History keeps each run with what changed and how long it took. When an update fails its check, the row says what happened and which version was put back.

### System updates in the same list

<p><img src="docs/media/system.png" width="760" alt="The System group: eleven pending system updates, among them security packages, a kernel and a driver without tick boxes, Flatpak apps and a Cinnamon extension"></p>

Switch on **Show system updates** and the list gains the computer's own pending updates: packages from apt, dnf, pacman, zypper or Mint's Update Manager, Flatpak and Snap apps, Cinnamon spices, and firmware through fwupd. A second switch lets Upkeep install the ones it safely can: it shows every command first, can take a Timeshift or Snapper snapshot before it starts, and leaves kernels and drivers to the system's updater.

### Check it from your phone

<p><img src="docs/media/phone.png" width="300" alt="Upkeep in a phone's browser: four updates ready, one marked as a security fix, and an Install 4 updates button"></p>

Switch on **Browser access** in Settings and the same window opens in any browser on your network, from a sign-in link or its QR code. It lays out for a phone, and a run started there shows on the computer too. It is off until you turn it on; [Browser access](docs/browser-access.md) says what it exposes and how to put it behind a proxy.

### Clear what piles up

<p><img src="docs/media/cleanup.png" width="760" alt="The Cleanup tab: thumbnails, leftover copies, downloaded packages and old Flatpak runtimes, each with its size, and a Review 2.4 GB button"></p>

The Cleanup tab measures a fixed list of caches and leftovers, never a folder you point it at. It deletes only what you tick, after a review that names the total and every command it will run.

## What it updates

| You have                                                | Upkeep updates it by                                                              |
| ------------------------------------------------------- | --------------------------------------------------------------------------------- |
| An AppImage                                             | downloading the new one from its release and swapping it in                       |
| A program from a release archive (`.tar.gz`, `.zip`)    | unpacking the programs the archive holds over the installed ones                  |
| A single-file binary                                    | replacing the file                                                                |
| A `.deb` or `.rpm` from a release page                  | installing it through `dpkg` or `rpm`, with sudo                                  |
| An app built from source                                | fetching the new tag, running your build steps beside the live copy, then testing |
| A tool with its own updater (uv, pipx, npm, cargo, bun) | running that updater, and keeping a restore point where it can                    |
| Claude Code plugins                                     | updating every installed plugin in one row                                        |
| Something you update yourself                           | tracking it: you see the new version and the command you use                      |

A program your system's package manager owns is left alone. [The app list](docs/app-list.md) has every field a table takes, and [Apps built from source](docs/source-builds.md) has the long form.

## How an update stays safe

```mermaid
flowchart LR
  A[Download] --> B[Check size and SHA-256<br>against the forge or the<br>release's checksum file]
  B --> C[Save a<br>restore point]
  C --> D[Swap in the<br>new version]
  D --> E{Can it say<br>its version?}
  E -- yes --> F([Updated])
  E -- no --> G([Put back])
  E -- not asked --> H([Updated,<br>start not tested])
```

- The new file is written beside the old one and renamed into place, so a full disk or a cut connection leaves the old version whole.
- A running app is not closed. It keeps working, and its row says to restart it when you are ready.
- Steps that need root use `sudo -n`. Where sudo wants a password, as on most desktops, the app fails with a message and nothing is changed; Upkeep never asks for one in the middle of a run. `.deb` and `.rpm` apps need [a sudo rule](docs/how-an-install-works.md#when-sudo-wants-a-password) there; apps in your home folder need no root.
- An update that was cut off midway is not forgotten: the app's row says so and points at its restore point. **Stop now** ends a run at once and puts the app in progress back.
- An update that fixes a security problem wears a **Security fix** chip, found in the release notes, the GitHub repo's advisories and, for tools from PyPI, npm and crates.io, OSV.dev.
- You choose how new a release must be: offered at once or after 1, 3 or 7 days, with versions you name skipped. A release whose file changed after Upkeep first saw it is held, with the reason.
- For 3 days after an update, each check watches the app for crashes, a stopped service or a health address that stops answering, and its row says so.
- An app built from source is tested against its running service: the service is stopped, the new build swapped in, started and asked to answer. A test that already failed before the update is not held against it.
- An app's own settings can go into its restore points with `keep_with_restore`, so a rollback brings them back too.

[What an install does](docs/how-an-install-works.md) has each step in full, and where Upkeep keeps its files.

## Works on

Built and used daily on Linux Mint. Each of these was run as a normal user: the window drew, a check ran, and the System group listed what the system's own tool showed.

| Distribution                      | Also covers                                 |
| --------------------------------- | ------------------------------------------- |
| Linux Mint 22                     |                                             |
| Ubuntu 26.04                      | Pop!\_OS, Zorin OS, elementary OS, KDE neon |
| Debian 13                         | MX Linux                                    |
| Fedora 45                         | Nobara, Ultramarine                         |
| Arch Linux                        | CachyOS, EndeavourOS, Manjaro               |
| openSUSE Tumbleweed and Leap 16.0 | Slowroll                                    |
| Fedora Silverblue 45, Bazzite     | Kinoite, Aurora, Bluefin                    |

- **Architectures:** x86_64 and aarch64.
- **Image-based systems** (Silverblue, Bazzite): Upkeep installs into your home folder, so it works there. It offers no `.deb` or `.rpm`, since those cannot install outside the system image, and takes an app's AppImage or archive instead; the System group lists Flatpak only.
- **Not supported:** NixOS, and musl systems such as Alpine. SteamOS has not been tried.
- **Desktops:** checked on Cinnamon, GNOME 46 (Wayland and Xorg), KDE Plasma 6.8 (Wayland) and sway. On Wayland Upkeep runs through XWayland, which these desktops start on their own; a session with XWayland turned off cannot start it. GNOME shows the tray icon through its AppIndicator extension, which Ubuntu turns on.
- **Not yet tried:** real arm64 hardware (the arm64 build has only run under emulation).
- **Planned, not built:** macOS and Windows.

[Which Linux](docs/linux-support.md) says what each part needs.

## Command line

The engine also runs without the window. Turn on **Add the upkeep command** in Settings and Upkeep puts `upkeep` in `~/.local/bin`:

```sh
upkeep check              # one line per app: OK, UPDATE, HELD, SKIP or BROKEN
upkeep status             # what the last check found, without the network
upkeep install fd zen     # install named apps, or --all, or --auto
upkeep restore fd         # put back the newest restore point
upkeep add sharkdp/fd     # a catalogue name, a repo, a link or a file
upkeep export upkeep.json # settings and app list as one file
```

From a checkout of this repo, `bun run cli` takes the same commands.

Every command takes `--json` and prints one JSON value per line, so a script or an agent can manage Upkeep without editing a file. [Command line](docs/command-line.md) has all of them.

## Docs

| Page                                                 | What is in it                                                           |
| ---------------------------------------------------- | ----------------------------------------------------------------------- |
| [Adding an app](docs/adding-apps.md)                 | the five ways in, and how Upkeep picks a release file                   |
| [The app list](docs/app-list.md)                     | `apps.toml`: every kind, every field, where releases can come from      |
| [Apps built from source](docs/source-builds.md)      | build steps, stages, services to restart, tests, restore points         |
| [The catalogue](docs/catalogue.md)                   | the ready-made app tables, and how to add one                           |
| [What an install does](docs/how-an-install-works.md) | download, restore point, install, verify, and where files live          |
| [The window](docs/window.md)                         | frame, buttons and corners, moving to another computer, languages       |
| [Browser access](docs/browser-access.md)             | the window in a browser on your network or behind a proxy, and its risk |
| [System updates](docs/system-updates.md)             | what the System group reads and what Upkeep will install                |
| [Cleanup](docs/cleanup.md)                           | every item it measures and how each is deleted                          |
| [Which Linux](docs/linux-support.md)                 | what each part needs, and the distributions it was run on               |
| [Command line](docs/command-line.md)                 | every command, exit codes, JSON output for scripts and agents           |
| [Updating Upkeep](docs/updating-upkeep.md)           | how Upkeep updates itself, what keeps that safe, and the way out        |
| [Develop](docs/develop.md)                           | run from a checkout, build the installer, the checks a change must pass |

## Contributing

The quickest way to help is to add an app you use: one small TOML file in `catalogue/`, written the way it works on your machine. A test loads every file, so a broken one cannot get in. [CONTRIBUTING.md](CONTRIBUTING.md) has the steps and the rules a change has to meet.

Found a bug, or an app Upkeep reads wrong? [Open an issue](../../issues) and include the row's message and the log from **Show log**.

Upkeep is built with AI assistance, and contributions from AI coding agents are welcome.

## If Upkeep stops being updated

One person maintains Upkeep, so it is fair to ask. Your apps do not need Upkeep to run. They start without it, whether the project ends or you remove it.

**If the project ends and you keep Upkeep**, it still checks, installs and restores your apps. It asks the place each app is released, not a server of ours. You can still add an app by its repo or link. What you would miss:

- New versions of Upkeep, and new catalogue tables. If an app moved to another site or renamed its files, you would correct its entry yourself.
- Fixes, also for security holes. Keep Browser access off then. In time a change to a release site or to Linux itself can break Upkeep, so look for another tool when you have a quiet moment.

The license lets anyone continue the work.

**If you uninstall Upkeep** (the button is at the end of Settings), your apps stay installed and you update them yourself. Before you do, know that:

- The menu entries Upkeep made for AppImages go. The AppImages stay, and you can open them from your file manager.
- If you want an older version of an app back, restore it first: only Upkeep puts restore points back.
- The restore points in `~/.local/share/upkeep/backups/` and your app list, `~/.config/upkeep/apps.toml`, stay on disk. One box in the uninstall question deletes both. The list is a text file that says where each app comes from.
- If you added [the sudo rule](docs/how-an-install-works.md#when-sudo-wants-a-password), it stays. `sudo rm /etc/sudoers.d/upkeep` removes it.

## License

Upkeep is free software under the GNU General Public License, version 3 or any later version. See [LICENSE](LICENSE). Anyone may use, change and share it; a changed copy that is given to others has to come with its source under the same license.

It comes as it is, with no warranty (sections 15 and 16 of the license). Upkeep installs and replaces software on your computer: its restore points cover the apps it updates, not the rest of the system, so keep your own backups, and turn on the snapshot before system updates if you use Timeshift or Snapper.

<p align="center">
  <sub>Built with <a href="https://electrobun.dev">Electrobun</a>, <a href="https://bun.sh">Bun</a>, <a href="https://svelte.dev">Svelte</a> and TypeScript.</sub>
</p>
