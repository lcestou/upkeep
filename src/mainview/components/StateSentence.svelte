<script lang="ts">
	import { GROUP_LABEL, byHandLine, checkedTitle, failedPart, putBackPart, restartLine } from "../lib/copy";
	import { relativeTime } from "../lib/format";
	import type { Model } from "../lib/model.svelte";
	import { ms } from "../lib/motion";
	import { fade } from "svelte/transition";

	let { model }: { model: Model } = $props();

	// Re-read the relative time every 15 s so "Checked 2 minutes ago" does not go stale on screen.
	let now = $state(Date.now());

	$effect(() => {
		const id = setInterval(() => (now = Date.now()), 15_000);

		return () => clearInterval(id);
	});

	// With nothing on the list, when it was checked says nothing: the empty list's own words lead instead.
	const listed = $derived(model.apps.length > 0 || model.systemShown.length > 0);
	const checked = $derived(model.checkedAt && listed ? checkedTitle(relativeTime(model.checkedAt, now)) : null);

	// "3 updated, 1 failed": the failed part carries the failure colour.
	// "3 updated, 1 failed, 2 not started": only the failed part carries the failure colour.
	const parts = $derived(model.run.phase === "summary" ? model.sentence.split(", ") : null);
	const failed = $derived(model.run.phase === "summary" ? failedPart(model.run.results) : null);

	// "1 put back" in the problem colour, as History marks it: the update did not land, but nothing broke.
	const putBack = $derived(model.run.phase === "summary" ? putBackPart(model.run.results) : null);
	const restart = $derived(model.restarts);

	// After a run whose apps Upkeep can restart, the footer's Restart button says it: the subline keeps the summary
	// alone instead of a second "Restart ... to finish".
	const footerRestarts = $derived(model.run.phase === "summary" && restart.some((a) => a.canRestart));
	const restarting = $derived(restart.length > 0 && !footerRestarts);
	const manual = $derived(model.apps.filter((a) => a.status === "manual").length);

	const checking = $derived(model.run.phase === "checking");

	// Only the app's name may give way: "Installing", ", 1 of 4" and the like stay whole.
	const name = $derived(model.current?.name ?? null);

	const split = $derived.by(() => {
		const at = name && !parts ? model.sentence.indexOf(name) : -1;

		return at < 0 || !name
			? null
			: { pre: model.sentence.slice(0, at), name, post: model.sentence.slice(at + name.length) };
	});

	const subline = $derived(
		model.notice ??
			(restarting
				? restartLine(restart)
				: checked && model.run.phase === "idle"
					? [...(manual > 0 ? [byHandLine(manual)] : []), checked].join(" · ")
					: ""),
	);
</script>

<div class="lead">
	<!-- A check counts every app in the heading, so the heading goes quiet and this says it once; the result is the heading's. -->
	<span class="sr-only" role="status">{checking ? GROUP_LABEL.checking : ""}</span>
	<h1 class="sentence" data-testid="state-sentence" title={model.sentence} tabindex="-1" aria-live={checking ? "off" : "polite"}>
		<!-- Fade in only: an outgoing copy would sit in the DOM beside the new one and be read out with it.
		     Counts while checking update in place instead of fading on every app. -->
		{#key checking ? "checking" : model.sentence}
			<span class={['said', { split: split !== null }]} in:fade={{ duration: ms(160) }}
				>{#if split}<span class="fixed">{split.pre}</span><span class="nm">{split.name}</span><span class="fixed"
						>{split.post}</span
					>{:else if parts}{#each parts as part, i (i)}{i > 0 ? ", " : ""}{#if part === failed}<em class="failed"
								>{part}</em
							>{:else if part === putBack}<em class="put-back">{part}</em>{:else}{part}{/if}{/each}{:else}{model.sentence}{/if}</span
			>
		{/key}
	</h1>
	<!-- One line that wraps out of sight: a note that cannot fit whole is left out, never cut. -->
	<span class="more" title={subline || undefined} data-testid="subline">
		<!-- A zero-width first item, so even the first note can wrap away whole instead of being cut. -->
		<span class="lead-in" aria-hidden="true"></span>
		{#if model.notice}
			<span class="checked" data-testid="notice">{model.notice}</span>
		{:else if restarting}
			<span class="checked restart" data-testid="restart-line">{restartLine(restart)}</span>
		{:else if checked && model.run.phase === "idle"}
			<!-- The by-hand count leads: it is work waiting, so when the line runs short the check time wraps away, not it. -->
			{#if manual > 0}<span class="checked" data-testid="by-hand-line">{byHandLine(manual)}</span>{/if}
			<span class="checked"
				>{#if manual > 0}<span class="sep" aria-hidden="true" data-testid="subline-sep">·</span>{/if}<span data-testid="checked"
					>{checked}</span
				></span
			>
		{/if}
	</span>
</div>

<style>
	.lead {
		display: flex;
		align-items: baseline;
		gap: var(--s3);
		min-width: 0;
		overflow: hidden;
	}
	.sentence {
		display: grid;
		margin: 0;
		min-width: 0;
		font-size: var(--fs-19);
		font-weight: 640;
		font-stretch: 92%;
		letter-spacing: -0.005em;
		line-height: 1.2;
		color: var(--text);
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	.sentence:focus {
		outline: none;
	}
	/* Only the sentence's own text gives way with an ellipsis; the notes beside it wrap away whole. */
	.said {
		grid-area: 1 / 1;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.said.split {
		display: flex;
		min-width: 0;
	}
	.fixed {
		flex: none;
		white-space: pre;
	}
	.nm {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.failed {
		font-style: normal;
		color: var(--fail);
	}
	.put-back {
		font-style: normal;
		color: var(--rust);
	}
	.restart {
		color: var(--text-2);
	}
	.sentence {
		flex: none;
		max-width: 100%;
	}
	/* Notes sit 6 px apart; the dot carries the same 6 px after it as before it. */
	.more {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: 6px;
		min-width: 0;
		height: 1.4em;
		overflow: hidden;
	}
	/* A zero-width space gives the line a baseline even when no note shows, so the title never hops. */
	.lead-in {
		width: 0;
	}
	.lead-in::before {
		content: "\200b";
	}
	/* Narrow (a phone's browser): the note goes under the title instead of beside it. */
	@media (max-width: 47.4375rem) {
		.lead {
			flex-direction: column;
			align-items: stretch;
			gap: 0;
		}
	}
	.sep {
		margin-right: 6px;
	}
	/* A note never shrinks: it fits whole on the line or wraps out of sight. */
	.checked {
		flex: none;
		font-size: var(--fs-12);
		color: var(--text-3);
		white-space: nowrap;
	}
</style>
