# CAD Part Studio

Onshape-style part modelling inside Apex Edit (CAD workspace, Ctrl+4). Exact B-rep geometry on
OpenCascade; STEP export for machining, STL for printing.

## How it's built
- **Documents**: `project.parts` (`PartDoc` in `packages/contract/src/cad.ts`), saved with the project.
- **Kernel**: `packages/engine/src/cad/kernel.ts` (replicad on OpenCascade), run in `cad.worker.ts`, exposed as `engine.cad`.
  Rebuilds the history in order; a failing feature is reported in `errors[featureId]` and skipped, so the rest still builds.
- **Sketch solver**: `apps/desktop/src/renderer/model/cad-solver.ts` (Levenberg-Marquardt, DOF and free entities from the Jacobian's null space, conflicts).
- **UI**: `apps/desktop/src/renderer/panels/cad/` (`PartStudio.tsx`, `cad-view.ts` three.js view, `cad-model.ts` helpers and unit parsing, `cad-state.ts`).

## Features (v1)
Sketch (line, rectangle, circle, centre arc, point, construction; coincident, point-on-curve, midpoint, horizontal, vertical,
parallel, perpendicular, tangent, equal, fix; length, distance, point-line distance, radius, diameter, angle),
Extrude (new/add/remove/intersect; blind, symmetric, through all; flip), Revolve (axis = sketch line, any angle),
Fillet, Chamfer, Shell, Hole (simple, counterbore, countersink; drills into the material automatically), Linear and circular Pattern,
rollback bar, suppress, rename, multiple Part Studios, mm/inch display with expression entry, mass properties, Send to 3D.

Not in v1: assemblies and mates (phase 2), full solver for complex sketches, sketch trim/offset/splines, lofts, sweeps, drawings, configurations.

## Shortcuts
Part: Shift+S sketch · Shift+E extrude · Shift+W revolve · Shift+F fillet · Shift+C chamfer · Shift+L shell · Shift+H hole · Shift+P pattern · F fit · Shift+7 iso · Esc · Enter applies a dialog.
Sketch: L line · R rectangle · C circle · A arc · P point · D dimension · Q construction · H V I E T B M F constraints on the selection · Delete · N normal to sketch · Enter done.
View: right-drag orbit, middle-drag pan, wheel zoom.

## Verification
- `packages/engine/test/cad.test.ts`: reference parts with closed-form volumes (block, hole, fillets, counterbore, countersink, chamfer, shell, revolve, washer/slot regions, ops, patterns), failure handling, STEP round-trip in mm and inch (volume within 1e-6, bbox exact), STL format.
- `apps/desktop/test/cad-solver.test.ts`: solver behaviour.
- In-app UI flows: `apps/desktop/test/smoke/cad-part.json` and `cad-part-2.json` (run with `APEX_SMOKE=<dir> APEX_SMOKE_SCRIPT=<file> xvfb-run -a electron .`). They draw and dimension sketches with real pointer and key events, build features through the dialogs and check volumes against closed-form values and the STEP read-back.
