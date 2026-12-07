/** Part Studio UI state (not saved; the documents live in project.parts). */
import { create } from "zustand";
import type { CadBuildResult, CadFeature, CadFaceRef, CadPlane, Vec3 } from "@apex/contract";

export type SketchTool = "select" | "line" | "rect" | "circle" | "arc" | "point" | "dimension";

export interface ModelPick {
  kind: "edge" | "face";
  body: string;
  index: number;
  /** Edge midpoint, or face centre. */
  p: Vec3;
  /** Face normal (faces only). */
  n?: Vec3;
  plane?: CadPlane;
}

export interface CadUiState {
  activePartId: string | null;
  /** Assembly shown instead of a Part Studio (null = Part Studio mode). */
  activeAssemblyId: string | null;
  /** Sketch feature being edited, or null in part mode. */
  sketchId: string | null;
  tool: SketchTool;
  /** Construction mode for new sketch geometry (Q). */
  construction: boolean;
  /** Selected sketch entities (points, curves, constraints). */
  sketchSel: string[];
  /** Selected model faces/edges (part mode, and inside feature dialogs). */
  modelSel: ModelPick[];
  /** Feature open in the dialog (new or existing) and where it sits in the history. */
  draft: { feature: CadFeature; index: number; isNew: boolean } | null;
  build: CadBuildResult | null;
  building: boolean;
  /** Bumped to make the viewport frame the part. */
  fitNonce: number;
  view: { nonce: number; dir: "top" | "front" | "right" | "iso" | "normal" } | null;
  /** Inline value editor for a dimension (screen position + constraint). */
  dimEdit: { constraintId: string; x: number; y: number } | null;
  hover: string | null;
  /** Last successful export (Academy checks it). */
  lastExport?: { format: "step" | "stl"; at: number };
  set: (p: Partial<CadUiState>) => void;
}

export const useCad = create<CadUiState>()((set) => ({
  activePartId: null, activeAssemblyId: null, sketchId: null, tool: "select", construction: false, sketchSel: [], modelSel: [], draft: null,
  build: null, building: false, fitNonce: 0, view: null, dimEdit: null, hover: null,
  set: (p) => set(p),
}));

export const faceRef = (m: ModelPick): CadFaceRef => ({ p: m.p, n: m.n ?? [0, 0, 1] });
