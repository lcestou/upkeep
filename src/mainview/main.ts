import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/archivo/wdth-italic.css";
import "@fontsource-variable/martian-mono/wdth.css";
import "./app.css";
import { mount } from "svelte";
import App from "./App.svelte";
import { watchInput } from "./lib/input";

const target = document.getElementById("app");

if (!target) {
	throw new Error("index.html has no #app element.");
}

watchInput(document.documentElement, window);

mount(App, { target });
