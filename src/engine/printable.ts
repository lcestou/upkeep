// oxlint-disable no-control-regex -- control characters are what these find
/** The colour and weight codes a build tool prints; dropped, since they say nothing in a file or a plain line. */
const COLOUR = /\u001b(?:\[(?:[\d;:]*m|K)|\(B)/g;

/** Control characters but tab and newline, and the ones that turn the reading direction of what follows. */
const ACTS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
// oxlint-enable no-control-regex

/**
 * Text from outside (a release's file name, a table of an imported list, a tool's output) for a terminal or a log: a
 * character that would act there, such as one that wipes the line above, is written out as \u001b, so nothing a person
 * reads before saying yes can be hidden. A line of JSON keeps its meaning, as that is JSON's own way to write one. A
 * carriage return is a space, and nothing at a line's end: every step of a tool's progress stays readable.
 */
export function printable(text: string): string {
	return text
		.replaceAll(COLOUR, "")
		.replaceAll(/\r(?=\n|$)/g, "")
		.replaceAll("\r", " ")
		.replaceAll(ACTS, (c) => String.raw`\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
