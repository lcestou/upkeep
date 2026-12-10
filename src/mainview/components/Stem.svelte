<script lang="ts">
	import type { AppState } from "../../shared/types";
	import { STAGE_NAME, TEXT, statusText, stepOf } from "../lib/copy";
	import { progressOf } from "../lib/state";

	let { app, caption = true }: { app: AppState; caption?: boolean } = $props();

	const live = $derived(app.status === "working");
	const active = $derived(live ? app.stages.findIndex((s) => s.id === app.stage) : -1);
	const text = $derived(statusText(app));

	// The row already names the app, so its restart reminder leaves the name out; the progress bar's value keeps it. An app
	// Upkeep cannot restart is closed and reopened by the person.
	const said = $derived(
		app.status === "done" && app.restartToApply ? (app.canRestart ? TEXT.restartToFinish : TEXT.reopenToFinish) : text,
	);

	// The dots read as steps once one is counted: "Step 3 of 5" sits under the track's end while the app works.
	const step = $derived(live && active >= 0 && app.stages.length > 1 ? stepOf(active + 1, app.stages.length) : null);

	/** Where stage i stands: a finished app shows every stage done; outside a live run all are pending. */
	function phase(i: number): "done" | "active" | "pending" {
		if (app.status === "done") {
			return "done";
		}

		if (!live || i > active) {
			return "pending";
		}

		return i < active ? "done" : "active";
	}

	/** How full stage i's bar is, from 0 to 1; only the active stage takes the live percentage. */
	function fill(i: number): number {
		const p = phase(i);

		if (p === "done") {
			return 1;
		}

		if (p === "pending") {
			return 0;
		}

		return (app.stagePct ?? 0) / 100;
	}
</script>

<div
	class="stem s-{app.status}"
	class:live
	class:complete={app.status === "done"}
	class:waits={app.status === "done" && app.restartToApply === true}
	data-testid="stem-{app.key}"
	role={live ? "progressbar" : undefined}
	aria-label={live ? app.name : undefined}
	aria-valuemin={live ? 0 : undefined}
	aria-valuemax={live ? 100 : undefined}
	aria-valuenow={live ? Math.round(progressOf(app) * 100) : undefined}
	aria-valuetext={live ? (step ? `${text}, ${step}` : text) : undefined}
>
	<div class="track">
		{#each app.stages as s, i (s.id)}
			{@const p = phase(i)}
			<!-- Equal spans, so the dots line up across rows; the stage weights still drive the percentage. -->
			<span class="span {p}" title={STAGE_NAME[s.id]}>
				<span class="rail">
					{#if p === "active" && app.stagePct === null}
						<span class="fill sweep"></span>
					{:else}
						<span class="fill" style:transform="scaleX({fill(i)})"></span>
					{/if}
				</span>
				<span class="node" role="img" aria-label={STAGE_NAME[s.id]}></span>
				<svg class="sprout" viewBox="0 0 10 10" aria-hidden="true">
					<path d="M.8 9.2C.8 4.4 4.4.8 9.2.8c0 4.8-3.6 8.4-8.4 8.4Z" />
				</svg>
			</span>
		{/each}
	</div>
	{#if caption}
		<span class="caption" aria-hidden={live ? "true" : undefined}
			><span class="said">{said}</span>{#if step}<span class="step" data-testid="stem-step-{app.key}">{step}</span>{/if}</span
		>
	{/if}
</div>

<style>
	.stem {
		display: flex;
		flex-direction: column;
		gap: 1px;
		min-width: 0;
		width: 100%;
	}
	.track {
		display: flex;
		align-items: center;
		height: 18px;
		padding-top: 6px;
	}
	.span {
		position: relative;
		display: flex;
		align-items: center;
		flex: 1 1 0;
		/* Four leaves stay countable: no stage is drawn narrower than 28 px. */
		min-width: 28px;
	}
	.rail {
		flex: 1;
		height: 2px;
		margin-right: 2px;
		overflow: hidden;
		border-radius: 1px;
		background: var(--line);
	}
	/* The working stage's rail runs into its node, in a faint blue under the live fill, so the blue reads as one
	   segment ending at its dot instead of a dash floating before it. */
	.active .rail {
		margin-right: 0;
		border-radius: 1px 0 0 1px;
		background: color-mix(in oklch, var(--water) 30%, var(--line));
	}
	.fill {
		display: block;
		height: 100%;
		background: var(--water);
		transform-origin: left center;
		transition: transform 160ms linear;
	}
	.done .fill {
		background: var(--leaf);
	}
	.sweep {
		width: 40%;
		animation: sweep 1.1s ease-in-out infinite;
	}
	@keyframes sweep {
		from {
			transform: translateX(-100%);
		}
		to {
			transform: translateX(250%);
		}
	}
	.node {
		flex: none;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		border: 1.5px solid var(--line);
		background: var(--ground);
		transition:
			background-color 200ms ease-out,
			border-color 200ms ease-out;
	}
	.active .node {
		border-color: var(--water);
	}
	.done .node {
		border-color: var(--leaf);
		background: var(--leaf);
	}
	.sprout {
		position: absolute;
		left: calc(100% - 4px);
		bottom: calc(50% + 1px);
		width: 9px;
		height: 9px;
		fill: var(--leaf);
		transform-origin: 0 100%;
		transform: scale(0) rotate(-50deg);
		opacity: 0;
		transition:
			transform 280ms var(--ease-out),
			opacity 120ms ease-out;
	}
	.done .sprout {
		transform: scale(1) rotate(0deg);
		opacity: 1;
	}
	.caption {
		display: flex;
		gap: var(--s2);
		font-size: var(--fs-12);
		line-height: 14px;
		color: var(--text-2);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.said {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	/* The count is quieter than the stage word and never cut: it is what makes the dots read as steps. */
	.step {
		flex: none;
		margin-left: auto;
		font-weight: 440;
		color: var(--text-3);
	}
	.s-ready .caption,
	.s-queued .caption {
		color: var(--sun);
	}
	.live .caption {
		color: var(--water);
		font-weight: 560;
	}
	.complete .caption {
		color: var(--leaf);
	}
	/* Updated, but the old copy still runs: the run is not finished for this app, so the caption waits in sun. */
	.complete.waits .caption {
		color: var(--sun);
	}
	@media (prefers-reduced-motion: reduce) {
		.sweep {
			animation: none;
			transform: translateX(75%);
		}
	}
</style>
