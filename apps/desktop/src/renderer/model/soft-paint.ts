/** Property brush state (painting soft-body stiffness, jiggle or memory onto a model). */
import { create } from "zustand";
import type { SoftPaintChannel } from "@apex/contract";

export type BrushMode = "paint" | "smooth" | "fill" | "erase";
interface PaintState {
  /** Model being painted (null = brush off). */
  objectId: string | null;
  channel: SoftPaintChannel;
  /** 0..1 value laid down. */
  value: number;
  /** Brush radius in scene units. */
  radius: number;
  /** 0..1 how much one dab moves toward the value. */
  strength: number;
  mode: BrushMode;
  /** Model the throw tool is on (null = off). */
  throwId: string | null;
  set: (p: Partial<PaintState>) => void;
}
export const usePaintBrush = create<PaintState>()((set) => ({ objectId: null, channel: "stiffness", value: 1, radius: 0.05, strength: 0.5, mode: "paint", throwId: null, set: (p) => set(p) }));

export const CHANNEL_HELP: Record<SoftPaintChannel, string> = {
  stiffness: "Stiffness: red = firm (crust, skull, bone), blue = floppy (cheese, cheeks, belly)",
  jiggle: "Jiggle: red = wobbles a lot (belly, chest, jelly), blue = settles at once",
  memory: "Memory: red = keeps dents (clay, dough), blue = springs back (flesh, rubber)",
};
