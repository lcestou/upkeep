<script lang="ts">
	import { isStopNote, match, say } from "../lib/engine-say";
	import type { AppState, NotesAdvice, NotesSpan } from "../../shared/types";
	import {
		CHECKED,
		CHIP,
		COLUMN,
		commitsHeading,
		heldAt,
		moreCommits,
		KIND_LABEL,
		olderNotes,
		NO_RESTORE,
		TEXT,
		WATCH,
		goBackLabel,
		watchLine,
		ADD,
		releasedLabel,
		removeAsk,
		removeGoneAsk,
		removedNote,
		pastRunLog,
		RESTART,
		restartAsk,
		restartedNote,
		restoreLabel,
		restoredText,
		settlesLine,
		pausedLine,
		PAUSE_DAYS,
		skipLabel,
		quietLine,
		READER,
		readerFailed,
		readerHeading,
		readerNothing,
		readerBy,
		readerFlagged,
		readerReadOf,
		readerWaiting,
		statusText,
		stopSkipLabel,
		BROWSER,
	} from "../lib/copy";
	import { clockTime, formatBytes, relativeTime, shortDate } from "../lib/format";
	import { escapes, keepFocus } from "../lib/focus";
	import { logReport } from "../lib/log-report";
	import type { Model, ShownLine } from "../lib/model.svelte";
	import { parseNotes } from '../lib/notes';
	import { language } from "../lib/language.svelte";
