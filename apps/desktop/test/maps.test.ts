import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { computeBoundsTree, acceleratedRaycast } from "three-mesh-bvh";
import type { MapFolderScan, MediaAsset, ModelObject, Scene3D } from "@apex/contract";
import { constant } from "@apex/contract";
import { buildStarterMap, STARTER_MAPS, type StarterMap } from "../src/renderer/model/starter-maps/maps";
import { exportGlb, starterManifest } from "../src/renderer/model/starter-maps/install";
import {
  entryFromScan, filterMaps, normalizeTags, parseManifest, placeMapInScene, snapDelta, snapProbe, spawnToWorld, tagCounts, CAMERA_EYE_HEIGHT,
} from "../src/renderer/model/maps";
import { newScene } from "../src/renderer/model/factory";

// GLTFExporter reads its Blob through FileReader, which Node lacks.
class NodeFileReader {
  result: ArrayBuffer | string | null = null;
  onloadend: (() => void) | null = null;
  readAsArrayBuffer(b: Blob) { void b.arrayBuffer().then((r) => { this.result = r; this.onloadend?.(); }); }
  readAsDataURL(b: Blob) { void b.arrayBuffer().then((r) => { this.result = `data:${b.type};base64,${Buffer.from(r).toString("base64")}`; this.onloadend?.(); }); }
}
(globalThis as unknown as { FileReader: unknown }).FileReader ??= NodeFileReader;

const built = new Map<string, StarterMap>();
const get = (id: (typeof STARTER_MAPS)[number]["id"]) => { let m = built.get(id); if (!m) { m = buildStarterMap(id); built.set(id, m); } return m; };

/** First surface hit straight down from a point (BVH-accelerated, like the engine). */
function surfaceBelow(group: THREE.Object3D, p: THREE.Vector3): number | null {
  const meshes: THREE.Mesh[] = [];
  group.updateMatrixWorld(true);
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry as THREE.BufferGeometry & { boundsTree?: unknown; computeBoundsTree?: typeof computeBoundsTree };
    if (!g.boundsTree) { g.computeBoundsTree = computeBoundsTree; g.computeBoundsTree(); }
    m.raycast = acceleratedRaycast;
    meshes.push(m);
  });
  const hit = new THREE.Raycaster(p, new THREE.Vector3(0, -1, 0)).intersectObjects(meshes, false)[0];
  return hit ? hit.point.y : null;
}

