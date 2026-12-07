// Physics on a real map: the desert compound starter map (built, exported to GLB and loaded
// back like the app does) collides in the physics bake. A soldier standing on the main house
// roof (6.5 m) takes a chest hit and stumbles across the roof; a second soldier in the
// courtyard takes a lethal head shot and drops onto the courtyard floor; a crate falls onto
// the upper floor; a relaxed soldier is dropped onto the outside stairs. The ground plane is
// off (as placeMapInScene leaves it), so anything missing the map would fall past it.
// Writes www/uploads/mapphysics-sheet.png. Needs www/media/Soldier.glb (see e2e-shots.ts).
// Run: node run-check.mjs e2e-mapphysics.ts 600000
import * as THREE from "three";
import { loadModelFile } from "../../src/scene/scene-module";
import { modelInfo } from "../../src/scene/model-loader";
import { applyRenderSettings, SceneGraph, prepareCamera } from "../../src/scene/scene-graph";
import { PhysicsBakery } from "../../src/scene/physics/bake";
import { buildStarterMap } from "../../../../apps/desktop/src/renderer/model/starter-maps/maps";
import { exportGlb, starterManifest } from "../../../../apps/desktop/src/renderer/model/starter-maps/install";
import { parseManifest, placeMapInScene } from "../../../../apps/desktop/src/renderer/model/maps";

const F = 705_600_000;
const out: Record<string, unknown> = {};
const fails: string[] = [];
const P = (s: string) => { (window as any).__progress = s; };
(window as any).apex = { mediaUrl: (p: string) => { const n = p.split("/").pop()!; return `/${n === "Soldier.glb" ? "media" : "uploads"}/${encodeURIComponent(n)}`; } };
const z = (v: unknown) => ({ value: v });
const tr = (p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) => ({ position: z(p), rotation: z(r), scale: z(s) });
const r2 = (v: number) => Math.round(v * 100) / 100;

