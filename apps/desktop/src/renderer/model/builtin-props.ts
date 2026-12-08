/**
 * Built-in props: simple everyday and set-dressing objects made in the app (no download, no
 * account), each with a physics preset so it's ready to throw, knock over or squash. Sizes are
 * real-world metres. Written once as .glb files into the asset library's "Built-in props" folder.
 */
import * as THREE from "three";
import type { ModelObject, SoftBodyPhysics, RigidBodyPhysics } from "@apex/contract";
import { SOFT_DEFAULTS } from "@apex/contract";

export interface PropSpec {
  id: string; label: string; group: "Physics toys" | "Furniture" | "Set dressing" | "Military" | "Presenter" | "Fun" | "Food" | "Soft things";
  build: () => THREE.Group;
  /** Physics preset applied when the prop is added. */
  physics?: { rigid?: Partial<RigidBodyPhysics>; soft?: Partial<SoftBodyPhysics> };
}

/** Bump when the generators change so installed copies are rewritten. */
export const BUILTIN_PROPS_VERSION = 2;

const mat = (color: number, rough = 0.7, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
const mesh = (g: THREE.BufferGeometry, m: THREE.Material, p: [number, number, number] = [0, 0, 0], r: [number, number, number] = [0, 0, 0]) => {
  const x = new THREE.Mesh(g, m); x.position.set(...p); x.rotation.set(...r); return x;
};
const group = (name: string, ...parts: THREE.Object3D[]) => { const g = new THREE.Group(); g.name = name; parts.forEach((p) => g.add(p)); return g; };
const box = (w: number, h: number, d: number, m: THREE.Material, p: [number, number, number] = [0, h / 2, 0]) => mesh(new THREE.BoxGeometry(w, h, d), m, p);
const cyl = (rt: number, rb: number, h: number, m: THREE.Material, p: [number, number, number] = [0, h / 2, 0], seg = 24) => mesh(new THREE.CylinderGeometry(rt, rb, h, seg), m, p);

const wood = mat(0x9a6b3f, 0.8), darkWood = mat(0x5e3d22, 0.8), steel = mat(0x8c9196, 0.4, 0.8), olive = mat(0x55603a, 0.7), red = mat(0xb23a2e, 0.5);
const concrete = mat(0xa7a39b, 0.95), brick = mat(0x9a4a35, 0.9), canvas = mat(0xb9a77a, 0.95), rubber = mat(0x222222, 0.9), white = mat(0xeeeeee, 0.6);

function legs(w: number, d: number, h: number, t: number, m: THREE.Material): THREE.Object3D[] {
  return [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sz]) => box(t, h, t, m, [sx! * (w / 2 - t / 2), h / 2, sz! * (d / 2 - t / 2)]));
}

