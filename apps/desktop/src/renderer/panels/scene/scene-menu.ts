/**
 * Right-click (two-finger click) menu in the 3D view: on a joint, on a model, or on empty space.
 * Rotation axis choice drives the wheel/trackpad and the arrow keys.
 */
import type { ModelObject, SceneViewport } from "@apex/contract";
import { evaluate, frameDuration } from "@apex/contract";
import type { MenuItem } from "../../ui/common";
import { useEditor, activeSequence, editingScene } from "../../state/store";
import { capturePose, canonicalBone, jointPinned, mirrorName, mirrorRotation, poseOf, setBoneRotation, setJointPinned, usePosing } from "../../model/posing";
import { snapSelectionToGround } from "./ground-snap";

export type RotAxis = "view" | "x" | "y" | "z" | "twist";
export const AXIS_LABEL: Record<RotAxis, string> = { view: "Facing me", x: "X axis", y: "Y axis", z: "Z axis", twist: "Twist (along the bone)" };

/** Shared with the arrow keys and the viewport. */
export const rotateState = { axis: "view" as RotAxis, jointDrag: "limb" as "limb" | "joint" };

const toast = (kind: "info" | "success" | "error", msg: string, detail?: string) => useEditor.getState().toast(kind, msg, detail);

export function setRotAxis(vp: SceneViewport | null, a: RotAxis): void {
  rotateState.axis = a; vp?.setRotateAxis?.(a);
  toast("info", `Rotating around: ${AXIS_LABEL[a]}`, "Scroll / two-finger swipe over it, or ← → (Shift = faster, X / Y / Z to switch)");
}

function bonesOf(o: ModelObject): { name: string; parent?: string }[] {
  const asset = useEditor.getState().project.media.find((m) => m.id === o.mediaId);
  return (asset?.model?.bones ?? []) as { name: string; parent?: string }[];
}

