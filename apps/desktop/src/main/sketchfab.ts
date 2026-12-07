/**
 * Sketchfab asset browser, main-process side: search (public API, no token), download with the
 * user's own API token (stored encrypted with the OS keychain via safeStorage), and the local
 * asset library (Documents/Apex Edit/Asset Library/<category>/<name (uid)>/).
 */
import path from "node:path";
import fsp from "node:fs/promises";
import { net, safeStorage, type WebContents } from "electron";
import { unzip, type Unzipped } from "fflate";
import { safeEntryPath } from "./archive";
import type { Settings } from "./settings";

const API = "https://api.sketchfab.com/v3";
const TOKEN_KEY = "sketchfabTokenEnc";
const MODEL_EXTS = ["glb", "gltf", "fbx", "obj", "dae", "usdz", "stl", "ply", "3mf"];

export interface SearchParams { q: string; category?: string; license: "by" | "cc0"; sort?: "likes" | "staff" | "newest"; cursor?: string | null; count?: number; minFaces?: number }

/**
 * Smoke-test mode (APEX_SKETCHFAB_MOCK = fixture JSON path): search returns the fixture and
 * downloads copy APEX_SKETCHFAB_MOCK_MODEL, so CI never calls Sketchfab.
 */
const MOCK = process.env.APEX_SKETCHFAB_MOCK;

export async function search(p: SearchParams): Promise<{ results: unknown[]; next: string | null }> {
  if (MOCK) {
    const j = JSON.parse(await fsp.readFile(MOCK, "utf8")) as { results: { license?: { slug?: string } }[] };
    return { results: j.results.filter((r) => (r.license?.slug === "cc0") === (p.license === "cc0")), next: null };
  }
  const u = new URL(`${API}/search`);
  u.searchParams.set("type", "models");
  u.searchParams.set("downloadable", "true");
  u.searchParams.set("q", p.q);
  u.searchParams.set("license", p.license);
  u.searchParams.set("count", String(Math.min(24, p.count ?? 24)));
  if (p.category) u.searchParams.set("categories", p.category);
  if (p.minFaces) u.searchParams.set("min_face_count", String(p.minFaces));
  if (p.sort === "staff") u.searchParams.set("staffpicked", "true");
  u.searchParams.set("sort_by", p.sort === "newest" ? "-publishedAt" : "-likeCount");
  if (p.cursor) u.searchParams.set("cursor", p.cursor);
  const r = await net.fetch(u.toString(), { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`Sketchfab search failed (${r.status})`);
  const j = (await r.json()) as { results?: unknown[]; cursors?: { next?: string | null } };
  return { results: j.results ?? [], next: j.cursors?.next ?? null };
}

/* ----------------------------- token ----------------------------- */

export function setToken(settings: Settings, token: string | null): void {
  if (!token) { settings.set(TOKEN_KEY, null); return; }
  const t = token.trim();
  const enc = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t).toString("base64") : `plain:${Buffer.from(t).toString("base64")}`;
  settings.set(TOKEN_KEY, enc);
}

function getToken(settings: Settings): string | null {
  const v = settings.get(TOKEN_KEY, null) as string | null;
  if (!v) return null;
  try {
    if (v.startsWith("plain:")) return Buffer.from(v.slice(6), "base64").toString();
    return safeStorage.decryptString(Buffer.from(v, "base64"));
  } catch { return null; }
}

export const hasToken = (settings: Settings) => !!getToken(settings);

/* ----------------------------- library ----------------------------- */

export function libraryDir(documents: string): string {
  return process.env.APEX_SMOKE ? path.join(process.env.APEX_SMOKE, "Asset Library") : path.join(documents, "Apex Edit", "Asset Library");
}

const safeName = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Model";

async function bestModelFile(dir: string): Promise<string | null> {
  const found: string[] = [];
  const walk = async (d: string, depth: number) => {
    for (const e of await fsp.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < 3) await walk(p, depth + 1);
      else if (MODEL_EXTS.includes(path.extname(e.name).slice(1).toLowerCase())) found.push(p);
    }
  };
  await walk(dir, 0);
  found.sort((a, b) => MODEL_EXTS.indexOf(path.extname(a).slice(1).toLowerCase()) - MODEL_EXTS.indexOf(path.extname(b).slice(1).toLowerCase()) || a.length - b.length);
  return found[0] ?? null;
}

export async function scanLibrary(root: string): Promise<{ dir: string; manifest: string; modelPath: string | null; thumbnail: string | null }[]> {
  const out: { dir: string; manifest: string; modelPath: string | null; thumbnail: string | null }[] = [];
  await fsp.mkdir(root, { recursive: true });
  for (const cat of await fsp.readdir(root, { withFileTypes: true })) {
    if (!cat.isDirectory()) continue;
    for (const a of await fsp.readdir(path.join(root, cat.name), { withFileTypes: true })) {
      if (!a.isDirectory()) continue;
      const dir = path.join(root, cat.name, a.name);
      const manifest = await fsp.readFile(path.join(dir, "asset.json"), "utf8").catch(() => null);
      if (!manifest) continue;
      const thumb = path.join(dir, "thumbnail.jpg");
      out.push({ dir, manifest, modelPath: await bestModelFile(dir), thumbnail: await fsp.access(thumb).then(() => thumb, () => null) });
    }
  }
  return out;
}

