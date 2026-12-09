import { mkdirSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname } from "node:path";
import { MESSAGES } from "../shared/messages";
import type { DownloadCheck } from "../shared/types";
import { GITHUB_API } from "./github";
import type { Asset, FetchLike } from "./github";

export type DownloadOpts = {
	fetch: FetchLike;
	onProgress?: (received: number, total: number | null) => void;
	signal?: AbortSignal;
	/** No bytes for this long aborts the download. Default 60 s. */
	stallMs?: number;
	/** Wait before the one retry after a network error. Default 2 s. */
	retryMs?: number;
	/**
	 * The asset's GitHub API address and the person's gh token, tried when the public link answers 404: a private
	 * repo's file is 404 there without a browser's sign-in, and the API serves it to the token instead.
	 */
	signedIn?: { url: string; token: string };
	/** Also hash with SHA-512, for an asset whose checksum file gives a sha512 (electron-builder's yml). */
	sha512?: boolean;
};

/** sha512 is there for a download Upkeep hashed itself; a result read back from elsewhere may lack it. */
export type DownloadResult = { bytes: number; sha256: string; sha512?: string };

/** Marks a download that went quiet, so download() does not retry it as a network error. */
class StalledError extends Error {}

/** A download the server answered with an error status; download() reads the status to try the signed-in way. */
class HttpError extends Error {
	/** Keeps the status beside the message the person reads. */
	constructor(readonly status: number) {
		super(MESSAGES.downloadHttpFailed(status));
	}
}

/** One try at the download. Sets started.any once the server answers, which tells the caller not to retry. */
async function attempt(
	url: string,
	file: string,
	opts: DownloadOpts,
	started: { any: boolean },
	headers?: Record<string, string>,
): Promise<DownloadResult> {
	// A signal aborted before this try never fires its abort event: the try must not start at all.
	opts.signal?.throwIfAborted();
	const stallMs = opts.stallMs ?? 60_000;
	const ctl = new AbortController();
	const onOuterAbort = () => ctl.abort();
	opts.signal?.addEventListener("abort", onOuterAbort);
	let stalled = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const arm = () => {
		if (timer) {
			clearTimeout(timer);
		}

		timer = setTimeout(() => {
			stalled = true;
			ctl.abort();
		}, stallMs);
	};

	arm();
	const fh = await open(file, "w");

	try {
		const res = await opts.fetch(url, { signal: ctl.signal, redirect: "follow", headers });
		// An answer of any status is not a network error, so it is not retried.
		started.any = true;

		// A redirect from https to plain http would let anyone on the way swap the file.
		if (url.startsWith("https://") && res.redirected && !res.url.startsWith("https://")) {
			throw new Error(MESSAGES.downloadLeftHttps());
		}

		if (!res.ok || !res.body) {
			throw new HttpError(res.status);
		}

		const length = Number(res.headers.get("content-length"));
		const total = length > 0 ? length : null;
		const hasher = new Bun.CryptoHasher("sha256");
		// Only when asked: a second hash of every byte costs real time on a multi-GB file.
		const hasher512 = opts.sha512 ? new Bun.CryptoHasher("sha512") : null;
		let bytes = 0;
		opts.onProgress?.(0, total);
		const reader = res.body.getReader();

		for (;;) {
			// oxlint-disable-next-line no-await-in-loop -- a stream is read one chunk at a time
			const { done, value: chunk } = await reader.read();

			if (done) {
				break;
			}

			arm();
			hasher.update(chunk);
			hasher512?.update(chunk);

			// Awaited: a full disk must fail the download, not leave a short file behind a good hash.
			for (let off = 0; off < chunk.byteLength;) {
				// oxlint-disable-next-line no-await-in-loop -- a short write is finished before the next chunk
				off += (await fh.write(chunk, off)).bytesWritten;
			}

			bytes += chunk.byteLength;
			opts.onProgress?.(bytes, total);
		}

		await fh.sync();
		const sha256 = hasher.digest("hex");

		return hasher512 ? { bytes, sha256, sha512: hasher512.digest("hex") } : { bytes, sha256 };
	} catch (error) {
		if (stalled) {
			throw new StalledError(MESSAGES.downloadStalled());
		}

		throw error;
	} finally {
		await fh.close();

		if (timer) {
			clearTimeout(timer);
		}

		opts.signal?.removeEventListener("abort", onOuterAbort);
	}
}

/** One address with its retry: a network error before the server answers is tried once more, unless cancelled. */
async function fetchTo(
	url: string,
	file: string,
	opts: DownloadOpts,
	headers?: Record<string, string>,
): Promise<DownloadResult> {
	const started = { any: false };

	try {
		return await attempt(url, file, opts, started, headers);
	} catch (error) {
		if (error instanceof StalledError || started.any || opts.signal?.aborted) {
			throw error;
		}

		// A cancel ends the wait at once, so a Stop is never held up by it.
		await new Promise<void>((r) => {
			const wait = setTimeout(r, opts.retryMs ?? 2000);
			opts.signal?.addEventListener(
				"abort",
				() => {
					clearTimeout(wait);
					r();
				},
				{ once: true },
			);
		});
		// A cancel during the wait never reaches the second attempt: its listener would be added after the abort fired.
		opts.signal?.throwIfAborted();

		return attempt(url, file, opts, started, headers);
	}
}

