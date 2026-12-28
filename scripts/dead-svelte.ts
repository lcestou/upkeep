/**
 * Find declarations in the scripts of .svelte files that nothing in their file refers to.
 *
 * fallow follows imports between files and oxlint reads a component's script without its
 * template, so neither can tell that a function declared in a component is never called. This
 * script can: it counts every mention of a name in the whole file, template and comments
 * included, and reports a declaration whose name appears nowhere outside its own statement.
 *
 * Only declarations that cannot have a side effect are considered: functions, arrow functions,
 * literals, `$state` and `$derived` values, and import bindings. Exported declarations are a
 * component's public API and are left alone. A name that is only mentioned in a comment counts
 * as used, so the check errs towards keeping code.
 *
 * Usage:
 *   bun scripts/dead-svelte.ts            report, exit 1 when anything is found
 *   bun scripts/dead-svelte.ts --write    remove what it finds, repeating until nothing is left
 *   bun scripts/dead-svelte.ts a.svelte   check the given files instead of everything under src/
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AST } from "svelte/compiler";
import { parse } from "svelte/compiler";

/** One top-level statement of a script block, and the two kinds this check looks into. */
type Statement = AST.Script["content"]["body"][number];

type ImportDeclaration = Extract<Statement, { type: "ImportDeclaration" }>;

type Expression = NonNullable<Extract<Statement, { type: "VariableDeclaration" }>["declarations"][number]["init"]>;

/** A stretch of a file to delete, and the name it declares. */
interface Cut {
	start: number;
	end: number;
	name: string;
}

/** Every .svelte file under a directory, depth first. */
function svelteFilesUnder(directory: string): Array<string> {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name);

		if (entry.isDirectory()) {
			return svelteFilesUnder(path);
		}

		return entry.name.endsWith(".svelte") ? [path] : [];
	});
}

/** How many times `name` appears in `text` as a whole identifier, not as a property after a dot. */
function mentions(text: string, name: string): number {
	const escaped = name.replaceAll("$", String.raw`\$`);
	// `...name` (spread) is a use; `object.name` is a property of something else.
	const pattern = new RegExp(`(?<![\\w$])(?<!(?<!\\.\\.)\\.)${escaped}(?![\\w$])`, "g");

	return text.match(pattern)?.length ?? 0;
}

/** Whether a parsed node carries its offsets. Svelte's parser sets both, but the ESTree types it reuses leave them off. */
function hasRange<T extends object>(node: T): node is T & { start: number; end: number } {
	return "start" in node && "end" in node && Number.isInteger(node.start) && Number.isInteger(node.end);
}

/** Where a node starts and ends in the file; throws when the parser stops saying, so a cut is never guessed. */
function rangeOf(node: object): { start: number; end: number } {
	if (!hasRange(node)) {
		throw new Error("Svelte's parser gave a node no start and end offsets.");
	}

	return node;
}

/** Whether an expression is `x as T` or `x satisfies T`, which the parser reports and the ESTree types do not know. */
function isTypeWrapper(node: Expression): node is Expression & { expression: Expression } {
	const type: string = node.type;

	return type === "TSAsExpression" || type === "TSSatisfiesExpression";
}

/** Whether an initializer can be dropped without changing what runs. */
function isInert(initializer: Expression | null | undefined, text: string): boolean {
	if (!initializer) {
		return true;
	}

	if (isTypeWrapper(initializer)) {
		return isInert(initializer.expression, text);
	}

	switch (initializer.type) {
		case "ArrowFunctionExpression":
		case "FunctionExpression":
		case "Literal":
			return true;

		case "TemplateLiteral":
			return initializer.expressions.length === 0;

		case "CallExpression": {
			const { start, end } = rangeOf(initializer.callee);

			return ["$state", "$state.raw", "$derived", "$derived.by"].includes(text.slice(start, end));
		}

		default:
			return false;
	}
}

/**
 * The name a function or single-variable statement declares, when it is one this check covers. An exported one is
 * wrapped in an export statement, so it has no name here and is left alone.
 */
function declaredName(statement: Statement, text: string): string | undefined {
	if (statement.type === "FunctionDeclaration") {
		return statement.id.name;
	}

	if (statement.type !== "VariableDeclaration") {
		return undefined;
	}

	const [declaration, ...others] = statement.declarations;

	if (!declaration || others.length > 0 || declaration.id.type !== "Identifier") {
		return undefined;
	}

	return isInert(declaration.init, text) ? declaration.id.name : undefined;
}

