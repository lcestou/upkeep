<script lang="ts">
	import { MESSAGES } from "../../shared/messages";
	import { say } from "../lib/engine-say";
	import type { AppSpec, Suggestion } from "../../shared/types";
	import { ADD, TEXT, aboutManifest, addApps, addedMany, addedOne, foundApps, pathCorrected } from "../lib/copy";
	import type { Model } from "../lib/model.svelte";
	import { tick } from "svelte";
	import { rangeClicks } from "../lib/range";
	import SuggestionCard from "./SuggestionCard.svelte";

	/**
	 * Whether a found app's notes name something else that already keeps it up to date (a Flatpak, a second manager).
	 * The app's own updater does not count: it is only a note, and the person may well want Upkeep to keep it too.
	 */
	const keptElsewhere = (s: Suggestion): boolean => s.also?.some((line) => line !== MESSAGES.updatesItself()) ?? false;

	let { model, onclose }: { model: Model; onclose: () => void } = $props();

	// svelte-ignore state_referenced_locally
	let input = $state(model.addInput);
	let busy = $state<"find" | "scan" | "pick" | "add" | null>(null);
	let error = $state<string | null>(null);
	let problem = $state<string | null>(null);
	let found = $state<Array<Suggestion>>([]);
	let scanned = $state<Array<Suggestion> | null>(null);
	let scanTicks = $state.raw<ReadonlySet<string>>(new Set());
	let openCard = $state<string | null>(null);
	let failures = $state<Record<string, string>>({});
	let scanNote = $state<string | null>(null);

	/** Why some found files have no source: the engine's sentence when GitHub refused to answer. */
	let scanLimit = $state<string | null>(null);

	/** A file whose repo the owner is about to paste: a Find on that repo uses this file as dest. */
	let pendingPath = $state<string | null>(null);
	let field = $state<HTMLInputElement | null>(null);

	const working = $derived(busy !== null);
	const tickedSpecs = $derived((scanned ?? []).filter((s) => scanTicks.has(s.spec.key) && !s.problem));

	// A drop hands text over and asks for a Find: once on opening with it, and again for each later drop.
	// svelte-ignore state_referenced_locally
	let seen = model.addInput ? model.findSeq - 1 : model.findSeq;

	$effect(() => {
		const seq = model.findSeq;

		if (seq === seen) {
			return;
		}

		seen = seq;
		input = model.addInput;
		model.addInput = "";
		pendingPath = null;
		void find();
	});

	// The empty list's Scan this computer: the pane scans as it opens, once per press.
	$effect(() => {
		if (model.scanOnOpen) {
			model.scanOnOpen = false;
			void scan();
		}
	});

	/** Counts the requests: a file dropped during a Find starts another, and only the last one's answer counts. */
	let turn = 0;

	/** Runs one request; an answer a later request overtook is dropped, except an add's, which happened. A rejection (a timeout, a lost window) says so and gives the field back. */
	async function guard<T>(kind: "find" | "scan" | "pick" | "add", run: () => Promise<T>): Promise<T | null> {
		const mine = ++turn;
		busy = kind;
		error = null;

		try {
			const answer = await run();

			return mine === turn || kind === "add" ? answer : null;
		} catch {
			if (mine === turn) {
				error = ADD.slow;
			}

			return null;
		} finally {
			if (mine === turn) {
				busy = null;
			}
		}
	}

	const picks = new Map<string, number>();

	/**
	 * Another asset for a scanned program: ask again for that file with the asset named, and swap its row.
	 * Only the latest pick for a row lands, and only in the list it was made in: an older answer that arrives late,
	 * or one for a list a new Scan replaced, is dropped. Other rows stay usable while it waits.
	 */
	async function pickScanAsset(s: Suggestion, asset: string) {
		const from = s.path ?? s.spec.repo;

		if (!from) {
			return;
		}

		const key = s.spec.key;
		const list = scanned;
		const seq = (picks.get(key) ?? 0) + 1;
		picks.set(key, seq);
		error = null;
		const res = await model.send("suggest", { input: from, asset });

		if (picks.get(key) !== seq || scanned !== list || !list) {
			return;
		}

		const next = res?.suggestions[0];

		// The card would otherwise show the picked asset over a row that still holds the old one.
		if (!next) {
			error = res?.problem ?? ADD.slow;
		} else {
			// The row keeps its key and what the scan said of another copy: a fresh look at one file knows neither.
			const row = { ...next, spec: { ...next.spec, key }, also: s.also ?? next.also };
			scanned = list.map((x) => (x.spec.key === key ? row : x));
		}
	}

	/** What the card on screen was found with: another asset is asked for that, not for what was typed since. */
	let foundWith = "";

	/** Asks the engine what the field holds, or for the found app with `asset` when the owner picked another download. Empty text clears the last answer and asks nothing; a repo pasted for a scanned file keeps that file as dest. */
	async function find(asset?: string) {
		const text = asset === undefined ? input.trim() : foundWith;

		// An empty Find clears what the last one said, so the hint reads alone again.
		if (!text) {
			error = null;
			problem = null;
			model.dropProblem = null;
			found = [];

			return;
		}

		problem = null;
		model.dropProblem = null;
		const res = await guard("find", () => model.request("suggest", { input: text, asset }));

		if (!res) {
			return;
		}

		foundWith = text;
		problem = res.problem ?? null;
		const path = pendingPath;
		// shortcut: a pasted repo for a scanned file keeps that file as dest; the engine does not see the path.
		found = path
			? res.suggestions.map((s) => Object.assign({}, s, { path, spec: Object.assign({}, s.spec, { dest: path }) }))
			: res.suggestions;
		failures = {};

		// A long pasted link shows its start, not its end: the caret goes back to the front.
		if (field) {
			field.setSelectionRange(0, 0);
			field.scrollLeft = 0;
		}

		// A card is taller than the room under the field: bring its Add button clear of the pane's bottom fade.
		await tick();
		document.querySelector<HTMLElement>('[data-testid="add-pane"] :is([data-testid="sug-add"], [data-testid="sug-move"])')?.scrollIntoView({ block: "center" });
	}

	/** Opens the system file chooser and runs a Find on the chosen path; a cancelled chooser leaves the field alone. */
	async function pick() {
		const res = await guard("pick", () => model.request("pickFile", {}));

		if (!res?.path) {
			return;
		}

		input = res.path;
		pendingPath = null;
		await find();
	}

	/** Looks through the machine for programs Upkeep could add, ticking the sure ones that have no problem and nothing else updating them. Replaces any earlier scan and clears the Find results. */
	async function scan() {
		found = [];
		problem = null;
		scanNote = null;
		const res = await guard("scan", () => model.request("scan", {}));

		if (!res) {
			return;
		}

		scanned = res.suggestions;
		scanLimit = res.note ?? null;
		// Something else already keeping an app up to date is a reason to look first: such a row starts unticked.
		scanTicks = new Set(
			res.suggestions.filter((s) => s.confidence === "sure" && !s.problem && !keptElsewhere(s)).map((s) => s.spec.key),
		);
	}

	/** Adds one found app. On failure the reason shows on its card and nothing else changes; on success the new row takes focus. */
	async function addOne(spec: AppSpec) {
		const res = await guard("add", () => model.request("addApps", { specs: [spec] }));

		if (!res) {
			return;
		}

		const fail = res.problems.find((p) => p.key === spec.key);

		if (fail) {
			failures = { ...failures, [spec.key]: fail.detail };

			return;
		}

		model.select(spec.key);
		model.reveal++;
		model.flash("added", addedOne(spec.name), spec.key);
		await focusRow(spec.key);
	}

	/** Corrects a listed app's path to the found file, then shows its row as an add does. A refusal's reason shows on the card. */
	async function correct(s: Suggestion) {
		const { key, name } = s.spec;
		const res = await guard("add", () => model.request("moveApp", { key, path: s.path ?? "" }));

		if (!res) {
			return;
		}

		if (!res.ok) {
			failures = { ...failures, [key]: res.detail ?? ADD.slow };

			return;
		}

		model.select(key);
		model.reveal++;
		model.flash("added", pathCorrected(name), key);
		await focusRow(key);
	}

	/** Adds every ticked scan row in one request. Added rows leave the list, failed ones stay with their reason. */
	async function addScanned() {
		const specs = tickedSpecs.map((s) => s.spec);
		const res = await guard("add", () => model.request("addApps", { specs }));

		if (!res || !scanned) {
			return;
		}

		const added = new Set(res.added);
		const fails = Object.fromEntries(res.problems.map((p) => [p.key, p.detail]));
		scanned = scanned.filter((s) => !added.has(s.spec.key));
		failures = { ...failures, ...fails };
		scanTicks = new Set([...scanTicks].filter((k) => !added.has(k)));
		scanNote = res.added.length > 0 ? addedMany(res.added.length) : null;
		model.reveal++;

		if (res.added[0]) {
			await focusRow(res.added[0]);
		}
	}

	/** Focus goes to the new app's row once it is drawn; under 900 px the sheet keeps it instead, and the list is inert. */
	async function focusRow(key: string) {
		await tick();
		await tick();
		const row = document.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`);
		row?.scrollIntoView({ block: "nearest" });

		if (row && !row.closest("[inert]")) {
			row.focus({ preventScroll: true });
		}
	}

	/** Shortens a home-folder path to `~` for display only. shortcut: assumes the Linux /home/<user> layout; upgrade when the bridge reports the home dir. */
	const tilde = (path: string) => path.replace(/^\/home\/[^/]+(?=\/)/, "~");

	const span = rangeClicks();

	/**
	 * Flips one scan row's tick, or with `range` (a Shift-click) gives every tickable row since the last one clicked
	 * that row's new tick. Builds a new set, since `scanTicks` is raw state that only reacts to reassignment.
	 */
	function toggleTick(key: string, range: boolean) {
		const on = !scanTicks.has(key);
		const ids = (scanned ?? []).filter((x) => !x.problem).map((x) => x.spec.key);
		const next = new Set(scanTicks);

		for (const one of span(ids, key, range)) {
			if (on) {
				next.add(one);
			} else {
				next.delete(one);
			}
		}

		scanTicks = next;
	}

	/** For a scanned file with no known source: clears the field, remembers the file as the next Find's dest, and focuses the field for the repo link. */
	async function pasteRepo(s: Suggestion) {
		pendingPath = s.path ?? null;
		input = "";
		await tick();
		field?.focus();
	}

	/** Enter in the field runs a Find, without submitting any surrounding form. */
	function onfieldkey(e: KeyboardEvent) {
		if (e.key === "Enter") {
			e.preventDefault();
			void find();
		}
	}
</script>

<section class="add" data-testid="add-pane" aria-labelledby="add-title">
	<header class="head">
		<h2 id="add-title">{ADD.title}</h2>
		<button type="button" class="close btn small" data-testid="inspector-close" onclick={onclose}>
			<svg class="x" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg>
			<svg class="back" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>
			<span class="backtext">{TEXT.backToList}</span>
		</button>
	</header>

	<div class="ask">
		<label for="add-input" class="label">{ADD.label}</label>
		<div class="row">
			<input
				id="add-input"
				type="text"
				placeholder={ADD.placeholder}
				autocomplete="off"
				spellcheck="false"
				data-testid="add-input"
				readonly={working}
				aria-invalid={error || problem ? "true" : undefined}
				aria-describedby={[error && "add-error", problem && "add-problem", "add-hint"].filter(Boolean).join(" ")}
				bind:value={input}
				bind:this={field}
				{@attach (node: HTMLInputElement) => node.focus()}
				onkeydown={onfieldkey}
			/>
			<button type="button" class="btn" data-testid="add-find" aria-disabled={working} onclick={() => !working && find()}>
				{#if busy === "find"}<span class="spin" aria-hidden="true"></span>{ADD.finding}{:else}{ADD.find}{/if}
			</button>
		</div>
		<p class="hint" id="add-hint">{ADD.hint}</p>
		{#if pendingPath}<p class="hint mono" data-testid="pending-path">{pendingPath}</p>{/if}
		<div class="more">
			{#if !model.inBrowser}
				<button type="button" class="btn small" data-testid="add-pick" aria-disabled={working} onclick={() => !working && pick()}
					>{ADD.pick}</button
				>
			{/if}
			<button type="button" class="btn small" data-testid="add-scan" aria-disabled={working} onclick={() => !working && scan()}>
				{#if busy === "scan"}<span class="spin" aria-hidden="true"></span>{ADD.scanning}{:else}{ADD.scan}{/if}
			</button>
		</div>
		<p class="status" role="status" data-testid="add-status">
			{#if busy === "find" || busy === "pick"}{ADD.lookingRelease}{:else if busy === "scan"}{ADD.lookingDisk}{/if}
		</p>
		{#if error}<p class="problem" id="add-error" role="alert" data-testid="add-error">{say(error)}</p>{/if}
		{#if model.dropProblem}<p class="problem" data-testid="drop-problem">{model.dropProblem}</p>{/if}
		{#if problem}<p class="problem" id="add-problem" role="alert" data-testid="add-problem">{say(problem)}</p>{/if}
	</div>

	{#each found as s (s.spec.key + (s.asset?.name ?? ""))}
		<SuggestionCard
			suggestion={s}
			busy={working}
			failure={failures[s.spec.key] ?? null}
			onadd={addOne}
			onasset={(asset) => find(asset)}
			onmove={correct}
			onmanifest={model.inBrowser ? undefined : () => model.send("open", { what: "manifest" })}
		/>
	{/each}

	{#if scanned}
		<div class="scan" data-testid="scan-results">
			<h3>{scanned.length === 0 ? ADD.nothingNew : foundApps(scanned.length)}</h3>
			{#if scanNote}<p class="note" role="status" data-testid="scan-note">{scanNote}</p>{/if}
			{#if scanLimit && scanned.some((s) => s.problem && !s.locked)}<p class="limit" data-testid="scan-limit">{say(scanLimit)}</p>{/if}
			{#if scanned.length === 0 && !scanNote}<p class="limit" data-testid="scan-looked">{ADD.lookedIn}</p>{/if}
			<ul>
				{#each scanned as s (s.spec.key)}
					<li class={{ 'problem-row': !!s.problem }}>
						<div class="line">
							<span class="tickcell">
								{#if !s.problem}
									<input
										type="checkbox"
										checked={scanTicks.has(s.spec.key)}
										aria-label={s.spec.name}
										data-testid="scan-tick-{s.spec.key}"
										onclick={(e) => toggleTick(s.spec.key, e.shiftKey)}
									/>
								{/if}
							</span>
							<span class="what">
								<span class="tag-name file" data-testid="scan-name-{s.spec.key}">{s.spec.name}</span>
								<span class="mono path" title={s.path}>
									{#each tilde(s.path ?? "").split("/") as part, i (i)}{i > 0 ? "/" : ""}<wbr />{part}{/each}
								</span>
								{#if failures[s.spec.key]}
									<span class="fail" data-testid="scan-fail-{s.spec.key}">{say(failures[s.spec.key])}</span>
									{#if aboutManifest(failures[s.spec.key]) && !model.inBrowser}<button
											type="button"
											class="btn small toml"
											data-testid="scan-open-manifest-{s.spec.key}"
											onclick={() => model.send("open", { what: "manifest" })}>{TEXT.openManifest}</button
										>{/if}
								{:else if s.problem}
									<span class="why">{say(s.problem)}</span>
								{:else if s.doubt}
									<!-- The catalogue's sentence names the app only: its repo is what there is to check. -->
									{#if s.spec.repo && !s.doubt.includes(s.spec.repo)}<span class="latin">{s.spec.repo}</span>{/if}
									<span class="why" data-testid="scan-doubt-{s.spec.key}">{say(s.doubt)}</span>
								{:else if s.spec.repo}
									<span class="latin">{s.spec.repo}</span>
								{/if}
								{#if !failures[s.spec.key] && !s.problem}
									{#each s.also ?? [] as line, i (i)}<span class="also" data-testid="scan-also-{s.spec.key}">{say(line)}</span
										>{/each}
								{/if}
							</span>
							<span class="acts">
								{#if s.locked}
									<!-- Its folder is the trouble: a repo pasted for it could not be installed there. -->
								{:else if s.problem}
									<button type="button" class="btn small" data-testid="paste-repo-{s.spec.key}" onclick={() => pasteRepo(s)}
										>{ADD.pasteRepo}</button
									>
								{:else}
									<button
										type="button"
										class="btn small quiet disclose"
										aria-expanded={openCard === s.spec.key}
										aria-label={s.spec.name}
										data-testid="scan-open-{s.spec.key}"
										onclick={() => (openCard = openCard === s.spec.key ? null : s.spec.key)}
									>
										<svg class={['chev', { open: openCard === s.spec.key }]} viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"
											><path d="M4.5 2.5 8 6l-3.5 3.5" /></svg
										>
									</button>
								{/if}
							</span>
						</div>
						{#if openCard === s.spec.key}
							<SuggestionCard
								suggestion={s}
								busy={working}
								failure={failures[s.spec.key] ?? null}
								onadd={addOne}
								onasset={(asset) => pickScanAsset(s, asset)}
							/>
						{/if}
					</li>
				{/each}
			</ul>
			{#if scanned.some((s) => !s.problem)}
				<div class="scanfoot">
					<button
						type="button"
						class="btn small"
						data-testid="scan-all"
						onclick={() => (scanTicks = new Set(scanned?.filter((s) => !s.problem).map((s) => s.spec.key)))}
						>{TEXT.selectAll}</button
					>
					<button type="button" class="btn small" data-testid="scan-none" onclick={() => (scanTicks = new Set())}
						>{TEXT.selectNone}</button
					>
					<button
						type="button"
						class="btn primary"
						data-testid="scan-add"
						disabled={tickedSpecs.length === 0 || working}
						title={tickedSpecs.length === 0 ? ADD.tickToAdd : undefined}
						onclick={addScanned}>{addApps(tickedSpecs.length)}</button
					>
				</div>
			{/if}
		</div>
	{/if}
</section>

<style>
	.add {
		display: grid;
		gap: var(--s4);
		padding: 0 var(--s5) var(--s6);
	}
	/* The title and close stay in view while the pane scrolls. */
	.head {
		position: sticky;
		top: 0;
		z-index: 2;
		background: var(--surface);
		display: flex;
		align-items: center;
		gap: var(--s2);
		padding: var(--s4) 0 var(--s3);
		border-bottom: 1px solid var(--line-soft);
	}
	h2 {
		flex: 1;
		margin: 0;
		font-size: var(--fs-19);
		font-weight: 640;
	}
	.close {
		flex: none;
		min-width: 28px;
		height: 28px;
		padding: 0 6px;
	}
	.close svg,
	.chev {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.5;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.back,
	.backtext {
		display: none;
	}
	@media (max-width: 56.1875rem) {
		.close {
			order: -1;
			margin-right: var(--s2);
			padding: 0 var(--s3) 0 var(--s2);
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
	.ask {
		display: grid;
		gap: var(--s2);
	}
	.label {
		font-size: var(--fs-12);
		font-weight: 600;
		color: var(--text-2);
	}
	.row {
		display: flex;
		gap: var(--s2);
	}
	#add-input {
		flex: 1;
		min-width: 0;
		height: 32px;
		padding: 0 var(--s3);
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: var(--ground);
		color: var(--text);
		font-family: var(--mono);
		font-stretch: 87.5%;
		font-size: var(--fs-12);
	}
	#add-input::placeholder {
		color: var(--text-3);
	}
	#add-input[readonly] {
		opacity: 0.7;
	}
	.hint {
		margin: 0;
		font-size: var(--fs-12);
		color: var(--text-3);
		overflow-wrap: anywhere;
	}
	.more {
		display: flex;
		flex-wrap: wrap;
		gap: var(--s2);
		margin-top: var(--s1);
	}
	.status {
		margin: 0;
		min-height: 1.4em;
		font-size: var(--fs-12);
		color: var(--water);
	}
	.problem,
	.fail {
		margin: 0;
		font-size: var(--fs-12);
		color: var(--fail);
	}
	.spin {
		width: 12px;
		height: 12px;
		border: 2px solid oklch(0.955 0.012 110 / 0.25);
		border-top-color: var(--text);
		border-radius: 50%;
		animation: spin 800ms linear infinite;
	}
	@keyframes spin {
		to {
			transform: rotate(1turn);
		}
	}
	.scan {
		display: grid;
		gap: var(--s2);
	}
	h3 {
		margin: 0;
		font-size: var(--fs-13);
		font-weight: 640;
	}
	.note {
		margin: 0;
		font-size: var(--fs-12);
		color: var(--leaf);
	}
	/* The bottom padding is the room the footer's fade covers once the list is scrolled to its end, so the last row
	   is never under it. */
	ul {
		list-style: none;
		margin: 0;
		padding: 0 0 var(--s4);
		border-top: 1px solid var(--line-soft);
	}
	li {
		display: grid;
		gap: var(--s2);
		padding: var(--s2) 0;
		border-bottom: 1px solid var(--line-soft);
	}
	.line {
		display: grid;
		grid-template-columns: 28px minmax(0, 1fr) auto;
		gap: var(--s2);
		align-items: start;
	}
	.tickcell {
		display: flex;
		justify-content: center;
		padding-top: 2px;
	}
	.what {
		display: grid;
		gap: 2px;
		min-width: 0;
	}
	.file {
		color: var(--text);
		overflow-wrap: anywhere;
	}
	.toml {
		justify-self: start;
		margin-top: var(--s1);
	}
	/* A path breaks only after a slash, never inside a name. */
	.path {
		font-size: var(--fs-11);
		color: var(--text-3);
		overflow-wrap: normal;
		word-break: keep-all;
	}
	.why,
	.limit {
		margin: 0;
		font-size: var(--fs-12);
		color: var(--text-2);
		overflow-wrap: anywhere;
	}
	.also {
		display: block;
		font-size: var(--fs-12);
		color: var(--rust);
	}
	.acts {
		display: flex;
		align-items: center;
	}
	.chev {
		transition: transform 150ms ease-out;
	}
	.chev.open {
		transform: rotate(90deg);
	}
	/* The commit for the ticked finds stays in view at the pane's bottom while the list scrolls under it. */
	.scanfoot {
		position: sticky;
		bottom: 0;
		z-index: 1;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--s2);
		justify-content: flex-end;
		padding: var(--s3) 0;
		border-top: 1px solid var(--line-soft);
		background: var(--surface);
	}
	/* A row cut by the footer fades into it, so it reads as more below rather than a sliced line. */
	.scanfoot::before {
		content: "";
		position: absolute;
		inset-inline: 0;
		bottom: 100%;
		height: calc(var(--s4) + var(--s2));
		background: linear-gradient(to bottom, transparent, var(--surface));
		pointer-events: none;
	}
	@media (prefers-reduced-motion: reduce) {
		.spin {
			animation: none;
		}
	}
</style>
