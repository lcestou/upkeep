import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { MESSAGES } from "../shared/messages";
import type { Arch } from "./arch";
import { elfNeeds, versionAbove } from "./elf";
import type { ElfNeeds } from "./elf";
import type { Run } from "./run";

/** What the pre-flight reads the machine through: tests point each root at a temp dir. */
export type PreflightCtx = {
	run: Run;
	log: (line: string) => void;
	/** Where /proc is: cpuinfo and the NVIDIA module's version. Default /proc. */
	procRoot?: string;
	/** Where / is: /dev/kfd, /etc/ld.so.cache and the libraries it lists. Default /. */
	sysRoot?: string;
	/** This machine's architecture. Default x86_64, as everywhere a table's asset is picked. */
	arch?: Arch;
};

/** The architectures an ELF e_machine names that Upkeep runs on; any other machine is unknown and passes. */
const MACHINES = new Map<number, Arch>([
	[62, "x86_64"],
	[183, "aarch64"],
]);

/**
 * The oldest Linux NVIDIA driver each CUDA major runs on, from NVIDIA's minor version compatibility table
 * (https://docs.nvidia.com/deploy/cuda-compatibility/latest/minor-version-compatibility.html, read 2026-12-03). A major
 * not listed here is unknown and passes, so a new CUDA major needs a row before it is checked. 10.x is left out: its
 * floor differs per minor.
 */
const CUDA_DRIVER_FLOOR = new Map([
	[11, "450"],
	[12, "525"],
	[13, "580"],
]);

/** A separator around a word in a release file's name: start, end, or one of - _ . + and space. */
const EDGE = String.raw`(?:^|[-_.+ ])`;

/**
 * The CUDA major a release file's name says it is built for: cuda-12.8, cuda12, cuda_11.8 or a wheel-style cu124. Only
 * a whole word counts, so nocuda, circuit-12 or a cu that is not followed by three digits read as null.
 */
export function cudaInName(name: string): number | null {
	const m = new RegExp(String.raw`${EDGE}(?:cuda[-_]?(\d{2})(?:[._]\d+)*|cu(\d{2})\d)(?=$|[-_.+ ])`, "i").exec(name);

	return m ? Number(m[1] ?? m[2]) : null;
}

/** Whether a release file's name says it is built for AMD's ROCm (rocm-10.0, rocm6.2, _rocm); hip alone is not read. */
export function rocmInName(name: string): boolean {
	return new RegExp(String.raw`${EDGE}rocm(?=$|[-_.+ \d])`, "i").test(name);
}

/**
 * The loaded NVIDIA kernel module's version from procRoot's driver/nvidia/version, in both the open ("Open Kernel
 * Module for x86_64  580.196.07") and the proprietary ("x86_64 Kernel Module  470.256.02") header. It is the driver
 * running now, so it stays right between a driver upgrade and the reboot. Null with no module: no NVIDIA card, nouveau,
 * or a container that hides it.
 */
export function nvidiaDriver(procRoot = "/proc"): string | null {
	try {
		const head = readFileSync(join(procRoot, "driver/nvidia/version"), "utf8").split("\n")[0] ?? "";

		return /\s(\d+\.\d+(?:\.\d+)?)\s/.exec(head)?.[1] ?? null;
	} catch {
		return null;
	}
}

/**
 * Where the loader's cache (sysRoot's etc/ld.so.cache, glibc's "glibc-ld.so.cache1.1" format, alone or after the old
 * one) says the library name is, for this arch: each entry it lists is read and the first of the right machine wins,
 * since an x86-64 system also lists the i386 copy. Null when there is no cache (musl), it is damaged, or no entry fits.
 */
export function systemLibrary(name: string, arch: Arch, sysRoot = "/"): ElfNeeds | null {
	let cache: Buffer;

	try {
		cache = readFileSync(join(sysRoot, "etc/ld.so.cache"));
	} catch {
		return null;
	}

	const base = cache.indexOf("glibc-ld.so.cache1.1");

	if (base < 0 || base + 48 > cache.length) {
		return null;
	}

	// Offsets in the new format count from its own header.
	const text = (at: number) => {
		const end = cache.indexOf(0, base + at);

		return cache.toString("latin1", base + at, end < 0 ? cache.length : end);
	};

	const count = cache.readUInt32LE(base + 20);

	for (let i = 0; i < count && base + 48 + 24 * (i + 1) <= cache.length; i++) {
		const entry = base + 48 + 24 * i;

		if (text(cache.readUInt32LE(entry + 4)) !== name) {
			continue;
		}

		const needs = elfNeeds(join(sysRoot, text(cache.readUInt32LE(entry + 8))));

		if (needs && MACHINES.get(needs.machine) === arch) {
			return needs;
		}
	}

	return null;
}

