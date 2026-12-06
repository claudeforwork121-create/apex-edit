/** Reusable props for the starter maps: buildings, trees, vehicles, street furniture. */
import * as THREE from "three";
import { compose, type Kit, type V3 } from "./kit";

export interface BuildingOpts {
  w: number; d: number; h: number;
  wall: string; floor: string; roof: string;
  /** Wall thickness. */
  t?: number;
  /** Door centre along the front wall (local X), or null for no door. */
  door?: number | null;
  /** Material of the (closed, posable) door leaf; default wood. */
  doorMat?: string;
  /** Window spacing in metres (0 = no windows). */
  windowEvery?: number;
  parapet?: number;
  /** Extra storeys above the first (each `h` high, with windows). */
  storeys?: number;
  glass?: string;
}

/**
 * A walkable box building at the kit's current origin (front faces +Z): four walls with a door
 * and windows, a floor slab, a roof slab and a parapet. Returns the roof height.
 */
export function building(k: Kit, o: BuildingOpts): number {
  const t = o.t ?? 0.35, storeys = 1 + (o.storeys ?? 0), every = o.windowEvery ?? 3.2;
  const windows = (len: number, skip?: number) => {
    const res: { c: number; w: number; y0: number; y1: number }[] = [];
    if (!every) return res;
    const n = Math.floor((len - 1.5) / every);
    for (let i = 0; i < n; i++) {
      const c = -((n - 1) * every) / 2 + i * every;
      if (skip !== undefined && Math.abs(c - skip) < 1.6) continue;
      res.push({ c, w: 1.0, y0: 1.0, y1: 2.1 });
    }
    return res;
  };
  for (let s = 0; s < storeys; s++) {
    const y = s * o.h;
    const doorHere = s === 0 && o.door !== null && o.door !== undefined;
    const front = [...windows(o.w, doorHere ? o.door! : undefined), ...(doorHere ? [{ c: o.door!, w: 1.2, y0: 0, y1: 2.2 }] : [])];
    k.at([0, y, o.d / 2 - t / 2], 0, () => { k.wall(o.wall, o.w, o.h, t, front); if (doorHere) k.door(o.doorMat ?? "wood", o.door!, 1.2, 2.2, t); });
    k.at([0, y, -o.d / 2 + t / 2], 180, () => k.wall(o.wall, o.w, o.h, t, windows(o.w)));
    k.at([-o.w / 2 + t / 2, y, 0], -90, () => k.wall(o.wall, o.d - 2 * t, o.h, t, windows(o.d - 2 * t)));
    k.at([o.w / 2 - t / 2, y, 0], 90, () => k.wall(o.wall, o.d - 2 * t, o.h, t, windows(o.d - 2 * t)));
    // Floor of this storey (the ground floor sits just above the ground to avoid z-fighting).
    k.box(o.floor, [o.w - 2 * t, 0.12, o.d - 2 * t], [0, y + 0.06, 0], 0, { jitter: 0.02 });
    if (o.glass && every) {
      // Dark glass set back in every window so facades read as windows from outside.
      for (const wv of windows(o.w, doorHere ? o.door! : undefined)) k.box(o.glass, [wv.w, wv.y1 - wv.y0, 0.04], [wv.c, y + (wv.y0 + wv.y1) / 2, o.d / 2 - t * 0.6], 0, { jitter: 0.04 });
      for (const wv of windows(o.w)) k.box(o.glass, [wv.w, wv.y1 - wv.y0, 0.04], [-wv.c, y + (wv.y0 + wv.y1) / 2, -o.d / 2 + t * 0.6], 0, { jitter: 0.04 });
    }
  }
  const top = storeys * o.h;
  k.box(o.roof, [o.w, 0.3, o.d], [0, top + 0.15, 0], 0, { jitter: 0.02 });
  const p = o.parapet ?? 0.6;
  if (p > 0) {
    k.box(o.wall, [o.w, p, 0.25], [0, top + 0.3 + p / 2, o.d / 2 - 0.125]);
    k.box(o.wall, [o.w, p, 0.25], [0, top + 0.3 + p / 2, -o.d / 2 + 0.125]);
    k.box(o.wall, [0.25, p, o.d - 0.5], [o.w / 2 - 0.125, top + 0.3 + p / 2, 0]);
    k.box(o.wall, [0.25, p, o.d - 0.5], [-o.w / 2 + 0.125, top + 0.3 + p / 2, 0]);
  }
  return top + 0.3;
}

