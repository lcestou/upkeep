<script lang="ts">
	import { TEXT } from "../lib/copy";
	import { clockTime } from "../lib/format";
	import type { Model } from "../lib/model.svelte";
	import { ms } from "../lib/motion";
	import { fly } from "svelte/transition";

	let { model, bottom }: { model: Model; bottom: number } = $props();

	let scroller = $state<HTMLElement | null>(null);
	const names = $derived(new Map(model.apps.map((a) => [a.key, a.name])));

	// The app column is as wide as the longest name in the lines shown, up to 20 characters (the font is monospaced), so
	// a short name does not leave a wide gap before the message.
	const whoWidth = $derived(
		Math.min(20, Math.max(0, ...model.log.map((l) => (l.key ? (names.get(l.key) ?? l.key).length : 0)))),
	);

	// Following the newest line is on when the drawer opens, even with lines already in it; scrolling up to read an
	// older line pauses it, and so does the Pause button.
	let following = $state(true);

	// Where Upkeep's own move left the list, so the scroll event that follows a frame later is not read as the reader's.
	let ours: number | null = null;

	/**
	 * Moves the list to its newest line and notes where that left it. A move that changes nothing fires no event, so it
	 * notes nothing, and the reader's next scroll still counts.
	 */
	function toBottom(el: HTMLElement): void {
		const was = el.scrollTop;
		el.scrollTop = el.scrollHeight;

		if (el.scrollTop !== was) {
			ours = el.scrollTop;
		}
	}

	$effect(() => {
		void model.log.length;
		const el = scroller;

		if (el && following) {
			toBottom(el);
		}
	});

	/**
	 * A scroll the reader made: up away from the bottom pauses following, back down to the bottom follows again. The
	 * event of Upkeep's own move is skipped, known by the list still standing where that move left it: arriving after
	 * Pause, it would read as the reader at the bottom and follow again, which a busy machine made happen often. A
	 * reader's wheel in the same frame moves the list elsewhere, so it still counts.
	 */
	function scrolled(): void {
		const el = scroller;

		if (!el) {
			return;
		}

		const mine = ours !== null && el.scrollTop === ours;
		ours = null;

		if (!mine) {
			following = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
		}
	}

	/** Pauses following where the reader is, or follows again from the newest line. */
	function toggleFollow(): void {
		following = !following;
		const el = scroller;

		if (following && el) {
			toBottom(el);
		}
	}
</script>

<section
	class={['drawer', { bare: model.log.length === 0 }]}
	id="log-drawer"
	data-testid="log-drawer"
	aria-label={TEXT.logTitle}
	style:bottom="{bottom}px"
	transition:fly={{ y: 24, duration: ms(220) }}
>
	<header>
		<h2>{TEXT.logTitle}</h2>
		<div class="actions">
			{#if model.log.length > 0}
				<button
					type="button"
					class="btn small"
					id="log-follow"
					data-testid="log-follow"
					onclick={toggleFollow}>{following ? TEXT.logPause : TEXT.logFollow}</button
				>
			{/if}
			{#if !model.inBrowser}
				<button type="button" class="btn small" data-testid="open-log" onclick={() => model.send("open", { what: "log" })}
					>{TEXT.openLog}</button
				>
			{/if}
		</div>
	</header>
	<div class="scroll" bind:this={scroller} onscroll={scrolled}>
		{#if model.log.length === 0}
			<p class="empty">{TEXT.noLog}</p>
		{:else}
			<ol class="lines mono" style:--who="{whoWidth}ch">
				{#each model.log as line (line.id)}
					<li>
						<time>{clockTime(line.at)}</time>
						<span class="who">{line.key ? (names.get(line.key) ?? line.key) : ""}</span>
						<span class="text">{line.text}</span>
					</li>
				{/each}
			</ol>
		{/if}
	</div>
</section>

<style>
	.drawer {
		position: fixed;
		left: 0;
		right: 0;
		/* A bottom sheet attached to the footer, covering what is behind it: about 45 percent of the list area. */
		height: calc((100vh - 120px) * 0.45);
		display: flex;
		flex-direction: column;
		border-top: 1px solid var(--line);
		background: oklch(0.165 0.02 165);
		box-shadow: var(--shadow-pop);
		z-index: 4;
	}
	/* A fade over the rows just above the drawer's edge, so a row cut in half reads as going under the sheet. */
	.drawer::before {
		content: "";
		position: absolute;
		left: 0;
		right: 0;
		bottom: 100%;
		height: 28px;
		background: linear-gradient(transparent, oklch(0.08 0.02 165 / 0.7));
		pointer-events: none;
	}
	/* With no lines yet the drawer is only as tall as its title and one sentence, not a sheet over the list. */
	.drawer.bare {
		height: auto;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: var(--s2) var(--s3) var(--s2) var(--s4);
		border-bottom: 1px solid var(--line-soft);
	}
	.actions {
		display: flex;
		gap: var(--s2);
	}
	h2 {
		margin: 0;
		font-size: var(--fs-13);
		font-weight: 640;
	}
	.scroll {
		flex: 1;
		overflow: auto;
		padding: var(--s2) var(--s4) var(--s3);
		/* A new line lays out and paints only this box, not the window behind the drawer. */
		contain: content;
	}
	.empty {
		margin: var(--s3) 0;
		color: var(--text-3);
	}
	.lines {
		list-style: none;
		margin: 0;
		padding: 0;
		font-size: var(--fs-11);
		line-height: 1.7;
		color: var(--text-2);
	}
	li {
		display: grid;
		/* Fixed time and app columns: a line with no time or no app keeps its message in the message column. */
		grid-template-columns: 8ch var(--who) minmax(0, 1fr);
		gap: var(--s3);
	}
	time {
		color: var(--text-3);
	}
	.who {
		color: var(--water);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.text {
		color: var(--text);
		overflow-wrap: anywhere;
		/* An output line carrying several lines keeps its breaks, each indented under the message column. */
		white-space: pre-wrap;
	}
</style>
