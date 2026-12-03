import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { elfNeeds, versionAbove } from "./elf";
import { elfFile, tempHome } from "./testkit";
import type { ElfFixture } from "./testkit";

let t: ReturnType<typeof tempHome>;

beforeEach(() => {
	t = tempHome("elf");
});

afterEach(() => t.cleanup());

/** elfNeeds of a crafted file written into the test's temp dir. */
function read(f: ElfFixture | Uint8Array) {
	const file = join(t.dir, "prog");
	writeFileSync(file, ArrayBuffer.isView(f) ? f : elfFile(f));

	return elfNeeds(file);
}

const full: ElfFixture = {
	interp: "/lib64/ld-linux-x86-64.so.2",
	versions: ["GLIBC_2.2.5", "GLIBC_2.39", "GLIBC_2.4", "GLIBC_PRIVATE", "GLIBC_ABI_DT_RELR"],
	isa: 0b0101,
};

test("reads the loader, the highest glibc and the ISA level of a 64-bit little-endian program", () => {
	expect(read(full)).toMatchObject({ glibc: "2.39", x86Level: 3, interp: "/lib64/ld-linux-x86-64.so.2" });
});

test("reads a 32-bit big-endian program the same way", () => {
	expect(read({ ...full, wide: false, little: false })).toMatchObject({
		glibc: "2.39",
		x86Level: 3,
		interp: "/lib64/ld-linux-x86-64.so.2",
	});
});

test("finds the ISA note in a plain note segment, and reads it only for x86-64", () => {
	expect(read({ isa: 0b1111, plainNote: true })?.x86Level).toBe(4);
	expect(read({ isa: 0b1111, machine: 183 })?.x86Level).toBeNull();
});

test("a static program needs nothing, and a program with no sections gives no glibc", () => {
	expect(read({})).toMatchObject({ glibc: null, x86Level: null, interp: null });
	expect(read({ interp: "/lib/ld-musl-x86_64.so.1" })).toMatchObject({
		glibc: null,
		x86Level: null,
		interp: "/lib/ld-musl-x86_64.so.1",
	});
});

test("a file that is not ELF, has a cut header or is missing reads as nothing", () => {
	expect(read(new TextEncoder().encode("#!/bin/sh\necho hi\n"))).toBeNull();
	expect(read(elfFile(full).slice(0, 40))).toBeNull();
	// Cut inside the sections: the header and the loader are whole, the glibc needs are gone.
	expect(read(elfFile(full).slice(0, 600))).toMatchObject({
		glibc: null,
		x86Level: 3,
		interp: "/lib64/ld-linux-x86-64.so.2",
	});
	expect(elfNeeds(join(t.dir, "absent"))).toBeNull();
});

test("versions compare part by part as numbers", () => {
	expect(versionAbove("2.39", "2.4")).toBe(true);
	expect(versionAbove("2.4", "2.39")).toBe(false);
	expect(versionAbove("2.35", "2.35")).toBe(false);
	expect(versionAbove("2.35.1", "2.35")).toBe(true);
});

test("a weak glibc need is left out of the highest", () => {
	expect(read({ versions: ["GLIBC_2.17", "GLIBC_2.39"], weak: ["GLIBC_2.39"] })?.glibc).toBe("2.17");
	expect(read({ versions: ["GLIBC_2.39"], weak: ["GLIBC_2.39"] })?.glibc).toBeNull();
});

test("a damaged string table leaves the glibc unknown and the loader and ISA note still read", () => {
	expect(read({ ...full, stringsAt: 1_000_000 })).toMatchObject({
		glibc: null,
		x86Level: 3,
		interp: "/lib64/ld-linux-x86-64.so.2",
	});
});

test("a version count past the section's end reads the entries that are there", () => {
	expect(read({ ...full, count: 60_000 })).toMatchObject({
		glibc: "2.39",
		x86Level: 3,
		interp: "/lib64/ld-linux-x86-64.so.2",
	});
});

test("reads the libraries a program links, its search path and the versions it defines", () => {
	expect(read({ needed: ["libsd.so", "libc.so.6"], runpath: "$ORIGIN:$ORIGIN/../lib" })).toMatchObject({
		needed: ["libsd.so", "libc.so.6"],
		runpath: ["$ORIGIN", "$ORIGIN/../lib"],
		glibcxxDefined: null,
	});
	expect(read({ wide: false, little: false, needed: ["libm.so.6"] })?.needed).toEqual(["libm.so.6"]);
	expect(read({ defines: ["libstdc++.so.6", "GLIBCXX_3.4", "GLIBCXX_3.4.33", "CXXABI_1.3"] })?.glibcxxDefined).toBe(
		"3.4.33",
	);
	expect(read({ versions: ["GLIBC_2.34", "GLIBCXX_3.4.32", "GLIBCXX_3.4.9"] })).toMatchObject({
		glibc: "2.34",
		glibcxx: "3.4.32",
	});
	expect(read({})).toMatchObject({ needed: [], runpath: [], glibcxx: null, machine: 62 });
});
