<script lang="ts">
	import { match, say } from "../lib/engine-say";
	import type { AppState } from "../../shared/types";
	import { CHIP, KIND_LABEL, NOT_APPLICABLE, NO_RESTORE, TEXT, WATCH, canRestoreTo, quietLine, statusText } from "../lib/copy";
	import { fitLine, fitWords } from "../lib/fit";
	import { formatBytes, shortPaths } from "../lib/format";
	import { IN_RUN } from '../lib/model.svelte';
import type { Model } from '../lib/model.svelte';
	import { ms } from "../lib/motion";
	import { CARE, glyphColor, restoreText } from "../lib/state";
	import { quietOf } from "../lib/quiet";
	import { fade } from "svelte/transition";
	import Glyph from "./Glyph.svelte";
	import Stem from "./Stem.svelte";
	import Versions from "./Versions.svelte";

	/** The engine sentences that mean Upkeep, not the owner, put the hold on (engine.ts, a changed file or repository). */
	const UPKEEP_HOLDS: ReadonlySet<string> = new Set(["releaseChanged", "repoReplaced"]);

	let { app, model, tabbable }: { app: AppState; model: Model; tabbable: boolean } = $props();

	// A fresh app with a sign since its update sits in Needs a look, so it reads as one: rust band, warning glyph and
	// "Needs a look", with the sign's chip saying why.
	const watched = $derived(app.status === "fresh" && app.watch !== undefined);
	const shown = $derived(watched ? "problem" : app.status);
	const care = $derived(CARE[shown]);
	const open = $derived(model.openKey === app.key);
	const fresh = $derived(app.status === "fresh" && !watched);
	const inRun = $derived(model.run.phase === "installing");
	const place = $derived(model.queue.findIndex((a) => a.key === app.key) + 1);
	const from = $derived(model.run.results.find((r) => r.key === app.key)?.from ?? null);
	const restore = $derived(restoreText(app));
	const stemmed = $derived(app.status === "working" || app.status === "done");

	// Every held row says why in Status. A plain hold says who held it, security fix or not: the chip stays the row's one
	// security mark, so Status never says it twice. Upkeep holds a release whose file or repository changed; its
	// reason line says what to check. Any other detail on a held row is an older note, not why it is held.
	const heldPlain = $derived(app.status === "held" && !app.paused && !app.skipped && !app.settles);
	const upkeepHold = $derived(heldPlain && UPKEEP_HOLDS.has(match(app.detail ?? "")?.id ?? ""));

	// A ready row may carry why its last try ended; it reads like any reason line.
	const sentence = $derived(
		app.detail && (upkeepHold || ["problem", "failed", "rolled_back", "stopped", "done", "ready"].includes(app.status))
			? say(app.detail)
			: null,
	);

	// While a row is re-checked it keeps what it showed before: its versions and its (disabled) tick.
	const was = $derived(app.status === "checking" ? model.prior[app.key] : undefined);
	const look = $derived(was ? { ...app, status: was } : app);

	// An empty restore point is one dash in every row; its title says why (none kept yet, or this kind keeps none), and
	// the pane says it in words.
	const canRestore = $derived(app.canRestore);
	const noVersions = $derived(app.installed === null && app.latest === null && !app.versionless);

	// During a run only the working row and a failure burn at full colour; the rest of the run steps back.
	const back = $derived(inRun && (app.status === "queued" || app.status === "done"));
	const chip = CHIP.running;

	// A fresh row waiting on a restart sits under the "Restart to finish" heading and already shows its name. A row with
	// no version to show says why in Status, so the Version column holds only versions or the dash.
	const statusWord = $derived(
		fresh
			? app.restartToApply
				? app.canRestart
					? TEXT.restartToFinish
					: TEXT.reopenToFinish
				: app.versionless
					? TEXT.versionless
					: ""
			: heldPlain
				? upkeepHold
					? TEXT.heldByUpkeep
					: TEXT.heldByYou
				: watched && restore
					? canRestoreTo(restore)
					: statusText({ ...app, status: shown }),
	);

	// The bare group word (Ready, Needs a look, Held, By hand, Checking, Restart to finish) only repeats the heading above the row (and
	// Checking its shimmer): it stays for a screen reader and leaves the cell for what is this row's own (Skipping,
	// Paused until, Held by you, Can restore, Restart, a run state).
	const plainWord = $derived(
		shown === "checking" ||
			shown === "ready" ||
			(shown === "problem" && !(watched && restore)) ||
			shown === "manual" ||
			(fresh && app.restartToApply === true),
	);

	// Kind names how the app installs, in every state and group, so the column never changes meaning row to row.
	const kindWord = $derived(KIND_LABEL[app.kind]);

	// An empty size cell says why in its title: a fresh app has nothing to download, else its source gave no size.
	const size = $derived(fresh ? null : (app.size ?? null));
	const sizeWhy = $derived(fresh ? TEXT.nothingToDownload : TEXT.sizeUnknown);

	// Asked again whenever the engine's events change this app's iconKey, never only on mount.
	$effect(() => {
		void model.askIcon(app);
	});

	const icon = $derived(model.iconOf(app));

	// The quiet line's clock ticks only while the row works; the newest log line is read only then too.
	let now = $state(Date.now());

	$effect(() => {
		if (app.status !== "working") {
			return;
		}

		now = Date.now();
		const id = setInterval(() => (now = Date.now()), 15_000);

		return () => clearInterval(id);
	});

	// The command as a string: a new app object with the same command keeps the attachment, which re-fits only on a new text.
	const runText = $derived(app.run ?? "");

	const lastLine = $derived(app.status === "working" ? model.log.findLast((l) => l.key === app.key)?.at : undefined);
	const quiet = $derived(quietOf(app, lastLine, now));

	// What a working row waits for after Stop now (an engine sentence), else its quiet line.
	const workLine = $derived(
		// The row has room for the short form only; the pane carries the step's limit too.
		app.status === "working" && app.waiting ? say(app.waiting) : quiet ? quietLine(quiet.m, null) : null,
	);

	// Why a row with a sign since its update needs a look, said as its reason line, never shrunk to a glyph; a row's
	// own sentence or work line comes first.
	const watchLine = $derived(app.watch && sentence === null && workLine === null ? WATCH.chip[app.watch.sign] : null);
