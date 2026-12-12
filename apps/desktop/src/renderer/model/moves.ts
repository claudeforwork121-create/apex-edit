/**
 * My moves: save a character's animation as a reusable move (stored on the Apex mannequin skeleton)
 * and apply it to any character. Engine account owns this file; see docs/MOCAP-INTERFACE.md.
 */
import type { Flicks, ModelObject, Move } from "@apex/contract";
import type { BoneInfo } from "./body-motion";

export interface MoveOptions { speed?: number; exaggeration?: number; repeat?: number; inPlace?: boolean }

/** Turn a time range of a character's keys into a move. Doesn't change the character. */
export function captureMove(o: ModelObject, bones: BoneInfo[], range: [Flicks, Flicks], name: string): Move | { error: string } {
  void o; void bones; void range; void name;
  return { error: "Saving moves arrives with stage 0." };
}

/** Key a move onto a character at time t. Returns keys written. Call inside one undo step. */
export function applyMove(move: Move, o: ModelObject, bones: BoneInfo[], t: Flicks, opts: MoveOptions = {}): number | { error: string } {
  void move; void o; void bones; void t; void opts;
  return { error: "Applying moves arrives with stage 0." };
}

/** Seconds a move lasts with these options. */
export function moveSeconds(move: Move, opts: MoveOptions = {}): number {
  return (move.duration / 705_600_000) * Math.max(1, Math.round(opts.repeat ?? 1)) / Math.max(0.1, opts.speed ?? 1);
}
