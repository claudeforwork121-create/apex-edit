import path from "node:path";
import fsp from "node:fs/promises";
import { createHash } from "node:crypto";
import { unzip, type Unzipped } from "fflate";

const MARKER = ".apex-extracted";

const unzipAsync = (data: Uint8Array) =>
  new Promise<Unzipped>((res, rej) => unzip(data, (err, out) => (err ? rej(err) : res(out))));

/** Zip entry name → safe relative path, or null for junk and anything that would escape the folder. */
export function safeEntryPath(name: string): string | null {
  const parts = name.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
  if (!parts.length || parts.some((p) => p === ".." || /^[a-zA-Z]:$/.test(p))) return null;
  if (parts[0] === "__MACOSX" || parts.some((p) => p === ".DS_Store" || p.startsWith("._"))) return null;
  if (name.endsWith("/")) return null; // directory entry
  return parts.map((p) => p.replace(/[<>:"|?*\u0000-\u001f]/g, "_")).join(path.sep);
}

async function writeEntries(entries: Unzipped, dir: string, depth: number, files: string[]) {
  for (const [name, data] of Object.entries(entries)) {
    const rel = safeEntryPath(name);
    if (!rel) continue;
    const out = path.join(dir, rel);
    if (!out.startsWith(dir + path.sep)) continue;
    await fsp.mkdir(path.dirname(out), { recursive: true });
    if (/\.zip$/i.test(rel) && depth < 2) {
      // Sketchfab sometimes wraps the source files in a second zip.
      try {
        const sub = path.dirname(out); // unpack beside it so ../textures lookups still work
        await fsp.mkdir(sub, { recursive: true });
        await writeEntries(await unzipAsync(data), sub, depth + 1, files);
        continue;
      } catch { /* not a readable zip: keep it as a file */ }
    }
    await fsp.writeFile(out, data);
    files.push(out);
  }
}

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(p)));
    else if (e.name !== MARKER) out.push(p);
  }
  return out;
}

/** Unpack `zipPath` under `cacheRoot`, reusing an earlier unpack of the same unchanged file. */
export async function extractArchive(zipPath: string, cacheRoot: string): Promise<{ dir: string; files: string[] }> {
  const st = await fsp.stat(zipPath);
  const key = createHash("sha1").update(`${path.resolve(zipPath)}|${st.size}|${st.mtimeMs}`).digest("hex").slice(0, 10);
  const base = path.basename(zipPath).replace(/\.zip$/i, "").replace(/[^\w.\- ]+/g, "_").slice(0, 60) || "archive";
  const dir = path.resolve(cacheRoot, `${base}-${key}`);
  try {
    await fsp.access(path.join(dir, MARKER));
    return { dir, files: await listFiles(dir) };
  } catch { /* not unpacked yet */ }
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  const files: string[] = [];
  await writeEntries(await unzipAsync(new Uint8Array(await fsp.readFile(zipPath))), dir, 0, files);
  await fsp.writeFile(path.join(dir, MARKER), zipPath);
  return { dir, files };
}
