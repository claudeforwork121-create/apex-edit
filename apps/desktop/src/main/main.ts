import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, protocol, shell, screen } from "electron";
import path from "node:path";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { Readable } from "node:stream";
// Resolved at build time to packages/engine/src/main or the stub (see scripts/build-main.mjs).
import { registerEngineMain } from "apex-engine-main";
import { buildMenu } from "./menu";
import { Settings } from "./settings";
import { extractArchive } from "./archive";
import * as sketchfab from "./sketchfab";

const isDev = !app.isPackaged;
const APP_NAME = "Apex Edit";
let mainWindow: BrowserWindow | null = null;
let pendingOpenFile: string | null = null;
let allowClose = false;

app.setName(APP_NAME);
if (process.platform === "win32") app.setAppUserModelId("com.apexaero.apexedit");

// GPU: we want every bit of the RTX card.
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-zero-copy");
app.commandLine.appendSwitch("ignore-gpu-blocklist");
app.commandLine.appendSwitch("enable-features", "Vulkan,WebGPU,PlatformHEVCDecoderSupport,PlatformHEVCEncoderSupport,SharedArrayBuffer");
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("js-flags", "--max-old-space-size=8192");
// Headless CI runs (smoke test) keep a software WebGL/WebGPU path in newer Chromium.
if (process.env.APEX_SMOKE) app.commandLine.appendSwitch("enable-unsafe-swiftshader");

protocol.registerSchemesAsPrivileged([
  { scheme: "apex-media", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true } },
]);

// Single instance: a second launch (e.g. double-clicking a .apex file) focuses this window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    const file = findProjectArg(argv);
    if (file) sendOpenFile(file);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function findProjectArg(argv: string[]): string | null {
  const f = argv.slice(1).find((a) => a.toLowerCase().endsWith(".apex") && fs.existsSync(a));
  return f ? path.resolve(f) : null;
}

function sendOpenFile(file: string) {
  if (mainWindow && !mainWindow.webContents.isLoading()) mainWindow.webContents.send("apex:open-file", file);
  else pendingOpenFile = file;
}

/* ---------------- apex-media:// protocol (range-capable local file streaming) ---------------- */

const MIME: Record<string, string> = {
  ".wasm": "application/wasm", ".js": "text/javascript", ".mjs": "text/javascript",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".mkv": "video/x-matroska",
  ".webm": "video/webm", ".avi": "video/x-msvideo", ".mp3": "audio/mpeg", ".wav": "audio/wav",
  ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac", ".ogg": "audio/ogg",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".bmp": "image/bmp", ".tif": "image/tiff", ".tiff": "image/tiff",
  ".exr": "image/x-exr", ".hdr": "image/vnd.radiance", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
};