const BASE_PROPS: PropSpec[] = [
  // Physics toys
  { id: "ball", label: "Ball (football size)", group: "Physics toys", build: () => group("Ball", mesh(new THREE.SphereGeometry(0.11, 32, 20), white, [0, 0.11, 0])), physics: { rigid: { shape: "sphere", massKg: 0.43, restitution: 0.7, friction: 0.5 } } },
  { id: "bowling-ball", label: "Heavy ball", group: "Physics toys", build: () => group("Heavy ball", mesh(new THREE.SphereGeometry(0.11, 32, 20), mat(0x1d2a5a, 0.2, 0.1), [0, 0.11, 0])), physics: { rigid: { shape: "sphere", massKg: 6, restitution: 0.1, friction: 0.4 } } },
  { id: "crate", label: "Wooden crate", group: "Physics toys", build: () => group("Crate", box(0.6, 0.6, 0.6, wood), ...[-0.31, 0.31].flatMap((z) => [box(0.62, 0.06, 0.02, darkWood, [0, 0.05, z]), box(0.62, 0.06, 0.02, darkWood, [0, 0.55, z])])), physics: { rigid: { shape: "box", massKg: 12, friction: 0.7 } } },
  { id: "cardboard-box", label: "Cardboard box", group: "Physics toys", build: () => group("Cardboard box", box(0.45, 0.35, 0.35, mat(0xb08a5a, 0.95))), physics: { rigid: { shape: "box", massKg: 1.5, friction: 0.7 } } },
  { id: "barrel", label: "Oil drum", group: "Physics toys", build: () => group("Oil drum", cyl(0.29, 0.29, 0.88, mat(0x2f5f8a, 0.5, 0.6)), cyl(0.295, 0.295, 0.03, steel, [0, 0.3, 0]), cyl(0.295, 0.295, 0.03, steel, [0, 0.6, 0])), physics: { rigid: { shape: "convex", massKg: 20, friction: 0.6 } } },
  { id: "tyre", label: "Tyre", group: "Physics toys", build: () => group("Tyre", mesh(new THREE.TorusGeometry(0.26, 0.1, 16, 32), rubber, [0, 0.36, 0])), physics: { rigid: { shape: "convex", massKg: 9, restitution: 0.4, friction: 0.9 } } },
  { id: "traffic-cone", label: "Traffic cone", group: "Physics toys", build: () => group("Cone", box(0.36, 0.03, 0.36, mat(0xe8641c, 0.6)), cyl(0.02, 0.15, 0.7, mat(0xe8641c, 0.6), [0, 0.38, 0]), cyl(0.07, 0.1, 0.1, white, [0, 0.45, 0])), physics: { rigid: { shape: "convex", massKg: 2, friction: 0.8 } } },
  { id: "bottle", label: "Bottle", group: "Physics toys", build: () => group("Bottle", cyl(0.035, 0.035, 0.2, mat(0x2b6e3a, 0.1, 0), [0, 0.1, 0]), cyl(0.012, 0.03, 0.08, mat(0x2b6e3a, 0.1), [0, 0.24, 0])), physics: { rigid: { shape: "convex", massKg: 0.6, friction: 0.4 } } },
  { id: "mug", label: "Mug", group: "Physics toys", build: () => group("Mug", cyl(0.045, 0.04, 0.1, white), mesh(new THREE.TorusGeometry(0.03, 0.008, 8, 16, Math.PI), white, [0.05, 0.05, 0], [0, 0, -Math.PI / 2])), physics: { rigid: { shape: "convex", massKg: 0.35 } } },
  { id: "fist-pad", label: "Punch target (fist-sized ball)", group: "Physics toys", build: () => group("Fist", mesh(new THREE.SphereGeometry(0.045, 20, 14), red, [0, 0.045, 0])), physics: { rigid: { type: "kinematic", shape: "sphere", massKg: 1 } } },
  // Furniture
  { id: "table", label: "Table", group: "Furniture", build: () => group("Table", box(1.4, 0.04, 0.8, wood, [0, 0.74, 0]), ...legs(1.3, 0.7, 0.72, 0.06, darkWood)), physics: { rigid: { shape: "convex", massKg: 25, friction: 0.7 } } },
  { id: "chair", label: "Chair", group: "Furniture", build: () => group("Chair", box(0.45, 0.04, 0.45, wood, [0, 0.45, 0]), ...legs(0.42, 0.42, 0.44, 0.04, darkWood), box(0.45, 0.45, 0.04, wood, [0, 0.69, -0.205])), physics: { rigid: { shape: "convex", massKg: 5, friction: 0.7 } } },
  { id: "stool", label: "Stool", group: "Furniture", build: () => group("Stool", cyl(0.17, 0.17, 0.04, wood, [0, 0.62, 0]), ...[0, 1, 2].map((i) => { const a = (i / 3) * Math.PI * 2; return cyl(0.015, 0.02, 0.6, darkWood, [Math.cos(a) * 0.12, 0.3, Math.sin(a) * 0.12]); })), physics: { rigid: { shape: "convex", massKg: 3 } } },
  { id: "bench", label: "Bench", group: "Furniture", build: () => group("Bench", box(1.6, 0.05, 0.35, wood, [0, 0.45, 0]), ...legs(1.5, 0.3, 0.43, 0.06, darkWood)), physics: { rigid: { shape: "convex", massKg: 18 } } },
  { id: "shelf", label: "Shelf", group: "Furniture", build: () => group("Shelf", box(0.9, 1.8, 0.03, wood, [0, 0.9, -0.165]), box(0.03, 1.8, 0.35, wood, [-0.435, 0.9, 0]), box(0.03, 1.8, 0.35, wood, [0.435, 0.9, 0]), ...[0.05, 0.5, 0.95, 1.4, 1.78].map((y) => box(0.87, 0.03, 0.33, wood, [0, y, 0]))), physics: { rigid: { shape: "convex", massKg: 30 } } },
  { id: "door", label: "Door", group: "Furniture", build: () => group("Door", box(0.9, 2.05, 0.045, wood), mesh(new THREE.SphereGeometry(0.03, 12, 8), steel, [0.37, 1.0, 0.04])), physics: { rigid: { shape: "box", massKg: 25 } } },
  // Set dressing (static by default: walls and cover)
  { id: "sandbag", label: "Sandbag", group: "Set dressing", build: () => group("Sandbag", mesh(new THREE.CapsuleGeometry(0.12, 0.42, 6, 12), canvas, [0, 0.12, 0], [0, 0, Math.PI / 2])), physics: { soft: { kind: "solid", massKg: 18, stiffness: 0.25, damping: 0.6, volume: 0.9, memory: 0.6, jiggle: 0 } } },
  { id: "sandbag-wall", label: "Sandbag wall", group: "Set dressing", build: () => group("Sandbag wall", ...[0, 1, 2].flatMap((row) => [-1, 0, 1].map((i) => mesh(new THREE.CapsuleGeometry(0.12, 0.42, 6, 12), canvas, [i * 0.6 + (row % 2) * 0.3 - 0.15, 0.12 + row * 0.22, 0], [0, 0, Math.PI / 2])))) },
  { id: "concrete-barrier", label: "Concrete barrier", group: "Set dressing", build: () => { const s = new THREE.Shape(); s.moveTo(-0.3, 0); s.lineTo(0.3, 0); s.lineTo(0.12, 0.3); s.lineTo(0.08, 0.8); s.lineTo(-0.08, 0.8); s.lineTo(-0.12, 0.3); s.closePath(); const g = new THREE.ExtrudeGeometry(s, { depth: 2, bevelEnabled: false }); g.translate(0, 0, -1); return group("Barrier", mesh(g, concrete)); } },
  { id: "concrete-wall", label: "Concrete wall (3 m)", group: "Set dressing", build: () => group("Concrete wall", box(3, 2.5, 0.2, concrete)) },
  { id: "brick-wall", label: "Brick wall (3 m)", group: "Set dressing", build: () => group("Brick wall", box(3, 2, 0.22, brick)) },
  { id: "ramp", label: "Ramp", group: "Set dressing", build: () => { const s = new THREE.Shape(); s.moveTo(0, 0); s.lineTo(2, 0); s.lineTo(2, 0.6); s.closePath(); const g = new THREE.ExtrudeGeometry(s, { depth: 1.2, bevelEnabled: false }); g.translate(-1, 0, -0.6); return group("Ramp", mesh(g, concrete)); } },
  { id: "stairs", label: "Stairs", group: "Set dressing", build: () => group("Stairs", ...Array.from({ length: 6 }, (_, i) => box(1.2, 0.18 * (i + 1), 0.28, concrete, [0, 0.09 * (i + 1), i * 0.28]))) },
  { id: "pallet", label: "Pallet", group: "Set dressing", build: () => group("Pallet", ...[-0.5, 0, 0.5].map((x) => box(0.1, 0.1, 1.0, wood, [x, 0.05, 0])), ...[-0.4, -0.2, 0, 0.2, 0.4].map((z) => box(1.2, 0.02, 0.12, wood, [0, 0.11, z]))), physics: { rigid: { shape: "convex", massKg: 20 } } },
  { id: "fence", label: "Fence section", group: "Set dressing", build: () => group("Fence", box(0.08, 1.2, 0.08, darkWood, [-1, 0.6, 0]), box(0.08, 1.2, 0.08, darkWood, [1, 0.6, 0]), box(2.08, 0.1, 0.03, wood, [0, 0.35, 0]), box(2.08, 0.1, 0.03, wood, [0, 0.85, 0])) },
  { id: "street-lamp", label: "Street lamp", group: "Set dressing", build: () => group("Street lamp", cyl(0.06, 0.08, 4.5, steel), box(0.6, 0.06, 0.12, steel, [0.25, 4.45, 0]), box(0.3, 0.06, 0.2, mat(0xfff3c4, 0.3), [0.45, 4.4, 0])) },
  { id: "rock", label: "Rock", group: "Set dressing", build: () => { const g = new THREE.IcosahedronGeometry(0.4, 1); const p = g.getAttribute("position"); for (let i = 0; i < p.count; i++) { const k = 0.8 + 0.35 * Math.abs(Math.sin(i * 12.9898) * 43758.5453 % 1); p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * 0.7, p.getZ(i) * k); } g.computeVertexNormals(); return group("Rock", mesh(g, mat(0x7a756d, 0.95), [0, 0.25, 0])); }, physics: { rigid: { shape: "convex", massKg: 80 } } },
  { id: "tree", label: "Tree", group: "Set dressing", build: () => group("Tree", cyl(0.12, 0.18, 2.4, darkWood), mesh(new THREE.ConeGeometry(1.1, 2.6, 12), mat(0x2f5a2a, 0.9), [0, 3.4, 0]), mesh(new THREE.ConeGeometry(0.8, 2, 12), mat(0x2f5a2a, 0.9), [0, 4.4, 0])) },
  { id: "ammo-box", label: "Ammo can", group: "Set dressing", build: () => group("Ammo can", box(0.3, 0.19, 0.15, olive), box(0.12, 0.02, 0.03, steel, [0, 0.2, 0])), physics: { rigid: { shape: "box", massKg: 7 } } },
  // Food
  { id: "pizza-slice", label: "Pizza slice", group: "Food", build: () => { const s = new THREE.Shape(); s.moveTo(-0.15, -0.09); s.lineTo(0.12, 0); s.lineTo(-0.15, 0.09); s.closePath(); const g = new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: false, curveSegments: 1 }); g.rotateX(-Math.PI / 2); const crust = new THREE.CapsuleGeometry(0.012, 0.16, 4, 8); crust.rotateX(Math.PI / 2); return group("Pizza slice", mesh(g, mat(0xf2c14e, 0.7)), mesh(crust, mat(0xa86a2c, 0.8), [-0.15, 0.012, 0])); }, physics: { soft: { kind: "surface", massKg: 0.15, stiffness: 0.15, damping: 0.3, volume: 0.5, memory: 0, jiggle: 0.2, resolution: 14 } } },
  { id: "bread-loaf", label: "Loaf of bread", group: "Food", build: () => group("Bread", mesh(new THREE.CapsuleGeometry(0.07, 0.18, 6, 16), mat(0xc58a45, 0.85), [0, 0.07, 0], [0, 0, Math.PI / 2])), physics: { soft: { kind: "solid", massKg: 0.5, stiffness: 0.35, damping: 0.5, volume: 0.6, memory: 0.5, jiggle: 0.1 } } },
  { id: "apple", label: "Apple", group: "Food", build: () => group("Apple", mesh(new THREE.SphereGeometry(0.04, 20, 14), red, [0, 0.04, 0]), cyl(0.003, 0.003, 0.02, darkWood, [0, 0.085, 0])), physics: { rigid: { shape: "sphere", massKg: 0.18, restitution: 0.3 } } },
  // Soft things
  { id: "cushion", label: "Cushion", group: "Soft things", build: () => { const g = new THREE.BoxGeometry(0.45, 0.14, 0.45, 8, 3, 8); const p = g.getAttribute("position"); for (let i = 0; i < p.count; i++) { const x = p.getX(i) / 0.225, z = p.getZ(i) / 0.225; p.setY(i, p.getY(i) * (1 - 0.5 * Math.max(x * x, z * z))); } g.computeVertexNormals(); return group("Cushion", mesh(g, mat(0x6b4f8a, 0.95), [0, 0.07, 0])); }, physics: { soft: { kind: "solid", massKg: 0.6, stiffness: 0.15, damping: 0.4, volume: 0.6, memory: 0, jiggle: 0.3 } } },
  { id: "mattress", label: "Mattress", group: "Soft things", build: () => group("Mattress", mesh(new THREE.BoxGeometry(1.9, 0.2, 0.9, 12, 2, 6), mat(0xdedad0, 0.95), [0, 0.1, 0])), physics: { soft: { kind: "solid", massKg: 20, stiffness: 0.3, damping: 0.5, volume: 0.7, memory: 0, jiggle: 0.2 } } },
  { id: "jelly-cube", label: "Jelly cube", group: "Soft things", build: () => group("Jelly", mesh(new THREE.BoxGeometry(0.15, 0.15, 0.15, 4, 4, 4), mat(0x2fbf6a, 0.15), [0, 0.075, 0])), physics: { soft: { kind: "solid", massKg: 0.4, stiffness: 0.08, damping: 0.1, volume: 0.95, memory: 0, jiggle: 0.9 } } },
  { id: "beach-ball", label: "Beach ball", group: "Soft things", build: () => group("Beach ball", mesh(new THREE.SphereGeometry(0.2, 24, 16), mat(0x2e7fd8, 0.4), [0, 0.2, 0])), physics: { soft: { kind: "solid", massKg: 0.12, stiffness: 0.3, damping: 0.1, volume: 0.95, memory: 0, jiggle: 0.6 } } },
  { id: "cloth", label: "Cloth / tarp", group: "Soft things", build: () => group("Cloth", mesh(new THREE.BoxGeometry(1.2, 0.005, 1.2, 12, 1, 12), mat(0x8a3b3b, 0.95), [0, 0.0025, 0])), physics: { soft: { kind: "surface", massKg: 0.4, stiffness: 0.02, damping: 0.4, volume: 0.2, memory: 0, jiggle: 0.1, resolution: 16 } } },
];


