import { expect, test } from "bun:test";
import { applyAcceleration, EGL_VENDORS, MESA_EGL, NO_COMPOSITING, SET_BY_UPKEEP } from "./compositing";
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
	expect(applyAcceleration(() => false, env, MESA_EGL)).toBe(false);
	expect(env.vars.get(NO_COMPOSITING)).toBe("1");
	expect(env.vars.get("WEBKIT_DISABLE_DMABUF_RENDERER")).toBe("1");
	expect(env.vars.get("GDK_GL")).toBe("disable");
	expect(env.vars.get(EGL_VENDORS)).toBe(MESA_EGL);
	expect(env.vars.get(SET_BY_UPKEEP)).toBe(`${NO_COMPOSITING},WEBKIT_DISABLE_DMABUF_RENDERER,GDK_GL,${EGL_VENDORS}`);
});

test("with no Mesa EGL file, EGL is left to glvnd: with none at all WebKit would draw a blank page", () => {
	const env = fakeEnv();
	applyAcceleration(() => false, env, null);
	expect(env.vars.has(EGL_VENDORS)).toBe(false);
	expect(env.vars.get(NO_COMPOSITING)).toBe("1");
});

test("a switch the person set is left as it is, and stays theirs at the next start", () => {
	const env = fakeEnv({ GDK_GL: "always", [EGL_VENDORS]: "/opt/my.json" });
	applyAcceleration(() => false, env, MESA_EGL);
	expect(env.vars.get("GDK_GL")).toBe("always");
	expect(env.vars.get(EGL_VENDORS)).toBe("/opt/my.json");
	expect(env.vars.get(SET_BY_UPKEEP)).toBe(`${NO_COMPOSITING},WEBKIT_DISABLE_DMABUF_RENDERER`);
	// The restart after Upkeep's own update starts from this environment and the setting is now on.
	expect(applyAcceleration(() => true, env, MESA_EGL)).toBe(true);
	expect(Object.fromEntries(env.vars)).toEqual({ GDK_GL: "always", [EGL_VENDORS]: "/opt/my.json" });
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
	expect(stillOff.vars.get(SET_BY_UPKEEP)).toBe(`${NO_COMPOSITING},WEBKIT_DISABLE_DMABUF_RENDERER,GDK_GL`);
});