export function decodeMediaUrl(url: string): string {
  // apex-media://local/<encodeURIComponent(absPath)>
  const u = new URL(url);
  return decodeURIComponent(u.pathname.replace(/^\//, ""));
}

function registerMediaProtocol() {
  protocol.handle("apex-media", async (request) => {
    try {
      const filePath = decodeMediaUrl(request.url);
      const stat = await fsp.stat(filePath);
      const size = stat.size;
      const type = MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
      const range = request.headers.get("range");
      const common = { "Accept-Ranges": "bytes", "Content-Type": type, "Access-Control-Allow-Origin": "*" };
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = m && m[1] ? parseInt(m[1], 10) : 0;
        let end = m && m[2] ? parseInt(m[2], 10) : size - 1;
        if (m && !m[1] && m[2]) { start = Math.max(0, size - parseInt(m[2], 10)); end = size - 1; } // suffix range
        // A range running past the end is clamped to the last byte (RFC 9110 §14.1.2); demuxers
        // read in fixed-size blocks and ask past EOF all the time. Only a start past the end fails.
        end = Math.min(end, size - 1);
        if (start >= size || start > end) {
          return new Response(null, { status: 416, headers: { ...common, "Content-Range": `bytes */${size}` } });
        }
        const stream = fs.createReadStream(filePath, { start, end, highWaterMark: 4 * 1024 * 1024 });
        return new Response(Readable.toWeb(stream) as ReadableStream, {
          status: 206,
          headers: { ...common, "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${size}` },
        });
      }
      const stream = fs.createReadStream(filePath, { highWaterMark: 4 * 1024 * 1024 });
      return new Response(Readable.toWeb(stream) as ReadableStream, { status: 200, headers: { ...common, "Content-Length": String(size) } });
    } catch (err) {
      return new Response(String(err), { status: 404 });
    }
  });
}

/* ---------------- window ---------------- */

function createWindow(settings: Settings) {
  const saved = settings.get<{ x?: number; y?: number; width: number; height: number; maximized: boolean }>("window", {
    width: 1600, height: 960, maximized: true,
  });
  // Make sure the saved position is still on a connected display.
  const onScreen = saved.x !== undefined && saved.y !== undefined &&
    screen.getAllDisplays().some((d) => {
      const b = d.workArea;
      return saved.x! >= b.x - 50 && saved.y! >= b.y - 50 && saved.x! < b.x + b.width && saved.y! < b.y + b.height;
    });

  mainWindow = new BrowserWindow({
    title: APP_NAME,
    width: saved.width,
    height: saved.height,
    ...(onScreen ? { x: saved.x, y: saved.y } : {}),
    minWidth: 1100,
    minHeight: 680,
    backgroundColor: "#141518",
    show: false,
    icon: path.join(__dirname, "../../build/icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "../preload/preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });

  if (saved.maximized) mainWindow.maximize();
  mainWindow.once("ready-to-show", () => mainWindow?.show());

  const persistBounds = () => {
    if (!mainWindow) return;
    const b = mainWindow.getNormalBounds();
    settings.set("window", { ...b, maximized: mainWindow.isMaximized() });
  };
  mainWindow.on("resize", persistBounds);
  mainWindow.on("move", persistBounds);

  mainWindow.on("close", (e) => {
    if (allowClose || !mainWindow) return;
    e.preventDefault();
    mainWindow.webContents.send("apex:close-request");
  });
  mainWindow.on("closed", () => { mainWindow = null; });

  // Links open in the real browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // Pop-out sections: a blank same-origin window the renderer fills with the section.
    if (url === "about:blank" && /^apex-section-[a-zA-Z]+-\d+$/.test(frameName)) {
      return { action: "allow", overrideBrowserWindowOptions: { minWidth: 320, minHeight: 220, backgroundColor: "#111111", autoHideMenuBar: true, title: APP_NAME } };
    }
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // Pop-outs go when the main window goes.
  mainWindow.on("closed", () => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.close(); });
  mainWindow.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("http://localhost") && !url.startsWith("file://")) e.preventDefault();
  });

  mainWindow.webContents.on("did-finish-load", () => {
    if (pendingOpenFile) {
      mainWindow?.webContents.send("apex:open-file", pendingOpenFile);
      pendingOpenFile = null;
    }
  });

  mainWindow.webContents.on("render-process-gone", (_e, details) => {
    if (details.reason === "clean-exit") return;
    const choice = dialog.showMessageBoxSync({
      type: "error",
      title: APP_NAME,
      message: "The editor window crashed.",
      detail: `Reason: ${details.reason}. Your autosave is kept. Reload the editor?`,
      buttons: ["Reload", "Quit"],
    });
    if (choice === 0) mainWindow?.reload(); else { allowClose = true; app.quit(); }
  });

  if (process.env.APEX_SMOKE) runSmokeTest(mainWindow, process.env.APEX_SMOKE);

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
  }
}

/* ---------------- smoke test (CI / final check) ---------------- */

/**
 * APEX_SMOKE=<dir>: log every renderer console message, run a scripted UI pass,
 * save screenshots into <dir>, then quit with exit code 1 if any error was logged.
 */
function runSmokeTest(win: BrowserWindow, outDir: string) {
  const errors: string[] = [];
  fs.mkdirSync(outDir, { recursive: true });
  const log = fs.createWriteStream(path.join(outDir, "console.log"));
  win.webContents.on("console-message", (_e, level, message, line, sourceId) => {
    log.write(`[${level}] ${message} (${sourceId}:${line})\n`);
    if (level >= 3) errors.push(message);
  });
  win.webContents.on("render-process-gone", (_e, d) => errors.push(`renderer gone: ${d.reason}`));
  win.webContents.once("did-finish-load", async () => {
    const shot = async (name: string) => {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG());
      // Pop-out section windows too.
      let k = 0;
      for (const o of BrowserWindow.getAllWindows()) if (o !== win && !o.isDestroyed()) fs.writeFileSync(path.join(outDir, `${name}-popout${++k}.png`), (await o.webContents.capturePage()).toPNG());
    };
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      await wait(1500);
      await shot("01-welcome");
      const script = process.env.APEX_SMOKE_SCRIPT;
      if (script) {
        const steps = JSON.parse(fs.readFileSync(script, "utf8")) as { name: string; js: string; waitMs?: number }[];
        for (const st of steps) {
          try { await win.webContents.executeJavaScript(`(() => { ${st.js} })()`, true); } catch (err) { errors.push(`step ${st.name}: ${String(err)}`); }
          await wait(st.waitMs ?? 600);
          await shot(st.name);
        }
      }
    } catch (err) {
      errors.push(String(err));
    }
    fs.writeFileSync(path.join(outDir, "errors.json"), JSON.stringify(errors, null, 2));
    log.end();
    allowClose = true;
    app.exit(errors.length ? 1 : 0);
  });
}

