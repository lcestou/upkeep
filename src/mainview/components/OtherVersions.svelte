<script lang="ts">
	import type { AppState, VersionChoice } from "../../shared/types";
	import { ADD, installVersionLabel, TEXT } from "../lib/copy";
	import { say } from "../lib/engine-say";
	import { giveFocus, keepFocus } from "../lib/focus";
	import { relativeTime } from "../lib/format";
	import type { Model } from "../lib/model.svelte";

	let { app, model }: { app: AppState; model: Model } = $props();

	let list = $state<Array<VersionChoice> | null>(null);
	let loading = $state(false);
	let note = $state<string | null>(null);
	let block = $state<HTMLElement | null>(null);
	const busy = $derived(model.run.phase === "installing" || model.run.phase === "checking");

	/** Asks for the app's newest releases. Only on the press, so opening a pane spends none of the forge's budget. */
	async function show() {
		loading = true;
		note = null;

		try {
			const res = await model.send("versions", { key: app.key });

			// A request that ran out of time leaves the button to press again.
			if (res === null) {
				return;
			}

			list = res.versions;
			note = res.problem ?? null;
		} finally {
			loading = false;
		}

		// The button left for the list: the first release to install, or with none the heading over the line that says why.
		await giveFocus(() => block?.querySelector<HTMLElement>("li button:not(:disabled)") ?? block?.querySelector("h3"));
	}

	/** Installs one release through a run of its own. Started: the list closes, as the row now shows the run; refused: the reason stays. */
	async function install(tag: string) {
		// Cleared first, so the same reason again is a new line and scrolls into view again.
		note = null;
		const res = await model.send("installVersion", { key: app.key, tag });

		if (res === null) {
			return;
		}

		if (res.started) {
			list = null;
		}

		note = res.started ? null : (res.reason ?? null);
		await keepFocus(`versions-show-${app.key}`);
	}

	/** Scrolls to the reason under the list, which can be longer than the pane; centred, clear of the fade at its edge. */
	const reveal = (line: HTMLElement) => line.scrollIntoView({ block: "center" });
</script>

<div class="block" data-testid="versions-{app.key}" bind:this={block}>
	<h3 tabindex="-1" data-testid="versions-heading">{TEXT.otherVersions}</h3>
	<p class="hint" data-testid="versions-hint">{TEXT.versionsHint}</p>
	{#if list === null}
		<div>
			<button type="button" class="btn small" aria-disabled={loading} data-testid="versions-show-{app.key}" onclick={() => !loading && show()}
				>{loading ? TEXT.loadingVersions : TEXT.showVersions}</button
			>
		</div>
	{:else if list.length === 0 && !note}
		<p class="none" data-testid="versions-none">{TEXT.noVersions}</p>
	{:else}
		<ul class="versions">
			{#each list as v (v.tag)}
				<li data-testid="version-{app.key}-{v.version}">
					<span class="mono">{v.version}</span>
					{#if v.prerelease}<span class="chip" data-testid="version-pre-{v.version}">{TEXT.prereleaseTag}</span>{/if}
					{#if v.publishedAt}<span class="when">{relativeTime(v.publishedAt)}</span>{/if}
					{#if v.version === app.installed}
						<span class="when" data-testid="version-installed-{v.version}">{TEXT.installedTag}</span>
					{:else}
						<button
							type="button"
							class="btn small"
							disabled={busy}
							title={busy ? ADD.waitRun : undefined}
							data-testid="install-version-{app.key}-{v.version}"
							onclick={() => install(v.tag)}>{installVersionLabel(v.version)}</button
						>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
	{#if note}<p class="result" role="status" data-testid="versions-note" {@attach reveal}>{say(note)}</p>{/if}
</div>

<style>
	.block {
		display: grid;
		gap: var(--s2);
	}
	h3 {
		margin: 0;
		font-size: var(--fs-12);
		font-weight: 620;
		color: var(--text-2);
	}
	p {
		margin: 0;
	}
	.hint,
	.none,
	.when {
		font-size: var(--fs-12);
		color: var(--text-3);
	}
	.hint {
		max-width: 60ch;
	}
	.versions {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--s2);
	}
	.versions li {
		display: flex;
		align-items: center;
		gap: var(--s2);
		flex-wrap: wrap;
	}
	.result {
		font-size: var(--fs-12);
		color: var(--text-2);
	}
</style>
