/**
 * A small software renderer for the proof run: the mannequin dressed in skin and clothing colours,
 * standing in a plain room (floor and wall), seen by a fixed camera. Each frame comes out as raw
 * RGB, the way a decoded video frame reaches the tracker.
 */
import { buildMannequin, cameraBasis, mannequinPose, rotateVec, type MocapCamera, type RigBone, type SourceFrame, type Vec3 } from "@apex/contract";

type RGB = [number, number, number];
const SKIN: RGB = [214, 168, 138], SHIRT: RGB = [52, 92, 150], PANTS: RGB = [58, 58, 70], SHOES: RGB = [235, 235, 235], HAIR: RGB = [60, 42, 30], EYE: RGB = [25, 25, 25];

export interface Dressed { bones: RigBone[]; rest: Map<string, Vec3>; pos: Float32Array; bone: string[]; tris: Uint32Array; color: RGB[] }

export function dressMannequin(): Dressed {
  const m = buildMannequin({});
  const rest = new Map<string, Vec3>();
  for (const b of m.bones) { const p = b.parent ? rest.get(b.parent)! : ([0, 0, 0] as Vec3); rest.set(b.name, [p[0] + (b.pos?.[0] ?? 0), p[1] + (b.pos?.[1] ?? 0), p[2] + (b.pos?.[2] ?? 0)]); }
  const bone = m.bones.map((b) => b.name);
  const vb = (i: number) => bone[m.skinIndex[i * 4]!]!;
  const eyeY = rest.get("LeftEye")![1];
  const colorOf = (i: number, mat: number): RGB => {
    if (mat === 2) return EYE;
    const b = vb(i); const y = m.positions[i * 3 + 1]!, z = m.positions[i * 3 + 2]!;
    let c: RGB;
    if (b === "Head" || b === "HeadTop_End") c = y > eyeY + 0.035 || (y > eyeY - 0.06 && z < -0.02) ? HAIR : SKIN;
    else if (/Neck|Hand/.test(b)) c = SKIN;
    else if (/Foot|Toe/.test(b)) c = SHOES;
    else if (/UpLeg|Leg|^Hips$/.test(b)) c = PANTS;
    else if (/ForeArm/.test(b)) c = SKIN; // short sleeves
    else c = SHIRT;
    return mat === 1 ? (c.map((v) => v * 0.9) as RGB) : c;
  };
  const tris: number[] = []; const color: RGB[] = [];
  for (const g of m.groups) for (let k = g.start; k < g.start + g.count; k += 3) { const a = m.indices[k]!, b = m.indices[k + 1]!, c = m.indices[k + 2]!; tris.push(a, b, c); color.push(colorOf(a, g.material)); }
  return { bones: m.bones, rest, pos: Float32Array.from(m.positions), bone: m.skinIndex.filter((_v, i) => i % 4 === 0).map((i) => bone[i]!), tris: Uint32Array.from(tris), color };
}

