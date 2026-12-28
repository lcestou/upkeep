<script lang="ts">
	import { say } from "../lib/engine-say";
	import type { AppState } from "../../shared/types";
	import { RESTART, restartAllLabel, restartAsk, restartedNote, restartRunLabel } from "../lib/copy";
	import { escapes, keepFocus } from "../lib/focus";
	import type { Model } from "../lib/model.svelte";
	import { tick } from "svelte";

	// footer: the run summary's copy, at the footer's button size, its question on one line beside it.
	let { apps, model, footer = false }: { apps: Array<AppState>; model: Model; footer?: boolean } = $props();

	const can = $derived(apps.filter((a) => a.canRestart));
	const closing = $derived(can.filter((a) => a.closes).map((a) => a.name));
	let asking = $state(false);
	let busy = $state(false);
	let problem = $state<string | null>(null);
	let notNowBtn = $state<HTMLButtonElement | null>(null);

	const button = $derived(footer ? "restart-run" : "restart-all");

	/** Not now, or Escape: the question closes and focus goes back to the button that asked it. */
	function notNow() {
		asking = false;
		void keepFocus(button);
	}

	/** Asks first when a desktop app would close, else restarts straight away. */
	async function start() {
		if (closing.length === 0) {
			return restart();
		}

		asking = true;
		await tick();
		notNowBtn?.focus();
	}

	/**
	 * Restarts each app in turn, one at a time so two password prompts never stack. The first failure stops the rest
	 * and stays on screen; what worked is said in the notice.
	 */
	async function restart() {
		asking = false;
		busy = true;
		problem = null;
		const done: Array<string> = [];

		try {
			for (const a of can) {
				// oxlint-disable-next-line no-await-in-loop -- one restart at a time is the point
				const res = await model.send("restartApp", { key: a.key });

				if (!res?.ok) {
					problem = res?.detail ?? null;
					break;
				}

				done.push(a.name);
			}
		} finally {
			busy = false;
		}

		if (done.length > 0) {
			model.flash("notice", restartedNote(done));
		}

		// The buttons leave with the last app restarted.
		await keepFocus(button, "done", "state-sentence");
	}
</script>

{#if can.length > 0}
	<div class={['restart-all', { footer }]}>
		{#if asking}
			<div class="confirm" role="group" aria-labelledby={footer ? "restart-run-ask" : "restart-all-ask"} {@attach escapes(notNow)}>
				<p id={footer ? "restart-run-ask" : "restart-all-ask"} data-testid="restart-all-ask">{restartAsk(closing)}</p>
				<button type="button" class="btn small" data-testid="restart-all-confirm" onclick={restart}>{RESTART.yes}</button>
				<button
					type="button"
					class="btn small"
					data-testid="restart-all-cancel"
					bind:this={notNowBtn}
					onclick={notNow}>{RESTART.notNow}</button
				>
			</div>
		{:else}
			<button
				type="button"
				class={['btn', { small: !footer }]}
				data-testid={button}
				disabled={busy || model.run.phase === "installing"}
				onclick={start}>{(footer ? restartRunLabel : restartAllLabel)(can.map((a) => a.name))}</button
			>
		{/if}
		{#if problem}<span class="problem" role="status" data-testid="restart-all-result">{say(problem)}</span>{/if}
	</div>
{/if}

<style>
	.restart-all {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--s2);
		padding: var(--s2) var(--pad-r) var(--s2) 20px;
	}
	.footer {
		padding: 0;
		flex-wrap: nowrap;
	}
	.confirm {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--s2);
		padding: var(--s3);
		border: 1px solid var(--line);
		border-radius: var(--radius);
	}
	.confirm p {
		flex-basis: 100%;
		margin: 0;
		color: var(--text);
		font-size: var(--fs-13);
	}
	.footer .confirm {
		flex-wrap: nowrap;
		padding: var(--s1) var(--s2);
	}
	.footer .confirm p {
		flex-basis: auto;
		max-width: 36ch;
		font-size: var(--fs-12);
	}
	/* A phone's footer has no room beside the question: it takes a whole line of the footer, over its two buttons, and
	   the Restart button fills its share of the row like its neighbours. */
	@media (max-width: 47.4375rem) {
		.footer {
			flex: 1;
		}
		.footer > .btn {
			flex: 1;
		}
		.footer:has(.confirm) {
			order: -1;
			flex-basis: 100%;
		}
		.footer .confirm {
			flex: 1;
			flex-wrap: wrap;
		}
		.footer .confirm p {
			flex-basis: 100%;
			max-width: none;
		}
	}
	.problem {
		font-size: var(--fs-13);
		color: var(--fail);
	}
</style>
