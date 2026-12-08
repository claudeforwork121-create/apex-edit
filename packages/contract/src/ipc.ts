/**
 * Bridges exposed on `window` by the preload script (contextIsolation on,
 * nodeIntegration off). The UI owns `window.apex`; the engine owns
 * `window.apexEngine` and defines its own channels in packages/engine/src/bridge.
 */

export interface FileFilter {
  name: string;
  extensions: string[];
}

/** One map folder found by `ApexBridge.scanMapLibrary`. */
export interface MapFolderScan {
  dir: string;
  root: string;
  /** Contents of `map.json`, unparsed (the UI validates it), or null when absent. */
  manifest: string | null;
  /** Model files inside the folder (recursive, largest first). */
  models: { path: string; size: number }[];
  /** `thumbnail.png` / `.jpg` in the folder, if present. */
  thumbnail: string | null;
  mtimeMs: number;
}

/** App-shell services. Implemented by apps/desktop (UI half). */
export interface ApexBridge {
  platform: "win32" | "darwin" | "linux";
  versions: { app: string; electron: string; chrome: string; node: string };

  openFileDialog(opts: { title?: string; filters?: FileFilter[]; multi?: boolean; directory?: boolean }): Promise<string[]>;
  saveFileDialog(opts: { title?: string; defaultPath?: string; filters?: FileFilter[] }): Promise<string | null>;
  showItemInFolder(path: string): Promise<void>;

  readTextFile(path: string): Promise<string>;
  /** Atomic write (temp file + rename) so a crash never corrupts a project. */
  writeTextFile(path: string, contents: string): Promise<void>;
  /** Atomic binary write (exported frames, thumbnails). */
  writeBinaryFile(path: string, data: Uint8Array): Promise<void>;
  fileExists(path: string): Promise<boolean>;
  pathRelative(from: string, to: string): Promise<string>;
  pathResolve(...parts: string[]): Promise<string>;
  /** Converts a local file path to a URL the renderer can load (custom apex-media:// protocol). */
  mediaUrl(path: string): string;
  /** Absolute paths of files dropped on the window (Electron webUtils). */
  pathForFile(file: File): string;

  getRecentProjects(): Promise<{ path: string; name: string; openedAt: string }[]>;
  addRecentProject(path: string, name: string): Promise<void>;
  getAutosaveDir(): Promise<string>;
  /**
   * Unpack a .zip (a Sketchfab download, say) into the app's import cache and list its files.
   * Zips inside the zip are unpacked too. Re-importing the same unchanged zip reuses the folder.
   */
  extractArchive?(path: string): Promise<{ dir: string; files: string[] }>;
  /** Asset library (Documents/Apex Edit/Asset Library) and the Sketchfab browser; see apps/desktop/src/main/sketchfab.ts. */
  assetLibraryDir?(): Promise<string>;
  scanAssets?(): Promise<{ dir: string; manifest: string; modelPath: string | null; thumbnail: string | null }[]>;
  sketchfabSearch?(p: { q: string; category?: string; license: "by" | "cc0"; sort?: "likes" | "staff" | "newest"; cursor?: string | null; minFaces?: number }): Promise<{ results: unknown[]; next: string | null }>;
  /** Saves (encrypted) or clears the user's Sketchfab API token; resolves to whether one is stored. The token is never sent back. */
  setSketchfabToken?(token: string | null): Promise<boolean>;
  hasSketchfabToken?(): Promise<boolean>;
  /** Opens a Sketchfab or Creative Commons page in the system browser (other sites are ignored). */
  openExternal?(url: string): Promise<void>;
  sketchfabDownload?(req: { uid: string; folder: string; category: string; manifest: string; thumbnail: string | null }): Promise<{ dir: string; modelPath: string | null }>;
  onAssetProgress?(cb: (p: { uid: string; stage: string; fraction: number }) => void): () => void;
  /** Autosaves left behind (crash or force-quit), newest first. */
  listAutosaves(): Promise<{ path: string; projectId: string; mtimeMs: number; sizeBytes: number }[]>;
  /** Delete one autosave (only files inside the autosave folder). */
  removeAutosave(projectId: string): Promise<void>;
  /** The user's Videos folder (default export location). */
  getDefaultExportDir(): Promise<string>;

  /**
   * Sound library: the default library folder (created with "Sound Effects" and
   * "Music" subfolders on first call), and a recursive scan of audio files under roots.
   */
  getSoundLibraryDir(): Promise<string>;
  scanAudioFiles(roots: string[]): Promise<{ path: string; root: string; relDir: string; name: string; size: number; mtimeMs: number }[]>;
  openFolder(path: string): Promise<void>;

  /**
   * Map library: the default folder (created on first call, `Documents/Apex Edit/Map Library`),
   * and a scan of map entries under roots. Every sub-folder of a root is one map: its `map.json`
   * (if any) and the 3D model files it holds, largest first.
   */
  getMapLibraryDir?(): Promise<string>;
  scanMapLibrary?(roots: string[]): Promise<MapFolderScan[]>;

  getSetting<T>(key: string, fallback: T): Promise<T>;
  setSetting<T>(key: string, value: T): Promise<void>;

  setTitle(title: string): void;
  setDocumentEdited(edited: boolean): void;
  /** macOS: run a text-editing command (Cmd+V etc.) in the focused field; the app's custom menu doesn't. */
  nativeEdit?(op: "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll"): void;
  /** Main process asks the renderer whether it may close (unsaved changes). */
  onCloseRequest(cb: () => Promise<boolean>): void;
  /** Native "Save changes?" box. */
  askSaveChanges(projectName: string): Promise<"save" | "discard" | "cancel">;
  /** Native menu → renderer command ids, e.g. "file.save", "edit.undo". */
  onMenuCommand(cb: (command: string) => void): () => void;
  /** File opened via double-click on .apex or command line. */
  onOpenFile(cb: (path: string) => void): () => void;
}

declare global {
  interface Window {
    apex: ApexBridge;
  }
}
