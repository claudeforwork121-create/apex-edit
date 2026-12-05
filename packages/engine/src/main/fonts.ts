/**
 * System font families, read straight from the font files' OpenType `name`
 * tables (no permission prompt, works for per-user fonts too).
 */
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

function fontDirs(): string[] {
  const home = os.homedir();
  if (process.platform === "win32") {
    const win = process.env.WINDIR ?? "C:\\Windows";
    const local = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return [path.join(win, "Fonts"), path.join(local, "Microsoft", "Windows", "Fonts")];
  }
  if (process.platform === "darwin") return ["/System/Library/Fonts", "/Library/Fonts", path.join(home, "Library", "Fonts")];
  return ["/usr/share/fonts", "/usr/local/share/fonts", path.join(home, ".fonts"), path.join(home, ".local", "share", "fonts")];
}

async function walk(dir: string, out: string[], depth = 0): Promise<void> {
  if (depth > 4) return;
  let entries: import("node:fs").Dirent[];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, out, depth + 1);
    else if (/\.(ttf|otf|ttc|otc)$/i.test(e.name)) out.push(p);
  }
}

/** Family names from one font file (TTC collections contain several fonts). */
export function parseFontFamilies(buf: Buffer): string[] {
  if (buf.length < 12) return [];
  const tag = buf.toString("latin1", 0, 4);
  const offsets: number[] = [];
  if (tag === "ttcf") {
    const n = buf.readUInt32BE(8);
    for (let i = 0; i < n && 12 + i * 4 + 4 <= buf.length; i++) offsets.push(buf.readUInt32BE(12 + i * 4));
  } else {
    offsets.push(0);
  }
  const names = new Set<string>();
  for (const off of offsets) {
    const fam = familyAt(buf, off);
    if (fam) names.add(fam);
  }
  return [...names];
}

function familyAt(buf: Buffer, off: number): string | null {
  if (off + 12 > buf.length) return null;
  const numTables = buf.readUInt16BE(off + 4);
  let nameOff = -1;
  for (let i = 0; i < numTables; i++) {
    const rec = off + 12 + i * 16;
    if (rec + 16 > buf.length) return null;
    if (buf.toString("latin1", rec, rec + 4) === "name") { nameOff = buf.readUInt32BE(rec + 8); break; }
  }
  if (nameOff < 0 || nameOff + 6 > buf.length) return null;
  const count = buf.readUInt16BE(nameOff + 2);
  const strOff = nameOff + buf.readUInt16BE(nameOff + 4);
  let best: { score: number; value: string } | null = null;
  for (let i = 0; i < count; i++) {
    const r = nameOff + 6 + i * 12;
    if (r + 12 > buf.length) break;
    const platform = buf.readUInt16BE(r);
    const encoding = buf.readUInt16BE(r + 2);
    const lang = buf.readUInt16BE(r + 4);
    const nameId = buf.readUInt16BE(r + 6);
    const len = buf.readUInt16BE(r + 8);
    const o = strOff + buf.readUInt16BE(r + 10);
    if (nameId !== 1 && nameId !== 16) continue;
    if (o + len > buf.length) continue;
    let value: string;
    if (platform === 3 || platform === 0) {
      value = decodeUtf16BE(buf.subarray(o, o + len));
    } else if (platform === 1 && encoding === 0) {
      value = buf.toString("latin1", o, o + len);
    } else continue;
    value = value.replace(/\0/g, "").trim();
    if (!value) continue;
    // Prefer typographic family (16), Windows platform, English.
    const score = (nameId === 16 ? 4 : 0) + (platform === 3 ? 2 : 0) + (lang === 0x0409 || (platform === 1 && lang === 0) ? 1 : 0);
    if (!best || score > best.score) best = { score, value };
  }
  return best?.value ?? null;
}

function decodeUtf16BE(b: Buffer): string {
  let s = "";
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode(b.readUInt16BE(i));
  return s;
}

let cached: Promise<string[]> | null = null;

export function listSystemFonts(): Promise<string[]> {
  if (!cached) {
    cached = (async () => {
      const files: string[] = [];
      for (const d of fontDirs()) await walk(d, files);
      const names = new Set<string>();
      // Read only the head of each file: name tables sit near the start in practice,
      // but fall back to the full file if the table lies beyond it.
      for (const f of files) {
        try {
          const fh = await fsp.open(f, "r");
          try {
            const st = await fh.stat();
            const head = Buffer.alloc(Math.min(st.size, 512 * 1024));
            await fh.read(head, 0, head.length, 0);
            let fams = parseFontFamilies(head);
            if (fams.length === 0 && st.size > head.length) fams = parseFontFamilies(await fsp.readFile(f));
            for (const n of fams) names.add(n);
          } finally {
            await fh.close();
          }
        } catch { /* unreadable font */ }
      }
      return [...names].sort((a, b) => a.localeCompare(b));
    })();
  }
  return cached;
}
