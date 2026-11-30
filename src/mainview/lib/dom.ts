// What an event's target is, read from the node itself rather than with instanceof, which a node from another frame
// fails. The checks are what instanceof answered for a node of this page.

const ELEMENT_NODE = 1;
const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";

/** True for a node in the page: an element or text, not the window or nothing. */
export function isNode(target: EventTarget | null): target is Node {
	return target !== null && "nodeType" in target;
}

/** True for an element of any kind, an SVG icon inside a button included. */
export function isElement(target: EventTarget | null): target is Element {
	return isNode(target) && target.nodeType === ELEMENT_NODE;
}

/** True for an HTML element; an SVG or MathML element is not one, as instanceof HTMLElement said. */
export function isHtmlElement(target: EventTarget | null): target is HTMLElement {
	return isElement(target) && target.namespaceURI === HTML_NAMESPACE;
}

/** True for a text box or a drop-down, where a key is typing rather than a shortcut. */
export function isTypingField(target: EventTarget | null): boolean {
	return isHtmlElement(target) && (target.localName === "input" || target.localName === "select");
}
