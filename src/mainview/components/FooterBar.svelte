<script lang="ts">
	import type { Model } from "../lib/model.svelte";
	import { ms } from "../lib/motion";
	import { fade } from "svelte/transition";
	import LogToggle from "./LogToggle.svelte";
	import RunBar from "./RunBar.svelte";
	import RunControls from "./RunControls.svelte";
	import Selection from "./Selection.svelte";
	import SystemConfirm from "./SystemConfirm.svelte";
	import WhenDone from "./WhenDone.svelte";

	let {
		model,
		logOpen,
		ontogglelog,
		height = $bindable(64),
	}: { model: Model; logOpen: boolean; ontogglelog: () => void; height?: number } = $props();

	const running = $derived(model.run.phase === "installing" || model.run.phase === "summary");

	// Selection controls only where something can be ticked.
	const selectable = $derived(model.view === "updates" && (model.ready.length > 0 || model.systemCan.size > 0));
</script>

<footer class="bar" bind:offsetHeight={height}>
	{#if model.systemPlan && model.view === "updates"}<SystemConfirm {model} plan={model.systemPlan} />{/if}
	<div class="inner">
	<div class="start">
		{#key running}
			<div class="slot" in:fade={{ duration: ms(240) }} out:fade={{ duration: ms(120) }}>
				{#if running}
					<RunBar {model} />
				{:else if selectable}
					<Selection {model} />
				{/if}
			</div>
		{/key}
	</div>
	<div class="end">
		<LogToggle open={logOpen} ontoggle={ontogglelog} />
		<!-- What happens when the run ends, its countdown or why it did not happen: on every view, the window was raised for it. -->
		<WhenDone {model} />
		<!-- The primary button belongs to the Updates view; History and Settings show Show log alone. -->
		{#if (!model.allFresh || model.systemCan.size > 0 || running) && model.view === "updates"}
			<RunControls {model} />
		{/if}
	</div>
	</div>
</footer>

<style>
	.bar {
		position: relative;
		height: 64px;
		background: var(--shell);
		border-top: 1px solid oklch(0.12 0.03 160);
		z-index: 3;
	}
	/* Over 1280 px the content lines up with the capped ledger; the bar's colour spans the window. */
	.inner {
		display: flex;
		align-items: center;
		gap: var(--s6);
		max-width: 1280px;
		height: 100%;
		margin: 0 auto;
		padding: 0 var(--s4) 0 var(--s5);
	}
	.start {
		display: grid;
		flex: 1;
		min-width: 0;
	}
	.slot {
		grid-area: 1 / 1;
		display: flex;
		min-width: 0;
	}
	.end {
		display: flex;
		align-items: center;
		gap: var(--s6);
		flex: none;
	}
	/* Narrow (a phone's browser): the selection or the run bar on top, then Show log and a full-width Install, Stop
	   or Done within the thumb's reach, clear of the home indicator. A window dragged under 760 px gets it too (app.css). */
	@media (max-width: 759px) {
		.bar {
			height: auto;
		}
		.inner {
			flex-wrap: wrap;
			row-gap: var(--s2);
			padding: var(--s2) var(--s4) max(var(--s3), env(safe-area-inset-bottom));
		}
		.start {
			flex: 1 0 100%;
		}
		.start:not(:has(.slot > *)) {
			display: none;
		}
		.end {
			flex: 1 0 100%;
			flex-wrap: wrap;
			row-gap: var(--s2);
			column-gap: var(--s3);
		}
		/* Show log and When done share a row during a run; Stop takes the next one whole. */
		.end > :global(.when) {
			flex: 1;
		}
		.end > :global(.when .line) {
			flex: 1;
		}
		.end > :global(.controls) {
			flex: 1;
			justify-items: stretch;
		}
		.end:has(> :global(.when)) > :global(.controls) {
			flex-basis: 100%;
		}
		.end :global(.controls .set > .btn) {
			flex: 1;
		}
		.end :global(.controls .set > .btn.primary) {
			min-height: 48px;
		}
	}
</style>
