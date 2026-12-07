/**
 * CAD Part Studio documents (Onshape-style feature history on OpenCascade).
 *
 * All lengths are stored in millimetres and all angles in degrees, whatever the part's
 * display units. Sketch geometry is stored solved: the UI runs the constraint solver and
 * writes the resulting point positions, so the kernel only reads coordinates.
 */
import type { Id, Vec3 } from "./project";

export type CadUnits = "mm" | "in";

/** A plane in part space: origin, unit normal, unit x direction (y = normal × x). */
export interface CadPlane { origin: Vec3; normal: Vec3; xDir: Vec3 }

/** Where a sketch lives: a standard plane (optionally offset along its normal) or a captured frame (e.g. a planar face). */
export type CadPlaneRef =
  | { kind: "std"; name: "Top" | "Front" | "Right"; offset?: number }
  | { kind: "frame"; plane: CadPlane; label?: string };

export interface SketchPoint { id: Id; x: number; y: number; construction?: boolean }

export type SketchCurve =
  | { id: Id; type: "line"; a: Id; b: Id; construction?: boolean }
  /** Counter-clockwise from `a` to `b` around centre `c` (|ca| = |cb| once solved). */
  | { id: Id; type: "arc"; c: Id; a: Id; b: Id; construction?: boolean }
  | { id: Id; type: "circle"; c: Id; r: number; construction?: boolean };

/** Dimension label position (sketch coordinates), for display only. */
export type DimLabel = { x: number; y: number };

export type SketchConstraint =
  | { id: Id; type: "coincident"; a: Id; b: Id }
  | { id: Id; type: "pointOnCurve"; p: Id; curve: Id }
  | { id: Id; type: "midpoint"; p: Id; line: Id }
  | { id: Id; type: "horizontal" | "vertical"; line: Id }
  | { id: Id; type: "parallel" | "perpendicular" | "equal" | "tangent"; a: Id; b: Id }
  | { id: Id; type: "fixed"; p: Id }
  /** Line length (`a` a line, no `b`) or point-to-point distance (`a`, `b` points). */
  | { id: Id; type: "distance"; a: Id; b?: Id; value: number; label?: DimLabel }
  | { id: Id; type: "horizontalDistance" | "verticalDistance"; a: Id; b: Id; value: number; label?: DimLabel }
  | { id: Id; type: "radius" | "diameter"; curve: Id; value: number; label?: DimLabel }
  /** Angle between two lines, degrees. */
  | { id: Id; type: "angle"; a: Id; b: Id; value: number; label?: DimLabel };

/** Boolean scope of a solid-making feature. */
export type CadOp = "new" | "add" | "remove" | "intersect";

/** A model edge, found again on rebuild by the point nearest its midpoint (part space, mm). */
export interface CadEdgeRef { p: Vec3 }
/** A model face, found again on rebuild by a point on it and its outward normal. */
export interface CadFaceRef { p: Vec3; n: Vec3 }

interface FeatureBase { id: Id; name: string; suppressed?: boolean }

export interface CadSketchFeature extends FeatureBase {
  type: "sketch";
  plane: CadPlaneRef;
  points: SketchPoint[];
  curves: SketchCurve[];
  constraints: SketchConstraint[];
}

export interface CadExtrudeFeature extends FeatureBase {
  type: "extrude";
  sketch: Id;
  /** Indices into the sketch's regions (see CadSketchInfo.regions); omitted = all regions. */
  regions?: number[];
  end: "blind" | "symmetric" | "throughAll";
  depth: number;
  flip?: boolean;
  op: CadOp;
}

export interface CadRevolveFeature extends FeatureBase {
  type: "revolve";
  sketch: Id;
  regions?: number[];
  /** A line of the sketch used as the axis (often a construction line). */
  axis: Id;
  angle: number;
  flip?: boolean;
  op: CadOp;
}

export interface CadFilletFeature extends FeatureBase { type: "fillet"; edges: CadEdgeRef[]; radius: number }
export interface CadChamferFeature extends FeatureBase { type: "chamfer"; edges: CadEdgeRef[]; distance: number }
export interface CadShellFeature extends FeatureBase { type: "shell"; faces: CadFaceRef[]; thickness: number }

