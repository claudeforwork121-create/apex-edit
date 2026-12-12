/**
 * Apex Edit's depth model: turns the tracker's picture points over 81 frames (40 before, 40 after)
 * into the body's 3D shape. The tracker's own 3D guess is the weak part of single-camera capture
 * (10–30° off on forearms and feet); its picture points are accurate, and motion over time tells
 * which way a limb points toward or away from the camera.
 *
 * A small dilated temporal convolution network (batch norm folded in), trained by Apex Edit on CMU
 * motion copied onto the mannequin and filmed by random tripod cameras (tools/mocap-lifter). Weights
 * ship with the app (packages/engine/resources/mocap/depth.bin); this file only parses and runs them.
 */
import type { PoseLandmarks } from "./mocap";

export interface DepthLayer { kind: "conv" | "out"; dilation: number; cout: number; cin: number; k: number; w: Float32Array; b: Float32Array }
export interface DepthModel { joints: number[]; rf: number; layers: DepthLayer[] }

/** Parse depth.bin: 4-byte header length, JSON header, then little-endian float32 weights. */
export function parseDepthModel(buf: ArrayBuffer | Uint8Array): DepthModel {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const hl = dv.getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(u8.subarray(4, 4 + hl))) as { version: number; joints: number[]; rf: number; layers: { kind: "conv" | "out"; dilation: number; shape: [number, number, number]; w: number; b: number }[] };
  if (head.version !== 1) throw new Error(`Unknown depth model version ${head.version}`);
  const start = 4 + hl; const n = (u8.byteLength - start) / 4;
  const all = new Float32Array(n); for (let i = 0; i < n; i++) all[i] = dv.getFloat32(start + i * 4, true);
  return {
    joints: head.joints, rf: head.rf,
    layers: head.layers.map((l) => { const [cout, cin, k] = l.shape; return { kind: l.kind, dilation: l.dilation, cout, cin, k, w: all.subarray(l.w, l.w + cout * cin * k), b: all.subarray(l.b, l.b + cout) }; }),
  };
}

/** One convolution over time: x is [cin][T] (rows), returns [cout][T − (k − 1)·dilation]. */
function conv(x: Float32Array[], l: DepthLayer, relu: boolean): Float32Array[] {
  const T = x[0]!.length; const To = T - (l.k - 1) * l.dilation; const out: Float32Array[] = [];
  for (let o = 0; o < l.cout; o++) {
    const row = new Float32Array(To).fill(l.b[o]!);
    for (let i = 0; i < l.cin; i++) {
      const xi = x[i]!;
      for (let k = 0; k < l.k; k++) {
        const w = l.w[(o * l.cin + i) * l.k + k]!; if (w === 0) continue; const off = k * l.dilation;
        for (let t = 0; t < To; t++) row[t]! += w * xi[t + off]!;
      }
    }
    if (relu) for (let t = 0; t < To; t++) if (row[t]! < 0) row[t] = 0;
    out.push(row);
  }
  return out;
}

/** Run the model over a whole clip: input per frame (joints × 2), output per frame (joints × 3). Edges repeat. */
export function runDepthModel(m: DepthModel, frames: readonly Float32Array[]): Float32Array[] {
  const pad = (m.rf - 1) / 2; const n = frames.length; const nin = frames[0]!.length;
  const x: Float32Array[] = Array.from({ length: nin }, (_v, c) => { const r = new Float32Array(n + 2 * pad); for (let t = 0; t < n + 2 * pad; t++) r[t] = frames[Math.min(n - 1, Math.max(0, t - pad))]![c]!; return r; });
  const L = m.layers;
  let h = conv(x, L[0]!, true);
  for (let i = 1; i + 1 < L.length; i += 2) {
    const d = L[i]!.dilation; const y = conv(h, L[i]!, true); const z = conv(y, L[i + 1]!, true);
    h = z.map((row, c) => { const r = h[c]!; for (let t = 0; t < row.length; t++) row[t]! += r[t + d]!; return row; });
  }
  const o = conv(h, L[L.length - 1]!, false);
  return Array.from({ length: n }, (_v, t) => Float32Array.from(o, (row) => row[t]!));
}

const FACE = [1, 2, 3, 4, 5, 6, 9, 10];
/** Share of the tracker's own 3D guess mixed into the model's (its errors are different, so a little helps). */
const TRACKER_BLEND = 0.2;

/**
 * Replace the tracker's 3D points with the depth model's (camera axes, hip-centred, at the tracker's
 * own scale). Frames where no one was found stay null; short gaps are bridged for the model only.
 */
