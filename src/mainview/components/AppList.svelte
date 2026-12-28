<script lang="ts">
	import { ADD, BROWSER, COLUMN, FIRST_RUN, TEXT, allFreshLine, emptyLine, noMatch } from "../lib/copy";
	import type { GroupId } from "../lib/copy";
	import type { Model } from "../lib/model.svelte";
	import { ms } from "../lib/motion";
	import { shade } from "../lib/shade";
	import type { Attachment } from "svelte/attachments";
	import type { AnimationConfig } from "svelte/animate";
	import { cubicOut } from "svelte/easing";
	import type { TransitionConfig } from "svelte/transition";
	import AppRow from "./AppRow.svelte";
	import SelfRow from "./SelfRow.svelte";
	import Mark from "./Mark.svelte";
	import Garden from "./Garden.svelte";
	import { isHtmlElement } from "../lib/dom";
	import RestartAll from "./RestartAll.svelte";
	import SystemGroup from "./SystemGroup.svelte";

	let { model }: { model: Model } = $props();

	/** One drawn line of the list: a group's header, or an app's row (`key` set). */
	// `action` is a group's own control line under its heading (Restart all): its own item, so the heading above it
	// stays one height and sticks alone.
	type Item = { id: string; group: GroupId; key?: string; action?: true };

	// Fresh starts folded; the choice lasts for the session. A filter opens it while it is active.
	const FRESH_KEY = "upkeep.freshOpen";
	let freshOpen = $state(readFresh());

	/** The fold state kept for this session; false when storage is blocked. */
	function readFresh(): boolean {
		try {
			return sessionStorage.getItem(FRESH_KEY) === "1";
		} catch {
			return false;
		}
	}

	/** Folds or unfolds Fresh and remembers it; a blocked storage only costs the memory. */
	function toggleFresh() {
		freshOpen = !freshOpen;

		try {
			sessionStorage.setItem(FRESH_KEY, freshOpen ? "1" : "0");
		} catch {
			// Storage can be blocked; the fold still works for this page.
		}
	}

	// An add that lands an app in Fresh opens it, so the new row is there to see.
	// svelte-ignore state_referenced_locally
	let revealed = model.reveal;

	$effect(() => {
		if (model.reveal === revealed) {
			return;
		}

		revealed = model.reveal;

		if (model.apps.some((a) => a.status === "fresh")) {
			freshOpen = true;
		}
	});

	// While the person is in the filter field, or on Add app after a Tab, the head row stays, though all is up to date and
	// the text is gone: it would leave from under their fingers. It goes a moment after they leave it, so the click that
	// left it lands where it was aimed.
	let inHead = $state(false);

	/** Notes that the person left the head row, once the click that left it has landed. */
	function leaveHead(e: FocusEvent & { currentTarget: HTMLElement }) {
		const head = e.currentTarget;
		setTimeout(() => (inHead = head.contains(document.activeElement)), 300);
	}

	const filtering = $derived(model.filter.trim() !== "");
	const freshShown = $derived(freshOpen || filtering);

	/** The list drawn last; `items` hands it back while nothing moved. */
	let lastItems: Array<Item> = [];

	/**
	 * The list's lines as keys only, in screen order. An app event rebuilds the groups, but while every key, its group
	 * and its place stay the same this returns the previous array, so the each block does not reconcile and the slide does
	 * not measure every row; the rows read their app through `appByKey`, which does follow every change.
	 */
	const items: Array<Item> = $derived.by(() => {
		const out: Array<Item> = [];

		for (const group of model.groups) {
			out.push({ id: `g:${group.id}`, group: group.id });

			if (group.id === "restart") {
				out.push({ id: `a:${group.id}`, group: group.id, action: true });
			}

			if (group.id === "fresh" && !freshShown) {
				continue;
			}

			for (const app of group.apps) {
				out.push({ id: app.key, group: group.id, key: app.key });
			}
		}

		const same =
			out.length === lastItems.length && out.every((item, i) => item.id === lastItems[i]?.id && item.group === lastItems[i]?.group);

		if (!same) {
			lastItems = out;
		}

		return lastItems;
	});

	/**
	 * The lines cut into one box per group, so a group's heading sticks only while its own rows are under it and the
	 * next group's box pushes it off. Built from `items`, so it too stays the same array while nothing moved.
	 */
	const sections: Array<{ id: GroupId; lines: Array<Item> }> = $derived.by(() => {
		const out: Array<{ id: GroupId; lines: Array<Item> }> = [];

		for (const item of items) {
			if (!item.key && !item.action) {
				out.push({ id: item.group, lines: [] });
			} else {
				out.at(-1)?.lines.push(item);
			}
		}

		return out;
	});

	/** Where each row stood just before the lines last changed, by key; read by `glide`. */
	let before = new Map<string, DOMRect>();

	/**
	 * flip without its scale: a line or a group's box slides from where it stood. Svelte's flip also scales a box whose
	 * size changed, which squashed a group's rows while the group grew or shrank.
	 */
	function shift(_node: HTMLElement, { from, to }: { from: DOMRect; to: DOMRect }): AnimationConfig {
		return slideFrom(from, to);
	}

	/** The slide from one box to another; none when they stand in the same place. */
	function slideFrom(from: DOMRect, to: DOMRect): AnimationConfig {
		const dx = from.left - to.left;
		const dy = from.top - to.top;

		return dx === 0 && dy === 0
			? { duration: 0 }
			: { duration: ms(320), easing: cubicOut, css: (_t, u) => `transform: translate(${u * dx}px, ${u * dy}px)` };
	}

	/**
	 * A row arriving in another group's box slides from where it stood, as `shift` moves a row inside one box; a row that
	 * is new (or a list drawn afresh) has no earlier place and simply appears. The old element leaves at once, so the
	 * row is never on screen or in the accessibility tree twice. Deferred, so it measures after the new layout.
	 */
	function glide(node: HTMLElement, key: string): () => TransitionConfig {
		return () => {
			const from = before.get(key);
			before.delete(key);

			// The same box `before` measured: the row's button, not the line around it.
			return from ? slideFrom(from, (node.querySelector("[data-row]") ?? node).getBoundingClientRect()) : { duration: 0 };
		};
	}

	const groupById = $derived(new Map(model.groups.map((g) => [g.id, g])));
	const appByKey = $derived(new Map(model.groups.flatMap((g) => g.apps.map((a) => [a.key, a]))));

	const idle = $derived(model.run.phase === "idle");

	// The header tick describes, and acts on, the ready rows the filter shows.
	const shownTicked = $derived(model.shownReady.filter((a) => model.ticked.has(a.key)).length);
	const all = $derived(model.shownReady.length > 0 && shownTicked === model.shownReady.length);
	const some = $derived(shownTicked > 0 && !all);
	const freshCount = $derived(model.apps.filter((a) => a.status === "fresh").length);

	// One tab stop for the whole list: the open row, else the last focused row, else the first.
	let focusKey = $state<string | null>(null);
	const rowKeys = $derived(items.flatMap((i) => (i.key ? [i.key] : [])));

	const tabKey = $derived(
		[model.openKey, focusKey].find((k) => k !== null && rowKeys.includes(k)) ?? rowKeys[0] ?? null,
	);

	let root = $state<HTMLElement | null>(null);

	// Before the DOM moves, note where every row stands: a row that changes group is a new element in its new group's box,
	// and `glide` starts it from here. Taken only when the lines change (`sections` keeps its array otherwise).
	$effect.pre(() => {
		void sections;
		before = new Map(rowButtons().map((b) => [b.dataset.row ?? "", b.getBoundingClientRect()]));
	});

	/** Every drawn row, in screen order, for keyboard moves; empty before the list mounts. */
	function rowButtons(): Array<HTMLElement> {
		return root ? [...root.querySelectorAll<HTMLElement>("[data-row]")] : [];
	}

	/** List keys: PageUp and PageDown move by a screenful, Space ticks, Enter opens, arrows move, `a` adds, Ctrl+A selects all. An open pane follows the focused row. */
	function onkeydown(e: KeyboardEvent) {
		const target = e.target;

		// PageUp and PageDown move row focus by as many rows as the list shows; elsewhere in the list they scroll a page.
		if ((e.key === "PageDown" || e.key === "PageUp") && root) {
			e.preventDefault();
			const dir = e.key === "PageDown" ? 1 : -1;
			const rows = rowButtons();
			const i = isHtmlElement(target) ? rows.indexOf(target) : -1;

			if (i < 0) {
				root.scrollBy({ top: dir * root.clientHeight * 0.9 });

				return;
			}

			const page = Math.max(1, Math.floor((root.clientHeight - 34) / 44));
			const next = rows[Math.max(0, Math.min(rows.length - 1, i + dir * page))];
			next?.focus({ preventScroll: true });
			next?.scrollIntoView({ block: "nearest" });

			if (model.openKey && next?.dataset.row) {
				model.select(next.dataset.row);
			}

			return;
		}

		if (!isHtmlElement(target) || !target.dataset.row) {
			return;
		}

		const key = target.dataset.row;

		if (e.key === " ") {
			// Space ticks the focused row; Enter opens it.
			e.preventDefault();

			// During a run the tick joins the run, as a click does; toggle decides.
			if (model.run.phase !== "checking") {
				model.toggle(key);
			}

			return;
		}

		if (e.key === "ArrowRight") {
			e.preventDefault();
			model.select(key);

			return;
		}

		if (e.key === "ArrowLeft" && model.openKey) {
			e.preventDefault();
			model.close();

			return;
		}

		if (e.key === "a" && !e.ctrlKey && !e.metaKey && !e.altKey) {
			e.preventDefault();
			model.openAdd();

			return;
		}

		if (e.key === "a" && (e.ctrlKey || e.metaKey) && idle) {
			e.preventDefault();
			model.selectAll();

			return;
		}

		const rows = rowButtons();
		const i = rows.indexOf(target);
		const to = new Map([["ArrowDown", i + 1], ["ArrowUp", i - 1], ["Home", 0], ["End", rows.length - 1]]).get(e.key);

		if (to === undefined) {
			return;
		}

		e.preventDefault();
		const next = rows[Math.max(0, Math.min(rows.length - 1, to))];
		const nextKey = next?.dataset.row;

		if (!next || !nextKey) {
			return;
		}

		next.focus({ preventScroll: true });
		next.scrollIntoView({ block: "nearest" });

		if (model.openKey) {
			model.select(nextKey);
		}
	}

	/** Remembers the last focused row, so the list keeps one tab stop there. */
	function onfocusin(e: FocusEvent) {
		const key = isHtmlElement(e.target) ? e.target.dataset.row : undefined;

		if (key) {
			focusKey = key;
		}
	}

	/** Filter field keys: Down enters the list, Enter opens the first match, Escape clears the text first. */
	function onfilterkey(e: KeyboardEvent) {
		const first = rowButtons()[0];

		if (e.key === "ArrowDown" && first) {
			e.preventDefault();
			first.focus({ preventScroll: true });
			first.scrollIntoView({ block: "nearest" });

			return;
		}

		if (e.key === "Enter" && model.filter.trim() && first?.dataset.row) {
			e.preventDefault();
			model.select(first.dataset.row);

			return;
		}

		if (e.key !== "Escape" || !model.filter) {
			return;
		}

		// Escape in the field clears it and goes no further, so an open pane stays open.
		e.preventDefault();
		e.stopPropagation();
		model.filter = "";
	}

	/**
	 * A row the list's bottom edge cuts in half is covered, so the last visible row is whole or absent. Scrolls, resizes
	 * and list changes ask at most once a frame; each pass reads every box before it writes `--cut`, and stops at the
	 * first row past the edge (rows are in screen order).
	 */
	const cutoff: Attachment<HTMLElement> = (node) => {
		const wrap = node.parentElement;
		let frame = 0;

		const update = () => {
			frame = 0;
			const bottom = node.getBoundingClientRect().bottom;
			let cut = 0;

			for (const row of node.querySelectorAll<HTMLElement>(".row, .ghead")) {
				const r = row.getBoundingClientRect();

				if (r.top >= bottom) {
					break;
				}

				if (r.bottom > bottom + 0.5) {
					cut = bottom - r.top;
				}
			}

			wrap?.style.setProperty("--cut", `${Math.max(0, Math.round(cut))}px`);
		};

		const ask = () => {
			frame ||= requestAnimationFrame(update);
		};

		const ro = new ResizeObserver(ask);
		ro.observe(node);
		const mo = new MutationObserver(ask);
		mo.observe(node, { childList: true, subtree: true });
		node.addEventListener("scroll", ask, { passive: true });
		ask();

		return () => {
			cancelAnimationFrame(frame);
			ro.disconnect();
			mo.disconnect();
			node.removeEventListener("scroll", ask);
		};
	};
