import type { Args, HostAdapter, LabInvoke, Opened, Snapshot } from "../adapter/types";
import { call, download } from "./engine";
import { TabRecovery } from "./recovery";
import { Movie } from "./movie";

function pick(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

async function chooseVideo() {
  const file = await pick(".mp4,.mov,.m4v,.webm");
  return file ? Movie.open(file) : null;
}

async function tutorialMovie() {
  const res = await fetch(new URL("ball-toss-tutorial.mp4", document.baseURI));
  if (!res.ok) throw "Could not open the tutorial video.";
  return Movie.open(new File([await res.blob()], "ball-toss-tutorial.mp4", { type: "video/mp4" }));
}

export function createBrowserAdapter(): HostAdapter {
  let lastSession = 0;
  const recovery = new TabRecovery();
  const movies = new Map<number, Movie>();
  // Benchmark sessions must never enter tab recovery.
  const samples = new Map<number, boolean>();
  function checkpoint(state: Snapshot) {
    remember(state);
    return samples.has(state.session) ? state : recovery.checkpoint(state);
  }
  const snapshots = new Map<number, Snapshot>();
  function remember(state: Snapshot) {
    snapshots.set(state.session, state);
    return state;
  }

  async function open({kind}: Args["lab_open"]) {
    const session = ++lastSession;
    let opened: Opened;
    if (kind === "video" || kind === "tutorial") {
      const movie = kind === "tutorial" ? await tutorialMovie() : await chooseVideo();
      if (!movie) return null;
      try {
        opened = await call<Opened>("open_video", { session, media: movie.media, source: movie.source, clock: movie.clock, tutorial: kind === "tutorial" });
        movies.set(session, movie);
      } catch (err) {
        movie.close();
        throw err;
      }
    } else if (kind === "project") {
      const file = await pick(".json,.trk,.trz");
      if (!file) return null;
      if (file.size > 16 * 1024 * 1024) throw "Use the Mac app for projects over 16 MiB.";
      if (/\.tr[kz]$/i.test(file.name)) {
        const name = file.name.replace(/\.tr[kz]$/i, ".json");
        opened = await call<Opened>("open_tracker", { session, name, zipped: /\.trz$/i.test(file.name) }, undefined, await file.arrayBuffer());
      } else {
        opened = await call<Opened>("open_project", { session, name: file.name, text: await file.text() });
      }
    } else {
      opened = await call<Opened>("open_example", { session });
    }
    remember(opened.state);
    return opened;
  }

  async function relink(args: Args["lab_relink"]) {
    const movie = await chooseVideo();
    if (!movie) return null;
    try {
      const state = await call<Snapshot>("lab_relink", { ...args, media: movie.media, source: movie.source });
      movies.get(args.session)?.close();
      movies.set(args.session, movie);
      return remember(state);
    } catch (err) {
      movie.close();
      throw err;
    }
  }

  async function save(args: Args["lab_save"]) {
    const state = snapshots.get(args.session);
    if (!state) throw "session_closed";
    const suggestedName = state.filename ?? (state.source?.name.replace(/\.[^.]+$/, "") ?? "Ball Toss") + ".json";
    // Only clear dirty state after Chrome confirms the write. A download alone cannot prove that.
    type Picker = (options: unknown) => Promise<FileSystemFileHandle>;
    const picker = (window as Window & { showSaveFilePicker?: Picker }).showSaveFilePicker;
    if (!picker) {
      download(suggestedName, await call<string>("project_json", args), "application/json");
      throw "Project download requested. Check Downloads before closing. This browser cannot confirm the save.";
    }
    try {
      const file = await picker.call(window, { suggestedName, types: [{ description: "Tracker project", accept: { "application/json": [".json"] } }] });
      if (!file.name.toLowerCase().endsWith(".json")) throw "Save projects as .json files.";
      const text = await call<string>("project_json", args);
      const writer = await file.createWritable();
      await writer.write(text);
      await writer.close();
      return recovery.checkpoint(remember(await call<Snapshot>("project_saved", { ...args, name: file.name })));
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return null;
      throw e;
    }
  }

  const invoke = (async (command: keyof Args, args: Args[keyof Args]) => {
    switch (command) {
      case "lab_open": return open(args as Args["lab_open"]);
      case "lab_relink": return relink(args as Args["lab_relink"]);
      case "lab_save": return save(args as Args["lab_save"]);
      case "lab_frame": {
        const req = args as Args["lab_frame"];
        const movie = movies.get(req.session);
        if (!movie) throw "Relink the original video first.";
        return movie.frame(req);
      }
      case "lab_track":
      case "lab_track_many":
      case "lab_stabilize": {
        const req = args as Args["lab_track"] | Args["lab_track_many"] | Args["lab_stabilize"];
        const movie = movies.get(req.session);
        if (!movie) throw "Relink the original video first.";
        const result = await movie.scan(command === "lab_track"
          ? { ...req, options: [(req as Args["lab_track"]).options] }
          : req as Args["lab_track_many"] | Args["lab_stabilize"]);
        if (!("runs" in result)) return checkpoint(result);
        const state = await checkpoint(result.state);
        if (command === "lab_track") {
          const { track: _track, ...run } = result.runs[0]!;
          return { state, run };
        }
        return result;
      }
      case "lab_edit": {
        const {session, edit, display} = args as Args["lab_edit"];
        if (edit.type === "place" || edit.type === "calibrate" || edit.type === "add_length") {
          const movie = movies.get(session);
          if (!movie) throw "Relink the original video first.";
          movie.confirm(display, edit.type !== "calibrate" ? edit.frame : snapshots.get(session)?.camera_motion?.reference);
        }
        return checkpoint(await call<Snapshot>(command, args));
      }
      case "lab_straighten": {
        const req = args as Args["lab_straighten"];
        const movie = movies.get(req.session);
        if (!movie) throw "Relink the original video first.";
        return checkpoint(await call<Snapshot>(command, req, undefined, movie.pixels(req.display, req.line.frame)));
      }
      case "lab_state": return remember(await call<Snapshot>(command, args));
      case "lab_close": {
        const { session } = args as Args["lab_close"];
        await call(command, args);
        movies.get(session)?.close();
        samples.delete(session);
        movies.delete(session);
        snapshots.delete(session);
        recovery.clear(session);
        return null;
      }
      case "lab_query": return call(command, args);
      case "lab_export":
        download("Measurements.csv", await call<string>(command, args), "text/csv");
        return true;
      case "lab_recovery_list": return recovery.list();
      case "lab_recover": {
        const opened = await recovery.restore((args as Args["lab_recover"]).id, ++lastSession);
        remember(opened.state);
        return opened;
      }
      case "lab_discard_recovery":
        recovery.discard((args as Args["lab_discard_recovery"]).id);
        return null;
      default: throw "This feature currently requires the Mac app.";
    }
  }) as LabInvoke;

  return {
    isDesktop: false,
    async openSample(file, lightweight, signal, project) {
      const session = ++lastSession;
      const movie = await Movie.open(file);
      try {
        signal.throwIfAborted();
        let opened: Opened;
        if (project !== undefined) {
          opened = await call<Opened>("open_project", { session, name: "replay.json", text: project });
          const version = { session, revision: opened.state.history.revision };
          try {
            opened.state = await call<Snapshot>("lab_relink", { ...version, media: movie.media, source: movie.source });
          } catch (err) {
            await call("lab_close", { ...version, discard: true });
            throw err;
          }
        } else {
          opened = await call<Opened>("open_video", {
            session, media: movie.media, source: movie.source, clock: movie.clock,
          });
        }
        samples.set(session, lightweight);
        movies.set(session, movie);
        remember(opened.state);
        signal.addEventListener("abort", () => movie.close(), { once: true });
        return opened;
      } catch (err) {
        movie.close();
        throw err;
      }
    },
    startPlayback(session, first, last, stride) {
      const movie = movies.get(session);
      if (!movie) throw "Relink the original video first.";
      return movie.play(first, last, stride, samples.get(session));
    },
    invoke,
    window: {
      async onCloseRequested() {
        const warn = (e: BeforeUnloadEvent) => {
          if ([...snapshots.values()].some(s => s.history.dirty)) {
            e.preventDefault();
            e.returnValue = true;
          }
        };
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
      },
      async destroyWindow() {},
    },
  };
}