/** Canvas texture (flags, screens, boards). */
function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.Texture {
  const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const texMat = (t: THREE.Texture, rough = 0.6) => new THREE.MeshStandardMaterial({ map: t, roughness: rough });

function usFlag(): THREE.Texture {
  return canvasTex(760, 400, (g) => {
    for (let i = 0; i < 13; i++) { g.fillStyle = i % 2 ? "#ffffff" : "#b22234"; g.fillRect(0, (i * 400) / 13, 760, 400 / 13 + 1); }
    g.fillStyle = "#3c3b6e"; g.fillRect(0, 0, 304, (7 * 400) / 13);
    g.fillStyle = "#ffffff";
    for (let r = 0; r < 9; r++) for (let c = 0; c < (r % 2 ? 5 : 6); c++) {
      const x = 25 + c * 50 + (r % 2 ? 25 : 0), y = 20 + r * 20.5; g.beginPath();
      for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + (k * Math.PI) / 5, rad = k % 2 ? 4 : 9; g.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad); }
      g.fill();
    }
  });
}

export const MORE_PROPS: PropSpec[] = [
  // Military
  { id: "hazard-drum", label: "Hazard drum (red/white)", group: "Military", build: () => group("Hazard drum", cyl(0.29, 0.29, 0.88, mat(0xc0281e, 0.5, 0.4)), cyl(0.292, 0.292, 0.2, white, [0, 0.44, 0])), physics: { rigid: { shape: "convex", massKg: 20 } } },
  { id: "hesco", label: "HESCO barrier", group: "Military", build: () => group("HESCO", ...[-0.55, 0.55].map((x) => box(1.05, 1.0, 1.05, mat(0xb9a57a, 0.95), [x, 0.5, 0])), ...[-0.55, 0.55].map((x) => box(1.07, 0.02, 1.07, steel, [x, 1.0, 0]))) },
  { id: "ammo-crate", label: "Ammo crate", group: "Military", build: () => group("Ammo crate", box(1.0, 0.45, 0.5, olive), box(1.02, 0.05, 0.52, mat(0x434b2d, 0.7), [0, 0.45, 0]), box(0.08, 0.06, 0.04, steel, [-0.4, 0.3, 0.26]), box(0.08, 0.06, 0.04, steel, [0.4, 0.3, 0.26])), physics: { rigid: { shape: "box", massKg: 40 } } },
  { id: "container", label: "Shipping container (20 ft)", group: "Military", build: () => group("Container", box(6.06, 2.59, 2.44, mat(0x2f6b8a, 0.6, 0.3)), ...Array.from({ length: 24 }, (_, i) => box(0.05, 2.4, 2.46, mat(0x285c77, 0.6, 0.3), [-2.9 + i * 0.252, 1.3, 0]))) },
  { id: "radio-tower", label: "Radio tower", group: "Military", build: () => group("Radio tower", ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, z]) => mesh(new THREE.CylinderGeometry(0.04, 0.06, 20, 6), steel, [x! * 0.4, 10, z! * 0.4])), ...Array.from({ length: 10 }, (_, i) => box(0.85, 0.04, 0.85, steel, [0, 2 + i * 1.9, 0])), mesh(new THREE.SphereGeometry(0.15, 12, 8), red, [0, 20.2, 0])) },
  { id: "tent", label: "Army tent", group: "Military", build: () => { const s = new THREE.Shape(); s.moveTo(-2, 0); s.lineTo(2, 0); s.lineTo(0, 2.4); s.closePath(); const g = new THREE.ExtrudeGeometry(s, { depth: 5, bevelEnabled: false }); g.translate(0, 0, -2.5); return group("Tent", mesh(g, mat(0x5b6b3f, 0.95))); } },
  { id: "flag", label: "US flag on a pole", group: "Military", build: () => group("Flag", cyl(0.03, 0.04, 4, steel), mesh(new THREE.SphereGeometry(0.06, 12, 8), mat(0xd4af37, 0.3, 0.8), [0, 4.03, 0]), mesh(new THREE.PlaneGeometry(1.52, 0.8, 12, 6), new THREE.MeshStandardMaterial({ map: usFlag(), side: THREE.DoubleSide, roughness: 0.8 }), [0.79, 3.5, 0])) },
  { id: "cash-pallet", label: "Pallet of cash", group: "Military", build: () => { const note = mat(0x6f9a5b, 0.8); return group("Cash pallet", ...[-0.5, 0, 0.5].map((x) => box(0.1, 0.1, 1.0, wood, [x, 0.05, 0])), box(1.2, 0.02, 1.0, wood, [0, 0.11, 0]), ...Array.from({ length: 4 }, (_, i) => box(1.1, 0.16, 0.95, note, [0, 0.2 + i * 0.17, 0])), ...Array.from({ length: 4 }, (_, i) => box(1.11, 0.03, 0.96, white, [0, 0.2 + i * 0.17, 0]))); }, physics: { rigid: { shape: "box", massKg: 900 } } },
  { id: "propane-tank", label: "Propane tank", group: "Military", build: () => group("Propane tank", mesh(new THREE.CapsuleGeometry(0.15, 0.3, 8, 20), white, [0, 0.33, 0]), cyl(0.12, 0.12, 0.08, white, [0, 0.04, 0]), cyl(0.02, 0.02, 0.08, steel, [0, 0.66, 0])), physics: { rigid: { shape: "convex", massKg: 17 } } },
  // Presenter scene
  { id: "whiteboard", label: "Whiteboard", group: "Presenter", build: () => group("Whiteboard", box(1.8, 1.0, 0.03, white, [0, 1.4, 0]), box(1.84, 0.04, 0.05, steel, [0, 0.9, 0.02]), box(1.84, 0.04, 0.05, steel, [0, 1.9, 0.02]), ...[-0.85, 0.85].map((x) => box(0.04, 1.9, 0.04, steel, [x, 0.95, -0.03]))) },
  { id: "tv", label: "TV (55 in)", group: "Presenter", build: () => group("TV", box(1.23, 0.71, 0.05, mat(0x111111, 0.3, 0.2), [0, 1.0, 0]), box(1.17, 0.66, 0.01, new THREE.MeshStandardMaterial({ color: 0x0b1520, roughness: 0.15, emissive: 0x0b1520 }), [0, 1.0, 0.027]), cyl(0.03, 0.03, 0.6, mat(0x222222, 0.4, 0.5), [0, 0.35, -0.02]), box(0.4, 0.03, 0.25, mat(0x222222, 0.4, 0.5), [0, 0.015, 0])) },
  // Fun
  { id: "hamburger", label: "Hamburger", group: "Fun", build: () => group("Hamburger", cyl(0.06, 0.055, 0.025, mat(0xd39a4f, 0.8), [0, 0.0125, 0]), cyl(0.058, 0.058, 0.02, mat(0x5a3218, 0.9), [0, 0.035, 0]), cyl(0.062, 0.062, 0.005, mat(0xf2c230, 0.6), [0, 0.047, 0]), cyl(0.064, 0.064, 0.006, mat(0x4f9a3a, 0.8), [0, 0.053, 0]), mesh(new THREE.SphereGeometry(0.06, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), mat(0xd39a4f, 0.8), [0, 0.056, 0])), physics: { soft: { kind: "solid", massKg: 0.25, stiffness: 0.3, damping: 0.4, volume: 0.7, memory: 0.2, jiggle: 0.2 } } },
  { id: "garden-gnome", label: "Garden gnome", group: "Fun", build: () => group("Gnome", cyl(0.07, 0.09, 0.16, mat(0x2b55a8, 0.7), [0, 0.08, 0]), mesh(new THREE.SphereGeometry(0.06, 16, 12), mat(0xf0c8a0, 0.7), [0, 0.2, 0]), mesh(new THREE.ConeGeometry(0.06, 0.07, 16), white, [0, 0.16, 0.035], [Math.PI, 0, 0]), mesh(new THREE.ConeGeometry(0.065, 0.16, 16), red, [0, 0.31, 0])), physics: { rigid: { shape: "convex", massKg: 2 } } },
  { id: "skeleton", label: "Skeleton (anatomy model)", group: "Fun", build: () => { const bone = mat(0xe8e2cf, 0.7); return group("Skeleton", mesh(new THREE.SphereGeometry(0.1, 16, 12), bone, [0, 1.62, 0]), cyl(0.02, 0.02, 0.6, bone, [0, 1.2, 0]), ...Array.from({ length: 6 }, (_, i) => mesh(new THREE.TorusGeometry(0.12 - i * 0.008, 0.008, 6, 20, Math.PI * 1.6), bone, [0, 1.42 - i * 0.05, 0.02], [Math.PI / 2, 0, Math.PI * 0.7])), box(0.3, 0.12, 0.12, bone, [0, 0.95, 0]), ...[-1, 1].flatMap((sx) => [cyl(0.018, 0.018, 0.45, bone, [sx * 0.1, 0.68, 0]), cyl(0.015, 0.015, 0.42, bone, [sx * 0.1, 0.24, 0]), cyl(0.015, 0.015, 0.3, bone, [sx * 0.22, 1.3, 0]), cyl(0.012, 0.012, 0.26, bone, [sx * 0.22, 1.02, 0])])); } },
  { id: "piano", label: "Upright piano", group: "Fun", build: () => { const black = mat(0x111111, 0.25, 0.1); return group("Piano", box(1.5, 1.2, 0.6, black, [0, 0.6, 0]), box(1.45, 0.06, 0.25, black, [0, 0.72, 0.42]), box(1.4, 0.03, 0.2, white, [0, 0.765, 0.43]), ...Array.from({ length: 36 }, (_, i) => i).filter((i) => i % 7 !== 2 && i % 7 !== 6).map((i) => box(0.022, 0.02, 0.12, black, [-0.66 + i * 0.038, 0.785, 0.39]))); }, physics: { rigid: { shape: "box", massKg: 230 } } },
  { id: "chainsaw", label: "Chainsaw", group: "Fun", build: () => group("Chainsaw", box(0.35, 0.2, 0.15, mat(0xe8641c, 0.6), [0, 0.1, 0]), box(0.45, 0.06, 0.012, steel, [0.38, 0.08, 0]), mesh(new THREE.TorusGeometry(0.06, 0.012, 8, 16, Math.PI), rubber, [-0.05, 0.22, 0])), physics: { rigid: { shape: "convex", massKg: 5 } } },
];

