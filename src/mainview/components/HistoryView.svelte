<script lang="ts">
	import { isStopNote, say } from "../lib/engine-say";
	import { SNAPSHOT_HISTORY_KEY } from "../../shared/types";
	import type { CleanupId, HistoryRow } from "../../shared/types";
	import { CHECKED_SHORT, CLEAN, GO_BACK, RUN_TEXT, SYS, TEXT, freedShort, installedText, runSentence } from "../lib/copy";
	import { formatBytes, formatDuration, formatRunTime } from "../lib/format";
	import { giveFocus } from "../lib/focus";
	import type { Model } from "../lib/model.svelte";
	import { CARE, glyphColor } from "../lib/state";
	import Glyph from "./Glyph.svelte";
	import GoBack from "./GoBack.svelte";

	let { model }: { model: Model } = $props();

	const STATUS = {
		updated: "done",
		failed: "failed",
		// A rolled back app is safe on its old version: a problem to look at, not a failure.
		rolled_back: "problem",
		stopped: "stopped",
		restored: "held",
		cleaned: "done",
		skipped: "held",
	} as const;

	// $derived: the labels follow a language switch.
	const RESULT = $derived({
		updated: TEXT.updated,
		failed: TEXT.failed,
		rolled_back: TEXT.putBack,
		stopped: TEXT.stoppedByYou,
		restored: TEXT.restored,
		cleaned: CLEAN.cleaned,
		skipped: CLEAN.state.skipped,
	} as const);

	/** A Cleanup row's key is cleanup:<id>; its name is the item's, in the language shown. Any other row keeps its own. */
	function nameOf(row: HistoryRow): string {
		const id = row.key.startsWith("cleanup:") ? row.key.slice("cleanup:".length) : "";

		return isCleanupId(id) ? CLEAN.name[id] : row.name;
	}

	/** True for an id Cleanup names; a history file from a later version may hold others. */
	const isCleanupId = (id: string): id is CleanupId => Object.hasOwn(CLEAN.name, id);

	/** Whether the row's new version is on the PC: a first install that failed or was stopped installed nothing. */
	const landed = (row: HistoryRow) => row.result === "updated" || row.result === "restored";

	// The newest update of each app that still waits on a restart carries a Restart pending note.
	const pending = $derived.by(() => {
		const waiting = new Set(model.apps.filter((a) => a.restartToApply).map((a) => a.key));
		const out = new Set<string>();

		for (const row of model.history) {
			if (row.result !== "updated" || !waiting.has(row.key)) {
				continue;
			}

			out.add(`${row.runId}:${row.key}`);
			waiting.delete(row.key);
		}

		return out;
	});

	const runs = $derived.by(() => {
		const byRun = new Map<string, Array<HistoryRow>>();

		for (const row of model.history) {
			byRun.set(row.runId, [...(byRun.get(row.runId) ?? []), row]);
		}

		return [...byRun.entries()].map(([id, rows]) => ({ id, at: rows[0]?.at ?? "", rows }));
	});

	// The run whose Go back plan is open under its heading; one at a time.
	let planFor = $state<string | null>(null);

	/** Closes the open plan; focus goes back to the button of its run. */
	function closePlan() {
		const opener = document.querySelector<HTMLElement>('[data-testid="history-go-back"][aria-expanded="true"]');
		planFor = null;
		void giveFocus(() => opener);
	}

	/** A run that left another version of an app in place; only it has something to go back from. System and Cleanup keys hold a colon and are not apps. */
	const changedApp = (rows: Array<HistoryRow>) =>
		rows.some((r) => !r.key.includes(":") && (r.result === "updated" || r.result === "restored") && r.from !== r.to);
</script>

