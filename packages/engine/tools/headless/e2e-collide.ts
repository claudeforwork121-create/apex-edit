// Collisions between models through the real 3D viewport: Xbot and a table.
// Checks: dragging the table into the character stops at contact (Alt passes through),
// pulling the hand down into the table stops on the table top, and the floor holds too.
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
    const xb = await loadModelFile("/x/Xbot.glb"); const tb = await loadModelFile("/x/table.glb");
    const asset = (id: string, name: string, m: any, kind: string) => ({ id, kind: "model3d", name, path: `/x/${name}`, sizeBytes: 1, duration: 0, importedAt: "", model: modelInfo(kind as any, m) });
    const tr = (p: number[]) => ({ position: z(p), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) });
    const mk = (id: string, media: string, p: number[]) => ({ id, name: id, kind: "model", mediaId: media, transform: tr(p), visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {} });
    const project: any = { formatVersion: 1, id: "p", name: "p", createdAt: "", modifiedAt: "", bins: [], media: [asset("x", "Xbot.glb", xb, "glb"), asset("t", "table.glb", tb, "glb")], activeSequenceId: "s",
      scenes: [{ id: "sc", name: "S", objects: [mk("bot", "x", [0, 0, 0]), mk("table", "t", [0, 0, 0.6])], duration: F, unitScale: 1, environment: { background: { type: "color", color: [0.1, 0.1, 0.1, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: true, shadowOnly: true, height: 0 } },
        render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "fxaa" } }],
      sequences: [{ id: "s", name: "s", settings: { width: 1280, height: 720, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] }, markers: [], audioTracks: [], videoTracks: [] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    engine.setProject(project);
    const cv = document.createElement("canvas"); cv.width = 800; cv.height = 600; document.body.appendChild(cv);
    const vp: any = await engine.createSceneViewport(cv, "sc");
    vp.resize(800, 600, 1);
    await new Promise((r) => setTimeout(r, 800));
    const gizmo = vp.gizmo; const fails: string[] = [];
    vp.frameObjects(["bot", "table"]);
    const shots: OffscreenCanvas[] = []; const shot = async () => { vp.draw(); const c = new OffscreenCanvas(800, 600); c.getContext("2d")!.drawImage(cv, 0, 0); shots.push(c); };
    const tableNode = vp.graph.objectNode("table") as THREE.Object3D;
    // 1. Drag the table into the character.
    vp.setSelection(["table"]); vp.setGizmo("translate", "world");
    out.gizmoOnTable = gizmo.object === tableNode;
    gizmo.dispatchEvent({ type: "dragging-changed", value: true });
    for (let k = 1; k <= 10; k++) { tableNode.position.z = 0.6 - 0.06 * k; gizmo.dispatchEvent({ type: "objectChange" }); }
    out.tableStoppedZ = +tableNode.position.z.toFixed(3);
    gizmo.dispatchEvent({ type: "dragging-changed", value: false }); await shot();
    // Down through the floor: stops on it.
    gizmo.dispatchEvent({ type: "dragging-changed", value: true });
    tableNode.position.y = -0.3; gizmo.dispatchEvent({ type: "objectChange" }); out.tableFloorY = +tableNode.position.y.toFixed(4);
    gizmo.dispatchEvent({ type: "dragging-changed", value: false });
    // Alt held: passes through.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true }));
    gizmo.dispatchEvent({ type: "dragging-changed", value: true });
    tableNode.position.z = 0; gizmo.dispatchEvent({ type: "objectChange" }); out.altZ = +tableNode.position.z.toFixed(3);
    gizmo.dispatchEvent({ type: "dragging-changed", value: false }); await shot();
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", altKey: false }));
    tableNode.position.set(0, 0, 0.6); tableNode.updateMatrixWorld(true);
    // 2. Pull the right hand down into the table top.
    const hand = vp.graph.boneNode("bot", "mixamorigRightHand") as THREE.Object3D;
    vp.setBoneSelection("bot", "mixamorigRightHand"); vp.setGizmo("translate", "world");
    const handle = gizmo.object as THREE.Object3D; out.gizmoOnIkHandle = !!handle && handle !== hand;
    const from = hand.getWorldPosition(new THREE.Vector3()); const to = new THREE.Vector3(-0.3, 0.45, 0.55);
    gizmo.dispatchEvent({ type: "dragging-changed", value: true });
    for (let k = 1; k <= 12; k++) { handle.position.copy(from.clone().lerp(to, k / 12)); handle.updateMatrixWorld(true); gizmo.dispatchEvent({ type: "objectChange" }); }
    const hp = hand.getWorldPosition(new THREE.Vector3()); out.handStopped = hp.toArray().map((v) => +v.toFixed(3));
    gizmo.dispatchEvent({ type: "dragging-changed", value: false }); await shot();
    // 3. Pull the left hand into the chest: it stops at the body instead of passing through.
    vp.setBoneSelection(null, null); vp.setTime(1); vp.setTime(0);
    const lh = vp.graph.boneNode("bot", "mixamorigLeftHand") as THREE.Object3D; const chest = vp.graph.boneNode("bot", "mixamorigSpine2") as THREE.Object3D;
    vp.setBoneSelection("bot", "mixamorigLeftHand"); vp.setGizmo("translate", "world");
    const h2 = gizmo.object as THREE.Object3D; const lFrom = lh.getWorldPosition(new THREE.Vector3()); const cp = chest.getWorldPosition(new THREE.Vector3());
    gizmo.dispatchEvent({ type: "dragging-changed", value: true });
    for (let k = 1; k <= 16; k++) { h2.position.copy(lFrom.clone().lerp(cp, k / 16)); h2.updateMatrixWorld(true); gizmo.dispatchEvent({ type: "objectChange" }); }
    gizmo.dispatchEvent({ type: "dragging-changed", value: false }); await shot();
    const lp = lh.getWorldPosition(new THREE.Vector3()); out.handToChestMm = Math.round(lp.distanceTo(cp) * 1000);
    if ((out.handToChestMm as number) < 90) fails.push("hand went into its own chest");
    // In front of the chest is free space: the hand gets there.
    vp.setBoneSelection(null, null); vp.setTime(1); vp.setTime(0); vp.setBoneSelection("bot", "mixamorigLeftHand"); vp.setGizmo("translate", "world");
    const h3 = gizmo.object as THREE.Object3D; const front = cp.clone().add(new THREE.Vector3(0.05, 0, 0.3)); const f0 = lh.getWorldPosition(new THREE.Vector3());
    gizmo.dispatchEvent({ type: "dragging-changed", value: true });
    for (let k = 1; k <= 16; k++) { h3.position.copy(f0.clone().lerp(front, k / 16)); h3.updateMatrixWorld(true); gizmo.dispatchEvent({ type: "objectChange" }); }
    gizmo.dispatchEvent({ type: "dragging-changed", value: false });
    out.frontMissMm = Math.round(lh.getWorldPosition(new THREE.Vector3()).distanceTo(front) * 1000);
    if ((out.frontMissMm as number) > 20) fails.push("hand couldn't reach the free space in front of the chest");
    const sheet = new OffscreenCanvas(800 * shots.length, 600); const sg = sheet.getContext("2d")!; shots.forEach((b, i) => sg.drawImage(b, i * 800, 0));
    sg.fillStyle = "#fff"; sg.font = "22px sans-serif"; ["table dragged into the character: stops at the toes", "Alt held: passes through", "hand pulled down into the table: stops on top", "hand pulled into its own chest: stops at the body"].forEach((t, i) => sg.fillText(t, i * 800 + 14, 30));
    await fetch("/upload/collide-sheet.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });
    if (!out.gizmoOnTable) fails.push("gizmo not on the table");
    // The table's front edge (z − 0.4) should stop at the character's toes (Xbot's feet reach ~0.15–0.2 m forward).
    const edge = (out.tableStoppedZ as number) - 0.4; out.tableFrontEdge = +edge.toFixed(3);
    if (edge < 0.05) fails.push("table went into the character");
    if (edge > 0.25) fails.push("table stopped too early");
    if (Math.abs(out.tableFloorY as number) > 0.002) fails.push("table didn't stop on the floor");
    if ((out.altZ as number) !== 0) fails.push("Alt didn't pass through");
    if (hp.y < 0.75) fails.push("hand went into the table top");
    if (hp.y > 0.95) fails.push("hand stopped far above the table");
    out.fails = fails; out.ok = !fails.length;
  } catch (e) { out.ok = false; out.error = String((e as Error)?.stack ?? e); }
  (window as any).__result = out;
})();
