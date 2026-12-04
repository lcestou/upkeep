import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/archivo/wdth-italic.css";
import "@fontsource-variable/martian-mono/wdth.css";
import "./app.css";
import { mount } from "svelte";
import App from "./App.svelte";
import { watchInput } from "./lib/input";
import { showLanguage } from "./lib/language.svelte";

const target = document.getElementById("app");

if (!target) {
	throw new Error("index.html has no #app element.");
}

watchInput(document.documentElement, window);

// The catalogs load on demand: English is in before anything is drawn, and the model swaps in the setting's language
// before the list shows.
await showLanguage("en");

mount(App, { target });
