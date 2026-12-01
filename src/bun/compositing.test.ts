import { expect, test } from "bun:test";
import { applyAcceleration, NO_COMPOSITING, SET_BY_UPKEEP } from "./compositing";
import type { CEnvAccess } from "./compositing";

/** A C environment held in a map, starting with the given variables. */
function fakeEnv(start: Record<string, string> = {}): CEnvAccess & { vars: Map<string, string> } {
	const vars = new Map(Object.entries(start));

	return {
		vars,
		get: (name) => vars.get(name) ?? null,
		set: (name, value) => {
			vars.set(name, value);

			return true;
		},
		unset: (name) => {
			vars.delete(name);
		},
	};
}

test("off with nothing set: every graphics-card path is switched off, and the marker names them", () => {
	const env = fakeEnv();
	expect(applyAcceleration(() => false, env)).toBe(false);
	expect(env.vars.get(NO_COMPOSITING)).toBe("1");
	expect(env.vars.get("WEBKIT_DISABLE_DMABUF_RENDERER")).toBe("1");
	expect(env.vars.get(SET_BY_UPKEEP)).toBe(`${NO_COMPOSITING},WEBKIT_DISABLE_DMABUF_RENDERER`);
});

test("a switch the person set is left as it is, and stays theirs at the next start", () => {
	const env = fakeEnv({ WEBKIT_DISABLE_DMABUF_RENDERER: "0" });
	applyAcceleration(() => false, env);
	expect(env.vars.get("WEBKIT_DISABLE_DMABUF_RENDERER")).toBe("0");
	expect(env.vars.get(SET_BY_UPKEEP)).toBe(NO_COMPOSITING);
	// The restart after Upkeep's own update starts from this environment and the setting is now on.
	expect(applyAcceleration(() => true, env)).toBe(true);
	expect(Object.fromEntries(env.vars)).toEqual({ WEBKIT_DISABLE_DMABUF_RENDERER: "0" });
});

test("on: the environment is left as it is", () => {
	const env = fakeEnv();
	expect(applyAcceleration(() => true, env)).toBe(true);
	expect(env.vars.size).toBe(0);
});

test("a compositing variable the person set is never changed", () => {
	const own = fakeEnv({ [NO_COMPOSITING]: "0" });
	applyAcceleration(() => false, own);
	expect(own.vars.get(NO_COMPOSITING)).toBe("0");
	const forced = fakeEnv({ WEBKIT_FORCE_COMPOSITING_MODE: "1" });
	applyAcceleration(() => false, forced);
	expect(forced.vars.has(NO_COMPOSITING)).toBe(false);
});

test("a setting that cannot be read counts as off", () => {
	const env = fakeEnv();

	const unreadable = () => {
		throw new Error("state.json: permission denied");
	};

	expect(applyAcceleration(unreadable, env)).toBe(false);
	expect(env.vars.get(NO_COMPOSITING)).toBe("1");
});

test("a value an earlier Upkeep set is its own, not the person's: the new copy follows the setting", () => {
	const turnedOn = fakeEnv({ [NO_COMPOSITING]: "1", [SET_BY_UPKEEP]: "1" });
	expect(applyAcceleration(() => true, turnedOn)).toBe(true);
	expect(turnedOn.vars.size).toBe(0);
	const stillOff = fakeEnv({ [NO_COMPOSITING]: "1", [SET_BY_UPKEEP]: "1" });
	applyAcceleration(() => false, stillOff);
	expect(stillOff.vars.get(NO_COMPOSITING)).toBe("1");
	expect(stillOff.vars.get(SET_BY_UPKEEP)).toBe(`${NO_COMPOSITING},WEBKIT_DISABLE_DMABUF_RENDERER`);
});

test("a marker naming anything but Upkeep's own switches unsets only those switches", () => {
	const env = fakeEnv({
		[SET_BY_UPKEEP]: `PATH,${NO_COMPOSITING},HOME`,
		PATH: "/usr/bin",
		HOME: "/home/someone",
		[NO_COMPOSITING]: "1",
	});

	expect(applyAcceleration(() => true, env)).toBe(true);
	expect(Object.fromEntries(env.vars)).toEqual({ PATH: "/usr/bin", HOME: "/home/someone" });
});