export function sceneMenu(vp: SceneViewport | null, e: { objectId: string | null; bone: string | null }): MenuItem[] {
  const st = useEditor.getState(); const scene = editingScene(st); if (!scene) return [];
  const obj = e.objectId ? scene.objects.find((o) => o.id === e.objectId) : undefined;
  const t = st.sceneTime; const tol = frameDuration(activeSequence(st).settings.fps) / 2; const autoKey = st.autoKey;
  const apply = (label: string, fn: (o: ModelObject) => void) => st.apply(label, (d) => { const o = d.scenes.find((s) => s.id === scene.id)?.objects.find((x) => x.id === obj!.id); if (o?.kind === "model") fn(o); });
  const axisItems: MenuItem[] = (["x", "y", "z", ...(e.bone ? ["twist"] : []), "view"] as RotAxis[]).map((a) => ({ label: `${rotateState.axis === a ? "● " : "   "}Rotate around ${AXIS_LABEL[a]}`, onClick: () => setRotAxis(vp, a) }));

  if (obj?.kind === "model" && e.bone) {
    const bone = e.bone; const posing = usePosing.getState(); const all = bonesOf(obj); const names = all.map((b) => b.name);
    // Select it first, so scroll and arrows act on it.
    if (posing.objectId !== obj.id || posing.bone !== bone) posing.set({ objectId: obj.id, bone });
    const parent = all.find((b) => b.name === bone)?.parent; const kids = all.filter((b) => b.parent === bone && !(obj.deletedBones ?? []).includes(b.name));
    const other = mirrorName(bone, names);
    const limb = (() => { const out = [bone]; let k = kids[0]?.name; while (k) { out.push(k); k = all.find((b) => b.parent === k)?.name; } return out; })();
    const pinned = jointPinned(posing, obj.id, bone);
    return [
      { label: canonicalBone(bone), disabled: true },
      ...axisItems,
      { separator: true },
      { label: `${rotateState.jointDrag === "limb" ? "● " : "   "}Drag moves the whole limb`, onClick: () => { rotateState.jointDrag = "limb"; vp?.setJointDrag?.("limb"); } },
      { label: `${rotateState.jointDrag === "joint" ? "● " : "   "}Drag moves this joint only`, onClick: () => { rotateState.jointDrag = "joint"; vp?.setJointDrag?.("joint"); } },
      { label: pinned ? "Unpin joint" : "Pin joint", shortcut: "P", onClick: () => setJointPinned(obj.id, bone, !pinned) },
      { separator: true },
      { label: "Reset joint", onClick: () => apply(`Reset ${bone}`, (o) => { delete o.poses[bone]; }) },
      { label: "Reset whole limb", onClick: () => apply("Reset limb", (o) => { for (const b of limb) delete o.poses[b]; }) },
      { label: other ? `Mirror to ${canonicalBone(other)}` : "Mirror to the other side", disabled: !other, onClick: () => apply(`Mirror to ${other}`, (o) => { const r = evaluate(poseOf(o, bone).rotation, t); setBoneRotation(o, other!, t, mirrorRotation(r as [number, number, number]), autoKey, tol); }) },
      { label: "Key this joint", onClick: () => apply(`Key ${bone}`, (o) => { const r = evaluate(poseOf(o, bone).rotation, t); setBoneRotation(o, bone, t, r as [number, number, number], true, tol); }) },
      { separator: true },
      { label: parent ? `Select parent (${canonicalBone(parent)})` : "Select parent", disabled: !parent, onClick: () => parent && posing.set({ objectId: obj.id, bone: parent }) },
      { label: kids[0] ? `Select child (${canonicalBone(kids[0].name)})` : "Select child", disabled: !kids[0], onClick: () => kids[0] && posing.set({ objectId: obj.id, bone: kids[0].name }) },
      { separator: true },
      { label: "Copy pose", onClick: () => { posing.set({ clipboard: capturePose(obj, t) }); toast("success", "Pose copied"); } },
      { label: "Paste pose", disabled: !posing.clipboard, onClick: () => apply("Paste pose", (o) => { for (const [b, r] of Object.entries(usePosing.getState().clipboard ?? {})) if (names.includes(b)) setBoneRotation(o, b, t, r, true, tol); }) },
      { separator: true },
      { label: "Delete joint", onClick: () => deleteJoints(obj.id, [bone]) },
      { label: "Delete all helper joints", onClick: () => deleteHelperJoints(vp, obj.id) },
    ];
  }
  if (obj) {
    if (!st.selectedObjects.includes(obj.id)) useEditor.setState({ selectedObjects: [obj.id] });
    return [
      { label: obj.name, disabled: true },
      ...axisItems.filter((i) => !String(i.label).includes("Twist")),
      { separator: true },
      { label: "Put on the ground", shortcut: "End", onClick: () => snapSelectionToGround() },
      ...(obj.kind === "model" && bonesOf(obj).length ? [{ label: "Pose bones", onClick: () => usePosing.getState().set({ objectId: obj.id, bone: null }) }] : []),
    ];
  }
  return [
    { label: "Deselect", shortcut: "Esc", onClick: () => { useEditor.setState({ selectedObjects: [] }); usePosing.getState().set({ bone: null }); } },
  ];
}

/** Delete joints: their mesh follows the parent, poses and pins on them go away (one undo step). */
export function deleteJoints(objectId: string, bones: string[]): void {
  const st = useEditor.getState(); const scene = editingScene(st); if (!scene || !bones.length) return;
  st.apply(bones.length === 1 ? `Delete joint ${canonicalBone(bones[0]!)}` : `Delete ${bones.length} joints`, (d) => {
    const o = d.scenes.find((s) => s.id === scene.id)?.objects.find((x) => x.id === objectId); if (o?.kind !== "model") return;
    o.deletedBones = [...new Set([...(o.deletedBones ?? []), ...bones])];
    for (const b of bones) delete o.poses[b];
  });
  const p = usePosing.getState(); if (p.bone && bones.includes(p.bone)) p.set({ bone: null });
  toast("success", bones.length === 1 ? "Joint deleted" : `${bones.length} joints deleted`, "Undo with Ctrl/Cmd+Z");
}

export function deleteHelperJoints(vp: SceneViewport | null, objectId: string): void {
  const helpers = vp?.helperBones?.(objectId) ?? [];
  if (!helpers.length) { toast("info", "No helper joints", "Every joint on this model moves part of the mesh"); return; }
  deleteJoints(objectId, helpers);
}