/* ----------------------------- download ----------------------------- */

async function fetchBytes(url: string, onProgress: (f: number) => void, headers: Record<string, string> = {}): Promise<Uint8Array> {
  const r = await net.fetch(url, { headers });
  if (!r.ok || !r.body) throw new Error(`Download failed (${r.status})`);
  const total = Number(r.headers.get("content-length") ?? 0);
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (total) onProgress(got / total);
  }
  const out = new Uint8Array(got);
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export interface DownloadRequest { uid: string; folder: string; category: string; manifest: string; thumbnail: string | null }

/** File name for a GLB download: the model's name, so the media bin shows it. */
const glbName = (req: DownloadRequest) => { try { return `${safeName((JSON.parse(req.manifest) as { name?: string }).name ?? "model")}.glb`; } catch { return "model.glb"; } };

/**
 * Download a model (GLB if offered, else the glTF zip) into the library. The licence is
 * re-checked against the model's own page before anything is saved.
 */
export async function download(settings: Settings, documents: string, req: DownloadRequest, wc: WebContents): Promise<{ dir: string; modelPath: string | null }> {
  const token = getToken(settings);
  if (!token) throw new Error("Add your Sketchfab API token first.");
  const auth = { Authorization: `Token ${token}` };
  const progress = (stage: string, fraction: number) => { if (!wc.isDestroyed()) wc.send("apex:asset-progress", { uid: req.uid, stage, fraction }); };

  if (MOCK) {
    const dir = path.join(libraryDir(documents), safeName(req.category), safeName(req.folder));
    await fsp.mkdir(dir, { recursive: true });
    await fsp.copyFile(process.env.APEX_SKETCHFAB_MOCK_MODEL!, path.join(dir, glbName(req)));
    await fsp.writeFile(path.join(dir, "asset.json"), req.manifest);
    progress("Done", 1);
    return { dir, modelPath: path.join(dir, glbName(req)) };
  }
  progress("Checking licence", 0);
  const info = await net.fetch(`${API}/models/${encodeURIComponent(req.uid)}`, { headers: { Accept: "application/json" } });
  if (!info.ok) throw new Error(`Couldn't read the model page (${info.status})`);
  const model = (await info.json()) as { license?: { slug?: string; label?: string }; isAgeRestricted?: boolean; isDownloadable?: boolean };
  const slug = model.license?.slug ?? (/cc0|public domain/i.test(model.license?.label ?? "") ? "cc0" : /^cc attribution$/i.test(model.license?.label ?? "") ? "by" : "");
  if (slug !== "cc0" && slug !== "by") throw new Error(`Skipped: its licence is "${model.license?.label ?? "unknown"}", not CC0 or CC-BY.`);
  if (model.isAgeRestricted) throw new Error("Skipped: the model is age-restricted.");

  const dl = await net.fetch(`${API}/models/${encodeURIComponent(req.uid)}/download`, { headers: { ...auth, Accept: "application/json" } });
  if (dl.status === 401 || dl.status === 403) throw new Error("Sketchfab refused the API token. Check it in Sketchfab → Settings → Password & API.");
  if (dl.status === 429) throw new Error("Sketchfab's download limit was reached; try again in a little while.");
  if (!dl.ok) throw new Error(`Sketchfab download failed (${dl.status})`);
  const links = (await dl.json()) as { glb?: { url: string }; gltf?: { url: string } };

  const dir = path.join(libraryDir(documents), safeName(req.category), safeName(req.folder));
  await fsp.mkdir(dir, { recursive: true });
  if (links.glb?.url) {
    const bytes = await fetchBytes(links.glb.url, (f) => progress("Downloading", f));
    await fsp.writeFile(path.join(dir, glbName(req)), bytes);
  } else if (links.gltf?.url) {
    const bytes = await fetchBytes(links.gltf.url, (f) => progress("Downloading", f));
    progress("Unpacking", 1);
    const files = await new Promise<Unzipped>((res, rej) => unzip(bytes, (e, o) => (e ? rej(e) : res(o))));
    for (const [name, data] of Object.entries(files)) {
      const rel = safeEntryPath(name);
      if (!rel) continue;
      const out = path.join(dir, rel);
      if (!out.startsWith(dir + path.sep)) continue;
      await fsp.mkdir(path.dirname(out), { recursive: true });
      await fsp.writeFile(out, data);
    }
  } else throw new Error("Sketchfab offered no glTF download for this model.");

  // Licence as Sketchfab states it now, plus the manifest the UI built.
  const manifest = { ...(JSON.parse(req.manifest) as object), license: slug };
  await fsp.writeFile(path.join(dir, "asset.json"), JSON.stringify(manifest, null, 2));
  if (req.thumbnail && /^https:\/\/([a-z0-9-]+\.)*sketchfab\.com\//i.test(req.thumbnail)) {
    try { await fsp.writeFile(path.join(dir, "thumbnail.jpg"), await fetchBytes(req.thumbnail, () => undefined)); } catch { /* thumbnail is optional */ }
  }
  progress("Done", 1);
  return { dir, modelPath: await bestModelFile(dir) };
}
