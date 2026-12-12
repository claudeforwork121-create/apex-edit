/**
 * Test helpers for the scripted full-app run (smoke test): a synthetic "person waving" pose track,
 * written into the tracker's cache so Capture from video can run without the tracking engine.
 * Loaded on demand from window.__apex.kit(); nothing here runs in normal use.
 */
import { mannequinLandmarks, mocapRig, projectLandmarks, quatFromAxisAngle, type PoseTrack, type Quat } from "@apex/contract";

/** A filmed person waving, `seconds` long at `fps` (perfect tracker points). */
export function waveTrack(seconds: number, fps: number): PoseTrack {
  const rig = mocapRig(1.8); const hy = rig.P.get("Hips")![1];
  const cam = { eye: [0.5, 1.1, 4] as [number, number, number], target: [0, 1, 0] as [number, number, number], fov: 70, width: 1280, height: 720 };
  const n = Math.max(2, Math.round(seconds * fps));
  return { version: 1, fps, width: 1280, height: 720, start: 0, model: "heavy", frames: Array.from({ length: n }, (_v, t) => {
    const rot: Record<string, Quat> = { LeftArm: quatFromAxisAngle([0, 0, 1], -1.3), RightArm: quatFromAxisAngle([0, 0, 1], 0.3 + 0.4 * Math.sin((t / fps) * 6)) };
    return { t: t / fps, poses: [projectLandmarks(mannequinLandmarks(rig, { rot, hips: [0, hy, 0] }), cam)] };
  }) };
}

/** Put a wave track in the tracker's cache for this video, keyed the way the tracker looks it up. */
export async function seedCaptureTrack(mediaId: string, seconds: number, fps: number): Promise<string> {
  const key = `${mediaId}|${(0).toFixed(3)}|${seconds.toFixed(3)}|${fps}|heavy`;
  const track = waveTrack(seconds, fps);
  const db = await new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open("apex-mocap-tracks", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("tracks");
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  await new Promise<void>((res, rej) => { const tx = db.transaction("tracks", "readwrite"); tx.objectStore("tracks").put(track, key); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
  db.close();
  return key;
}
