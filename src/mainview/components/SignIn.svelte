<script lang="ts">
	import { LOCKUP_SVG } from "../lib/brand";
	import { SIGNIN, WIN } from "../lib/copy";
	import { SIGNIN_KEY } from "../../shared/browser";
	import { focusOptions } from "../lib/input";
	import { helloHeaders, pastedLink } from '../lib/signin';
	import type { Attachment } from "svelte/attachments";
import type { SigninReason } from '../lib/signin';

	let { reason }: { reason: SigninReason } = $props();

	/**
	 * The page replaces the whole window when the connection drops, so focus goes to its heading, which a screen reader
	 * then reads with the sentence under it; without this the swap is silent and focus is lost with the old page.
	 */
	const takeFocus: Attachment<HTMLElement> = (heading) => {
		heading.focus(focusOptions());
	};

	const lockup = LOCKUP_SVG.replace("<svg ", '<svg aria-hidden="true" focusable="false" ');

	const title = $derived(
		{
			"no-link": SIGNIN.title,
			"wrong-link": SIGNIN.wrongLinkTitle,
			wait: SIGNIN.waitTitle,
			"signed-out": SIGNIN.signedOutTitle,
			"unknown-address": SIGNIN.unknownAddressTitle,
			lost: SIGNIN.lostTitle,
		}[reason],
	);

	const text = $derived(
		{
			"no-link": SIGNIN.noLink,
			"wrong-link": SIGNIN.wrongLink,
			wait: SIGNIN.wait,
			"signed-out": SIGNIN.signedOut,
			"unknown-address": SIGNIN.unknownAddress,
			lost: SIGNIN.lost,
		}[reason],
	);

	/** The pages a new link fixes; the others wait on time, the PC or an address set up in Settings. */
	const pasting = $derived(reason === "no-link" || reason === "wrong-link" || reason === "signed-out");
	let pasted = $state("");
	let refusedPaste = $state(false);

	/** Opens the pasted link if it is a sign-in link to this same Upkeep; anything else stays here with a plain reason. */
	function openPasted(e: SubmitEvent) {
		e.preventDefault();
		const target = pastedLink(pasted, location.origin);
		refusedPaste = target === null;

		if (target) {
			location.assign(target);
		}
	}

	// Not answering: ask again every 3 s, and open Upkeep once it answers with this browser signed in.
	$effect(() => {
		if (reason !== "lost") {
			return;
		}

		const timer = setInterval(() => {
			let value: string | null;

			try {
				value = localStorage.getItem(SIGNIN_KEY);
			} catch {
				value = null;
			}

			void fetch("/hello", { cache: "no-store", headers: helloHeaders(value, location.origin) })
				.then((r) => r.json())
				.then((h: { signedIn?: boolean }) => h.signedIn === true && location.reload())
				.catch(() => {});
		}, 3000);

		return () => clearInterval(timer);
	});
</script>

<main class="signin" data-testid="signin" data-reason={reason}>
	<!-- The horizontal lockup for the dark ground carries the mark and the word. Trusted constant markup. -->
	<span class="lockup" role="img" aria-label={WIN.word}>{@html lockup}</span>
	<h1 data-testid="signin-title" tabindex="-1" aria-describedby="signin-text" {@attach takeFocus}>
		{title}
	</h1>
	<p id="signin-text" data-testid="signin-{reason}">{text}</p>
	<!-- The only page with something to do here: the others need the PC. -->
	{#if reason === "lost"}<div>
			<button type="button" class="btn primary" data-testid="signin-try" onclick={() => location.reload()}>{SIGNIN.tryNow}</button>
		</div>{/if}
	{#if pasting}
		<form class="paste" novalidate onsubmit={openPasted}>
			<label for="signin-paste" data-testid="signin-paste-label">{SIGNIN.pasteLabel}</label>
			<span class="field">
				<input
					id="signin-paste"
					type="url"
					inputmode="url"
					autocomplete="off"
					autocapitalize="off"
					spellcheck="false"
					aria-describedby={refusedPaste ? "signin-paste-refused" : undefined}
					data-testid="signin-paste"
					bind:value={pasted}
					oninput={() => (refusedPaste = false)}
				/>
				<button type="submit" class="btn primary" data-testid="signin-open" disabled={pasted.trim() === ""}>{SIGNIN.open}</button>
			</span>
			{#if refusedPaste}<p class="refused" id="signin-paste-refused" role="alert" data-testid="signin-paste-refused">
					{SIGNIN.pasteRefused}
				</p>{/if}
		</form>
	{/if}
</main>

<style>
	.signin {
		max-width: 34rem;
		margin: 12vh auto 0;
		padding: 0 var(--s6);
		display: grid;
		gap: var(--s4);
		color: var(--text);
		font-family: var(--sans);
	}
	.lockup :global(svg) {
		display: block;
		height: 40px;
		width: auto;
		margin: -6px 0 -6px -7px;
	}
	h1 {
		font-size: var(--fs-19);
		margin: 0;
	}
	p {
		margin: 0;
		font-size: var(--fs-14);
		color: var(--text-2);
		line-height: 1.5;
	}
	.paste {
		display: grid;
		gap: var(--s2);
		margin-top: var(--s2);
	}
	label {
		font-size: var(--fs-13);
		font-weight: 560;
	}
	/* The field takes the width the button leaves, from zero so the button never leaves the line. */
	.field {
		display: flex;
		gap: var(--s2);
	}
	input {
		flex: 1;
		width: 0;
		min-height: 44px;
		padding: 0 var(--s3);
		border: 1px solid var(--line);
		border-radius: var(--radius);
		background: var(--ground);
		color: var(--text);
		font-family: var(--mono);
		font-size: var(--fs-13);
	}
	.field .btn {
		min-height: 44px;
	}
	/* The warning text tone Cleanup's notes use: rust, lightened to read at body size. */
	.refused {
		color: oklch(0.84 0.08 48);
		font-size: var(--fs-13);
	}
</style>