export class Renderer {
  readonly w: number; readonly h: number; bg: Uint8Array; px: Uint8Array; zb: Float32Array;
  private r: Vec3; private d: Vec3; private f: Vec3; private fx: number;
  constructor(private cam: MocapCamera) {
    this.w = cam.width; this.h = cam.height; [this.r, this.d, this.f] = cameraBasis(cam);
    this.fx = this.w / 2 / Math.tan((cam.fov * Math.PI) / 360);
    this.px = new Uint8Array(this.w * this.h * 3); this.zb = new Float32Array(this.w * this.h);
    this.bg = this.background();
  }
  private background(): Uint8Array {
    const { w, h, r, d, f, fx, cam } = this; const out = new Uint8Array(w * h * 3);
    // Wall 4 m behind the take's centre, square to the camera's view.
    const wallN: Vec3 = [-f[0], 0, -f[2]]; const nl = Math.hypot(wallN[0], wallN[2]) || 1; wallN[0] /= nl; wallN[2] /= nl;
    const wallP: Vec3 = [cam.target[0] - wallN[0] * 4, 0, cam.target[2] - wallN[2] * 4];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const a = (x - w / 2) / fx, b = (y - h / 2) / fx;
      const ray: Vec3 = [f[0] + r[0] * a + d[0] * b, f[1] + r[1] * a + d[1] * b, f[2] + r[2] * a + d[2] * b];
      const tw = ((wallP[0] - cam.eye[0]) * wallN[0] + (wallP[2] - cam.eye[2]) * wallN[2]) / (ray[0] * wallN[0] + ray[2] * wallN[2]);
      const tf = ray[1] < 0 ? -cam.eye[1] / ray[1] : Infinity;
      let c: RGB;
      if (tf < (tw > 0 ? tw : Infinity)) {
        const px = cam.eye[0] + ray[0] * tf, pz = cam.eye[2] + ray[2] * tf;
        const plank = Math.floor(pz / 0.18); const seam = Math.abs(pz / 0.18 - Math.round(pz / 0.18)) < 0.04;
        const shade = 0.92 + 0.08 * Math.sin(plank * 12.9898 + Math.floor((px + plank * 0.7) / 1.2) * 78.233);
        c = seam ? [120, 95, 70] : [Math.round(176 * shade), Math.round(142 * shade), Math.round(104 * shade)];
      } else {
        const hy = cam.eye[1] + ray[1] * tw; c = hy < 0.1 ? [235, 235, 230] : [218, 214, 205];
      }
      out.set(c, (y * w + x) * 3);
    }
    return out;
  }
  render(m: Dressed, frame: SourceFrame): Uint8Array {
    const { w, h, r, d, f, fx, cam } = this;
    this.px.set(this.bg); this.zb.fill(Infinity);
    const { P, W } = mannequinPose(m.bones, frame);
    const nV = m.pos.length / 3; const sx = new Float32Array(nV), sy = new Float32Array(nV), sz = new Float32Array(nV); const wp = new Float32Array(nV * 3);
    for (let i = 0; i < nV; i++) {
      const b = m.bone[i]!; const j = m.rest.get(b)!; const v: Vec3 = [m.pos[i * 3]! - j[0], m.pos[i * 3 + 1]! - j[1], m.pos[i * 3 + 2]! - j[2]];
      const q = rotateVec(W.get(b)!, v); const p = P.get(b)!; const x = p[0] + q[0] - cam.eye[0], y = p[1] + q[1] - cam.eye[1], z = p[2] + q[2] - cam.eye[2];
      wp[i * 3] = x; wp[i * 3 + 1] = y; wp[i * 3 + 2] = z;
      const cx = x * r[0] + y * r[1] + z * r[2], cy = x * d[0] + y * d[1] + z * d[2], cz = x * f[0] + y * f[1] + z * f[2];
      sz[i] = cz; sx[i] = w / 2 + (fx * cx) / cz; sy[i] = h / 2 + (fx * cy) / cz;
    }
    const L: Vec3 = [0.35, 0.85, 0.4]; const ll = Math.hypot(...L);
    for (let t = 0; t < m.tris.length; t += 3) {
      const a = m.tris[t]!, b = m.tris[t + 1]!, c = m.tris[t + 2]!;
      if (sz[a]! < 0.1 || sz[b]! < 0.1 || sz[c]! < 0.1) continue;
      const area = (sx[b]! - sx[a]!) * (sy[c]! - sy[a]!) - (sy[b]! - sy[a]!) * (sx[c]! - sx[a]!);
      if (Math.abs(area) < 1e-6) continue;
      // Normal from the posed positions, for light.
      const e1: Vec3 = [wp[b * 3]! - wp[a * 3]!, wp[b * 3 + 1]! - wp[a * 3 + 1]!, wp[b * 3 + 2]! - wp[a * 3 + 2]!], e2: Vec3 = [wp[c * 3]! - wp[a * 3]!, wp[c * 3 + 1]! - wp[a * 3 + 1]!, wp[c * 3 + 2]! - wp[a * 3 + 2]!];
      const n: Vec3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]; const nl = Math.hypot(...n) || 1;
      // Two-sided: face the camera.
      let nd = (n[0] * L[0] + n[1] * L[1] + n[2] * L[2]) / nl / ll; const toCam = -(n[0] * wp[a * 3]! + n[1] * wp[a * 3 + 1]! + n[2] * wp[a * 3 + 2]!); if (toCam < 0) nd = -nd;
      const k = 0.45 + 0.55 * Math.max(0, nd); const col = m.color[t / 3]!; const R = col[0] * k, G = col[1] * k, B = col[2] * k;
      const x0 = Math.max(0, Math.floor(Math.min(sx[a]!, sx[b]!, sx[c]!))), x1 = Math.min(w - 1, Math.ceil(Math.max(sx[a]!, sx[b]!, sx[c]!)));
      const y0 = Math.max(0, Math.floor(Math.min(sy[a]!, sy[b]!, sy[c]!))), y1 = Math.min(h - 1, Math.ceil(Math.max(sy[a]!, sy[b]!, sy[c]!)));
      const ia = 1 / sz[a]!, ib = 1 / sz[b]!, ic = 1 / sz[c]!;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const w0 = ((sx[b]! - px) * (sy[c]! - py) - (sy[b]! - py) * (sx[c]! - px)) / area, w1 = ((sx[c]! - px) * (sy[a]! - py) - (sy[c]! - py) * (sx[a]! - px)) / area, w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = 1 / (w0 * ia + w1 * ib + w2 * ic); const k2 = y * w + x;
        if (z >= this.zb[k2]!) continue; this.zb[k2] = z;
        this.px[k2 * 3] = R; this.px[k2 * 3 + 1] = G; this.px[k2 * 3 + 2] = B;
      }
    }
    return this.px;
  }
}
