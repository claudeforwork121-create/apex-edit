/** Preload: exposes the engine's IPC bridge as window.apexEngine (channel whitelist only). */
import type { ContextBridge, IpcRenderer, IpcRendererEvent } from "electron";
import {
  BRIDGE_GLOBAL, EVENT_CHANNEL, INVOKE_CHANNELS, SEND_CHANNELS,
  type EngineBridge, type InvokeChannel, type MainEvent, type SendChannel,
} from "../bridge/channels";

export function exposeEngineBridge(contextBridge: ContextBridge, ipcRenderer: IpcRenderer): void {
  const invokeAllowed = new Set<string>(INVOKE_CHANNELS);
  const sendAllowed = new Set<string>(SEND_CHANNELS);

  const bridge: EngineBridge = {
    invoke: ((channel: InvokeChannel, ...args: unknown[]) => {
      if (!invokeAllowed.has(channel)) return Promise.reject(new Error(`Blocked engine channel: ${String(channel)}`));
      return ipcRenderer.invoke(channel, ...args);
    }) as EngineBridge["invoke"],
    send: ((channel: SendChannel, ...args: unknown[]) => {
      if (!sendAllowed.has(channel)) return;
      ipcRenderer.send(channel, ...args);
    }) as EngineBridge["send"],
    onEvent: (cb: (e: MainEvent) => void) => {
      const h = (_e: IpcRendererEvent, payload: MainEvent) => cb(payload);
      ipcRenderer.on(EVENT_CHANNEL, h);
      return () => { ipcRenderer.removeListener(EVENT_CHANNEL, h); };
    },
  };
  contextBridge.exposeInMainWorld(BRIDGE_GLOBAL, bridge);
}
