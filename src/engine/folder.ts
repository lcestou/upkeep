import {
	accessSync,
	constants,
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { cp } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { MESSAGES } from "../shared/messages";
import { dropTree, mountUnder } from "./drop";
import { dataOnly, flushTree } from "./flush";
import type { Paths } from "./paths";

// A folder app's folder: where it really is, which of its top entries are the person's, and how those cross a swap.

/** The file inside a folder app's folder that says Upkeep made it, holding the app's key. 0.1.11 compares its whole text. */
export const OWN_MARK = ".upkeep";

/** The file beside the mark with the names the release brought, as a JSON list. A folder 0.1.11 put in place has none. */
const BROUGHT = ".upkeep-files";

/** What Upkeep itself writes in a folder, the leftovers of a cut copy included. */
const upkeeps = (name: string) => name === OWN_MARK || name === BROUGHT || /\.upkeep-(new|done)$/.test(name);

/** An entry made this long after the mark was no part of the install: no copy of an app folder takes an hour. */
const LATER = 3_600_000;

/** How much older than its place on disk a file's own date must be to have come out of an archive. */
const UNPACKED = 60_000;

/** Top entries that are the person's, and those that may be: only a folder with no list has any of the second. */
type Own = { sure: Array<string>; maybe: Array<string> };

type Move = { from: string; to: string };

type Log = (line: string) => void;

/** Whether anything is at p, a broken link included. */
const there = (p: string) => lstatSync(p, { throwIfNoEntry: false }) !== undefined;

/**
 * Where folder really is: itself, or where its link leads, so a swap happens on the disk the person moved it to. A link to
 * something missing gives the missing place: a swap cut between its two renames looks like that.
 */
export function folderAt(folder: string): string {
	let at = folder;

	// As many links as Linux follows; a loop then ends on a link, which existsSync calls missing.
	for (let i = 0; i < 40 && lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink(); i++) {
		at = resolve(realpathSync(dirname(at)), readlinkSync(at));
	}

	return at;
}

/** Why folder cannot be swapped where it really is, as a sentence, or null. Asked before anything is downloaded or moved. */
export function folderProblem(folder: string, table?: string): string | null {
	const at = folderAt(folder);

	if (at !== folder && !existsSync(at) && !there(`${at}.upkeep-old`)) {
		return MESSAGES.folderLinkGone(folder, at);
	}

	const mount = mountUnder(at, table);

	if (mount) {
		return MESSAGES.cleanCouldNotDelete(folder, `${mount} is a mount point`);
	}

	try {
		if (existsSync(dirname(at))) {
			accessSync(dirname(at), constants.W_OK);
		}
	} catch {
		return MESSAGES.folderBesideLocked(folder, dirname(at));
	}

	return null;
}

/** Writes the list of what a release brought into its unpacked folder. A link of that name in the archive is not followed. */
export function noteBrought(dir: string): void {
	const file = join(dir, BROUGHT);
	rmSync(file, { recursive: true, force: true });
	writeFileSync(file, JSON.stringify(readdirSync(dir).filter((n) => !upkeeps(n))));
}

/** The names in dir's list, or null for a folder with none, or one that cannot be read. */
function brought(dir: string): Set<unknown> | null {
	try {
		const list: unknown = JSON.parse(readFileSync(join(dir, BROUGHT), "utf8"));

		return Array.isArray(list) ? new Set(list) : null;
	} catch {
		return null;
	}
}

/**
 * The top entries of dir its release did not bring. Without a list the dates tell, and only for a mark still as it was
 * written: an entry untouched since the mark whose own date is older than its place on disk was unpacked from the
 * archive; one made long after the mark is the person's. A copied folder (0.1.11's restore, cp -a to another disk)
 * and a file system without birth times (NFS) prove less, and there everything else may be the person's.
 */
export function ownEntries(dir: string, later = LATER): Own {
	const names = lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()
		? readdirSync(dir).filter((n) => !upkeeps(n))
		: [];

	const list = brought(dir);

	if (list) {
		return { sure: names.filter((n) => !list.has(n)), maybe: [] };
	}

	const mark = lstatSync(join(dir, OWN_MARK), { throwIfNoEntry: false });
	const whole = mark && Math.abs(mark.ctimeMs - mark.mtimeMs) < 2000 ? mark : null;
	const own: Own = { sure: [], maybe: [] };

	for (const n of names) {
		const st = lstatSync(join(dir, n));

		if (whole && st.ctimeMs <= whole.ctimeMs && st.mtimeMs < st.ctimeMs - UNPACKED) {
			continue;
		}

		(whole && st.birthtimeMs > whole.mtimeMs + later ? own.sure : own.maybe).push(n);
	}

	return own;
}

/** The top entries of dir its release brought, as far as the list or the dates can prove it. */
export function releaseEntries(dir: string): Array<string> {
	const own = ownEntries(dir);

	return readdirSync(dir).filter((n) => !upkeeps(n) && !own.sure.includes(n) && !own.maybe.includes(n));
}

/** Whether name in dir is its release's, as far as the list or the dates can prove it. */
export function broughtBy(dir: string, name: string): boolean {
	const own = ownEntries(dir);

	return there(join(dir, name)) && !own.sure.includes(name) && !own.maybe.includes(name);
}

/** A name beside p that nothing has, for an entry of the person's whose own name is taken. */
function spare(p: string): string {
	let name = `${p}.upkeep-kept`;

	for (let i = 2; there(name); i++) {
		name = `${p}.upkeep-kept-${i}`;
	}

	return name;
}

/**
 * The renames that take the person's entries of from into to. A name to has too: an entry of its release keeps the
 * name and the person's goes beside it; an older one of the person's goes beside, and the newer one gets the name. An
 * entry that only may be the person's never takes a name to has.
 */
function plan(from: string, to: string): Array<Move> {
	const own = ownEntries(from);
	const moves: Array<Move> = [];

	for (const n of [...own.sure, ...own.maybe]) {
		const entry = join(from, n);
		const name = join(to, n);

		if (!there(name)) {
			moves.push({ from: entry, to: name });
		} else if (own.sure.includes(n) && broughtBy(to, n)) {
			moves.push({ from: entry, to: spare(name) });
		} else if (own.sure.includes(n)) {
			moves.push({ from: name, to: spare(name) }, { from: entry, to: name });
		}
	}

	return moves;
}

/** Does the plan's renames and gives back those that need a copy: another disk, or a folder of another user's. */
function moveOwn(from: string, to: string, log: Log, undo: Array<() => void>): Array<Move> {
	const guessed = !brought(from);
	const left: Array<Move> = [];

	for (const m of plan(from, to)) {
		log(
			guessed
				? `Kept ${m.to}: nothing says whether the app or you put it there.`
				: `Kept ${m.to}, which the installed release did not bring.`,
		);

		try {
			renameSync(m.from, m.to);
			undo.push(() => renameSync(m.to, m.from));
		} catch {
			left.push(m);
		}
	}

	return left;
}

/** Copies in what no rename could move, each beside its place and flushed first. The source is renamed after, so a rerun passes it over. */
async function copyOwn(moves: Array<Move>, log: Log, undo: Array<() => void>): Promise<void> {
	const copied = dataOnly(log);

	for (const m of moves.filter((move) => copied(move.from))) {
		const next = `${m.to}.upkeep-new`;
		const done = `${m.from}.upkeep-done`;

		try {
			rmSync(next, { recursive: true, force: true });
			// oxlint-disable-next-line no-await-in-loop -- one entry at a time, each may be large
			await cp(m.from, next, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, filter: copied });
			// oxlint-disable-next-line no-await-in-loop -- as above
			await flushTree(next);
			renameSync(next, m.to);
			undo.push(() => rmSync(m.to, { recursive: true, force: true }));
			renameSync(m.from, done);
			undo.push(() => renameSync(done, m.from));
		} catch (error) {
			rmSync(next, { recursive: true, force: true });
			throw error;
		}
	}
}

