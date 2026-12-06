/**
 * The starter map set: six original environments built procedurally (CC0, made for Apex Edit).
 * Each builder returns the merged geometry, spawn points on the ground, and a height function
 * the tests use to check that spawns and props sit on the surface.
 */
import * as THREE from "three";
import { fbm, Kit, smoothstep, type MatSpec, type Spawn, type V3 } from "./kit";
import { aircraft, barrel, broadleaf, building, car, conifer, crate, palm, pickup, streetLight } from "./props";

export type StarterMapId = "desert-compound" | "urban-street" | "forest" | "airfield" | "interior" | "beach";

export interface StarterMapLight { name: string; position: V3; color: [number, number, number]; intensity: number; range: number }

export interface StarterMap {
  id: StarterMapId;
  name: string;
  description: string;
  tags: string[];
  spawns: Spawn[];
  /** Suggested look: background colour (linear RGB) and distance fog in metres. */
  environment: { background: [number, number, number]; fog?: { near: number; far: number } };
  /** Practical lights for enclosed maps (added with the map). */
  lights?: StarterMapLight[];
  group: THREE.Group;
  /** Terrain height at (x, z), ignoring buildings and props. */
  groundAt: (x: number, z: number) => number;
  triangles: number;
}

export const STARTER_MAPS: { id: StarterMapId; name: string }[] = [
  { id: "desert-compound", name: "Desert compound" },
  { id: "urban-street", name: "Urban street" },
  { id: "forest", name: "Forest" },
  { id: "airfield", name: "Airfield" },
  { id: "interior", name: "Office and warehouse interior" },
  { id: "beach", name: "Beach landing" },
];

const C = (hex: number) => new THREE.Color(hex);
const mix = (a: THREE.Color, b: THREE.Color, t: number) => a.clone().lerp(b, Math.max(0, Math.min(1, t)));

const COMMON: Record<string, MatSpec> = {
  wood: { color: 0x8a6a45, roughness: 0.85 },
  barrel: { color: 0x4d5a3a, roughness: 0.55, metalness: 0.4 },
  steel: { color: 0x6c7074, roughness: 0.45, metalness: 0.85 },
  rubber: { color: 0x1c1c1c, roughness: 0.9 },
  glass: { color: 0x1d262c, roughness: 0.08, metalness: 0.2 },
  paint: { color: 0x9a9a9a, roughness: 0.35, metalness: 0.45 },
  lamp: { color: 0xfff2d8, roughness: 0.3, emissive: 0xffe9c4, emissiveIntensity: 2 },
  rock: { color: 0x7a7266, roughness: 0.92 },
};

export function buildStarterMap(id: StarterMapId): StarterMap {
  switch (id) {
    case "desert-compound": return desertCompound();
    case "urban-street": return urbanStreet();
    case "forest": return forest();
    case "airfield": return airfield();
    case "interior": return interior();
    case "beach": return beach();
  }
}

function finish(k: Kit, m: Omit<StarterMap, "group" | "triangles">): StarterMap {
  const triangles = k.triangleCount();
  return { ...m, group: k.build(), triangles };
}

/* ------------------------------------------------------------------ */

