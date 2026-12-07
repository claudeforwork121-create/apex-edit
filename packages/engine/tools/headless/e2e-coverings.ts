// Face coverings: a soft balaclava must deform with the talking face, a hard helmet and a visor
// must stay rigid. Uses three.js "facecap.glb" (ARKit face) and adds three meshes to it:
//   Balaclava: a copy of the head inflated by 1.5 %, no blend shapes (they get transferred)
//   Helmet:    a metal shell over the crown
//   Visor:     a copy of the face that still carries the face's blend shapes (must ignore them)
// Speech (formant vowels, m/b/p, s) drives the face through the real viseme pipeline.
// ?video streams 30 fps frames (coverings.raw) and audio (coverings.f32, 16 kHz) for ffmpeg.
import * as THREE from "three";
import { modelInfo } from "../../src/scene/model-loader";
import { loadModelFile } from "../../src/scene/scene-module";
import { SceneGraph, applyRenderSettings, prepareCamera } from "../../src/scene/scene-graph";
import { analyzeVisemes, applyVisemes, morphCurves, visemeRig } from "../../../../apps/desktop/src/renderer/model/visemes";

const F = 705_600_000, SR = 16000, FPS = 60;
const out: Record<string, unknown> = {};
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = { invoke: async (ch: string) => { if (ch === "apex-engine:find-textures") return []; throw new Error(`no ${ch}`); }, send() {}, onEvent: () => () => undefined };
const z = (v: unknown) => ({ value: v });

function vowel(f1: number, f2: number, sec: number, amp = 0.3): Float32Array {
  const n = Math.round(sec * SR), x = new Float32Array(n);
  for (let i = 0; i < n; i += Math.round(SR / 120)) x[i] = 1;
  let y = x;
  for (const [f, bw] of [[f1, 90], [f2, 110], [2700, 160]] as const) {
    const r = Math.exp((-Math.PI * bw) / SR), c = 2 * r * Math.cos((2 * Math.PI * f) / SR), r2 = r * r, o = new Float32Array(n);
    for (let i = 0; i < n; i++) o[i] = y[i]! + c * (o[i - 1] ?? 0) - r2 * (o[i - 2] ?? 0);
    y = o;
  }
  let pk = 0; for (const v of y) pk = Math.max(pk, Math.abs(v));
  return y.map((v, i) => (v / pk) * amp * Math.min(1, i / (0.02 * SR), (n - i) / (0.03 * SR)));
}
const noise = (sec: number, amp: number) => { const n = Math.round(sec * SR), x = new Float32Array(n); let p = 0; for (let i = 0; i < n; i++) { const w = Math.random() * 2 - 1; x[i] = (w - p) * amp; p = w; } return x; };