/**
 * Finishes or takes back a swap of folder that was cut off. With the folder missing the old one goes back; with both there
 * the person's entries still in the old one move over and it goes. Gives the entries that need a copy, and keeps the
 * old folder while there are any. Beside a link and beside the folder it leads to: either can be what was swapped.
 */
export function settleSwap(folder: string, paths: Pick<Paths, "cache">, log: Log): Array<Move> {
	const left: Array<Move> = [];

	for (const p of new Set([folder, folderAt(folder)])) {
		const old = `${p}.upkeep-old`;

		if (!there(old)) {
			continue;
		}

		if (!there(p)) {
			renameSync(old, p);
			continue;
		}

		const more = moveOwn(old, folderAt(p), log, []);
		left.push(...more);

		if (more.length === 0) {
			dropTree(old, paths);
		}
	}

	return left;
}

/** settleSwap with its copies made, for a caller that can wait for them. */
export async function settleWhole(folder: string, paths: Pick<Paths, "cache">, log: Log): Promise<void> {
	await copyOwn(settleSwap(folder, paths, log), log, []);
	settleSwap(folder, paths, log);
}

/**
 * Puts <at>.upkeep-new in place of at by two renames, then moves the person's entries of the old folder into the folder
 * into, and only then drops the old one: a kill at any moment leaves them in one of the two, for settleSwap. The old
 * folder is moved aside whole, so 0.1.11 finds it whole too. Any failure puts everything back and leaves nothing beside.
 */
export async function exchange(at: string, into: string, paths: Pick<Paths, "cache">, log: Log): Promise<void> {
	const next = `${at}.upkeep-new`;
	const old = `${at}.upkeep-old`;
	const undo: Array<() => void> = [];

	try {
		if (there(at)) {
			renameSync(at, old);
			undo.push(() => renameSync(old, at));
		}

		renameSync(next, at);
		undo.push(() => renameSync(at, next));
		// An old link holds nothing itself, and what it leads to stays as it is: ownEntries reads none through it.
		await copyOwn(moveOwn(old, into, log, undo), log, undo);
	} catch (error) {
		// One that throws leaves both folders, which settleSwap finishes.
		for (const back of undo.toReversed()) {
			back();
		}

		dropTree(next, paths);
		throw error;
	}

	dropTree(old, paths);
}