function desertCompound(): StarterMap {
  const k = new Kit("Desert compound", {
    ...COMMON,
    ground: { color: 0xffffff, roughness: 0.95, texture: "sand" },
    mud: { color: 0xb59a76, roughness: 0.93 },
    mudFloor: { color: 0x9c8466, roughness: 0.95 },
    palmBark: { color: 0x7a6248, roughness: 0.9 },
    palmLeaf: { color: 0x5f7a37, roughness: 0.75, doubleSide: true },
    cloth: { color: 0x8a5a3a, roughness: 0.95, doubleSide: true },
  }, 1101);
  const dunes = fbm(11, 4);
  const groundAt = (x: number, z: number) => {
    const r = Math.hypot(x, z);
    return (dunes(x / 55, z / 55) - 0.45) * 9 * smoothstep(42, 110, r) + (dunes(x / 9, z / 9) - 0.5) * 0.25 * smoothstep(30, 45, r);
  };
  const sand = C(0xd8bf93), dark = C(0xb99c70), track = C(0xa88c66);
  k.terrain("ground", [420, 420], [168, 168], groundAt, (x, z, h, slope) => {
    let c = mix(sand, dark, dunes(x / 6, z / 6) * 0.9 + slope * 2);
    if (Math.abs(z - 24) < 3 && x > -10 && x < 200) c = mix(c, track, 0.55); // vehicle track to the gate
    return c.multiplyScalar(0.96 + h * 0.006);
  });
  // Compound wall, 50 x 44 m, with a gate gap in the south wall.
  const W = 50, D = 44, wallH = 2.6;
  k.at([0, 0, D / 2], 0, () => k.wall("mud", W, wallH, 0.5, [{ c: 6, w: 5, y0: 0, y1: wallH }]));
  k.at([0, 0, -D / 2], 180, () => k.wall("mud", W, wallH, 0.5));
  k.at([-W / 2, 0, 0], -90, () => k.wall("mud", D - 1, wallH, 0.5));
  k.at([W / 2, 0, 0], 90, () => k.wall("mud", D - 1, wallH, 0.5));
  // Gate posts and a steel gate leaf standing open.
  k.box("mud", [0.9, 3.2, 0.9], [3.2, 1.6, D / 2]); k.box("mud", [0.9, 3.2, 0.9], [8.8, 1.6, D / 2]);
  k.box("steel", [2.4, 2.2, 0.08], [8.6, 1.15, D / 2 + 1.2], 80);
  // Buildings: main house (two storeys), two single-storey houses, a storeroom.
  k.at([-12, 0, -10], 0, () => building(k, { w: 14, d: 10, h: 3.1, wall: "mud", floor: "mudFloor", roof: "mud", door: 2, storeys: 1, windowEvery: 3.4, parapet: 0 }));
  k.at([12, 0, -12], 0, () => building(k, { w: 11, d: 8, h: 3.0, wall: "mud", floor: "mudFloor", roof: "mud", door: -2 }));
  k.at([15, 0, 6], -90, () => building(k, { w: 9, d: 7, h: 2.9, wall: "mud", floor: "mudFloor", roof: "mud", door: 0, windowEvery: 3 }));
  k.at([-16, 0, 11], 90, () => building(k, { w: 7, d: 6, h: 2.6, wall: "mud", floor: "mudFloor", roof: "mud", door: 1, windowEvery: 0 }));
  // Stairs up to the main roof (outside, against the east wall).
  for (let i = 0; i < 15; i++) k.box("mud", [1.2, 0.4333 * (i + 1), 0.42], [-4.4, 0.21667 * (i + 1), -14.4 + i * 0.42], 0, { jitter: 0.01 });
  // Water tank on legs, a shade awning, crates, barrels, a pickup.
  for (const [x, z] of [[-1, 1], [1, 1], [1, -1], [-1, -1]] as const) k.box("steel", [0.15, 4, 0.15], [20 + x * 1.1, 2, -18 + z * 1.1]);
  k.cylinder("steel", 1.5, 1.5, 2.2, [20, 4, -18], 18);
  for (const [x, z] of [[-1, 1], [1, 1], [1, -1], [-1, -1]] as const) k.cylinder("wood", 0.07, 0.07, 2.5, [-2 + x * 3, 0, 8 + z * 2], 6);
  k.box("cloth", [6.4, 0.04, 4.4], [-2, 2.52, 8], 0, { rollDeg: 4 });
  for (let i = 0; i < 9; i++) crate(k, [-8 + (i % 3) * 1.15, 0, 16 - Math.floor(i / 3) * 1.15], 1.05, k.rand() * 8);
  crate(k, [-7, 1.05, 15], 1.0, 20);
  for (let i = 0; i < 7; i++) barrel(k, [17 + (i % 4) * 0.62, 0, 16 + Math.floor(i / 4) * 0.62], [0x4d5a3a, 0x6b3a2a, 0x2f4a5a][i % 3]!);
  pickup(k, [4, 0, 12], 200, 0xd6d1c4);
  pickup(k, [40, groundAt(40, 26), 26], 175, 0x8c3a2e);
  // Palms inside and outside, dry rocks on the dunes.
  for (const [x, z] of [[-20, -2], [6, -2], [22, 18], [-22, -18]] as const) palm(k, [x, 0, z], 8 + k.rand() * 3);
  for (let i = 0; i < 26; i++) {
    const a = k.rand() * Math.PI * 2, r = 45 + k.rand() * 140, x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (Math.abs(z - 24) < 6 && x > 0) continue;
    if (k.rand() < 0.3) palm(k, [x, groundAt(x, z), z], 7 + k.rand() * 4);
    else k.rock("rock", [x, groundAt(x, z), z], [1 + k.rand() * 2.5, 0.6 + k.rand(), 1 + k.rand() * 2], k.rand() * 360, 0xa38e72);
  }
  return finish(k, {
    id: "desert-compound", name: "Desert compound",
    description: "A walled mud-brick compound on open dunes: a two-storey main house with roof access, three outbuildings, a gate, a water tower and a vehicle track.",
    tags: ["desert", "compound", "buildings", "outdoor", "day"],
    spawns: [
      { name: "Gate", position: [6, groundAt(6, 30), 30], yawDeg: 180 },
      { name: "Courtyard", position: [0, 0, 2], yawDeg: 0 },
      { name: "Main house roof", position: [-12, 6.5, -10], yawDeg: 180 },
      { name: "Overwatch dune", position: [70, groundAt(70, 60), 60], yawDeg: -130 },
    ],
    environment: { background: [0.62, 0.7, 0.82], fog: { near: 120, far: 600 } },
    groundAt,
  });
}