/**
 * Streams url to file, hashing as it writes. A network error before the first byte is retried once. A 404 with
 * opts.signedIn is asked again at the API with the token, with the same retry; the token goes only to api.github.com,
 * never to url, and a cancel before the 404 lands stops it there.
 */
export async function download(url: string, file: string, opts: DownloadOpts): Promise<DownloadResult> {
	mkdirSync(dirname(file), { recursive: true });

	try {
		return await fetchTo(url, file, opts);
	} catch (error) {
		const signed = opts.signedIn;
		const isPrivate = error instanceof HttpError && error.status === 404 && signed?.url.startsWith(`${GITHUB_API}/`);

		if (!isPrivate || !signed || opts.signal?.aborted) {
			throw error;
		}

		return fetchTo(signed.url, file, opts, {
			Accept: "application/octet-stream",
			Authorization: `Bearer ${signed.token}`,
		});
	}
}

/** The signed-in way to an asset for download(), when it has a GitHub API address and the person has a gh token. */
export function signedIn(asset: Asset, token: string | null): DownloadOpts["signedIn"] {
	return asset.api && token ? { url: asset.api, token } : undefined;
}

/** Below this, a download whose size nobody listed is an error page or a cut, not a release. */
export const MIN_UNLISTED_BYTES = 1024 * 1024;

/** The size and SHA-256 of the file on disk now, with its SHA-512 when asked, read in one pass without holding it in memory. */
export async function hashFile(file: string, sha512: boolean): Promise<DownloadResult> {
	const hasher = new Bun.CryptoHasher("sha256");
	const hasher512 = sha512 ? new Bun.CryptoHasher("sha512") : null;
	let bytes = 0;
	const reader = Bun.file(file).stream().getReader();

	for (;;) {
		// oxlint-disable-next-line no-await-in-loop -- a stream is read one chunk at a time
		const { done, value } = await reader.read();

		if (done) {
			break;
		}

		hasher.update(value);
		hasher512?.update(value);
		bytes += value.byteLength;
	}

	const sha256 = hasher.digest("hex");

	return hasher512 ? { bytes, sha256, sha512: hasher512.digest("hex") } : { bytes, sha256 };
}

/** Whether a download of asset must also be hashed with SHA-512: only when its checksum file gives a sha512. */
export function needsSha512(asset: Pick<Asset, "sum">): boolean {
	return asset.sum?.algo === "sha512";
}

/**
 * Throws when the file is not the asset the release describes, and otherwise says how it was checked. The forge's
 * digest wins over the release's checksum file; an asset with neither is checked by size only, and one with no listed
 * size (size 0) only by the floor, which counts as not checked; a truncated download above the floor is caught by
 * the verify probe and its restore point. A file its checksum file or its digest (a json: feed's sha256hash) vouches
 * for skips the floor, since its hash proves it whole. A sha512 sum with no sha512 in result fails, never passes unchecked.
 */
export function verifyAsset(result: DownloadResult, asset: Pick<Asset, "size" | "digest" | "sum">): DownloadCheck {
	if (asset.size > 0 && result.bytes !== asset.size) {
		throw new Error(MESSAGES.downloadSizeMismatch(result.bytes, asset.size));
	}

	if (asset.size === 0 && !asset.sum && !asset.digest && result.bytes < MIN_UNLISTED_BYTES) {
		throw new Error(MESSAGES.downloadTooSmall(result.bytes));
	}

	if (asset.digest) {
		const want = asset.digest.replace(/^sha256:/, "").toLowerCase();

		if (want !== result.sha256) {
			throw new Error(MESSAGES.checksumMismatch());
		}

		return "digest";
	}

	if (asset.sum) {
		const got = asset.sum.algo === "sha512" ? result.sha512 : result.sha256;

		if (got !== asset.sum.hex) {
			throw new Error(MESSAGES.checksumFileMismatch(asset.sum.file));
		}

		return "sums";
	}

	return asset.size > 0 ? "size" : "none";
}

/**
 * The length the server states for url when asked with HEAD, following redirects, or undefined when it states none,
 * answers with an error or takes over 10 s. For showing only: a download is never held to it, since a compressed
 * answer states its compressed length.
 */
export async function statedSize(url: string, fetch: FetchLike): Promise<number | undefined> {
	try {
		const res = await fetch(url, {
			method: "HEAD",
			redirect: "follow",
			// The file's own length: a server that compresses on the fly would otherwise state the compressed one.
			headers: { "accept-encoding": "identity" },
			signal: AbortSignal.timeout(10_000),
		});

		const n = Number(res.headers.get("content-length"));

		return res.ok && n > 0 ? n : undefined;
	} catch {
		return undefined;
	}
}
