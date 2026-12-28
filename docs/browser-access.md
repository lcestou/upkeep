# Browser access

Upkeep can show its window in a web browser: on the same PC, on a phone or laptop on your network, or through a reverse proxy with its own domain. It is off until you turn it on in **Settings, Browser access**.

A browser that is signed in can do the update work the window does. That means checking, installing and restoring the apps already in the list, holding, skipping and pausing them, removing one from the list, restarting an app's service, running System installs and Cleanup with the commands you review, and picking what happens when a run ends, suspend and shut down included. It can also change how updates arrive and where Upkeep sends what it knows:

- switch an app to install automatically, follow its pre-releases, or install an older version from Other versions
- replace or remove the GitHub token (a browser sees only its last four characters)
- set or remove the notice address, which receives the names and versions of the apps with updates ready and each run's result, and choose when notices go out
- turn on the notes reader and choose its server, model and key; that server receives an app's name, versions and release notes
- change how often Upkeep checks, the release wait, the hold on mobile data or battery, the number of restore points, desktop notices, the language and the 3-day watch after an update
- show or hide the System group and Cleanup, developer caches included

Steps that need root run with `sudo -n`, so where sudo works without a password on the PC, a browser can start them with nobody at the PC. Turn it on only if you are fine with that.

## What a browser cannot do

These stay in the window on the PC, and the browser says so where each one would be:

- adding an app, since an added app's file can land anywhere in your home folder, and turning an AppImage's menu entry on or off
- turning browser access on or off, changing its port or address, seeing the sign-in link or making a new one
- Start at login, the `upkeep` command, hardware acceleration, the window's frame, buttons and corners (a browser's change to these is dropped)
- updating Upkeep itself, or switching its automatic update on
- switching System installs, or the snapshot before them, on or off
- Export, Import and Uninstall
- opening a file on the PC (the app list, a log file), choosing a file on the PC, opening Update Manager

Links to web pages (release notes, advisories, About) open in the browser.

## Turning it on

1. In the window, open **Settings, Browser access** and tick **Open Upkeep in a browser**.
2. Copy the **Sign-in link**, or press **Show QR code** and scan it with a phone's camera.
3. Open the link in the browser. It signs that browser in and drops the token from the address bar.

The browser keeps its sign-in in its own storage for that address. Nothing is sent to other sites, or to other services on the same PC. A sign-in lasts until you press **New link**, turn browser access off, or clear the site's data in the browser.

**New link** makes a new link and signs out every browser, yours included. Upkeep's window on the PC is not a browser and stays as it is. Press it when a link may have leaked, such as one shared in a chat or on a phone you lost, then open the new link on each device you still want. Turning browser access off forgets the link, so turning it on again makes a new one.

The link's token stays wherever the link went: the browser's history and its sync, a clipboard manager (Copy link goes through the PC's clipboard), a chat app's link preview, a proxy's access log. If any of those copies worries you, press **New link** and sign your devices in again with the new one.

Ten wrong links in ten minutes stop all sign-ins for ten minutes. Only links a person opens count (typed, pasted, scanned or clicked); a web page that opens wrong links by itself does not. Browsers already signed in keep working, and New link ends the pause.

If another program holds the port, Settings says so; pick another port, or press **Try again** once it is free.

## This PC only

**Reachable from: This PC only** is the default. Upkeep listens on `127.0.0.1` at the port in Settings (8753 unless you change it), and only a browser on the PC reaches it.

To use it from another computer without opening it to the network, tunnel the port over SSH:

```sh
ssh -L 8753:127.0.0.1:8753 you@your-pc
```

then open the sign-in link on that computer as it is, with `127.0.0.1`.

## Devices on my network

**Devices on my network** listens on every IPv4 address of the PC, and the link names the address of the PC's main network connection. Phones and laptops on the same network can open it.

On a phone the page is laid out for the screen: the tabs across the top, each app as a card, an app's pane over the list with **Back to list**, and Install, Stop and Done in a bar at the bottom. Any screen narrower than Upkeep's smallest window, 760 px, gets this layout, a narrow desktop browser window included.

The connection is plain http. Anyone else on that network can read what passes, the sign-in link included. Use it on a network you trust, or put Upkeep behind a proxy with https.

Upkeep answers only to the PC's own addresses and names (its IP addresses, its hostname and `hostname.local`). A name your router gives the PC is refused until you put it in **Address through a proxy**, as `http://name:8753`.

## Behind a reverse proxy

A reverse proxy gives Upkeep an https address, like `https://upkeep.example.com`:

1. Turn on **Devices on my network**, unless the proxy runs on the same PC.
2. In the proxy, forward a whole host (not a path) to `http://<the PC's address>:<port>`, and let WebSockets through. Nginx Proxy Manager calls that switch **Websockets Support**.
3. In Upkeep, put the proxy's address in **Address through a proxy**. The sign-in link then uses it, and Upkeep accepts sign-ins that come through it.

Changing or clearing that address disconnects every open browser. Each one connects again on its own if the address it uses is still accepted, so a phone that came in through a removed address loses control at once.

A path such as `https://example.com/upkeep` does not work: the page loads its files from the root of its address.

## The sign-in pages

A browser that is not signed in shows one of these instead of the window:

- **no link**: open the sign-in link from Settings.
- **not the current link**: someone pressed New link, or browser access was turned off and on. Copy the link Settings shows now.
- **too many wrong links**: wait ten minutes.
- **signed out**: a new link was made, or browser access was turned off.
- **this address is not accepted**: use the link from Settings, or add the address in Settings.
- **Upkeep is not answering**: Upkeep quit or restarted, or the PC is asleep. The page tries again every few seconds and opens Upkeep when it answers.

## Where it is kept

The settings are in `~/.local/state/upkeep/browser-access.json` and the token in `~/.local/state/upkeep/browser-token`, readable by you alone. Neither travels in an export, and an import never turns browser access on.
