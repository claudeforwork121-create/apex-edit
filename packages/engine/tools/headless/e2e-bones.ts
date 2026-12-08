// Bone posing through the real 3D viewport on a CC0 rig (RobotExpressive).
// Checks: joints are pickable, the gizmo lands on the selected bone, and a gizmo
// rotation comes back as the pose override that reproduces the same bone rotation.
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
    const m = await loadModelFile("/x/RobotExpressive.glb");
    const info = modelInfo("glb", m);
    const asset: any = { id: "r", kind: "model3d", name: "RobotExpressive.glb", path: "/x/RobotExpressive.glb", sizeBytes: 1, duration: 0, importedAt: "", model: info };
    const bone = (info.bones!.find((b) => /^LowerArmR$/i.test(b.name)) ?? info.bones!.find((b) => /ArmR|Arm\.R|Arm_R/i.test(b.name)))?.name ?? info.bones![10]!.name;
    out.bone = bone;
    const obj: any = { id: "bot", name: "Bot", kind: "model", mediaId: "r", transform: { position: z([0, 0, 0]), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) }, visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {} };
    let project: any = { formatVersion: 1, id: "p", name: "p", createdAt: "", modifiedAt: "", bins: [], media: [asset], activeSequenceId: "s",
      scenes: [{ id: "sc", name: "S", objects: [obj], duration: F, unitScale: 1, environment: { background: { type: "color", color: [0.1, 0.1, 0.1, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: false, shadowOnly: true, height: 0 } },
        render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "fxaa" } }],
      sequences: [{ id: "s", name: "s", settings: { width: 1280, height: 720, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] }, markers: [], audioTracks: [], videoTracks: [] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    engine.setProject(project);
    const cv = document.createElement("canvas"); cv.width = 800; cv.height = 600; cv.style.width = "800px"; cv.style.height = "600px"; document.body.appendChild(cv);
    const vp: any = await engine.createSceneViewport(cv, "sc");
    vp.resize(800, 600, 1);
    for (let k = 0; k < 100 && !vp.graph.boneNode("bot", bone); k++) await new Promise((r) => setTimeout(r, 100)); // wait for the model to load
    vp.frameObjects(["bot"]);
    vp.setGizmo("rotate", "local"); // the translate gizmo on a bone is the pull/push (IK) handle; this checks rotation
    vp.setBoneSelection("bot", bone);
    const events: any[] = [];
    vp.onTransform((e: any) => events.push(e));
    const gizmo = vp.gizmo;
    out.gizmoOnBone = gizmo.object?.name === bone;
    out.joints = vp.joints.children.length;
    // Picking: project the bone's joint to the canvas and "click" it.
    const node = vp.graph.boneNode("bot", bone) as THREE.Object3D;
    const cam = vp.activeCamera();
    const p = node.getWorldPosition(new THREE.Vector3()).project(cam);
    const picked = vp.pickJoint((p.x + 1) / 2 * 800, (1 - p.y) / 2 * 600);
    out.pickedJoint = picked?.name;
    // Simulate a gizmo rotation of 30° about the bone's local Z.
    const before = node.quaternion.clone();
    gizmo.dispatchEvent({ type: "dragging-changed", value: true });
    node.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 6));
    gizmo.dispatchEvent({ type: "objectChange" });
    gizmo.dispatchEvent({ type: "dragging-changed", value: false });
    const fin = events.find((e) => e.final);
    out.event = fin && { bone: fin.bone, rotation: fin.rotation.map((v: number) => Math.round(v * 100) / 100) };
    // Write it into the project as the UI would, then check the engine reproduces the dragged rotation.
    const after = node.quaternion.clone();
    obj.poses[bone] = { position: z([0, 0, 0]), rotation: z(fin.rotation), scale: z([1, 1, 1]) };
    project = { ...project, scenes: [{ ...project.scenes[0], objects: [obj] }] };
    engine.setProject(project);
    vp.projectChanged?.(project);
    vp.setTime(0);
    const again = vp.graph.boneNode("bot", bone).quaternion;
    out.reproduceErrorDeg = Math.round(THREE.MathUtils.radToDeg(again.angleTo(after)) * 1000) / 1000;
    out.movedDeg = Math.round(THREE.MathUtils.radToDeg(before.angleTo(after)) * 100) / 100;
    const fails: string[] = [];
    if (!out.gizmoOnBone) fails.push("gizmo not on bone");
    if (out.pickedJoint !== bone) fails.push("joint pick");
    if (!fin || fin.bone !== bone) fails.push("no bone transform event");
    if ((out.reproduceErrorDeg as number) > 0.05) fails.push("pose override does not reproduce the drag");
    out.fails = fails; out.ok = !fails.length;
  } catch (e) { out.error = String((e as Error)?.stack ?? e); }
  (window as any).__result = out;
})();
