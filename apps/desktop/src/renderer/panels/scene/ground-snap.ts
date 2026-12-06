/** Ground snapping and spawn placement for the selected scene objects, through the live viewport. */
import type { ModelObject, SceneObject, Vec3 } from "@apex/contract";
import { evaluate, frameDuration } from "@apex/contract";
import { useEditor, editingScene, activeSequence } from "../../state/store";
import { setAnimatable } from "../../model/edit";
import { snapDelta, snapProbe, spawnToWorld, CAMERA_EYE_HEIGHT, SNAP_STEP_UP, type MapSpawn } from "../../model/maps";
import { activeViewport } from "./viewport-ref";

const descendants = (objects: SceneObject[], id: string): string[] => {
  const out = [id];
  for (let i = 0; i < out.length; i++) for (const o of objects) if (o.parentId === out[i] && !out.includes(o.id)) out.push(o.id);
  return out;
};

/** Selected objects that can move: not maps, not locked, not parented (their position is relative). */
function movable(): { objects: SceneObject[]; skipped: number } {
  const st = useEditor.getState(), sc = editingScene(st);
  if (!sc) return { objects: [], skipped: 0 };
  const sel = sc.objects.filter((o) => st.selectedObjects.includes(o.id) && !(o.kind === "model" && o.isMap));
  const objects = sel.filter((o) => !o.locked && !o.parentId);
  return { objects, skipped: sel.length - objects.length };
}

/** Drop each selected object onto the surface under it (models by their feet, cameras to eye height). Returns how many moved. */
export function snapSelectionToGround(): number {
  const st = useEditor.getState(), sc = editingScene(st), vp = activeViewport.current;
  if (!sc) return 0;
  if (!vp?.surfaceBelow) { st.toast("warning", "Ground snapping needs the 3D viewport"); return 0; }
  const { objects, skipped } = movable();
  if (!objects.length) { st.toast("warning", skipped ? "Locked or parented objects don't snap" : "Select objects to snap to the ground"); return 0; }
  const t = st.sceneTime, us = sc.unitScale;
  const moves: { id: string; dy: number }[] = [];
  let missed = 0;
  for (const o of objects) {
    const pose = vp.getWorldPose(o.id);
    if (!pose) { missed++; continue; }
    const probe = snapProbe(o.kind, pose, us);
    const ignore = descendants(sc.objects, o.id);
    const hit = vp.surfaceBelow(probe.from, { ignore }) ?? vp.surfaceBelow([probe.from[0], probe.from[1] + 2000 / us, probe.from[2]], { ignore });
    const y = hit?.y ?? (sc.environment.groundPlane.enabled ? sc.environment.groundPlane.height : null);
    if (y === null) { missed++; continue; }
    const dy = snapDelta(o.kind, probe.feetY, y, us);
    if (Math.abs(dy) > 1e-6) moves.push({ id: o.id, dy });
  }
  if (moves.length) {
    const tol = frameDuration(activeSequence(st).settings.fps) / 2;
    st.apply(moves.length === 1 ? "Snap to ground" : `Snap ${moves.length} objects to ground`, (d) => {
      const s = d.scenes.find((x) => x.id === sc.id);
      for (const m of moves) {
        const o = s?.objects.find((x) => x.id === m.id);
        if (!o) continue;
        const p = evaluate(o.transform.position, t);
        setAnimatable(o.transform.position, t, [p[0], p[1] + m.dy, p[2]] as Vec3, st.autoKey, tol);
      }
    });
  }
  if (missed) st.toast("warning", `${missed} object${missed > 1 ? "s" : ""} had no ground below`);
  if (skipped) st.toast("info", `${skipped} locked or parented object${skipped > 1 ? "s" : ""} left in place`);
  return moves.length;
}

/**
 * Move the selected objects to a map spawn, facing its direction, standing on the surface there.
 * Several objects line up side by side, 1.2 m apart.
 */
export function moveSelectionToSpawn(map: ModelObject, spawn: MapSpawn): number {
  const st = useEditor.getState(), sc = editingScene(st), vp = activeViewport.current;
  if (!sc) return 0;
  const { objects } = movable();
  if (!objects.length) { st.toast("warning", "Select the characters or cameras to place first"); return 0; }
  const t = st.sceneTime, us = sc.unitScale;
  const w = spawnToWorld(map, spawn, t);
  const yaw = (w.yawDeg * Math.PI) / 180;
  const right: Vec3 = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const placed: { id: string; pos: Vec3 }[] = [];
  objects.forEach((o, i) => {
    const off = (i - (objects.length - 1) / 2) * 1.2 / us;
    const at: Vec3 = [w.position[0] + right[0] * off, w.position[1], w.position[2] + right[2] * off];
    const pose = vp?.getWorldPose(o.id) ?? null;
    // Height of the object's origin above its feet, so models stand on the floor.
    const lift = o.kind === "camera" ? CAMERA_EYE_HEIGHT / us : pose?.bounds && o.kind === "model" ? pose.position[1] - pose.bounds.min[1] : 0;
    const ignore = descendants(sc.objects, o.id);
    const hit = vp?.surfaceBelow?.([at[0], at[1] + SNAP_STEP_UP / us, at[2]], { ignore }) ?? null;
    placed.push({ id: o.id, pos: [at[0], (hit?.y ?? at[1]) + lift, at[2]] });
  });
  const tol = frameDuration(activeSequence(st).settings.fps) / 2;
  st.apply(`Move to ${spawn.name}`, (d) => {
    const s = d.scenes.find((x) => x.id === sc.id);
    for (const p of placed) {
      const o = s?.objects.find((x) => x.id === p.id);
      if (!o) continue;
      setAnimatable(o.transform.position, t, p.pos, st.autoKey, tol);
      const r = evaluate(o.transform.rotation, t);
      // Characters face +Z at yaw 0; cameras look down -Z, so they turn round to look the same way.
      setAnimatable(o.transform.rotation, t, [o.kind === "camera" ? 0 : r[0], w.yawDeg + (o.kind === "camera" ? 180 : 0), o.kind === "camera" ? 0 : r[2]] as Vec3, st.autoKey, tol);
    }
  });
  return placed.length;
}

/** A spawn in the map's own coordinates from an object's current world position (translation, yaw and uniform scale of the map). */
export function spawnFromObject(map: ModelObject, obj: SceneObject, t: number, name: string): MapSpawn | null {
  const vp = activeViewport.current;
  const pose = vp?.getWorldPose(obj.id);
  if (!pose) return null;
  const feet = obj.kind === "model" && pose.bounds ? pose.bounds.min[1] : obj.kind === "camera" ? pose.position[1] - CAMERA_EYE_HEIGHT : pose.position[1];
  const p = evaluate(map.transform.position, t), r = evaluate(map.transform.rotation, t), s = evaluate(map.transform.scale, t)[1] || 1;
  const yaw = (r[1] * Math.PI) / 180;
  const dx = pose.position[0] - p[0], dy = feet - p[1], dz = pose.position[2] - p[2];
  // Inverse yaw, then inverse scale.
  const lx = (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / s, lz = (dx * Math.sin(yaw) + dz * Math.cos(yaw)) / s;
  const objYaw = evaluate(obj.transform.rotation, t)[1] - (obj.kind === "camera" ? 180 : 0);
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return { name, position: [round(lx), round(dy / s), round(lz)], yawDeg: round(((objYaw - r[1]) % 360 + 540) % 360 - 180) };
}