describe("starter maps", () => {
  for (const { id, name } of STARTER_MAPS) {
    it(`${name}: builds a compact, tagged map whose spawns stand on a surface`, () => {
      const m = get(id);
      expect(m.name).toBe(name);
      expect(m.tags.length).toBeGreaterThanOrEqual(3);
      expect(m.spawns.length).toBeGreaterThanOrEqual(3);
      // One mesh per material keeps draw calls low.
      const meshes: THREE.Mesh[] = [];
      m.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
      const doors = m.group.children.filter((c) => c.userData.hinge);
      expect(meshes.length - doors.length).toBeLessThanOrEqual(20);
      // Doors are separate posable nodes (one mesh each), named "Door n", pivoting at the hinge.
      expect(doors.length).toBeLessThanOrEqual(60);
      for (const d of doors) { expect(d.name).toMatch(/^Door \d+$/); expect(d.children).toHaveLength(1); }
      expect(m.triangles).toBeGreaterThan(2_000);
      expect(m.triangles).toBeLessThan(1_500_000);
      for (const mesh of meshes) {
        expect(mesh.geometry.getAttribute("color")).toBeTruthy();
        const pos = mesh.geometry.getAttribute("position").array as Float32Array;
        for (let i = 0; i < pos.length; i += 997) expect(Number.isFinite(pos[i]!)).toBe(true);
      }
      for (const s of m.spawns) {
        const y = surfaceBelow(m.group, new THREE.Vector3(s.position[0], s.position[1] + 0.6, s.position[2]));
        expect(y, `${name} / ${s.name}`).not.toBeNull();
        expect(Math.abs(y! - s.position[1]), `${name} / ${s.name} floats or sinks`).toBeLessThan(0.12);
      }
    });
  }

  it("is deterministic", () => {
    const a = buildStarterMap("desert-compound"), b = get("desert-compound");
    expect(a.triangles).toBe(b.triangles);
    const pa = (a.group.children[0] as THREE.Mesh).geometry.getAttribute("position").array;
    const pb = (b.group.children[0] as THREE.Mesh).geometry.getAttribute("position").array;
    expect(Array.from(pa.slice(0, 300))).toEqual(Array.from(pb.slice(0, 300)));
  });

  it("exports a GLB that loads back with its materials and vertex colours", async () => {
    const m = get("interior");
    const glb = await exportGlb(m.group);
    expect(new TextDecoder().decode(glb.slice(0, 4))).toBe("glTF");
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    const gltf = await new GLTFLoader().parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer, "");
    const meshes: THREE.Mesh[] = [];
    gltf.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
    let built = 0; m.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) built++; });
    expect(meshes.length).toBe(built);
    // Office doors come back as named nodes.
    expect(gltf.scene.getObjectByName("Door_1")).toBeTruthy(); // GLTFLoader turns spaces in node names into _
    expect(meshes.every((x) => x.geometry.getAttribute("color"))).toBe(true);
    const panel = meshes.find((x) => (x.material as THREE.MeshStandardMaterial).name === "panel")!.material as THREE.MeshStandardMaterial;
    expect(panel.emissiveIntensity).toBeGreaterThan(1);
    const manifest = parseManifest(JSON.stringify(starterManifest(m, "interior.glb")), "x");
    expect(manifest.lights?.length).toBe(m.lights!.length);
    expect(manifest.license).toBe("CC0-1.0");
  });
});

const scan = (dir: string, manifest: object | string | null, models: { path: string; size: number }[] = []): MapFolderScan => ({
  dir, root: "/lib", manifest: manifest === null ? null : typeof manifest === "string" ? manifest : JSON.stringify(manifest), models, thumbnail: null, mtimeMs: 0,
});