import type { Inline } from '../lib/notes';
	import { CARE, glyphColor } from "../lib/state";
	import { quietOf } from "../lib/quiet";
	import Glyph from "./Glyph.svelte";
	import OtherVersions from "./OtherVersions.svelte";
	import Stem from "./Stem.svelte";
	import Versions from "./Versions.svelte";
	import { tick, untrack } from "svelte";

	let { app, model, onclose }: { app: AppState; model: Model; onclose: () => void } = $props();

	// Which copy button says Copied: the By hand command or the log.
	let copied = $state<"run" | "log" | null>(null);
	let copiedTimer: ReturnType<typeof setTimeout> | undefined;
	let restoreNote = $state<string | null>(null);
	let restoreRefused = $state(false);
	let busy = $state(false);
	let resultEl = $state<HTMLElement | null>(null);

	const inRun = $derived(model.run.phase === "installing");

	// Why Check this app waits: the engine refuses a check during a run or another check.
	const checkBusy = $derived(model.run.phase === "checking" ? TEXT.whyChecking : inRun ? ADD.waitRun : null);

	const pending = $derived(app.latest !== null && app.latest !== app.installed && !app.versionless);

	// Skip shows only where the engine heeds it: not on a problem with no installed version known, which stays in sight,
	// nor on a row with nothing on offer (the installed copy is newer than the latest).
	const skippable = $derived(
		pending && app.status !== "fresh" && !(app.status === "problem" && app.installed === null),
	);

	const lines = $derived(model.log.filter((l) => l.key === app.key));

	// A window started after the app's last run has none of its lines, so the pane reads that run's log file. Read once
	// per app: a finished run's file does not change, and lines arriving in this window take its place at once. It is
	// dropped then, so it is read again if the window's cap later pushes those lines out.
	let past = $state.raw<{ key: string; at: string; lines: Array<ShownLine> } | null>(null);

	// Only the pane shows the app's icon, so it asks: once per iconKey, again when the engine's events change it.
	$effect(() => {
		void model.askIcon(app);
	});

	const icon = $derived(model.iconOf(app));

	// A boolean, so other apps' lines arriving do not restart the read.
	const noLines = $derived(lines.length === 0);

	$effect(() => {
		const key = app.key;

		if (!noLines) {
			past = null;

			return;
		}

		if (past?.key === key) {
			return;
		}

		// The pane may close or show another app before the answer comes.
		let live = true;

		void loadPast(key).then((read) => {
			past = live ? read : past;

			return read;
		});

		return () => {
			live = false;
		};
	});

	/**
	 * The app's lines from the newest run in history that had it; none when no run had it or its file was pruned. The
	 * engine keeps 50 log files, check logs among them, so 1000 history rows reach back past nearly any run whose file is
	 * still there.
	 */
	async function loadPast(key: string): Promise<{ key: string; at: string; lines: Array<ShownLine> }> {
		const row = (await model.send("history", { limit: 1000 }))?.find((r) => r.key === key);
		const all = row ? ((await model.send("runLog", { runId: row.runId })) ?? []) : [];

		return { key, at: row?.at ?? "", lines: all.filter((l) => l.key === key).map((l, i) => Object.assign(l, { id: -1 - i })) };
	}

	const fromPast = $derived(lines.length === 0 && past?.key === app.key && past.lines.length > 0);
	const shown = $derived(fromPast && past ? past.lines : lines);
	let logEl = $state<HTMLElement | null>(null);

	// Lines that arrive keep the log on its newest one, unless the reader scrolled up to read an older one.
	let pinned = true;

	$effect(() => {
		const el = logEl;

		if (!el) {
			return;
		}

		const onScroll = () => (pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 24);
		el.addEventListener("scroll", onScroll, { passive: true });

		return () => el.removeEventListener("scroll", onScroll);
	});

	$effect(() => {
		void shown.length;
		const el = logEl;

		if (el && pinned) {
			el.scrollTop = el.scrollHeight;
		}
	});

	// Its file is gone: the pane says so and offers Remove, nothing else, also while a check looks again.
	const gone = $derived((app.status === "checking" ? model.prior[app.key] : app.status) === "missing");

	const care = $derived(CARE[app.status]);
	const status = $derived(statusText(app));

	// The subtitle says what the app is; a kind that reads the same as the status at the right (By hand) is said there once.
	const kind = $derived(KIND_LABEL[app.kind] === status ? "" : KIND_LABEL[app.kind]);

	// The quiet line with its step's limit, which the row has no room for. Its clock ticks only while the app works.
	let now = $state(Date.now());

	$effect(() => {
		if (app.status !== "working") {
			return;
		}

		now = Date.now();
		const id = setInterval(() => (now = Date.now()), 15_000);

		return () => clearInterval(id);
	});

	const lastLine = $derived(app.status === "working" ? model.log.findLast((l) => l.key === app.key)?.at : undefined);
	const quiet = $derived(quietOf(app, lastLine, now));
	const failed = $derived(app.status === "failed" || app.status === "rolled_back");

	// The pane where its next step is said; the footer keeps its Retry beside this pane's own (RunControls).
	const waitsRestart = $derived(app.restartToApply === true && (app.status === "done" || app.status === "fresh"));
	const from = $derived(model.run.results.find((r) => r.key === app.key)?.from ?? null);
	const chip = CHIP.running;

	// The version from before the update the watch is about, when its restore point is still kept.
	const back = $derived(
		app.watch?.from && app.canRestore && app.watch.from !== app.installed && app.restorePoints.some((p) => p.version === app.watch?.from)
			? app.watch.from
			: null,
	);

	const notes = $derived(app.notes ? parseNotes(app.notes) : []);

	// The notes of every release skipped over, asked for when the pane opens on an app with a newer release, and again
	// only when the installed or latest version or the pre-release switch changes (a row's every event would otherwise
	// ask the forge again). An app with no release list (a source build, a command) gets its newest release's notes as
	// the span, so the keyword box and the notes reader read it too.
	const spanOf = $derived(pending ? `${app.installed} ${app.latest} ${app.prerelease ?? "-"}` : null);

	let span = $state<NotesSpan | null>(null);

	$effect(() => {
		span = null;

		if (spanOf === null) {
			return;
		}

		const key = untrack(() => app.key);
		let live = true;

		/** Shows the notes across the span while this effect is still current. */
		async function loadSpan() {
			const res = await model.send("releaseNotes", { key });

			// A forge that cannot be read, or a request that ran out of time, keeps the latest release's notes.
			if (live && res && !res.problem) {
				span = res;
			}
		}

		void loadSpan();

		return () => (live = false);
	});

	// The notes reader's answer, asked through its own request once the span is in, so the notes never wait for it.
	let advice = $state<NotesAdvice | null>(null);
	let adviceWaiting = $state(false);

	/** The model gave no usable answer to the last question (no answer, refused, cut, not JSON): the log says which. */
	let adviceFailed = $state(false);

	/** The span, language, address and model the shown advice was asked with; not state, only compared. */
	let adviceFor: Array<unknown> = [];

	/** Counts questions asked; an answer is shown only while its question is still the last one. */
	let asked = 0;

	/** An Ask again is under way: its button stays in place, inert, until the answer or a new question. */
	let reasking = $state(false);

	// The moment the model answered, in the window's language; a kept answer keeps its own time.
	const answeredAt = $derived(
		advice ? new Intl.DateTimeFormat(language.locale, { timeStyle: "short" }).format(new Date(advice.at)) : "",
	);

	// What a screen reader hears, once per change: the waiting sentence, then the result; empty with no question.
	const readerSaid = $derived(
		adviceWaiting
			? readerWaiting(model.settings.notesReaderModel)
			: advice
				? advice.items.length > 0
					? readerFlagged(advice.items.length)
					: readerNothing()
				: adviceFailed
					? readerFailed(model.settings.notesReaderModel)
					: "",
	);

	$effect(() => {
		// Replaced by every meta event (a run's end, any setting): only a changed question is asked again, so an open pane
		// never calls the model over a setting it does not read. A key changed elsewhere is used from the next open.
		const s = model.settings;
		const code = language.code;

		if (!span?.releases.length || !s.notesReader || s.notesReaderModel === "") {
			advice = null;
			adviceWaiting = false;
			adviceFailed = false;
			reasking = false;
			adviceFor = [];
			asked++;

			return;
		}

		const question = [span, code, s.notesReaderAddress, s.notesReaderModel];

		if (question.every((x, i) => x === adviceFor[i])) {
			return;
		}

		adviceFor = question;
		void untrack(() => askReader(false));
	});

	/**
	 * Asks the notes reader about this pane's update and shows what it found while its question is still the last one:
	 * its lines, a line saying it flagged nothing, or a line saying it did not answer. again (Ask again) drops the
	 * answer the engine kept and asks the model anew, and keeps its button in place until the answer; a new question
	 * (another app, language, address or model) is not a re-ask, so its card shows no button while it waits.
	 */
	async function askReader(again: boolean) {
		advice = null;
		adviceFailed = false;
		adviceWaiting = true;
		reasking = again;
		const mine = ++asked;
		const res = await model.send("notesAdvice", { key: app.key, language: language.code, again });

		if (mine === asked) {
			adviceWaiting = false;
			reasking = false;
			advice = res ?? null;
			adviceFailed = !res;
		}
	}

	// One release alone is the latest's notes, unless older ones were left out: then the pane says so under it.
	const spanned = $derived(
		span && (span.releases.length > 1 || (span.releases.length === 1 && (span.older > 0 || span.more)))
			? span.releases
			: null,
	);

	let asking = $state(false);
	let keepBtn = $state<HTMLButtonElement | null>(null);
	let removeBtn = $state<HTMLButtonElement | null>(null);
	let menuNote = $state<string | null>(null);
	let menuBusy = $state(false);

	/** Asks the engine for the menu entry or its removal; a refusal puts the box back and shows the engine's reason. */
	async function setMenu(box: HTMLInputElement) {
		menuBusy = true;
		menuNote = null;
		const res = await model.send("setMenu", { key: app.key, menu: box.checked });
		menuBusy = false;

		if (res?.ok) {
			return;
		}

		box.checked = app.menu === "on";
		menuNote = res?.detail ?? null;
	}

	/** Opens the remove question and puts focus on Keep, the safe answer. */
	async function ask() {
		asking = true;
		await tick();
		keepBtn?.focus();
	}

	/** Dismisses the remove question and returns focus to the Remove button. */
	async function keep() {
		asking = false;
		await tick();
		removeBtn?.focus();
	}

	/** Escape in the question is Keep, and goes no further, so the pane stays open. */
	function escKeep(e: KeyboardEvent) {
		if (e.key !== "Escape") {
			return;
		}

		e.preventDefault();
		e.stopPropagation();
		void keep();
	}

	/** Removes the app from the list after the question, then focuses the next row (or the one before the last). A refused removal closes the question and says why. */
	async function remove() {
		const name = app.name;
		// Focus goes to the next row, or the one before when this was the last.
		const rows = [...document.querySelectorAll<HTMLElement>("[data-row]")].map((r) => r.dataset.row);
		const i = rows.indexOf(app.key);
		const next = rows[i + 1] ?? rows[i - 1] ?? null;
		const res = await model.send("removeApp", { key: app.key });

		if (!res?.ok) {
			model.refusal = res?.detail ?? null;

			return keep();
		}

		model.flash("notice", removedNote(name));
		await tick();
		await tick();
		const row = next ? document.querySelector<HTMLElement>(`[data-row="${CSS.escape(next)}"]`) : null;
		(row ?? document.querySelector<HTMLElement>('[data-testid="filter"]'))?.focus();
	}

	/** Scrolls the log into view and focuses it, newest line shown, for a failure whose cause is in it. */
	function seeLog() {
		logEl?.scrollIntoView({ block: "nearest" });
		logEl?.focus({ preventScroll: true });
	}

	/** Installs this app alone after a failure, keeping focus in the pane because the Retry button leaves with the failure. */
	async function retryOne() {
		await model.install([app.key]);
		// The Retry button leaves with the failure; keep focus inside the pane.
		document.querySelector<HTMLElement>('[data-testid="inspector-close"]')?.focus();
	}

	/** Copies text through the main process and shows "copied" on that button for two seconds; nothing shows when refused. */
	async function copyText(text: string, what: "run" | "log") {
		const res = await model.send("copy", { text });

		if (!res?.ok) {
			return;
		}

		copied = what;
		// One timer: a second copy restarts the two seconds instead of an older timer clearing it early.
		clearTimeout(copiedTimer);
		copiedTimer = setTimeout(() => (copied = null), 2000);
	}

	let askingRestart = $state(false);
	let restarting = $state(false);
	let restartNote = $state<string | null>(null);
	let restartNotNow = $state<HTMLButtonElement | null>(null);

	/** Restart now: a desktop app that would close asks first, with focus on Not now. */
	async function askRestart() {
		if (!app.closes) {
			return restartNow();
		}

		askingRestart = true;
		await tick();
		restartNotNow?.focus();
	}

	/** Not now, or Escape: the question closes and focus goes back to the button that asked it. */
	function notRestarting() {
		askingRestart = false;
		void keepFocus(`restart-now-${app.key}`);
	}

	/** Restarts the app. Success says so in the notice, since the button leaves with the reminder; a failure stays here. */
	async function restartNow() {
		askingRestart = false;
		restarting = true;
		restartNote = null;
		const name = app.name;

		try {
			const res = await model.send("restartApp", { key: app.key });

			if (res?.ok) {
				model.flash("notice", restartedNote([name]));
			} else {
				restartNote = res?.detail ?? null;
			}
		} finally {
			restarting = false;
		}

		// The button leaves with the reminder; keep focus inside the pane.
		await tick();

		if (!restartNote) {
			document.querySelector<HTMLElement>('[data-testid="inspector-close"]')?.focus();
		}
	}

	/** The version a cut or failed update still has to put back: its row can read as that version already, half way there. */
	const cutBack = $derived.by(() => {
		const m = match(app.detail ?? "");

		return m?.id === "putBackWaits" || m?.id === "putBackHalf" ? m.values[1] : m?.id === "interruptedRestoreFromRow" ? m.values[0] : null;
	});

	/** Restores a saved version of this app. The result line is kept (failure text included) and takes focus, and the row is scrolled into view because it moves to Held back. */
	async function restore(version: string) {
		busy = true;

		try {
			const res = await model.send("restore", { key: app.key, version });
			// A request that ran out of time says nothing false; the row catches up through events.
			restoreRefused = res?.ok === false;
			restoreNote = res === null ? null : res.ok ? restoredText(version) : (res.detail ?? null);
		} finally {
			busy = false;
		}

		// The Restore button for the now-installed version goes away; keep focus on the result it produced.
		await tick();
		resultEl?.focus();
		// The row moves to Held back; bring it into view so the open row stays in sight.
		const row = document.querySelector(`[data-row="${CSS.escape(app.key)}"]`);
		await settled(row);
		row?.scrollIntoView({ block: "nearest" });
	}

	/**
	 * Resolves once no box around el is sliding, or after a second. A sliding row measures as still standing in its old
	 * place. Asked frame by frame: Svelte runs a short stand-in animation first, whose end is not the slide's end.
	 */
	async function settled(el: Element | null) {
		const until = performance.now() + 1000;

		const sliding = () => {
			for (let box = el?.parentElement; box; box = box.parentElement) {
				if (box.getAnimations().length > 0) {
					return true;
				}
			}

			return false;
		};

		while (sliding() && performance.now() < until) {
			// oxlint-disable-next-line no-await-in-loop -- one look per frame
			await new Promise((r) => {
				requestAnimationFrame(r);
			});
		}
	}
