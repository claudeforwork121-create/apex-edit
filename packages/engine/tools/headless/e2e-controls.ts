// The new direct controls through real pointer and wheel events: click then drag, wheel rotates
// the selection, trackpad orbits, mouse wheel and pinch zoom, joint drag, right-click, delete joint.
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
    const asset = (id: string, name: string, m: any) => ({ id, kind: "model3d", name, path: `/x/${name}`, sizeBytes: 1, duration: 0, importedAt: "", model: modelInfo("glb" as any, m) });
    const tr = (p: number[]) => ({ position: z(p), rotation: z([0, 0, 0]), scale: z([1, 1, 1]) });
    const mk = (id: string, media: string, p: number[]) => ({ id, name: id, kind: "model", mediaId: media, transform: tr(p), visible: z(true), locked: false, materials: [], castShadow: true, receiveShadow: true, poses: {} });
    const project: any = { formatVersion: 1, id: "p", name: "p", createdAt: "", modifiedAt: "", bins: [], media: [asset("x", "Xbot.glb", xb), asset("t", "table.glb", tb)], activeSequenceId: "s",
      scenes: [{ id: "sc", name: "S", objects: [mk("bot", "x", [0, 0, 0]), mk("table", "t", [1.6, 0, 0])], duration: F, unitScale: 1, environment: { background: { type: "color", color: [0.1, 0.1, 0.1, 1] }, ambient: z([1, 1, 1, 1]), groundPlane: { enabled: true, shadowOnly: true, height: 0 } },
        render: { toneMapping: "aces", exposure: z(0), shadows: "off", ambientOcclusion: false, bloom: { enabled: false, strength: 0, threshold: 1 }, antialias: "fxaa" } }],
      sequences: [{ id: "s", name: "s", settings: { width: 1280, height: 720, fps: { num: 30, den: 1 }, sampleRate: 48000, audioChannels: 2, colorSpace: "rec709", background: [0, 0, 0, 1] }, markers: [], audioTracks: [], videoTracks: [] }] };
    const engine: any = createEngine();
    await engine.init({ programCanvas: document.getElementById("c") });
    engine.setProject(project);
    const W = 800, H = 600;
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H; cv.style.cssText = `position:fixed;left:0;top:0;width:${W}px;height:${H}px`; document.body.appendChild(cv);
    const vp: any = await engine.createSceneViewport(cv, "sc");
    vp.resize(W, H, 1);
    for (let k = 0; k < 100 && !vp.graph.boneNode("bot", "mixamorigLeftHand"); k++) await new Promise((r) => setTimeout(r, 100));
    vp.frameObjects(["bot", "table"]);
    const fails: string[] = [];
    let selected: string[] = []; vp.onSelect((ids: string[]) => { selected = ids; vp.setSelection(ids); });
    const transforms: any[] = []; vp.onTransform((e: any) => transforms.push(e));
    const menus: any[] = []; vp.onContextMenu((e: any) => menus.push(e));
    const cam = vp.activeCamera();
    const scr = (p: THREE.Vector3) => { const q = p.clone().project(cam); return { x: (q.x + 1) / 2 * W, y: (1 - q.y) / 2 * H }; };
    const pe = (type: string, p: { x: number; y: number }, extra: any = {}) => (type === "pointerup" ? window : cv).dispatchEvent(new PointerEvent(type, { clientX: p.x, clientY: p.y, button: extra.button ?? 0, buttons: type === "pointerup" ? 0 : 1, bubbles: true, pointerId: 1, shiftKey: !!extra.shift }));
    const click = (p: { x: number; y: number }) => { pe("pointerdown", p); cv.dispatchEvent(new PointerEvent("pointerup", { clientX: p.x, clientY: p.y, button: 0, bubbles: true, pointerId: 1 })); window.dispatchEvent(new PointerEvent("pointerup", { clientX: p.x, clientY: p.y, button: 0, pointerId: 1 })); };
    const drag = (a: { x: number; y: number }, b: { x: number; y: number }, extra: any = {}) => { pe("pointerdown", a, extra); for (let k = 1; k <= 8; k++) pe("pointermove", { x: a.x + (b.x - a.x) * k / 8, y: a.y + (b.y - a.y) * k / 8 }, extra); pe("pointerup", b, extra); };
    const wheel = (p: { x: number; y: number }, dx: number, dy: number, extra: any = {}) => cv.dispatchEvent(new WheelEvent("wheel", { clientX: p.x, clientY: p.y, deltaX: dx, deltaY: dy, deltaMode: 0, ctrlKey: !!extra.ctrl, shiftKey: !!extra.shift, bubbles: true, cancelable: true }));
    const tNode = vp.graph.objectNode("table") as THREE.Object3D; const bNode = vp.graph.objectNode("bot") as THREE.Object3D;
    const tableTop = scr(new THREE.Vector3(1.6, 0.74, 0));
    // 1. Dragging something not selected does nothing.
    const t0 = tNode.position.clone(); drag(tableTop, { x: tableTop.x + 80, y: tableTop.y });
    out.dragUnselectedMoved = tNode.position.distanceTo(t0) > 1e-4; if (out.dragUnselectedMoved) fails.push("an unselected model moved on drag");
    // 2. Click selects; then drag moves it along the floor.
    click(tableTop); out.selectedAfterClick = selected;
    if (selected[0] !== "table") fails.push("click didn't select the table");
    drag(tableTop, { x: tableTop.x + 80, y: tableTop.y - 10 });
    out.tableMoved = +tNode.position.distanceTo(t0).toFixed(3); out.tableY = +tNode.position.y.toFixed(4);
    if ((out.tableMoved as number) < 0.05) fails.push("selected table didn't move on drag"); if (Math.abs(tNode.position.y) > 1e-4) fails.push("table left the floor");
    const camPos0 = cam.position.clone();
    out.cameraMovedByDrag = cam.position.distanceTo(camPos0) > 1e-6;
    // 3. Wheel over the selected table rotates it.
    const q0 = tNode.quaternion.clone(); const top2 = scr(new THREE.Vector3(tNode.position.x, 0.74, tNode.position.z));
    for (let k = 0; k < 3; k++) wheel(top2, 0, 100);
    out.tableTurnDeg = +(q0.angleTo(tNode.quaternion) * 180 / Math.PI).toFixed(1); if ((out.tableTurnDeg as number) < 10) fails.push("wheel over the selection didn't rotate it");
    // 4. Trackpad swipe on empty space orbits; Ctrl+wheel (pinch) zooms; mouse wheel on empty space zooms.
    const empty = { x: 20, y: 20 }; const p1 = cam.position.clone(); wheel(empty, 30.5, 12.25);
    out.orbited = +cam.position.distanceTo(p1).toFixed(3); if ((out.orbited as number) < 0.01) fails.push("trackpad swipe didn't orbit");
    const tgt = vp.orbit.target.clone(); const d0 = cam.position.distanceTo(tgt); wheel(empty, 0, -40, { ctrl: true });
    out.pinchZoom = +(cam.position.distanceTo(tgt) / d0).toFixed(3); if ((out.pinchZoom as number) > 0.95) fails.push("pinch didn't zoom in");
    vp.setSelection([]); selected = []; const d1 = cam.position.distanceTo(tgt); wheel(empty, 0, 100);
    out.mouseZoom = +(cam.position.distanceTo(tgt) / d1).toFixed(3); if ((out.mouseZoom as number) <= 1.01) fails.push("mouse wheel didn't zoom out");
    vp.frameObjects(["bot", "table"]);
    // 5. Bones: select a hand, drag it (pull), arrow-key rotate, right-click menu.
    vp.setBoneSelection("bot", "mixamorigLeftHand");
    const hand = vp.graph.boneNode("bot", "mixamorigLeftHand") as THREE.Object3D; const hp = scr(hand.getWorldPosition(new THREE.Vector3()));
    const n0 = transforms.length; drag(hp, { x: hp.x, y: hp.y + 90 });
    const pulls = transforms.slice(n0).filter((e) => e.bones?.length); out.pullEvents = pulls.length; out.pullFinal = !!pulls.at(-1)?.final;
    if (!pulls.length || !pulls.at(-1).final) fails.push("dragging the selected joint didn't pull it");
    const n1 = transforms.length; vp.rotateSelection("current", 5); await new Promise((r) => setTimeout(r, 450));
    const rot = transforms.slice(n1); out.arrowEvents = rot.length; out.arrowFinal = !!rot.at(-1)?.final; out.arrowBone = rot.at(-1)?.bone;
    if (!rot.at(-1)?.final || rot.at(-1)?.bone !== "mixamorigLeftHand") fails.push("arrow-key rotation didn't rotate the joint");
    const hp2 = scr(hand.getWorldPosition(new THREE.Vector3()));
    cv.dispatchEvent(new MouseEvent("contextmenu", { clientX: hp2.x, clientY: hp2.y, button: 2, bubbles: true, cancelable: true }));
    out.menu = menus.at(-1); if (menus.at(-1)?.bone !== "mixamorigLeftHand") fails.push("right-click didn't report the joint");
    // CAD-style right button: click (Mac order: down, menu, up; Windows: down, up, menu) opens the menu; a drag orbits instead.
    const rb = (type: string, p: { x: number; y: number }) => (type === "pointerup" ? window : cv).dispatchEvent(new PointerEvent(type, { clientX: p.x, clientY: p.y, button: 2, buttons: type === "pointerup" ? 0 : 2, bubbles: true, pointerId: 1, pointerType: "mouse" }));
    const cm = (p: { x: number; y: number }) => cv.dispatchEvent(new MouseEvent("contextmenu", { clientX: p.x, clientY: p.y, button: 2, bubbles: true, cancelable: true }));
    let m0 = menus.length; rb("pointerdown", hp2); cm(hp2); rb("pointerup", hp2); out.macClickMenu = menus.length - m0;
    m0 = menus.length; rb("pointerdown", hp2); rb("pointerup", hp2); cm(hp2); out.winClickMenu = menus.length - m0;
    m0 = menus.length; const camR = cam.position.clone(); const from = { x: hp2.x - 150, y: hp2.y };
    rb("pointerdown", from); cm(from); for (let k = 1; k <= 8; k++) rb("pointermove", { x: from.x + k * 12, y: from.y + k * 3 }); rb("pointerup", { x: from.x + 96, y: from.y + 24 });
    out.rightDragMenu = menus.length - m0; out.rightDragOrbits = cam.position.distanceTo(camR) > 1e-4;
    if (out.macClickMenu !== 1 || out.winClickMenu !== 1) fails.push("right click didn't open the menu once");
    if (out.rightDragMenu !== 0) fails.push("right-drag opened the menu");
    if (!out.rightDragOrbits) fails.push("right-drag didn't orbit the view");
    // 6. Delete joint: the hand's joint disappears; its mesh now follows the forearm.
    const jointsBefore = vp.joints.children.length;
    const o = project.scenes[0].objects[0]; const p2 = { ...project, scenes: [{ ...project.scenes[0], objects: [{ ...o, deletedBones: ["mixamorigLeftHand"] }, project.scenes[0].objects[1]] }] };
    engine.setProject(p2); vp.projectChanged?.(p2); vp.setTime(1); vp.setTime(0);
    for (let k = 0; k < 50 && !vp.graph.boneNode("bot", "mixamorigLeftHand")?.userData?.apexDeleted; k++) await new Promise((r) => setTimeout(r, 100));
    vp.setBoneSelection("bot", null);
    out.jointsBefore = jointsBefore; out.jointsAfter = vp.joints.children.length; out.handDeleted = !!vp.graph.boneNode("bot", "mixamorigLeftHand")?.userData?.apexDeleted;
    if (!out.handDeleted || (out.jointsAfter as number) >= jointsBefore) fails.push("delete joint didn't remove the joint");
    out.helperBones = vp.helperBones("bot").length;
    // Hovering a bone in the list highlights it in the view; leaving clears it.
    vp.highlightBone("bot", "mixamorigLeftForeArm"); out.hoverParts = vp.hoverGroup.children.length;
    vp.draw(); const shot = (vp.canvas as HTMLCanvasElement).toDataURL("image/png"); await fetch("/upload/hover-bone.png", { method: "POST", body: await (await fetch(shot)).blob() });
    vp.highlightBone(null, null); out.hoverAfter = vp.hoverGroup.children.length;
    if (!(out.hoverParts as number >= 3) || out.hoverAfter !== 0) fails.push("bone hover highlight didn't show or clear");
    out.fails = fails; out.ok = !fails.length;
  } catch (e) { out.ok = false; out.error = String((e as Error)?.stack ?? e); }
  (window as any).__result = out;
})();