export function liftWithModel(people: readonly (PoseLandmarks | null)[], aspect: number, fovDeg: number, models: DepthModel | readonly DepthModel[]): (PoseLandmarks | null)[] {
  const ms: readonly DepthModel[] = Array.isArray(models) ? (models as readonly DepthModel[]) : [models as DepthModel]; const m = ms[0]!;
  const n = people.length; const J = m.joints; const f = aspect / 2 / Math.tan((fovDeg * Math.PI) / 360);
  const jx = (p: PoseLandmarks, j: number): [number, number] => [((p.image[j * 3]! - 0.5) * aspect) / f, (p.image[j * 3 + 1]! - 0.5) / f];
  const first = people.findIndex(Boolean); if (first < 0) return [...people];
  // Picture points per frame (camera-normalised), gaps held from the nearest found frame.
  const raw: ([number, number][] | null)[] = people.map((p) => (p ? J.map((j) => jx(p, j)) : null));
  const filled: [number, number][][] = []; let last = raw[first]!;
  for (let t = 0; t < n; t++) { if (raw[t]) last = raw[t]!; filled.push(last); }
  const li = J.indexOf(23), ri = J.indexOf(24), ls = J.indexOf(11), rs = J.indexOf(12);
  const mid = (a: [number, number], b: [number, number]): [number, number] => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const torsos = raw.filter(Boolean).map((r) => { const h = mid(r![li]!, r![ri]!), s = mid(r![ls]!, r![rs]!); return Math.hypot(h[0] - s[0], h[1] - s[1]); }).sort((a, b) => a - b);
  const torso2 = torsos[Math.floor(torsos.length / 2)]! || 1;
  const input = filled.map((r) => { const h = mid(r[li]!, r[ri]!); const v = new Float32Array(J.length * 2); r.forEach((q, k) => { v[k * 2] = (q[0] - h[0]) / torso2; v[k * 2 + 1] = (q[1] - h[1]) / torso2; }); return v; });
  // Each model runs once (a mirrored second pass gained only 0.1° for twice the time); several models are averaged.
  const runs = ms.map((mm) => runDepthModel(mm, input));
  const out = runs[0]!.map((o, t) => o.map((v, i) => runs.reduce((a, r) => a + r[t]![i]!, 0) / runs.length));
  // The tracker's torso length sets the scale, so limb lengths stay comparable with its 3D guess.
  const W = (p: PoseLandmarks, i: number): [number, number, number] => [p.world[i * 3]!, p.world[i * 3 + 1]!, p.world[i * 3 + 2]!];
  const tl = people.filter(Boolean).map((p) => { const h = W(p!, 23).map((v, c) => (v + W(p!, 24)[c]!) / 2), s = W(p!, 11).map((v, c) => (v + W(p!, 12)[c]!) / 2); return Math.hypot(h[0]! - s[0]!, h[1]! - s[1]!, h[2]! - s[2]!); }).sort((a, b) => a - b);
  const scale = tl[Math.floor(tl.length / 2)]! || 0.5;
  return people.map((p, t) => {
    if (!p) return null;
    const o = out[t]!; const world = [...p.world];
    const put = (j: number, v: [number, number, number]) => { world[j * 3] = v[0]; world[j * 3 + 1] = v[1]; world[j * 3 + 2] = v[2]; };
    const get = (j: number): [number, number, number] => [world[j * 3]!, world[j * 3 + 1]!, world[j * 3 + 2]!];
    const old = J.map((j) => W(p, j));
    const A = TRACKER_BLEND;
    const hc = W(p, 23).map((v, c) => (v + W(p, 24)[c]!) / 2);
    J.forEach((j, k) => { const tw = W(p, j); put(j, [0, 1, 2].map((c) => (1 - A) * o[k * 3 + c]! * scale + A * (tw[c]! - hc[c]!)) as [number, number, number]); });
    // Points the model doesn't predict keep their offset from a nearby predicted point.
    const follow = (j: number, ref: number) => { const r0 = old[J.indexOf(ref)]!, r1 = get(ref), w0 = W(p, j); put(j, [r1[0] + w0[0] - r0[0], r1[1] + w0[1] - r0[1], r1[2] + w0[2] - r0[2]]); };
    for (const j of FACE) follow(j, 0);
    follow(17, 15); follow(21, 15); follow(18, 16); follow(22, 16);
    return { world, image: p.image, vis: p.vis };
  });
}
