/**
 * wuchale's loader for the view's catalogs (main.loader.svelte.js, rewritten by wuchale at each extraction and build,
 * kept in git). Built code reads the strings through it; the language is switched with `loadLocale` and
 * `commitLocale` from `wuchale/load-utils` (lib/language.svelte.ts), never here.
 */
import type { Runtime } from "wuchale/runtime";

export function getRuntime(loadID?: number): Runtime;
export function getRuntimeRx(loadID?: number): Runtime;