export function conifer(k: Kit, base: V3, height: number): void {
  const trunkH = height * 0.3;
  k.cylinder("bark", 0.12 * height / 10, 0.22 * height / 10, trunkH + 0.5, [base[0], base[1] - 0.5, base[2]], 7);
  const tiers = 3;
  for (let i = 0; i < tiers; i++) {
    const r = (height * 0.28) * (1 - i * 0.24), h = height * 0.42;
    const y = base[1] + trunkH * 0.7 + i * height * 0.2;
    const g = new THREE.ConeGeometry(r, h, 9, 1);
    k.add("needles", g, compose([base[0], y + h / 2, base[2]], [0, k.rand() * 360, 0]), { jitter: 0.14 });
  }
}

export function broadleaf(k: Kit, base: V3, height: number): void {
  const trunkH = height * 0.45;
  k.cylinder("bark", 0.16 * height / 9, 0.28 * height / 9, trunkH + 0.5, [base[0], base[1] - 0.5, base[2]], 7);
  const blobs = 3 + Math.floor(k.rand() * 2);
  for (let i = 0; i < blobs; i++) {
    const r = height * (0.22 + k.rand() * 0.1);
    const a = k.rand() * Math.PI * 2, off = i === 0 ? 0 : height * 0.16;
    const g = new THREE.IcosahedronGeometry(1, 1);
    k.add("leaves", g, compose([base[0] + Math.cos(a) * off, base[1] + trunkH + r * 0.7 + (i === 0 ? r * 0.3 : 0), base[2] + Math.sin(a) * off], [0, k.rand() * 360, 0], [r, r * 0.8, r]), { jitter: 0.16 });
  }
}

/** A palm with a curved, segmented trunk and drooping fronds. */
export function palm(k: Kit, base: V3, height: number): void {
  const lean = k.rand() * 360, bend = 8 + k.rand() * 14;
  let p = new THREE.Vector3(...base).add(new THREE.Vector3(0, -0.3, 0));
  const segs = 7, segH = height / segs;
  for (let i = 0; i < segs; i++) {
    const tilt = (bend * (i + 1)) / segs;
    const dir = new THREE.Vector3(0, 1, 0).applyEuler(new THREE.Euler(tilt * Math.PI / 180, lean * Math.PI / 180, 0, "YXZ"));
    const mid = p.clone().addScaledVector(dir, segH / 2);
    const r = 0.22 - i * 0.012;
    k.add("palmBark", new THREE.CylinderGeometry(r * 0.92, r, segH * 1.04, 7), compose([mid.x, mid.y, mid.z], [tilt, lean, 0]), { jitter: 0.05 });
    p = p.addScaledVector(dir, segH);
  }
  const fronds = 9;
  for (let i = 0; i < fronds; i++) {
    const yaw = (i * 360) / fronds + k.rand() * 20, len = 3.2 + k.rand() * 0.8;
    const m = compose([p.x, p.y, p.z], [0, yaw, 0]).multiply(compose([0, 0, 0], [25 + k.rand() * 20, 0, 0])).multiply(compose([0, 0, len / 2]));
    k.add("palmLeaf", new THREE.BoxGeometry(0.75, 0.04, len), m, { jitter: 0.12 });
  }
}

/** A generic hatchback-style car (front faces +X). */
export function car(k: Kit, centre: V3, yawDeg: number, paint: number): void {
  k.at(centre, yawDeg, () => {
    k.box("paint", [4.3, 0.75, 1.8], [0, 0.6, 0], 0, { color: paint, jitter: 0.04 });
    k.box("paint", [2.3, 0.08, 1.62], [-0.35, 1.62, 0], 0, { color: paint, jitter: 0.04 });
    k.box("glass", [2.3, 0.62, 1.6], [-0.35, 1.28, 0]);
    k.box("rubber", [0.2, 0.25, 1.82], [2.12, 0.42, 0]);
    k.box("rubber", [0.2, 0.25, 1.82], [-2.12, 0.42, 0]);
    for (const [x, z] of [[1.35, 0.82], [1.35, -0.82], [-1.35, 0.82], [-1.35, -0.82]] as const) {
      k.add("rubber", new THREE.CylinderGeometry(0.33, 0.33, 0.24, 14), compose([x, 0.33, z], [90, 0, 0]));
    }
    k.box("lamp", [0.05, 0.14, 0.35], [2.16, 0.78, 0.6]);
    k.box("lamp", [0.05, 0.14, 0.35], [2.16, 0.78, -0.6]);
  });
}

