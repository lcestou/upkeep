// @cloudflare/oxlint-config (on @nkzw/oxlint-config) is the base: type-aware rules through tsrs,
// plus twelve anti-slop rules nkzw maintains as its `quality` plugin. The local anti-slop plugin
// carries only what the preset lacks (tools/oxlint/README.md).
import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
	extends: [cloudflare],
	env: cloudflare.env,
	ignorePatterns: [
		...cloudflare.ignorePatterns,
		"dist/**",
		"build/**",
		"artifacts/**",
		// Electrobun's generated framework source.
		".hutch/**",
		// What wuchale writes: the compiled catalogs and their loaders.
		"src/mainview/locales/**",
		// Code Upkeep carries from elsewhere, kept as written; each folder's NOTICE.md says from where.
		"vendor/**",
		// Upstream's vendored copy, kept as written (only the import path differs) so the next sync
		// is a plain diff.
		"tools/oxlint/anti-slop/vendor/**",
		// Deliberate slop that tools/oxlint/layers.test.ts lints on its own, with LINT_PROBE set.
		...(process.env["LINT_PROBE"] === "1" ? [] : ["tools/oxlint/probe/**"]),
	],
	// The preset leaves categories off; this repo also wants every correctness, suspicious and perf rule.
	categories: {
		correctness: "error",
		suspicious: "error",
		perf: "error",
	},
	// anti-slop: the shortcuts a model reaches for when it does not understand a value. The preset
	// turns on twelve of its rules as `quality/*`; the local plugin carries the other six plus this
	// repo's doc-comment and field-label rules.
	jsPlugins: ["./tools/oxlint/anti-slop/index.ts"],
	rules: {
		"anti-slop/no-module-mocking": "error",
		"anti-slop/no-runtime-typeof": "error",
		"anti-slop/no-shape-in-symbol-names": "error",
		"anti-slop/no-unknown-parameters": "error",
		"anti-slop/require-doc-comment": "error",
		"anti-slop/require-field-label": "error",
		"anti-slop/require-readable-spacing": "error",
		"anti-slop/require-safety-comment-for-type-assertion": "error",
		// A stylesheet import has no binding by design.
		"import/no-unassigned-import": ["error", { allow: ["**/*.css"] }],
		// anti-slop/no-unknown-parameters lets an `unknown` parameter through only when it is named
		// `cause`, and typescript/use-unknown-in-catch-callback-variable wants catch callbacks typed
		// `unknown`, so `cause` is the one name that satisfies all three rules.
		"unicorn/catch-error-name": ["error", { ignore: ["^cause$"] }],
		"unicorn/consistent-function-scoping": "error",
		"unicorn/no-array-sort": "error",
		"no-unused-vars": "error",
		"no-shadow": "error",
		"prefer-const": "error",
		"typescript/no-explicit-any": "error",
	},
	overrides: [
		// Svelte runes are compiler globals in components and .svelte.ts modules.
		{
			files: ["**/*.svelte", "**/*.svelte.ts", "**/*.svelte.js"],
			globals: {
				$state: "readonly",
				$derived: "readonly",
				$effect: "readonly",
				$props: "readonly",
				$bindable: "readonly",
				$inspect: "readonly",
				$host: "readonly",
			},
		},
		// Command-line scripts and the checks under tools/ report to the terminal.
		{
			files: ["scripts/**", "tools/**"],
			rules: {
				"no-console": "off",
			},
		},
		// The one place the main process and the command line write to the console.
		{
			files: ["src/bun/log.ts"],
			rules: {
				"no-console": "off",
			},
		},
		// Tests and browser specs build partial fakes and feed the code shapes it has never seen.
		{
			files: ["**/*.test.ts", "e2e/**"],
			rules: {
				"anti-slop/require-safety-comment-for-type-assertion": "off",
				"anti-slop/require-doc-comment": "off",
				"anti-slop/no-unknown-parameters": "off",
				"anti-slop/no-runtime-typeof": "off",
				"quality/no-chained-type-assertions": "off",
				"quality/no-known-value-widening": "off",
				"quality/no-unsafe-dictionary-type": "off",
				"no-shadow": "off",
				"unicorn/consistent-function-scoping": "off",
			},
		},
		// The specs play a person's input one step after another, so they await in loops on purpose.
		{
			files: ["e2e/**"],
			rules: {
				"no-await-in-loop": "off",
			},
		},
		// I/O boundaries: files that read data Upkeep does not own and check it into typed values
		// (tools/oxlint/README.md says what each one reads). Code anywhere else gets typed values from
		// them. Each rule is off only in the files that need it; list a new file under each rule it trips.
		// anti-slop/no-runtime-typeof: they check a value's runtime type before trusting it.
		{
			files: [
				"src/engine/manifest.ts",
				"src/engine/github.ts",
				"src/engine/managers.ts",
				"src/engine/store.ts",
				"src/engine/transfer.ts",
				"src/engine/extras/system.ts",
				"src/engine/extras/firmware.ts",
				"src/engine/extras/snapshot.ts",
				"src/engine/backup.ts",
				"src/engine/kinds/plugins.ts",
				"src/engine/probation.ts",
				"src/bun/window-size.ts",
				"src/bun/dev-script.ts",
				"src/bun/web-access.ts",
				"src/bun/web-server.ts",
				"src/bun/framework-event.ts",
				"src/bun/dbus.ts",
				"src/bun/sni.ts",
				"src/bun/self-starttest.ts",
				"src/bun/update-v2.ts",
				"src/mainview/lib/web-bridge.ts",
				"tools/oxlint/anti-slop/rules/no-runtime-typeof.ts",
				"tools/oxlint/anti-slop/rules/require-safety-comment-for-type-assertion.ts",
			],
			rules: {
				"anti-slop/no-runtime-typeof": "off",
			},
		},
		// anti-slop/no-unknown-parameters: their decoders take the raw value as unknown.
		{
			files: [
				"src/engine/manifest.ts",
				"src/engine/github.ts",
				"src/engine/forge.ts",
				"src/engine/managers.ts",
				"src/engine/security.ts",
				"src/engine/store.ts",
				"src/engine/transfer.ts",
				"src/engine/extras/state.ts",
				"src/engine/extras/firmware.ts",
				"src/bun/web-access.ts",
				"src/bun/web-server.ts",
				"src/bun/framework-event.ts",
				"tools/oxlint/anti-slop/rules/require-safety-comment-for-type-assertion.ts",
			],
			rules: {
				"anti-slop/no-unknown-parameters": "off",
			},
		},
		// quality/no-unknown-returns: their parsers hand the raw JSON back as unknown for a decoder to check.
		{
			files: [
				"src/engine/github.ts",
				"src/engine/forge.ts",
				"src/engine/security.ts",
				"src/engine/store.ts",
				"src/engine/kinds/plugins.ts",
				"src/bun/web-server.ts",
			],
			rules: {
				"quality/no-unknown-returns": "off",
			},
		},
		// quality/no-unsafe-dictionary-type: the data they read is keyed by names Upkeep does not choose.
		{
			files: [
				"src/engine/manifest.ts",
				"src/engine/github.ts",
				"src/engine/store.ts",
				"src/engine/transfer.ts",
				"src/engine/kinds/plugins.ts",
				"src/bun/web-server.ts",
				"src/mainview/lib/web-bridge.ts",
			],
			rules: {
				"quality/no-unsafe-dictionary-type": "off",
			},
		},
		// quality/no-known-value-widening: they widen a parsed literal to the type the data may really hold.
		{
			files: [
				"src/engine/manifest.ts",
				"src/engine/github.ts",
				"src/engine/forge.ts",
				"src/engine/security.ts",
				"src/engine/store.ts",
				"src/engine/transfer.ts",
				"src/engine/extras/system.ts",
				"src/engine/backup.ts",
				"src/engine/kinds/plugins.ts",
				"src/engine/probation.ts",
			],
			rules: {
				"quality/no-known-value-widening": "off",
			},
		},
	],
});
