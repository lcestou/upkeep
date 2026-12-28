import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	cannotRun,
	cpuLevel,
	cudaInName,
	gpuMismatch,
	hostGlibc,
	nvidiaDriver,
	rocmInName,
	systemLibrary,
} from "./preflight";
import type { ProcessResult } from "./run";
import { elfFile, ok, strictRun, tempHome } from "./testkit";
import type { ElfFixture } from "./testkit";

let t: ReturnType<typeof tempHome>;
let proc = "";
let lines: Array<string> = [];

beforeEach(() => {
	t = tempHome("preflight");
	proc = join(t.dir, "proc");
	mkdirSync(proc);
	lines = [];
});

afterEach(() => t.cleanup());

const V2 = "cx16 lahf_lm popcnt sse4_1 sse4_2 ssse3";
const V3 = `${V2} avx avx2 bmi1 bmi2 f16c fma abm movbe xsave`;
const V4 = `${V3} avx512f avx512bw avx512cd avx512dq avx512vl`;
const cpu = (flags: string) => writeFileSync(join(proc, "cpuinfo"), `processor\t: 0\nflags\t\t: fpu sse2 ${flags}\n\n`);

const glibc = (answer: ProcessResult) =>
	strictRun((argv) => (argv.join(" ") === "getconf GNU_LIBC_VERSION" ? answer : undefined));

const prog = (name: string, f: ElfFixture) => {
	const file = join(t.dir, name);
	writeFileSync(file, elfFile(f));

	return file;
};

const loader = () => {
	const file = join(t.dir, "ld.so");
	writeFileSync(file, "");

	return file;
};

const app = { name: "Bat", version: "0.25.0" };

test("the CPU level is the highest whose flags are all there", () => {
	cpu("");
	expect(cpuLevel(proc)).toBe(1);
	cpu(V2);
	expect(cpuLevel(proc)).toBe(2);
	cpu(V3);
	expect(cpuLevel(proc)).toBe(3);
	cpu(V4);
	expect(cpuLevel(proc)).toBe(4);
	cpu(`${V2} avx512f avx512bw avx512cd avx512dq avx512vl`);
	expect(cpuLevel(proc)).toBe(2);
	writeFileSync(join(proc, "cpuinfo"), "processor\t: 0\nFeatures\t: fp asimd\n");
	expect(cpuLevel(proc)).toBeNull();
	expect(cpuLevel(join(t.dir, "none"))).toBeNull();
});

test("the system's glibc comes from getconf, and musl's failure is no answer", async () => {
	expect(await hostGlibc(glibc(ok("glibc 2.35\n")).run)).toBe("2.35");
	expect(
		await hostGlibc(glibc({ code: 1, stdout: "", stderr: "Unrecognized variable", timedOut: false }).run),
	).toBeNull();
	expect(await hostGlibc(glibc(ok("something else\n")).run)).toBeNull();
});

test("a program that needs a newer glibc than the system's is refused, and an older one passes", async () => {
	const ld = loader();
	const { run } = glibc(ok("glibc 2.35\n"));
	const ctx = { run, procRoot: proc, log: (l: string) => lines.push(l) };

	const files = [
		prog("a", { interp: ld, versions: ["GLIBC_2.17"] }),
		prog("b", { interp: ld, versions: ["GLIBC_2.39"] }),
	];

	expect(await cannotRun(files, app, ctx)).toBe(
		"Bat 0.25.0 needs glibc 2.39; this system has 2.35, so nothing was installed.",
	);
	expect(lines).toEqual([
		`Pre-flight ${files[0]}: loader ${ld}, glibc 2.17, libstdc++ none, x86-64 level not stated`,
		`Pre-flight ${files[1]}: loader ${ld}, glibc 2.39, libstdc++ none, x86-64 level not stated`,
	]);
	expect(await cannotRun(files.slice(0, 1), app, ctx)).toBeNull();
});

test("a program whose loader is not on this system is refused before glibc is asked", async () => {
	const { run, calls } = glibc(ok("glibc 2.39\n"));
	const file = prog("musl", { interp: "/nonexistent/ld-musl-x86_64.so.1", versions: ["GLIBC_2.99"] });
	expect(await cannotRun([file], app, { run, log: () => {} })).toBe(
		"Bat 0.25.0 needs /nonexistent/ld-musl-x86_64.so.1, which this system does not have, so nothing was installed.",
	);
	expect(calls).toEqual([]);
});

