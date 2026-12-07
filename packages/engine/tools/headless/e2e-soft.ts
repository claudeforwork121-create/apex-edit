// Soft bodies through the real engine and viewport: a pizza slice thrown onto a table, one left
// hanging over the edge (crust painted stiff with the property brush), and the heat map.
import * as THREE from "three";
import createEngine from "../../src/index";
import { modelInfo } from "../../src/scene/model-loader";
import { loadModelFile } from "../../src/scene/scene-module";

const F = 705_600_000;
const out: Record<string, unknown> = {};
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = {
  invoke: async (ch: string) => {
    switch (ch) {
      case "apex-engine:hello": return { version: "t", platform: "linux", ffmpeg: { available: true, path: "x" }, ffprobe: { available: true, path: "x" } };
      case "apex-engine:subscribe": return undefined;
      case "apex-engine:find-textures": return [];
      case "apex-engine:encoders": return [];
      case "apex-engine:fonts": return ["Arial"];
      case "apex-engine:find-proxy": return null;
      default: throw new Error(`no ${ch}`);
    }
  }, send() {}, onEvent: () => () => undefined,
};
const z = (v: unknown) => ({ value: v });
(async () => {
  try {
    const pz = await loadModelFile("/x/pizza.glb"); const tb = await loadModelFile("/x/table.glb");
    const asset = (id: string, name: string, m: any) => ({ id, kind: "model3d", name, path: `/x/${name}`, sizeBytes: 1, duration: 0, importedAt: "", model: modelInfo("glb" as any, m) });
    const tr = (p: number[], r = [0, 0, 0]) => ({ position: z(p), rotation: z(r), scale: z([1, 1, 1]) });
    const mk = (id: string, media: string, p: number[], extra: any = {}, r?: number[]) => ({ id, name: id, kind: "model", mediaId: media, transform: tr(p, r), visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {}, ...extra });
    const soft = (extra: any) => ({ softBody: { enabled: true, kind: "surface", start: 0, massKg: 0.15, stiffness: 0.12, damping: 0.3, volume: 0.5, friction: 0.7, memory: 0, jiggle: 0.2, resolution: 14, ...extra } });
    const objects = [mk("table", "t", [0, 0, 0]),
      mk("thrown", "p", [-0.9, 1.15, -0.15], soft({ velocity: [2.2, 0.6, 0], spin: [0, 0, -2] })),
      mk("hanging", "p", [0.55, 0.751, 0.2], soft({}))];
    const project: any = { formatVersion: 1, id: "p", name: "p", createdAt: "", modifiedAt: "", bins: [], media: [asset("p", "pizza.glb", pz), asset("t", "table.glb", tb)], activeSequenceId: "s",
      scenes: [{ id: "sc", name: "S", objects, duration: 2.5 * F, unitScale: 1, environment: { background: { type: "color", color: [0.12, 0.12, 0.13, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: true, shadowOnly: false, height: 0 } },
        render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "fxaa" } }],
      sequences: [{ id: "s", name: "s", settings: { width: 1280, height: 720, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] }, markers: [], audioTracks: [], videoTracks: [] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    engine.setProject(project);
    const W = 640, H = 420;
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H; cv.style.cssText = `position:fixed;left:0;top:0;width:${W}px;height:${H}px`; document.body.appendChild(cv);
    const vp: any = await engine.createSceneViewport(cv, "sc");
    vp.resize(W, H, 1); vp.setGrid(false);
    await new Promise((r) => setTimeout(r, 800));
    const fails: string[] = [];
    // 1. Paint the crust of the hanging slice stiff with the brush (real pointer events on the canvas).
    const paints: any[] = []; vp.onPaint((e: any) => paints.push(e));
    vp.frameObjects(["hanging"]);
    vp.setPaintMode({ objectId: "hanging", channel: "stiffness", value: 0.95, radius: 0.05, strength: 1, mode: "paint" });
    const hang = vp.graph.objectNode("hanging") as THREE.Object3D; hang.updateMatrixWorld(true);
    const cam = vp.activeCamera(); const screen = (p: THREE.Vector3) => { const q = p.clone().project(cam); return { x: (q.x + 1) / 2 * W, y: (1 - q.y) / 2 * H }; };
    // Crust in the slice's own space is x ≈ −0.14.
    const pts = [-0.06, -0.03, 0, 0.03, 0.06].map((zz) => screen(new THREE.Vector3(-0.14, 0.02, zz).applyMatrix4(hang.matrixWorld)));
    const ev = (type: string, p: { x: number; y: number }) => cv.dispatchEvent(new PointerEvent(type, { clientX: p.x, clientY: p.y, button: 0, buttons: 1, bubbles: true, pointerId: 1 }));
    ev("pointerdown", pts[0]!); for (const p of pts.slice(1)) ev("pointermove", p); window.dispatchEvent(new PointerEvent("pointerup", { clientX: pts[4]!.x, clientY: pts[4]!.y }));
    vp.draw(); const heat = new OffscreenCanvas(W, H); heat.getContext("2d")!.drawImage(cv, 0, 0);
    out.paintEvents = paints.length;
    const maps = paints.at(-1)?.maps; out.painted = maps ? Object.keys(maps).length : 0;
    if (!paints.length || !out.painted) fails.push("brush stroke didn't paint");
    vp.setPaintMode(null);
    // Throw tool: drag from the thrown slice to the right.
    const throws: any[] = []; vp.onThrow((e: any) => throws.push(e)); vp.setThrowMode("thrown"); vp.frameObjects(["thrown"]);
    const thr = vp.graph.objectNode("thrown") as THREE.Object3D; const c0 = screen(new THREE.Box3().setFromObject(thr).getCenter(new THREE.Vector3()));
    ev("pointerdown", c0); ev("pointermove", { x: c0.x + 120, y: c0.y - 30 }); window.dispatchEvent(new PointerEvent("pointerup", { clientX: c0.x + 120, clientY: c0.y - 30 }));
    vp.setThrowMode(null); out.throwEvent = throws[0];
    if (!throws[0]?.velocity || throws[0].velocity[0] <= 0) fails.push("throw tool gave no rightward throw");
    // Store the stroke the way the app does, then bake.
    if (maps) project.scenes[0].objects[2].softBody.paint = { stiffness: maps };
    engine.setProject({ ...project }); vp.projectChanged?.(project);
    const scene = project.scenes[0];
    vp.setTime(0); await vp.graph.physics.whenReady(scene);
    vp.frameObjects(["table"]);
    const shots: OffscreenCanvas[] = [heat]; const labels = ["brush: crust painted stiff (red)"];
    for (const s of [0.15, 0.4, 0.8, 2.4]) {
      vp.setTime(Math.round(s * F)); vp.draw(); const c = new OffscreenCanvas(W, H); c.getContext("2d")!.drawImage(cv, 0, 0); shots.push(c); labels.push(`t = ${s} s`);
    }
    // Final state: the thrown slice landed on the table; the hanging tip droops, crust flat.
    const bake = vp.graph.physics.entries.get("sc")?.result; const tH = bake?.softs.get("hanging"), tT = bake?.softs.get("thrown");
    if (!tH || !tT) fails.push("no soft-body bake");
    else {
      const last = (t: any) => (bake.count - 1) * t.n * 3;
      const ysOf = (t: any, pick: (i: number) => boolean) => { const o: number[] = []; for (let i = 0; i < t.n; i++) if (pick(i)) o.push(t.data[last(t) + i * 3 + 1]); return o; };
      // Hanging slice: tip is past the table edge (x > 0.6 at the start).
      const tip = ysOf(tH, (i) => tH.data[i * 3] > 0.66), crust = ysOf(tH, (i) => tH.data[i * 3] < 0.5);
      out.hangTipDropMm = Math.round((0.751 - Math.min(...tip)) * 1000); let moved = 0; for (let i = 0; i < tH.n; i++) if (tH.data[i * 3] < 0.5) moved = Math.max(moved, Math.abs(tH.data[last(tH) + i * 3 + 1] - tH.data[i * 3 + 1])); out.hangCrustMovedMm = Math.round(moved * 1000); void crust;
      let lo = Infinity, cx = 0; for (let i = 0; i < tT.n; i++) { lo = Math.min(lo, tT.data[last(tT) + i * 3 + 1]); cx += tT.data[last(tT) + i * 3] / tT.n; }
      out.thrownLowestY = +lo.toFixed(3); out.thrownCentreX = +cx.toFixed(3);
      if ((out.hangTipDropMm as number) < 20) fails.push("hanging tip didn't droop");
      if ((out.hangCrustMovedMm as number) > 8) fails.push("crust bent");
      if (lo < 0.70 && Math.abs(cx) < 0.55) fails.push("thrown slice went into the table");
    }
    const sheet = new OffscreenCanvas(W * shots.length, H); const sg = sheet.getContext("2d")!; shots.forEach((c, i) => sg.drawImage(c, i * W, 0));
    sg.fillStyle = "#fff"; sg.font = "18px sans-serif"; labels.forEach((t, i) => sg.fillText(t, i * W + 12, 26));
    await fetch("/upload/soft-sheet.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });
    out.warnings = bake?.warnings;
    out.fails = fails; out.ok = !fails.length;
  } catch (e) { out.ok = false; out.error = String((e as Error)?.stack ?? e); }
  (window as any).__result = out;
})();
