# Arma 3 export (UI account, 2026-12-21)

Apex Edit writes Arma 3 animations itself: no Blender, Object Builder or Addon Builder. The path is
**film → Capture from video → Copy onto the Arma character → Save as move → ✋ Hand shape → Export for Arma 3 → Arma 3 Launcher**.

## What's built
| Piece | File | Notes |
|---|---|---|
| Arma's man skeleton (OFP2_ManSkeleton) | `apps/desktop/src/renderer/model/arma/skeleton.ts` | Names and parents as in the game's model.cfg |
| RTM writer and reader | `apps/desktop/src/renderer/model/arma/rtm.ts` | `RTM_0101`, little-endian. Per frame and bone: model-space rest → posed transform in Arma's axes (left-handed, Y up, X = character's right, Z forward, metres), rows = X/Y/Z images then translation. Axes and units are worked out from the character's rest pose |
| PBO packer and reader | `apps/desktop/src/renderer/model/arma/pbo.ts` | Uncompressed, `prefix` property, SHA-1 trailer |
| Mod builder | `apps/desktop/src/renderer/model/arma/mod.ts` | `@ApexMoves/mod.cpp`, `addons/apex_moves.pbo` (config.cpp + anims/*.rtm), `README.txt`. Each move becomes an upper-body gesture `apex_<name>` played with `playActionNow` |
| Hand shapes | `apps/desktop/src/renderer/model/hand-shapes.ts` | Finds fingers by name under each hand; curls each joint toward the palm about an axis from the rest pose. Presets: flat, fist, point, two, thumbUp, relaxed |
| UI | `panels/inspector/ArmaRows.tsx`, wired into `MovesSection.tsx` | ✋ on each move; Export for Arma 3… |
| Tests | `apps/desktop/test/arma-export.test.ts` | 13 tests: skeleton table, axes/units, identity at rest, a forearm turn checked in Arma coordinates, in place vs motion vector, PBO round trip and checksum, mod build, hand shapes |
| Help | Ask Apex → "Hand signals and gestures for Arma 3" | |

## Format sources
- Bohemia Interactive Community wiki, "Rtm (Animation) File Format" (layout; it leaves the matrix order and rest-pose meaning open).
- Arma 3 Object Builder (MrClock, GPL-3) `io/data_rtm.py` and `io/export_rtm.py`, read for the facts only (no code copied): the matrix is the pose bone's model-space deformation (rest → posed), axes swapped into Arma's Y-up frame, stored as D3D rows; the motion vector is stored X, Z, Y. Its `utilities/data.py` lists the skeleton.
- Arma 3 Samples (Steam): `Addons/Test_Character_01/A3_character_example.FBX` (the character to retarget onto) and `Addons/TemplateRTM/ManSkeleton_Pivots.p3d`.

## Needs the game (Charles's PC)
1. Does `A3_character_example.FBX` import with Arma's bone names (Pelvis, Spine1…, LeftHandIndex1…)? If it uses other names, add a name table to `skeleton.ts`.
2. Do its joint positions match the game's character mesh? A wrong pivot shows as a limb bending in the wrong place.
3. Does the game load an unbinarised `RTM_0101` from a PBO? (Arma's own tools binarise to BMTR, but the format is documented as loadable.)
4. The gesture config: `CfgMovesBasic >> Actions >> NoActions` mapping, inheriting `CfgGesturesMale >> States >> Default`, and the blend mask names (`leftHand`, `rightHand`, `handsWeapon`). The Long Haul repo's first-night job `14_apex_moves` checks these and plays each gesture.
5. Hand IK curves: the free hand should leave the rifle and come back.

## Later
- Full-body moves (kicks, drags, a breach): CfgMovesMaleSdr states with their connections, not gestures.
- Finger tracking from video (a hand landmarker, 21 points per hand) to replace presets where it's good enough.
- Read the samples' `ManSkeleton_Pivots.p3d` directly, to check the FBX pivots.