function urbanStreet(): StarterMap {
  const k = new Kit("Urban street", {
    ...COMMON,
    asphalt: { color: 0x34363a, roughness: 0.9 },
    concrete: { color: 0x9b9890, roughness: 0.88 },
    curb: { color: 0xb0ada6, roughness: 0.85 },
    paintLine: { color: 0xe8e4d8, roughness: 0.7 },
    brick: { color: 0x8a5a48, roughness: 0.9 },
    plaster: { color: 0xc8c0b0, roughness: 0.9 },
    floorTile: { color: 0x77736c, roughness: 0.7 },
    roofTar: { color: 0x3c3c3e, roughness: 0.95 },
    storeGlass: { color: 0x2a3640, roughness: 0.05, metalness: 0.3 },
    leaves: { color: 0x4e6b34, roughness: 0.8 },
    bark: { color: 0x5a4636, roughness: 0.9 },
    dumpster: { color: 0x2f5a3a, roughness: 0.6, metalness: 0.5 },
  }, 2202);
  const groundAt = (x: number, z: number) => (Math.abs(z) < 5 || Math.abs(x) < 5 ? 0 : 0.15);
  const L = 320, roadW = 10, walk = 4;
  // Roads (main street along X, a cross street along Z), sidewalks raised 15 cm with curbs.
  k.box("asphalt", [L, 0.1, roadW], [0, -0.05, 0]);
  k.box("asphalt", [roadW, 0.1, L * 0.6], [0, -0.05, 0]);
  k.box("concrete", [L + 40, 0.1, L * 0.8], [0, -0.16, 0]);
  // Raised lots behind the sidewalks, level with them, so buildings stand on solid ground.
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x0 = roadW / 2 + walk, x1 = L / 2 + 20, z0 = roadW / 2 + walk, z1 = L * 0.4;
    k.box("concrete", [x1 - x0, 0.3, z1 - z0], [sx * (x0 + x1) / 2, -0.001, sz * (z0 + z1) / 2], 0, { jitter: 0.01 });
  }
  for (const s of [-1, 1]) {
    for (const [x0, x1] of [[-L / 2, -roadW / 2], [roadW / 2, L / 2]] as const) {
      const cx = (x0 + x1) / 2, len = x1 - x0;
      k.box("concrete", [len, 0.15, walk], [cx, 0.075, s * (roadW / 2 + walk / 2)], 0, { jitter: 0.02 });
      k.box("curb", [len, 0.17, 0.2], [cx, 0.085, s * (roadW / 2 + 0.1)]);
    }
    for (const [z0, z1] of [[-L * 0.3, -roadW / 2 - walk], [roadW / 2 + walk, L * 0.3]] as const) {
      k.box("concrete", [walk, 0.15, z1 - z0], [s * (roadW / 2 + walk / 2), 0.075, (z0 + z1) / 2], 0, { jitter: 0.02 });
      k.box("curb", [0.2, 0.17, z1 - z0], [s * (roadW / 2 + 0.1), 0.085, (z0 + z1) / 2]);
    }
  }
  // Lane markings and crosswalks.
  for (let x = -L / 2 + 4; x < L / 2 - 4; x += 9) if (Math.abs(x) > 12) k.box("paintLine", [4, 0.012, 0.15], [x, 0.006, 0]);
  for (let z = -L * 0.3 + 4; z < L * 0.3 - 4; z += 9) if (Math.abs(z) > 12) k.box("paintLine", [0.15, 0.012, 4], [0, 0.006, z]);
  for (let i = -4; i <= 4; i++) {
    k.box("paintLine", [3, 0.012, 0.5], [-8.5, 0.006, i * 1.0]); k.box("paintLine", [3, 0.012, 0.5], [8.5, 0.006, i * 1.0]);
    k.box("paintLine", [0.5, 0.012, 3], [i * 1.0, 0.006, -8.5]); k.box("paintLine", [0.5, 0.012, 3], [i * 1.0, 0.006, 8.5]);
  }
  // Building blocks along both sides of the main street (fronts face the street).
  const walls = ["brick", "plaster", "concrete"];
  for (const s of [-1, 1]) {
    for (const [x0, x1] of [[-L / 2 + 6, -roadW / 2 - walk - 1], [roadW / 2 + walk + 1, L / 2 - 6]] as const) {
      let x = x0;
      while (x < x1 - 8) {
        const w = Math.min(x1 - x, 12 + k.rand() * 12), d = 14 + k.rand() * 6, storeys = 1 + Math.floor(k.rand() * 5);
        const z = s * (roadW / 2 + walk + d / 2 + 0.2);
        const wall = walls[Math.floor(k.rand() * walls.length)]!;
        k.at([x + w / 2, 0.15, z], s > 0 ? 180 : 0, () => {
          // Door near one end; shopfront glass across the rest of the ground floor.
          const bw = w - 0.6, side = k.rand() < 0.5 ? -1 : 1, door = side * (bw / 2 - 1.6);
          building(k, { w: bw, d, h: 3.4, wall, floor: "floorTile", roof: "roofTar", door, storeys, glass: "glass", windowEvery: 2.8, parapet: 0.9 });
          const g0 = side > 0 ? -bw / 2 + 0.8 : door + 1.0, g1 = side > 0 ? door - 1.0 : bw / 2 - 0.8;
          if (g1 - g0 > 1) k.box("storeGlass", [g1 - g0, 1.8, 0.05], [(g0 + g1) / 2, 1.6, d / 2 + 0.03]);
          k.box("paint", [w - 1.2, 0.6, 0.12], [0, 3.0, d / 2 + 0.1], 0, { color: [0x8c2f2a, 0x2a4a6c, 0x2f5a3a, 0x6c5a2a][Math.floor(k.rand() * 4)]! });
        });
        x += w;
      }
    }
  }
  // Street lights, trees in pits, parked cars, dumpsters in the alley mouths.
  for (let x = -L / 2 + 10; x < L / 2; x += 24) {
    if (Math.abs(x) < 12) continue;
    streetLight(k, [x, 0.15, roadW / 2 + 0.6], 180);
    streetLight(k, [x + 12, 0.15, -roadW / 2 - 0.6], 0);
    if (Math.abs(x + 6) > 14) broadleaf(k, [x + 6, 0.15, roadW / 2 + walk - 1], 6 + k.rand() * 2);
  }
  const paints = [0x9a2a24, 0x1f3550, 0xd8d6d0, 0x2a2a2c, 0x6a7078, 0x2f4a36];
  for (let x = -L / 2 + 14; x < L / 2 - 10; x += 6.2) {
    if (Math.abs(x) < 16 || k.rand() < 0.35) continue;
    const side = k.rand() < 0.5 ? 1 : -1;
    car(k, [x, 0, side * (roadW / 2 - 1.2)], side > 0 ? 0 : 180, paints[Math.floor(k.rand() * paints.length)]!);
  }
  for (const [x, z] of [[30, 8.2], [-55, -8.2], [80, -8.2]] as const) k.box("dumpster", [1.9, 1.3, 1.1], [x, 0.8, z]);
  return finish(k, {
    id: "urban-street", name: "Urban street",
    description: "A city main street with a four-way intersection: walkable shop buildings up to six storeys, sidewalks and curbs, crosswalks, street lights, trees and parked cars.",
    tags: ["urban", "city", "street", "buildings", "outdoor", "day"],
    spawns: [
      { name: "Intersection", position: [0, 0, 0], yawDeg: 90 },
      { name: "Street west", position: [-120, 0, -2.5], yawDeg: 90 },
      { name: "Street east", position: [120, 0, 2.5], yawDeg: -90 },
      { name: "Sidewalk", position: [40, 0.15, 7], yawDeg: -90 },
    ],
    environment: { background: [0.6, 0.66, 0.74], fog: { near: 90, far: 420 } },
    groundAt,
  });
}

