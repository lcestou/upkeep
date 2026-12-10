<script lang="ts">
	import { TEXT, installLabel, retryLabel, retryOneLabel, stoppingLabel, stoppingNowLabel } from "../lib/copy";
	import type { Model } from "../lib/model.svelte";
	import { ms } from "../lib/motion";
	import type { Attachment } from "svelte/attachments";
	import { fly } from "svelte/transition";

	let { model }: { model: Model } = $props();

	const phase = $derived(model.run.phase);

	// Ticked System rows count with the apps: one Install takes both.
	const n = $derived(model.tickedApps.length + model.systemPicked.length);
	const systemBusy = $derived(model.extras?.system.phase === "installing");

	const why = $derived(
		phase === "checking"
			? TEXT.whyChecking
			: systemBusy
				? TEXT.whySystem
				: model.ready.length === 0 && model.systemCan.size === 0
					? TEXT.whyNothing
					: n === 0
						? TEXT.whyTick
						: null,
	);

	// One failed app is named on the footer Retry, in the rows' tag caps; its pane then offers no Retry of its own, so one
	// failure has one Retry. Two or more: the footer retries them all and each pane keeps a Retry for its app.
	const failedName = $derived(
		model.failedKeys.length === 1 ? (model.apps.find((a) => a.key === model.failedKeys[0])?.name ?? null) : null,
	);

	let root = $state<HTMLElement | null>(null);
	let first = true;

	/** When the buttons swap (Install for Stop, Stop for Done), focus follows instead of falling to the page. Skips the first mount, and only acts when focus was lost or left the group. */
	const handoff: Attachment<HTMLElement> = (node) => {
		if (first) {
			first = false;

			return;
		}

		const was = document.activeElement;
		const lost = was === document.body || was === null || (root?.contains(was) === true && !node.contains(was));

		if (!lost) {
			return;
		}

		const target = [...node.querySelectorAll<HTMLButtonElement>("button")].find((b) => !b.disabled);

		if (target) {
			target.focus();
		} else {
			document.querySelector<HTMLElement>('[data-testid="state-sentence"]')?.focus();
		}
	};
</script>

<div class="controls" bind:this={root}>
	{#key phase === "installing" ? "run" : phase === "summary" ? "summary" : "idle"}
		<div class="set" {@attach handoff} in:fly={{ y: 8, duration: ms(240), delay: ms(60) }} out:fly={{ y: -8, duration: ms(180) }}>
			{#if phase === "installing"}
				<!-- The press escalates: Stop after this one, then Stop now beside it while that waits. -->
				{#if !model.run.stoppingNow}
					<button
						type="button"
						class="btn"
						data-testid="stop"
						aria-disabled={model.run.stopping}
						onclick={() => !model.run.stopping && model.stopAfterCurrent()}
						>{model.run.stopping ? stoppingLabel(model.current?.name ?? "") : TEXT.stop}</button
					>
				{/if}
				{#if model.run.stopping}
					<button
						type="button"
						class="btn"
						data-testid="stop-now"
						aria-disabled={model.run.stoppingNow === true}
						onclick={() => !model.run.stoppingNow && model.stopNow()}
						>{model.run.stoppingNow ? stoppingNowLabel(model.current?.name ?? "") : TEXT.stopNow}</button
					>
				{/if}
			{:else if phase === "summary"}
				{#if model.failedKeys.length > 0}
					<button type="button" class="btn" data-testid="retry" disabled={model.starting} onclick={() => model.retry()}
						>{#if failedName}{@const label = retryOneLabel(failedName)}{@const at = label.indexOf(failedName)}<span
								>{at < 0 ? label : label.slice(0, at)}{#if at >= 0}<span class="tag-name">{failedName}</span
									>{label.slice(at + failedName.length)}{/if}</span
							>{:else}{retryLabel(model.failedKeys.length)}{/if}</button
					>
				{/if}
				{#if model.notStarted > 0}
					<!-- A stopped run: the not-started apps are back, ticked, and installing them is the primary step. -->
					<button
						type="button"
						class="btn primary"
						data-testid="install"
						disabled={model.tickedApps.length === 0 || model.starting}
						onclick={() => model.install()}>{installLabel(model.tickedApps.length)}</button
					>
				{/if}
				<button type="button" class="btn" class:primary={model.notStarted === 0} data-testid="done" onclick={() => model.dismiss()}
					>{TEXT.done}</button
				>
			{:else}
				<button
					type="button"
					class="btn"
					class:primary={!model.adding}
					data-testid="install"
					disabled={n === 0 ||
						phase === "checking" ||
						systemBusy ||
						model.starting ||
						model.confirming ||
						model.systemPlan !== null}
					title={why ?? undefined}
					aria-describedby={why ? "install-why" : undefined}
					onclick={() => model.installTicked()}>{installLabel(n)}</button
				>
				{#if why}<span class="sr-only" id="install-why" data-testid="install-why">{why}</span>{/if}
			{/if}
		</div>
	{/key}
</div>

<style>
	/* The failed app's name in the rows' tag caps, at the button's size. */
	.btn .tag-name {
		font-size: inherit;
		line-height: inherit;
	}
	.controls {
		display: grid;
		justify-items: end;
		align-items: center;
	}
	.set {
		grid-area: 1 / 1;
		display: flex;
		align-items: center;
		gap: var(--s2);
	}
</style>
