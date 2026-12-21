/**
 * PBO, Arma's addon archive, written uncompressed. Layout: a header of entries (name, packing
 * method, original size, reserved, timestamp, data size), the first one carrying the properties
 * (prefix) and the last one empty, then the files' bytes, then a zero byte and the SHA-1 of
 * everything before it.
 */
export interface PboFile { path: string; data: Uint8Array }

const enc = new TextEncoder();

async function sha1(data: Uint8Array): Promise<Uint8Array> {
  const c = globalThis.crypto?.subtle;
  if (!c) throw new Error("SHA-1 isn't available here");
  return new Uint8Array(await c.digest("SHA-1", new Uint8Array(data)));
}

/** Packs files into a PBO. Paths use backslashes inside the archive; `prefix` is the addon's root path. */
export async function writePbo(files: readonly PboFile[], props: Record<string, string>, timestamp = Math.floor(Date.now() / 1000)): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const u32 = (...v: number[]) => { const b = new Uint8Array(4 * v.length); const dv = new DataView(b.buffer); v.forEach((x, i) => dv.setUint32(4 * i, x >>> 0, true)); return b; };
  const z = (s: string) => { const e = enc.encode(s); const b = new Uint8Array(e.length + 1); b.set(e); return b; };
  // Properties entry: empty name, "Vers" method.
  parts.push(z(""), u32(0x56657273, 0, 0, 0, 0));
  for (const [k, v] of Object.entries(props)) parts.push(z(k), z(v));
  parts.push(z(""));
  const list = files.map((f) => ({ path: f.path.replace(/\//g, "\\").replace(/^\\+/, "").toLowerCase(), data: f.data }));
  for (const f of list) parts.push(z(f.path), u32(0, 0, 0, timestamp, f.data.length));
  parts.push(z(""), u32(0, 0, 0, 0, 0));
  for (const f of list) parts.push(f.data);
  const body = concat(parts);
  const hash = await sha1(body);
  return concat([body, new Uint8Array([0]), hash]);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Reads an uncompressed PBO (for checks): properties and files. Throws if the checksum is wrong. */
export async function readPbo(data: Uint8Array): Promise<{ props: Record<string, string>; files: PboFile[] }> {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 0;
  const zs = () => { const s = o; while (data[o] !== 0) o++; const t = new TextDecoder().decode(data.subarray(s, o)); o++; return t; };
  const props: Record<string, string> = {};
  const entries: { path: string; size: number }[] = [];
  for (;;) {
    const name = zs();
    const method = dv.getUint32(o, true); const size = dv.getUint32(o + 16, true); o += 20;
    if (!name && method === 0x56657273) { for (;;) { const k = zs(); if (!k) break; props[k] = zs(); } continue; }
    if (!name) break;
    entries.push({ path: name, size });
  }
  const files = entries.map((e) => { const f = { path: e.path, data: data.slice(o, o + e.size) }; o += e.size; return f; });
  if (data[o] !== 0) throw new Error("No checksum");
  const want = await sha1(data.subarray(0, o));
  const got = data.subarray(o + 1, o + 21);
  if (want.some((b, i) => b !== got[i])) throw new Error("Checksum mismatch");
  return { props, files };
}