function forest(): StarterMap {
  const k = new Kit("Forest", {
    ...COMMON,
    ground: { color: 0xffffff, roughness: 0.95, texture: "grass" },
    bark: { color: 0x4a3a2c, roughness: 0.92 },
    needles: { color: 0x2f4a2c, roughness: 0.85 },
    leaves: { color: 0x48662e, roughness: 0.8 },
    logWall: { color: 0x6a5038, roughness: 0.9 },
    roofShingle: { color: 0x3a3430, roughness: 0.9 },
  }, 3303);
  const hills = fbm(33, 5);
  const pathZ = (x: number) => Math.sin(x / 38) * 18;
  const base = (x: number, z: number) => (hills(x / 90, z / 90) - 0.5) * 26 + (hills(x / 14, z / 14) - 0.5) * 1.2;
  const flat = (x: number, z: number) => 1 - smoothstep(10, 22, Math.hypot(x - 30, z - pathZ(30) - 16));
  const groundAt = (x: number, z: number) => {
    const onPath = 1 - smoothstep(2, 6, Math.abs(z - pathZ(x)));
    const h = base(x, z) * (1 - onPath * 0.35) - onPath * 0.25;
    const f = flat(x, z);
    return h * (1 - f) + base(30, pathZ(30) + 16) * f;
  };
  const grass = C(0x5d7038), moss = C(0x40552c), dirt = C(0x6d5a40), rock = C(0x6a6a62);
  k.terrain("ground", [420, 420], [180, 180], groundAt, (x, z, h, slope) => {
    let c = mix(grass, moss, hills(x / 7, z / 7) * 1.2 - 0.1);
    c = mix(c, rock, smoothstep(0.18, 0.4, slope));
    c = mix(c, dirt, 1 - smoothstep(1.4, 3.4, Math.abs(z - pathZ(x))));
    return c;
  });
  // Cabin in a clearing beside the path.
  const cx = 30, cz = pathZ(30) + 16, cy = groundAt(cx, cz);
  k.at([cx, cy, cz], 180, () => {
    const top = building(k, { w: 8, d: 6, h: 2.8, wall: "logWall", floor: "wood", roof: "logWall", door: 0, windowEvery: 2.8, parapet: 0 });
    k.box("roofShingle", [9, 0.2, 4.0], [0, top + 1.0, 1.5], 0, { pitchDeg: 28 });
    k.box("roofShingle", [9, 0.2, 4.0], [0, top + 1.0, -1.5], 0, { pitchDeg: -28 });
    k.box("rock", [0.8, 2.6, 0.8], [2.6, top + 1.1, -0.8]);
    k.box("wood", [3, 0.15, 1.6], [0, 0.4, 3.9]);
  });
  // Trees: conifers on slopes, broadleaf lower down, kept off the path and the clearing.
  let placed = 0;
  for (let i = 0; i < 2600 && placed < 620; i++) {
    const x = (k.rand() - 0.5) * 400, z = (k.rand() - 0.5) * 400;
    if (Math.abs(z - pathZ(x)) < 4.5 || flat(x, z) > 0.05 || Math.hypot(x, z) < 6) continue;
    const y = groundAt(x, z);
    if (k.rand() < 0.68) conifer(k, [x, y, z], 11 + k.rand() * 9);
    else broadleaf(k, [x, y, z], 8 + k.rand() * 5);
    placed++;
  }
  for (let i = 0; i < 70; i++) {
    const x = (k.rand() - 0.5) * 380, z = (k.rand() - 0.5) * 380;
    if (Math.abs(z - pathZ(x)) < 3) continue;
    k.rock("rock", [x, groundAt(x, z) + 0.1, z], [0.6 + k.rand() * 2, 0.4 + k.rand() * 1.2, 0.6 + k.rand() * 2], k.rand() * 360);
  }
  for (let i = 0; i < 18; i++) {
    const x = (k.rand() - 0.5) * 300, z = (k.rand() - 0.5) * 300;
    if (Math.abs(z - pathZ(x)) < 4) continue;
    k.add("bark", new THREE.CylinderGeometry(0.3, 0.35, 7 + k.rand() * 4, 8), new THREE.Matrix4().compose(new THREE.Vector3(x, groundAt(x, z) + 0.25, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, k.rand() * Math.PI, 0, "YXZ")), new THREE.Vector3(1, 1, 1)), { jitter: 0.1 });
  }
  return finish(k, {
    id: "forest", name: "Forest",
    description: "Rolling wooded hills with a winding dirt path, about 600 conifers and broadleaf trees, rocks, fallen logs and a log cabin in a clearing.",
    tags: ["forest", "woods", "nature", "hills", "outdoor", "day"],
    spawns: [
      { name: "Path start", position: [-150, groundAt(-150, pathZ(-150)), pathZ(-150)], yawDeg: 90 },
      { name: "Path centre", position: [0, groundAt(0, pathZ(0)), pathZ(0)], yawDeg: 90 },
      { name: "Cabin", position: [cx, cy, cz - 6], yawDeg: 0 },
      { name: "Clearing", position: [cx + 8, groundAt(cx + 8, cz + 2), cz + 2], yawDeg: -90 },
    ],
    environment: { background: [0.55, 0.64, 0.7], fog: { near: 40, far: 260 } },
    groundAt,
  });
}

