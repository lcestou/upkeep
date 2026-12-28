<script lang="ts">
	import type { AppState } from "../../shared/types";
	import { NOT_APPLICABLE, TEXT, notInstalledLine } from "../lib/copy";
	import { isQuiet } from "../lib/state";

	let {
		app,
		from = null,
		row = false,
	}: {
		app: Pick<AppState, "status" | "installed" | "latest" | "versionless">;
		from?: string | null;
		/** In a list row a versionless app shows the dash; the row's Status says why. The pane keeps the words. */
		row?: boolean;
	} = $props();

	const done = $derived(app.status === "done");
	const before = $derived(done ? (from ?? app.installed) : app.installed);
	const after = $derived(done ? app.installed : app.latest);
	const pending = $derived(!isQuiet(app) && after !== null && after !== before);

	// One axis for every row: with nothing installed (or a version the probe could not read) the installed slot holds a
	// dash, then the arrow, so the arrow column holds.
	const absent = $derived(pending && before === null);
</script>

{#if app.status === "checking" && app.installed === null && app.latest === null}
	<span class="versions"><span class="skeleton" aria-hidden="true"></span></span>
{:else if app.versionless && row}
	<span class="versions"><span class="installed" aria-hidden="true" data-testid="versionless-na"><span class="na">{NOT_APPLICABLE}</span></span></span>
{:else if app.versionless}
	<span class="versions"><span class="versionless" title={TEXT.versionless}>{TEXT.versionless}</span></span>
{:else}
	<span class={['versions mono', { pending }]}>
		{#if absent && after}<span class="sr-only">{notInstalledLine(after)}</span>{/if}
		<span class="installed" title={before ?? undefined} aria-hidden={absent ? "true" : undefined}>{#if absent}<span class="na">{NOT_APPLICABLE}</span>{:else}{before ?? ""}{/if}</span>
		{#if pending}
			<svg class="arrow" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M1.5 6h8.25M7 3.25 9.75 6 7 8.75" /></svg>
			{#if !absent}<span class="sr-only">to</span>{/if}
			<span aria-hidden={absent ? "true" : undefined} class={['latest', { done }]} title={after ?? undefined}>{after}</span>
		{/if}
	</span>
{/if}

<style>
	.versions {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 20px minmax(0, 1fr);
		align-items: center;
		min-width: 0;
	}
	.installed {
		grid-column: 1;
		justify-self: end;
		color: var(--text-2);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 100%;
	}
	.pending .installed {
		color: var(--text-3);
	}
	.arrow {
		grid-column: 2;
		justify-self: center;
		fill: none;
		stroke: var(--text-3);
		stroke-width: 1.4;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.latest {
		grid-column: 3;
		justify-self: start;
		color: var(--text);
		font-variation-settings: "wght" 380;
		transition: font-variation-settings 400ms var(--ease-out);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		max-width: 100%;
	}
	.latest.done {
		font-variation-settings: "wght" 720;
		color: var(--leaf);
	}
	/* A failed or skipped target stays neutral: the glyph, band and status words carry it, never the version. The one
	   not-applicable mark: an em dash in the body face, as the row's other empty cells (AppRow.svelte). */
	.na {
		font-family: var(--sans);
		color: var(--text-3);
	}
	/* Stays inside the Version column: wraps to two lines at most, never runs on into Status. */
	.versionless {
		grid-column: 1 / -1;
		justify-self: center;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		max-width: 100%;
		text-align: center;
		line-height: 15px;
		font-style: italic;
		color: var(--text-3);
		font-size: var(--fs-12);
	}
	.skeleton {
		grid-column: 1 / -1;
		justify-self: center;
		width: 72%;
		height: 8px;
		border-radius: 4px;
		background: var(--line-soft);
		/* Twelve steps a cycle rather than a repaint every frame, as the checking dot (Glyph.svelte). */
		animation: breathe 1.4s steps(6) infinite;
	}
	@keyframes breathe {
		50% {
			opacity: 0.45;
		}
	}
	/* On a phone the versions sit under the name, so every row starts them at the name's left edge. */
	@media (max-width: 47.4375rem) {
		.versions {
			display: flex;
			flex-wrap: wrap;
			align-items: center;
			gap: 4px;
		}
		.installed:empty {
			display: none;
		}
		/* Whole, never cut: the row's version cell spans the card (AppRow.svelte). */
		.installed,
		.latest {
			flex: none;
		}
		.versionless,
		.skeleton {
			justify-self: start;
			text-align: start;
		}
	}
</style>
