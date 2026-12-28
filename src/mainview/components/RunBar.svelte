<script lang="ts">
	import { runPosition, workingText } from "../lib/copy";
	import type { AppState } from "../../shared/types";
	import type { Model } from "../lib/model.svelte";
	import { CARE, glyphColor, progressOf } from "../lib/state";
	import Glyph from "./Glyph.svelte";

	let { model }: { model: Model } = $props();

	const stops = $derived(model.queue);

	/** How far stop app has come, from 0 to 1; a failed, rolled back or stopped app counts as through, it holds no one up. */
	function reach(app: AppState): number {
		return app.status === "failed" || app.status === "rolled_back" || app.status === "stopped" ? 1 : progressOf(app);
	}

	// The phone's one line: the run as a whole, so four cut names do not crowd the footer.
	const whole = $derived(stops.length > 0 ? stops.reduce((sum, app) => sum + reach(app), 0) / stops.length : 0);

	// Announced once per stage, not per percent: the stage word without its number. An app that is through has no stage,
	// and says nothing: without one the word would be Downloading.
	const stage = $derived(model.current?.stage ? `${model.current.name}: ${workingText(model.current.stage, null)}` : "");
</script>

<span class="sr-only" role="status">{stage}</span>
<ol class="runbar" data-testid="runbar">
	{#each stops as app (app.key)}
		{const p = $derived(reach(app))}
		<li class="stop s-{app.status}" style:--tone={CARE[app.status].band}>
			<span class="label">
				<Glyph name={CARE[app.status].glyph} color={glyphColor(app.status)} />
				<span class="name">{app.name}</span>
			</span>
			<span class="rail"><span class="fill" style:transform="scaleX({p})"></span></span>
		</li>
	{/each}
</ol>
{#if model.current}
	<div class="brief" data-testid="runbar-brief">
		<span class="name" data-testid="runbar-position">{runPosition(model.current.name, model.run.index, model.run.total)}</span>
		<span class="rail"><span class="fill" style:transform="scaleX({whole})"></span></span>
	</div>
{/if}

<style>
	.runbar {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		/* Rails 3 px apart read as one segmented progress line. */
		gap: 3px;
		min-width: 0;
		flex: 1;
	}
	.stop {
		/* Each slot starts at its name's width and shares the rest evenly, so a short name is not left in a wide slot. */
		flex: 1 1 auto;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.label {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}
	.name {
		font-stretch: var(--tag-stretch);
		font-weight: 640;
		text-transform: uppercase;
		letter-spacing: 0.035em;
		word-spacing: 0.14em;
		font-size: var(--fs-12);
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.s-working .name {
		color: var(--text);
	}
	.rail {
		height: 4px;
		border-radius: 2px;
		background: oklch(0.955 0.012 110 / 0.12);
		overflow: hidden;
	}
	.brief {
		display: none;
	}
	/* The phone line is a sentence, not a tag: the name as written, then its place in the queue. */
	.brief .name {
		font-stretch: normal;
		font-weight: 560;
		text-transform: none;
		letter-spacing: normal;
		word-spacing: normal;
		font-size: var(--fs-13);
		color: var(--text);
	}
	/* Under this the names are gone and the marks sit on each other; the header still says where the run is. */
	@container start (max-width: 8rem) {
		.runbar {
			display: none;
		}
	}
	@media (max-width: 47.4375rem) {
		.runbar {
			display: none;
		}
		.brief {
			display: flex;
			flex-direction: column;
			gap: 6px;
			min-width: 0;
			flex: 1;
			--tone: var(--water);
		}
	}
	.fill {
		display: block;
		height: 100%;
		background: var(--tone);
		transform-origin: left center;
		transition:
			transform 200ms linear,
			background-color 200ms ease-out;
	}
</style>