/**
 * The files the loader starts with each program: the program, then every library it links that the download carries,
 * found beside it or on a $ORIGIN search path, and theirs in turn. A library the program opens later by itself (a
 * backend plugin) is not linked, so it is not read; one the system provides is the system's and not read either.
 */
function startSet(files: Array<string>): Array<{ file: string; needs: ElfNeeds }> {
	const out: Array<{ file: string; needs: ElfNeeds }> = [];
	const seen = new Set<string>();
	const queue = [...files];

	// A download links a few dozen libraries at most; the cap ends a damaged or hostile one.
	for (let file = queue.shift(); file !== undefined && seen.size < 256; file = queue.shift()) {
		if (seen.has(file)) {
			continue;
		}

		seen.add(file);
		const needs = elfNeeds(file);

		if (!needs) {
			continue;
		}

		out.push({ file, needs });

		const dir = dirname(file);

		const dirs = [
			dir,
			...needs.runpath
				.filter((p) => /\$\{?ORIGIN\}?/.test(p))
				.map((p) => resolve(p.replaceAll(/\$\{?ORIGIN\}?/g, dir))),
		];

		for (const lib of needs.needed) {
			const found = dirs.map((d) => join(d, lib)).find((f) => existsSync(f));

			if (found) {
				queue.push(found);
			}
		}
	}

	return out;
}

/**
 * Why a build for a GPU runtime cannot use it here, or null: what it is built for comes from the release file's name
 * and from the libraries it links (libcudart.so.12, libcublas, libamdhip64). A CUDA build needs the loaded NVIDIA driver
 * at that major's floor; a machine with no NVIDIA module skips the check, since nothing about it is known. A ROCm build
 * needs /dev/kfd, the AMD compute driver's device. It never asks the GPU anything, so a card too old for the CUDA major
 * (CUDA 13 dropped Maxwell to Volta) passes, and so does NVIDIA's forward-compatibility package on a data centre card,
 * which this check would wrongly refuse if it were read: only the driver's version is.
 */
export function gpuMismatch(
	app: { name: string; version: string },
	ctx: PreflightCtx,
	built: { name?: string; needed?: Array<string> },
): string | null {
	const linked = built.needed ?? [];
	const cudaLib = linked.map((l) => /^libcu(?:dart|blas|blasLt)\.so\.(\d+)$/.exec(l)?.[1]).find(Boolean);
	const cuda = (built.name ? cudaInName(built.name) : null) ?? (cudaLib ? Number(cudaLib) : null);
	const floor = cuda === null ? undefined : CUDA_DRIVER_FLOOR.get(cuda);

	if (cuda !== null && floor) {
		const driver = nvidiaDriver(ctx.procRoot);
		ctx.log(`Pre-flight: built for CUDA ${cuda}, NVIDIA driver ${driver ?? "not loaded, so not checked"}`);

		if (driver && versionAbove(floor, driver)) {
			return MESSAGES.cannotRunCuda(app.name, app.version, cuda, floor, driver);
		}
	}

	const rocm = (built.name ? rocmInName(built.name) : false) || linked.some((l) => l.startsWith("libamdhip64.so"));

	if (rocm && !existsSync(join(ctx.sysRoot ?? "/", "dev/kfd"))) {
		ctx.log("Pre-flight: built for ROCm, and there is no /dev/kfd");

		return MESSAGES.cannotRunRocm(app.name, app.version);
	}

	return null;
}

/** The cpuinfo flags each x86-64 level past the baseline adds, as the psABI lists them (abm is Linux's lzcnt). */
const LEVEL_FLAGS: Array<[number, Array<string>]> = [
	[2, ["cx16", "lahf_lm", "popcnt", "sse4_1", "sse4_2", "ssse3"]],
	[3, ["avx", "avx2", "bmi1", "bmi2", "f16c", "fma", "abm", "movbe", "xsave"]],
	[4, ["avx512f", "avx512bw", "avx512cd", "avx512dq", "avx512vl"]],
];

/**
 * The x86-64 level this CPU reaches, from the first processor's flags in procRoot's cpuinfo: each level needs every
 * flag of the ones below it too. Null when there is no cpuinfo or no flags line, as on an ARM machine.
 */
export function cpuLevel(procRoot = "/proc"): number | null {
	let text: string;

	try {
		text = readFileSync(join(procRoot, "cpuinfo"), "utf8");
	} catch {
		return null;
	}

	const line = /^flags\s*:(.*)$/m.exec(text)?.[1];

	if (line === undefined) {
		return null;
	}

	const flags = new Set(line.trim().split(/\s+/));
	let level = 1;

	for (const [next, need] of LEVEL_FLAGS) {
		if (!need.every((f) => flags.has(f))) {
			break;
		}

		level = next;
	}

	return level;
}

