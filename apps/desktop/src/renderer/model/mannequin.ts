/**
 * The Apex mannequin: an original, fully rigged stand-in figure (Mixamo bone names, fingers,
 * joint limits, jaw and blink shapes) that every posing, capture and retarget tool is tested on.
 * Engine account owns this file; see docs/MOCAP-INTERFACE.md.
 */
import type { Id, Vec3 } from "@apex/contract";

export interface MannequinOptions { height?: number; build?: number; at?: Vec3 }

/** Add a mannequin to a scene (imports its model on first use). Returns the new object's id. */
export async function addMannequin(sceneId: Id, opts: MannequinOptions = {}): Promise<Id | { error: string }> {
  void sceneId; void opts;
  return { error: "The mannequin arrives with stage 0." };
}
