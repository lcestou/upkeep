import { expect, test } from "bun:test";
import { isElement, isHtmlElement, isNode, isTypingField } from "./dom";

const HTML = "http://www.w3.org/1999/xhtml";

/** A stand-in for a node, with only the fields the checks read. */
function node(fields: { nodeType: number; namespaceURI?: string; localName?: string }): EventTarget {
	return Object.assign(new EventTarget(), fields);
}

test("the window and nothing are not nodes; text is a node but not an element", () => {
	expect(isNode(null)).toBe(false);
	expect(isNode(node({ nodeType: 3 }))).toBe(true);
	expect(isElement(node({ nodeType: 3 }))).toBe(false);
	// An event target with none of a node's fields, as the window is to these checks.
	expect(isNode(new EventTarget())).toBe(false);
});

test("an SVG element is an element but not an HTML element", () => {
	const svg = node({ nodeType: 1, namespaceURI: "http://www.w3.org/2000/svg", localName: "svg" });

	expect(isElement(svg)).toBe(true);
	expect(isHtmlElement(svg)).toBe(false);
});

test("only an input or a select is a typing field", () => {
	expect(isTypingField(node({ nodeType: 1, namespaceURI: HTML, localName: "input" }))).toBe(true);
	expect(isTypingField(node({ nodeType: 1, namespaceURI: HTML, localName: "select" }))).toBe(true);
	expect(isTypingField(node({ nodeType: 1, namespaceURI: HTML, localName: "button" }))).toBe(false);
	expect(isTypingField(null)).toBe(false);
});