/* ---------------- sound library scan ---------------- */

const AUDIO_EXT = new Set([".wav", ".mp3", ".flac", ".ogg", ".opus", ".m4a", ".aac", ".aif", ".aiff", ".wma"]);
const SCAN_LIMIT = 50_000;

/** Recursively list audio files under each root (skips hidden folders; capped for safety). */
export async function scanAudioFiles(roots: string[]) {
  const out: { path: string; root: string; relDir: string; name: string; size: number; mtimeMs: number }[] = [];
  const walk = async (root: string, dir: string, depth: number): Promise<void> => {
    if (depth > 12 || out.length >= SCAN_LIMIT) return;
    let entries: fs.Dirent[];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(root, full, depth + 1);
      else if (e.isFile() && AUDIO_EXT.has(path.extname(e.name).toLowerCase())) {
        try {
          const st = await fsp.stat(full);
          out.push({ path: full, root, relDir: path.relative(root, dir).split(path.sep).join("/"), name: e.name, size: st.size, mtimeMs: st.mtimeMs });
        } catch { /* vanished */ }
        if (out.length >= SCAN_LIMIT) return;
      }
    }
  };
  for (const r of roots) await walk(r, r, 0);
  return out;
}

/* ---------------- map library scan ---------------- */

const MODEL_EXT = new Set([".stl", ".obj", ".fbx", ".gltf", ".glb", ".ply", ".3mf", ".dae", ".usdz", ".usd", ".usda", ".usdc", ".3ds", ".step", ".stp", ".iges", ".igs", ".vrm", ".vox", ".amf"]);

/** Every sub-folder of a root is one map: its map.json, thumbnail and model files (largest first). */
export async function scanMapLibrary(roots: string[]) {
  const out: { dir: string; root: string; manifest: string | null; models: { path: string; size: number }[]; thumbnail: string | null; mtimeMs: number }[] = [];
  const models = async (dir: string, depth: number, acc: { path: string; size: number }[]): Promise<void> => {
    if (depth > 6 || acc.length > 200) return;
    let entries: fs.Dirent[];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await models(full, depth + 1, acc);
      else if (e.isFile() && MODEL_EXT.has(path.extname(e.name).toLowerCase())) {
        try { acc.push({ path: full, size: (await fsp.stat(full)).size }); } catch { /* vanished */ }
      }
    }
  };
  for (const root of roots) {
    let entries: fs.Dirent[];
    try { entries = await fsp.readdir(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const dir = path.join(root, e.name);
      let manifest: string | null = null;
      try { manifest = await fsp.readFile(path.join(dir, "map.json"), "utf8"); } catch { /* none */ }
      const found: { path: string; size: number }[] = [];
      await models(dir, 0, found);
      found.sort((a, b) => b.size - a.size);
      let thumbnail: string | null = null;
      for (const t of ["thumbnail.png", "thumbnail.jpg", "thumbnail.jpeg", "thumbnail.webp"]) {
        if (fs.existsSync(path.join(dir, t))) { thumbnail = path.join(dir, t); break; }
      }
      let mtimeMs = 0;
      try { mtimeMs = (await fsp.stat(dir)).mtimeMs; } catch { /* vanished */ }
      if (manifest !== null || found.length) out.push({ dir, root, manifest, models: found, thumbnail, mtimeMs });
    }
  }
  return out;
}

/* ---------------- IPC: app shell services ---------------- */

