# Security

## Report a problem

Please do not describe a security problem in a public issue. Send it through GitHub's [private report form](https://github.com/lcestou/upkeep/security/advisories/new). You need a GitHub account.

Tell us:

- your version of Upkeep and your Linux distribution
- the steps that show the problem
- what someone could do with it

Take tokens, passwords and sign-in links out of any log or picture first.

One person maintains Upkeep, so there is no promised reply time. A fix comes in a new release of Upkeep, not as a patch for older versions.

If the problem is in an app that Upkeep updates, and not in Upkeep, report it to that app's own project. If Upkeep installed the wrong file, or its catalogue points to the wrong place, report it here.

## Limits we know about

You do not need to report these. They are how Upkeep works today.

- **Downloads are trusted as much as the page they come from.** A checksum from the same release catches a damaged file. It does not help if someone has taken over the app's release page. The same is true for Upkeep's own updates. `install.sh` compares no checksum; you can read it before you run it.
- **The sudo rule for `.deb` and `.rpm` apps is broad.** With it, any program you run can install a package as root. Upkeep does not add it for you. [When sudo wants a password](docs/how-an-install-works.md#when-sudo-wants-a-password) explains it and how to remove it.
- **A signed-in browser can do a lot.** Browser access is off until you turn it on. [Browser access](docs/browser-access.md) lists what it allows.

If you find a way past one of the protections those pages describe, please do report it.