<!-- A scroll box is a tab stop, named as its tab, so the runs scroll from the keyboard when they overflow the window. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="history" data-testid="history" role="region" tabindex="0" aria-label={TEXT.history}>
	<!-- A live run is the top line; the past runs stay listed under it. -->
	{#if model.run.phase === "installing"}
		<p class="empty live" data-testid="history-empty">{RUN_TEXT.inProgress}</p>
	{:else if runs.length === 0}
		<p class="empty" data-testid="history-empty">{TEXT.noRuns}</p>
	{/if}
	{#if runs.length > 0}
		{#each runs as run, i (run.id)}
			<section>
				<div class="head">
				<h2 id="history-run-{i}">{formatRunTime(run.at)} {#if run.rows.some((r) => r.result !== "restored")}<span class="counts" data-testid="history-counts"
						>{runSentence(run.rows.filter((r) => r.key !== SNAPSHOT_HISTORY_KEY))}</span
					>{/if}
					{#if run.rows.some((r) => r.retry)}<span class="tag" data-testid="history-retry">{RUN_TEXT.retry}</span>{/if}</h2>
					{#if changedApp(run.rows)}<button
							type="button"
							class="btn small go-back"
							aria-expanded={planFor === run.id}
							aria-describedby="history-run-{i}"
							data-testid="history-go-back"
							onclick={() => (planFor = planFor === run.id ? null : run.id)}>{GO_BACK.open}</button
						>{/if}
				</div>
				{#if planFor === run.id}<GoBack runId={run.id} {model} onclose={closePlan} />{/if}
				<ul>
					<!-- By place, not by app: a file put together by hand can hold an app twice in one run, and a repeated key throws. -->
					{#each run.rows as row, r (r)}
						{const status = $derived(STATUS[row.result])}
						<li class="r-{row.result}" style:--band={CARE[status].band}>
							<span class="band" aria-hidden="true"></span>
							<Glyph name={CARE[status].glyph} color={glyphColor(status)} />
							<span class="tag-name name">{nameOf(row)}</span>
							<!-- Versions get their own cell, installed, arrow, latest, as in the list, so the arrows line up down a run. -->
							{#if row.freed !== undefined}<span class="mono vers whole" data-testid="history-freed"
									>{freedShort(formatBytes(row.freed))}</span
								>{:else if row.from === null && row.to && landed(row)}<span class="mono vers whole" data-testid="history-vers"
									>{installedText(row.to)}</span
								>{:else if row.key !== SNAPSHOT_HISTORY_KEY}<span class="mono vers" data-testid="history-vers"
									><span class="from" title={row.from ?? undefined}>{row.from ?? ""}</span>
									<svg class="arrow" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"
										><path d="M1.5 6h8.25M7 3.25 9.75 6 7 8.75" /></svg
									><span class="sr-only">to</span>
									<span class={['to', { struck: row.result !== "updated" }]} title={row.to ?? undefined}>{row.to ?? ""}</span></span
								>{:else}<span class="vers"></span>{/if}
							{#if row.detail || row.checked || (row.result === "updated" && pending.has(`${row.runId}:${row.key}`))}
								<span class="notes">
									{#if row.detail}<span class={['detail', { note: isStopNote(row.detail) }]}>{say(row.detail)}</span>{/if}
									{#if row.checked}
										<!-- No checksum to check against is a risk, said as a note in the problem tone, not grey body text. -->
										{const risk = $derived(row.checked === "size" || row.checked === "none")}
										<span class={['checked', { risk }]} data-testid="history-checked"
											>{#if risk}<Glyph name="bang" color="var(--rust)" />{/if}<span>{CHECKED_SHORT[row.checked]}</span></span
										>
									{/if}
									{#if row.result === "updated" && pending.has(`${row.runId}:${row.key}`)}<span
											class="pending"
											data-testid="restart-pending">{RUN_TEXT.restartPending}</span
										>{/if}
								</span>
							{/if}
							<span class="result" data-testid="history-result"
								>{row.key === SNAPSHOT_HISTORY_KEY && row.result === "updated" ? SYS.snapshotTaken : RESULT[row.result]}</span
							>
							<span class="dur">{formatDuration(row.ms)}</span>
						</li>
					{/each}
				</ul>
			</section>
		{/each}
	{/if}
</div>

<style>
	.history {
		height: 100%;
		overflow: auto;
		padding: var(--s5) var(--s5) var(--s6);
	}
	/* The ring sits inside the area, which fills the window and would clip one drawn outside it. */
	.history:focus-visible {
		outline: 2px solid var(--focus);
		outline-offset: -2px;
	}
	section {
		max-width: 820px;
		margin: 0 auto var(--s5);
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--s2);
		margin: 0 0 var(--s2);
	}
	h2 {
		margin: 0;
		font-size: var(--fs-13);
		font-weight: 640;
		color: var(--text);
		font-variant-numeric: tabular-nums;
	}
	.tag {
		margin-left: var(--s2);
		padding: 1px 6px;
		border: 1px solid var(--line);
		border-radius: 3px;
		font-size: var(--fs-11);
		font-weight: 560;
		color: var(--text-2);
	}
	.pending {
		font-size: var(--fs-12);
		color: var(--sun);
	}
	.checked {
		font-size: var(--fs-12);
		color: var(--text-3);
	}
	/* The glyph stays beside the first line when a phone wraps the note. */
	.checked.risk {
		display: inline-flex;
		align-items: flex-start;
		gap: var(--s1);
		color: var(--rust);
	}
	.checked.risk :global(.glyph) {
		flex: none;
		margin-top: 1px;
	}
	.counts {
		margin-left: var(--s2);
		font-weight: 440;
		color: var(--text-3);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		border-top: 1px solid var(--line-soft);
	}
	/* Name, versions, result, time; the versions cell is the list's three tracks (installed, arrow, latest) at one width,
	   so every arrow in History sits on one line down the page. Notes go under the name, across name and versions. */
	li {
		position: relative;
		display: grid;
		grid-template-columns: 16px minmax(0, 1fr) 232px 96px 64px;
		align-items: center;
		gap: 2px var(--s3);
		min-height: 40px;
		padding: 6px var(--s3) 6px 18px;
		background: var(--surface);
		border-bottom: 1px solid var(--line-soft);
	}
	.band {
		position: absolute;
		left: 0;
		top: 0;
		bottom: 0;
		width: 4px;
		background: var(--band);
	}
	.name {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.notes {
		grid-row: 2;
		grid-column: 2 / 4;
		display: grid;
		gap: 2px;
		min-width: 0;
	}
	.vers {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 20px minmax(0, 1fr);
		align-items: center;
		color: var(--text-2);
		white-space: nowrap;
	}
	.vers.whole {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.from,
	.to {
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.from {
		text-align: right;
	}
	/* The ledger's arrow between versions, so a pair reads the same in both places. */
	.arrow {
		justify-self: center;
		fill: none;
		stroke: var(--text-3);
		stroke-width: 1.4;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.struck {
		text-decoration: line-through;
		text-decoration-color: var(--fail);
		color: var(--text-3);
	}
	/* Go back is a small outlined button in every run header, quiet in text-2 like Restore: a rollback, so it reads as
	   an action and opens its plan before anything happens, never louder than the runs it is about. */
	.go-back {
		color: var(--text-2);
	}
	.go-back:hover:not(:disabled),
	.go-back[aria-expanded="true"] {
		color: var(--text);
	}
	.detail {
		font-size: var(--fs-12);
		color: oklch(0.84 0.09 25);
		/* A failed system step names every package it was given, with no space to break at: it wraps, so the page never scrolls sideways. */
		overflow-wrap: anywhere;
	}
	/* What Stop now put back is a plain note, not a failure. */
	.detail.note {
		color: var(--text-2);
	}
	/* A rolled back app's new version is crossed out and why is said plainly, without failure red. */
	.r-rolled_back .struck {
		text-decoration-color: var(--rust);
	}
	.r-rolled_back .detail {
		color: var(--text-2);
	}
	.r-stopped .struck {
		text-decoration-color: var(--text-3);
	}
	/* Placed, not flowed: the notes row under the name would otherwise pull the result into it. */
	.result {
		grid-row: 1;
		grid-column: 4;
		font-weight: 560;
		color: var(--leaf);
	}
	/* One colour, one meaning: failure red, as in the ledger. A rolled back app was put back safely: rust, as Needs a look. */
	.r-failed .result {
		color: var(--fail);
	}
	.r-rolled_back .result {
		color: var(--rust);
	}
	/* Left alone on purpose: neither done nor failed. */
	.r-skipped .result {
		color: var(--text-2);
	}
	/* Sans numerals, as the rest of the row: mono drew a wide gap before the unit. */
	.dur {
		grid-row: 1;
		grid-column: 5;
		justify-self: end;
		color: var(--text-3);
		font-size: var(--fs-13);
		font-variant-numeric: tabular-nums;
	}
	.empty {
		margin: var(--s6) auto;
		max-width: 820px;
		color: var(--text-3);
	}
	/* Narrow (a phone's browser): each run row stacks the name and versions over the result, with the time at the
	   right. A window dragged under 760 px gets it too (app.css). */
	@media (max-width: 47.4375rem) {
		.history {
			padding: var(--s4) var(--s4) var(--s6);
		}
		li {
			grid-template-columns: 16px minmax(0, max-content) minmax(0, 1fr) auto;
			row-gap: var(--s1);
			padding: var(--s2) var(--s3) var(--s2) 18px;
		}
		.name {
			grid-row: 1;
			grid-column: 2 / 4;
		}
		/* Version, then result, on one line under the name and left-aligned with it. */
		.vers {
			grid-row: 2;
			grid-column: 2;
			grid-template-columns: minmax(0, max-content) 20px minmax(0, max-content);
		}
		.result {
			grid-row: 2;
			grid-column: 3;
			justify-self: start;
		}
		.dur {
			grid-row: 1;
			grid-column: 4;
		}
		.notes {
			grid-row: 3;
			grid-column: 2 / 5;
		}
	}
</style>