function registerIpc(settings: Settings) {
  ipcMain.handle("apex:open-dialog", async (_e, opts: { title?: string; filters?: Electron.FileFilter[]; multi?: boolean; directory?: boolean }) => {
    if (!mainWindow) return [];
    const props: ("openFile" | "openDirectory" | "multiSelections")[] = [opts?.directory ? "openDirectory" : "openFile"];
    if (opts?.multi) props.push("multiSelections");
    const res = await dialog.showOpenDialog(mainWindow, { title: opts?.title, filters: opts?.filters, properties: props });
    return res.canceled ? [] : res.filePaths;
  });
  ipcMain.handle("apex:save-dialog", async (_e, opts: { title?: string; defaultPath?: string; filters?: Electron.FileFilter[] }) => {
    if (!mainWindow) return null;
    const res = await dialog.showSaveDialog(mainWindow, { title: opts?.title, defaultPath: opts?.defaultPath, filters: opts?.filters });
    return res.canceled || !res.filePath ? null : res.filePath;
  });
  ipcMain.handle("apex:show-in-folder", (_e, p: string) => shell.showItemInFolder(String(p)));
  ipcMain.handle("apex:read-text", (_e, p: string) => fsp.readFile(String(p), "utf8"));
  ipcMain.handle("apex:write-text", async (_e, p: string, contents: string) => {
    const target = String(p);
    const tmp = `${target}.tmp-${process.pid}`;
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(tmp, String(contents), "utf8");
    await fsp.rename(tmp, target);
  });
  ipcMain.handle("apex:write-binary", async (_e, p: string, data: Uint8Array) => {
    const target = String(p);
    if (!(data instanceof Uint8Array)) throw new Error("writeBinaryFile expects a Uint8Array");
    const tmp = `${target}.tmp-${process.pid}`;
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, target);
  });
  ipcMain.handle("apex:exists", async (_e, p: string) => {
    try { await fsp.access(String(p)); return true; } catch { return false; }
  });
  ipcMain.handle("apex:path-relative", (_e, from: string, to: string) => path.relative(String(from), String(to)));
  ipcMain.handle("apex:path-resolve", (_e, parts: string[]) => path.resolve(...parts.map(String)));
  ipcMain.handle("apex:recent-get", () => settings.get("recentProjects", [] as { path: string; name: string; openedAt: string }[]));
  ipcMain.handle("apex:recent-add", (_e, p: string, name: string) => {
    const list = settings.get("recentProjects", [] as { path: string; name: string; openedAt: string }[])
      .filter((r) => r.path !== p);
    list.unshift({ path: String(p), name: String(name), openedAt: new Date().toISOString() });
    settings.set("recentProjects", list.slice(0, 15));
    if (process.platform === "win32") app.addRecentDocument(String(p));
  });
  ipcMain.handle("apex:autosave-dir", async () => {
    const dir = path.join(app.getPath("userData"), "Autosave");
    await fsp.mkdir(dir, { recursive: true });
    return dir;
  });
  ipcMain.handle("apex:videos-dir", () => app.getPath("videos"));
  ipcMain.handle("apex:extract-archive", (_e, p: string) => extractArchive(String(p), path.join(app.getPath("userData"), "Imports")));
  const autosaveDir = () => path.join(app.getPath("userData"), "Autosave");
  ipcMain.handle("apex:autosave-list", async () => {
    const dir = autosaveDir();
    let names: string[] = [];
    try { names = await fsp.readdir(dir); } catch { return []; }
    const out: { path: string; projectId: string; mtimeMs: number; sizeBytes: number }[] = [];
    for (const n of names) {
      if (!n.endsWith(".apex")) continue;
      try { const st = await fsp.stat(path.join(dir, n)); out.push({ path: path.join(dir, n), projectId: n.replace(/\.apex$/, ""), mtimeMs: st.mtimeMs, sizeBytes: st.size }); } catch { /* gone */ }
    }
    return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  });
  ipcMain.handle("apex:autosave-remove", async (_e, id: string) => {
    const safe = String(id).replace(/[^A-Za-z0-9_-]/g, "");
    if (!safe) return;
    await fsp.rm(path.join(autosaveDir(), `${safe}.apex`), { force: true });
  });
  ipcMain.handle("apex:sound-library-dir", async () => {
    const root = path.join(app.getPath("documents"), "Apex Edit", "Sound Library");
    for (const sub of ["Sound Effects", "Music"]) await fsp.mkdir(path.join(root, sub), { recursive: true });
    return root;
  });
  ipcMain.handle("apex:map-library-dir", async () => {
    // The smoke test keeps its maps out of the real Documents folder.
    const root = process.env.APEX_SMOKE ? path.join(process.env.APEX_SMOKE, "Map Library") : path.join(app.getPath("documents"), "Apex Edit", "Map Library");
    await fsp.mkdir(root, { recursive: true });
    return root;
  });
  ipcMain.handle("apex:asset-library-dir", async () => { const d = sketchfab.libraryDir(app.getPath("documents")); await fsp.mkdir(d, { recursive: true }); return d; });
  ipcMain.handle("apex:scan-assets", async () => sketchfab.scanLibrary(sketchfab.libraryDir(app.getPath("documents"))));
  ipcMain.handle("apex:sketchfab-search", async (_e, p: sketchfab.SearchParams) => sketchfab.search({
    q: String(p?.q ?? ""), category: p?.category ? String(p.category) : undefined, license: p?.license === "cc0" ? "cc0" : "by",
    sort: p?.sort === "staff" || p?.sort === "newest" ? p.sort : "likes", cursor: p?.cursor ? String(p.cursor) : null,
    minFaces: Number(p?.minFaces) > 0 ? Math.round(Number(p.minFaces)) : undefined,
  }));
  ipcMain.handle("apex:sketchfab-token-set", (_e, t: unknown) => { sketchfab.setToken(settings, typeof t === "string" && t.trim() ? t : null); return sketchfab.hasToken(settings); });
  ipcMain.handle("apex:open-external", async (_e, url: string) => {
    // Only the asset sites the app links to.
    if (/^https:\/\/((www|[a-z0-9-]+)\.)?(sketchfab\.com|creativecommons\.org)\//i.test(String(url))) await shell.openExternal(String(url));
  });
  ipcMain.handle("apex:sketchfab-token-has", () => sketchfab.hasToken(settings));
  ipcMain.handle("apex:sketchfab-download", async (e, req: sketchfab.DownloadRequest) => sketchfab.download(settings, app.getPath("documents"), {
    uid: String(req.uid), folder: String(req.folder), category: String(req.category), manifest: String(req.manifest), thumbnail: req.thumbnail ? String(req.thumbnail) : null,
  }, e.sender));
  ipcMain.handle("apex:scan-maps", async (_e, roots: unknown) => scanMapLibrary(Array.isArray(roots) ? roots.map(String) : []));
  ipcMain.handle("apex:scan-audio", async (_e, roots: unknown) => scanAudioFiles(Array.isArray(roots) ? roots.map(String) : []));
  ipcMain.handle("apex:open-folder", async (_e, p: string) => { await shell.openPath(String(p)); });
  ipcMain.handle("apex:setting-get", (_e, key: string, fallback: unknown) => settings.get(String(key), fallback));
  ipcMain.handle("apex:setting-set", (_e, key: string, value: unknown) => settings.set(String(key), value));
  ipcMain.handle("apex:ask-save", async (_e, name: string) => {
    if (!mainWindow) return "discard";
    const r = await dialog.showMessageBox(mainWindow, {
      type: "warning", title: APP_NAME, message: `Save changes to "${String(name)}"?`,
      detail: "Your changes will be lost if you don't save them.",
      buttons: ["Save", "Don't Save", "Cancel"], defaultId: 0, cancelId: 2, noLink: true,
    });
    return (["save", "discard", "cancel"] as const)[r.response] ?? "cancel";
  });
  ipcMain.on("apex:set-title", (_e, title: string) => mainWindow?.setTitle(String(title)));
  ipcMain.on("apex:native-edit", (e, op: string) => {
    const wc = e.sender;
    if (op === "undo") wc.undo(); else if (op === "redo") wc.redo(); else if (op === "cut") wc.cut();
    else if (op === "copy") wc.copy(); else if (op === "paste") wc.paste(); else if (op === "selectAll") wc.selectAll();
  });
  ipcMain.on("apex:set-edited", (_e, edited: boolean) => mainWindow?.setDocumentEdited(Boolean(edited)));
  ipcMain.on("apex:close-response", (_e, ok: boolean) => {
    if (ok) { allowClose = true; mainWindow?.close(); }
  });
}

/* ---------------- boot ---------------- */

app.whenReady().then(() => {
  nativeTheme.themeSource = "dark";
  const settings = new Settings(path.join(app.getPath("userData"), "settings.json"));
  registerMediaProtocol();
  registerIpc(settings);
  try {
    registerEngineMain({
      ipcMain,
      app,
      engineResourcesDir: isDev ? path.resolve(__dirname, "../../../../packages/engine/resources") : path.join(process.resourcesPath, "engine"),
      isDev,
    });
  } catch (err) {
    console.error("[engine] main-process registration failed", err);
  }
  Menu.setApplicationMenu(buildMenu((cmd) => mainWindow?.webContents.send("apex:menu", cmd), isDev));
  pendingOpenFile = findProjectArg(process.argv);
  createWindow(settings);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(settings);
  });
}).catch((err) => {
  dialog.showErrorBox(APP_NAME, `Failed to start: ${String(err)}`);
  app.quit();
});

app.on("window-all-closed", () => {
  app.quit();
});

process.on("uncaughtException", (err) => {
  console.error("[main] uncaught", err);
});
