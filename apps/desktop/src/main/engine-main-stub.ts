import type { IpcMain, App } from "electron";

/** Used when packages/engine doesn't exist yet (or APEX_ENGINE=stub). */
export function registerEngineMain(_ctx: { ipcMain: IpcMain; app: App; engineResourcesDir: string; isDev: boolean }): void {
  console.log("[engine] using stub engine (no main-process services)");
}