(async () => {
  try {
    const m = await loadModelFile("/x/facecap.glb");
    // Build the coverings on the loaded model before the scene instances it.
    const faceMeshes: THREE.Mesh[] = []; m.root.traverse((c: THREE.Object3D) => { const mm = c as THREE.Mesh; if (mm.isMesh && mm.geometry.morphAttributes.position?.length) faceMeshes.push(mm); });
    const face = faceMeshes.sort((a, b) => b.geometry.getAttribute("position").count - a.geometry.getAttribute("position").count)[0]!;
    m.root.updateMatrixWorld(true);
    const headBox = new THREE.Box3().setFromObject(face); const hs = headBox.getSize(new THREE.Vector3()); const ext = Math.max(hs.x, hs.y, hs.z);
    out.headSize = Math.round(ext * 1000) / 1000;
    const inflate = (g: THREE.BufferGeometry, by: number) => { const p = g.getAttribute("position"), nn = g.getAttribute("normal"); for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + nn.getX(i) * by, p.getY(i) + nn.getY(i) * by, p.getZ(i) + nn.getZ(i) * by); p.needsUpdate = true; return g; };
    const toLocal = ext / (face.matrixWorld.getMaxScaleOnAxis() || 1);
    const bal = new THREE.Mesh(inflate(face.geometry.clone(), toLocal * 0.012), new THREE.MeshStandardMaterial({ color: 0x23272b, roughness: 0.95, metalness: 0, name: "Wool" }));
    bal.geometry.morphAttributes = {}; bal.name = "Balaclava"; bal.position.copy(face.position); bal.quaternion.copy(face.quaternion); bal.scale.copy(face.scale);
    face.parent!.add(bal);
    const visor = new THREE.Mesh(inflate(face.geometry.clone(), toLocal * 0.03), new THREE.MeshStandardMaterial({ color: 0x88aacc, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.0 }));
    visor.name = "Visor"; visor.position.copy(face.position); visor.quaternion.copy(face.quaternion); visor.scale.copy(face.scale); visor.morphTargetDictionary = { ...face.morphTargetDictionary }; visor.morphTargetInfluences = new Array(Object.keys(face.morphTargetDictionary!).length).fill(0);
    face.parent!.add(visor);
    const c0 = headBox.getCenter(new THREE.Vector3());
    const shell = new THREE.Mesh(new THREE.SphereGeometry(ext * 0.62, 48, 24, 0, Math.PI * 2, 0, Math.PI * 0.42), new THREE.MeshStandardMaterial({ color: 0x4d5a3a, roughness: 0.6, metalness: 0.35 }));
    shell.name = "Helmet"; shell.position.copy(c0).add(new THREE.Vector3(0, hs.y * 0.08, -hs.z * 0.05)); m.root.add(shell);

    const info = modelInfo("glb", m);
    const rig = visemeRig(info.morphTargets ?? []); if (!rig) throw new Error("no rig");
    const parts: [string, Float32Array][] = [["rest", new Float32Array(Math.round(0.4 * SR))], ["aa", vowel(760, 1300, 0.45)], ["m", new Float32Array(Math.round(0.08 * SR))], ["b", noise(0.012, 0.5)], ["oo", vowel(340, 780, 0.45)], ["ee", vowel(300, 2300, 0.4)], ["s", noise(0.25, 0.3)], ["oh", vowel(520, 920, 0.45)], ["aa2", vowel(740, 1250, 0.4)], ["end", new Float32Array(Math.round(0.5 * SR))]];
    const total = parts.reduce((n, [, p]) => n + p.length, 0), audio = new Float32Array(total); const at: Record<string, number> = {};
    let o = 0; for (const [k, p] of parts) { audio.set(p, o); at[k] = (o + p.length / 2) / SR; o += p.length; }
    const obj: any = { id: "face", name: "Operator", kind: "model", mediaId: "face", transform: { position: z([0, 0, 0]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {}, morphs: {} };
    applyVisemes(obj, morphCurves(analyzeVisemes(audio, SR, FPS), rig), (i) => Math.round((i / FPS + 0.016) * F));
    const asset: any = { id: "face", kind: "model3d", name: "facecap.glb", path: "/x/facecap.glb", sizeBytes: 1, duration: 0, importedAt: "", model: info };
    const light = (id: string, type: string, p: number[], i: number) => ({ id, name: id, kind: "light", lightType: type, transform: { position: z(p), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, color: z([1, 1, 1]), intensity: z(i), range: z(0), angle: z(30), penumbra: z(0.2), castShadow: false });
    const dur = total / SR;
    const scene: any = { id: "sc", name: "Coverings", objects: [obj, light("key", "directional", [1, 2, 3], 2.6), light("fill", "hemisphere", [0, 5, 0], 1.1)], duration: Math.round(dur * F), unitScale: 1,
      environment: { background: { type: "color", color: [0.17, 0.19, 0.22, 1] }, ambient: z([0.4, 0.4, 0.42, 0.5]), groundPlane: { enabled: false, shadowOnly: true, height: -10 } },
      render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "msaa4" } };
    const src = { get: () => m, request: async () => m, asset: () => asset };
    const g = new SceneGraph(src as any, () => undefined);
    g.sync(scene); g.update(0);
    const root = g.modelRootOf("face")!;
    const find = (n: string) => { let r: THREE.Mesh | undefined; root.traverse((c) => { if (!r && c.name === n && (c as THREE.Mesh).isMesh) r = c as THREE.Mesh; }); return r!; };
    const iFace = find(face.name), iBal = find("Balaclava"), iVisor = find("Visor"), iHelm = find("Helmet");
    out.balaclavaShapes = Object.keys(iBal.morphTargetDictionary ?? {}).length;
    out.visorRigid = !!iVisor.userData.apexRigid; out.helmetRigid = !!iHelm.userData.apexRigid;
    // Vertex displacement (world, mm-scale units of the model) between rest and a sound.
    const snap = (mesh: THREE.Mesh, sec: number) => { g.update(Math.round(sec * F)); root.updateMatrixWorld(true); const p = mesh.geometry.getAttribute("position"); const a = new Float32Array(p.count * 3), v = new THREE.Vector3(); for (let i = 0; i < p.count; i++) { mesh.getVertexPosition(i, v); v.applyMatrix4(mesh.matrixWorld); a.set([v.x, v.y, v.z], i * 3); } return a; };
    const moved = (mesh: THREE.Mesh, sec: number) => { const r = snap(mesh, at.rest!), s = snap(mesh, sec); let mx = 0; const per: number[] = []; for (let i = 0; i < r.length; i += 3) { const d = Math.hypot(s[i]! - r[i]!, s[i + 1]! - r[i + 1]!, s[i + 2]! - r[i + 2]!); per.push(d); mx = Math.max(mx, d); } return { mx, per }; };
    const rel = (x: number) => Math.round((x / ext) * 1e4) / 1e4; // as a fraction of head size
    const fa = moved(iFace, at.aa!), ba = moved(iBal, at.aa!), va = moved(iVisor, at.aa!), ha = moved(iHelm, at.aa!);
    out.faceMaxMove = rel(fa.mx); out.balaclavaMaxMove = rel(ba.mx); out.visorMaxMove = rel(va.mx); out.helmetMaxMove = rel(ha.mx);
    // Crown of the balaclava (top 20 % of the head) must not move.
    const restB = snap(iBal, at.rest!); let crown = 0; const topY = headBox.max.y - hs.y * 0.2;
    for (let i = 0; i < ba.per.length; i++) if (restB[i * 3 + 1]! > topY) crown = Math.max(crown, ba.per[i]!);
    out.balaclavaCrownMove = rel(crown);
    const fails: string[] = [];
    if (!((out.balaclavaShapes as number) > 10)) fails.push("balaclava didn't get the face's blend shapes");
    if (!((out.balaclavaMaxMove as number) > (out.faceMaxMove as number) * 0.6)) fails.push("balaclava doesn't follow the mouth");
    if ((out.balaclavaCrownMove as number) > 0.002) fails.push("balaclava crown moves");
    if ((out.visorMaxMove as number) > 1e-6 || !out.visorRigid) fails.push("visor deforms");
    if ((out.helmetMaxMove as number) > 1e-6 || !out.helmetRigid) fails.push("helmet deforms");
    out.fails = fails;

    // Sheet: rest / aa / oo / m with the balaclava and helmet on.
    const W = 320, H = 320, labels = ["rest", "aa", "oo", "m", "ee", "oh"];
    const sheet = new OffscreenCanvas(W * labels.length, H), sg = sheet.getContext("2d")!;
    const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
    const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true }); r.outputColorSpace = THREE.SRGBColorSpace; r.setSize(W, H, false);
    const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
    const look = c0.clone().add(new THREE.Vector3(0, -hs.y * 0.05, 0));
    const place = (c: THREE.PerspectiveCamera) => { c.position.copy(look).add(new THREE.Vector3(ext * 0.9, ext * 0.15, ext * 2.1)); c.lookAt(look); };
    for (const [i, k] of labels.entries()) {
      const t = Math.round(at[k]! * F); g.update(t); applyRenderSettings(r, scene, t); place(cam); prepareCamera(cam, W, H);
      r.render(g.scene, cam); sg.drawImage(canvas, i * W, 0);
      sg.fillStyle = "#fff"; sg.font = "bold 22px sans-serif"; sg.fillText(`"${k}"`, i * W + 10, 28);
    }
    await fetch("/upload/coverings-sheet.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });

    if (location.search.includes("video")) {
      const VW = 960, VH = 540;
      const vc = document.createElement("canvas"); vc.width = VW; vc.height = VH;
      const vr = new THREE.WebGLRenderer({ canvas: vc, antialias: true, preserveDrawingBuffer: true }); vr.outputColorSpace = THREE.SRGBColorSpace; vr.setSize(VW, VH, false);
      const c2 = document.createElement("canvas"); c2.width = VW; c2.height = VH; const x2 = c2.getContext("2d", { willReadFrequently: true })!;
      const vcam = new THREE.PerspectiveCamera(26, VW / VH, 0.01, 100);
      for (let s = 0; s < dur; s += 1 / 30) {
        const t = Math.round(s * F); g.update(t); applyRenderSettings(vr, scene, t);
        vcam.position.copy(look).add(new THREE.Vector3(ext * 1.1, ext * 0.2, ext * 2.6)); vcam.lookAt(look); prepareCamera(vcam, VW, VH);
        vr.render(g.scene, vcam); x2.drawImage(vc, 0, 0);
        x2.fillStyle = "rgba(0,0,0,0.45)"; x2.fillRect(0, VH - 38, VW, 38);
        x2.fillStyle = "#fff"; x2.font = "20px sans-serif"; x2.fillText(`Soft balaclava follows the face · hard helmet stays rigid · ${s.toFixed(2)} s`, 14, VH - 12);
        await fetch("/upload/coverings.raw", { method: "POST", body: x2.getImageData(0, 0, VW, VH).data });
      }
      await fetch("/upload/coverings.f32", { method: "POST", body: audio });
    }
    (window as any).__result = { ok: fails.length === 0, ...out };
  } catch (e) {
    (window as any).__result = { ok: false, error: String((e as Error)?.stack ?? e), ...out };
  }
})();
