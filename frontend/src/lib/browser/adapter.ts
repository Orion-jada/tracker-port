import type { Args, HostAdapter, LabInvoke, Opened, Snapshot } from "../adapter/types";
import { call, download } from "./engine";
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

export function createBrowserAdapter(): HostAdapter {
  let lastSession = 0;
  const movies = new Map<number, Movie>();
  const snapshots = new Map<number, Snapshot>();
  function remember(state: Snapshot) {
    snapshots.set(state.session, state);
    return state;
  }

  async function open({kind}: Args["lab_open"]) {
    const session = ++lastSession;
    let opened: Opened;
    if (kind === "video") {
      const movie = await chooseVideo();
      if (!movie) return null;
      try {
        opened = await call<Opened>("open_video", { session, media: movie.media, source: movie.source });
        movies.set(session, movie);
      } catch (err) {
        movie.close();
        throw err;
      }
    } else if (kind === "project") {
      const file = await pick(".json");
      if (!file) return null;
      if (file.size > 16 * 1024 * 1024) throw "Use the Mac app for projects over 16 MiB.";
      opened = await call<Opened>("open_project", { session, name: file.name, text: await file.text() });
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
      return remember(await call<Snapshot>("project_saved", { ...args, name: file.name }));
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
      case "lab_edit": {
        const {session, edit, display} = args as Args["lab_edit"];
        if (edit.type === "place" || edit.type === "calibrate") {
          const movie = movies.get(session);
          if (!movie) throw "Relink the original video first.";
          movie.confirm(display, edit.type === "place" ? edit.frame : snapshots.get(session)?.camera_motion?.reference);
        }
        return remember(await call<Snapshot>(command, args));
      }
      case "lab_state": return remember(await call<Snapshot>(command, args));
      case "lab_close": {
        const { session } = args as Args["lab_close"];
        await call(command, args);
        movies.get(session)?.close();
        movies.delete(session);
        snapshots.delete(session);
        return null;
      }
      case "lab_query": return call(command, args);
      case "lab_export":
        download("Measurements.csv", await call<string>(command, args), "text/csv");
        return true;
      case "lab_recovery_list": return [];
      default: throw "This feature currently requires the Mac app.";
    }
  }) as LabInvoke;

  return {
    isDesktop: false,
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
