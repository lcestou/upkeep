# oxlint rules

Lint comes from three layers, all wired in `oxlint.config.ts` at the repo root.

1. **[`@cloudflare/oxlint-config`](https://github.com/cloudflare/oxlint-config)**, loaded through `extends`. It builds on [`@nkzw/oxlint-config`](https://github.com/nkzw-tech/oxlint-config) and turns on type-aware rules through `tsrs`, the TypeScript backend oxlint loads by name: `no-unsafe-*`, `no-floating-promises`, `no-unsafe-type-assertion`, `switch-exhaustiveness-check`, type-only imports, `curly`, generic `Array<T>`, and the `react`, `react-hooks`, `jsx-a11y`, `import` and `promise` plugins. Its nkzw base also carries twelve [anti-slop](https://github.com/dmmulroy/anti-slop) rules as `quality/*`, kept in step with upstream by nkzw.
2. **`anti-slop/`**, the local plugin, the same one sveltekit-boilerplate and oh-my-claude use. It holds the six anti-slop rules the preset does not ship (`no-runtime-typeof`, `no-unknown-parameters`, `no-module-mocking`, `no-shape-in-symbol-names`, `require-safety-comment-for-type-assertion`, `require-readable-spacing`) and this repo's own `require-doc-comment` and `require-field-label` (CLAUDE.md).
3. **This repo's settings**: every `correctness`, `suspicious` and `perf` rule, the extra rules under `rules`, and the overrides below.

The anti-slop rules catch the shortcuts a model takes when it does not understand a value: runtime `typeof` probing, `unknown` parameters and returns, chained or uncommented type assertions, open dictionaries, and widening a known value then asserting it back.

## Exemptions

All exemptions are in `oxlint.config.ts` under `overrides`, each with its reason.

- **I/O boundaries.** These files read data Upkeep does not own and check it into typed values, so `typeof`, `unknown` and loose dictionaries are allowed there. The type-aware `no-unsafe-*` rules are not relaxed: a boundary file decodes with checks, not casts.
  - `src/engine/manifest.ts` (the person's `apps.toml`)
  - `src/engine/github.ts` (GitHub's API)
  - `src/engine/forge.ts` (GitLab's and Gitea's release APIs, and the links of a download page)
  - `src/engine/managers.ts` (the lists uv, pipx, npm and cargo print of what they installed, and uv's receipts)
  - `src/engine/security.ts` (GitHub's repository advisories and OSV.dev's vulnerability answers)
  - `src/engine/store.ts` (`state.json`)
  - `src/engine/transfer.ts` (an export file handed to `upkeep import`, possibly from another machine or an agent)
  - `src/engine/extras/state.ts` (the extras settings file)
  - `src/engine/extras/system.ts` (cinnamon-spice-updater's JSON)
  - `src/engine/extras/firmware.ts` (fwupdmgr's `get-updates --json`)
  - `src/engine/extras/snapshot.ts` (Timeshift's `/etc/timeshift/timeshift.json`)
  - `src/engine/backup.ts` (a restore point's `meta.json`)
  - `src/engine/kinds/plugins.ts` (Claude Code's plugin registry and its `claude plugin update --json` answers)
  - `src/engine/probation.ts` (journalctl's JSON lines for systemd-coredump's entries)
  - `src/bun/window-size.ts` (the saved window size)
  - `src/bun/dev-script.ts` (a development build's scripted steps)
  - `src/bun/web-access.ts` (the browser access settings file, /proc/net/route and the PC's network addresses)
  - `src/bun/web-server.ts` (the frames a browser sends over the WebSocket)
  - `src/bun/framework-event.ts` (the event objects Electrobun hands its handlers (close, before-quit, tray-clicked), whose `response` and `data` fields its types leave out)
  - `src/bun/dbus.ts` (the D-Bus messages the session bus delivers, from any program on it)
  - `src/bun/sni.ts` (the arguments a panel sends the tray item and its menu over D-Bus)
  - `src/bun/self-starttest.ts` (the framework's `Resources/version.json`, read for a staged build's hash)
  - `src/bun/update-v2.ts` (the update and checksum documents Electrobun's build writes)
  - `src/mainview/lib/web-bridge.ts` (the /hello answer and the replies and pushes Upkeep's server sends a browser over the WebSocket)
  - the plugin's `no-runtime-typeof` and `require-safety-comment-for-type-assertion` rules (their options arrive from the lint config as untyped JSON)

  Code anywhere else gets typed values from these files. Add a new one to the override when it is written.

- **Tests and browser specs** (`**/*.test.ts`, `e2e/**`) build partial fakes, so they skip the assertion, unknown, dictionary, shadowing and function-scoping rules, `no-runtime-typeof`, and `require-doc-comment`. `no-module-mocking` stays on there: no test mocks a module. The preset relaxes some of its own `no-unsafe-*` rules for test files too. The specs also await in loops on purpose, one step of a person's input after another.
- **Command-line scripts.** Everything under `scripts/` and `tools/` reports to the terminal, so `no-console` is off there.
- **The log module.** `src/bun/log.ts` is the one place the main process and the command line write to the console, so `no-console` is off there and nowhere else in `src/`.
- **Svelte runes** (`$state`, `$derived`, `$effect`, `$props`, `$bindable`, `$inspect`, `$host`) are declared as globals in components and `.svelte.ts` modules.
- **Ignored folders**: `vendor/` (code Upkeep carries from elsewhere), what wuchale writes under `src/mainview/locales/`, and `anti-slop/vendor/`, upstream's copy of eslint-stylistic's padding rule. That copy is left as written apart from the import path, so it is neither linted nor formatted (`.oxfmtrc.json`).

A type assertion outside these exemptions needs a `// SAFETY:` comment right above it that says why it holds. The preset's `no-unsafe-type-assertion` also rejects an assertion that narrows a type. Check the value instead.

A single line may carry `oxlint-disable-next-line <rule> -- <reason>` only where the rule cannot be met without making the code worse, such as `no-await-in-loop` where the order is the point. Never for an anti-slop rule.

## Type-aware lint needs every file in `tsconfig.json`

The type-aware rules see a file's types only when `tsconfig.json` includes that file. A file outside it reads as `any`, and the rules report false `no-unsafe-*` findings. `include` therefore lists `src`, `scripts`, `e2e`, `tools` and the config files.

`tsrs` is TypeScript 7, which rejects a config that sets `baseUrl`. Electrobun's generated `.hutch/devkit/tsconfig.json` sets it, so `tsconfig.json` does not extend that file and maps the entries Upkeep imports in its own `paths`. When the lint reports `typescript(tsconfig-error)`, every type-aware rule is off: run `bun x tsrs --noEmit -p tsconfig.json` to see why.

## Tests

`bun run test:rules` runs under real Node, and `bun run validate` runs it too. It covers two things:

- The `RuleTester` suites in `anti-slop/rules/*.test.ts`: upstream's for its six rules, and this repo's own for `require-doc-comment` and `require-field-label`.
- `layers.test.ts`. It lints `probe/slop.ts`, a file of deliberate slop, and expects a finding from each layer. A clean lint run looks the same whether a plugin loaded or not, so this is the check that all three are on. The probe folder is skipped by lint unless `LINT_PROBE` is set, and fallow skips it too.

`anti-slop/LICENSE` is upstream's MIT notice, which every copy of the rules has to keep.

## Updating from upstream

- **Preset**: bump `@cloudflare/oxlint-config`. It pins its `@nkzw/oxlint-config`, and the `quality/*` rules come with it. It needs `oxlint` 1.94 or later and `tsrs`.
- **Local anti-slop rules**: compare `anti-slop/rules/` with `src/rules/` of [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop). The copy here came from the sveltekit-boilerplate port and changed only these things: imports from `@oxlint/plugins` (and `oxlint/plugins-dev` for `RuleTester`), `bun x oxlint` in place of `pnpm exec oxlint` in the spacing CLI test, and the formatting and doc comments. Check whether nkzw has started shipping one of the six rules. If it has, delete the local copy and its rule line in `oxlint.config.ts`, and rename any override from `anti-slop/<rule>` to `quality/<rule>`.
- **New rules**: switch on anything new from the preset or upstream, then fix what it finds. Do not leave a new rule off.

The plugin's imports name the `.ts` files (`./rules/x.ts`, not `./rules/x.js`). oxlint runs JavaScript plugins under the `node` on PATH. Real Node does not map a `.js` import onto a `.ts` file, so with `.js` names the plugin fails to load and lint fails on every file.
