<script lang="ts">
	import { say } from "../lib/engine-say";
	import type { BrowserAccessSettings, ImportAsk, ImportSwitch, ReaderState, Settings } from "../../shared/types";
	import {
		BROWSER,
		browserFailed,
		browserPortTaken,
		browsersNow,
		CHECK_EVERY,
		CLEAN,
		IMPORT,
		READER,
		READER_PROBLEM,
		SELF,
		SYS,
		TEXT,
		UNINSTALL,
		WAIT_DAYS,
		WIN,
		exportedNote,
		importAutoOffNote,
		importPlain,
		importedNote,
		rateText,
		readerFound,
		readerOutside,
		selfManaged,
		setupFailed,
		tokenKeptLine,
		uninstallManaged,
		webhookKeptLine,
		versionText,
	} from "../lib/copy";
	import { LOCKUP_SVG } from "../lib/brand";
	import type { QrDrawing } from "../lib/qr";
	import { escapes, keepFocus } from "../lib/focus";
	import { followSetting } from "../lib/language.svelte";
	import type { Model } from "../lib/model.svelte";
	import LanguagePicker from "./LanguagePicker.svelte";
	import { isHtmlElement } from "../lib/dom";
	import { tick } from "svelte";
	import type { Attachment } from "svelte/attachments";

	let { model }: { model: Model } = $props();
	let askingUninstall = $state(false);
	let purge = $state(false);
	let uninstallSaid = $state<string | null>(null);
	let closing = $state(false);

	/** Opens the uninstall question, with focus on Keep, and brings it into view: it sits at the very end of Settings. */
	async function askUninstall() {
		askingUninstall = true;
		await tick();
		// The whole question with its buttons, not only its first line.
		document.querySelector('[aria-labelledby="uninstall-ask"]')?.scrollIntoView({ block: "nearest" });
		await keepFocus("uninstall-cancel");
	}

	/** Keep, or Escape: the question closes and focus goes back to the button that asked it. */
	function keepUpkeep() {
		askingUninstall = false;
		void keepFocus("uninstall");
	}

	/** Asks the main process to uninstall; on ok Upkeep quits by itself, otherwise the reason shows under the question. */
	async function uninstall() {
		uninstallSaid = null;
		const res = await model.send("uninstall", { purge });

		if (res?.ok) {
			closing = true;
		} else {
			uninstallSaid = res?.problem ?? null;
		}
	}

	// The span carries the name; the drawing inside is hidden from assistive tech.
	const lockup = LOCKUP_SVG.replace("<svg ", '<svg aria-hidden="true" focusable="false" ');

	// $derived: the labels follow a language switch.
	const frames = $derived([
		{ v: "own", t: WIN.frameOwn },
		{ v: "system", t: WIN.frameSystem },
	] as const);

	// $derived: the labels follow a language switch.
	const cornerChoices = $derived([
		{ v: "rounded", t: WIN.cornersRounded },
		{ v: "square", t: WIN.cornersSquare },
	] as const);

	// $derived: the labels follow a language switch. The main process builds each address; the view only names it.
	const ABOUT_LINKS = $derived([
		{ what: "changelog", label: WIN.whatsNew },
		{ what: "bug", label: WIN.reportBug },
		{ what: "repo", label: WIN.onGitHub },
	] as const);

	// $derived: the labels follow a language switch.
	const sides = $derived([
		{ v: "auto", t: WIN.buttonsAuto },
		{ v: "left", t: WIN.buttonsLeft },
		{ v: "right", t: WIN.buttonsRight },
	] as const);

	/** One tab stop per group, on the checked option; the arrows move and select, Home and End go to the ends. */
	function onseg(e: KeyboardEvent) {
		const current = e.currentTarget;
		const group = isHtmlElement(current) ? current.closest('[role="radiogroup"]') : null;

		if (!group || !isHtmlElement(current)) {
			return;
		}

		const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
		const i = radios.indexOf(current);
		const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];

		const to =
			e.key === "Home"
				? 0
				: e.key === "End"
					? radios.length - 1
					: step === undefined
						? -1
						: (i + step + radios.length) % radios.length;

		const next = radios[to];

		if (!next) {
			return;
		}

		e.preventDefault();
		next.focus();
		next.click();
	}

	/** What the last Export or Import did, in place of the help line; null shows the help. */
	let note = $state<string | null>(null);

	/** Asks for a folder and saves the export there; a cancelled dialog says nothing. */
	async function exportSetup() {
		const r = await model.send("exportSetup", {});

		if (r?.file) {
			note = exportedNote(r.file);
		} else if (r?.problem) {
			note = setupFailed(say(r.problem));
		}
	}

	/** What the picked file's apps would run, while Import waits on the person; null when nothing is asked. */
	let importAsk = $state<ImportAsk | null>(null);

	/**
	 * Asks for an export and replaces the settings and list from it; the window follows through its events. sure is the
	 * press on the ask's Import: the main process then writes the file it asked about, not a newly picked one.
	 */
	async function importSetup(sure = false) {
		const shown = importAsk;
		importAsk = null;
		const r = await model.send("importSetup", sure ? { sure } : {});

		if (r?.ask) {
			importAsk = r.ask;
		}
		else if (r?.ok) {
			const off = r.autoOff ?? 0;
			note = off > 0 ? `${importedNote(r.apps ?? 0)} ${importAutoOffNote(off)}` : importedNote(r.apps ?? 0);
		}
		else if (r?.problems?.length) {
			note = setupFailed(r.problems.map((p) => say(p)).join(" "));

			// A refused Import (a run started) keeps the ask open, so the press can be made again once the run ends.
			if (sure) {
				importAsk = shown;
			}
		}

		if (sure) {
			await keepFocus("import-setup");
		}
	}

	/** Cancel, or Escape: nothing is written, and focus goes back to Import. */
	function dropImport() {
		importAsk = null;
		void keepFocus("import-setup");
	}

	/** The last four characters of the kept GitHub token, or null; the token itself never reaches the window. */
	const tokenHint = $derived(model.token?.hint ?? null);
	let tokenDraft = $state("");

	/** Why the last paste was not kept: not a token's characters, or GitHub answered it 401. */
	let tokenProblem = $state<"shape" | "refused" | null>(null);

	/** The last check found GitHub refusing the kept token: "gh" when gh's sign-in stood in. */
	const tokenFallback = $derived(model.token?.refused ?? null);

	/**
	 * Reads the kept token's hint and whether GitHub refused it into the model, where meta events keep it current (a
	 * token saved in a browser tab, a check finding it refused); no answer leaves it as it was.
	 */
	async function loadToken() {
		const r = await model.send("token", {});

		if (r) {
			model.token = r;
		}
	}

	$effect(() => {
		void loadToken();
	});

	/** Saves the pasted token, or forgets the kept one with null. A refused paste stays in the field with the reason under it. */
	async function setToken(token: string | null) {
		const r = await model.send("setToken", { token });

		if (!r) {
			return;
		}

		tokenProblem = r.ok ? null : (r.problem ?? "shape");
		model.token = { hint: r.hint, refused: r.refused };

		if (r.ok) {
			tokenDraft = "";
			await keepFocus("token-remove", "token-input");
		}
	}

	/** Where the notes reader's saved address sends notes, and whether its key is kept; null until the engine answers. */
	let reader = $state<ReaderState | null>(null);

	/** The saved address alone, so what hangs on it wakes when it changes, not on every meta event that replaces settings. */
	const savedReaderAddress = $derived(model.settings.notesReaderAddress);

	/** The last Test's models and its result in words, with the address it listed; null before one or while one runs. */
	let tested = $state<{ address: string; models: Array<string>; status: string } | null>(null);

	// A Test describes the server it listed: an address changed here, in another tab or by Import drops its result.
	const readerModels = $derived(tested?.address === savedReaderAddress ? tested.models : []);
	const readerStatus = $derived(tested?.address === savedReaderAddress ? tested.status : null);
	let readerTesting = $state(false);

	/**
	 * The address as the person typed it, or null to show the saved one. Null follows a change made in another tab or by
	 * Import; typed text stays until it is saved, which happens when the field changes and before a Test.
	 */
	let readerAddressDraft = $state<string | null>(null);
	const readerAddress = $derived(readerAddressDraft ?? savedReaderAddress);

	let readerKeyOpen = $state(false);
	let readerKeyDraft = $state("");
	let readerKeyRefused = $state(false);

	$effect(() => {
		// Every meta event replaces settings: the address may have moved here, in another tab or by Import, and a key
		// kept or forgotten anywhere sends one too. An answer that comes after a newer ask is dropped.
		void model.settings;
		let live = true;

		/** Reads where notes go and whether a key is kept; no answer leaves both as they were. */
		async function loadReader() {
			const r = await model.send("readerState", {});

			if (live && r) {
				reader = r;
			}
		}

		void loadReader();

		return () => (live = false);
	});

	/** Saves the typed address, then shows the saved one again; Test's result for the old address goes with it. */
	async function setReaderAddress(text: string) {
		await set({ notesReaderAddress: text });
		readerAddressDraft = null;
	}

	/** Lists the saved address's models. An empty model field takes the first one found, so one Test is enough to start. */
	async function testReader() {
		if (readerAddress.trim() !== model.settings.notesReaderAddress) {
			await setReaderAddress(readerAddress);
		}

		const address = model.settings.notesReaderAddress;
		readerTesting = true;
		tested = null;
		const r = await model.send("modelTest", { address });
		readerTesting = false;

		if (!r) {
			return;
		}

		if (!r.ok) {
			tested = { address, models: [], status: READER_PROBLEM[r.problem] };

			return;
		}

		tested = {
			address,
			models: r.models,
			status: r.models.length > 0 ? readerFound(r.models.length) : READER.noneListed,
		};
		const first = r.models[0];

		if (first !== undefined && model.settings.notesReaderModel === "") {
			await set({ notesReaderModel: first });
		}
	}

	/** Keeps the typed key, or forgets the kept one with null. A refused key stays in the field with the reason under it. */
	async function setReaderKey(key: string | null) {
		const r = await model.send("setModelKey", { key });

		if (!r) {
			return;
		}

		readerKeyRefused = !r.ok;

		if (r.ok) {
			readerKeyDraft = "";
			readerKeyOpen = false;
		}

		if (reader) {
			reader = { ...reader, keyKept: r.kept };
		}

		await keepFocus("notes-reader-key-remove", "notes-reader-key-toggle");
	}

	/** The kept notice address, masked past its host, or null; the address itself never reaches the window. */
	const webhookMasked = $derived(model.webhook ?? null);
	let webhookDraft = $state("");

	/** Why the last address was not kept: not a web address, or plain http off the home network. */
	let webhookProblem = $state<"address" | "plain" | null>(null);

	/**
	 * Reads the kept address, masked, into the model, where meta events keep it current (an address set in a browser
	 * tab or by an import); no answer leaves it as it was.
	 */
	async function loadWebhook() {
		const r = await model.send("webhook", {});

		if (r) {
			model.webhook = r.masked;
		}
	}

	$effect(() => {
		void loadWebhook();
	});

	/** Keeps the typed address, or forgets the kept one with null. A refused address stays in the field with the reason under it. */
	async function setWebhook(address: string | null) {
		const r = await model.send("setWebhook", { address });

		if (!r) {
			return;
		}

		webhookProblem = r.ok ? null : (r.problem ?? "address");
		model.webhook = r.masked;

		if (r.ok) {
			webhookDraft = "";
			await keepFocus("webhook-remove", "webhook-input");
		}
	}

	/** The Settings label of what an import would turn on, the same words the person finds the switch under. */
	function switchName(k: ImportSwitch): string {
		const names = {
			notify: TEXT.notify,
			checkAtLogin: TEXT.startAtLogin,
			selfAuto: SELF.auto,
			upkeepCommand: TEXT.upkeepCommand,
			waitExceptSecurity: TEXT.waitExceptSecurity,
			notesReader: READER.setting,
			system: SYS.setting,
			systemInstall: SYS.installSetting,
			snapshotBeforeSystem: SYS.snapshotSetting,
			cleanup: CLEAN.setting,
			devCaches: CLEAN.devSetting,
		} satisfies Record<ImportSwitch, string>;

		return names[k];
	}

	/** Asks for browser access as it stands; no answer leaves model.browserAccess as it was. */
	async function loadBrowserAccess() {
		const r = await model.send("browserAccess", {});

		if (r) {
			model.browserAccess = r;
		}
	}

	// Browser access: the window asks for it once, then browser events keep model.browserAccess current.
	$effect(() => {
		if (model.inBrowser) {
			return;
		}

		void loadBrowserAccess();
	});

	const access = $derived(model.browserAccess);

	/** Why the last port or address was not kept. */
	let accessProblem = $state<"port" | "address" | null>(null);
	let linkCopied = $state(false);
	let newLinkFailed = $state(false);

	// The QR code shows the whole token, so it appears only when asked for, and hides with a new link and with Off.
	let showQr = $state(false);
	let qr = $state<QrDrawing | null>(null);

	// The encoder loads only when a QR code is drawn, so the window does not carry it otherwise.
	$effect(() => {
		const link = showQr ? access?.link : null;

		if (!link) {
			qr = null;

			return;
		}

		void drawQr(link);
	});

	/** Draws the link's code once the drawing loads, unless the code was hidden or the link changed meanwhile. */
	async function drawQr(link: string) {
		const { qrPath } = await import("../lib/qr");

		if (showQr && access?.link === link) {
			qr = qrPath(link);
		}
	}

	let addressDraft = $state<string | null>(null);

	/** Changes browser access; a port or address that does not read as one shows its line and changes nothing. */
	async function setAccess(patch: Partial<BrowserAccessSettings>) {
		const r = await model.send("setBrowserAccess", patch);

		if (!r) {
			return;
		}

		accessProblem = r.problem ?? null;
		model.browserAccess = r;

		if (!r.problem && "address" in patch) {
			addressDraft = null;
		}

		if ("on" in patch) {
			showQr = false;
		}
	}

	/** The link as the main process has it now: an address that came after Settings opened is in it. */
	async function freshLink(): Promise<string | null> {
		const r = await model.send("browserAccess", {});

		if (r) {
			model.browserAccess = r;
		}

		return model.browserAccess?.link ?? null;
	}

	/** Shows or hides the QR code, drawing the current link. */
	async function toggleQr() {
		if (!showQr) {
			await freshLink();
		}

		showQr = !showQr;
	}

	/** Copies the whole link, token included; the page shows it masked. */
	async function copyLink() {
		const link = await freshLink();

		if (!link) {
			return;
		}

		const r = await model.send("copy", { text: link });
		linkCopied = r?.ok === true;
	}

	/** A new link: every browser signed in with the old one is signed out. */
	async function newLink() {
		const r = await model.send("newBrowserLink", {});

		if (r) {
			model.browserAccess = r;
		}

		newLinkFailed = r?.problem === "write";
		linkCopied = false;
		showQr = false;
	}

	// An address, not words: the same in every language.
	// @wc-ignore
	const ADDRESS_EXAMPLE = "https://upkeep.example.com";

	/** The link as Settings shows it: everything after the token's start hidden. */
	const masked = (link: string) => link.replace(/token=.*$/, "token=\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022");

	/** A release wait in Settings' own words: "Off", "3 days". */
	const waitLabel = (d: number) => WAIT_DAYS.find((o) => o.v === d)?.label ?? String(d);

	/** Focus lands on Cancel when the ask opens, so a stray Enter writes nothing. */
	const focusFirst: Attachment<HTMLButtonElement> = (node) => {
		node.focus();
	};

	/** Sends a settings change and shows what the main process saved; a request that fails leaves the old values on screen. */
	async function set(patch: Partial<Settings>) {
		const next = await model.send("setSettings", patch);

		if (!next) {
			return;
		}

		model.settings = next;
		await followSetting(next.language, model.desktopLanguages);
	}
