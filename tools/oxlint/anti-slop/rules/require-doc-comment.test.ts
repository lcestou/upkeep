import { RuleTester } from "oxlint/plugins-dev";

import { requireDocCommentRule } from "./require-doc-comment.ts";

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } });
const error = { messageId: "missing" };

tester.run("anti-slop/require-doc-comment", requireDocCommentRule, {
	valid: [
		"/** Adds one. */\nfunction inc(n: number) { return n + 1; }",
		"/** Adds one. */\nexport function inc(n: number) { return n + 1; }",
		"/** Adds one. */\nexport default function inc(n: number) { return n + 1; }",
		"/** Adds one. */\nconst inc = (n: number) => n + 1;",
		"/** Adds one. */\nexport const inc = function (n: number) { return n + 1; };",
		// A line comment between the doc comment and the function is allowed.
		"/** Reads it. */\n// SAFETY: the file is ours.\nfunction read() { return 1; }",
		"/** A box. */\nclass Box {\n\t/** Its size. */\n\tsize() { return 1; }\n}",
		// An optional method without a body is a type.
		"/** A shape. */\ndeclare class Shape {\n\tarea(): number;\n}",
		// Nested functions, callbacks and plain consts are explained by what holds them.
		"/** Outer. */\nfunction outer() { function inner() { return 1; } return inner(); }",
		"[1, 2].map((n) => n + 1);",
		"const limit = 3;",
		"/** Makes g. */\nfunction f() { const g = () => 1; return g; }",
	],
	invalid: [
		{ code: "function inc(n: number) { return n + 1; }", errors: [error] },
		{ code: "export function inc(n: number) { return n + 1; }", errors: [error] },
		{ code: "const inc = (n: number) => n + 1;", errors: [error] },
		{ code: "export const inc = function (n: number) { return n + 1; };", errors: [error] },
		// A line comment is not a doc comment, and neither is a plain block comment.
		{ code: "// Adds one.\nfunction inc(n: number) { return n + 1; }", errors: [error] },
		{ code: "/* Adds one. */\nfunction inc(n: number) { return n + 1; }", errors: [error] },
		{ code: "class Box {}", errors: [error] },
		{ code: "/** A box. */\nclass Box {\n\tsize() { return 1; }\n}", errors: [error] },
	],
});
