import { printable } from "../engine/printable";

// The one place the main process and the command line write to the console. Log lines stay English.

/** Writes one line to standard output, where a terminal or the journal keeps it, with nothing in it that acts there. */
export function logLine(line: string): void {
	console.log(printable(line));
}

/**
 * Writes `<what>: <error>` to standard error. The error goes to the console as it is, not as text, so an Error prints
 * with its stack as before.
 */
export function logError(what: string, cause: unknown): void {
	console.error(`${what}:`, cause);
}
