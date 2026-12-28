import { expect, test } from "bun:test";
import { printable } from "./printable";

test("progress drawn with carriage returns stays readable, and hides nothing", () => {
	expect(printable("get 1%\rget 99%\r\nall there\r")).toBe("get 1% get 99%\nall there");
	expect(printable("rm -rf ~\rls\u001b[2K")).toBe(String.raw`rm -rf ~ ls\u001b[2K`);
});

test("a compiler's colours leave no litter in the log", () => {
	expect(printable("\u001b[01m\u001b[Kfoo.c:1:\u001b[m\u001b[K error\u001b(B")).toBe("foo.c:1: error");
});