function airfield(): StarterMap {
  const k = new Kit("Airfield", {
    ...COMMON,
    ground: { color: 0xffffff, roughness: 0.95, texture: "grass" },
    asphalt: { color: 0x3a3b3d, roughness: 0.88 },
    concrete: { color: 0x9a978f, roughness: 0.85 },
    paintLine: { color: 0xe8e6de, roughness: 0.7 },
    hangar: { color: 0x7a7f80, roughness: 0.5, metalness: 0.7, doubleSide: true },
    hull: { color: 0x5b6450, roughness: 0.55, metalness: 0.3 },
    plaster: { color: 0xc6c2b8, roughness: 0.85 },
    floorTile: { color: 0x7d7a74, roughness: 0.7 },
    roofTar: { color: 0x3c3c3e, roughness: 0.95 },
    tank: { color: 0xd6d3cb, roughness: 0.45, metalness: 0.6 },
    windsock: { color: 0xe86a2a, roughness: 0.8, doubleSide: true },
  }, 4404);
  const n = fbm(44, 4);
  const groundAt = (x: number, z: number) => (n(x / 120, z / 120) - 0.5) * 3 * smoothstep(230, 330, Math.abs(z - 60)) * smoothstep(480, 560, Math.abs(x));
  k.terrain("ground", [1400, 800], [140, 80], groundAt, (x, z) => mix(C(0x6b7a3e), C(0x8a8650), n(x / 18, z / 18) * 1.3 - 0.2));
  // Runway 900 x 30 m along X with threshold bars, centreline and edge lines; a taxiway and apron.
  k.box("asphalt", [900, 0.12, 30], [0, 0.0, 0]);
  for (let x = -420; x < 420; x += 30) k.box("paintLine", [16, 0.012, 0.8], [x, 0.066, 0]);
  for (const s of [-1, 1]) {
    k.box("paintLine", [900, 0.012, 0.6], [0, 0.066, s * 14]);
    for (let i = 0; i < 6; i++) { k.box("paintLine", [28, 0.012, 1.6], [s * 430, 0.066, -11 + i * 1.8 + (i >= 3 ? 4 : 0)]); }
  }
  k.box("asphalt", [600, 0.12, 18], [0, 0, 60]);
  k.box("paintLine", [600, 0.012, 0.25], [0, 0.066, 60]);
  for (const x of [-250, 0, 250]) k.box("asphalt", [18, 0.12, 45], [x, 0, 33]);
  k.box("concrete", [260, 0.14, 120], [40, 0.01, 135]);
  // Hangars: arched steel shells with back walls, doors open toward the apron.
  for (const hx of [-30, 40, 110]) {
    k.at([hx, 0, 165], 0, () => {
      const r = 18, len = 40;
      const arch = new THREE.CylinderGeometry(r, r, len, 28, 1, true, Math.PI / 2, Math.PI);
      k.add("hangar", arch, new THREE.Matrix4().makeRotationX(Math.PI / 2).premultiply(new THREE.Matrix4().makeTranslation(0, 0, 0)), { jitter: 0.03 });
      k.add("hangar", new THREE.CircleGeometry(r, 28, 0, Math.PI), new THREE.Matrix4().makeTranslation(0, 0, len / 2), { jitter: 0.03 });
      k.box("concrete", [2 * r, 0.16, len], [0, 0.08, 0]);
    });
  }
  // Control tower and an operations building.
  k.at([-120, 0, 120], 0, () => {
    k.box("plaster", [5, 14, 5], [0, 7, 0]);
    k.box("plaster", [8, 0.4, 8], [0, 14.2, 0]);
    k.box("glass", [7.6, 2.8, 7.6], [0, 15.8, 0]);
    k.box("roofTar", [8.6, 0.35, 8.6], [0, 17.4, 0]);
    k.box("steel", [0.1, 3, 0.1], [2, 19, 2]);
  });
  k.at([-170, 0, 130], 0, () => building(k, { w: 30, d: 12, h: 3.4, wall: "plaster", floor: "floorTile", roof: "roofTar", door: 0, glass: "glass", windowEvery: 3 }));
  // Fuel farm, windsock, aircraft on the apron and one on the runway.
  for (let i = 0; i < 3; i++) k.cylinder("tank", 4, 4, 6, [210 + i * 11, 0, 150], 24);
  k.cylinder("steel", 0.06, 0.08, 6, [380, 0, 30], 8);
  k.add("windsock", new THREE.CylinderGeometry(0.25, 0.45, 3.2, 12, 1, true), new THREE.Matrix4().compose(new THREE.Vector3(381.5, 5.8, 30), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, Math.PI / 2 + 0.25)), new THREE.Vector3(1, 1, 1)));
  aircraft(k, [-20, 0.07, 130], 180);
  aircraft(k, [50, 0.07, 120], 200);
  aircraft(k, [-380, 0.06, 0], 0);
  for (let i = 0; i < 8; i++) crate(k, [150 + (i % 4) * 1.6, 0.08, 100 + Math.floor(i / 4) * 1.6], 1.4, 0);
  pickup(k, [20, 0.08, 95], 30, 0xc8c4b8);
  return finish(k, {
    id: "airfield", name: "Airfield",
    description: "A 900 m runway with markings, a taxiway, an apron with two transport aircraft, three arched hangars, a control tower, an operations building and a fuel farm.",
    tags: ["airfield", "airport", "military", "aircraft", "outdoor", "day"],
    spawns: [
      { name: "Runway threshold", position: [-420, 0.06, 0], yawDeg: 90 },
      { name: "Apron", position: [0, 0.08, 110], yawDeg: 180 },
      { name: "Hangar", position: [40, 0.16, 165], yawDeg: 180 },
      { name: "Tower top", position: [-120, 17.6, 120], yawDeg: 160 },
    ],
    environment: { background: [0.6, 0.7, 0.84], fog: { near: 250, far: 1400 } },
    groundAt,
  });
}