test("a program built for a higher x86-64 level than the CPU is refused", async () => {
	cpu(V2);
	const { run, calls } = glibc(ok("glibc 2.39\n"));
	const ctx = { run, procRoot: proc, log: () => {} };
	expect(await cannotRun([prog("v3", { isa: 0b0101 })], app, ctx)).toBe(
		"Bat 0.25.0 is built for x86-64-v3; this processor is x86-64-v2, so nothing was installed.",
	);
	expect(await cannotRun([prog("v2", { isa: 0b0011 })], app, ctx)).toBeNull();
	// A static program asks nothing of glibc.
	expect(calls).toEqual([]);
});

test("what cannot be read or is not known passes", async () => {
	const { run } = glibc({ code: 127, stdout: "", stderr: "not found", timedOut: false });
	const script = join(t.dir, "script");
	writeFileSync(script, "#!/bin/sh\n");
	const files = [script, join(t.dir, "absent"), prog("new", { versions: ["GLIBC_9.0"], isa: 0b1000 })];
	// No getconf answer, no cpuinfo.
	expect(await cannotRun(files, app, { run, procRoot: join(t.dir, "noproc"), log: () => {} })).toBeNull();
	expect(await cannotRun([], app, { run, log: () => {} })).toBeNull();
});

/** Writes sysRoot's etc/ld.so.cache in glibc's new format, listing each [name, path]; behind the old format when old. */
function ldCache(sys: string, entries: Array<[string, string]>, old = false) {
	const strings: Array<number> = [];
	const offsets: Array<[number, number]> = [];
	const head = 48 + 24 * entries.length;

	const add = (text: string) => {
		const at = head + strings.length;
		strings.push(...Buffer.from(`${text}\0`, "latin1"));

		return at;
	};

	for (const [name, path] of entries) {
		offsets.push([add(name), add(path)]);
	}

	const buf = Buffer.alloc(head + strings.length);
	buf.write("glibc-ld.so.cache1.1", 0, "latin1");
	buf.writeUInt32LE(entries.length, 20);
	buf.writeUInt32LE(strings.length, 24);
	offsets.forEach(([key, value], i) => {
		buf.writeInt32LE(0x3_03, 48 + 24 * i);
		buf.writeUInt32LE(key, 48 + 24 * i + 4);
		buf.writeUInt32LE(value, 48 + 24 * i + 8);
	});
	Buffer.from(strings).copy(buf, head);
	mkdirSync(join(sys, "etc"), { recursive: true });
	writeFileSync(join(sys, "etc/ld.so.cache"), old ? Buffer.concat([Buffer.from("ld.so-1.7.0\0\0\0\0\0"), buf]) : buf);
}

/** Puts a libstdc++ that defines up to GLIBCXX_have at sys/lib/<dir>, with an i386 copy listed first. */
function systemCxx(sys: string, have: string, old = false) {
	mkdirSync(join(sys, "lib/x64"), { recursive: true });
	mkdirSync(join(sys, "lib/i386"), { recursive: true });
	writeFileSync(
		join(sys, "lib/i386/libstdc++.so.6"),
		elfFile({ machine: 3, defines: ["GLIBCXX_3.4", "GLIBCXX_9.9.9"] }),
	);
	writeFileSync(
		join(sys, "lib/x64/libstdc++.so.6"),
		elfFile({ defines: ["GLIBCXX_3.4", `GLIBCXX_${have}`, "CXXABI_1.3"] }),
	);
	ldCache(
		sys,
		[
			["libc.so.6", "/lib/x64/libc.so.6"],
			["libstdc++.so.6", "/lib/i386/libstdc++.so.6"],
			["libstdc++.so.6", "/lib/x64/libstdc++.so.6"],
		],
		old,
	);
}

/** procRoot's NVIDIA module version file with the given first line. */
const driver = (line: string) => {
	mkdirSync(join(proc, "driver/nvidia"), { recursive: true });
	writeFileSync(join(proc, "driver/nvidia/version"), `${line}\nGCC version:  gcc version 13.3.0\n`);
};

const OPEN = (v: string) =>
	`NVRM version: NVIDIA UNIX Open Kernel Module for x86_64  ${v}  Release Build  (dvs-builder@x)  Wed Oct  7 2026`;

