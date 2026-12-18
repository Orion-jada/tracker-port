import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { HostAdapter, LabInvoke } from "./types";

const labInvoke: LabInvoke = (command, args) => invoke(command, args);

export function createDesktopAdapter(): HostAdapter {
  return {
    isDesktop: true,
    invoke: labInvoke,
    window: {
      async onCloseRequested(handler) {
        const win = getCurrentWindow();
        const unlisten = await win.onCloseRequested(async (event) => {
          event.preventDefault();
          const shouldClose = await handler();
          if (shouldClose) {
            await win.destroy();
          }
        });
        return unlisten;
      },
      async destroyWindow() {
        await getCurrentWindow().destroy();
      },
    },
  };
}