</script>

<!-- A setting's full account, folded under its one plain line. The summary is the click target, so a row's label
     does not toggle its switch when it opens. -->
{#snippet more(id: string, text: string)}
	<details class="more" data-testid="{id}-more">
		<summary data-testid="{id}-more-toggle">{TEXT.more}</summary>
		<span class="hint" data-testid="{id}-more-text">{text}</span>
	</details>
{/snippet}

<div class="settings" data-testid="settings">
	<h2 class="group" data-testid="settings-group-general">{TEXT.groupGeneral}</h2>
	<div class="sheet">
		{#if model.inBrowser}
			<p class="row help" data-testid="general-elsewhere">{BROWSER.generalElsewhere}</p>
		{:else}
		<label class="row">
			<span class="text">
				<span data-testid="setting-login-label">{TEXT.startAtLogin}</span>
				<span class="hint" data-testid="setting-login-hint">{TEXT.startAtLoginHint}</span>
			</span>
			<input
				type="checkbox"
				checked={model.settings.checkAtLogin}
				data-testid="setting-login"
				onchange={(e) => set({ checkAtLogin: e.currentTarget.checked })}
			/>
		</label>
		<label class="row">
			<span class="text">
				<span data-testid="setting-command-label">{TEXT.upkeepCommand}</span>
				<span class="hint" data-testid="setting-command-hint">{TEXT.upkeepCommandShort}</span>
				{@render more("setting-command", TEXT.upkeepCommandHint)}
			</span>
			<input
				type="checkbox"
				checked={model.settings.upkeepCommand}
				data-testid="setting-command"
				onchange={(e) => set({ upkeepCommand: e.currentTarget.checked })}
			/>
		</label>
		{/if}
		<div class="row">
			<span class="text" id="language-label" data-testid="setting-language-label">{TEXT.language}</span>
			<LanguagePicker
				value={model.settings.language}
				labelledby="language-label"
				onpick={(v) => set({ language: v })}
			/>
		</div>
	</div>
	<h2 class="group" data-testid="settings-group-updates">{TEXT.groupUpdates}</h2>
	<div class="sheet">
		<label class="row">
			<span class="text" data-testid="setting-check-every-label">{TEXT.checkEvery}</span>
			<select
				value={model.settings.checkEvery}
				data-testid="setting-check-every"
				onchange={(e) => {
					const v = e.currentTarget.value;
					const picked = CHECK_EVERY.find((o) => o.v === v);
					if (picked) set({ checkEvery: picked.v });
				}}
			>
				{#each CHECK_EVERY as o (o.v)}
					<option value={o.v}>{o.label}</option>
				{/each}
			</select>
		</label>
		<label class="row">
			<span class="text">
				<span data-testid="setting-wait-label">{TEXT.waitUnmetered}</span>
				<span class="hint" data-testid="setting-wait-hint">{TEXT.waitUnmeteredShort}</span>
				{@render more("setting-wait", TEXT.waitUnmeteredHint)}
			</span>
			<input
				type="checkbox"
				checked={model.settings.waitUnmetered}
				data-testid="setting-wait"
				onchange={(e) => set({ waitUnmetered: e.currentTarget.checked })}
			/>
		</label>
		<label class="row">
			<span class="text">
				<span data-testid="setting-wait-days-label">{TEXT.waitDays}</span>
				<span class="hint" data-testid="setting-wait-days-hint">{TEXT.waitDaysShort}</span>
				{@render more("setting-wait-days", TEXT.waitDaysHint)}
			</span>
			<select
				value={String(model.settings.waitDays)}
				data-testid="setting-wait-days"
				onchange={(e) => {
					const v = Number(e.currentTarget.value);
					const picked = WAIT_DAYS.find((o) => o.v === v);
					if (picked) set({ waitDays: picked.v });
				}}
			>
				{#each WAIT_DAYS as o (o.v)}
					<option value={String(o.v)}>{o.label}</option>
				{/each}
			</select>
		</label>
		{#if model.settings.waitDays > 0}
			<label class="row">
				<span class="text">
					<span data-testid="setting-wait-security-label">{TEXT.waitExceptSecurity}</span>
					<span class="hint" data-testid="setting-wait-security-hint">{TEXT.waitExceptSecurityShort}</span>
					{@render more("setting-wait-security", TEXT.waitExceptSecurityHint)}
				</span>
				<input
					type="checkbox"
					checked={model.settings.waitExceptSecurity}
					data-testid="setting-wait-security"
					onchange={(e) => set({ waitExceptSecurity: e.currentTarget.checked })}
				/>
			</label>
		{/if}
		<div class="row stack">
			<span class="text">
				<span id="token-label" data-testid="setting-token-label">{TEXT.githubToken}</span>
				<span class="hint" data-testid="setting-token-hint">{TEXT.githubTokenShort}</span>
				{@render more("setting-token", TEXT.githubTokenHint)}
			</span>
			{#if tokenHint}
				<span class="buttons">
					<span class="kept" data-testid="token-kept">{tokenKeptLine(tokenHint)}</span>
					<button type="button" class="btn small" data-testid="token-remove" onclick={() => setToken(null)}
						>{TEXT.removeToken}</button
					>
				</span>
			{:else}
				<form
					class="buttons"
					onsubmit={(e) => {
						e.preventDefault();
						if (tokenDraft.trim()) void setToken(tokenDraft);
					}}
				>
					<input
						class="token"
						type="password"
						autocomplete="off"
						spellcheck="false"
						aria-labelledby="token-label"
						placeholder={TEXT.githubTokenPlaceholder}
						data-testid="token-input"
						bind:value={tokenDraft}
					/>
					<button type="submit" class="btn small" data-testid="token-save">{TEXT.saveToken}</button>
				</form>
			{/if}
			{#if tokenProblem}<p class="help" role="status" data-testid="token-refused">
					{tokenProblem === "refused" ? TEXT.tokenGithubRefused : TEXT.tokenRefused}
				</p>{/if}
			{#if tokenHint && tokenFallback}<p class="help" role="status" data-testid="token-fallback">
					{tokenFallback === "gh" ? TEXT.tokenFallbackGh : TEXT.tokenFallbackNone}
				</p>{/if}
			{#if model.rate}<p class="help" data-testid="rate">{rateText(model.rate.remaining, model.rate.limit)}</p>{/if}
		</div>
		<label class="row">
			<span class="text">
				<span data-testid="setting-notes-reader-label">{READER.setting}</span>
				<span class="hint" data-testid="setting-notes-reader-hint">{READER.short}</span>
				{@render more("setting-notes-reader", READER.hint)}
			</span>
			<input
				type="checkbox"
				checked={model.settings.notesReader}
				data-testid="setting-notes-reader"
				onchange={(e) => set({ notesReader: e.currentTarget.checked })}
			/>
		</label>
		{#if model.settings.notesReader}
			<div class="row stack">
				<span class="text" id="reader-address-label" data-testid="notes-reader-address-label">{READER.address}</span>
				<span class="buttons">
					<input
						class="token"
						type="url"
						autocomplete="off"
						spellcheck="false"
						placeholder={READER.placeholder}
						aria-labelledby="reader-address-label"
						data-testid="notes-reader-address"
						value={readerAddress}
						oninput={(e) => (readerAddressDraft = e.currentTarget.value)}
						onchange={(e) => void setReaderAddress(e.currentTarget.value)}
					/>
					<button
						type="button"
						class="btn small"
						data-testid="notes-reader-test"
						disabled={readerAddress.trim() === ""}
						aria-disabled={readerTesting}
						onclick={() => !readerTesting && void testReader()}>{readerTesting ? READER.testing : READER.test}</button
					>
				</span>
				{#if readerStatus}<p class="help" role="status" data-testid="notes-reader-status">{readerStatus}</p>{/if}
				{#if reader?.where}<p class="help" data-testid="notes-reader-where">
						{reader.where === "computer"
							? READER.whereComputer
							: reader.where === "home"
								? READER.whereHome
								: readerOutside(reader.host)}
					</p>{/if}
			</div>
			<div class="row stack">
				<span class="text" id="reader-model-label" data-testid="notes-reader-model-label">{READER.model}</span>
				<input
					class="token"
					autocomplete="off"
					spellcheck="false"
					aria-labelledby="reader-model-label"
					data-testid="notes-reader-model"
					value={model.settings.notesReaderModel}
					onchange={(e) => void set({ notesReaderModel: e.currentTarget.value })}
				/>
				<!-- Every model Test found, one press each: a datalist offered only names matching what was already typed. -->
				{#if readerModels.length > 0}<span class="buttons picks" role="group" aria-labelledby="reader-model-label">
						{#each readerModels as m (m)}<button
								type="button"
								class="btn small mono"
								aria-pressed={model.settings.notesReaderModel === m}
								data-testid="notes-reader-pick"
								data-model={m}
								onclick={() => void set({ notesReaderModel: m })}>{m}</button
							>{/each}
					</span>{/if}
			</div>
			<div class="row stack">
				{#if reader?.keyKept}
					<span class="text">{READER.key}</span>
					<span class="buttons">
						<span class="kept" data-testid="notes-reader-key-kept">{READER.keyKept}</span>
						<button
							type="button"
							class="btn small"
							data-testid="notes-reader-key-remove"
							onclick={() => void setReaderKey(null)}>{READER.removeKey}</button
						>
					</span>
				{:else}
					<label class="sub">
						<input type="checkbox" data-testid="notes-reader-key-toggle" bind:checked={readerKeyOpen} />
						{READER.keyToggle}
					</label>
					{#if readerKeyOpen}
						<form
							class="buttons"
							onsubmit={(e) => {
								e.preventDefault();
								void setReaderKey(readerKeyDraft);
							}}
						>
							<input
								class="token"
								type="password"
								autocomplete="off"
								spellcheck="false"
								aria-label={READER.key}
								data-testid="notes-reader-key"
								bind:value={readerKeyDraft}
							/>
							<button type="submit" class="btn small" data-testid="notes-reader-key-save">{READER.saveKey}</button>
						</form>
					{/if}
				{/if}
				{#if readerKeyOpen && readerKeyRefused}<p class="help" role="status" data-testid="notes-reader-key-refused">
						{READER.keyRefused}
					</p>{/if}
			</div>
		{/if}
		{#if model.self.phase === "managed"}
		<div class="row"><span class="text" data-testid="setting-self-managed">{selfManaged(model.self.by)}</span></div>
		{:else if !model.inBrowser}
		<label class="row">
			<span class="text">
				<span data-testid="setting-self-auto-label">{SELF.auto}</span>
				<span class="hint" data-testid="setting-self-auto-help">{SELF.autoHelp}</span>
			</span>
			<input
				type="checkbox"
				checked={model.settings.selfAuto}
				data-testid="setting-self-auto"
				onchange={(e) => set({ selfAuto: e.currentTarget.checked })}
			/>
		</label>
		{/if}
	</div>
	<h2 class="group" data-testid="settings-group-notices">{TEXT.groupNotices}</h2>
	<div class="sheet">
		<label class="row">
			<span class="text">{TEXT.notify}</span>
			<input
				type="checkbox"
				checked={model.settings.notify}
				data-testid="setting-notify"
				onchange={(e) => set({ notify: e.currentTarget.checked })}
			/>
		</label>
		<div class="row stack">
			<span class="text">
				<span id="webhook-label" data-testid="setting-webhook-label">{TEXT.webhook}</span>
				<span class="hint" data-testid="setting-webhook-hint">{TEXT.webhookShort}</span>
				{@render more("setting-webhook", TEXT.webhookHint)}
			</span>
			{#if webhookMasked}
				<span class="buttons">
					<span class="kept" data-testid="webhook-kept">{webhookKeptLine(webhookMasked)}</span>
					<button type="button" class="btn small" data-testid="webhook-remove" onclick={() => setWebhook(null)}
						>{TEXT.removeWebhook}</button
					>
				</span>
			{:else}
				<form
					class="buttons"
					onsubmit={(e) => {
						e.preventDefault();
						if (webhookDraft.trim()) void setWebhook(webhookDraft);
					}}
				>
					<input
						class="token"
						type="text"
						inputmode="url"
						autocomplete="off"
						spellcheck="false"
						aria-labelledby="webhook-label"
						placeholder={TEXT.webhookPlaceholder}
						data-testid="webhook-input"
						bind:value={webhookDraft}
					/>
					<button type="submit" class="btn small" data-testid="webhook-save">{TEXT.saveWebhook}</button>
				</form>
			{/if}
			{#if webhookProblem}<p class="help" role="status" data-testid="webhook-refused">
					{webhookProblem === "plain" ? TEXT.webhookPlain : TEXT.webhookBadAddress}
				</p>{/if}
			{#if webhookMasked}
				<label class="sub">
					<input
						type="checkbox"
						checked={model.settings.webhookReady}
						data-testid="setting-webhook-ready"
						onchange={(e) => set({ webhookReady: e.currentTarget.checked })}
					/>
					<span data-testid="setting-webhook-ready-label">{TEXT.webhookReady}</span>
				</label>
				<label class="sub">
					<input
						type="checkbox"
						checked={model.settings.webhookRun}
						data-testid="setting-webhook-run"
						onchange={(e) => set({ webhookRun: e.currentTarget.checked })}
					/>
					<span data-testid="setting-webhook-run-label">{TEXT.webhookRun}</span>
				</label>
			{/if}
		</div>
	</div>
	<h2 class="group" data-testid="settings-group-safety">{TEXT.groupSafety}</h2>
	<div class="sheet">
		<label class="row">
			<span class="text">{TEXT.keepBackups}</span>
			<select
				value={String(model.settings.keepBackups)}
				data-testid="setting-keep"
				onchange={(e) => set({ keepBackups: Number(e.currentTarget.value) })}
			>
				{#each [1, 2, 3, 4, 5] as n (n)}
					<option value={String(n)}>{n}</option>
				{/each}
			</select>
		</label>
		<label class="row">
			<span class="text">
				<span data-testid="setting-watch-label">{TEXT.watchUpdates}</span>
				<span class="hint" data-testid="setting-watch-hint">{TEXT.watchUpdatesShort}</span>
				{@render more("setting-watch", TEXT.watchUpdatesHint)}
			</span>
			<input
				type="checkbox"
				checked={model.settings.watchUpdates}
				data-testid="setting-watch"
				onchange={(e) => set({ watchUpdates: e.currentTarget.checked })}
			/>
		</label>
		<div class="row stack">
			<span class="text">{TEXT.appList}</span>
			{#if model.inBrowser}
				<p class="help" data-testid="setup-note-browser">{BROWSER.setupElsewhere}</p>
			{:else}
			<span class="buttons">
				<button type="button" class="btn small" data-testid="open-manifest" onclick={() => model.send("open", { what: "manifest" })}
					>{TEXT.openManifest}</button
				>
				<button type="button" class="btn small" data-testid="export-setup" onclick={exportSetup}>{TEXT.exportSetup}</button>
				<button type="button" class="btn small" data-testid="import-setup" onclick={() => importSetup()}
					>{TEXT.importSetup}</button
				>
			</span>
			<p class="help" data-testid="setup-note" aria-live="polite">{note ?? TEXT.setupHelp}</p>
			{/if}
			{#if importAsk}
				<div class="confirm import-ask" role="group" aria-labelledby="import-ask" {@attach escapes(dropImport)}>
					{#if importAsk.apps.length > 0}
						<p id="import-ask" data-testid="import-ask">{IMPORT.ask}</p>
						<ul class="cmds">
							{#each importAsk.apps as a (a.key)}
								<li data-testid="import-app">
									<span class="app-name" data-testid="import-app-name">{a.name}</span>
									{#each a.commands as c, i (i)}<code class="mono" data-testid="import-command">{c}</code>{/each}
								</li>
							{/each}
						</ul>
						{#if importAsk.plain > 0}<p data-testid="import-plain">{importPlain(importAsk.plain)}</p>{/if}
					{/if}
					{#if importAsk.turnsOn.length > 0}
						<p id={importAsk.apps.length > 0 ? undefined : "import-ask"} data-testid="import-turns-on">{IMPORT.turnsOn}</p>
						<ul class="switches">
							{#each importAsk.turnsOn as k (k)}<li data-testid="import-switch">{switchName(k)}</li>{/each}
						</ul>
					{/if}
					{#if importAsk.turnsOff.length > 0}
						<p
							id={importAsk.apps.length > 0 || importAsk.turnsOn.length > 0 ? undefined : "import-ask"}
							data-testid="import-turns-off"
						>
							{IMPORT.turnsOff}
						</p>
						<ul class="switches">
							{#each importAsk.turnsOff as k (k)}<li data-testid="import-switch-off">{TEXT.waitUnmetered}</li>{/each}
						</ul>
					{/if}
					{#if importAsk.waitDays}
						<p
							id={importAsk.apps.length > 0 || importAsk.turnsOn.length > 0 || importAsk.turnsOff.length > 0
								? undefined
								: "import-ask"}
							data-testid="import-wait"
						>
							{IMPORT.waitShorter}
						</p>
						<ul class="switches">
							<li data-testid="import-wait-change">
								{waitLabel(importAsk.waitDays.from)} → {waitLabel(importAsk.waitDays.to)}
							</li>
						</ul>
					{/if}
					{#if importAsk.webhook}
						<p
							id={importAsk.apps.length > 0 ||
							importAsk.turnsOn.length > 0 ||
							importAsk.turnsOff.length > 0 ||
							importAsk.waitDays
								? undefined
								: "import-ask"}
							data-testid="import-webhook"
						>
							{IMPORT.webhook}
						</p>
						<ul class="switches">
							<li><code class="mono" data-testid="import-webhook-address">{importAsk.webhook}</code></li>
						</ul>
					{/if}
					<p data-testid="import-auto-off">{IMPORT.autoOff}</p>
					<div class="confirm-buttons">
						<button type="button" class="btn small primary" data-testid="import-confirm" onclick={() => importSetup(true)}
							>{IMPORT.yes}</button
						>
						<button
							type="button"
							class="btn small"
							data-testid="import-cancel"
							{@attach focusFirst}
							onclick={dropImport}>{IMPORT.no}</button
						>
					</div>
				</div>
			{/if}
		</div>
	</div>
	<h2 class="group" data-testid="settings-group-system">{TEXT.groupSystem}</h2>
	<div class="sheet">
		<label class="row">
			<span class="text">
				<span>{SYS.setting}</span>
				<span class="hint" data-testid="setting-system-help">{SYS.settingShort}</span>
				{@render more("setting-system", SYS.settingHelp)}
			</span>
			<input
				type="checkbox"
				checked={model.extras?.settings.system === "show"}
				disabled={model.extras === null || model.extras.system.phase === "installing"}
				data-testid="setting-system"
				onchange={(e) => model.setExtras({ system: e.currentTarget.checked ? "show" : "off" })}
			/>
		</label>
		{#if model.extras?.settings.system === "show"}
			{#if model.inBrowser}
				<p class="row help" data-testid="system-install-elsewhere">{BROWSER.systemInstallElsewhere}</p>
			{:else}
			<label class="row">
				<span class="text">
					<span>{SYS.installSetting}</span>
					<span class="hint" data-testid="setting-system-install-help">{SYS.installSettingShort}</span>
					{@render more("setting-system-install", SYS.installSettingHelp)}
				</span>
				<input
					type="checkbox"
					checked={model.extras.settings.systemInstall === true}
					disabled={model.extras.system.phase === "installing"}
					data-testid="setting-system-install"
					onchange={(e) => model.setExtras({ systemInstall: e.currentTarget.checked })}
				/>
			</label>
			{#if model.extras.settings.systemInstall && model.extras.system.snapshotSetup}
				<label class="row">
					<span class="text">
						<span>{SYS.snapshotSetting}</span>
						<span class="hint" data-testid="setting-system-snapshot-short">{SYS.snapshotShort}</span>
						{@render more(
							"setting-system-snapshot",
							model.extras.system.snapshotSetup.tool === "snapper" ? SYS.snapshotHintSnapper : SYS.snapshotHintTimeshift,
						)}
					</span>
					<input
						type="checkbox"
						checked={model.extras.settings.snapshotBeforeSystem === true}
						disabled={model.extras.system.phase === "installing"}
						data-testid="setting-system-snapshot"
						onchange={(e) => model.setExtras({ snapshotBeforeSystem: e.currentTarget.checked })}
					/>
				</label>
			{/if}
			{/if}
		{/if}
		<label class="row">
			<span class="text">
				<span>{CLEAN.setting}</span>
				<span class="hint" data-testid="setting-cleanup-help">{CLEAN.settingHelp}</span>
			</span>
			<input
				type="checkbox"
				checked={model.extras?.settings.cleanup === true}
				disabled={model.extras === null}
				data-testid="setting-cleanup"
				onchange={(e) => model.setExtras({ cleanup: e.currentTarget.checked })}
			/>
		</label>
		{#if model.extras?.settings.cleanup}
			<label class="row">
				<span class="text">
					<span>{CLEAN.devSetting}</span>
					<span class="hint" data-testid="setting-cleanup-dev-help">{CLEAN.devSettingHelp}</span>
				</span>
				<input
					type="checkbox"
					checked={model.extras.settings.devCaches === true}
					data-testid="setting-cleanup-dev"
					onchange={(e) => model.setExtras({ devCaches: e.currentTarget.checked })}
				/>
			</label>
		{/if}
	</div>
	<h2 class="group" data-testid="settings-group-browser">{BROWSER.group}</h2>
	<div class="sheet">
		{#if model.inBrowser}
			<p class="row help" data-testid="browser-elsewhere">{BROWSER.elsewhere}</p>
		{:else}
			<label class="row">
				<span class="text">
					<span data-testid="setting-browser-label">{BROWSER.setting}</span>
					<span class="hint" data-testid="setting-browser-hint">{BROWSER.short}</span>
					{@render more("setting-browser", BROWSER.hint)}
				</span>
				<input
					type="checkbox"
					checked={access?.on === true}
					data-testid="setting-browser"
					onchange={(e) => setAccess({ on: e.currentTarget.checked })}
				/>
			</label>
			{#if access?.on}
				<div class="row stack">
					<span class="text" id="browser-listen-label" data-testid="browser-listen-label">{BROWSER.listen}</span>
					<div class="seg" role="radiogroup" aria-labelledby="browser-listen-label" data-testid="setting-browser-listen">
						{#each [{ v: "local", t: BROWSER.local }, { v: "network", t: BROWSER.network }] as const as l (l.v)}
							<button
								type="button"
								role="radio"
								onkeydown={onseg}
								aria-checked={access.listen === l.v}
								tabindex={access.listen === l.v ? 0 : -1}
								data-testid="setting-browser-listen-{l.v}"
								onclick={() => setAccess({ listen: l.v })}>{l.t}</button
							>
						{/each}
					</div>
					{#if access.listen === "network"}
						<p class="help" role="status" data-testid="browser-network-warn">{BROWSER.networkWarn}</p>
					{/if}
				</div>
				<label class="row">
					<span class="text" data-testid="setting-browser-port-label">{BROWSER.port}</span>
					<input
						class="token port"
						type="number"
						inputmode="numeric"
						min="1024"
						max="65535"
						value={access.port}
						data-testid="setting-browser-port"
						onchange={(e) => setAccess({ port: Number(e.currentTarget.value) })}
					/>
				</label>
				{#if accessProblem === "port"}<p class="help" role="status" data-testid="browser-port-problem">
						{BROWSER.portProblem}
					</p>{/if}
				{#if access.status === "starting"}<p class="help" role="status" data-testid="browser-status-starting">
						{BROWSER.starting}
					</p>{/if}
				{#if access.status === "taken" || access.status === "failed"}
					<div class="row stack">
						<p class="problem" role="status" data-testid="browser-status-{access.status}">
							{access.status === "taken" ? browserPortTaken(access.port) : browserFailed(access.detail ?? "")}
						</p>
						<button type="button" class="btn small" data-testid="browser-try-again" onclick={() => setAccess({})}
							>{BROWSER.tryAgain}</button
						>
					</div>
				{/if}
				<div class="row stack">
					<span class="text" id="browser-address-label" data-testid="setting-browser-address-label"
						>{BROWSER.address}</span
					>
					<input
						class="token"
						type="text"
						inputmode="url"
						autocomplete="off"
						spellcheck="false"
						placeholder={ADDRESS_EXAMPLE}
						aria-labelledby="browser-address-label"
						value={addressDraft ?? access.address ?? ""}
						data-testid="setting-browser-address"
						oninput={(e) => (addressDraft = e.currentTarget.value)}
						onchange={(e) => setAccess({ address: e.currentTarget.value.trim() })}
					/>
					<p class="help" data-testid="browser-address-help">{BROWSER.addressShort}</p>
					{@render more("browser-address", BROWSER.addressHelp)}
					{#if accessProblem === "address"}<p class="help" role="status" data-testid="browser-address-problem">
							{BROWSER.addressProblem}
						</p>{/if}
				</div>
				{#if access.link}
					<div class="row stack">
						<span class="text" data-testid="browser-link-label">{BROWSER.link}</span>
						<span class="mono link" data-testid="browser-link">{masked(access.link)}</span>
						<span class="buttons">
							<button type="button" class="btn small" data-testid="browser-link-copy" onclick={copyLink}
								>{BROWSER.copyLink}</button
							>
							{#if linkCopied}<span class="kept" role="status" data-testid="browser-link-copied">{TEXT.copied}</span>{/if}
							<button type="button" class="btn small" data-testid="browser-link-new" onclick={newLink}
								>{BROWSER.newLink}</button
							>
							<button
								type="button"
								class="btn small quiet"
								aria-expanded={showQr}
								data-testid="browser-link-qr-show"
								onclick={toggleQr}>{showQr ? BROWSER.hideQr : BROWSER.showQr}</button
							>
						</span>
						{#if qr}
							<div class="qr-line">
							<svg
								class="qr"
								viewBox="-4 -4 {qr.size + 8} {qr.size + 8}"
								role="img"
								aria-label={BROWSER.qrLabel}
								data-testid="browser-link-qr"
								shape-rendering="crispEdges"><rect x="-4" y="-4" width={qr.size + 8} height={qr.size + 8} fill="#fff" /><path
									d={qr.path}
									fill="#000"
								/></svg
							>
							</div>
							<p class="help" data-testid="browser-link-qr-hint">{BROWSER.qrHint}</p>
						{/if}
						{#if newLinkFailed}<p class="problem" role="status" data-testid="browser-link-new-failed">
								{BROWSER.newLinkFailed}
							</p>{/if}
						<p class="help" data-testid="browser-link-new-help">{BROWSER.newLinkHelp}</p>
						<p class="help" data-testid="browser-browsers">{browsersNow(access.browsers)}</p>
					</div>
				{/if}
			{/if}
		{/if}
	</div>
	{#if !model.inBrowser}
	<h2 class="group" data-testid="settings-group-window">{WIN.group}</h2>
	<div class="sheet">
		<div class="row">
			<span class="text">
				<span id="frame-label">{WIN.frame}</span>
				<span class="hint" data-testid="frame-help">{WIN.frameHelp}</span>
			</span>
			<div class="seg" role="radiogroup" aria-labelledby="frame-label" data-testid="setting-frame">
				{#each frames as f (f.v)}
					<button
						type="button"
						role="radio"
						onkeydown={onseg}
						aria-checked={model.settings.frame === f.v}
						tabindex={model.settings.frame === f.v ? 0 : -1}
						data-testid="setting-frame-{f.v}"
						onclick={() => set({ frame: f.v })}>{f.t}</button
					>
				{/each}
			</div>
		</div>
		{#if model.settings.frame === "own"}
			<div class="row">
				<span class="text" id="buttons-label">{WIN.buttons}</span>
				<div class="seg" role="radiogroup" aria-labelledby="buttons-label" data-testid="setting-buttons">
					{#each sides as b (b.v)}
						<button
							type="button"
							role="radio"
						onkeydown={onseg}
							aria-checked={model.settings.buttons === b.v}
						tabindex={model.settings.buttons === b.v ? 0 : -1}
							data-testid="setting-buttons-{b.v}"
							onclick={() => set({ buttons: b.v })}>{b.t}</button
						>
					{/each}
				</div>
			</div>
			<div class="row">
				<span class="text">
					<span id="corners-label">{WIN.corners}</span>
					<span class="hint" data-testid="corners-help">{WIN.cornersHelp}</span>
				</span>
				<div class="seg" role="radiogroup" aria-labelledby="corners-label" data-testid="setting-corners">
					{#each cornerChoices as c (c.v)}
						<button
							type="button"
							role="radio"
						onkeydown={onseg}
							aria-checked={model.settings.corners === c.v}
						tabindex={model.settings.corners === c.v ? 0 : -1}
							data-testid="setting-corners-{c.v}"
							onclick={() => set({ corners: c.v })}>{c.t}</button
						>
					{/each}
				</div>
			</div>
		{/if}
		<label class="row">
			<span class="text">
				<span data-testid="setting-acceleration-label">{WIN.acceleration}</span>
				<span class="hint" data-testid="setting-acceleration-hint">{WIN.accelerationHint}</span>
				{#if model.chrome && model.chrome.gpuAtStart !== model.settings.hardwareAcceleration}
					<span class="hint" role="status" data-testid="setting-acceleration-restart">{WIN.accelerationRestart}</span>
				{/if}
			</span>
			<input
				type="checkbox"
				checked={model.settings.hardwareAcceleration}
				data-testid="setting-acceleration"
				onchange={(e) => set({ hardwareAcceleration: e.currentTarget.checked })}
			/>
		</label>
	</div>
	{/if}
	<h2 class="group" data-testid="settings-group-about">{WIN.about}</h2>
	<div class="sheet about" data-testid="about">
		<!-- The horizontal lockup for the dark ground carries the mark and the word. Trusted constant markup. -->
		<span class="lockup" role="img" aria-label={WIN.word}>{@html lockup}</span>
		<p class="about-version" data-testid="version">{versionText(model.version)}</p>
		<p class="about-line">{WIN.tagline}</p>
		<div class="about-links">
			{#each ABOUT_LINKS as link (link.what)}
				<button
					type="button"
					class="btn small"
					data-testid="about-{link.what}"
					onclick={() => model.send("open", { what: link.what })}
				>
					{link.label}
					<svg class="ext" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"
						><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5v3.5a.5.5 0 0 1-.5.5h-8a.5.5 0 0 1-.5-.5v-8a.5.5 0 0 1 .5-.5H7" /></svg
					>
				</button>
			{/each}
		</div>
		<div class="uninstall">
			{#if model.self.phase === "managed"}
				<p class="help" data-testid="uninstall-managed">{uninstallManaged(model.self.by)}</p>
			{:else if model.inBrowser}
				<p class="help" data-testid="uninstall-elsewhere">{BROWSER.uninstallElsewhere}</p>
			{:else if closing}
				<p role="status" data-testid="uninstall-closing">{UNINSTALL.closing}</p>
			{:else if askingUninstall}
				<div class="confirm" role="group" aria-labelledby="uninstall-ask" {@attach escapes(keepUpkeep)}>
					<p id="uninstall-ask" data-testid="uninstall-ask">{UNINSTALL.ask}</p>
					<label class="purge">
						<input type="checkbox" bind:checked={purge} data-testid="uninstall-purge" />
						<span data-testid="uninstall-purge-label">{UNINSTALL.purge}</span>
					</label>
					<div class="confirm-buttons">
						<button type="button" class="btn small danger" data-testid="uninstall-confirm" onclick={uninstall}
							>{UNINSTALL.yes}</button
						>
						<button type="button" class="btn small" data-testid="uninstall-cancel" onclick={keepUpkeep}
							>{UNINSTALL.keep}</button
						>
					</div>
					{#if uninstallSaid}<p class="problem" role="alert" data-testid="uninstall-problem">{say(uninstallSaid)}</p>{/if}
				</div>
			{:else}
				<button type="button" class="btn small quiet-danger" data-testid="uninstall" onclick={askUninstall}>{UNINSTALL.button}</button>
			{/if}
		</div>
	</div>
</div>

<style>
	.settings {
		height: 100%;
		overflow: auto;
		padding: var(--s6) var(--s5);
	}
	.sheet {
		max-width: 560px;
		margin: 0 auto;
		border: 1px solid var(--line-soft);
		border-radius: 10px;
		background: var(--surface);
		overflow: hidden;
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--s4);
		min-height: 52px;
		padding: 0 var(--s4);
		border-bottom: 1px solid var(--line-soft);
		cursor: pointer;
	}
	div.row {
		cursor: default;
	}
	.row:last-child {
		border-bottom: 0;
	}
	.text {
		display: grid;
		gap: 2px;
		padding-block: var(--s2);
		font-size: var(--fs-14);
		color: var(--text);
	}
	.hint {
		font-size: var(--fs-12);
		color: var(--text-2);
	}
	/* More: the same small disclosure as Add app's "Why?", its full account a hint below it. */
	.more > summary {
		width: fit-content;
		font-size: var(--fs-12);
		color: var(--text-2);
		cursor: pointer;
	}
	.more > summary:hover {
		color: var(--text);
	}
	.more > .hint {
		display: block;
		margin-top: var(--s1);
		max-width: 62ch;
	}
	/* The drawn box and caret come from app.css; Settings sets only its height and type size. */
	select {
		height: 30px;
		font-size: var(--fs-13);
	}
	.group {
		max-width: 560px;
		margin: var(--s6) auto var(--s2);
		padding: 0 var(--s1);
		font-size: var(--fs-13);
		font-weight: 640;
		color: var(--text);
	}
	/* The first heading sits at the top of the view, whose own padding is the gap. */
	.group:first-child {
		margin-top: 0;
	}
	/* A row with a field or buttons under its title: the title sits where a one-line row's would, at the text's own
	   top padding, and the row closes with the sheet's bottom space. */
	.stack {
		flex-wrap: wrap;
		padding: 0 var(--s4) var(--s3);
		row-gap: var(--s2);
	}
	.buttons {
		display: inline-flex;
		gap: var(--s2);
	}
	/* A field under a stacked row's title fills the row, its button at the end: an address or a token is long, and a
	   short box cut the placeholder off. The field grows from zero so the button never leaves the row. */
	.stack > .buttons:has(> input),
	.stack > input.token {
		flex: 1 0 100%;
	}
	.stack > .buttons > input {
		flex: 1;
		width: 0;
	}
	/* Under the field, wrapping: a model's full name can be long. */
	.picks {
		flex-basis: 100%;
		flex-wrap: wrap;
	}
	.picks .btn {
		overflow-wrap: anywhere;
		text-align: start;
	}
	.picks [aria-pressed="true"] {
		border-color: var(--leaf);
		color: var(--text);
	}
	.kept {
		align-self: center;
		font-size: var(--fs-12);
		color: var(--text-2);
	}
	.token {
		height: 30px;
		min-width: 0;
		width: 16em;
		padding: 0 var(--s2);
		border-radius: var(--radius);
		border: 1px solid var(--line);
		background: var(--ground);
		color: var(--text);
		font-family: var(--mono);
		font-size: var(--fs-12);
	}
	/* A choice under a stacked row, each on its own line below the field. */
	.port {
		width: 8em;
	}
	.qr-line {
		flex-basis: 100%;
	}
	/* Black on white whatever the theme: a camera reads a QR code by its contrast. */
	.qr {
		display: block;
		width: 200px;
		height: 200px;
		border-radius: var(--radius-sm);
	}
	.link {
		font-size: var(--fs-12);
		overflow-wrap: anywhere;
		color: var(--text-2);
	}
	.sub {
		flex-basis: 100%;
		display: flex;
		align-items: center;
		gap: var(--s2);
		font-size: var(--fs-13);
		color: var(--text);
		cursor: pointer;
	}
	.help {
		flex-basis: 100%;
		margin: 0;
		font-size: var(--fs-12);
		color: var(--text-3);
	}
	/* Beside a title with its hint the group keeps its width: a choice never breaks over two lines. */
	.seg {
		flex: none;
		white-space: nowrap;
		display: inline-flex;
		padding: 3px;
		gap: 2px;
		border-radius: 8px;
		background: var(--ground);
		border: 1px solid var(--line-soft);
	}
	.seg button {
		height: 26px;
		padding: 0 var(--s3);
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--text-2);
		font-size: var(--fs-12);
		font-weight: 560;
		cursor: pointer;
	}
	.seg button:hover {
		color: var(--text);
	}
	.seg button[aria-checked="true"] {
		background: var(--shell-hi);
		color: var(--text);
	}
	.about {
		display: grid;
		justify-items: start;
		gap: var(--s1);
		padding: var(--s4);
	}
	/* The lockup's file keeps 48 units of air around a 256-unit drawing: 40 px tall gives the drawing about 28 px. */
	.lockup :global(svg) {
		display: block;
		height: 40px;
		width: auto;
		margin: -6px 0 -6px -7px;
	}
	.about p {
		margin: 0;
	}
	.about-version {
		font-size: var(--fs-12);
		color: var(--text-3);
		font-variant-numeric: tabular-nums;
	}
	.about-line {
		margin-top: var(--s1) !important;
		color: var(--text-2);
	}
	.ext {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.5;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.about-links {
		display: flex;
		flex-wrap: wrap;
		gap: var(--s2);
		margin-top: var(--s3);
	}
	.uninstall {
		justify-self: stretch;
		margin-top: var(--s4);
		padding-top: var(--s3);
		border-top: 1px solid var(--line-soft);
		font-size: var(--fs-12);
	}
	.confirm {
		display: grid;
		gap: var(--s2);
		padding: var(--s3);
		border: 1px solid var(--line);
		border-radius: var(--radius);
	}
	.confirm p {
		margin: 0;
		color: var(--text);
	}
	.purge {
		display: flex;
		gap: var(--s2);
		align-items: center;
		color: var(--text-2);
	}
	.confirm-buttons {
		display: flex;
		gap: var(--s2);
	}
	.import-ask {
		flex-basis: 100%;
		font-size: var(--fs-13);
	}
	.cmds {
		display: grid;
		gap: var(--s2);
		max-height: 40vh;
		overflow-y: auto;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.cmds li {
		display: grid;
		gap: 2px;
	}
	.switches {
		margin: 0;
		padding-left: var(--s4);
	}
	.app-name {
		font-weight: 560;
		color: var(--text);
	}
	.cmds code {
		display: block;
		overflow-wrap: anywhere;
		font-size: var(--fs-12);
		color: var(--text);
	}
	.danger {
		border-color: var(--fail);
		color: var(--fail);
	}
	/* Uninstall Upkeep: outlined like the other buttons, its words in the fail colour, as Remove from Upkeep is. */
	.quiet-danger {
		color: var(--fail);
	}
	.problem {
		color: var(--fail);
	}
	/* Narrow (a phone's browser): a switch stays beside its words; a choice, a field or a set of buttons goes under
	   its label at full width. Every control is a 44 px target. A window dragged under 760 px gets it too (app.css). */
	@media (max-width: 47.4375rem) {
		/* More is a control: a 44 px line to tap, its caret and word still at the hint's size. */
		.more > summary {
			line-height: 44px;
		}
		.settings {
			padding: var(--s5) var(--s4);
		}
		.row {
			flex-wrap: wrap;
			row-gap: var(--s2);
			padding-block: var(--s2);
		}
		.row > .text {
			flex: 1 1 0;
			min-width: 0;
		}
		.row > select,
		.row > :global(.pick),
		.row > input:not([type="checkbox"]),
		.row > .buttons:has(> input) {
			flex: 1 0 100%;
		}
		/* A field with its button beside it in a one-line row takes the width the button leaves, from zero. */
		.row > .buttons > input {
			flex: 1;
			width: 0;
		}
		.seg button {
			height: 44px;
		}
	}
</style>