describe("map library", () => {
  it("parses manifests defensively", () => {
    expect(parseManifest("{not json", "Folder")).toEqual({ name: "Folder", tags: [] });
    const m = parseManifest(JSON.stringify({ name: " Port ", tags: ["Docks", "docks", " Night  Time "], spawns: [{ name: "A", position: [1, 2, 3], yawDeg: 90 }, { position: [1, 2] }], environment: { fog: { near: 10, far: 5 } } }), "x");
    expect(m.name).toBe("Port");
    expect(m.tags).toEqual(["docks", "night time"]);
    expect(m.spawns).toEqual([{ name: "A", position: [1, 2, 3], yawDeg: 90 }]);
    expect(m.environment).toEqual({});
  });

  it("resolves the model: manifest path (relative or absolute), else the largest model file", () => {
    expect(entryFromScan(scan("/lib/Port", { model: "port.glb" }, [{ path: "/lib/Port/port.glb", size: 9 }])).modelPath).toBe("/lib/Port/port.glb");
    expect(entryFromScan(scan("/lib/Ext", { model: "D:\\Maps\\big.fbx" })).modelPath).toBe("D:\\Maps\\big.fbx");
    const e = entryFromScan(scan("C:\\Lib\\Town", null, [{ path: "C:\\Lib\\Town\\town.fbx", size: 900 }, { path: "C:\\Lib\\Town\\prop.obj", size: 4 }]));
    expect(e.modelPath).toBe("C:\\Lib\\Town\\town.fbx");
    expect(e.name).toBe("Town");
    expect(e.hasManifest).toBe(false);
  });

  it("searches names, tags and descriptions and filters by tags", () => {
    const es = [
      entryFromScan(scan("/lib/a", { name: "Desert compound", tags: ["desert", "buildings"], description: "Mud-brick houses" })),
      entryFromScan(scan("/lib/b", { name: "Urban street", tags: ["urban", "buildings"], description: "Shops and cars" })),
      entryFromScan(scan("/lib/c", { name: "Forest", tags: ["nature"], description: "Trees and a cabin" })),
    ];
    expect(filterMaps(es, "").map((e) => e.name)).toEqual(["Desert compound", "Forest", "Urban street"]);
    expect(filterMaps(es, "build").map((e) => e.name)).toEqual(["Desert compound", "Urban street"]);
    expect(filterMaps(es, "cab").map((e) => e.name)).toEqual(["Forest"]);
    expect(filterMaps(es, "street shops").map((e) => e.name)).toEqual(["Urban street"]);
    expect(filterMaps(es, "", ["buildings", "desert"]).map((e) => e.name)).toEqual(["Desert compound"]);
    expect(tagCounts(es)[0]).toEqual({ tag: "buildings", count: 2 });
    expect(normalizeTags(["B", "a", "b "])).toEqual(["a", "b"]);
  });

  it("places a map with its look, lights and no built-in ground", () => {
    const sc: Scene3D = newScene();
    const asset = { id: "m1", kind: "model3d", name: "interior.glb", path: "/x", sizeBytes: 1, duration: 0, importedAt: "", model: { format: "glb", meshCount: 1, triangleCount: 1, materialCount: 1, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, animations: [], hasSkeleton: false, parts: [] } } as MediaAsset;
    const manifest = parseManifest(JSON.stringify(starterManifest(get("interior"), "interior.glb")), "x");
    const before = sc.objects.length;
    const r = placeMapInScene(sc, asset, { name: "Interior", manifest });
    const map = sc.objects.find((o) => o.id === r.mapId) as ModelObject;
    expect(map.isMap).toBe(true);
    expect(map.locked).toBe(true);
    expect(sc.environment.groundPlane.enabled).toBe(false);
    expect(r.lightIds.length).toBe(manifest.lights!.length);
    expect(sc.objects.length).toBe(before + 2 + r.lightIds.length);
    expect(sc.objects.filter((o) => r.lightIds.includes(o.id)).every((o) => o.parentId && o.kind === "light" && !o.castShadow)).toBe(true);
  });

  it("snaps feet to the surface and cameras to eye height, in scene units", () => {
    const pose = { position: [2, 5, 3] as [number, number, number], quaternion: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number], bounds: { min: [1, 4.5, 2] as [number, number, number], max: [3, 6.3, 4] as [number, number, number] } };
    const m = snapProbe("model", pose, 1);
    expect(m.feetY).toBe(4.5);
    expect(m.from[1]).toBeCloseTo(5.1);
    expect(snapDelta("model", m.feetY, 0.12, 1)).toBeCloseTo(-4.38);
    const c = snapProbe("camera", pose, 1);
    expect(snapDelta("camera", c.feetY, 1, 1)).toBeCloseTo(1 + CAMERA_EYE_HEIGHT - 5);
    // Millimetre scenes: eye height is 1700 units.
    expect(snapDelta("camera", 0, 0, 0.001)).toBeCloseTo(1700);
  });

  it("transforms spawns by the map object's placement", () => {
    const map = { transform: { position: constant<[number, number, number]>([10, 0, 0]), rotation: constant<[number, number, number]>([0, 90, 0]), scale: constant<[number, number, number]>([2, 2, 2]) } } as ModelObject;
    const w = spawnToWorld(map, { name: "A", position: [1, 0, 0], yawDeg: 30 }, 0);
    expect(w.position.map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([10, 0, -2]);
    expect(w.yawDeg).toBe(120);
    // Same convention as three.js.
    const o = new THREE.Object3D(); o.position.set(10, 0, 0); o.rotation.set(0, Math.PI / 2, 0); o.scale.setScalar(2); o.updateMatrixWorld();
    const v = new THREE.Vector3(1, 0, 0).applyMatrix4(o.matrixWorld);
    expect(v.z).toBeCloseTo(-2);
  });
});