function interior(): StarterMap {
  const k = new Kit("Office and warehouse interior", {
    ...COMMON,
    floor: { color: 0x8a8780, roughness: 0.35 },
    plaster: { color: 0xd3cfc6, roughness: 0.9 },
    ceiling: { color: 0xe2dfd8, roughness: 0.92 },
    roofTar: { color: 0x3c3c3e, roughness: 0.95 },
    outer: { color: 0x9a968c, roughness: 0.88 },
    desk: { color: 0x7a6248, roughness: 0.6 },
    fabric: { color: 0x2c3036, roughness: 0.95 },
    rack: { color: 0x2a4a7a, roughness: 0.5, metalness: 0.6 },
    ground: { color: 0x6a6a64, roughness: 0.95, texture: "concrete" },
    panel: { color: 0xffffff, roughness: 0.4, emissive: 0xfff6e6, emissiveIntensity: 3 },
  }, 5505);
  const groundAt = () => 0;
  const W = 40, D = 26, H = 3.4, T = 0.3;
  k.box("ground", [140, 0.1, 140], [0, -0.05, 0]);
  k.box("floor", [W, 0.12, D], [0, 0.06, 0], 0, { jitter: 0 });
  // Outer walls with windows on the office side and a loading door into the warehouse.
  const win = (cs: number[]) => cs.map((c) => ({ c, w: 1.6, y0: 1.0, y1: 2.3 }));
  k.at([0, 0, D / 2 - T / 2], 0, () => k.wall("outer", W, H, T, win([-16, -10, -4, 2, 8, 15])));
  // Rotated 180°: local c = 8 is world x = -8, the loading door into the warehouse.
  k.at([0, 0, -D / 2 + T / 2], 180, () => k.wall("outer", W, H, T, [{ c: 8, w: 5, y0: 0, y1: 3.2 }, ...win([-8, -16])]));
  k.at([-W / 2 + T / 2, 0, 0], -90, () => k.wall("outer", D - 2 * T, H, T, [{ c: 0, w: 1.6, y0: 0, y1: 2.3 }]));
  k.at([W / 2 - T / 2, 0, 0], 90, () => k.wall("outer", D - 2 * T, H, T, win([-6, 6])));
  // Corridor along X at z ∈ [-1.2, 1.2]; offices to the north (6 m bays), warehouse to the south.
  k.at([0, 0, 1.2], 0, () => {
    k.wall("plaster", W - 2 * T, H, 0.15, [-16, -10, -4, 2, 8, 14].map((c) => ({ c, w: 1.0, y0: 0, y1: 2.15 })));
    // Office doors, closed; pose "Door n" rotation Y to swing one open (they open into the corridor at +Z).
    for (const c of [-16, -10, -4, 2, 8, 14]) k.door("desk", c, 1.0, 2.15, 0.15);
  });
  const bay = D / 2 - 1.2 - T, bayZ = (1.2 + D / 2 - T) / 2;
  for (const x of [-13, -7, -1, 5, 11]) k.at([x, 0, bayZ], 90, () => k.wall("plaster", bay, H, 0.15));
  // South side: the warehouse (x < 4) through a wide opening, and two store rooms.
  k.at([0, 0, -1.2], 0, () => k.wall("plaster", W - 2 * T, H, 0.15, [{ c: -9, w: 3, y0: 0, y1: 2.8 }, { c: 8, w: 1.0, y0: 0, y1: 2.15 }, { c: 16, w: 1.0, y0: 0, y1: 2.15 }]));
  k.at([4, 0, -bayZ], 90, () => k.wall("plaster", bay, H, 0.15));
  k.at([12, 0, -bayZ], 90, () => k.wall("plaster", bay, H, 0.15));
  // Ceiling with light panels, roof above it.
  k.box("ceiling", [W - 2 * T, 0.08, D - 2 * T], [0, H - 0.04, 0], 0, { jitter: 0 });
  k.box("roofTar", [W + 0.4, 0.3, D + 0.4], [0, H + 0.15, 0]);
  const lights: StarterMapLight[] = [];
  for (const x of [-16, -10, -4, 2, 8, 14]) { k.box("panel", [1.2, 0.03, 0.6], [x, H - 0.1, 6.5]); lights.push({ name: `Office light ${lights.length + 1}`, position: [x, H - 0.4, 6.5], color: [1, 0.96, 0.9], intensity: 18, range: 10 }); }
  for (const x of [-14, -4, 6, 14]) { k.box("panel", [1.2, 0.03, 0.3], [x, H - 0.1, 0]); }
  for (const x of [-14, -5]) for (const z of [-4, -9]) { k.box("panel", [1.6, 0.03, 0.4], [x, H - 0.1, z]); lights.push({ name: `Warehouse light ${lights.length + 1}`, position: [x, H - 0.4, z], color: [0.95, 0.97, 1], intensity: 30, range: 14 }); }
  lights.push({ name: "Corridor light", position: [0, H - 0.4, 0], color: [1, 0.96, 0.9], intensity: 20, range: 16 });
  // Office furniture: a desk, chair and shelf in each bay.
  for (const x of [-16, -10, -4, 2, 8, 14]) {
    k.box("desk", [1.6, 0.05, 0.8], [x, 0.76, 8.5]);
    for (const [dx, dz] of [[-0.75, -0.35], [0.75, -0.35], [-0.75, 0.35], [0.75, 0.35]] as const) k.box("steel", [0.05, 0.74, 0.05], [x + dx, 0.49, 8.5 + dz]);
    k.box("fabric", [0.5, 0.08, 0.5], [x, 0.52, 7.6]); k.box("fabric", [0.5, 0.55, 0.08], [x, 0.85, 7.35]); k.cylinder("steel", 0.03, 0.03, 0.45, [x, 0.06, 7.6], 6);
    k.box("desk", [1.8, 2.0, 0.4], [x, 1.12, 12.35]);
  }
  // Warehouse: pallet racks with crates.
  for (const x of [-17, -12.5, -8]) {
    for (const z of [-3.5, -10]) {
      for (const [dx, dz] of [[-1.3, -0.5], [1.3, -0.5], [-1.3, 0.5], [1.3, 0.5]] as const) k.box("rack", [0.08, 3.0, 0.08], [x + dx, 1.56, z + dz]);
      for (const y of [0.15, 1.2, 2.25]) {
        k.box("rack", [2.7, 0.06, 1.1], [x, y + 0.12, z]);
        for (const dx of [-0.75, 0.6]) if (k.rand() < 0.8) crate(k, [x + dx, y + 0.15, z], 0.85, k.rand() * 6);
      }
    }
  }
  for (let i = 0; i < 6; i++) barrel(k, [-2 + (i % 3) * 0.65, 0.12, -9 + Math.floor(i / 3) * 0.65], 0x2f4a5a);
  pickup(k, [-8, 0, -20], 90, 0x4a4a4c);
  return finish(k, {
    id: "interior", name: "Office and warehouse interior",
    description: "A single-storey building to clear room by room: six furnished offices off a corridor, a warehouse with pallet racks and a loading door, ceiling lights and windows.",
    tags: ["interior", "indoor", "office", "warehouse", "cqb"],
    spawns: [
      { name: "Front door", position: [-22, 0, 0], yawDeg: 90 },
      { name: "Corridor", position: [0, 0.12, 0], yawDeg: 90 },
      { name: "Office", position: [-10, 0.12, 6], yawDeg: 0 },
      { name: "Warehouse", position: [-10, 0.12, -7], yawDeg: 90 },
      { name: "Loading door", position: [-8, 0, -15.5], yawDeg: 0 },
    ],
    environment: { background: [0.5, 0.56, 0.62] },
    lights,
    groundAt,
  });
}

