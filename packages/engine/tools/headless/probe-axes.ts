// Probe: how each local axis rotation moves a Mixamo bone (world direction to its child), Xbot.glb.
import * as THREE from "three";
import { loadModelFile } from "../../src/scene/scene-module";
(window as any).apex = { mediaUrl: (p: string) => `/media/${encodeURIComponent(p.split("/").pop()!)}` };
(window as any).apexEngine = { invoke: async () => [], send() {}, onEvent: () => () => undefined };
(async () => {
  try {
    const m = await loadModelFile("/x/Xbot.glb"); const root = m.root; root.updateMatrixWorld(true);
    const B = (n: string) => root.getObjectByName(`mixamorig:${n}`) ?? root.getObjectByName(`mixamorig${n}`)!;
    const out: Record<string, unknown> = {};
    const dir = (b: THREE.Object3D) => { root.updateMatrixWorld(true); const c = b.children.find((x) => (x as THREE.Bone).isBone)!; const a = b.getWorldPosition(new THREE.Vector3()), d = c.getWorldPosition(new THREE.Vector3()); return d.sub(a).normalize().toArray().map((v) => Math.round(v * 100) / 100); };
    for (const n of ["Hips", "Spine", "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftArm", "LeftForeArm", "LeftHand", "RightArm", "RightForeArm", "RightUpLeg", "Head"]) {
      const b = B(n); if (!b) { out[n] = "missing"; continue; }
      const q0 = b.quaternion.clone(); const r: Record<string, unknown> = { rest: dir(b) };
      for (const [ax, e] of [["x", new THREE.Euler(0.5236, 0, 0)], ["y", new THREE.Euler(0, 0.5236, 0)], ["z", new THREE.Euler(0, 0, 0.5236)]] as const) { b.quaternion.copy(q0).multiply(new THREE.Quaternion().setFromEuler(e)); r[`+${ax}30`] = dir(b); b.quaternion.copy(q0); }
      out[n] = r;
    }
    const hips = B("Hips"); out.hipsLocalPos = hips.position.toArray(); out.hipsWorld = hips.getWorldPosition(new THREE.Vector3()).toArray(); out.parentScale = hips.parent!.getWorldScale(new THREE.Vector3()).toArray();
    const box = new THREE.Box3().setFromObject(root); out.height = box.max.y - box.min.y; out.facing = "check head forward";
    (window as any).__result = { ok: true, ...out };
  } catch (e) { (window as any).__result = { ok: false, error: String((e as Error)?.stack ?? e) }; }
})();