test("the CUDA major comes from a whole word of the file name, and other words are not read as one", () => {
	expect(cudaInName("llama-b12963-bin-ubuntu-cuda-12.8-x64.tar.gz")).toBe(12);
	expect(cudaInName("cudart-llama-b12963-bin-ubuntu-cuda-13.5-x64.tar.gz")).toBe(13);
	expect(cudaInName("tool-cuda12-linux.zip")).toBe(12);
	expect(cudaInName("tool_cuda_11.8_linux")).toBe(11);
	expect(cudaInName("torch-2.9.0+cu124-cp312-linux_x86_64.whl")).toBe(12);
	expect(cudaInName("koboldcpp-linux-x64-nocuda")).toBeNull();
	expect(cudaInName("koboldcpp-linux-x64")).toBeNull();
	expect(cudaInName("circuit-12-linux")).toBeNull();
	expect(cudaInName("cudart-only.tar.gz")).toBeNull();
	expect(rocmInName("llama-b12963-bin-ubuntu-rocm-10.0-x64.tar.gz")).toBe(true);
	expect(rocmInName("sd-master-ca21536-bin-Linux-Ubuntu-24.04-x86_64-rocm-10.1.0.zip")).toBe(true);
	expect(rocmInName("koboldcpp_rocm")).toBe(true);
	expect(rocmInName("ollama-linux-amd64.tar.zst")).toBe(false);
	expect(rocmInName("procmail-3.24.tar.gz")).toBe(false);
});

test("the NVIDIA driver is read from both module headers, and no module is no answer", () => {
	expect(nvidiaDriver(proc)).toBeNull();
	driver(OPEN("580.196.07"));
	expect(nvidiaDriver(proc)).toBe("580.196.07");
	driver("NVRM version: NVIDIA UNIX x86_64 Kernel Module  470.256.02  Thu May  2 14:37:44 UTC 2024");
	expect(nvidiaDriver(proc)).toBe("470.256.02");
});

test("a CUDA build is refused below its major's driver floor, and passes at it or with no NVIDIA module", () => {
	const ctx = {
		run: strictRun(() => undefined).run,
		procRoot: proc,
		sysRoot: t.dir,
		log: (l: string) => lines.push(l),
	};

	const name = { name: "llama-b1-bin-ubuntu-cuda-12.8-x64.tar.gz" };

	expect(gpuMismatch(app, ctx, name)).toBeNull();
	expect(lines).toEqual(["Pre-flight: built for CUDA 12, NVIDIA driver not loaded, so not checked"]);
	driver(OPEN("470.256.02"));
	expect(gpuMismatch(app, ctx, name)).toBe(
		"Bat 0.25.0 is built for CUDA 12, which needs NVIDIA driver 525 or newer; this computer runs 470.256.02, so nothing was installed. Update the NVIDIA driver with the system's updater and restart, then update Bat again.",
	);
	// The major can come from the libraries it links instead of the name.
	expect(gpuMismatch(app, ctx, { needed: ["libc.so.6", "libcudart.so.13"] })).toContain(
		"CUDA 13, which needs NVIDIA driver 580",
	);
	driver(OPEN("525.60.13"));
	expect(gpuMismatch(app, ctx, name)).toBeNull();
	// A major with no known floor, and a plain build, pass.
	driver(OPEN("300.1"));
	expect(gpuMismatch(app, ctx, { name: "tool-cuda-14.0-x64" })).toBeNull();
	expect(gpuMismatch(app, ctx, { name: "tool-x64.tar.gz", needed: ["libc.so.6"] })).toBeNull();
});

test("a ROCm build is refused without /dev/kfd and passes with it", () => {
	const ctx = { run: strictRun(() => undefined).run, procRoot: proc, sysRoot: t.dir, log: () => {} };
	expect(gpuMismatch(app, ctx, { name: "llama-b1-bin-ubuntu-rocm-10.0-x64.tar.gz" })).toBe(
		"Bat 0.25.0 is built for AMD's ROCm, and this computer has no ROCm graphics driver, so nothing was installed. Set up ROCm first, or point the table's asset pattern at a build without ROCm, then update Bat again.",
	);
	expect(gpuMismatch(app, ctx, { needed: ["libamdhip64.so.7"] })).not.toBeNull();
	mkdirSync(join(t.dir, "dev"));
	writeFileSync(join(t.dir, "dev/kfd"), "");
	expect(gpuMismatch(app, ctx, { name: "llama-b1-bin-ubuntu-rocm-10.0-x64.tar.gz" })).toBeNull();
});

test("a program built for another architecture is refused, static or not", async () => {
	const { run, calls } = glibc(ok("glibc 2.39\n"));
	const file = prog("arm", { machine: 183 });
	expect(await cannotRun([file], app, { run, log: () => {} })).toBe(
		"Bat 0.25.0 is built for aarch64 computers, and this one is x86_64, so nothing was installed. Point the table's asset pattern at the x86_64 file, then update Bat again.",
	);
	expect(await cannotRun([file], app, { run, arch: "aarch64", log: () => {} })).toBeNull();
	// A machine Upkeep does not run on is unknown and passes.
	expect(await cannotRun([prog("s390", { machine: 22 })], app, { run, log: () => {} })).toBeNull();
	expect(calls).toEqual([]);
});

