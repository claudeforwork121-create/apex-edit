// Model formats beyond glTF/FBX: USD (.usdz package and .usda text; box.usda is written by hand, see below), MagicaVoxel VOX and STEP (through OpenCascade).
// Samples (CC0/MIT test assets), linked into www/media:
//   curl -L -o /tmp/fmt/saeukkang.usdz https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/usdz/saeukkang.usdz
//   curl -L -o /tmp/fmt/monu10.vox    https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/vox/monu10.vox
//   curl -L -o /tmp/fmt/menger.vox    https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/vox/menger.vox
//   curl -L -o /tmp/fmt/cube.stp      https://raw.githubusercontent.com/kovacsv/occt-import-js/main/test/testfiles/simple-basic-cube/cube.stp
//   curl -L -o /tmp/fmt/as1_pe_203.stp https://raw.githubusercontent.com/kovacsv/occt-import-js/main/test/testfiles/cax-if/as1_pe_203.stp
//   box.usda: a 1 m cube with a displayColor, any minimal USDA mesh works
//   ln -sf /tmp/fmt/* www/media/
// Loads each through the app's loader, reports triangles/parts/bounds, renders a contact sheet to www/uploads/formats-sheet.png.
import * as THREE from "three";
import "../../src/index"; // registers the OpenCascade wasm URL
import { loadModelFile } from "../../src/scene/scene-module";
import { modelInfo } from "../../src/scene/model-loader";

(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = { invoke: async (ch: string) => { if (ch === "apex-engine:find-textures") return []; throw new Error(`no ${ch}`); }, send() {}, onEvent: () => () => undefined };
const FILES: [string, "usdz" | "vox" | "step"][] = [["saeukkang.usdz", "usdz"], ["box.usda", "usdz"], ["monu10.vox", "vox"], ["menger.vox", "vox"], ["cube.stp", "step"], ["as1_pe_203.stp", "step"]];
const out: Record<string, unknown> = {};
(async () => {
  const fails: string[] = [];
  const W = 360, H = 300;
  const sheet = new OffscreenCanvas(W * FILES.length, H), sg = sheet.getContext("2d")!;
  const canvas = document.getElementById("c") as HTMLCanvasElement; canvas.width = W; canvas.height = H;
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  r.setSize(W, H, false); r.outputColorSpace = THREE.SRGBColorSpace;
  for (const [i, [name, fmt]] of FILES.entries()) {
    const res: Record<string, unknown> = {};
    try {
      const t0 = performance.now();
      const m = await loadModelFile(`/x/${name}`);
      res.ms = Math.round(performance.now() - t0);
      const info = modelInfo(fmt, m);
      res.tris = info.triangleCount; res.parts = m.parts?.length ?? 0;
      let meshes = 0, textured = 0, colours = new Set<string>();
      m.root.traverse((o: any) => { if (o.isMesh) { meshes++; for (const x of [o.material].flat()) { if (x.map) textured++; if (x.color) colours.add(x.color.getHexString()); if (o.geometry.attributes.color) colours.add("vertex"); } } });
      res.meshes = meshes; res.textured = textured; res.colours = colours.size;
      const box = new THREE.Box3().setFromObject(m.root), size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
      res.size = size.toArray().map((v) => Math.round(v * 1000) / 1000);
      if (!(info.triangleCount > 0)) fails.push(`${name}: no triangles`);
      if (!Number.isFinite(size.length()) || size.length() === 0) fails.push(`${name}: empty bounds`);
      const scene = new THREE.Scene(); scene.background = new THREE.Color(0x1a1c20);
      scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 1.6));
      const d = new THREE.DirectionalLight(0xffffff, 2.5); d.position.set(1, 2, 3); scene.add(d);
      scene.add(m.root);
      const cam = new THREE.PerspectiveCamera(35, W / H, size.length() / 1000, size.length() * 20);
      const dist = size.length() * 1.25;
      cam.position.copy(c).add(new THREE.Vector3(dist * 0.6, dist * 0.45, dist * 0.75)); cam.lookAt(c);
      r.render(scene, cam);
      sg.drawImage(canvas, i * W, 0);
      // Something must be drawn: count pixels that differ from the background.
      const px = sg.getImageData(i * W, 0, W, H).data; let lit = 0;
      for (let q = 0; q < px.length; q += 4) if (Math.abs(px[q]! - 0x1a) + Math.abs(px[q + 1]! - 0x1c) + Math.abs(px[q + 2]! - 0x20) > 24) lit++;
      res.coverage = Math.round(lit / (W * H) * 100);
      if (lit < W * H * 0.02) fails.push(`${name}: nothing visible`);
    } catch (e) { res.error = String((e as Error)?.message ?? e); fails.push(`${name}: ${res.error}`); }
    sg.fillStyle = "#fff"; sg.font = "16px sans-serif"; sg.fillText(name, i * W + 8, 20);
    out[name] = res;
  }
  await fetch("/upload/formats-sheet.png", { method: "POST", body: await sheet.convertToBlob({ type: "image/png" }) });
  (window as any).__result = { ok: fails.length === 0, fails, ...out };
})();
