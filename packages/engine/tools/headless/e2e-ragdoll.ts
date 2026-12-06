// Active ragdoll on a real Mixamo rig: a walking soldier takes a non-lethal chest hit
// and stumbles (catch steps, then collapse and writhe); a second soldier takes a lethal
// head shot and drops; a crate is knocked over. Renders a contact sheet to
// www/uploads/ragdoll-sheet.png and checks the motion numerically.
// Needs www/media/Soldier.glb (see e2e-shots.ts for the curl command).
import * as THREE from "three";
import { loadModelFile } from "../../src/scene/scene-module";
import { modelInfo } from "../../src/scene/model-loader";
import { applyRenderSettings, SceneGraph, prepareCamera } from "../../src/scene/scene-graph";
import { PhysicsBakery } from "../../src/scene/physics/bake";

const F = 705_600_000;
const out: Record<string, unknown> = {};
const P = (s: string) => { (window as any).__progress = s; };
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
const z = (v: unknown) => ({ value: v });
const tr = (p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) => ({ position: z(p), rotation: z(r), scale: z(s) });

(async () => {
  try {
    P("load");
    const m = await loadModelFile("/x/Soldier.glb");
    const info = modelInfo("glb", m);
    const asset: any = { id: "soldier", kind: "model3d", name: "Soldier.glb", path: "/x/Soldier.glb", sizeBytes: 1, duration: 0, importedAt: "", model: info };
    const crateGeo = new THREE.Group();
    const crateMesh = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), new THREE.MeshStandardMaterial({ color: 0x8a6a3a }));
    crateMesh.position.y = 0.3;
    crateGeo.add(crateMesh);
    const crate = { root: crateGeo, animations: [], parts: [] };
    const crateAsset: any = { id: "crate", kind: "model3d", name: "crate", path: "/x/crate", sizeBytes: 1, duration: 0, importedAt: "" };
    const walk = info.animations.find((a) => /walk/i.test(a.name))?.name ?? info.animations[0]!.name;
    const idle = info.animations.find((a) => /idle/i.test(a.name))?.name ?? walk;
    const rag = (behaviour: string) => ({ enabled: true, start: 30 * F, massKg: 80, behaviour, strength: z(1), selfCollision: false, friction: 0.9, events: [] });
    // Soldier.glb faces -Z; walking toward the camera (at +Z) means rotating 180°.
    const walker: any = { id: "walker", name: "Walker", kind: "model", mediaId: "soldier", transform: { position: { value: [0, 0, -2], keyframes: undefined }, rotation: z([0, 180, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false,
      materials: [], castShadow: true, receiveShadow: true, poses: {}, animation: { clipName: walk, offset: 0, speed: z(1), loop: true, weight: z(1) }, ragdoll: rag("animated") };
    // Root motion: walk forward 1.4 m/s until the hit.
    walker.transform.position = { value: [0, 0, -2], keyframes: [{ id: "k1", t: 0, v: [0, 0, -2], interp: "linear" }, { id: "k2", t: 4 * F, v: [0, 0, 3.6], interp: "linear" }] };
    const victim: any = { ...walker, id: "victim", name: "Victim", transform: tr([1.6, 0, 0.5], [0, 140, 0]), animation: { clipName: idle, offset: 0, speed: z(1), loop: true, weight: z(1) }, ragdoll: rag("animated") };
    const box: any = { id: "box", name: "Crate", kind: "model", mediaId: "crate", transform: tr([-1.3, 0, 0.5]), visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {},
      rigidBody: { type: "dynamic", shape: "box", massKg: 25, friction: 0.7, restitution: 0.1, start: 30 * F } };
    const light = (id: string, type: string, p: number[], c: number[], i: number, shadow: boolean) => ({ id, name: id, kind: "light", lightType: type, transform: tr(p), visible: z(true), locked: false, color: z(c), intensity: z(i), castShadow: shadow });
    const scene: any = {
      id: "sc", name: "Ragdoll test", objects: [walker, victim, box, light("key", "directional", [3, 6, 5], [1, 0.95, 0.9, 1], 3, true), light("fill", "hemisphere", [0, 10, 0], [0.6, 0.65, 0.75, 1], 0.8, false)],
      duration: 5.5 * F, unitScale: 1,
      environment: { background: { type: "color", color: [0.32, 0.36, 0.42, 1] }, ambient: z([0.4, 0.42, 0.45, 0.6]), groundPlane: { enabled: true, shadowOnly: false, height: 0 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "soft", ambientOcclusion: false, bloom: { enabled: false, strength: 0.3, threshold: 0.9 }, antialias: "msaa4" },
      physics: { gravity: [0, -9.81, 0], events: [
        { id: "h1", time: 1.0 * F, kind: "impulse", objectId: "walker", bone: "mixamorigSpine2", direction: [0.15, 0.1, -1], magnitude: 110 },
        { id: "h2", time: 1.3 * F, kind: "impulse", objectId: "victim", bone: "mixamorigHead", direction: [-0.8, 0.1, 0.4], magnitude: 45, lethal: true },
        { id: "h3", time: 1.6 * F, kind: "impulse", objectId: "box", direction: [1, 0.3, 0], magnitude: 90, position: [-1.3, 0.55, 0.5] },
      ] },
    };
    const src = { get: (id: string) => (id === "crate" ? crate : m), request: async (a: any) => (a.id === "crate" ? crate : m), asset: (id: string) => (id === "crate" ? crateAsset : asset) };
    let baked = 0;
    const bakery = new PhysicsBakery({
      async makeGraph(sc) { const g = new SceneGraph(src as any, () => undefined); g.sync(sc); g.update(0); return g; },
      onBaked() { baked++; }, progress() {}, warn(msg) { ((out.warnings ??= []) as string[]).push(msg); },
    });
    P("bake");
    const t0 = performance.now();
    await bakery.whenReady(scene);
    out.bakeMs = Math.round(performance.now() - t0);
    const g = new SceneGraph(src as any, () => undefined, bakery);
    g.sync(scene);

    // Numbers: the walker keeps upright for a while after the hit, takes steps, then is down.
    const bone = (id: string, name: string, t: number) => { g.update(t); const b = g.modelRootOf(id)!.getObjectByName(name)!; return new THREE.Vector3().setFromMatrixPosition(b.matrixWorld); };
    const hips = (t: number) => bone("walker", "mixamorigHips", t);
    out.walkerHipsY = [0.9, 1.2, 1.6, 2.0, 2.6, 3.4, 5.0].map((s) => Math.round(hips(s * F).y * 100) / 100);
    const footTravel = (name: string) => { const a = bone("walker", name, 1.0 * F), b = bone("walker", name, 2.4 * F); a.y = 0; b.y = 0; return Math.round(a.distanceTo(b) * 100) / 100; };
    out.footTravel = [footTravel("mixamorigLeftFoot"), footTravel("mixamorigRightFoot")];
    out.victimHipsY = [1.2, 1.6, 2.5].map((s) => Math.round(bone("victim", "mixamorigHips", s * F).y * 100) / 100);
    g.update(4 * F);
    out.crateY = Math.round(g.objectNode("box")!.position.y * 100) / 100;
    out.crateMovedX = Math.round(g.objectNode("box")!.position.x * 100) / 100;

    // Contact sheet.
    P("render");
    const W = 480, H = 270, cols = 4, times = [0.9, 1.1, 1.3, 1.5, 1.7, 1.9, 2.2, 2.5, 2.9, 3.4, 4.2, 5.2];
    const sheet = new OffscreenCanvas(W * cols, H * Math.ceil(times.length / cols));
    const sg = sheet.getContext("2d")!;
    const canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.setSize(W, H, false);
    const cam = new THREE.PerspectiveCamera(42, W / H, 0.05, 100);
    times.forEach((s, i) => {
      g.update(s * F);
      applyRenderSettings(r, scene, s * F);
      cam.position.set(3.2, 1.7, 5.2);
      cam.lookAt(0, 0.7, 0.6);
      prepareCamera(cam, W, H);
      r.render(g.scene, cam);
      sg.drawImage(canvas, (i % cols) * W, Math.floor(i / cols) * H);
      sg.fillStyle = "#fff"; sg.font = "16px sans-serif"; sg.fillText(`${s.toFixed(1)} s`, (i % cols) * W + 8, Math.floor(i / cols) * H + 20);
    });

    if (location.search.includes("video")) {
      // 30 fps frames, raw RGBA, streamed to the test server for ffmpeg.
      const VW = 960, VH = 540;
      const vc = document.createElement("canvas"); vc.width = VW; vc.height = VH;
      const vr = new THREE.WebGLRenderer({ canvas: vc, antialias: true, preserveDrawingBuffer: true });
      vr.outputColorSpace = THREE.SRGBColorSpace; vr.setSize(VW, VH, false); vr.shadowMap.enabled = true;
      const c2 = document.createElement("canvas"); c2.width = VW; c2.height = VH;
      const x2 = c2.getContext("2d", { willReadFrequently: true })!;
      const vcam = new THREE.PerspectiveCamera(42, VW / VH, 0.05, 2000);
      const shot = async (name: string, from: number, to: number, label: string, place: (t: number) => void) => {
        const lim = Number(new URLSearchParams(location.search).get("frames") ?? 1e9); let n = 0;
        console.log("shot start", name);
        for (let s = from; s < to && n++ < lim; s += 1 / 30) {
          if (n % 30 === 1) console.log("frame", name, n);
          g.update(s * F);
          applyRenderSettings(vr, scene, s * F);
          place(s);
          prepareCamera(vcam, VW, VH);
          vr.render(g.scene, vcam);
          x2.drawImage(vc, 0, 0);
          x2.fillStyle = "rgba(0,0,0,0.45)"; x2.fillRect(0, VH - 38, VW, 38);
          x2.fillStyle = "#fff"; x2.font = "20px sans-serif"; x2.fillText(`${label}   ${s.toFixed(2)} s`, 14, VH - 12);
          await fetch(`/upload/${name}.raw`, { method: "POST", body: x2.getImageData(0, 0, VW, VH).data });
        }
      };
      await shot("realistic", 0.5, 5.5, "Realistic: chest hit (stumble) · lethal head shot · crate", () => { vcam.position.set(3.2, 1.7, 5.2); vcam.lookAt(0, 0.7, 0.6); });
      (window as any).__shots = ["realistic"];
    }
    const blob = await sheet.convertToBlob({ type: "image/png" });
    await fetch("/upload/ragdoll-sheet.png", { method: "POST", body: blob });
    const ok = (out.walkerHipsY as number[])[1]! > 0.6 && (out.walkerHipsY as number[])[6]! < 0.45 && Math.max(...(out.footTravel as number[])) > 0.3
      && (out.victimHipsY as number[])[2]! < 0.4 && (out.crateMovedX as number) > -1.25;
    (window as any).__result = { ok, ...out };
  } catch (e) {
    (window as any).__result = { ok: false, error: String((e as Error)?.stack ?? e), ...out };
  }
})();