test("the libraries a program links from the download are read too, through $ORIGIN, and a plugin is not", async () => {
	cpu(V3);
	const ld = loader();
	const { run } = glibc(ok("glibc 2.39\n"));
	mkdirSync(join(t.dir, "bin"));
	mkdirSync(join(t.dir, "lib"));
	const main = join(t.dir, "bin/sd-cli");
	writeFileSync(
		main,
		elfFile({ interp: ld, versions: ["GLIBC_2.38"], needed: ["libsd.so", "libc.so.6"], runpath: "$ORIGIN/../lib" }),
	);
	writeFileSync(join(t.dir, "lib/libsd.so"), elfFile({ versions: ["GLIBC_2.34"], needed: ["libggml.so.1"] }));
	writeFileSync(join(t.dir, "lib/libggml.so.1"), elfFile({ versions: ["GLIBC_2.43"], needed: ["libsd.so"] }));
	// A backend plugin the program opens itself: nothing links it, so its needs are not the program's.
	writeFileSync(
		join(t.dir, "lib/libggml-vulkan.so"),
		elfFile({ versions: ["GLIBC_2.99"], needed: ["libvulkan.so.1"] }),
	);
	const ctx = { run, procRoot: proc, sysRoot: t.dir, log: (l: string) => lines.push(l) };
	expect(await cannotRun([main], app, ctx)).toBe(
		"Bat 0.25.0 needs glibc 2.43; this system has 2.39, so nothing was installed.",
	);
	expect(lines.length).toBe(3);
	writeFileSync(join(t.dir, "lib/libggml.so.1"), elfFile({ versions: ["GLIBC_2.34"], needed: ["libcudart.so.12"] }));
	driver(OPEN("470.256.02"));
	expect(await cannotRun([main], app, ctx)).toContain("is built for CUDA 12");
});

test("a program that needs a newer libstdc++ than the system's is refused, unless the download carries its own", async () => {
	const { run } = glibc(ok("glibc 2.39\n"));
	const sys = join(t.dir, "sys");
	systemCxx(sys, "3.4.30");
	const ctx = { run, procRoot: proc, sysRoot: sys, log: () => {} };
	const file = prog("sd", { versions: ["GLIBC_2.34", "GLIBCXX_3.4.32", "CXXABI_1.3.15"], needed: ["libstdc++.so.6"] });
	expect(await cannotRun([file], app, ctx)).toBe(
		"Bat 0.25.0 needs the C++ library libstdc++ at GLIBCXX_3.4.32; this system has GLIBCXX_3.4.30, so nothing was installed. Update the system to a release with a newer libstdc++, then update Bat again.",
	);
	expect(await cannotRun([prog("old", { versions: ["GLIBCXX_3.4.29"] })], app, ctx)).toBeNull();
	// The old cache format, with the new one after it, reads the same.
	systemCxx(sys, "3.4.33", true);
	expect(await cannotRun([file], app, ctx)).toBeNull();
	systemCxx(sys, "3.4.30");
	writeFileSync(join(t.dir, "libstdc++.so.6"), elfFile({ defines: ["GLIBCXX_3.4.33"] }));
	expect(await cannotRun([file], app, ctx)).toBeNull();
});

test("the system's library comes from the loader's cache for this arch, and no cache is no answer", () => {
	const sys = join(t.dir, "sys");
	expect(systemLibrary("libstdc++.so.6", "x86_64", sys)).toBeNull();
	systemCxx(sys, "3.4.33");
	expect(systemLibrary("libstdc++.so.6", "x86_64", sys)?.glibcxxDefined).toBe("3.4.33");
	expect(systemLibrary("libstdc++.so.6", "aarch64", sys)).toBeNull();
	expect(systemLibrary("libvulkan.so.1", "x86_64", sys)).toBeNull();
	writeFileSync(join(sys, "etc/ld.so.cache"), "not a cache");
	expect(systemLibrary("libstdc++.so.6", "x86_64", sys)).toBeNull();
});

test("a bundled library that names a loader this system lacks does not refuse the program", async () => {
	prog("libqt.so.6", { interp: "/nowhere/ld.so" });
	const main = prog("main", { interp: loader(), needed: ["libqt.so.6"] });
	const ctx = { run: glibc(ok("glibc 2.39\n")).run, procRoot: proc, log: () => undefined };
	expect(await cannotRun([main], app, ctx)).toBeNull();
	expect(await cannotRun([prog("other", { interp: "/nowhere/ld.so" })], app, ctx)).toContain("/nowhere/ld.so");
});
