// Screen prop: a picture and a clip on the built-in "Screen" prop's face. Checks the face shows the
// image's color, the clip shows the right frame for the scene time (red first second, blue second),
// the scene reports busy while a video frame is being fetched, and screen off restores the face.
import * as THREE from "three";
import { SceneGraph, applyRenderSettings, prepareCamera } from "../../src/scene/scene-graph";
import { BUILTIN_PROPS } from "../../../../apps/desktop/src/renderer/model/builtin-props";

const F = 705_600_000;
const out: Record<string, unknown> = {}; const fails: string[] = [];
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
const z = (v: unknown) => ({ value: v });

(async () => {
  try {
    const spec = BUILTIN_PROPS.find((p) => p.id === "screen")!; const root = spec.build();
    const m = { root, animations: [], parts: [] };
    const assets: Record<string, any> = {
      prop: { id: "prop", kind: "model3d", name: "Screen", path: "/x/screen.glb", sizeBytes: 1, duration: 0, importedAt: "" },
      img: { id: "img", kind: "image", name: "green.png", path: "/x/green.png", sizeBytes: 1, duration: 0, importedAt: "" },
      vid: { id: "vid", kind: "video", name: "colors.webm", path: "/x/colors.webm", sizeBytes: 1, duration: 2 * F, importedAt: "" },
    };
    const obj: any = { id: "s", name: "Screen", kind: "model", mediaId: "prop", transform: { position: z([0, 0, 0]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, materials: [], castShadow: false, receiveShadow: false, poses: {}, morphs: {} };
    const scene: any = { id: "sc", name: "A", objects: [obj], duration: 4 * F, unitScale: 1,
      environment: { background: { type: "color", color: [0, 0, 0, 1] }, ambient: z([1, 1, 1, 0]), groundPlane: { enabled: false, shadowOnly: false, height: 0 } },
      render: { toneMapping: "none", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "none" } };
    let changed = 0;
    const g = new SceneGraph({ get: () => m, request: async () => m, asset: (id: string) => assets[id] } as any, () => { changed++; });
    const W = 160, H = 90; const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
    const r = new THREE.WebGLRenderer({ canvas, preserveDrawingBuffer: true }); r.outputColorSpace = THREE.SRGBColorSpace; r.setSize(W, H, false);
    const cam = new THREE.PerspectiveCamera(30, W / H, 0.05, 100); cam.position.set(0, 1.35, 3.2); cam.lookAt(0, 1.35, 0); prepareCamera(cam, W, H);
    const px = (t: number) => { g.update(t); applyRenderSettings(r, scene, t); r.render(g.scene, cam); const gl = r.getContext(); const b = new Uint8Array(4); gl.readPixels(W / 2, H / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b); return [...b.slice(0, 3)]; };
    const settle = async (t: number) => { for (let i = 0; i < 100; i++) { g.update(t); if (!g.screens.busy) return true; await new Promise((res) => setTimeout(res, 50)); } return false; };
    g.sync(scene);
    out.off = px(0);
    obj.screen = { mediaId: "img" }; g.sync(scene);
    if (!await settle(0)) fails.push("image never loaded");
    out.image = px(0);
    if (!((out.image as number[])[1]! > 150 && (out.image as number[])[0]! < 80)) fails.push(`image not shown on the screen: ${out.image}`);
    obj.screen = { mediaId: "vid", loop: false }; g.sync(scene);
    if (!await settle(Math.round(0.4 * F))) fails.push("video frame 0.4 s never ready");
    out.v04 = px(Math.round(0.4 * F));
    g.update(Math.round(1.5 * F)); out.busyAfterJump = g.screens.busy;
    if (!await settle(Math.round(1.5 * F))) fails.push("video frame 1.5 s never ready");
    out.v15 = px(Math.round(1.5 * F));
    const [a, b] = [out.v04 as number[], out.v15 as number[]];
    if (!(a[0]! > 150 && a[2]! < 90)) fails.push(`0.4 s should be red: ${a}`);
    if (!(b[2]! > 150 && b[0]! < 90)) fails.push(`1.5 s should be blue: ${b}`);
    if (!out.busyAfterJump) fails.push("scene didn't report busy while fetching a new video frame");
    // Start the clip later: before its start it holds the first frame (red), clip time 1.5 s after.
    obj.screen = { mediaId: "vid", start: Math.round(2 * F), loop: false }; g.sync(scene);
    await settle(Math.round(3.5 * F)); out.v35start2 = px(Math.round(3.5 * F));
    if (!((out.v35start2 as number[])[2]! > 150)) fails.push(`clip starting at 2 s should be blue at 3.5 s: ${out.v35start2}`);
    obj.screen = undefined; g.sync(scene); out.offAgain = px(0);
    if (JSON.stringify(out.offAgain) !== JSON.stringify(out.off)) fails.push(`screen off didn't restore the face: ${out.offAgain} vs ${out.off}`);
    out.changed = changed;
    (window as any).__result = { ok: fails.length === 0, fails, ...out };
  } catch (e) { (window as any).__result = { ok: false, error: String((e as Error)?.stack ?? e), ...out }; }
})();
