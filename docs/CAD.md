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
- **Mates** (`MATE_DOFS` lists each type's motions; the first is `value`, the rest are in `dofs`):
  fastened (none), revolute (angle about Z), slider (offset along Z), cylindrical (angle about and offset along Z), planar
  (X and Y offsets in the plane, angle about Z), ball (turn about Z, then tilt about Y, then roll about X, about the shared origin).
  Solved, connector B's frame = connector A's frame · joint(motions) · (flip ? 180° about X : identity). Flip is on by default so
  two picked faces meet face to face. Every motion takes keyframes and optional limits (`limits`, `dofLimits`).
- **Solver**: `solveAssembly()` in the contract, shared by the CAD workspace and the engine. It walks mates outwards from the fixed
  instances (or the first instance) as a tree, driving mates first. A mate that closes a loop (four-bar, slider-crank) is then
  satisfied by Levenberg–Marquardt over the free motions of the tree mates on that loop: motions with keyframes, or on a mate marked
  **Drive**, keep their values and the rest follow. Its residual keeps only what the closing mate forbids (a revolute leaves its own
  angle free, a slider its offset, and so on), with rotations scaled to mm by the assembly's size. Driven motions are walked from
  their rest value to the value at the current time in 10° (or 0.1 × size) steps with a linear predictor, so a linkage stays on the
  branch it was built in; with one driver the steps are cached, so playback costs about one solve per frame and every frame
  solves the same way in any order. A stalled solve (a straight, unfolded start is a singular pose) retries from a fixed set of
  nudged starts. The closing mate is "ok" when it holds after that, "redundant" when nothing on the loop can move and it already
  holds, otherwise "conflict". Degrees of freedom = 6 per free group + the tree mates' motions − the rank of the loop constraints
  (a four-bar has 1). After an edit the workspace stores the solved free values back on the mates (`settleLoops`), so the
  document holds the pose on screen. Instances no mate reaches keep their own pose ("free", draggable).
- **Connectors from picks** (`panels/cad/assembly-model.ts`): a flat face gives its centre and normal; a cylinder gives its axis at
  the end nearest the click (axis from the normals, centre from a circle fit); a round edge gives its centre, with Z out of the flat
  face it bounds; a straight edge gives its midpoint and direction; a sphere gives its centre (least-squares sphere fit), Z out
  through the click.
- **Animation**: the strip under the view scrubs and plays the assembly's own time; ◆ keys every motion of a mate, and changing a
  keyed value writes a key at the current time. Right-click a mate for Drive / Stop driving.
- **Export**: `engine.cad.exportAssembly()` writes one named, coloured STEP product per instance at its solved placement (STL merges
  them). Export STEP reads the file back and checks the solid count and total volume.
- **Send to 3D**: writes `Parts/<name>.step`, imports it, and records the snapshot on `AssemblyDoc.sent`. A model object made from
  that file carries `ModelObject.assembly` (instances, mates, node names, the placement each instance was written at); the engine's
  scene graph solves the mates at scene time and moves each instance's node by solved · rest⁻¹. The 3D Inspector's **Mates** section
  keys them on the scene timeline (the dope sheet lists them by mate name). Re-sending updates existing objects and keeps their keys.
- **Dragging mated parts**: drag any part that's held by mates (not the fixed one) and the grabbed point follows the cursor in
  the view plane as closely as the mates allow; the mates between it and the ground, and every mate on a loop with them, take the
  new values. `dragAssembly()` in the contract does it: constrained Gauss–Newton steps where the loop-closing mates' linearised
  residuals are equality constraints (KKT system) and, within them, the grabbed point moves toward the target; steps are capped
  (a quarter turn, a quarter of the assembly's size) so a drag can't jump to another branch, and a light pull back to the start
  values picks the smallest change when several motions can do the same thing (a chain of ball joints). Limits hold. A four-bar's
  coupler point slides along its coupler curve to the curve's nearest point. Each pointer move starts from the last one's values
  (~1–2 ms a move for a four-bar or a 20-link chain, worst ~18 ms). Keyed mates get a key at the playhead; the whole drag is one undo
  step ("Drag mates"). Free groups still drag rigidly; Shift/Ctrl-click on a mated part only adds it to the selection.
- **Relations** (Gear, Rack, Screw, Linear in the toolbar; Shift+G for Gear): `AssemblyDoc.relations` couple one mate motion to
  another, B = k · A + offset. Gear: revolute (or cylindrical) turns drive turns at `ratio` (driven turns per driving turn; the field
  takes "20:40" as teeth). Rack: a turn drives a slide by `ratio` mm per turn (π × pitch diameter). Screw: a cylindrical mate's turn
  drives its own slide by the lead (right-handed; Reverse = left-hand). Linear: slide drives slide. Whichever side is keyed or
  driving leads, so keying the driven gear makes it the driver. New relations start with the ratio from the parts' sizes across their
  axes (screws: ISO coarse pitch from the cylinder's Ø) and the direction found by nudging each mate and comparing the parts' world
  motion (meshing gears turn opposite ways; a rack moves with the pinion's edge nearest it). Chains (gear trains) solve leaders
  first; a motion follows at most one relation and circles of relations are conflicts. A follower's limits hold by holding back the
  head of its chain. In a loop, a follower moves with its leader inside the loop solve when the leader is on the loop, otherwise it
  acts as a fixed driver; relation leaders aren't wrapped to ±180° (a turn of a 1:3 gear isn't a full turn of the other). Mates in
  relations join the mate tree first so a relation rarely runs through a loop-closing mate (that's a conflict). Dragging a driven
  gear turns its driver (`dragAssembly` moves the head of the chain). Each relation takes one degree of freedom. Sent assemblies
  carry their relations (`ModelObject.assembly.relations`); the 3D Inspector marks driven motions "(follows Gear 1)".
- Not yet: subassemblies (an assembly inserted as an instance).

## Shortcuts
Part: Shift+S sketch · Shift+E extrude · Shift+W revolve · Shift+F fillet · Shift+C chamfer · Shift+L shell · Shift+H hole · Shift+P pattern · F fit · Shift+7 iso · Esc · Enter applies a dialog.
Sketch: L line · R rectangle · C circle · A arc · P point · D dimension · Q construction · H V I E T B M F constraints on the selection · Delete · N normal to sketch · Enter done.
Assembly: I insert · Shift+F fastened · Shift+R revolute · Shift+D slider · Shift+C cylindrical · Shift+P planar · Shift+B ball · Shift+G gear relation · Space play · Delete · F fit · Esc · Enter applies the mate.
View: right-drag orbit, middle-drag pan, wheel zoom.

## Verification
- `packages/engine/test/cad.test.ts`: reference parts with closed-form volumes (block, hole, fillets, counterbore, countersink, chamfer, shell, revolve, washer/slot regions, ops, patterns), failure handling, STEP round-trip in mm and inch (volume within 1e-6, bbox exact), STL format.
- `apps/desktop/test/cad-solver.test.ts`: solver behaviour.
- `packages/contract/test/assembly.test.ts`: solver (fastened/flip, revolute, slider, limits, keyframes, chains from either side, loops, floating groups),
  cylindrical/planar/ball motions and limits, joint read-back for every type, and closed loops: a four-bar against the closed-form
  geometry at every 15° of a full crank turn (one branch, 1 DOF), frame-order independence, a driving mate listed last, an
  unreachable loop (conflict), a slider-crank piston against x = r·cos θ + √(L² − r² sin² θ), and a straight unfolded start.
- `apps/desktop/test/assembly.test.ts`: connectors on real kernel geometry (hole rim, pin cylinder, faces, edges, a revolved sphere), a pin mated into a hole,
  a ball mate in the hole, insert placement, keys on every motion, `settleLoops`.
- `packages/engine/test/cad.test.ts` (assembly export: placements, names read back by occt-import-js, volume) and `scene-assembly.test.ts`
  (STEP → model loader → scene graph: the arm follows the keyed revolute mate exactly at every scene time).
- `apps/desktop/test/smoke/cad-assembly.json`: insert, drag, revolute mate picked on a hole rim and a pin cylinder, keys, playback, undo,
  STEP export, Send to 3D, scene object with mates and the Inspector section; then a four-bar on a post (from a straight start):
  1 DOF, Drive + 90° in the dialog, the closing mate's hint, keys to 450°, 41 frames all closed with smooth motion, playback, and
  the ball/cylindrical/planar dialogs. `asm6-drag-mates` grabs the coupler's middle and drags it: the crank turns, the loop stays
  closed, one undo restores it, a drag on the keyed crank adds a key at the playhead, and the fixed base doesn't move.
- `packages/contract/test/relations.test.ts`: gear ratio and rolling pitch circles, keyed driven side leads, phase offset, gear trains
  (a relation written backwards turns round), circles and double-keyed conflicts, invalid relations, rack travel per turn, rack end
  stop holding the pinion (and a conflict when limits can't agree), screw lead (right/left-hand), linear, a four-bar's free rocker
  leading an outside gear, a keyed motor gearing the crank through a full 720° on one branch, non-whole ratios kept unwrapped, and
  dragging the driven gear (only the driver's value is written). `apps/desktop/test/relations.test.ts`: suggested ratios and
  directions (gears with same/opposite axes, rack on either slide direction, screw pitch). `scene-assembly.test.ts`: a sent gear
  relation turns the driven part in the 3D scene. Smoke step `asm7-relations`: gear and rack relations through the dialog.
- Academy lesson "A moving linkage" (`cad-linkage`): every step's Show me passes in `test/smoke/academy.json`.
- In-app UI flows: `apps/desktop/test/smoke/cad-part.json` and `cad-part-2.json` (run with `APEX_SMOKE=<dir> APEX_SMOKE_SCRIPT=<file> xvfb-run -a electron .`). They draw and dimension sketches with real pointer and key events, build features through the dialogs and check volumes against closed-form values and the STEP read-back.
