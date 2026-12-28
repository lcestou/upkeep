import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { paths } from "./paths";
import type { Paths } from "./paths";
import { FWUPD_UPDATES } from "./extras/firmware";
import { SNAPSHOT_PROBES } from "./extras/snapshot";
import { USR_MOUNT } from "./kinds/package";
import { createRunner } from "./run";
import type { Run, RunOpts, ProcessResult } from "./run";
import { DEFAULT_SETTINGS } from "./store";
import type { AppState, RunState, Snapshot } from "../shared/types";

/** A temp home with every Upkeep directory under it. Tests never touch the real one. */
export function tempHome(prefix: string) {
	const dir = mkdtempSync(join(tmpdir(), `upkeep-${prefix}-`));

	const p = paths({
		HOME: join(dir, "home"),
		XDG_CONFIG_HOME: join(dir, "config"),
		XDG_STATE_HOME: join(dir, "state"),
		XDG_DATA_HOME: join(dir, "data"),
		XDG_CACHE_HOME: join(dir, "cache"),
		XDG_RUNTIME_DIR: join(dir, "run"),
		// Not the host's /usr/share: an icon lookup in a test reads only what the test wrote.
		XDG_DATA_DIRS: join(dir, "share"),
	});

	mkdirSync(p.home, { recursive: true });

	return { dir, paths: p, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Writes an executable bash script. */
export function script(file: string, body: string): string {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `#!/bin/bash\n${body}\n`);
	chmodSync(file, 0o755);

	return file;
}

/** A real runner whose PATH holds only the system directories, under a temp home. */
export function realRun(p: Paths, basePath = "/usr/bin:/bin"): Run {
	return createRunner(p.home, join(p.cache, "tmp"), basePath);
}

/** Programs a test never runs for real through recordingRun. */
const PACKAGE_MANAGERS = new Set(["apt", "apt-get", "dpkg", "dpkg-query", "dnf", "zypper"]);

export type Call = { argv: Array<string>; opts: RunOpts };

/**
 * A recording runner. Each argv is offered to handle first; returning undefined
 * passes it to the real runner, which tests only use for bash, tar, unzip, install and cp in temp dirs. A package manager
 * no handler answered throws: the real one reads this machine's packages, and is slow on a busy one.
 */
export function recordingRun(
	p: Paths,
	handle: (argv: Array<string>, opts: RunOpts) => ProcessResult | undefined | Promise<ProcessResult | undefined>,
) {
	const calls: Array<Call> = [];
	const real = realRun(p);

	const run: Run = Object.assign(
		async (argv: Array<string>, opts: RunOpts = {}) => {
			const call = { argv, opts };
			calls.push(call);
			const r = await handle(argv, opts);

			// A flush of the disk every test shares is slow and changes no file: out of the call log, unless handle answers it.
			if (!r && argv[0] === "sync") {
				calls.splice(calls.indexOf(call), 1);

				return ok();
			}

			if (!r && PACKAGE_MANAGERS.has(argv[0] ?? "")) {
				throw new Error(`A test must answer ${argv.join(" ")} itself.`);
			}

			return r ?? real(argv, opts);
		},
		{ start: real.start },
	);

	return { run, calls };
}

/** A clean exit with this stdout and nothing on stderr. */
export const ok = (stdout = ""): ProcessResult => ({ code: 0, stdout, stderr: "", timedOut: false });

/**
 * A runner that never reaches a real process: every argv must be answered by handle, and any other argv throws,
 * except the read-only /usr question, which gets "rw" when handle leaves it. The extras tests use only this one.
 */
export function strictRun(
	handle: (argv: Array<string>, opts: RunOpts) => ProcessResult | undefined | Promise<ProcessResult | undefined>,
) {
	const calls: Array<Call> = [];

	const run: Run = async (argv, opts = {}) => {
		const call = { argv, opts };
		calls.push(call);
		const r = await handle(argv, opts);

		if (r) {
			return r;
		}

		// Every fake machine has a writable /usr unless a test says otherwise; the question stays out of the call log.
		if (argv.join(" ") === USR_MOUNT.join(" ")) {
			calls.splice(calls.indexOf(call), 1);

			return ok("rw,relatime\n");
		}

		// Nor fwupd, Timeshift or Snapper, unless a test says otherwise; those questions stay out of the call log too.
		if ([FWUPD_UPDATES, ...SNAPSHOT_PROBES].some((q) => q.join(" ") === argv.join(" "))) {
			calls.splice(calls.indexOf(call), 1);

			return { code: 127, stdout: "", stderr: "", timedOut: false };
		}

		throw new Error(`strictRun: no answer for ${argv.join(" ")}`);
	};

	return { run, calls };
}

/**
 * An app row with every field a row must carry: an archive app named after its key, nothing installed or found, idle,
 * no restore points. `over` sets the fields the test reads, so a fake no longer needs a cast to pass as a row.
 */
export function appState(over: Partial<AppState> & { key: string }): AppState {
	return {
		name: over.key,
		kind: "archive",
		installed: null,
		latest: null,
		iconKey: null,
		status: "fresh",
		running: false,
		restartToApply: false,
		restorePoints: [],
		canRestore: false,
		auto: false,
		sudo: false,
		versionless: false,
		stages: [],
		held: false,
		...over,
	};
}

/** The entry at `i` of a fixture list, failing the test when the list is shorter. */
export function nth<T>(list: ReadonlyArray<T>, i: number): T {
	const item = list[i];

	if (item === undefined) {
		throw new Error(`the list has no entry ${i}`);
	}

	return item;
}

/** A run with nothing in it, in the phase `over` names or idle. */
export function runState(over: Partial<RunState> = {}): RunState {
	return {
		id: null,
		phase: "idle",
		index: 0,
		total: 0,
		currentKey: null,
		stopping: false,
		results: [],
		retry: false,
		...over,
	};
}

/** A snapshot of `apps` under the default settings, with an idle run unless `over` gives one. */
export function snapshotOf(apps: Array<AppState>, over: Partial<Snapshot> = {}): Snapshot {
	return { apps, run: runState(), settings: DEFAULT_SETTINGS, rate: null, checkedAt: null, version: "0", ...over };
}

/**
 * Waits for `work` to fail and hands back the message it failed with, for
 * `expect(await failure(p)).toContain("...")`. Bun types `expect(p).rejects` as a plain matcher, so
 * `await expect(p).rejects.toThrow()` reads as awaiting a value that is not a promise. Work that
 * succeeds throws here, which fails the test the way `.rejects` does.
 */
export async function failure(work: Promise<unknown>): Promise<string> {
	const succeeded = Symbol("succeeded");

	const outcome = await work.then(
		() => succeeded,
		(cause: unknown) => cause,
	);

	if (outcome === succeeded) {
		throw new Error("Expected the work to fail, and it succeeded.");
	}

	return Error.isError(outcome) ? outcome.message : String(outcome);
}

/** run with the run's Stop now on every call, as the engine's kind context passes it. Keeps start. */
export function withCancel(run: Run, cancel: AbortSignal): Run {
	const wrapped: Run = (argv, opts) => run(argv, { cancel, ...opts });

	return run.start ? Object.assign(wrapped, { start: run.start }) : wrapped;
}

/** What a crafted ELF file carries; every field left out is absent from the file. */
export type ElfFixture = {
	/** 32-bit when false; default 64-bit. */
	wide?: boolean;
	/** Big-endian when false; default little-endian. */
	little?: boolean;
	/** e_machine; default 62, x86-64. */
	machine?: number;
	interp?: string;
	/** Symbol version names libc.so.6 is needed at, as GLIBC_2.39. */
	versions?: Array<string>;
	/** Of versions, the ones needed weakly (VER_FLG_WEAK). */
	weak?: Array<string>;
	/** The string table's offset in its section header, in place of the real one, to make a damaged file. */
	stringsAt?: number;
	/** The verneed record's entry count, in place of the real one. */
	count?: number;
	/** The X86_ISA_1_NEEDED mask in a GNU property note. */
	isa?: number;
	/** The note goes in a plain PT_NOTE segment instead of PT_GNU_PROPERTY, as older links do. */
	plainNote?: boolean;
	/** Libraries it links (DT_NEEDED), in a .dynamic section with its own string table. */
	needed?: Array<string>;
	/** Its DT_RUNPATH, as $ORIGIN/../lib. */
	runpath?: string;
	/** Version names it defines in a .gnu.version_d section, as libstdc++ defines GLIBCXX_3.4.33. */
	defines?: Array<string>;
};

/**
 * The bytes of a minimal ELF file with only the parts the pre-flight reads: the loader, a GNU property note and a
 * .gnu.version_r section with its string table. Nothing in it runs; it is for reading, never for starting.
 */
export function elfFile(f: ElfFixture): Uint8Array<ArrayBuffer> {
	const wide = f.wide ?? true;
	const little = f.little ?? true;
	const buf = new DataView(new ArrayBuffer(4096));
	const w8 = (at: number, v: number) => buf.setUint8(at, v);
	const w16 = (at: number, v: number) => buf.setUint16(at, v, little);
	const w32 = (at: number, v: number) => buf.setUint32(at, v, little);
	const word = (at: number, v: number) => (wide ? buf.setBigUint64(at, BigInt(v), little) : w32(at, v));
	const bytes = (at: number, s: string) => [...Buffer.from(`${s}\0`, "latin1")].forEach((b, i) => w8(at + i, b));
	let end = 512;

	const put = (size: number) => {
		const at = end;
		end += Math.ceil(size / 8) * 8;

		return at;
	};

	const phs: Array<[number, number, number]> = [];

	if (f.interp !== undefined) {
		const at = put(f.interp.length + 1);
		bytes(at, f.interp);
		phs.push([3, at, f.interp.length + 1]);
	}

	if (f.isa !== undefined) {
		const desc = wide ? 16 : 12;
		const at = put(16 + desc);
		w32(at, 4);
		w32(at + 4, desc);
		w32(at + 8, 5);
		bytes(at + 12, "GNU");
		w32(at + 16, 0xc0_00_80_02);
		w32(at + 20, 4);
		w32(at + 24, f.isa);
		phs.push([f.plainNote ? 4 : 0x64_74_e5_53, at, 16 + desc]);
	}

	// type, offset, size, link; sh_info is the one verneed record for the version section.
	const sections: Array<[number, number, number, number]> = [[0, 0, 0, 0]];
	const versions = f.versions;

	if (versions) {
		const names = ["libc.so.6", ...versions];
		const str = put(names.join("\0").length + 2);
		const offsets: Array<number> = [];
		let o = 1;

		for (const n of names) {
			offsets.push(o);
			bytes(str + o, n);
			o += n.length + 1;
		}

		const need = put(16 + 16 * versions.length);
		w16(need, 1);
		w16(need + 2, f.count ?? versions.length);
		w32(need + 4, offsets[0] ?? 0);
		w32(need + 8, 16);
		versions.forEach((v, i) => {
			const aux = need + 16 + 16 * i;

			if (f.weak?.includes(v)) {
				w16(aux + 4, 0x2);
			}

			w32(aux + 8, offsets[i + 1] ?? 0);
			w32(aux + 12, i === versions.length - 1 ? 0 : 16);
		});
		sections.push([3, f.stringsAt ?? str, o + 1, 0], [0x6f_ff_ff_fe, need, 16 + 16 * versions.length, 1]);
	}

	/** A string table of names at its own section index; the offset of each name in it, by name. */
	const table = (names: Array<string>) => {
		const str = put(names.join("\0").length + 2);
		const at = new Map<string, number>();
		let o = 1;

		for (const n of names) {
			at.set(n, o);
			bytes(str + o, n);
			o += n.length + 1;
		}

		sections.push([3, str, o + 1, 0]);

		return { index: sections.length - 1, at: (n: string) => at.get(n) ?? 0 };
	};

	if (f.needed || f.runpath !== undefined) {
		const names = [...(f.needed ?? []), ...(f.runpath === undefined ? [] : [f.runpath])];
		const str = table(names);

		const entries: Array<[number, number]> = [
			...(f.needed ?? []).map((n): [number, number] => [1, str.at(n)]),
			...(f.runpath === undefined ? [] : [[29, str.at(f.runpath)] satisfies [number, number]]),
			[0, 0],
		];

		const size = wide ? 16 : 8;

		const dyn = put(size * entries.length);
		entries.forEach(([tag, val], i) => {
			word(dyn + i * size, tag);
			word(dyn + i * size + size / 2, val);
		});
		sections.push([6, dyn, size * entries.length, str.index]);
	}

	if (f.defines) {
		const str = table(f.defines);
		const def = put(28 * f.defines.length);
		f.defines.forEach((n, i) => {
			const at = def + 28 * i;
			w16(at, 1);
			w16(at + 6, 1);
			w32(at + 12, 20);
			w32(at + 16, i === (f.defines?.length ?? 0) - 1 ? 0 : 28);
			w32(at + 20, str.at(n));
		});
		sections.push([0x6f_ff_ff_fd, def, 28 * f.defines.length, str.index]);
	}

	buf.setUint32(0, 0x7f_45_4c_46, false);
	w8(4, wide ? 2 : 1);
	w8(5, little ? 1 : 2);
	w8(6, 1);
	w16(16, 2);
	w16(18, f.machine ?? 62);
	const phent = wide ? 56 : 32;
	const shent = wide ? 64 : 40;
	const phoff = 64;
	word(wide ? 32 : 28, phoff);
	w16(wide ? 54 : 42, phent);
	w16(wide ? 56 : 44, phs.length);
	phs.forEach(([type, at, size], i) => {
		const p = phoff + i * phent;
		w32(p, type);
		word(p + (wide ? 8 : 4), at);
		word(p + (wide ? 32 : 16), size);
	});

	if (sections.length > 1) {
		const shoff = put(shent * sections.length);
		word(wide ? 40 : 32, shoff);
		w16(wide ? 58 : 46, shent);
		w16(wide ? 60 : 48, sections.length);
		sections.forEach(([type, at, size, link], i) => {
			const s = shoff + i * shent;
			w32(s + 4, type);
			word(s + (wide ? 24 : 16), at);
			word(s + (wide ? 32 : 20), size);
			w32(s + (wide ? 40 : 24), link);
			w32(s + (wide ? 44 : 28), type === 0x6f_ff_ff_fe ? 1 : 0);
		});
	}

	return new Uint8Array(buf.buffer.slice(0, end));
}
