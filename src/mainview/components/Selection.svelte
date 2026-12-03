<script lang="ts">
	import { TEXT, selectionText } from "../lib/copy";
	import type { Model } from "../lib/model.svelte";
	import { tick } from "svelte";

	let { model }: { model: Model } = $props();

	const idle = $derived(model.run.phase === "idle");

	// System rows have no size, so with any ticked the total is a floor.
	const partial = $derived(
		(model.systemPicked.length > 0 || model.tickedApps.some((a) => a.size === undefined)) && model.tickedBytes !== null,
	);

	const count = $derived(model.tickedApps.length + model.systemPicked.length);

	let allBtn = $state<HTMLButtonElement | null>(null);

	// Select all and none would run under Show log: a long count or a long language at a narrow window.
	let tight = $state(false);

	/**
	 * Hides Select all and none while the count and they do not fit the bar's start; the list's head tick and Ctrl+A still
	 * select. Their width is taken only while they show, so hiding them never feeds the next measure; a language changed
	 * while they are hidden keeps the old width until the window is resized.
	 */
	function fit(node: HTMLElement) {
		const label = node.querySelector<HTMLElement>(".count");
		const links = node.querySelector<HTMLElement>(".links");
		let need = 0;
		// Kept here, not read from tight: reading state in an attachment would rerun it on every write.
		let hidden = false;

		const update = () => {
			if (!label || !links) {
				return;
			}

			if (!hidden) {
				need = links.offsetWidth;
			}

			const gap = Number.parseFloat(getComputedStyle(node).columnGap) || 0;
			hidden = need > 0 && label.offsetWidth + gap + need > node.clientWidth;
			tight = hidden;
		};

		const ro = new ResizeObserver(update);
		ro.observe(node);

		if (label) {
			ro.observe(label);
		}

		update();

		return () => ro.disconnect();
	}

	let noneBtn = $state<HTMLButtonElement | null>(null);

	/** Selects all or none, then moves focus to the other button: the pressed one disables itself and focus would fall to the page. */
	async function pick(all: boolean) {
		if (all) {
			model.selectAll();
		} else {
			model.selectNone();
		}

		await tick();
		(all ? noneBtn : allBtn)?.focus();
	}
</script>

<div class="selection" {@attach fit}>
	<span class="count" data-testid="selection" aria-live="polite" title={partial ? TEXT.sizesUnknown : undefined}>{selectionText(
		count,
		model.tickedBytes,
		partial,
		model.hiddenTicked,
	)}</span>
	<span class="links" class:tight>
		<button
			type="button"
			class="btn small"
			data-testid="select-all"
			bind:this={allBtn}
			disabled={!idle || model.tickedApps.length === model.ready.length}
			onclick={() => pick(true)}>{TEXT.selectAll}</button
		>
		<button
			type="button"
			class="btn small"
			data-testid="select-none"
			bind:this={noneBtn}
			disabled={!idle || count === 0}
			onclick={() => pick(false)}>{TEXT.selectNone}</button
		>
	</span>
</div>

<style>
	.selection {
		display: flex;
		flex: 1;
		align-items: center;
		gap: var(--s3);
		min-width: 0;
	}
	.count {
		font-weight: 560;
		color: var(--text);
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	.links {
		display: flex;
		gap: var(--s2);
	}
	.links.tight {
		display: none;
	}
	/* Narrow (a phone's browser): the count alone; Select all and none are the tick at the head of the list. */
	@media (max-width: 759px) {
		.links {
			display: none;
		}
	}
</style>