/** This system's glibc version from `getconf GNU_LIBC_VERSION` ("glibc 2.39"); null on musl or when getconf fails. */
export async function hostGlibc(run: Run): Promise<string | null> {
	const r = await run(["getconf", "GNU_LIBC_VERSION"], { timeoutMs: 10_000 });

	return r.code === 0 ? (/^glibc (\d+\.\d+(?:\.\d+)?)/.exec(r.stdout.trim())?.[1] ?? null) : null;
}

/**
 * Whether file is a program built for another kind of processor. A 32-bit x86 one is not on an x86-64 machine, which
 * runs it, and neither is a file whose header cannot be read.
 */
export function builtElsewhere(file: string, arch: Arch = "x86_64"): boolean {
	const machine = elfNeeds(file)?.machine;

	return machine !== undefined && MACHINES.get(machine) !== arch && !(arch === "x86_64" && machine === 3);
}

/**
 * Whether the programs just downloaded can start here, before anything on disk changes: the sentence that says why not,
 * or null. Each program is read with the libraries it links from the download (startSet). They must be built for this
 * machine's architecture, their loader must exist (a musl program on a glibc system, or the reverse), they need no
 * newer glibc or libstdc++ than the system's (unless the download carries its own libstdc++), no higher x86-64 level
 * than the CPU's, and a GPU runtime this machine has (gpuMismatch). A file that is not ELF, or that cannot be read,
 * passes, and so does any check whose answer about this system is unknown. It reads only headers, so a program that
 * loads a newer library late, or the program inside an AppImage's squashfs, is not seen; the start check after the
 * install stays the real judge.
 */
export async function cannotRun(
	files: Array<string>,
	app: { name: string; version: string },
	ctx: PreflightCtx,
): Promise<string | null> {
	const set = startSet(files);

	const read = set.map(({ file, needs }) => {
		ctx.log(
			`Pre-flight ${file}: loader ${needs.interp ?? "none"}, glibc ${needs.glibc ?? "none"}, libstdc++ ${needs.glibcxx ?? "none"}, x86-64 level ${needs.x86Level ?? "not stated"}`,
		);

		return needs;
	});

	const arch = ctx.arch ?? "x86_64";
	const foreign = read.map((n) => MACHINES.get(n.machine)).find((a) => a !== undefined && a !== arch);

	if (foreign) {
		return MESSAGES.cannotRunArch(app.name, app.version, foreign, arch);
	}

	const gpu = gpuMismatch(app, ctx, { needed: read.flatMap((n) => n.needed) });

	if (gpu) {
		return gpu;
	}

	// Only a program's own loader starts it: the one a library names (libc.so.6, Qt) is for running that file by hand.
	const lost = set.find(({ file, needs: n }) => files.includes(file) && n.interp && !existsSync(n.interp))?.needs
		.interp;

	if (lost) {
		return MESSAGES.cannotRunLoader(app.name, app.version, lost);
	}

	const most = (pick: (n: ElfNeeds) => string | null) =>
		read.reduce<string | null>((a, n) => {
			const b = pick(n);

			return b && (a === null || versionAbove(b, a)) ? b : a;
		}, null);

	const needGlibc = most((n) => n.glibc);
	const glibc = needGlibc ? await hostGlibc(ctx.run) : null;

	if (needGlibc && glibc && versionAbove(needGlibc, glibc)) {
		return MESSAGES.cannotRunGlibc(app.name, app.version, needGlibc, glibc);
	}

	// A download that carries its own libstdc++ is linked to that copy, not the system's.
	const ownCxx = set.some(({ file }) => basename(file).startsWith("libstdc++.so"));
	const needCxx = ownCxx ? null : most((n) => n.glibcxx);
	const cxx = needCxx ? (systemLibrary("libstdc++.so.6", arch, ctx.sysRoot)?.glibcxxDefined ?? null) : null;

	if (needCxx && cxx && versionAbove(needCxx, cxx)) {
		return MESSAGES.cannotRunCxx(app.name, app.version, needCxx, cxx);
	}

	const needLevel = Math.max(0, ...read.map((n) => n.x86Level ?? 0));
	const level = needLevel > 1 ? cpuLevel(ctx.procRoot) : null;

	if (level && needLevel > level) {
		return MESSAGES.cannotRunCpu(app.name, app.version, `x86-64-v${needLevel}`, `x86-64-v${level}`);
	}

	return null;
}
