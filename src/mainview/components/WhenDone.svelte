<script lang="ts">
	import { TEXT, WHEN, refusedText, shutDownIn, suspendIn } from "../lib/copy";
	import { toldSeconds } from "../lib/countdown";
	import { focusOptions } from "../lib/input";
	import type { Model } from "../lib/model.svelte";
	import type { WhenDone } from "../../shared/types";
	import type { Attachment } from "svelte/attachments";

	let { model }: { model: Model } = $props();

	const wd = $derived(model.whenDone);
	const installing = $derived(model.run.phase === "installing");

	// Suspend and Shut down only where logind allows them; the current choice stays listed so the box never lies.
	const choices = $derived(
		(["nothing", "quit", "suspend", "poweroff"] as const).filter(
			(c) => c === wd.choice || (c !== "suspend" && c !== "poweroff") || wd.can[c],
		),
	);

	const label = $derived<Record<WhenDone, string>>({
		nothing: WHEN.nothing,
		quit: WHEN.quit,
		suspend: WHEN.suspend,
		poweroff: WHEN.poweroff,
	});

	// The seconds are counted here; the engine tells only the moment it acts.
	let now = $state(Date.now());
	let start = $state(0);

	$effect(() => {
		if (!wd.countdown) {
			return;
		}

		// Read from a local, not from `now`: reading the state here would rerun this effect, and reset `start`, every tick.
		const at = Date.now();
		now = at;
		start = Math.max(0, Math.ceil((wd.countdown.at - at) / 1000));
		const timer = setInterval(() => (now = Date.now()), 250);

		return () => clearInterval(timer);
	});

	const left = $derived(wd.countdown ? Math.max(0, Math.ceil((wd.countdown.at - now) / 1000)) : 0);

	/** The countdown's sentence at `n` seconds, in the words of the action it counts down to. */
	const sentence = (n: number) => (wd.countdown?.action === "suspend" ? suspendIn(n) : shutDownIn(n));

	const note = $derived.by(() => {
		const c = wd.cancelled;

		if (!c || installing) {
			return null;
		}

		const lead = c.action === "suspend" ? WHEN.notSuspended : WHEN.notShutDown;
		const why = c.why === "refused" ? refusedText(c.detail ?? "") : WHEN[c.why];

		return `${lead} ${why}`;
	});

	// What a screen reader hears: the countdown at its start, at 10 s and over its last 5, not every second; or the note.
	const told = $derived(wd.countdown ? sentence(toldSeconds(left, start)) : (note ?? ""));

	/**
	 * Cancels the countdown and puts focus on the summary's Done, else the state sentence, else Show log (History and
	 * Settings have neither), so it does not fall to the page when Cancel goes.
	 */
	function cancel() {
		void model.cancelWhenDone();

		const target = ["done", "state-sentence", "log-toggle"]
			.map((id) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`))
			.find((el) => el !== null);

		target?.focus(focusOptions());
	}

	/** Escape cancels a countdown, before it closes the log or the pane (App.svelte leaves Escape alone meanwhile). */
	function onkeydown(e: KeyboardEvent) {
		if (e.key === "Escape" && wd.countdown) {
			e.preventDefault();
			cancel();
		}
	}

	/** A countdown that appears takes focus on its Cancel, so one key stops a suspend or shut-down that is coming. */
	const takeFocus: Attachment<HTMLButtonElement> = (button) => {
		button.focus(focusOptions());
	};
</script>

<svelte:window {onkeydown} />

<!-- One live region that stays in the page, so what is put in it is read; the visible lines are not live. -->
<span class="sr-only" role="status" data-testid="when-said">{told}</span>

{#if wd.countdown}
	<div class="when">
		<span class="line" data-testid="when-countdown">{sentence(left)}</span>
		<button type="button" class="btn primary" data-testid="when-cancel" onclick={cancel} {@attach takeFocus}
			>{WHEN.cancel}</button
		>
	</div>
{:else if note}
	<div class="when">
		<span class="line" data-testid="when-note">{note}</span>
		<!-- On the summary its own Done takes the note away; after it, this one does. -->
		{#if model.run.phase !== "summary"}
			<button type="button" class="btn small" data-testid="when-note-done" onclick={() => model.cancelWhenDone()}
				>{TEXT.done}</button
			>
		{/if}
	</div>
{:else if installing}
	<label class="when choose">
		<span class="line">{WHEN.label}</span>
		<select
			value={wd.choice}
			data-testid="when-done"
			onchange={(e) => {
				const picked = choices.find((c) => c === e.currentTarget.value);
				if (picked) void model.setWhenDone(picked);
			}}
		>
			{#each choices as c (c)}
				<option value={c} data-testid="when-{c}">{label[c]}</option>
			{/each}
		</select>
	</label>
{/if}

<style>
	.when {
		display: flex;
		align-items: center;
		gap: var(--s2);
		min-width: 0;
	}
	.line {
		color: var(--text-2);
		font-size: var(--fs-12);
		max-width: 30em;
	}
	/* The choice sits at the small buttons' height, with their border and type, as Pause for does. */
	select {
		height: 26px;
		padding: 0 var(--s2);
		border-radius: var(--radius);
		border: 1px solid var(--line);
		background: transparent;
		font-size: var(--fs-12);
		font-weight: 560;
		cursor: pointer;
	}
	select option {
		background: var(--ground);
	}
</style>
