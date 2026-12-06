import * as THREE from "three";
import { loadModelFile } from "../../src/scene/scene-module";
const out: Record<string, unknown> = {};
const TEX = ["Legs_Roughness.png","Chest_Metallic.png","Arms_Base_color.png","Helmet_Base_color.png","Chest_Normal_OpenGL.png","internal_ground_ao_texture.jpeg","Legs_Metallic.png","Arms_Normal_OpenGL.png","Chest_Roughness.png","Chest_Base_color.png","Helmet_Roughness.png","Arms_Roughness.png","Legs_Base_color.png","Helmet_Metallic.png","Arms_Metallic.png","Legs_Normal_OpenGL.png","Helmet_Normal_OpenGL.png"].map((n) => "/x/textures/" + n);
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = { invoke: async (ch: string) => { if (ch === "apex-engine:find-textures") return TEX; throw new Error(ch); }, send() {}, onEvent: () => () => undefined };
let __last = performance.now(); (window as any).__maxGap = 0; const tick = () => { const n = performance.now(); (window as any).__maxGap = Math.max((window as any).__maxGap, Math.round(n - __last)); __last = n; setTimeout(tick, 16); }; tick();
(async () => {
  try {
    const t0 = performance.now();
    const m = await loadModelFile("/x/source/Atlasted MK IV.fbx");
    out.loadMs = Math.round(performance.now() - t0); out.mainThreadBusy = (window as any).__maxGap;
    const mats: Record<string, string> = {};
    m.root.traverse((o: any) => { if (o.isMesh) for (const x of [o.material].flat()) mats[x.name] = `${x.type} map=${x.map?.image?.width ?? "-"} nrm=${x.normalMap?.image?.width ?? "-"}${x.normalMap?.type === THREE.HalfFloatType ? "(16-bit)" : ""} met=${x.metalnessMap?.image?.width ?? "-"} rgh=${x.roughnessMap?.image?.width ?? "-"}`; });
    out.mats = mats;
    const c = document.getElementById("c") as HTMLCanvasElement;
    const r = new THREE.WebGLRenderer({ canvas: c, preserveDrawingBuffer: true });
    r.setSize(800, 900, false);
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x101010);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x333333, 2)); const d = new THREE.DirectionalLight(0xffffff, 3); d.position.set(1, 2, 3); scene.add(d);
    scene.add(m.root);
    const box = new THREE.Box3().setFromObject(m.root); const ctr = box.getCenter(new THREE.Vector3()); const size = box.getSize(new THREE.Vector3());
    const cam = new THREE.PerspectiveCamera(35, 800 / 900, 0.1, 10000); cam.position.set(ctr.x, ctr.y, ctr.z + size.y * 1.7); cam.lookAt(ctr);
    r.render(scene, cam);
    out.png = c.toDataURL("image/png");
    const g = r.getContext(); const px = new Uint8Array(4); g.readPixels(400, 575, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px); out.centerPx = [...px];
  } catch (e) { out.error = String(e); }
  (window as any).__result = out;
})();