/** Holes at a sketch's standalone points, drilled into the solid against the sketch normal. */
export interface CadHoleFeature extends FeatureBase {
  type: "hole";
  sketch: Id;
  /** Point ids; omitted = every non-construction point not used by a curve. */
  points?: Id[];
  style: "simple" | "counterbore" | "countersink";
  diameter: number;
  end: "blind" | "throughAll";
  depth: number;
  cbDiameter?: number;
  cbDepth?: number;
  /** Countersink included angle, degrees (default 90). */
  csAngle?: number;
  csDiameter?: number;
  /** Drill along the sketch normal instead of against it. When omitted the kernel drills into whichever side has material. */
  flip?: boolean;
}

export interface CadPatternFeature extends FeatureBase {
  type: "pattern";
  kind: "linear" | "circular";
  /** Solid-making features (extrude, revolve, hole) whose tool bodies get repeated. */
  features: Id[];
  count: number;
  /** Linear: direction (part space) and spacing between instances. */
  direction?: Vec3;
  spacing?: number;
  /** Circular: axis through `origin` along `dir`, total angle (360 = full, evenly spaced). */
  axis?: { origin: Vec3; dir: Vec3 };
  angle?: number;
}

export type CadFeature =
  | CadSketchFeature | CadExtrudeFeature | CadRevolveFeature | CadFilletFeature
  | CadChamferFeature | CadShellFeature | CadHoleFeature | CadPatternFeature;

export type CadFeatureType = CadFeature["type"];

/** One Part Studio: an ordered feature history. */
export interface PartDoc {
  id: Id;
  name: string;
  units: CadUnits;
  features: CadFeature[];
  /** Rollback bar: only features[0 .. rollback-1] are built. Omitted = all. */
  rollback?: number;
  /** Display colour (#rrggbb), also written to STEP. */
  color?: string;
  /** Free-text material name (e.g. "PLA", "6061-T6"); shown in mass properties. */
  material?: string;
  /** Density in g/cm³ for mass properties. */
  density?: number;
}

/* ---------------- kernel results ---------------- */

export interface CadMeshBody {
  id: string;
  /** Feature that created this body. */
  feature: Id;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Triangle ranges (index offsets) per B-rep face, with the face's plane when planar. */
  faces: { start: number; count: number; index: number; plane?: CadPlane; center: Vec3; normal: Vec3 }[];
  /** Edge polylines as segment pairs (xyz xyz …), with ranges per B-rep edge. */
  edgeLines: Float32Array;
  edges: { start: number; count: number; index: number; mid: Vec3 }[];
  volume: number;
  area: number;
  bbox: { min: Vec3; max: Vec3 };
  centerOfMass: Vec3;
}

export interface CadSketchInfo {
  /** Closed regions found in the sketch (outer loop minus holes), in sketch coordinates. */
  regions: { area: number; centroid: [number, number]; outline: [number, number][] }[];
  /** Curves that don't close into a loop (shown so the user can fix them). */
  openCurves: Id[];
  plane: CadPlane;
}

export interface CadBuildResult {
  bodies: CadMeshBody[];
  sketches: Record<Id, CadSketchInfo>;
  /** Per-feature failures; the build continues past a failed feature with the previous state. */
  errors: Record<Id, string>;
  ms: number;
}

export type CadExportFormat = "step" | "stl";

export interface CadExportOptions {
  /** STEP length unit written to the file (geometry stays exact; default mm). */
  unit?: CadUnits;
  /** STL chordal tolerance in mm (default 0.01) and angular tolerance in radians (default 0.1). */
  tolerance?: number;
  angularTolerance?: number;
  binary?: boolean;
}

export interface CadService {
  /** Rebuild a part's feature history (honours `rollback`). */
  rebuild(part: PartDoc): Promise<CadBuildResult>;
  /** Exact export of the built part. */
  exportPart(part: PartDoc, format: CadExportFormat, opts?: CadExportOptions): Promise<Uint8Array>;
  /** Read a STEP file back and measure it (volume mm³, bbox) — used to verify exports. */
  measureStep(data: Uint8Array): Promise<{ volume: number; bbox: { min: Vec3; max: Vec3 }; solids: number }>;
  /**
   * Exact export of several placed parts (an assembly). STEP keeps one named, coloured product
   * per item; STL merges them into one mesh. Optional: older engines lack it.
   */
  exportAssembly?(items: CadAssemblyItem[], format: CadExportFormat, opts?: CadExportOptions): Promise<Uint8Array>;
}

/** One placed part for `exportAssembly`. Names should be unique (they become STEP product names). */
export interface CadAssemblyItem {
  part: PartDoc;
  name: string;
  color?: string;
  pose: import("./assembly").RigidPose;
}