/** A flat screen face named "Screen" (blank for now; picture/clip content comes with the Screen prop work). */
const screen = (w: number, h: number, p: [number, number, number]) => { const m = mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ color: 0x0b1520, roughness: 0.15, emissive: 0x0b1520 }), p); m.name = "Screen"; return m; };
const plain = (color: number) => mat(color, 0.5);

export const SHOW_PROPS: PropSpec[] = [
  { id: "map-board", label: "Tabletop map board", group: "Presenter", build: () => group("Map board", box(1.6, 0.03, 1.0, white, [0, 0.015, 0]), ...Array.from({ length: 9 }, (_, i) => box(1.58, 0.001, 0.003, mat(0xb0b0b0), [0, 0.031, -0.45 + i * 0.1125]))) },
  { id: "mini-base", label: "Mini base (tabletop)", group: "Presenter", build: () => group("Mini base", box(0.12, 0.004, 0.12, mat(0x8a8f6a), [0, 0.002, 0]), box(0.03, 0.02, 0.02, olive, [-0.02, 0.012, 0.02]), box(0.025, 0.015, 0.03, olive, [0.03, 0.01, -0.02]), cyl(0.002, 0.002, 0.05, steel, [-0.04, 0.025, -0.04])) },
  { id: "mini-tower", label: "Mini radio tower (tabletop)", group: "Presenter", build: () => group("Mini tower", cyl(0.003, 0.012, 0.15, steel), mesh(new THREE.SphereGeometry(0.004, 8, 6), red, [0, 0.152, 0])) },
  { id: "showcase-table", label: "Showcase table (yellow)", group: "Presenter", build: () => group("Showcase table", box(2.0, 0.05, 0.9, mat(0xe8c21c, 0.5), [0, 0.8, 0]), ...legs(1.9, 0.8, 0.78, 0.06, mat(0x333333, 0.5, 0.5))) },
  { id: "desk-monitor", label: "Desk monitor", group: "Presenter", build: () => group("Monitor", box(0.62, 0.37, 0.03, mat(0x151515, 0.3), [0, 0.32, 0]), screen(0.59, 0.34, [0, 0.32, 0.016]), cyl(0.02, 0.02, 0.12, mat(0x222222, 0.4), [0, 0.07, -0.02]), box(0.22, 0.012, 0.16, mat(0x222222, 0.4), [0, 0.006, 0])), physics: { rigid: { shape: "convex", massKg: 5 } } },
  { id: "phone", label: "Phone", group: "Presenter", build: () => group("Phone", box(0.072, 0.15, 0.008, mat(0x1a1a1a, 0.3), [0, 0.075, 0]), screen(0.066, 0.142, [0, 0.075, 0.0041])), physics: { rigid: { shape: "box", massKg: 0.2 } } },
  { id: "tablet", label: "Tablet", group: "Presenter", build: () => group("Tablet", box(0.25, 0.17, 0.007, mat(0x1a1a1a, 0.3), [0, 0.085, 0]), screen(0.235, 0.155, [0, 0.085, 0.0036])), physics: { rigid: { shape: "box", massKg: 0.5 } } },
  { id: "photo-card", label: "Photo card sign (handheld)", group: "Presenter", build: () => group("Photo card", box(0.3, 0.21, 0.004, white, [0, 0.105, 0]), screen(0.27, 0.18, [0, 0.105, 0.0021])), physics: { rigid: { shape: "box", massKg: 0.1 } } },
  { id: "photo-cutout", label: "Photo cut-out (standing)", group: "Presenter", build: () => group("Cut-out", box(0.6, 1.8, 0.01, white, [0, 0.9, 0]), screen(0.58, 1.78, [0, 0.9, 0.0051]), box(0.05, 0.6, 0.3, mat(0xb08a5a), [0, 0.3, -0.15])), physics: { rigid: { shape: "box", massKg: 2 } } },
  { id: "screen", label: "Screen (shows a picture or clip)", group: "Presenter", build: () => group("Screen", box(1.64, 0.94, 0.04, mat(0x111111, 0.3), [0, 1.35, 0]), screen(1.6, 0.9, [0, 1.35, 0.0205]), cyl(0.03, 0.03, 0.9, mat(0x222222, 0.4, 0.6), [0, 0.45, -0.03]), box(0.6, 0.03, 0.4, mat(0x222222, 0.4, 0.6), [0, 0.015, -0.03])), physics: { rigid: { shape: "box", massKg: 25 } } },
  { id: "projector-screen", label: "Projector screen (tripod)", group: "Presenter", build: () => group("Projector screen", screen(2.4, 1.35, [0, 1.6, 0.006]), box(2.44, 1.39, 0.01, white, [0, 1.6, 0]), cyl(0.015, 0.015, 2.3, steel, [0, 1.15, -0.04]), ...[0, 2.094, 4.189].map((a) => mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.9, 8), steel, [Math.sin(a) * 0.3, 0.38, -0.04 + Math.cos(a) * 0.3], [Math.cos(a) * 0.35, 0, -Math.sin(a) * 0.35]))) },
  { id: "billboard", label: "Billboard / video wall", group: "Presenter", build: () => group("Billboard", box(6.2, 3.6, 0.2, mat(0x1b1b1b, 0.5, 0.4), [0, 4.8, 0]), screen(6, 3.375, [0, 4.8, 0.101]), box(0.3, 3.2, 0.3, mat(0x3a3a3a, 0.6, 0.6), [0, 1.6, -0.05])), physics: { rigid: { type: "static", shape: "box", massKg: 2000 } } },
  { id: "interview-mic", label: "Handheld interview mic", group: "Presenter", build: () => group("Mic", cyl(0.016, 0.012, 0.18, mat(0x111111, 0.4), [0, 0.09, 0]), mesh(new THREE.SphereGeometry(0.026, 16, 12), mat(0x777777, 0.6, 0.6), [0, 0.2, 0]), box(0.05, 0.05, 0.05, mat(0x2b55a8, 0.5), [0, 0.14, 0])), physics: { rigid: { shape: "convex", massKg: 0.3 } } },
  { id: "megaphone", label: "Megaphone", group: "Presenter", build: () => group("Megaphone", mesh(new THREE.CylinderGeometry(0.12, 0.04, 0.3, 20, 1, true), white, [0, 0.15, 0.12], [Math.PI / 2, 0, 0]), box(0.04, 0.12, 0.05, red, [0, 0.08, 0])), physics: { rigid: { shape: "convex", massKg: 1 } } },
  // Everyday items, unbranded (scale them up for the giant-product gag)
  { id: "soda-bottle", label: "Soda bottle", group: "Fun", build: () => group("Soda bottle", cyl(0.045, 0.045, 0.22, mat(0x6b2a1a, 0.1), [0, 0.11, 0]), cyl(0.046, 0.046, 0.07, plain(0xd8d8d8), [0, 0.14, 0]), cyl(0.014, 0.04, 0.08, mat(0x6b2a1a, 0.1), [0, 0.26, 0]), cyl(0.015, 0.015, 0.02, red, [0, 0.31, 0])), physics: { rigid: { shape: "convex", massKg: 2.1 } } },
  { id: "chip-bag", label: "Chip bag", group: "Fun", build: () => { const g = new THREE.BoxGeometry(0.2, 0.28, 0.07, 4, 6, 2); const p = g.getAttribute("position"); for (let i = 0; i < p.count; i++) { const y = p.getY(i) / 0.14; p.setZ(i, p.getZ(i) * (1 - 0.8 * y * y)); } g.computeVertexNormals(); return group("Chip bag", mesh(g, plain(0xe0a51c), [0, 0.14, 0])); }, physics: { soft: { kind: "solid", massKg: 0.2, stiffness: 0.1, damping: 0.5, volume: 0.9, memory: 0.3, jiggle: 0.2 } } },
  { id: "drink-tub", label: "Energy-drink tub", group: "Fun", build: () => group("Drink tub", cyl(0.07, 0.065, 0.13, plain(0x1b1b1b), [0, 0.065, 0]), cyl(0.071, 0.071, 0.015, plain(0x2fbf2f), [0, 0.135, 0])), physics: { rigid: { shape: "convex", massKg: 0.5 } } },
];

/** Physics preset for a freshly added prop (merged onto the new scene object). */
export function applyPropPhysics(o: ModelObject, spec: PropSpec): void {
  if (spec.physics?.rigid) o.rigidBody = { type: "dynamic", shape: "convex", massKg: 1, friction: 0.6, restitution: 0.1, start: 0, ...spec.physics.rigid } as RigidBodyPhysics;
  if (spec.physics?.soft) o.softBody = { enabled: true, start: 0, ...SOFT_DEFAULTS, ...spec.physics.soft } as SoftBodyPhysics;
}

/** Every prop rests on the ground (its lowest point at y = 0). */
function grounded(g: THREE.Group): THREE.Group {
  g.updateMatrixWorld(true); const y = new THREE.Box3().setFromObject(g).min.y;
  if (Number.isFinite(y) && Math.abs(y) > 1e-6) for (const c of g.children) c.position.y -= y;
  return g;
}
export const BUILTIN_PROPS: PropSpec[] = [...BASE_PROPS, ...MORE_PROPS, ...SHOW_PROPS].map((p) => ({ ...p, build: () => grounded(p.build()) }));