</script>

<div
	class="row ledger-cols s-{shown}"
	class:fresh
	class:said={sentence !== null || workLine !== null || watchLine !== null}
	class:quiet={quiet !== null && !app.waiting && !model.run.stoppingNow}
	class:wide={sentence !== null && noVersions}
	class:open
	class:back
	class:dim={inRun && !IN_RUN.has(app.status)}
	data-testid="row-{app.key}"
	style:--band={care.band}
>
	<span class="band" aria-hidden="true"></span>
	<span class="cell tick">
		<!-- The row being installed keeps its number too, so the gutter counts 1, 2, 3 down the run. -->
		{#if (app.status === "queued" || app.status === "working") && place > 0}
			<span class="place mono" class:now={app.status === "working"} data-testid="place-{app.key}">{place}</span>
		{:else if look.status === "ready"}
			<!-- The label widens the hit area past the 16 px box to 28 px; Space on the row ticks it from the keyboard. -->
			<label class="tickhit">
				<input
					type="checkbox"
					tabindex="-1"
					checked={model.ticked.has(app.key)}
					disabled={model.run.phase === "checking" || (model.run.phase === "installing" && model.run.stopping)}
					aria-labelledby="name-{app.key}"
					data-testid="tick-{app.key}"
					onclick={(e) => {
						model.toggle(app.key, e.shiftKey);
						// During a run a tick asks to join instead of ticking: the box shows the model, not the click.
						e.currentTarget.checked = model.ticked.has(app.key);
					}}
				/>
			</label>
		{/if}
	</span>
	<button
		type="button"
		class="hit"
		data-row={app.key}
		tabindex={tabbable ? 0 : -1}
		aria-current={open ? "true" : undefined}
		aria-expanded={open}
		aria-controls="inspector"
		data-testid="open-{app.key}"
		onclick={() => model.select(app.key)}
	>
		<span class="cell mark"><Glyph name={care.glyph} color={glyphColor(shown)} /></span>
		<span class="cell name" class:slotted={icon || model.anyIcon}>
			<!-- One line: each chip shrinks to its glyph when the name needs the room; nothing wraps or is cut. The repo
				lives in the pane only, so every row's line reads the same. -->
			<span class="line" {@attach fitLine}>
				<span class="tag-name" id="name-{app.key}" title={app.name}
					>{#if icon}<img class="app-icon" src={icon} alt="" width="16" height="16" data-testid="icon-{app.key}" />{:else if model.anyIcon}<span
							class="app-icon"
							aria-hidden="true"
							data-testid="icon-slot-{app.key}"
						></span>{/if}{app.name}</span
				>
				{#if app.running || (!fresh && (app.sudo || app.auto || app.security))}
					<span class="chips">
						{#if app.running}<span class="chip-use" title={chip.title} data-testid="chip-running"
								><span class="dot" aria-hidden="true"></span><span class="ct">{chip.text}</span></span
							>{/if}
						{#if app.sudo && !fresh}<span class="chip" title={CHIP.root.title} data-testid="chip-root"
								><svg class="cg lock" viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"
									><path d="M3.5 5.5V4a2.5 2.5 0 0 1 5 0v1.5M2.75 5.5h6.5v4.25h-6.5Z" /></svg
								><span class="ct">{CHIP.root.text}</span></span
							>{/if}
						{#if app.security && !fresh}<span class="chip sec" title={CHIP.security.title} data-testid="chip-security"
								><svg class="cg shield" viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"
									><path d="M6 1.25 2.25 2.75v3c0 2.4 1.6 4.1 3.75 5 2.15-.9 3.75-2.6 3.75-5v-3Z" /></svg
								><span class="ct">{CHIP.security.text}</span></span
							>{/if}
						{#if app.auto && !fresh}<span class="chip" title={CHIP.auto.title} data-testid="chip-auto"
								><span class="cg auto-tile" aria-hidden="true"></span><span class="ct">{CHIP.auto.text}</span></span
							>{/if}
					</span>
				{/if}
			</span>
			{#if sentence}<span class="sentence" title={sentence} data-testid="sentence-{app.key}">{shortPaths(sentence)}</span>{/if}
			{#if watchLine}<span class="sentence" title={WATCH.title} data-testid="chip-watch-{app.key}">{watchLine}</span>{/if}
			{#if workLine}<span class="sentence" title={workLine} data-testid="{app.waiting ? 'wait' : 'quiet'}-{app.key}">{workLine}</span
				>{/if}
		</span>
		<span class="cell kind" title={kindWord}><span class="kind-in">{kindWord}</span></span>
		<span class="cell ver"><Versions app={look} {from} row /></span>
		<span class="cell size mono">
			{#if size !== null}{formatBytes(size)}{:else}<span class="na" aria-hidden="true" title={sizeWhy} data-testid="size-na-{app.key}"
					>{NOT_APPLICABLE}</span
				><span class="sr-only">{sizeWhy}</span>{/if}
		</span>
		<span class="cell restore">
			{#key restore}
				<span class="restore-in" in:fade={{ duration: ms(240) }}>
					{#if restore}
						<svg class="saved" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"
							><path d="M2.25 6.25 4.75 8.75 9.75 3.5" /></svg
						><span class="mono point" title={restore}>{restore}</span>
					{:else}
						<span
							class="na"
							aria-hidden="true"
							title={canRestore ? TEXT.noRestoreYet : (NO_RESTORE[app.kind] ?? TEXT.noCopyKept)}
							data-testid="restore-na-{app.key}">{NOT_APPLICABLE}</span
						><span class="sr-only">{TEXT.none}</span>
					{/if}
				</span>
			{/key}
		</span>
		<span class="cell status">
			{#if stemmed}
				<Stem {app} />
			{:else if app.status === "manual" && app.run}
				<!-- "Run" makes the cell an instruction like every other status, with the command still readable at a glance. -->
				<span class="run-line">
					<span class="run-label">{TEXT.runCommand}</span>
					<span class="sr-only">{app.run}</span>
					<span class="command mono" aria-hidden="true" title={app.run} data-testid="status-{app.key}" {@attach fitWords(runText)}
					></span>
				</span>
			{:else}
				<span class="status-text" class:sr-only={plainWord} title={statusWord || undefined} data-testid="status-{app.key}"
					>{statusWord}</span
				>
			{/if}
		</span>
		<!-- Always present and absolutely placed, so opening a row never changes the button's set of grid items. -->
		<svg class="marker" class:shown={open} viewBox="0 0 8 14" aria-hidden="true"><path d="M8 0v14L1 7Z" /></svg>
	</button>
	{#if quiet !== null && !app.waiting && !model.run.stoppingNow}
		<!-- Outside the row's own button: a quiet row carries its Stop now where the reason is read. The list stays one
			tab stop; from the keyboard the footer's Stop after this one escalates to Stop now. -->
		<button
			type="button"
			class="btn small row-stop"
			data-testid="stop-now-{app.key}"
			tabindex="-1"
			onclick={() => model.stopNow()}>{TEXT.stopNow}</button
		>
	{/if}
</div>

<style>
	/* Column sets follow the list's own width, so the same rows serve the full ledger and the narrowed one beside the inspector. */
	.row {
		position: relative;
		display: grid;
		grid-template-columns: var(--cols);
		column-gap: var(--gap);
		align-items: center;
		height: 44px;
		padding-right: var(--pad-r);
		background: var(--surface);
		/* The hairline is drawn, not laid out, so the row's height centres its text exactly. */
		box-shadow: inset 0 -1px 0 var(--line-soft);
		/* A focused row clears the sticky column header (34 px), the group heading stuck under it (44 px) and the
		   covered bottom edge. */
		scroll-margin: 86px 0 8px;
		transition:
			opacity 240ms ease-out,
			background-color 100ms ease-out;
	}
	@container list (max-width: 899px) {
		.kind,
		.size {
			display: none;
		}
	}
	@container list (max-width: 639px) {
		.restore {
			display: none;
		}
	}
	/* A reason at rest may take two lines; a failed row in a run keeps 44 px and one line (the pane has it whole). */
	.row.said {
		height: 56px;
	}
	.row.said.s-failed,
	.row.said.s-rolled_back {
		height: 44px;
	}
	.s-failed .sentence,
	.s-rolled_back .sentence {
		-webkit-line-clamp: 1;
		line-clamp: 1;
	}
	/* A quiet row reads its line and keeps its Stop now under the status, so its cells sit at the top. */
	.row.quiet {
		height: 76px;
	}
	.row.quiet .hit {
		align-items: start;
		padding-top: 10px;
	}
	.row-stop {
		position: absolute;
		right: var(--pad-r);
		bottom: 8px;
	}
	/* Opaque on the list's ground, so the garden behind the list never shows through a row. */
	.row.fresh {
		height: 36px;
		background: var(--ground);
	}
	.row:hover {
		background: var(--raised);
	}
	.row.open {
		background: var(--raised);
	}
	/* 72 percent on the row's contents, and the faintest text steps up a tone so it still measures 4.5:1 once dimmed.
	   The ground stays opaque (the dimmed surface mixed in), so the garden behind the list never shows through. */
	.row.dim {
		background: color-mix(in oklch, var(--surface) 72%, var(--ground));
		--text-3: var(--text-2);
		--rust: oklch(0.8 0.12 44);
		--bloom: oklch(0.82 0.13 352);
		--frost: oklch(0.84 0.03 250);
	}
	.row.dim > * {
		opacity: 0.72;
	}
	.band {
		position: absolute;
		left: 0;
		top: 0;
		bottom: 0;
		width: 4px;
		background: var(--band);
	}
	.fresh .band {
		opacity: 0.3;
	}
	.back .band {
		opacity: 0.4;
	}
	.fresh .mark,
	.back .mark,
	.back .place {
		--glyph: var(--text-3);
		color: var(--text-3);
	}
	.fresh .mark :global(.glyph),
	.back .mark :global(.glyph) {
		color: var(--text-3) !important;
	}
	.back .tag-name {
		color: var(--text-2);
	}
	.back .status-text,
	.back :global(.caption) {
		color: var(--text-3) !important;
	}
	.tick {
		display: flex;
		justify-content: flex-end;
		align-items: center;
		align-self: stretch;
	}
	.tickhit {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		margin-right: -6px;
		cursor: pointer;
	}
	.place {
		width: 16px;
		text-align: center;
		font-size: var(--fs-11);
		color: var(--sun);
	}
	.place.now {
		color: var(--water);
	}
	.hit {
		position: relative;
		grid-column: 2 / -1;
		display: grid;
		grid-template-columns: var(--hit-cols);
		column-gap: var(--gap);
		align-items: center;
		align-self: stretch;
		min-width: 0;
		margin: 0;
		padding: 0;
		border: 0;
		background: none;
		text-align: left;
		cursor: pointer;
	}
	.hit:focus-visible {
		outline: 2px solid var(--focus);
		outline-offset: -2px;
		border-radius: var(--radius-sm);
	}
	.marker {
		position: absolute;
		right: calc(-1 * var(--pad-r));
		top: 50%;
		width: 8px;
		height: 14px;
		transform: translateY(-50%);
		fill: var(--text);
		visibility: hidden;
	}
	.marker.shown {
		visibility: visible;
	}
	/* Every cell names its column, so no cell's place depends on which others are shown. */
	.mark {
		grid-column: mark;
	}
	.name {
		grid-column: name;
	}
	.kind {
		grid-column: kind;
		min-width: 0;
	}
	/* One line, as every cell: a kind longer than its column, as some languages write it, takes the ellipsis; the title
	   has it whole. */
	.kind-in {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.ver {
		grid-column: ver;
	}
	.size {
		grid-column: size;
	}
	.restore {
		grid-column: restore;
	}
	.status {
		grid-column: status;
	}
	/* One row: every cell keeps its column, and a reason sits in the name column under the name, never a second row. */
	.cell {
		grid-row: 1;
		min-width: 0;
	}
	.mark {
		display: flex;
		justify-content: center;
	}
	.name {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.line {
		display: flex;
		flex-wrap: nowrap;
		align-items: center;
		column-gap: var(--s2);
		height: 18px;
		overflow: hidden;
		min-width: 0;
	}
	.chips {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: var(--s1);
	}
	.cg {
		display: none;
	}
	/* A chip shows only its glyph on a narrow row, and keeps its words for assistive tech: a security fix, root, auto.
	   In use is not a chip: its dot means nothing alone, so it keeps its words. */
	.line:global(.compact) .chip .ct {
		display: inline;
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	.line:global(.compact) .cg {
		display: inline-block;
	}
	.line:global(.compact) .chip {
		padding: 0 4px;
	}
	/* Last resort, when even glyph chips do not fit: the name takes the browser's ellipsis, the chips stay whole. */
	.line:global(.compact) .tag-name {
		flex: 0 1 auto;
		min-width: 0;
	}
	/* The letter is drawn, not text, so the chip's text stays "Auto". */
	.auto-tile::before {
		content: "A";
		font-weight: 700;
	}
	/* The breaking-change sign's colour: a fix worth reading about, not an alarm. */
	.sec {
		color: var(--rust);
		border-color: var(--rust);
	}
	.shield {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.4;
		stroke-linejoin: round;
	}
	.lock {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.4;
		stroke-linejoin: round;
	}
	.tag-name {
		flex: none;
		line-height: 18px;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.fresh .tag-name {
		font-weight: 560;
		color: var(--text-2);
	}
	.app-icon {
		display: inline-block;
		width: 16px;
		height: 16px;
		margin-right: var(--s1);
		vertical-align: -3px;
		object-fit: contain;
	}
	.fresh .app-icon {
		opacity: 0.55;
	}
	.chip,
	.chip-use {
		flex: none;
	}
	/* In use is a status mark, not a control: a dot and two words. */
	.chip-use {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		height: 18px;
		font-size: var(--fs-11);
		font-weight: 540;
		color: var(--text-2);
		white-space: nowrap;
		cursor: help;
	}
	.dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--text-2);
	}
	/* Reasons wrap to two lines at most, with the browser's own ellipsis. */
	.sentence {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow: hidden;
		font-size: var(--fs-12);
		line-height: 15px;
		color: var(--text-2);
	}
	/* Under an icon or its empty slot, the lines below the name start where the name's text starts. */
	.slotted .sentence {
		padding-left: calc(16px + var(--s1));
	}
	.s-problem .sentence,
	.s-rolled_back .sentence {
		color: oklch(0.84 0.08 48);
	}
	.s-failed .sentence {
		color: oklch(0.84 0.09 25);
	}
	.kind {
		font-size: var(--fs-12);
		color: var(--text-3);
	}
	/* A cell that does not apply to the row: one faint em dash in the body face, in a mono column too, with the reason
	   in its title. */
	.na {
		font-family: var(--sans);
		color: var(--text-3);
		cursor: help;
	}
	.size {
		text-align: right;
		color: var(--text-2);
	}
	.restore {
		padding-left: var(--s3);
		color: var(--text-2);
	}
	/* A block-level flex box: an inline one sat on the line's baseline and rode 3 px above the row's centre. */
	.restore-in {
		display: flex;
		align-items: center;
		gap: 5px;
		max-width: 100%;
	}
	/* A commit as a restore point can outrun the column: it takes the ellipsis and keeps the whole value in title. */
	.point {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.saved {
		flex: none;
		fill: none;
		stroke: var(--leaf);
		stroke-width: 1.6;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.run-line {
		display: flex;
		align-items: baseline;
		gap: 6px;
		min-width: 0;
	}
	.run-label {
		flex: none;
		font-size: var(--fs-12);
		font-weight: 540;
		color: var(--bloom);
	}
	/* Whole words while they fit, then the browser's ellipsis for a single word wider than the cell; the title has it. */
	.command {
		display: block;
		flex: 1 1 auto;
		min-width: 0;
		font-size: var(--fs-12);
		color: var(--text);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.status {
		display: flex;
		flex-direction: column;
		justify-content: center;
		min-width: 0;
	}
	.status-text {
		font-size: var(--fs-13);
		font-weight: 540;
		color: var(--text-2);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.s-ready .status-text,
	.s-queued .status-text {
		color: var(--sun);
	}
	.s-manual .status-text {
		color: var(--bloom);
	}
	/* Put back on its old version: nothing broke, but the update did not land, so it reads as needing a look. */
	.s-problem .status-text,
	.s-rolled_back .status-text {
		color: var(--rust);
	}
	.s-failed .status-text {
		color: var(--fail);
	}
	.s-held .status-text {
		color: var(--frost);
	}
	.s-checking .status-text,
	.fresh .status-text {
		font-weight: 440;
		color: var(--text-3);
	}
	/* The list narrowed beside the pane: a status or reason longer than its cell (German, a long hold reason) wraps
	   instead of ending in an ellipsis. Rows keep their heights as minimums and grow only when their text needs it;
	   a failed row in a run keeps its one line. */
	@container list (max-width: 899px) {
		.row {
			height: auto;
			min-height: 44px;
		}
		.row.said {
			height: auto;
			min-height: 56px;
		}
		.row.said.s-failed,
		.row.said.s-rolled_back {
			height: 44px;
			min-height: 0;
		}
		.row.quiet {
			height: auto;
			min-height: 76px;
		}
		.row.fresh {
			height: auto;
			min-height: 36px;
		}
		/* 3 px keeps a two-line reason row at exactly its 56 px; only longer text grows the row. */
		.hit {
			padding-block: 3px;
		}
		/* "Run" in a long language takes the line: the command goes under it instead of shrinking to a few letters. */
		.run-line {
			flex-wrap: wrap;
			row-gap: 0;
		}
		.command {
			flex-basis: 14ch;
		}
		.sentence {
			-webkit-line-clamp: 3;
			line-clamp: 3;
		}
		.s-failed .sentence,
		.s-rolled_back .sentence {
			-webkit-line-clamp: 1;
			line-clamp: 1;
		}
		.status-text {
			display: -webkit-box;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: 2;
			line-clamp: 2;
			white-space: normal;
			text-wrap: balance;
			line-height: 16px;
		}
	}
	/* Narrow (a phone's browser): each row is a card. The name and its chips on top, the versions under them and the
	   status on its own line under those, all on one left edge, so a long version never crowds the status and a long
	   command has the card's width; kind, size and restore point live in the pane. A window dragged under 760 px gets
	   it too (app.css). */
	@media (max-width: 759px) {
		.row,
		.row.said,
		.row.said.s-failed,
		.row.said.s-rolled_back,
		.row.quiet {
			grid-template-columns: [tick] 44px [rest] minmax(0, 1fr);
			column-gap: 0;
			height: auto;
			min-height: 64px;
			padding-right: var(--s4);
			scroll-margin: 128px 0 8px;
		}
		.row.fresh {
			height: auto;
			min-height: 48px;
		}
		.row.quiet {
			padding-bottom: 60px;
		}
		.tick {
			justify-content: center;
		}
		.tickhit {
			width: 44px;
			height: 44px;
			margin: 0;
		}
		.hit {
			grid-column: rest;
			grid-template-columns: [mark] 20px [ver status] minmax(0, 1fr) [end];
			column-gap: var(--s2);
			row-gap: var(--s1);
			align-content: center;
			padding: var(--s2) 0;
		}
		.row.quiet .hit {
			padding-top: var(--s2);
		}
		.kind,
		.size,
		.restore {
			display: none;
		}
		.name {
			grid-column: ver / end;
		}
		.line {
			flex-wrap: wrap;
			row-gap: var(--s1);
			height: auto;
			min-height: 22px;
		}
		.tag-name {
			line-height: 22px;
			white-space: normal;
		}
		.sentence {
			line-height: 1.35;
		}
		.ver {
			grid-row: 2;
			grid-column: ver;
		}
		.status {
			grid-row: 3;
			grid-column: status;
			align-items: flex-start;
		}
		/* A status said only for a screen reader (the group heading says it) takes no line of its own. */
		.status:not(:has(> :not(.sr-only, :empty))) {
			grid-row: 2;
		}
		/* A long status ("Waiting, downloaded") wraps inside its cell, left-aligned like every row's status. */
		.status-text {
			max-width: 100%;
			white-space: normal;
			text-align: start;
			text-wrap: balance;
			line-height: 1.3;
		}
		.chip-use {
			height: 22px;
		}
		.marker {
			display: none;
		}
	}
</style>
