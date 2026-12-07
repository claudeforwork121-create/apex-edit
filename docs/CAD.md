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

Not yet: full solver for complex sketches, sketch trim/offset/splines, lofts, sweeps, drawings, configurations.

## Assemblies (phase 2)
- **Documents**: `project.assemblies` (`AssemblyDoc` in `packages/contract/src/assembly.ts`): instances of Part Studios
  (`partId`, rigid `pose`, `fixed`, `hidden`) and mates joining two **mate connectors** (origin, Z axis, X axis in part space).
- **Mates**: fastened (no motion), revolute (turns about the shared Z, value in degrees), slider (moves along Z, value in mm).
  Solved, connector B's frame = connector A's frame · joint(value) · (flip ? 180° about X : identity). Flip is on by default so
  two picked faces meet face to face. Values take keyframes and optional limits.
- **Solver**: `solveAssembly()` in the contract, shared by the CAD workspace and the engine. It walks mates outwards from the fixed
  instances (or the first instance), in list order, so the assembly is a tree. A mate that closes a loop is checked: "redundant"
  when it already holds, "conflict" when it doesn't. Instances no mate reaches keep their own pose ("free", draggable).
- **Connectors from picks** (`panels/cad/assembly-model.ts`): a flat face gives its centre and normal; a cylinder gives its axis at
  the end nearest the click (axis from the normals, centre from a circle fit); a round edge gives its centre, with Z out of the flat
  face it bounds; a straight edge gives its midpoint and direction.
- **Animation**: the strip under the view scrubs and plays the assembly's own time; ◆ keys a mate value, and changing a keyed value
  writes a key at the current time.
- **Export**: `engine.cad.exportAssembly()` writes one named, coloured STEP product per instance at its solved placement (STL merges
  them). Export STEP reads the file back and checks the solid count and total volume.
- **Send to 3D**: writes `Parts/<name>.step`, imports it, and records the snapshot on `AssemblyDoc.sent`. A model object made from
  that file carries `ModelObject.assembly` (instances, mates, node names, the placement each instance was written at); the engine's
  scene graph solves the mates at scene time and moves each instance's node by solved · rest⁻¹. The 3D Inspector's **Mates** section
  keys them on the scene timeline (the dope sheet lists them by mate name). Re-sending updates existing objects and keeps their keys.
- Not yet: closed-loop solving (four-bar linkages), cylindrical/planar/ball mates, mate drag handles in the view, subassemblies.

## Shortcuts
Part: Shift+S sketch · Shift+E extrude · Shift+W revolve · Shift+F fillet · Shift+C chamfer · Shift+L shell · Shift+H hole · Shift+P pattern · F fit · Shift+7 iso · Esc · Enter applies a dialog.
Sketch: L line · R rectangle · C circle · A arc · P point · D dimension · Q construction · H V I E T B M F constraints on the selection · Delete · N normal to sketch · Enter done.
Assembly: I insert · Shift+F fastened · Shift+R revolute · Shift+D slider · Space play · Delete · F fit · Esc · Enter applies the mate.
View: right-drag orbit, middle-drag pan, wheel zoom.

## Verification
- `packages/engine/test/cad.test.ts`: reference parts with closed-form volumes (block, hole, fillets, counterbore, countersink, chamfer, shell, revolve, washer/slot regions, ops, patterns), failure handling, STEP round-trip in mm and inch (volume within 1e-6, bbox exact), STL format.
- `apps/desktop/test/cad-solver.test.ts`: solver behaviour.
- `packages/contract/test/assembly.test.ts`: solver (fastened/flip, revolute, slider, limits, keyframes, chains from either side, loops, floating groups).
- `apps/desktop/test/assembly.test.ts`: connectors on real kernel geometry (hole rim, pin cylinder, faces, edges), a pin mated into a hole, insert placement, mate keys.
- `packages/engine/test/cad.test.ts` (assembly export: placements, names read back by occt-import-js, volume) and `scene-assembly.test.ts`
  (STEP → model loader → scene graph: the arm follows the keyed revolute mate exactly at every scene time).
- `apps/desktop/test/smoke/cad-assembly.json`: insert, drag, revolute mate picked on a hole rim and a pin cylinder, keys, playback, undo,
  STEP export, Send to 3D, scene object with mates and the Inspector section.
- In-app UI flows: `apps/desktop/test/smoke/cad-part.json` and `cad-part-2.json` (run with `APEX_SMOKE=<dir> APEX_SMOKE_SCRIPT=<file> xvfb-run -a electron .`). They draw and dimension sketches with real pointer and key events, build features through the dialogs and check volumes against closed-form values and the STEP read-back.
