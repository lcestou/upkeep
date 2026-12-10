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
	<!-- The other word sits hidden in the same cell (a pseudo-element, so not in the name), so the button keeps one width
	     and the footer's Install never moves when the log opens. -->
	<span class="words" data-other={open ? TEXT.log : TEXT.hideLog}><span>{open ? TEXT.hideLog : TEXT.log}</span></span>
</button>

<style>
	svg {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.5;
		stroke-linecap: round;
	}
	/* Start-aligned in its cell: the button's own centring would float the shorter word away from the icon. */
	.words {
		display: inline-grid;
		justify-items: start;
		text-align: start;
	}
	.words > span,
	.words::after {
		grid-area: 1 / 1;
	}
	.words::after {
		content: attr(data-other);
		visibility: hidden;
	}
</style>