function beach(): StarterMap {
  const k = new Kit("Beach landing", {
    ...COMMON,
    ground: { color: 0xffffff, roughness: 0.95, texture: "sand" },
    water: { color: 0x1f4d5a, roughness: 0.04, metalness: 0.1, opacity: 0.84 },
    concrete: { color: 0x8f8c84, roughness: 0.9 },
    palmBark: { color: 0x7a6248, roughness: 0.9 },
    palmLeaf: { color: 0x5a7a34, roughness: 0.75, doubleSide: true },
  }, 6606);
  const n = fbm(66, 4);
  // Sea toward -Z. Shore at z = 0; dunes rise inland past z = 45.
  const groundAt = (x: number, z: number) => {
    const shore = z < 0 ? -Math.min(7, -z * 0.055) - (n(x / 40, z / 40) - 0.5) * 1.2 * smoothstep(0, -40, z) : z * 0.045;
    const dune = smoothstep(40, 80, z) * (2 + (n(x / 30, z / 30) - 0.4) * 7);
    return shore + dune + (n(x / 8, z / 8) - 0.5) * 0.18 * smoothstep(-5, 5, z);
  };
  const wet = C(0xa8946e), dry = C(0xe0cfa4), under = C(0x8a7a5c), grass = C(0x7a8448);
  k.terrain("ground", [600, 420], [200, 140], groundAt, (x, z, h, slope) => {
    let c = h < -0.2 ? under : h < 0.35 ? wet : dry;
    if (h > -0.2 && h < 0.5) c = mix(wet, dry, smoothstep(0.1, 0.5, h));
    c = mix(c, grass, smoothstep(3, 5.5, h) * (0.6 + n(x / 5, z / 5) * 0.6));
    return mix(c, C(0x8c8070), smoothstep(0.25, 0.5, slope));
  });
  k.add("water", new THREE.PlaneGeometry(600, 240, 1, 1), new THREE.Matrix4().makeRotationX(-Math.PI / 2).premultiply(new THREE.Matrix4().makeTranslation(0, 0, -90)), { jitter: 0 });
  // Bunker on the first dune facing the sea, with a firing slit and a rear entrance.
  // Set into the dune: the floor clears the highest sand under it, a foundation fills below.
  const bx = -20, bz = 50;
  let top = -Infinity;
  for (let x = -6; x <= 6; x += 1) for (let z = -1; z <= 7; z += 1) top = Math.max(top, groundAt(bx + x, bz + z));
  const by = top - 0.5;
  k.box("concrete", [11, 2.5, 7.2], [bx, by - 1.25, bz + 3]);
  k.at([bx, by, bz], 180, () => {
    k.wall("concrete", 10, 3, 1.0, [{ c: 0, w: 5, y0: 1.5, y1: 2.0 }]);
    k.at([0, 0, -6], 180, () => k.wall("concrete", 10, 3, 1.0, [{ c: 2.5, w: 1.2, y0: 0, y1: 2.1 }]));
    k.at([-4.5, 0, -3], 90, () => k.wall("concrete", 5, 3, 1.0));
    k.at([4.5, 0, -3], 90, () => k.wall("concrete", 5, 3, 1.0));
    k.box("concrete", [11, 1.0, 7.2], [0, 3.5, -3]);
    k.box("concrete", [9, 0.15, 5], [0, 0.6, -3]);
  });
  // Pier on posts out over the water.
  for (let z = 2; z > -70; z -= 4) {
    for (const x of [58.6, 61.4]) k.cylinder("wood", 0.16, 0.18, 9, [x, -7.5, z], 8);
  }
  k.box("wood", [3.4, 0.2, 74], [60, 1.6, -34], 0, { jitter: 0.08 });
  for (let z = 2; z > -70; z -= 2) k.box("wood", [3.4, 0.05, 0.12], [60, 1.73, z], 0, { jitter: 0.1 });
  // Obstacles on the beach, palms and rocks on the dunes, a fence line.
  for (let i = 0; i < 16; i++) {
    const x = -120 + i * 15 + (k.rand() - 0.5) * 6, z = 6 + (k.rand() - 0.5) * 6, y = groundAt(x, z);
    k.at([x, y, z], k.rand() * 90, () => {
      k.box("steel", [2.2, 0.25, 0.25], [0, 0.6, 0], 0, { rollDeg: 45 });
      k.box("steel", [2.2, 0.25, 0.25], [0, 0.6, 0], 60, { rollDeg: -45 });
      k.box("steel", [2.2, 0.25, 0.25], [0, 0.6, 0], 120, { pitchDeg: 45 });
    });
  }
  for (let i = 0; i < 40; i++) {
    const x = (k.rand() - 0.5) * 520, z = 55 + k.rand() * 140;
    if (Math.hypot(x - bx, z - bz) < 12) continue;
    if (k.rand() < 0.55) palm(k, [x, groundAt(x, z), z], 8 + k.rand() * 4);
    else k.rock("rock", [x, groundAt(x, z), z], [1 + k.rand() * 2, 0.6 + k.rand(), 1 + k.rand() * 2], k.rand() * 360);
  }
  // Rocky points at both ends of the beach.
  for (let i = 0; i < 24; i++) {
    const x = (i % 2 ? 1 : -1) * (220 + k.rand() * 60), z = (k.rand() - 0.3) * 60;
    k.rock("rock", [x, groundAt(x, z), z], [2 + k.rand() * 3, 1.5 + k.rand() * 2.5, 2 + k.rand() * 3], k.rand() * 360);
  }
  for (let x = -100; x <= 100; x += 3) k.cylinder("wood", 0.06, 0.07, 1.3, [x, groundAt(x, 38) - 0.2, 38], 6);
  return finish(k, {
    id: "beach", name: "Beach landing",
    description: "A shoreline with a gentle surf line, wet and dry sand, steel beach obstacles, a concrete bunker on the dunes, palms, a wooden pier and rocky points.",
    tags: ["beach", "coast", "water", "bunker", "outdoor", "day"],
    spawns: [
      { name: "Shoreline", position: [0, groundAt(0, 1), 1], yawDeg: 0 },
      { name: "Bunker", position: [bx + 2.5, by + 0.68, bz + 3], yawDeg: 180 },
      { name: "Pier end", position: [60, 1.75, -66], yawDeg: 0 },
      { name: "Dune top", position: [40, groundAt(40, 70), 70], yawDeg: 180 },
    ],
    environment: { background: [0.6, 0.72, 0.86], fog: { near: 150, far: 700 } },
    groundAt,
  });
}
