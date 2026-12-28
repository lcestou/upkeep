# The catalogue

`catalogue/` holds one file per app, `catalogue/<key>.toml`, each with the single `[apps.<key>]` table Add app writes when someone picks that app. To add an app, write its table the way it works on your machine, name the file after its key, and open a pull request; a unit test loads every file, so a broken one fails the gate. A table carries `asset_aarch64` when the release has an arm64 build of the same kind, and a test holds each pattern, for either machine, to exactly one file of the release saved in `src/engine/fixtures/catalogue-assets.json`. A pattern must also keep matching the next release, so the gate refuses one that pins a build number, a date, a pre-release suffix such as `beta.3` or `+85`, or the release's version: write `[0-9.]+` or `.*` for the part that changes. Apps built from source, which name a person's own folders and services, stay out of the catalogue: `manifest/examples.toml` shows them instead. No catalogue table sets `auto`. [catalogue/README.md](../catalogue/README.md) says where the tables came from and thanks the projects whose lists helped.

A table may list versions nobody should get, with the reason: `bad_versions = ["2.4.1", "2.4.2"]` and `bad_reason = "crashes on start under Wayland (https://github.com/owner/name/issues/123)"`. A check never offers a listed version. It offers the newest release before it instead, or, when there is none newer than what is installed, leaves the row where it is, and the row's details give the reason either way. Other versions in the app's pane still lists it, for a person who wants it anyway. A command app's own updater only ever takes the latest, so a listed latest leaves it where it is. A table with `bad_versions` and no `bad_reason` is refused when it loads. Put a link to the issue in the reason: a wrong entry holds people on an old version, so each entry needs its evidence. Remove the entry once a fixed release is out, or leave it, since a newer release is offered anyway.

## Checking the catalogue against GitHub

The unit test reads saved file names, so it cannot see a release that changed after a table was written. `bun scripts/catalogue-fresh.ts` asks GitHub instead: every table that installs from a GitHub release is checked against that repo's latest release with the same release parser and file pick a check uses. It sends read-only GraphQL queries, 50 repos to a query (about 65 for the whole catalogue, a few dozen points of the hourly budget), one at a time, plus one REST read for each release with more than 100 files. It waits when GitHub's rate-limit headers ask it to. Tables on GitLab, Codeberg or another forge, and tables with no release to judge (commands, source builds, a `latest:` source), are counted and skipped.

It needs a token: `GITHUB_TOKEN`, else the one `gh auth token` gives.

```sh
bun scripts/catalogue-fresh.ts --out fresh.md --json fresh.json
```

The markdown report goes to `--out`, or to the terminal. `--json` writes every finding to its file, or to the terminal in place of the report when the file is `-`. Findings are graded:

- **security**: the owner the table names no longer exists on GitHub. Anyone may register a free name and publish a release that Add app would offer as a sure match. Delete the table, or point it at the repo's new home.
- **broken**: a check would not offer the latest release: the repo is gone, there is no latest release, the tag holds no version, or the pattern for x86_64 (or for aarch64, when the table has one) matches no file or more than one.
- **unchecked**: GitHub did not answer for it. Run again later.
- **notice**: the repo moved (updates still follow GitHub's redirect) or is archived.

The exit code is 2 when any table has the security grade, 1 when more tables than `--max-broken` (default 0) are broken or unchecked, 0 otherwise, and 3 when the check could not run (no token, a catalogue file that does not load). Run it before a release and fix or delete every table it grades security or broken. A release published a day or two earlier may still be uploading its files, so check such a table again before changing its pattern.

`.github/workflows/catalogue-fresh.yml` runs it every Monday and on demand, with the workflow's own read-only token. It keeps both reports as the run's artifact, shows the markdown on the run's page, and fails on exit 2 or 3.