</script>

<div class="wrap">
	<Garden />
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div class="list" bind:this={root} {onkeydown} {onfocusin} data-testid="app-list" {@attach shade} {@attach cutoff}>
		<div class="ledger">
			<SelfRow {model} />
			{#if model.apps.length === 0 && model.run.phase === "idle"}
				<section class="morning first-run" data-testid="empty-list">
					<span class="morning-mark"><Mark size={32} /></span>
					<!-- With Add app open the pane takes the whole window (App.svelte), so this side has nothing to say. -->
					{#if !model.adding}
						<p data-testid="empty-line">{emptyLine()}</p>
						<div class="keeps" data-testid="empty-keeps">
							<p class="keeps-title" id="empty-keeps-title">{FIRST_RUN.keepsTitle}</p>
							<ul aria-labelledby="empty-keeps-title">
								<li>{FIRST_RUN.keepsReleases}</li>
								<li>{FIRST_RUN.keepsFiles}</li>
								<li>{FIRST_RUN.keepsSystem}</li>
							</ul>
						</div>
					{/if}
					<!-- With the Add pane open its own Scan and Add buttons take over: one place to act, one yellow button. -->
					{#if !model.adding}<div class="morning-actions">
						{#if model.inBrowser}
							<span class="add-elsewhere" data-testid="add-elsewhere">{BROWSER.addElsewhere}</span>
						{:else}
						<button type="button" class="btn primary" data-testid="empty-scan" onclick={() => model.openScan()}>
							{ADD.scan}
						</button>
						<button type="button" class="btn" data-testid="add-app" onclick={() => model.openAdd()}>
							<svg class="plus" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
							{ADD.button}
						</button>
						{/if}
					</div>{/if}
				</section>
			{:else if model.allFresh && !filtering && !inHead}
				<!-- The header already says Everything is fresh, when it was checked, and Check again. -->
				<section class="morning" data-testid="all-fresh">
					<span class="morning-mark"><Mark size={32} /></span>
					<p data-testid="all-fresh-line">{allFreshLine(freshCount)}</p>
					<div class="morning-actions">
						{#if model.inBrowser}
							<span class="add-elsewhere" data-testid="add-elsewhere">{BROWSER.addElsewhere}</span>
						{:else}
						<button type="button" class="btn" data-testid="add-app" onclick={() => model.openAdd()}>
							<svg class="plus" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
							{ADD.button}
						</button>
						{/if}
					</div>
				</section>
			{:else}
				<div class="heads ledger-cols" onfocusin={() => (inHead = true)} onfocusout={leaveHead}>
					<label class="h-tick">
						<input
							type="checkbox"
							tabindex="-1"
							aria-label={TEXT.selectAll}
							data-testid="tick-all"
							checked={all}
							disabled={!idle || model.shownReady.length === 0}
							{@attach (node: HTMLInputElement) => {
								node.indeterminate = some;
							}}
							onchange={() => (all ? model.selectNone() : model.selectAll())}
						/>
					</label>
					<input
						class="filter"
						type="search"
						placeholder={TEXT.filter}
						aria-label={TEXT.filter}
						data-testid="filter"
						bind:value={model.filter}
						onkeydown={onfilterkey}
					/>
					<span class="h-kind" aria-hidden="true" title={COLUMN.kind}>{COLUMN.kind}</span>
					<span class="h-ver" aria-hidden="true" title={COLUMN.version}>{COLUMN.version}</span>
					<span class="h-size" aria-hidden="true" title={COLUMN.size}>{COLUMN.size}</span>
					<span class="h-restore" aria-hidden="true" title={COLUMN.restore}>{COLUMN.restore}</span>
					<span class="h-status" aria-hidden="true" title={COLUMN.status}>{COLUMN.status}</span>
					{#if model.inBrowser}
						<span class="add-elsewhere" data-testid="add-elsewhere">{BROWSER.addElsewhere}</span>
					{:else}
					<!-- On a narrow list the words hide (still its accessible name) and the plus stays, so a long label
						("App hinzufügen") never crowds the Status heading. -->
					<!-- Pressed while the Add pane is open, so the control that opened it reads as on. -->
					<button
						type="button"
						class="btn small quiet add"
						data-testid="add-app"
						title={ADD.button}
						aria-expanded={model.adding}
						onclick={() => model.openAdd()}
					>
						<svg class="plus" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
						<span class="add-word">{ADD.button}</span>
					</button>
					{/if}
				</div>
			{/if}

			{#if filtering && model.shown.length === 0 && model.systemShown.length === 0}
				<div class="nomatch">
					<p data-testid="no-match">{noMatch(model.filter.trim())}</p>
					<button
						type="button"
						class="btn small"
						data-testid="clear-filter"
						onclick={() => {
							model.filter = "";
							document.querySelector<HTMLElement>('[data-testid="filter"]')?.focus();
						}}>{TEXT.clearFilter}</button
					>
				</div>
			{/if}

			{#each sections as section (section.id)}
				{const group = $derived(groupById.get(section.id))}
				<div class="group" animate:shift>
					{#if group}
						<div class="item head">
							<div class={['ghead', { first: group.id === model.groups[0]?.id }]}>
								{#if group.id === "fresh"}
									<h2>
										<button
											type="button"
											class="fold"
											aria-expanded={freshShown}
											data-testid="group-fresh-toggle"
											onclick={toggleFresh}
										>
											<svg class={['chev', { open: freshShown }]} viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"
												><path d="M4.5 2.5 8 6l-3.5 3.5" /></svg
											>
											<span data-testid="group-fresh">{group.label}</span>
											<span class="count mono">{group.apps.length}</span>
										</button>
									</h2>
								{:else}
									<h2 data-testid="group-{group.id}">{group.label}</h2>
									<span class="count mono" data-testid="count-{group.id}">{group.apps.length}</span>
								{/if}
							</div>
						</div>
					{/if}
					{#each section.lines as item (item.id)}
						{const app = $derived(item.key ? appByKey.get(item.key) : undefined)}
						<!-- A row moving to another group glides there from its old place; global, so it also glides when its
							group's box is new. -->
						<div class={['item', { action: item.action }]} animate:shift in:glide|global={item.id}>
							{#if item.action && group}
								<RestartAll apps={group.apps} {model} />
							{:else if app}
								<AppRow {app} {model} tabbable={app.key === tabKey} />
							{/if}
						</div>
					{/each}
				</div>
			{/each}
			<!-- Read-only, last, and outside the rows the keyboard walks and Select all ticks. -->
			{#if model.extras?.settings.system === "show"}<SystemGroup {model} />{/if}
		</div>
	</div>
</div>

<style>
	.wrap {
		position: relative;
		/* Its own stacking context, so the garden's z-index -1 puts it behind the list and above the shell. */
		isolation: isolate;
		height: 100%;
		min-width: 0;
		--cut: 0px;
	}
	/* A row cut by the list's bottom edge is covered: solid ground under a short fade. */
	.wrap::after {
		content: "";
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: var(--cut);
		pointer-events: none;
		background: linear-gradient(transparent, var(--ground) 10px);
	}
	.list {
		container: list / inline-size;
		height: 100%;
		overflow-y: auto;
		overflow-x: hidden;
		overscroll-behavior: contain;
		/* No scroll snap: it pulled a row the keyboard had just brought into view back under the edge.
		   The bottom cover keeps the last visible row whole or absent instead. */
		/* The column header and a group heading stuck under it. */
		scroll-padding-top: 78px;
		--gap: 10px;
		--pad-r: 16px;
	}
	/* The ledger spans the list at every width, so its left inset matches the header's and the footer's. */
	.ledger {
		padding-bottom: 44px;
	}
	.heads {
		position: sticky;
		top: 0;
		z-index: 2;
		display: grid;
		grid-template-columns: var(--cols);
		column-gap: var(--gap);
		align-items: center;
		height: 34px;
		padding: 0 var(--pad-r) 0 0;
		user-select: none;
		-webkit-user-select: none;
		background: var(--ground);
		box-shadow: inset 0 -1px 0 var(--line-soft);
		font-size: var(--fs-11);
		font-weight: 560;
		letter-spacing: 0.02em;
		color: var(--text-3);
		white-space: nowrap;
	}
	/* Rows scrolled under the sticky header fade into it, as the bottom edge fades its cut row. */
	.list:global([data-more-top]) .heads::after {
		content: "";
		position: absolute;
		left: 0;
		right: 0;
		top: 100%;
		height: 10px;
		pointer-events: none;
		background: linear-gradient(var(--ground), transparent);
	}
	.h-tick {
		grid-column: tick;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		margin-right: -6px;
		justify-self: end;
		cursor: pointer;
	}
	/* During a run or a check, or with nothing to tick, the box is off: the same outlined box as when live, at reduced
	   contrast and never filled, so it cannot read as a solid square. A tick or a dash it still shows is drawn in the
	   faint outline's tone. */
	.h-tick:has(input:disabled) {
		cursor: default;
	}
	.h-tick input:disabled {
		opacity: 1;
		background-color: transparent;
		border-color: oklch(0.69 0.025 155 / 0.45);
		box-shadow: none;
	}
	.h-tick input:disabled:checked {
		background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 6.2 5 8.6l4.6-5' fill='none' stroke='%2395a597' stroke-opacity='.6' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
	}
	.h-tick input:disabled:indeterminate {
		background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M3 6h6' fill='none' stroke='%2395a597' stroke-opacity='.6' stroke-width='1.9' stroke-linecap='round'/%3E%3C/svg%3E");
	}
	.filter {
		grid-column: mark / kind;
		height: 26px;
		min-width: 0;
		max-width: 260px;
		margin-left: -2px;
		padding: 0 var(--s2);
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: var(--surface);
		color: var(--text);
		font-size: var(--fs-12);
		letter-spacing: 0;
	}
	.filter::placeholder {
		color: var(--text-3);
	}
	.filter:focus-visible {
		outline-offset: 0;
	}
	/* A heading longer than its column, as some languages write it, is cut with an ellipsis; the title has it whole. */
	.h-kind,
	.h-ver,
	.h-size,
	.h-restore,
	.h-status {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.h-kind {
		grid-column: kind;
	}
	/* Each head fills its column, so its box is the column's box; text alignment does the rest. */
	.h-ver {
		grid-column: ver;
		text-align: center;
	}
	.h-size {
		grid-column: size;
		text-align: right;
	}
	.h-restore {
		grid-column: restore;
		padding-left: var(--s3);
	}
	.h-status {
		grid-column: status;
	}
	@container list (max-width: 56.1875rem) {
		.h-kind,
		.h-size {
			display: none;
		}
		.add-word {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
			white-space: nowrap;
		}
		.add {
			width: 26px;
			padding: 0;
		}
		.filter {
			grid-column: mark / ver;
		}
	}
	@container list (max-width: 39.9375rem) {
		.h-restore {
			display: none;
		}
	}
	/* A group's heading scrolls with its rows. A sticky heading stood over the last sliver of its own rows (reading as
	   an empty group) and over the next row's name; the coloured band on each row carries the group instead. */
	.ghead {
		display: flex;
		align-items: baseline;
		gap: var(--s2);
		height: 44px;
		padding: var(--s5) var(--pad-r) 0 20px;
		/* An automatic scroll never leaves a heading under the sticky column header. */
		scroll-margin-top: 34px;
		/* Opaque, as the rows are, so the garden shows only below the last row. */
		background: var(--ground);
	}
	.ghead.first {
		height: 40px;
		padding-top: var(--s4);
	}
	.ghead h2 {
		margin: 0;
		font-size: var(--fs-13);
		font-weight: 640;
		color: var(--text);
	}
	.count {
		font-size: var(--fs-11);
		color: var(--text-3);
	}
	.fold {
		display: inline-flex;
		align-items: baseline;
		gap: var(--s2);
		margin: 0 0 0 -4px;
		padding: 2px 6px 2px 4px;
		border: 0;
		border-radius: var(--radius-sm);
		background: none;
		font: inherit;
		color: inherit;
		cursor: pointer;
	}
	.fold:hover {
		background: oklch(0.955 0.012 110 / 0.07);
	}
	.chev {
		align-self: center;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.6;
		stroke-linecap: round;
		stroke-linejoin: round;
		transition: transform 150ms ease-out;
	}
	.chev.open {
		transform: rotate(90deg);
	}
	.item.head + .item :global(.row),
	.item.action + .item :global(.row) {
		box-shadow:
			inset 0 1px 0 var(--line-soft),
			inset 0 -1px 0 var(--line-soft);
	}
	/* In a browser a sentence stands where Add app would. It is wider than the Status column, so it takes a line of its
	   own under the column names, and the sticky head grows by that line. */
	.add-elsewhere {
		font-size: var(--fs-12);
		color: var(--text-3);
	}
	.heads .add-elsewhere {
		grid-column: mark / end;
		grid-row: 2;
		padding-bottom: var(--s2);
	}
	.heads:has(.add-elsewhere) {
		grid-template-rows: 34px auto;
		height: auto;
	}
	.list:has(.heads .add-elsewhere) {
		scroll-padding-top: 104px;
	}
	/* Add app sits at the right end of the head row, in the Status column. */
	.add {
		grid-column: status;
		grid-row: 1;
		justify-self: end;
		height: 26px;
		letter-spacing: 0;
		font-size: var(--fs-12);
	}
	.add[aria-expanded="true"] {
		background: oklch(0.955 0.012 110 / 0.12);
		border-color: var(--line);
		color: var(--text);
	}
	.h-status {
		grid-row: 1;
	}
	.plus {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.6;
		stroke-linecap: round;
	}
	.morning-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--s2);
	}
	.nomatch {
		display: flex;
		align-items: center;
		gap: var(--s3);
		margin: var(--s5) 20px;
		color: var(--text-2);
	}
	.nomatch p {
		min-width: 0;
		margin: 0;
		overflow-wrap: anywhere;
	}
	/* The all-fresh morning: one composed block instead of an empty table. */
	.morning {
		display: grid;
		justify-items: start;
		gap: var(--s2);
		padding: var(--s6) 20px var(--s4);
	}
	.morning-mark {
		color: var(--leaf);
	}
	.morning p {
		margin: 0 0 var(--s2);
		color: var(--text-2);
	}
	/* The first run: the block sits in the middle of the empty list, not in its top corner. The ledger takes the
	   list's height only while it holds this block. */
	.ledger:has(> .first-run) {
		display: flex;
		flex-direction: column;
		height: 100%;
	}
	.first-run {
		flex: 1;
		align-content: center;
		justify-items: center;
		max-width: 34rem;
		margin-inline: auto;
		text-align: center;
	}
	.keeps {
		margin-bottom: var(--s3);
		font-size: var(--fs-13);
		color: var(--text-2);
	}
	.first-run .keeps-title {
		margin: 0 0 var(--s1);
		color: var(--text);
	}
	.keeps ul {
		display: grid;
		gap: 2px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	/* Narrow (a phone's browser): the head row is Select all, the filter and Add app; the column names go, since each
	   row is a card that labels itself. A window dragged under 760 px gets it too (app.css). */
	@media (max-width: 47.4375rem) {
		.list,
		.list:has(.heads .add-elsewhere) {
			scroll-padding-top: 120px;
		}
		.item.head {
			top: 60px;
		}
		/* The phone's box draws its 44 px target as a clear border and its outline as an inset ring: the off box keeps
		   that ring, faint. */
		.h-tick input:disabled {
			border-color: transparent;
			box-shadow: inset 0 0 0 1.5px oklch(0.69 0.025 155 / 0.45);
		}
		.heads {
			display: flex;
			flex-wrap: wrap;
			column-gap: var(--s2);
			height: auto;
			padding: var(--s2) var(--s4) var(--s2) 0;
			white-space: normal;
		}
		.h-tick {
			flex: none;
			width: 44px;
			height: 44px;
			margin: 0;
		}
		.filter {
			flex: 1;
			height: 44px;
			max-width: none;
			margin: 0;
		}
		.h-kind,
		.h-ver,
		.h-size,
		.h-restore,
		.h-status {
			display: none;
		}
		.heads .add-elsewhere {
			flex: 1 0 100%;
			padding: var(--s1) 0 var(--s1) 52px;
		}
		.add {
			height: 44px;
		}
		.ghead,
		.ghead.first {
			align-items: center;
			height: auto;
			min-height: 44px;
			padding: var(--s3) var(--s4) var(--s1);
			scroll-margin-top: 60px;
		}
		.fold {
			align-items: center;
			min-height: 44px;
			margin-left: -8px;
			padding: 0 var(--s3) 0 var(--s2);
		}
		.nomatch {
			flex-wrap: wrap;
			margin: var(--s5) var(--s4);
		}
		.morning {
			padding: var(--s6) var(--s4) var(--s4);
		}
	}
</style>
