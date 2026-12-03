import { RuleTester } from "oxlint/plugins-dev";

import { requireFieldLabelRule } from "./require-field-label.ts";

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: "tsx" } } });
const error = { messageId: "unnamed" };

tester.run("anti-slop/require-field-label", requireFieldLabelRule, {
	valid: [
		'const a = <input aria-label="Search" />;',
		'const a = <input aria-labelledby="search-title" />;',
		'const a = <input id="search" placeholder="Search" />;',
		"const a = <label>Search <input /></label>;",
		"const a = <label><span>Search</span><div><textarea /></div></label>;",
		'const a = <select aria-label="Language"><option>en</option></select>;',
		// Field types nobody reads a name for.
		'const a = <input type="hidden" />;',
		'const a = <input type="file" />;',
		'const a = <input type="submit" />;',
		'const a = <input type="button" />;',
		'const a = <input type="reset" />;',
		'const a = <input type="image" />;',
		// The same type written as an expression.
		'const a = <input type={"hidden"} />;',
		// A spread may carry the name.
		"const a = <input {...props} />;",
		// Not a form field, or not a plain element name.
		"const a = <button>Go</button>;",
		"const a = <Field.Input />;",
	],
	invalid: [
		{ code: 'const a = <input placeholder="Search" />;', errors: [error] },
		{ code: "const a = <input />;", errors: [error] },
		{ code: 'const a = <input type="text" />;', errors: [error] },
		{ code: 'const a = <input type={"text"} />;', errors: [error] },
		// A type only known at run time could be anything, so the field still needs a name.
		{ code: "const a = <input type={kind} />;", errors: [error] },
		{ code: "const a = <textarea />;", errors: [error] },
		{ code: "const a = <select><option>en</option></select>;", errors: [error] },
		// A label beside the field, not around it, does not name it.
		{ code: "const a = <div><label>Search</label><input /></div>;", errors: [error] },
	],
});