/** Where a statement starts once the comment lines directly above it are included. */
function startWithComments(text: string, start: number): number {
	let lineStart = text.lastIndexOf("\n", start - 1) + 1;

	while (lineStart > 0) {
		const previousStart = text.lastIndexOf("\n", lineStart - 2) + 1;
		const previous = text.slice(previousStart, lineStart - 1).trim();
		const isComment = previous.startsWith("//") || previous.startsWith("/*") || previous.startsWith("*");

		if (!isComment) {
			break;
		}

		lineStart = previousStart;
	}

	return lineStart;
}

/** The unused import bindings of one import statement. An import kept for its side effect alone has none. */
function deadImports(statement: ImportDeclaration, text: string): Array<Cut> {
	const { start: from, end: to } = rangeOf(statement);
	const own = text.slice(from, to);
	const bindings = statement.specifiers;
	const dead = bindings.filter(({ local }) => mentions(text, local.name) - mentions(own, local.name) === 0);

	if (dead.length === 0) {
		return [];
	}

	if (dead.length === bindings.length) {
		return [{ start: from, end: to, name: `import ${dead.map(({ local }) => local.name).join(", ")}` }];
	}

	// A default or namespace binding beside a used one stays: only a name inside the braces can be cut alone.
	return dead
		.filter((binding) => binding.type === "ImportSpecifier")
		.map((binding) => {
			// Take the binding together with the comma after it, or the one before when it is last.
			let { start, end } = rangeOf(binding);
			const after = text.slice(end).match(/^\s*,[ \t]*/);
			const before = text.slice(0, start).match(/,\s*$/);

			if (after) {
				end += after[0].length;
			} else if (before) {
				start -= before[0].length;
			}

			return { start, end, name: `import ${binding.local.name}` };
		});
}

/** Everything unused in one file's script blocks. */
function findDead(text: string): Array<Cut> {
	const root = parse(text, { modern: true });
	const cuts: Array<Cut> = [];

	for (const script of [root.instance, root.module]) {
		if (!script) {
			continue;
		}

		for (const statement of script.content.body) {
			if (statement.type === "ImportDeclaration") {
				cuts.push(...deadImports(statement, text));
				continue;
			}

			const name = declaredName(statement, text);

			if (name === undefined) {
				continue;
			}

			const { start, end } = rangeOf(statement);

			if (mentions(text, name) - mentions(text.slice(start, end), name) > 0) {
				continue;
			}

			cuts.push({ start, end, name });
		}
	}

	return cuts;
}

/** The file's text with the cuts taken out, whole lines where a cut leaves a line empty. */
function applyCuts(text: string, cuts: Array<Cut>): string {
	let result = text;
	// Two unused names side by side both claim the comma between them; the one already cut has taken it.
	let taken = text.length;

	for (const cut of cuts.toSorted((a, b) => b.start - a.start)) {
		const isImportBinding = cut.name.startsWith("import ") && result[cut.end] !== ";";
		let start = isImportBinding ? cut.start : startWithComments(result, cut.start);
		let end = Math.min(cut.end, taken);

		taken = cut.start;

		if (result[end] === ";") {
			end++;
		}

		const lineStart = result.lastIndexOf("\n", start - 1) + 1;
		// The last line of a file with no final newline ends at the end of the text.
		const newline = result.indexOf("\n", end);
		const lineEnd = newline === -1 ? result.length : newline;
		const rest = result.slice(lineStart, start) + result.slice(end, lineEnd);

		if (rest.trim() === "") {
			start = lineStart;
			end = newline === -1 ? lineEnd : lineEnd + 1;

			// one blank line less, so a removed block does not leave two in a row
			if (result[end] === "\n" && result[start - 2] === "\n") {
				end++;
			}
		}

		result = result.slice(0, start) + result.slice(end);
	}

	return result;
}

const args = process.argv.slice(2);
const shouldWrite = args.includes("--write");
const named = args.filter((arg) => arg !== "--write");
const files = named.length > 0 ? named : svelteFilesUnder("src");

let total = 0;

for (const file of files) {
	let text = readFileSync(file, "utf8");
	const found: Array<string> = [];

	// Removing one declaration can leave another without a caller, so go round until it settles.
	for (let round = 0; round < 30; round++) {
		const cuts = findDead(text);

		if (cuts.length === 0) {
			break;
		}

		found.push(...cuts.map((cut) => cut.name));

		if (!shouldWrite) {
			break;
		}

		text = applyCuts(text, cuts);
	}

	if (found.length === 0) {
		continue;
	}

	total += found.length;
	console.log(`${file}: ${found.join(", ")}`);

	if (shouldWrite) {
		writeFileSync(file, text);
	}
}

if (total === 0) {
	console.log("dead-svelte: nothing unused");
} else if (shouldWrite) {
	console.log(`dead-svelte: removed ${total}`);
} else {
	console.log(`dead-svelte: ${total} unused. Run with --write to remove them.`);
	process.exitCode = 1;
}
