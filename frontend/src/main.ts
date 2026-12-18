import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";

const target = document.getElementById("app");
if (!target) {
  throw new Error("Root element #app not found");
}

mount(App, { target });

// Development only: terminal-driven UI actions for testing the desktop app
if (import.meta.hot) {
  void import("./lib/dev/remote").then((m) => m.installDevRemote());
}