/** A pickup truck with an open bed (front faces +X). */
export function pickup(k: Kit, centre: V3, yawDeg: number, paint: number): void {
  k.at(centre, yawDeg, () => {
    k.box("paint", [5.2, 0.8, 1.9], [0, 0.75, 0], 0, { color: paint, jitter: 0.04 });
    k.box("paint", [1.8, 0.75, 1.8], [0.7, 1.5, 0], 0, { color: paint, jitter: 0.04 });
    k.box("glass", [1.6, 0.55, 1.82], [0.7, 1.5, 0]);
    k.box("paint", [2.1, 0.45, 0.08], [-1.5, 1.37, 0.91], 0, { color: paint });
    k.box("paint", [2.1, 0.45, 0.08], [-1.5, 1.37, -0.91], 0, { color: paint });
    k.box("paint", [0.08, 0.45, 1.9], [-2.56, 1.37, 0], 0, { color: paint });
    for (const [x, z] of [[1.7, 0.86], [1.7, -0.86], [-1.6, 0.86], [-1.6, -0.86]] as const) {
      k.add("rubber", new THREE.CylinderGeometry(0.4, 0.4, 0.28, 14), compose([x, 0.4, z], [90, 0, 0]));
    }
  });
}

export function streetLight(k: Kit, base: V3, yawDeg: number): void {
  k.at(base, yawDeg, () => {
    k.cylinder("steel", 0.07, 0.11, 7, [0, 0, 0], 8);
    k.box("steel", [0.08, 0.08, 1.6], [0, 6.95, 0.75]);
    k.box("lamp", [0.3, 0.12, 0.55], [0, 6.86, 1.45]);
  });
}

export function crate(k: Kit, base: V3, size: number, yawDeg: number): void {
  k.box("wood", [size, size, size], [base[0], base[1] + size / 2, base[2]], yawDeg, { jitter: 0.12 });
}

export function barrel(k: Kit, base: V3, color: number): void {
  k.cylinder("barrel", 0.29, 0.29, 0.88, base, 14, { color, jitter: 0.08 });
}

/** A generic high-wing transport aircraft (nose toward +X). */
export function aircraft(k: Kit, centre: V3, yawDeg: number): void {
  k.at(centre, yawDeg, () => {
    k.add("hull", new THREE.CylinderGeometry(1.5, 1.5, 18, 18), compose([0, 2.6, 0], [0, 0, 90]));
    k.add("hull", new THREE.SphereGeometry(1.5, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), compose([9, 2.6, 0], [0, 0, -90], [1.6, 1, 1]));
    k.add("hull", new THREE.ConeGeometry(1.5, 6, 18), compose([-12, 3.1, 0], [0, 0, 90], [1, 1, 0.8]));
    k.box("hull", [3.2, 0.32, 26], [1, 4.25, 0]);
    k.box("hull", [2.2, 0.22, 9], [-14, 3.7, 0]);
    k.box("hull", [2.6, 4.2, 0.24], [-14.2, 5.6, 0], 0, { pitchDeg: 0 });
    for (const z of [-7, -3.6, 3.6, 7]) {
      k.add("hull", new THREE.CylinderGeometry(0.55, 0.6, 3.2, 12), compose([1.8, 3.75, z], [0, 0, 90]));
      k.box("steel", [0.1, 3.2, 0.25], [3.5, 3.75, z]);
    }
    k.box("glass", [0.9, 0.6, 2.1], [9.4, 3.4, 0], 0, { rollDeg: -20 });
    for (const [x, z] of [[7, 0], [-1, 1.6], [-1, -1.6]] as const) {
      k.add("rubber", new THREE.CylinderGeometry(0.45, 0.45, 0.35, 12), compose([x, 0.45, z], [90, 0, 0]));
      k.box("steel", [0.15, 0.8, 0.15], [x, 1.1, z]);
    }
  });
}
