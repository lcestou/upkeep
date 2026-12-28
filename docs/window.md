# The window

Upkeep draws its own title bar: the header is the drag area, a double click on it maximises, and the window buttons sit on the side the desktop uses (read from `org.cinnamon.desktop.wm.preferences button-layout`, then GNOME's key). Settings has three controls for it:

- **Window frame**: Built in, or System for the desktop's own title bar.
- **Window buttons**: Follow the desktop, Left or Right.
- **Window corners**: Rounded or Square. A rounded window is built see-through so its corners can be cut, and the desktop draws no shadow under a see-through window. Square keeps the shadow.

Changing the frame or the corners rebuilds the window, which takes a moment.

The window opens at the size and place it had when it last moved or closed, on the monitor it was on. When that monitor is no longer connected it opens in the middle of the screen, and on a screen that got smaller it is moved and shrunk to fit. A maximised window keeps the size and place it had before. On Wayland the desktop chooses where windows open.

## The tray icon

A left click on the tray icon opens the window, and a right click shows the menu, where Open Upkeep stays first. On GNOME with the AppIndicator extension the extension opens the menu on a single click and the window on a double click. Upkeep does this by putting its own icon on the session bus as a StatusNotifierItem that is not a menu, which Cinnamon, MATE, Xfce, KDE Plasma and the GNOME extension all read.

Upkeep falls back to the framework's tray icon, where a left click opens the menu as well, when the panel has no StatusNotifierWatcher on the session bus (an older panel that only takes XEmbed icons), when registering takes more than 2 seconds, when the session bus goes away, or when the panel's watcher leaves and does not come back within 10 seconds. Only one icon shows at a time. To use the framework's icon from the start, for a panel that draws Upkeep's own icon wrongly, set `UPKEEP_TRAY=legacy` in Upkeep's environment: add the line `export UPKEEP_TRAY=legacy` to `~/.profile`, then log out and back in. Removing the line and logging in again brings Upkeep's own icon back.

Closing the window while Upkeep has a tray icon closes it for real: the window and its page go, and Upkeep in the tray holds about 130 MB instead of about 245 MB. Opening it again builds a fresh window in a moment, as the first open after a start at login does. The apps you unticked stay unticked, there and in the tray's Install; the scroll position and an open pane start over.

**Use hardware acceleration** is off by default. Off, Upkeep sets `WEBKIT_DISABLE_COMPOSITING_MODE=1` for its window before the window opens, so WebKit draws the page on the processor, and `WEBKIT_DISABLE_DMABUF_RENDERER=1`, a graphics-card path a window drawn on the processor never uses. The window then holds no graphics card memory (Upkeep's own process keeps the few MiB the graphics driver takes when WebKit starts), against up to about 330 MB with acceleration on, and looks and responds the same; the graphics memory stays free for apps that need it, such as local AI models and games. On, WebKit draws with the graphics card as it does by default. The choice is read once at start, so a change takes effect the next time Upkeep starts, and Settings says so until then. If you set `WEBKIT_DISABLE_COMPOSITING_MODE` or `WEBKIT_FORCE_COMPOSITING_MODE` yourself, Upkeep leaves compositing as it is, whatever the switch says, and a `WEBKIT_DISABLE_DMABUF_RENDERER` you set stays yours too. The variables are set for the window only: the commands Upkeep runs for your apps do not inherit them.

## Stopping a run

While a run installs, the footer shows **Stop after this one**: the app being installed runs to its end and the rest go back to ready. Once pressed, **Stop now** appears beside it. Stop now puts the app being installed back the way it was and ends the run there; the button reads "Stopping Zen Browser…" until it is done. A row whose step has printed nothing for two minutes says so ("No output for 3 min. It stops on its own in 7 min.") and carries its own Stop now. A stopped app reads Stopped, with what was put back, and History shows it as Stopped by you. What Stop now cuts and what it waits for is in [What an install does](how-an-install-works.md#stop-now).

## Going back to before a run

Each run in History that changed an app's version has **Go back to before this run** on its heading. It opens a plan under the heading, and nothing changes until you press **Go back** there.

The plan lists every app whose version changed in that run or in any run since, with the version it has now and the version it had just before that run. An app updated on Tuesday and again on Friday goes back past both when you pick Tuesday's run. Failed, rolled back and stopped rows changed nothing and do not count. Each app comes back the best way it has:

- **From the kept copy**: a restore point of that version is still kept. Its settings come back too when the app's table lists them in `keep_with_restore`.
- **Runs its restore command**: an app that updates itself and has a `restore` command in its table. Upkeep fills the command in for that version, so it does not need a kept copy.
- **Downloads 5.1.3 again**: an app installed from GitHub, GitLab or Codeberg releases, when the release still has a file the table installs. This is the same install as picking the version under Other versions.
- Not at all, and the plan says why: the app is no longer in your list, it was first installed in that run, the release is gone, or it has no kept copy and no way to fetch the version again (a source build whose restore point was pruned, an app with neither a release list nor a restore command).

"Its settings stay as they are now." under an app means only the program goes back. An older version that cannot read settings a newer one wrote may need them reset by hand.

Every app that has a way back starts ticked; untick the ones to leave. Go back puts the kept copies and restore commands back first, one at a time, then installs the downloads as one usual run. Each step takes its own restore point and writes its own History rows, so going back can itself be undone from its own heading. An app that cannot go back at that moment, for example one that is running while its settings would come back, says why in the plan and the others still go. A downloaded older version skips the newer one until a newer release comes out, as Other versions does.

## Release notes

An app's pane shows what changed in the release on offer. When the app comes from GitHub, GitLab or Codeberg releases and the installed version is more than one release behind, it shows the notes of every release after the installed one up to the latest, newest first, each under its version. Upkeep asks the forge for that list when the pane opens, and once during a check when an app has a new latest to look over for a security fix (below); an unchanged list is read from its cache. The list holds the forge's ten newest releases and about 40,000 characters of notes; past either, the pane says that older releases are not shown, and the release page has them all. Source builds show their commits instead, and an app updated by its own command keeps the notes it showed before.

Above the notes, a **Breaking changes** line quotes up to three lines that read as a breaking change, each with the version it comes from. It is found by plain word rules, not by a model, so it can miss one or quote a harmless line; it only informs and never holds an update. A line counts when it holds any of these, in any case:

- "breaking" (as in "BREAKING CHANGE"), but not "non-breaking"
- "migrate", "migrates", "migrated", "migrating", "migration" or "migrations"
- "deprecated" and "removed" on the same line ("deprecated" alone only warns of a later removal)
- "incompatible" or "incompatibility"
- "requires manual" or "require manual"

A heading that matches, such as "## Breaking changes", is not quoted itself: the first line under it is. The list lives in `BREAKING_MARKERS` in `src/engine/notes.ts`.

### Read by a model

The word rules miss removals ("Remove directml support."), changed defaults and new requirements. With **Read release notes with a model** on (Settings, Updates; off until you turn it on), a model server you already run reads the notes when you open an app with an update waiting, and its answer appears in a card of its own under the notes, marked with a small spark. **May need action** quotes up to three lines it points to, each with its version and a short reason in the window's language. The card ends with the model's name and the time it answered. While it reads, the spark turns and the card says it can take a minute.

- **When.** Only when you open an app's pane, and only for an app whose notes the pane shows. Never during a check, from the tray or in the background. The notes show at once; the card's answer appears when it comes. One answer per app, versions and model is kept until Upkeep quits.
- **What is sent.** The app's name, the installed and offered versions, and the notes of the releases on offer, newest first, up to about 12,000 characters, with the instruction to treat them as data and list the line most likely to break something first. One request to `<address>/chat/completions` with `temperature` 0, `response_format` `json_object` (asked again without it when the server refuses it) and up to 2,000 tokens for the answer, since a model that reasons first spends several hundred of them before it answers. A request gets 90 seconds. When fewer releases fit than the pane shows, the card says how many were read.
- **What is shown.** A line is kept only when its quote appears word for word in one line of the notes sent, so a model cannot invent a line, and notes that tell it what to say cannot put their own words in the card. A missed line is still possible: no lines, or few, never means the update is safe. When the model read the notes and flagged nothing, a grey line says so and that this does not mean nothing changed. A server that does not answer, refuses the request or runs out of its token budget gets a grey line saying the model gave no answer Upkeep could use, and the log says why in one line. So do a model name left blank and an address that cannot be used. An answer is kept for the session, so opening the pane again shows it at once; **Ask again** under it asks the model anew.
- **Address.** The server's OpenAI-compatible address, usually ending in `/v1`. Common defaults: Ollama `http://127.0.0.1:11434/v1`, LM Studio `http://127.0.0.1:1234/v1`, vLLM `http://127.0.0.1:8000/v1`, llama-server `http://127.0.0.1:8080/v1` on older builds (current builds may use another port; its `--port` says). Plain `http` is refused off your home network, as for the notice address, and so is an address with a user name, password or query in it: a key goes in its own field. **Test** lists the server's models at `<address>/models` and fills the model field when it is empty; typing a name works when a server lists none. A new address clears the model, since it named something on the old server, and Test fills it again. One on another server (scheme, host or port) also forgets the key. Turning the switch off keeps all three.
- **Model loading.** Upkeep never loads, switches or stops a model. But a server that loads models on demand (Ollama, a router, a swap proxy) will load the one you name when asked, which takes memory on its graphics card.
- **Where notes go.** Settings says whether the address is this computer, your home network or outside it. An address given by name, such as a home server behind a reverse proxy with its own domain, is judged by what the name points to on this computer; when that cannot be told within 3 seconds, it counts as outside. A server outside your network learns which apps and versions you run, one app at a time, when you open it.
- **Key.** "Uses a key" opens a field for a server that needs one. It is kept in its own file that only you can read, sent as a bearer token, and never shown, exported or logged. The switch, address and model are exported with your settings; an import that turns the reader on asks first.

### Security fixes

When an app has an update waiting, a check looks once whether that update fixes a security problem, and keeps the answer for that latest version, so later checks ask nothing more until a newer version appears. An app that is up to date is never asked about. Three sources count:

- The release notes between the installed version and the latest: a CVE ID (`CVE-2026-12345`), a GitHub advisory ID (`GHSA-xxxx-xxxx-xxxx`), or one of the words "security fix", "security issue", "security vulnerability", "security advisory", "security release", "security update" or "vulnerability", or their plurals, in any case. "security" alone does not count ("security policy", `SECURITY.md`), nor "non-security update" or "no known vulnerabilities". The list lives in `SECURITY_WORDS` in `src/engine/security.ts`.
- For an app whose releases are on GitHub, the repo's published security advisories: one counts when a patched version lies above the installed version and at or below the latest. This uses your GitHub token when one is set, and is skipped while fewer than 50 requests are left in GitHub's hour.
- For a tool from PyPI, npm or crates.io (installed with uv, pipx, npm or cargo), OSV.dev, asked with the installed version: a vulnerability counts when its fix is at or below the latest.

A source that cannot be reached adds nothing and is asked again at the next check; it never shows as a problem. The row then wears a **Security fix** chip, and its pane lists the IDs found, each opening its page (cve.org, GitHub's advisory database or OSV.dev) in your browser, or says "Mentioned in the release notes" when only the words matched. `upkeep check` and `upkeep status` add `(security fix: …)` to the line.

With **Wait before offering a new release** set in Settings, **Except security fixes** (on by default) offers such an update at once instead of waiting, when the GitHub repo's advisories or OSV.dev list the fix. A fix only the release notes mention keeps its chip but still waits: whoever takes over a project's releases writes their notes too, and the wait is there for exactly that case. It installs by itself only for an app set to install automatically, at the next start in the tray, as any offered update does.

## About

**About** in Settings shows the version and three links: **What's new** opens the changelog, **Report a bug** opens a new issue with the version, the distribution and the desktop already filled in, and **Upkeep on GitHub** opens the repo. Upkeep itself sends nothing: each opens a page in your browser, and the bug report's page carries the version and that one line about the system in its address.

## Moving to another computer

**Export** in Settings, beside Open apps.toml, saves the settings and the app list as one file in a folder you pick; **Import** replaces them from such a file and checks again. When the file has apps that run commands on this computer, Import first lists each one with where its code comes from and its exact commands, and writes nothing until you press Import there. It asks the same way, listing each one, when the file turns on a setting or extra that is off on this computer, or shortens the wait for new releases. Every app that is new to this computer, or whose table differs from the one here, comes in with automatic installs off. The command line does the same with `upkeep export` and `upkeep import` (see [For scripts and agents](command-line.md#for-scripts-and-agents)).

## Notices to a web address

**Send a notice to a web address** in Settings posts a short JSON message to an address you give, for a phone app, a home server or a chat bridge. It is off until you save an address. Two choices follow it: **When updates are ready** (on), sent at the same moment as the desktop notice and only once for the same set of updates, even while the window is open; and **After each run, with its result** (off). Each notice is one POST with a 10 second limit. A receiver that fails or does not answer is not tried again, and the failure is written to Upkeep's output once, with the address masked, until a notice goes through again. Nothing waits on it: a check or a run goes on as before. Upkeep in the tray sends these; `upkeep check` and `upkeep install` from a terminal do not.

The address must be https, or plain http to this computer or the home network: a private or loopback address (10.x, 172.16 to 172.31, 192.168.x, 127.x, 169.254.x, Tailscale's 100.64 to 100.127, IPv6 `::1`, `fc00::/7`, `fe80::/10`), a name with no dot such as `http://nas:2586`, or a name ending in `.local`, `.lan`, `.home`, `.home.arpa`, `.internal` or `.localhost`. Over the internet, plain http would show the app list, and any token in the address, to every network in between. Only the address as written is judged: a public name that your own DNS points inward still needs https. Redirects are not followed, so an https address is never sent on to http.

The address may hold a secret (an ntfy topic works as a password, a Discord or Slack webhook keeps its token in the path, and a token may sit in the query), so it is kept apart from the settings, in `~/.local/state/upkeep/webhook`, readable by you alone. Settings shows only its scheme and host, an export never carries it, and an import that would set or change it shows only its scheme, host and port (`https://discord.com/…`: a Discord or Slack webhook keeps its token in the path) and asks first.

The body:

```json
{
	"title": "Upkeep",
	"message": "1 update ready: fd",
	"event": "ready",
	"host": "desk",
	"version": "0.1.9",
	"counts": { "apps": 12, "upToDate": 10, "ready": 1, "manual": 0, "held": 1, "failing": 0, "unchecked": 0 },
	"apps": [{ "key": "fd", "name": "fd", "installed": "10.2.0", "latest": "10.3.0" }]
}
```

When an update in a ready notice fixes a security problem, that app carries `"security": {"ids": [{"id", "url"}]}` (the list is empty when only its release notes say so), the body carries `"priority": "high"`, and the request carries the header `X-Priority: high`, which ntfy reads as its priority. Every other notice is sent as before.

`title` and `message` are the desktop notice's own words, in the language Upkeep speaks. `event` is `"ready"` or `"run"`; after a run, `apps` holds each result instead: `{"key", "name", "from", "to", "result"}`, with `"detail"` when the app failed. `host` is the computer's name, so one receiver can tell several machines apart. `counts` are the numbers `upkeep status` prints: `ready` is what Install takes, `manual` an update you run by hand.

### ntfy

ntfy reads a JSON body through its message template. Use the topic's address with `tpl=yes` and say where the title and message are:

```text
https://ntfy.sh/your-topic?tpl=yes&t={{.title}}&m={{.message}}
```

A self-hosted server works the same (`http://192.168.1.10:2586/upkeep?tpl=yes&t={{.title}}&m={{.message}}`). On a server that needs a login, add an access token as ntfy's `auth` query parameter: the base64 of `Bearer <token>`, with any trailing `=` removed (`printf 'Bearer tk_…' | base64 | tr -d '='`). Pick a topic name nobody can guess on a public server, since anyone who knows it can read the notices.

A receiver that takes JSON as it comes (Home Assistant's webhook trigger, n8n, a script of your own) needs nothing more than its address.

## In a browser

Settings, Browser access shows this window in a web browser, on the PC, on another device on your network or through a reverse proxy. It is off until you turn it on, and a browser cannot change how Upkeep runs on the PC. [Browser access](browser-access.md) has how to set it up and what it lets a browser do.

## Languages

The window, the tray menu and the notifications speak English, Chinese (Simplified), Spanish, Portuguese (Brazil), German, French, Italian, Polish, Russian and Japanese. **Language** in Settings follows the desktop's language by default (`LANGUAGE`, then `LC_ALL`, `LC_MESSAGES` and `LANG`), falling back to English, or can be set to any of the ten. The switch shows at once, with no restart. What the engine reports (a row's problem, why an install failed, what Add app found) is translated too; a tool's own output, such as a compiler's error line, and the run log stay as the tool printed them. Right-to-left languages are not offered yet.
