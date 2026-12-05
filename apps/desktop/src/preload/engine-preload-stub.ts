import type { ContextBridge, IpcRenderer } from "electron";

export function exposeEngineBridge(_cb: ContextBridge, _ipc: IpcRenderer): void {
  /* stub engine needs no native bridge */
}
