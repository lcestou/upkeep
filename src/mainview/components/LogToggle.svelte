<script lang="ts">
	import { TEXT } from "../lib/copy";

	let { open, ontoggle }: { open: boolean; ontoggle: () => void } = $props();
</script>

<button
	type="button"
	class="btn small quiet log-toggle"
	aria-expanded={open}
	aria-controls="log-drawer"
	data-testid="log-toggle"
	onclick={ontoggle}
>
	<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 4.5h10M3 8h10M3 11.5h6" /></svg>
	<!-- The button takes its word's own width: it sits at the bar's right end or just left of Install, both anchored on
	     the right, so its right edge keeps one inset in every language. A hidden longer word would leave a gap there. -->
	<span>{open ? TEXT.hideLog : TEXT.log}</span>
</button>

<style>
	svg {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.5;
		stroke-linecap: round;
	}
</style>
