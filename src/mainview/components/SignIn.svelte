<script lang="ts">
	import { LOCKUP_SVG } from "../lib/brand";
	import { SIGNIN, WIN } from "../lib/copy";
	import { SIGNIN_KEY } from "../../shared/browser";
	import { focusOptions } from "../lib/input";
	import { helloHeaders } from '../lib/signin';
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
</style>
