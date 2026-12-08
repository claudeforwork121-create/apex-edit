import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { ApexBridge } from "@apex/contract";
// Resolved at build time to packages/engine/src/preload or the stub.
import { exposeEngineBridge } from "apex-engine-preload";

let closeHandler: (() => Promise<boolean>) | null = null;
ipcRenderer.on("apex:close-request", async () => {
  let ok = true;
  try {
    ok = closeHandler ? await closeHandler() : true;
  } catch {
    ok = true;
  }
  ipcRenderer.send("apex:close-response", ok);
});

const bridge: ApexBridge = {
  platform: process.platform as ApexBridge["platform"],
  versions: {
    app: process.env.npm_package_version ?? "0.1.0",
    electron: process.versions.electron ?? "",
    chrome: process.versions.chrome ?? "",
    node: process.versions.node ?? "",
  },
  openFileDialog: (opts) => ipcRenderer.invoke("apex:open-dialog", opts),
  saveFileDialog: (opts) => ipcRenderer.invoke("apex:save-dialog", opts),
  showItemInFolder: (p) => ipcRenderer.invoke("apex:show-in-folder", p),
  readTextFile: (p) => ipcRenderer.invoke("apex:read-text", p),
  writeTextFile: (p, c) => ipcRenderer.invoke("apex:write-text", p, c),
  writeBinaryFile: (p, d) => ipcRenderer.invoke("apex:write-binary", p, d),
  fileExists: (p) => ipcRenderer.invoke("apex:exists", p),
  pathRelative: (from, to) => ipcRenderer.invoke("apex:path-relative", from, to),
  pathResolve: (...parts) => ipcRenderer.invoke("apex:path-resolve", parts),
  mediaUrl: (p) => `apex-media://local/${encodeURIComponent(p)}`,
  pathForFile: (file) => webUtils.getPathForFile(file),
  getRecentProjects: () => ipcRenderer.invoke("apex:recent-get"),
  addRecentProject: (p, name) => ipcRenderer.invoke("apex:recent-add", p, name),
  getAutosaveDir: () => ipcRenderer.invoke("apex:autosave-dir"),
  extractArchive: (p) => ipcRenderer.invoke("apex:extract-archive", p),
  assetLibraryDir: () => ipcRenderer.invoke("apex:asset-library-dir"),
  scanAssets: () => ipcRenderer.invoke("apex:scan-assets"),
  sketchfabSearch: (p) => ipcRenderer.invoke("apex:sketchfab-search", p),
  setSketchfabToken: (t) => ipcRenderer.invoke("apex:sketchfab-token-set", t),
  hasSketchfabToken: () => ipcRenderer.invoke("apex:sketchfab-token-has"),
  openExternal: (u) => ipcRenderer.invoke("apex:open-external", u),
  sketchfabDownload: (r) => ipcRenderer.invoke("apex:sketchfab-download", r),
  onAssetProgress: (cb) => {
    const h = (_e: unknown, p: { uid: string; stage: string; fraction: number }) => cb(p);
    ipcRenderer.on("apex:asset-progress", h);
    return () => { ipcRenderer.removeListener("apex:asset-progress", h); };
  },
  listAutosaves: () => ipcRenderer.invoke("apex:autosave-list"),
  removeAutosave: (id) => ipcRenderer.invoke("apex:autosave-remove", id),
  getDefaultExportDir: () => ipcRenderer.invoke("apex:videos-dir"),
  getSoundLibraryDir: () => ipcRenderer.invoke("apex:sound-library-dir"),
  scanAudioFiles: (roots) => ipcRenderer.invoke("apex:scan-audio", roots),
  openFolder: (p) => ipcRenderer.invoke("apex:open-folder", p),
  getMapLibraryDir: () => ipcRenderer.invoke("apex:map-library-dir"),
  scanMapLibrary: (roots) => ipcRenderer.invoke("apex:scan-maps", roots),
  getSetting: (key, fallback) => ipcRenderer.invoke("apex:setting-get", key, fallback),
  setSetting: (key, value) => ipcRenderer.invoke("apex:setting-set", key, value),
  setTitle: (t) => ipcRenderer.send("apex:set-title", t),
  setDocumentEdited: (e) => ipcRenderer.send("apex:set-edited", e),
  nativeEdit: (op) => ipcRenderer.send("apex:native-edit", op),
  onCloseRequest: (cb) => { closeHandler = cb; },
  askSaveChanges: (name) => ipcRenderer.invoke("apex:ask-save", name),
  onMenuCommand: (cb) => {
    const h = (_e: Electron.IpcRendererEvent, cmd: string) => cb(cmd);
    ipcRenderer.on("apex:menu", h);
    return () => ipcRenderer.removeListener("apex:menu", h);
  },
  onOpenFile: (cb) => {
    const h = (_e: Electron.IpcRendererEvent, p: string) => cb(p);
    ipcRenderer.on("apex:open-file", h);
    return () => ipcRenderer.removeListener("apex:open-file", h);
  },
};

contextBridge.exposeInMainWorld("apex", bridge);
exposeEngineBridge(contextBridge, ipcRenderer);