</script>

{#snippet runs(parts: Inline[])}
	{#each parts as part, i (i)}
		{#if part.t === "code"}<code class="mono inl">{part.s}</code>{:else if part.t === "bold"}<strong>{part.s}</strong
			>{:else if part.t === "url"}
			{#if part.s === app.releaseUrl}
				<button type="button" class="url linkish" onclick={() => model.send("open", { what: "release", key: app.key })}
					>{part.s}</button
				>
			{:else}<span class="url">{part.s}</span>{/if}
		{:else}{part.s}{/if}
	{/each}
{/snippet}

{#snippet body(blocks: ReturnType<typeof parseNotes>)}
	{#each blocks as block, b (b)}
		{#if block.t === "list"}
			<ul>
				{#each block.items as item, i (i)}
					<li>{@render runs(item)}</li>
				{/each}
			</ul>
		{:else if block.t === "heading"}
			<p class="nh">{@render runs(block.inline)}</p>
		{:else}
			<p>{@render runs(block.inline)}</p>
		{/if}
	{/each}
{/snippet}

<section class="detail" id="detail-{app.key}" data-testid="detail-{app.key}" aria-labelledby="pane-name-{app.key}">
	{#if model.addedNote?.key === app.key}
		<p class="added" role="status" data-testid="added-note">{model.addedNote.text}</p>
	{/if}
	<!-- Glyph, name, status and close stay in sight while the pane scrolls: the pane is always about this one app. -->
	<header class="top">
		<div class="name-line">
			<Glyph name={care.glyph} color={glyphColor(app.status)} />
			<h2 class="tag-name" id="pane-name-{app.key}"
				>{#if icon}<img class="pane-icon" src={icon} alt="" width="20" height="20" data-testid="pane-icon" />{/if}{app.name}</h2
			>
			<span class={[`pane-status s-${app.status}`, { waits: waitsRestart }]} data-testid="pane-status">{status}</span>
			<!-- Docked: a close cross. As a sheet under 900 px: Back to list, first in the header. -->
			<button type="button" class="close btn small" data-testid="inspector-close" onclick={onclose}>
				<svg class="x" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg>
				<svg class="back" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>
				<span class="backtext">{TEXT.backToList}</span>
			</button>
			<!-- As a sheet, Back to list takes a line of its own, so the glyph, name and status share the next one. -->
			<span class="break" aria-hidden="true"></span>
		</div>
	</header>
	<div class="head">
		{#if app.repo || kind || app.running || app.sudo || app.auto}<div class="sub" data-testid="pane-sub">
			{#if app.repo}<span class="latin">{app.repo}</span>{/if}
			{#if kind}<span class="kind">{kind}</span>{/if}
			{#if app.running}<span class="chip-use" title={chip.title}><span class="dot" aria-hidden="true"></span>{chip.text}</span
				>{/if}
			{#if app.sudo}<span class="chip" title={CHIP.root.title}>{CHIP.root.text}</span>{/if}
			{#if app.auto}<span class="chip" title={CHIP.auto.title}>{CHIP.auto.text}</span>{/if}
		</div>{/if}
		<div class="state">
			<Versions {app} {from} />
		</div>
		{#if app.status === "working" || app.status === "done"}
			<div class="stem"><Stem {app} caption={false} /></div>
		{/if}
		{#if app.detail}<p class={['sentence', { note: gone || isStopNote(app.detail) }]} data-testid="pane-detail">{say(app.detail)}</p>{/if}
		{#if gone}
			{#if app.kind === "appimage" && !model.inBrowser}<p class="sentence note" data-testid="gone-moved">{TEXT.goneMoved}</p>{/if}
			<p class="sentence note" data-testid="gone-back">{TEXT.goneBack}</p>
		{/if}
		<!-- What the app's table says about it, and what else keeps it up to date: read with the version, not between sections. -->
		{#if app.note}<p class="sentence note" data-testid="pane-note">{app.note}</p>{/if}
		{#each app.also ?? [] as line, i (i)}
			<p class="also" data-testid="detail-also"><Glyph name="bang" color="var(--rust)" />{say(line)}</p>
		{/each}
		{#if app.status === "held" && app.settles}
			<p class="sentence" data-testid="settles-line">{settlesLine(app.latest ?? "", app.settles)}</p>
			<div>
				<button
					type="button"
					class="btn small"
					data-testid="install-now-{app.key}"
					disabled={model.run.phase === "checking"}
					onclick={() => model.installNow(app.key)}>{TEXT.installNowAnyway}</button
				>
			</div>
		{/if}
		{#if app.paused}<p class="sentence" data-testid="paused-line">{pausedLine(app.paused)}</p>{/if}
		{#if app.watch}
			<div class="watch" data-testid="watch-{app.key}">
				<p class="sentence" data-testid="watch-line">
					{watchLine(app.watch.sign, app.watch.crashes ?? 0, app.watch.to ?? app.installed ?? "", relativeTime(app.watch.at))}
				</p>
				{#if !back}<p class="sentence" data-testid="watch-no-point">{WATCH.noPoint}</p>{/if}
				<div class="watch-buttons">
					{#if back}
						<button
							type="button"
							class="btn small"
							disabled={inRun || busy}
							title={inRun ? ADD.waitRun : undefined}
							data-testid="watch-back-{app.key}"
							onclick={() => back && restore(back)}>{goBackLabel(back)}</button
						>
					{/if}
					<button
						type="button"
						class="btn small"
						data-testid="watch-fine-{app.key}"
						onclick={async () => {
							await model.send("endWatch", { key: app.key });
							await keepFocus("inspector-close");
						}}>{WATCH.fine}</button
					>
				</div>
			</div>
		{/if}
		{#if app.checked}<p class="sentence" data-testid="pane-checked">{CHECKED[app.checked]}</p>{/if}
		{#if app.status === "working" && app.waiting}<p class="sentence note" data-testid="pane-wait">{say(app.waiting)}</p>
		{:else if quiet}<p class="sentence note" data-testid="pane-quiet">{quietLine(quiet.m, quiet.n)}</p>{/if}
		{#if app.held && !app.skipped && app.installed}<p class="sentence" data-testid="held-at">{heldAt(app.installed)}</p>{/if}
		{#if app.restartToApply && app.canRestart}
			<div class="restart-now">
				{#if askingRestart}
					<div class="confirm" role="group" aria-labelledby="restart-ask-{app.key}" {@attach escapes(notRestarting)}>
						<p id="restart-ask-{app.key}" data-testid="restart-ask">{restartAsk([app.name])}</p>
						<div class="confirm-buttons">
							<button type="button" class="btn small" data-testid="restart-confirm" onclick={restartNow}>{RESTART.yes}</button>
							<button
								type="button"
								class="btn small"
								data-testid="restart-cancel"
								bind:this={restartNotNow}
								onclick={notRestarting}>{RESTART.notNow}</button
							>
						</div>
					</div>
				{:else}
					<button
						type="button"
						class="btn small"
						data-testid="restart-now-{app.key}"
						disabled={inRun || restarting}
						title={inRun ? ADD.waitRun : undefined}
						onclick={askRestart}>{RESTART.now}</button
					>
				{/if}
				{#if restartNote}<p class="sentence" role="status" data-testid="restart-result">{say(restartNote)}</p>{/if}
			</div>
		{/if}
		{#if failed}
			<!-- The bug report words open the same page as Settings, About; a catalog that words them otherwise gets them after. -->
			{const next = $derived(TEXT.failNext)}
			{const link = $derived(TEXT.failReport)}
			{const at = $derived(next.indexOf(link))}
			<p class="sentence note" data-testid="fail-next">
				{at < 0 ? `${next} ` : next.slice(0, at)}<button
					type="button"
					class="linkish report"
					data-testid="fail-report"
					onclick={() => model.send("open", { what: "bug" })}>{link}</button
				>{at < 0 ? "" : next.slice(at + link.length)}
			</p>
			<div class="failed-actions">
				<button
					type="button"
					class="btn"
					data-testid="retry-one"
					disabled={inRun}
					title={inRun ? ADD.waitRun : undefined}
					onclick={retryOne}>{TEXT.retry}</button
				>
				{#if shown.length > 0}
					<!-- The cause is in the log at the pane's foot; this brings it into view and gives it focus. -->
					<button type="button" class="btn" data-testid="see-log-{app.key}" onclick={seeLog}>{TEXT.seeLog}</button>
				{/if}
			</div>
		{/if}
	</div>

	{#if !gone}
	{#if app.security}
		<div class="block">
			<div class="breaking" data-testid="security">
				<p class="nh"><Glyph name="bang" color="var(--rust)" /><span data-testid="security-heading">{TEXT.securityFix}</span></p>
				{#if app.security.ids.length > 0}
					<ul class="advisories">
						{#each app.security.ids as a (a.id)}
							<li>
								<button
									type="button"
									class="url linkish"
									data-testid="security-id"
									onclick={() => model.send("open", { what: "advisory", key: app.key, id: a.id })}>{a.id}</button
								>
							</li>
						{/each}
					</ul>
					<p class="released" data-testid="security-hint">{TEXT.securityHint}</p>
				{:else}
					<p class="released" data-testid="security-notes">{TEXT.securityInNotes}</p>
				{/if}
			</div>
		</div>
	{/if}

	{#if app.kind === "manual" && app.run}
		<div class="block by-hand">
			<h3 data-testid="run-yourself-heading">{TEXT.runItYourself}</h3>
			<div class="command-row">
				<code class="mono">{app.run}</code>
				<button type="button" class="btn small" data-testid="copy-{app.key}" onclick={() => app.run && copyText(app.run, "run")}
					>{copied === "run" ? TEXT.copied : TEXT.copy}</button
				>
			</div>
			<p class="sentence note" data-testid="seen-at-next-check">{TEXT.seenAtNextCheck}</p>
			<div>
				<button
					type="button"
					class="btn small"
					data-testid="check-one-{app.key}"
					disabled={checkBusy !== null}
					title={checkBusy ?? undefined}
					onclick={() => model.send("check", { keys: [app.key] })}>{TEXT.checkThisApp}</button
				>
			</div>
		</div>
	{/if}

	{#if app.versionless}
		<div class="block">
			<button
				type="button"
				class="btn small"
				aria-disabled={model.run.phase !== "idle"}
				title={model.run.phase !== "idle" ? ADD.waitRun : undefined}
				data-testid="run-now-{app.key}"
				onclick={() => model.run.phase === "idle" && model.install([app.key])}>{TEXT.runNow}</button
			>
		</div>
	{/if}

	{#if app.kind !== "manual"}
		<div class="actions">
			<label class="auto">
				<input
					type="checkbox"
					checked={app.auto}
					data-testid="auto-{app.key}"
					onchange={async (e) => {
						const box = e.currentTarget;
						const res = await model.send("setAuto", { key: app.key, auto: box.checked });
						// Refused (the app left the list meanwhile): the box goes back to what the engine holds.
						if (!res?.ok) box.checked = app.auto;
					}}
				/>
				{TEXT.installAuto}
			</label>
			{#if app.prerelease !== undefined}
				<label class="auto">
					<input
						type="checkbox"
						checked={app.prerelease}
						data-testid="prerelease-{app.key}"
						onchange={async (e) => {
							const box = e.currentTarget;
							const res = await model.send("setPrerelease", { key: app.key, prerelease: box.checked });
							// Refused: the box goes back to what the engine holds.
							if (!res?.ok) box.checked = app.prerelease === true;
						}}
					/>
					<span data-testid="prerelease-label">{TEXT.followPrerelease}</span>
				</label>
			{/if}
			{#if app.menu === "elsewhere"}
				<span class="menu-note" data-testid="menu-elsewhere-{app.key}">{say(app.menuDetail)}</span>
			{:else if app.menu}
				<label class="auto" data-testid="menu-switch-{app.key}">
					<input
						type="checkbox"
						checked={app.menu === "on"}
						disabled={inRun || menuBusy || model.inBrowser}
						title={model.inBrowser ? BROWSER.menuElsewhere : inRun ? ADD.waitRun : undefined}
						data-testid="menu-{app.key}"
						onchange={(e) => setMenu(e.currentTarget)}
					/>
					{TEXT.showInMenu}
				</label>
			{/if}
			{#if menuNote}
				<span class="menu-note" role="status" data-testid="menu-result-{app.key}">{say(menuNote)}</span>
			{/if}
			{#if app.releaseUrl}
				<button
					type="button"
					class="btn small"
					data-testid="release-{app.key}"
					onclick={() => model.send("open", { what: "release", key: app.key })}
				>
					{TEXT.openRelease}
					<svg class="ext" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"
						><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5v3.5a.5.5 0 0 1-.5.5h-8a.5.5 0 0 1-.5-.5v-8a.5.5 0 0 1 .5-.5H7" /></svg
					>
				</button>
			{/if}
		</div>
		<!-- The three ways to put an update off, each with the line that tells it from the others; an undo button says what undoing does. -->
		<div class="block" role="group" aria-labelledby="not-now-{app.key}" data-testid="not-now-{app.key}">
			<h3 id="not-now-{app.key}">{TEXT.notNow}</h3>
			<div class="defer">
				{#if app.skipped || (skippable && app.latest)}
					<button
						type="button"
						class="btn small"
						disabled={inRun}
						title={inRun ? ADD.waitRun : undefined}
						aria-describedby="skip-hint-{app.key}"
						data-testid="skip-{app.key}"
						onclick={() => model.send("setSkip", { key: app.key, version: app.skipped ? null : app.latest })}
						>{app.skipped ? stopSkipLabel(app.skipped) : skipLabel(app.latest ?? "")}</button
					>
					<span class="hint" id="skip-hint-{app.key}" data-testid="skip-hint">{app.skipped ? TEXT.unskipHint : TEXT.skipHint}</span>
				{/if}
				<button
					type="button"
					class="btn small"
					disabled={inRun}
					title={inRun ? ADD.waitRun : undefined}
					aria-describedby="hold-hint-{app.key}"
					data-testid="hold-{app.key}"
					onclick={() => model.send("setHold", { key: app.key, held: !app.held })}
					>{app.held ? TEXT.releaseHold : TEXT.holdUpdates}</button
				>
				<span class="hint" id="hold-hint-{app.key}" data-testid="hold-hint">{app.held ? TEXT.releaseHint : TEXT.holdHint}</span>
				{#if app.paused}
					<button
						type="button"
						class="btn small"
						disabled={inRun}
						title={inRun ? ADD.waitRun : undefined}
						aria-describedby="pause-hint-{app.key}"
						data-testid="resume-{app.key}"
						onclick={async () => {
							await model.send("setPause", { key: app.key, days: null });
							await keepFocus(`pause-${app.key}`);
						}}>{TEXT.resumeNow}</button
					>
					<span class="hint" id="pause-hint-{app.key}" data-testid="pause-hint">{TEXT.resumeHint}</span>
				{:else if !app.held}
					<select
						class="pause"
						value=""
						disabled={inRun}
						title={inRun ? ADD.waitRun : undefined}
						aria-label={TEXT.pauseFor}
						aria-describedby="pause-hint-{app.key}"
						data-testid="pause-{app.key}"
						onchange={async (e) => {
							const box = e.currentTarget;
							const days = PAUSE_DAYS.find((o) => String(o.v) === box.value)?.v;
							box.value = "";
							if (!days) return;
							await model.send("setPause", { key: app.key, days });
							await keepFocus(`resume-${app.key}`);
						}}
					>
						<option value="" disabled>{TEXT.pauseFor}</option>
						{#each PAUSE_DAYS as o (o.v)}
							<option value={String(o.v)}>{o.label}</option>
						{/each}
					</select>
					<span class="hint" id="pause-hint-{app.key}" data-testid="pause-hint">{TEXT.pauseHint}</span>
				{/if}
			</div>
		</div>
	{/if}

	{#if pending || app.notes}
		<div class="block">
			<h3>{TEXT.whatChanged}</h3>
			{#if span?.breaking.length}
				<div class="breaking" data-testid="breaking">
					<p class="nh"><Glyph name="bang" color="var(--rust)" /><span data-testid="breaking-heading">{TEXT.breakingChanges}</span></p>
					<ul>
						{#each span.breaking as line, i (i)}
							<li data-testid="breaking-line"><span class="mono">{line.version}</span> {line.line}</li>
						{/each}
					</ul>
					<p class="released" data-testid="breaking-hint">{TEXT.breakingHint}</p>
				</div>
			{/if}
			<!-- The reader's one announcement: its card has no live region, and focus never moves when the answer comes. -->
			<span class="sr-only" role="status" data-testid="notes-reader-said">{readerSaid}</span>
			{#if advice || adviceWaiting || adviceFailed}
				<!-- Everything the notes reader says sits in its own card, apart from the project's notes below it. -->
				<div class="reader-card" data-testid="notes-reader-card">
					{#if advice && advice.items.length > 0}
						<div class="breaking" data-testid="notes-reader">
							<p class="nh"><Glyph name="spark" color="var(--rust)" /><span data-testid="notes-reader-heading">{readerHeading()}</span></p>
							<ul>
								{#each advice.items as item, i (i)}
									<li data-testid="notes-reader-line">
										<span class="mono">{item.version}</span> <q>{item.quote}</q>
										{#if item.why}<span class="why">{item.why}</span>{/if}
									</li>
								{/each}
							</ul>
							{#if advice.read < advice.of}<p class="released" data-testid="notes-reader-read">{readerReadOf(advice.read, advice.of)}</p>{/if}
						</div>
					{:else if advice}
						<p class="released reader" data-testid="notes-reader-none"><Glyph name="spark" color="var(--text-3)" /><span>{readerNothing()}</span></p>
						{#if advice.read < advice.of}<p class="released" data-testid="notes-reader-read">{readerReadOf(advice.read, advice.of)}</p>{/if}
					{:else if adviceWaiting}
						<p class="released reader asking" data-testid="notes-reader-waiting"><Glyph name="spark" color="var(--water)" /><span>{readerWaiting(model.settings.notesReaderModel)}</span></p>
					{:else if adviceFailed}
						<p class="released reader" data-testid="notes-reader-failed"><Glyph name="spark" color="var(--text-3)" /><span>{readerFailed(model.settings.notesReaderModel)}</span></p>
					{/if}
					{#if advice || adviceFailed || reasking}
						<div class="reader-foot">
							{#if advice}<p class="released" data-testid="notes-reader-by">{readerBy(advice.model, answeredAt)}</p>{/if}
							<!-- Mounted through a re-ask and never disabled, so keyboard focus stays on it while the model reads. -->
							<button
								type="button"
								class="btn small again"
								data-testid="notes-reader-again"
								aria-disabled={reasking ? "true" : undefined}
								onclick={() => !reasking && askReader(true)}>{READER.again}</button
							>
						</div>
					{/if}
				</div>
			{/if}
			{#if spanned && span}
				<div class="notes" data-testid="notes">
					{#each spanned as r (r.tag)}
						<h4 class="nv" data-testid="notes-version-{r.version}">
							<span class="mono">{r.version}</span>
							{#if r.publishedAt}<span class="released">{releasedLabel(shortDate(r.publishedAt), relativeTime(r.publishedAt))}</span>{/if}
						</h4>
						{#if r.notes}{@render body(parseNotes(r.notes))}{:else}<p class="none">{TEXT.noNotes}</p>{/if}
					{/each}
					{#if span.older > 0}<p class="released" data-testid="notes-older">{olderNotes(span.older)}</p>{/if}
					{#if span.more}<p class="released" data-testid="notes-more">{TEXT.olderNotListed}</p>{/if}
				</div>
			{:else}
				{#if app.publishedAt}<span class="released">{releasedLabel(shortDate(app.publishedAt), relativeTime(app.publishedAt))}</span>{/if}
				{#if notes.length > 0}
					<div class="notes" data-testid="notes">{@render body(notes)}</div>
				{:else}
					<p class="none">{TEXT.noNotes}</p>
				{/if}
			{/if}
		</div>
	{/if}

	{#if app.commits?.length}
		<!-- What a built app is behind by, newest first. The list scrolls past twelve lines, so it is a labelled tab stop. -->
		<section class="block commits" data-testid="commits-{app.key}" aria-labelledby="commits-heading-{app.key}">
			<h4 id="commits-heading-{app.key}" data-testid="commits-heading-{app.key}">
				{commitsHeading(app.ahead ?? app.commits.length, app.installed)}
			</h4>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<ul tabindex="0" aria-labelledby="commits-heading-{app.key}" data-testid="commits-list-{app.key}">
				{#each app.commits as c (c.sha)}
					<li title={c.title} data-testid="commit-{c.sha.slice(0, 9)}"><code>{c.sha.slice(0, 9)}</code> <span class="ct">{c.title}</span></li>
				{/each}
			</ul>
			{#if (app.ahead ?? 0) > app.commits.length}
				<p class="more" data-testid="commits-more-{app.key}">{moreCommits(app.ahead ?? 0, app.commits.length)}</p>
			{/if}
		</section>
	{/if}

	<div class="block">
		<h3>{TEXT.restorePoints}</h3>
			{#if app.startUntested && app.canRestore}
				<p class="none" data-testid="start-untested">{TEXT.startUntested}</p>
			{/if}
		{#if app.restorePoints.length === 0}
			<p class="none" data-testid="no-restore">
				{app.canRestore ? TEXT.noRestoreYet : (NO_RESTORE[app.kind] ?? TEXT.noCopyKept)}
			</p>
		{:else}
			<ul class="points">
				{#each app.restorePoints as point (point.version)}
					<li>
						<span class="mono">{point.version}</span>
						<span class="when">{relativeTime(point.at)}</span>
						{#if point.config}
							<span class="tag" title={TEXT.withSettingsTitle} data-testid="point-config-{app.key}-{point.version}"
								>{TEXT.withSettings}</span
							>
						{/if}
						{#if app.canRestore && (point.version !== app.installed || point.version === cutBack)}
							<button
								type="button"
								class="btn small"
								disabled={inRun || busy}
								title={inRun ? ADD.waitRun : undefined}
								data-testid="restore-{app.key}-{point.version}"
								onclick={() => restore(point.version)}>{restoreLabel(point.version)}</button
							>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
		<span class={['result', { sentence: restoreRefused }]} role="status" tabindex="-1" bind:this={resultEl} data-testid="restore-result"
			>{say(restoreNote)}</span
		>
	</div>

	{#if app.prerelease !== undefined}
		<OtherVersions {app} {model} />
	{/if}

	<!-- Only with a fact in it: an empty list would still take a gap of its own. -->
	{#if app.dest || typeof app.size === "number"}
		<dl class="facts">
			{#if app.dest}
				<div class="fact">
					<dt>{TEXT.installedAt}</dt>
					<dd class="mono path" title={app.dest}>{app.dest}</dd>
				</div>
			{/if}
			{#if typeof app.size === "number"}
				<div class="fact">
					<dt>{COLUMN.size}</dt>
					<dd class="mono">{formatBytes(app.size)}</dd>
				</div>
			{/if}
		</dl>
	{/if}

	<div class="block">
		<div class="log-head">
			<h3>{TEXT.logTitle}</h3>
			{#if shown.length > 0}
				<!-- Every line this pane has, with what the app is, to paste to a person or an agent. -->
				<button
					type="button"
					class="btn small"
					data-testid="copy-log-{app.key}"
					onclick={() => copyText(logReport(app, shown, model.version), "log")}
					>{copied === "log" ? TEXT.copied : TEXT.copyLog}</button
				>
			{/if}
		</div>
		{#if shown.length === 0}
			<p class="none">{TEXT.noLog}</p>
		{:else}
			{#if fromPast && past?.at}<p class="none" data-testid="past-log">{pastRunLog(relativeTime(past.at))}</p>{/if}
			<!-- A box of its own height that scrolls, so arriving lines never move the pane around it. A scroll box is a tab stop. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<ol class="lines mono" data-testid="pane-log" tabindex="0" aria-label={TEXT.logTitle} bind:this={logEl}>
				{#each shown.slice(-200) as line (line.id)}
					<li><time>{clockTime(line.at)}</time> <span>{line.text}</span></li>
				{/each}
			</ol>
		{/if}
	</div>

	{/if}

	<div class={['remove', { only: gone }]}>
		{#if asking}
			<div class="confirm" role="group" aria-labelledby="remove-ask-{app.key}">
				<p id="remove-ask-{app.key}" data-testid="remove-ask">{gone ? removeGoneAsk(app.name) : removeAsk(app.name)}</p>
				<div class="confirm-buttons">
					<button type="button" class="btn small danger" data-testid="remove-confirm" onkeydown={escKeep} onclick={remove}>{ADD.removeYes}</button>
					<button type="button" class="btn small" data-testid="remove-cancel" bind:this={keepBtn} onkeydown={escKeep} onclick={keep}
						>{ADD.keep}</button
					>
				</div>
			</div>
		{:else}
			<button
				type="button"
				class="btn small quiet-danger"
				data-testid="remove-app"
				bind:this={removeBtn}
				aria-disabled={inRun}
				title={inRun ? ADD.waitRun : undefined}
				onclick={() => !inRun && ask()}>{ADD.remove}</button
			>
		{/if}
	</div>
</section>

<style>
	/* What else keeps the app up to date: the same line as on the Add card. */
	.also {
		display: flex;
		gap: 6px;
		align-items: baseline;
		margin: 0;
		font-size: var(--fs-12);
		line-height: 1.5;
		color: var(--text);
		max-width: 62ch;
	}
	.also :global(svg) {
		flex: none;
		transform: translateY(2px);
	}
	.detail {
		display: flex;
		flex-direction: column;
		gap: var(--s5);
		padding: 0 var(--s5) var(--s6);
	}
	/* Sticky across the pane's full width, gutters included, on the pane's own ground so nothing shows through. The
	   hairline and shade under it come once the pane scrolls; at rest the name reads straight into its versions. */
	.top {
		position: sticky;
		top: 0;
		/* Above the pane's top scroll shade, which would darken the name. */
		z-index: 2;
		margin: 0 calc(-1 * var(--s5)) calc(var(--s2) - var(--s5));
		padding: var(--s4) var(--s5) var(--s2);
		background: var(--surface);
		transition: box-shadow 150ms ease-out;
	}
	:global(.scroll[data-more-top]) .top {
		box-shadow:
			0 1px 0 var(--line-soft),
			0 10px 14px -10px oklch(0.08 0.02 165 / 0.6);
	}
	.head {
		position: relative;
		display: grid;
		gap: var(--s2);
		padding: 0 0 var(--s4);
		border-bottom: 1px solid var(--line-soft);
	}
	.name-line {
		display: flex;
		align-items: center;
		gap: var(--s2);
		min-width: 0;
	}
	.name-line .pane-status {
		flex: none;
		max-width: 45%;
		white-space: normal;
		text-align: right;
		font-size: var(--fs-14);
		line-height: 1.25;
	}
	h2.tag-name {
		flex: 1;
		min-width: 0;
		margin: 0;
		font-size: var(--fs-19);
		line-height: 1.1;
		overflow-wrap: anywhere;
	}
	.pane-icon {
		display: inline-block;
		width: 20px;
		height: 20px;
		margin-right: var(--s1);
		vertical-align: -4px;
		object-fit: contain;
	}
	.close {
		flex: none;
		min-width: 28px;
		height: 28px;
		padding: 0 6px;
	}
	.back,
	.backtext,
	.break {
		display: none;
	}
	@media (max-width: 56.1875rem) {
		.close {
			order: -1;
			padding: 0 var(--s3) 0 var(--s2);
		}
		/* Back to list sits on a line of its own; the glyph, name and status share the one under it. */
		.name-line {
			flex-wrap: wrap;
			row-gap: var(--s3);
		}
		.break {
			display: block;
			order: -1;
			flex-basis: 100%;
		}
		.x {
			display: none;
		}
		.back,
		.backtext {
			display: inline;
		}
	}
	@media (min-width: 56.25rem) {
		/* The words stay as the button's name when only the cross shows. */
		.backtext {
			display: inline;
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip: rect(0, 0, 0, 0);
			white-space: nowrap;
		}
	}
	.added {
		margin: var(--s3) 0 0;
		padding: var(--s2) var(--s3);
		border-radius: var(--radius);
		background: oklch(0.8 0.17 148 / 0.1);
		color: var(--leaf);
		font-size: var(--fs-12);
	}
	.failed-actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--s2);
	}
	/* Last in the pane, under a hairline: the one action that takes the app off the list. */
	.remove {
		display: flex;
		padding-top: var(--s3);
		border-top: 1px solid var(--line-soft);
	}
	/* With nothing between it and the head, the head's own hairline is the one above it. */
	.remove.only {
		padding-top: 0;
		border-top: 0;
	}
	.confirm {
		display: grid;
		gap: var(--s2);
		padding: var(--s3);
		border: 1px solid var(--line);
		border-radius: var(--radius);
	}
	.confirm p {
		color: var(--text);
	}
	.confirm-buttons {
		display: flex;
		gap: var(--s2);
	}
	.danger {
		border-color: var(--fail);
		color: var(--fail);
	}
	/* Remove from Upkeep: outlined like its neighbours, its words in the fail colour, so it reads as the one that takes away. */
	.quiet-danger {
		color: var(--fail);
	}
	.chip-use {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: var(--fs-11);
		font-weight: 540;
		color: var(--text-2);
		cursor: help;
	}
	.dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--text-2);
	}
	.notes {
		display: grid;
		gap: var(--s2);
		max-width: 68ch;
		line-height: 1.5;
		color: var(--text);
		overflow-wrap: anywhere;
	}
	.notes ul {
		margin: 0;
		padding-left: 1.2em;
	}
	/* A note's own heading (Bugfixes, Minor Changes): body size and muted, a step under the pane's What changed. */
	.notes .nh {
		font-weight: 560;
		color: var(--text-2);
		margin-top: var(--s1);
	}
	/* One skipped release's heading: its version, then when it came out. */
	.notes .nv {
		display: flex;
		gap: var(--s2);
		align-items: baseline;
		margin: var(--s2) 0 0;
		font-size: var(--fs-12);
		font-weight: 620;
		color: var(--text-2);
	}
	.notes .nv:first-child {
		margin-top: 0;
	}
	/* What the watch saw reads in the problem tint, as a reason does: it needs a look, it is not a failure. */
	.watch {
		display: grid;
		gap: var(--s2);
	}
	.watch .sentence:first-child {
		color: oklch(0.84 0.08 48);
	}
	.watch-buttons {
		display: flex;
		flex-wrap: wrap;
		gap: var(--s2);
	}
	/* The notes reader's card: what a model said, set apart from the notes the project wrote. */
	.reader-card {
		display: flex;
		flex-direction: column;
		gap: var(--s2);
		padding: var(--s3);
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: var(--raised);
		max-width: 68ch;
	}
	.reader-card > :global(*) {
		margin: 0;
	}
	/* The card's foot: who read the notes and when on the left, Ask again on the right; on a phone they wrap. */
	.reader-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--s2) var(--s3);
	}
	.reader-foot > p {
		margin: 0;
	}
	/* Bordered, its edge on the card's text edge: right beside the footer line, at the left when alone or wrapped. */
	.again {
		flex: none;
	}
	/* The notes reader's own lines: its spark, then the sentence, wrapping beside it. */
	.reader {
		display: flex;
		align-items: flex-start;
		gap: var(--s2);
	}
	.reader :global(.glyph) {
		margin-top: 0.1em;
	}
	/* While the model reads, the spark turns a quarter and dips in size, the look people know from other model tools.
	   A quarter turn of a four-point star lands on the same shape, so the loop has no seam, and reduced motion (app.css)
	   stops it on that same shape. One 16 px glyph, so it runs every frame rather than in steps. */
	.asking :global(.glyph) {
		animation: twinkle 1.6s ease-in-out infinite;
	}
	@keyframes twinkle {
		50% {
			transform: rotate(45deg) scale(0.7);
		}
		100% {
			transform: rotate(90deg);
		}
	}
	.breaking {
		display: grid;
		gap: var(--s1);
		max-width: 68ch;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	.breaking .nh {
		display: flex;
		gap: var(--s1);
		align-items: center;
		margin: 0;
		font-weight: 640;
	}
	.breaking ul {
		margin: 0;
		padding-left: 1.2em;
	}
	.breaking .mono {
		color: var(--text-2);
	}
	.breaking .why {
		display: block;
		font-size: var(--fs-12);
		color: var(--text-2);
	}
	.inl {
		font-size: 0.92em;
		padding: 0 3px;
		border-radius: 3px;
		background: var(--ground);
	}
	.url {
		color: var(--water);
		overflow-wrap: anywhere;
	}
	/* The bug report words inside the failure's next step: a link in the sentence's colour, at its size. */
	.report {
		color: inherit;
	}
	.linkish {
		padding: 0;
		border: 0;
		background: none;
		font: inherit;
		text-align: left;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}
	.close svg,
	.ext {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.5;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.sub {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: var(--s1) var(--s2);
	}
	.kind {
		font-size: var(--fs-12);
		color: var(--text-3);
	}
	.state {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--s1) var(--s3);
		margin-top: var(--s1);
	}
	/* A failed update keeps its version pair neutral: the status at the right says Failed, in the fail colour, once. */
	.state :global(.latest.lost) {
		color: var(--text);
	}
	.state :global(.versions) {
		flex: none;
		font-size: var(--fs-14);
		grid-template-columns: auto 24px auto;
	}
	.pane-status {
		font-weight: 560;
		color: var(--text-2);
		white-space: nowrap;
	}
	/* Ready stays neutral: the one yellow on the screen is the Install button. */
	.pane-status.s-queued {
		color: var(--sun);
	}
	.pane-status.s-working {
		color: var(--water);
	}
	.pane-status.s-done,
	.pane-status.s-fresh {
		color: var(--leaf);
	}
	/* Updated but still running the old copy: not finished, so it reads as waiting on the person, not as success. */
	.pane-status.waits {
		color: var(--sun);
	}
	.pane-status.s-manual {
		color: var(--bloom);
	}
	.pane-status.s-problem {
		color: var(--rust);
	}
	.pane-status.s-failed,
	.pane-status.s-rolled_back {
		color: var(--fail);
	}
	.sentence {
		margin: 0;
		/* A path has no place to break. */
		overflow-wrap: anywhere;
		color: oklch(0.82 0.09 48);
	}
	/* Stop now's own sentences and the quiet line are plain notes, in the row's note colour: stopping is not a failure. */
	.sentence.note {
		color: var(--text-2);
	}
	p {
		margin: 0;
	}
	.block {
		display: grid;
		gap: var(--s2);
	}
	.log-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--s2);
	}
	.commits h4 {
		margin: 0;
		font-size: var(--fs-12);
		font-weight: 620;
		color: var(--text-2);
	}
	/* Twelve lines, then the list scrolls; each title takes one line and the ellipsis, with the whole title in title. */
	.commits ul {
		margin: 0;
		padding: 0;
		list-style: none;
		max-height: calc(12 * 22px);
		overflow-y: auto;
		border-radius: var(--radius-sm);
	}
	.commits ul:focus-visible {
		outline: 2px solid var(--focus);
		outline-offset: 2px;
	}
	.commits li {
		display: flex;
		gap: var(--s2);
		min-width: 0;
		height: 22px;
		align-items: baseline;
		line-height: 22px;
		font-size: var(--fs-12);
		color: var(--text);
	}
	.commits code {
		flex: none;
		font-family: var(--mono);
		color: var(--text-2);
	}
	.commits .ct {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.commits .more {
		margin: 0;
		font-size: var(--fs-12);
		color: var(--text-3);
	}
	h3 {
		margin: 0;
		font-size: var(--fs-12);
		font-weight: 620;
		color: var(--text-2);
	}
	.released {
		font-size: var(--fs-12);
		color: var(--text-3);
	}
	.note {
		color: var(--text-2);
		max-width: 60ch;
	}
	.none {
		color: var(--text-3);
		font-size: var(--fs-12);
	}
	.command-row {
		display: flex;
		align-items: center;
		gap: var(--s2);
		min-width: 0;
	}
	code {
		min-width: 0;
		padding: 5px var(--s2);
		border-radius: var(--radius-sm);
		background: var(--ground);
		border: 1px solid var(--line-soft);
		color: var(--text);
		overflow-wrap: anywhere;
	}
	.points {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: var(--s2);
	}
	.points li {
		display: flex;
		align-items: center;
		gap: var(--s2);
		flex-wrap: wrap;
	}
	.when {
		font-size: var(--fs-12);
		color: var(--text-3);
	}
	.tag {
		font-size: var(--fs-12);
		color: var(--text-3);
	}
	.result {
		overflow-wrap: anywhere;
		font-size: var(--fs-12);
	}
	.result:not(.sentence) {
		color: var(--leaf);
	}
	.result:empty {
		display: none;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--s2);
	}
	/* Not now: each way to put an update off on its own line, the control left and what it does beside it. */
	.defer {
		display: grid;
		grid-template-columns: max-content minmax(0, 1fr);
		align-items: center;
		gap: var(--s2) var(--s3);
	}
	.defer > .btn,
	.defer > .pause {
		justify-self: stretch;
	}
	.hint {
		font-size: var(--fs-12);
		line-height: 1.4;
		color: var(--text-3);
	}
	/* Pause for sits beside the small buttons at their height, with their border and type. */
	.pause {
		height: 26px;
		padding: 0 var(--s2);
		border-radius: var(--radius);
		border: 1px solid var(--line);
		background-color: transparent;
		font-size: var(--fs-12);
		font-weight: 560;
		cursor: pointer;
	}
	.pause:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}
	.pause option {
		background: var(--ground);
	}
	.auto {
		display: inline-flex;
		align-items: center;
		gap: var(--s2);
		min-height: 28px;
		padding: 0 var(--s1);
		font-size: var(--fs-12);
		color: var(--text-2);
		cursor: pointer;
	}
	.menu-note {
		font-size: var(--fs-12);
		color: var(--text-2);
		overflow-wrap: anywhere;
	}
	.facts {
		margin: 0;
		display: grid;
		gap: var(--s2);
	}
	.fact {
		display: grid;
		grid-template-columns: 96px minmax(0, 1fr);
		gap: var(--s3);
		align-items: baseline;
	}
	dt {
		font-size: var(--fs-12);
		color: var(--text-3);
	}
	dd {
		margin: 0;
		min-width: 0;
		color: var(--text-2);
	}
	.path {
		overflow-wrap: anywhere;
	}
	.lines {
		list-style: none;
		margin: 0;
		padding: var(--s2) var(--s3);
		border-radius: var(--radius);
		background: var(--ground);
		border: 1px solid var(--line-soft);
		font-size: var(--fs-11);
		line-height: 1.6;
		color: var(--text-2);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		max-height: calc(1.6em * 14 + 2 * var(--s2));
		overflow-y: auto;
		overscroll-behavior: contain;
	}
	/* The time in its own column, so a wrapped line keeps its indent under the text, not under the time. */
	.lines li {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		column-gap: 1ch;
	}
	time {
		color: var(--text-3);
	}
	/* Narrow (a phone's browser): an advisory in the list is a 44 px target; a link inside a sentence stays inline. */
	@media (max-width: 47.4375rem) {
		li > .linkish {
			display: inline-flex;
			align-items: center;
			min-height: 44px;
		}
		/* The advisories wrap in a row without bullets, so their 44 px targets do not stack into wide gaps. */
		.breaking .advisories {
			display: flex;
			flex-wrap: wrap;
			gap: 0 var(--s4);
			padding-left: 0;
			list-style: none;
		}
	}
</style>
