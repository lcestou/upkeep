/**
 * What an imported .svelte file is, for the type-aware lint: it cannot read one itself. The type check reads the real
 * component through its mapper (tsconfig.check.json), which wins over this.
 */
declare module "*.svelte" {
	import type { Component } from "svelte";

	const component: Component;
	export default component;
}
