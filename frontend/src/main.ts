import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";

const target = document.getElementById("app");
if (!target) {
  throw new Error("Root element #app not found");
}

if (import.meta.env.MODE === "chromebook" && new URLSearchParams(location.search).has("benchmark")) {
  const { default: Benchmark } = await import("./lib/browser/Benchmark.svelte");
  mount(Benchmark, { target });
} else {
  mount(App, { target });
}

// Development only: terminal-driven UI actions for testing the desktop app
if (import.meta.hot) {
  void import("./lib/dev/remote").then((m) => m.installDevRemote());
}
