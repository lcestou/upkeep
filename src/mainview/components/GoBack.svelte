<script lang="ts">
	import { untrack } from "svelte";
	import type { GoBackItem } from "../../shared/types";
	import { ADD, GO_BACK, goBackDownload, goBackProblem, goBackVersions } from "../lib/copy";
	import { say } from "../lib/engine-say";
	import type { Model } from "../lib/model.svelte";

	let { runId, model, onclose }: { runId: string; model: Model; onclose: () => void } = $props();

	let items = $state<Array<GoBackItem> | null>(null);
	let ticked = $state<Array<string>>([]);
	let going = $state(false);
	let notes = $state<Array<string>>([]);
	const busy = $derived(model.run.phase === "installing" || model.run.phase === "checking");

	/** Asks for the plan when it opens; every app that has a way back starts ticked. A request that timed out closes it. */
	async function load() {
		const res = await model.send("goBackPlan", { runId });

		if (res === null) {
			onclose();

			return;
		}

		items = res.apps;
		ticked = res.apps.filter((a) => a.route !== "none").map((a) => a.key);
	}

	// Once, when the plan opens: nothing load reads may ask again and reset what the person unticked.
	$effect(() => {
		void untrack(load);
	});

	/** The row's route line: how it comes back, or why it cannot, in the forge's words when it gave some. */
	function routeText(a: GoBackItem): string {
		if (a.route === "point") {
			return GO_BACK.point;
		}

		if (a.route === "command") {
			return GO_BACK.command;
		}

		if (a.route === "download") {
			return goBackDownload(a.to ?? "");
		}

		return a.detail ? say(a.detail) : GO_BACK.why[a.why ?? "noWay"];
	}

	/** Runs the ticked apps in one press. It closes when all went; a refusal or an app that failed keeps it open with why. */
	async function run() {
		going = true;

		try {
			const res = await model.send("goBack", { runId, keys: ticked });

			if (res === null) {
				return;
			}

			void model.loadHistory();
			const name = (key: string) => items?.find((a) => a.key === key)?.name ?? key;
			notes = [...(res.reason ? [say(res.reason)] : []), ...res.problems.map((p) => goBackProblem(name(p.key), say(p.detail)))];

			if (notes.length === 0) {
				onclose();
			}
		} finally {
			going = false;
		}
	}
</script>

<div class="plan" data-testid="go-back-plan">
	{#if items === null}
		<p class="hint" data-testid="go-back-loading">{GO_BACK.loading}</p>
	{:else if items.length === 0}
		<p class="hint" data-testid="go-back-nothing">{GO_BACK.nothing}</p>
		<div class="actions">
			<button type="button" class="btn small" data-testid="go-back-cancel" onclick={onclose}>{GO_BACK.cancel}</button>
		</div>
	{:else}
		<p class="hint" data-testid="go-back-intro">{GO_BACK.intro}</p>
		<ul>
			{#each items as a (a.key)}
				<li data-testid="go-back-app" data-key={a.key}>
					<label>
						<input
							type="checkbox"
							value={a.key}
							bind:group={ticked}
							disabled={a.route === "none"}
							data-testid="go-back-tick-{a.key}"
						/>
						<span class="name">{a.name}</span>
						{#if a.to}<span class="mono vers" data-testid="go-back-vers"
								>{a.from ? goBackVersions(a.from, a.to) : a.to}</span
							>{/if}
					</label>
					<span class="route" class:none={a.route === "none"} data-testid="go-back-route">{routeText(a)}</span>
					{#if a.route !== "none" && a.settingsStay}<span class="route" data-testid="go-back-settings"
							>{GO_BACK.settings}</span
						>{/if}
				</li>
			{/each}
		</ul>
		{#each notes as note (note)}<p class="note" data-testid="go-back-problem">{note}</p>{/each}
		<div class="actions">
			<button
				type="button"
				class="btn small primary"
				disabled={busy || going || ticked.length === 0}
				title={busy ? ADD.waitRun : undefined}
				data-testid="go-back-run"
				onclick={run}>{GO_BACK.run}</button
			>
			<button type="button" class="btn small" data-testid="go-back-cancel" onclick={onclose}>{GO_BACK.cancel}</button>
		</div>
	{/if}
</div>

<style>
	.plan {
		display: grid;
		gap: var(--s2);
		margin: 0 0 var(--s3);
		padding: var(--s3);
		background: var(--surface);
		border: 1px solid var(--line-soft);
		border-radius: 4px;
	}
	.hint,
	.note {
		margin: 0;
		font-size: var(--fs-12);
		color: var(--text-2);
	}
	.note {
		color: var(--text);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--s2);
	}
	li {
		display: grid;
		gap: 2px;
	}
	label {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: var(--s2);
		min-height: 24px;
	}
	.vers {
		color: var(--text-2);
	}
	.route {
		margin-left: 24px;
		font-size: var(--fs-12);
		color: var(--text-2);
	}
	.route.none {
		color: var(--text-3);
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--s2);
	}
</style>