(async () => {
  try {
    P("map");
    const built = buildStarterMap("desert-compound");
    await fetch("/upload/desert-compound.glb", { method: "POST", body: await exportGlb(built.group) });
    const mapModel = await loadModelFile("/x/desert-compound.glb");
    const mapAsset: any = { id: "map", kind: "model3d", name: "desert-compound.glb", path: "/x/desert-compound.glb", sizeBytes: 1, duration: 0, importedAt: "", model: modelInfo("glb", mapModel) };
    P("soldier");
    const soldier = await loadModelFile("/x/Soldier.glb");
    const info = modelInfo("glb", soldier);
    const asset: any = { id: "soldier", kind: "model3d", name: "Soldier.glb", path: "/x/Soldier.glb", sizeBytes: 1, duration: 0, importedAt: "", model: info };
    const crateGeo = new THREE.Group();
    const crateMesh = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), new THREE.MeshStandardMaterial({ color: 0x8a6a3a }));
    crateMesh.position.y = 0.3;
    crateGeo.add(crateMesh);
    const crate = { root: crateGeo, animations: [], parts: [] };
    const crateAsset: any = { id: "crate", kind: "model3d", name: "crate", path: "/x/crate", sizeBytes: 1, duration: 0, importedAt: "" };
    const idle = info.animations.find((a) => /idle/i.test(a.name))?.name ?? info.animations[0]!.name;
    const rag = (behaviour: string, start = 30 * F) => ({ enabled: true, start, massKg: 80, behaviour, strength: z(1), selfCollision: false, friction: 0.9, events: [] });
    const person = (id: string, p: number[], yaw: number, behaviour: string, start?: number): any => ({
      id, name: id, kind: "model", mediaId: "soldier", transform: tr(p, [0, yaw, 0]), visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {},
      animation: { clipName: idle, offset: 0, speed: z(1), loop: true, weight: z(1) }, ragdoll: rag(behaviour, start),
    });
    const roof = person("roof", [-12, 6.5, -10], 90, "animated");
    const yard = person("yard", [0, 0, 2], 180, "animated");
    const stairs = person("stairs", [-4.4, 5.2, -11.0], 0, "relax", 0);
    const box: any = { id: "box", name: "Crate", kind: "model", mediaId: "crate", transform: tr([-13, 5.2, -9]), visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {},
      rigidBody: { type: "dynamic", shape: "box", massKg: 25, friction: 0.7, restitution: 0.1, start: 0 } };
    const light = (id: string, type: string, p: number[], c: number[], i: number, shadow: boolean) => ({ id, name: id, kind: "light", lightType: type, transform: tr(p), visible: z(true), locked: false, color: z(c), intensity: z(i), castShadow: shadow });
    const scene: any = {
      id: "sc", name: "Map physics", objects: [roof, yard, stairs, box, light("key", "directional", [3, 6, 5], [1, 0.95, 0.9, 1], 3, true), light("fill", "hemisphere", [0, 10, 0], [0.6, 0.65, 0.75, 1], 0.8, false)],
      duration: 5 * F, unitScale: 1,
      environment: { background: { type: "color", color: [0.62, 0.7, 0.82, 1] }, ambient: z([0.4, 0.42, 0.45, 0.6]), groundPlane: { enabled: true, shadowOnly: true, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "soft", ambientOcclusion: false, bloom: { enabled: false, strength: 0.3, threshold: 0.9 }, antialias: "msaa4" },
      physics: { gravity: [0, -9.81, 0], events: [
        { id: "h1", time: 1.0 * F, kind: "impulse", objectId: "roof", bone: "mixamorigSpine2", direction: [-1, 0.1, 0.1], magnitude: 110 },
        { id: "h2", time: 1.2 * F, kind: "impulse", objectId: "yard", bone: "mixamorigHead", direction: [-0.8, 0.1, 0.4], magnitude: 45, lethal: true },
      ] },
    };
    placeMapInScene(scene, mapAsset, { name: "Desert compound", manifest: parseManifest(JSON.stringify(starterManifest(built, "desert-compound.glb")), "Desert compound") });
    if (scene.environment.groundPlane.enabled) fails.push("placeMapInScene left the ground plane on");
    const models: Record<string, any> = { soldier, crate, map: mapModel };
    const assets: Record<string, any> = { soldier: asset, crate: crateAsset, map: mapAsset };
    const src = { get: (id: string) => models[id], request: async (a: any) => models[a.id], asset: (id: string) => assets[id] };
    const bakery = new PhysicsBakery({
      async makeGraph(sc) { const g = new SceneGraph(src as any, () => undefined); g.sync(sc); g.update(0); return g; },
      onBaked() {}, progress() {}, warn(msg) { ((out.warnings ??= []) as string[]).push(msg); },
    });
    P("bake");
    const t0 = performance.now();
    await bakery.whenReady(scene);
    out.bakeMs = Math.round(performance.now() - t0);
    out.mapTriangles = mapAsset.model.triangleCount;
    const g = new SceneGraph(src as any, () => undefined, bakery);
    g.sync(scene);
    const bone = (id: string, name: string, t: number) => { g.update(t); const b = g.modelRootOf(id)!.getObjectByName(name)!; return new THREE.Vector3().setFromMatrixPosition(b.matrixWorld); };
    const hipsY = (id: string, secs: number[]) => secs.map((s) => r2(bone(id, "mixamorigHips", s * F).y));

    // Roof: upright after the hit, steps across the roof, ends lying on it (6.5 m), not in the courtyard.
    out.roofHipsY = hipsY("roof", [0.9, 1.25, 1.6, 2.2, 3.0, 4.9]);
    const foot = (s: number) => bone("roof", "mixamorigLeftFoot", s * F);
    const fa = foot(1.0), fb = foot(2.2);
    out.roofFootTravel = r2(Math.hypot(fb.x - fa.x, fb.z - fa.z));
    out.roofFootMinY = r2(Math.min(...[1.1, 1.4, 1.7, 2.0, 2.4, 3.0, 4.0, 4.9].flatMap((s) => [bone("roof", "mixamorigLeftFoot", s * F).y, bone("roof", "mixamorigRightFoot", s * F).y])));
    const [, rUp, , , , rEnd] = out.roofHipsY as number[];
    if (!(rUp! > 7.1)) fails.push(`roof soldier went down at once (hips ${rUp})`);
    if (!(rEnd! > 6.5 && rEnd! < 7.0)) fails.push(`roof soldier ended at hips ${rEnd}, expected lying on the roof (6.5 m)`);
    if (!((out.roofFootTravel as number) > 0.3)) fails.push(`roof soldier took no steps (${out.roofFootTravel} m)`);
    if (!((out.roofFootMinY as number) > 6.4)) fails.push(`roof soldier's feet sank to ${out.roofFootMinY}`);
    // Courtyard: a lethal head shot drops it on the courtyard floor (0 m).
    out.yardHipsY = hipsY("yard", [1.1, 1.6, 3.0]);
    const yEnd = (out.yardHipsY as number[])[2]!;
    if (!(yEnd > 0.0 && yEnd < 0.45)) fails.push(`courtyard soldier ended at hips ${yEnd}`);
    // Crate: falls through the upper room onto its floor (3.22 m).
    g.update(4 * F);
    out.crateY = r2(g.objectNode("box")!.position.y);
    if (Math.abs((out.crateY as number) - 3.22) > 0.08) fails.push(`crate rests at ${out.crateY}, expected the upper floor at 3.22`);
    // Stairs: a limp body lands on the steps (somewhere between the bottom and the drop height).
    out.stairsHipsY = hipsY("stairs", [0.5, 1.5, 4.9]);
    const sEnd = (out.stairsHipsY as number[])[2]!;
    if (!(sEnd > 0.1 && sEnd < 5.2)) fails.push(`stairs body ended at hips ${sEnd}`);
    const sx = bone("stairs", "mixamorigHips", 4.9 * F);
    out.stairsEnd = [r2(sx.x), r2(sx.y), r2(sx.z)];

    // Contact sheet: the roof stumble.
    P("render");
    const W = 480, H = 270, cols = 4, times = [0.9, 1.15, 1.4, 1.65, 1.9, 2.2, 2.6, 3.0, 3.5, 4.0, 4.5, 4.9];
    const sheet = new OffscreenCanvas(W * cols, H * Math.ceil(times.length / cols));
    const sg = sheet.getContext("2d")!;
    const canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.setSize(W, H, false);
    const cam = new THREE.PerspectiveCamera(45, W / H, 0.05, 1000);
    times.forEach((s, i) => {
      g.update(s * F);
      applyRenderSettings(r, scene, s * F);
      cam.position.set(-8, 10.5, -1.5);
      cam.lookAt(-14, 6.6, -10);
      prepareCamera(cam, W, H);
      r.render(g.scene, cam);
      sg.drawImage(canvas, (i % cols) * W, Math.floor(i / cols) * H);
      sg.fillStyle = "#fff"; sg.font = "16px sans-serif"; sg.fillText(`${s.toFixed(2)} s`, (i % cols) * W + 8, Math.floor(i / cols) * H + 20);
    });
    await fetch("/upload/mapphysics-sheet.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });
  } catch (e) {
    fails.push(String((e as Error)?.stack ?? e));
  }
  (window as any).__result = { ok: fails.length === 0, fails, ...out };
})();
