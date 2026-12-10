<script lang="ts">
	import { TEXT } from "../lib/copy";
	import { footer } from "../lib/footer.svelte";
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

	// The primary button belongs to the Updates view; an empty or all-fresh list has nothing to install either.
	const controls = $derived(
		((model.apps.length > 0 && !model.allFresh) || model.systemCan.size > 0 || running) && model.view === "updates",
	);
</script>

<!-- With no main action (History, Settings, Cleanup, an empty list) the bar is a slim row holding Show log; When done
	shows on every view, so the bar keeps its full height while it speaks. -->
<footer class="bar" class:slim={!controls && !running && !selectable && !model.systemPlan} bind:offsetHeight={height}>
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
		<!-- Install waits while a check runs: the reason in words beside it, not only a dimmed button. Install's own
			description carries it for a screen reader, so this copy is not read twice. -->
		{#if model.run.phase === "checking" && model.view === "updates"}<span class="hint" aria-hidden="true" data-testid="footer-checking"
				>{TEXT.whyChecking}</span
			>{/if}
		<!-- The primary button belongs to the Updates view; History and Settings show Show log alone. -->
		<!-- An empty list has nothing to install, so it shows no Install either. -->
		{#if controls}
			<RunControls {model} />
		{/if}
		<!-- Another view's main action (Cleanup's Review), drawn where Install sits. -->
		{#if model.view !== "updates" && footer.action}{@render footer.action()}{/if}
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
	.bar.slim:not(:has(:global(.when), .hint)) {
		height: 44px;
	}
	/* One inset with the header and the list at every width: no cap, no centring. */
	.inner {
		display: flex;
		align-items: center;
		gap: var(--s6);
		height: 100%;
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
	.hint {
		font-size: var(--fs-12);
		color: var(--text-2);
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
