# Contract changelog

## 2026-12-05 — v1 (UI account)
Initial contract: time model (flicks), project model (sequences, tracks, clips, effects, transitions, 3D scenes), Engine API, SceneViewport, ApexBridge, keyframe evaluation.

## 2026-12-05 — UI account
Added `ApexBridge.writeBinaryFile(path, data)` (additive) for exporting still frames.
Added `ApexBridge.askSaveChanges(name)` (additive) for a native Save / Don't Save / Cancel prompt.
Added `ApexBridge.getDefaultExportDir()` (additive).
Added `ApexBridge.getSoundLibraryDir()`, `scanAudioFiles(roots)` and `openFolder(path)` (additive) for the sound library panel.
Added `ApexBridge.listAutosaves()` and `removeAutosave(projectId)` (additive) for crash recovery.

## 2026-12-05 — speed ramps
Added optional `MediaClip.speedRamp` (keyframed speed, time remapping) and contract helpers `rampSourceOffset`, `clipSourceTime`, `clipRateAt`. Engine maps source time through `clipSourceTime` everywhere.

## 2026-12-06 — scene object bone attachment
- `SceneObjectBase.parentBone?: string` and `keepLevel?: boolean` (additive). The object follows the named bone or part of its parent model rigidly; `transform` is the offset.

## 2026-12-06 — offline audio render
- `Engine.renderAudio(start, end, { sampleRate?, onProgress? }): Promise<Float32Array>` returns a mono mix of the active sequence (default 16 kHz), used for speech-to-text.

## 2026-12-06 — typewriter text
- `TextClip.reveal?: Animatable<number>`: the fraction of characters shown (0..1), for typewriter text. The layout uses the full text.

## 2026-12-06 — motion tracking
- `MediaClip.motionTracks?: MotionTrack[]`, with new types `MotionTrack` (pattern and search box sizes, samples) and `MotionTrackSample` (clip-local time, position in the displayed source frame 0..1, match score). Stored so tracks can be re-applied and edited later.
- `Engine.getSourceFrame(mediaId, sourceTime, { maxHeight? }): Promise<ImageBitmap>`: an exact decoded source frame (no timeline effects, rotation applied) for the tracker.

## 2026-12-06 — 3D camera shots
- `SceneViewport.getWorldPose(objectId, bone?)` and type `ObjectWorldPose` (position, quaternion, scale, posed world bounds): the UI places preset cameras relative to a model or one of its bones at the current time.
- `SceneObjectBase.groundTrack?: boolean` (with `parentBone`): follow only the bone's movement along the ground, with height and rotation from the parent object, for tracking shots that don't bob with the gait.
- Comments only: `CameraObject.depthOfField` is physically based (full-frame sensor, metres via `unitScale`); `focusDistance` is in scene units and is overridden while `focusTargetId` is set. No change in meaning.

## 2026-12-06 — path-traced export
- `Scene3D.render.pathTraced?: { enabled; samples; bounces }`, used for final renders only.

## 2026-12-06 — character animation
- `ModelObject.morphs?: Record<string, Animatable<number>>`: blend-shape weights.
- `Model3DInfo.bones?` (name and parent) and `Model3DInfo.morphTargets?`.
- `SceneViewport.setBoneSelection?(objectId, bone)` and `onBoneSelect?(cb)`. In bone mode, onTransform events carry `bone`, and `rotation` holds the pose override.

## 2026-12-06 — 3D physics (engine account)
- `ModelObject.ragdoll?: RagdollPhysics`: active ragdoll for humanoid rigs (Endorphin-style), with `PhysicsBehaviour` ("animated", "relax", "brace", "protectHead", "balance", "stagger", "writhe") and timed `PhysicsBehaviourEvent`s.
- `ModelObject.rigidBody?: RigidBodyPhysics`: dynamic/static/kinematic props with fitted shapes.
- `Scene3D.physics?: { gravity, events: ScenePhysicsEvent[] }`: bullet-style impulses on an object or bone, and explosions.
- All optional. The engine bakes the simulation (deterministic, 240 Hz) when these change; scrubbing and export read the baked result.
- Also: `PhysicsBehaviour` "stumble" (procedural self-balancing stumble → catch fall → writhe, modelled on Bodycam's stumbling system), `RagdollPhysics.hitReaction?`, `ScenePhysicsEvent.lethal?`, and job kind "physics" for simulation bakes.

## 2026-12-06 — zip import
- `ApexBridge.extractArchive?(path)`: unpacks a .zip into the import cache and returns the folder and its files, so the UI can import what's inside.

## 2026-12-06 — cartoon physics (engine account)
- `RagdollPhysics.impactScale?` (multiplies every impact; >1 launches the whole body, 100+ reaches orbit), `gravityScale?`, `launchReaction?`.
- `RigidBodyPhysics.impactScale?` (a prop that hits harder than real, e.g. a home-run bat) and `gravityScale?`.
- `ScenePhysicsEvent.upward?` (0..1 upward kick) and `spin?` (tumble, turns/s).
- `PhysicsBehaviour` adds "flail" (airborne windmilling; drops into a fading writhe on landing).
- Behaviour change, no contract change: a dynamic or keyframed prop that strikes a still-animating character now hands it to physics with a hit reaction.

## 2026-12-06 — HDR preview
- `Engine.setHdrPreview?(on)`: the program monitor shows HDR (PQ/HLG) sequences in extended range on an HDR display (WebGPU `rgba16float` canvas with extended tone mapping) instead of tone-mapping them to SDR. Returns whether it's active.

## 2026-12-06 — nested sequences + multicam (engine account)
- `SequenceClip` (`type: "sequence"`) joins the `Clip` union: another sequence used as a clip, with `sequenceId`, `sourceIn`, `stream: "video" | "audio"` (linked pair like media clips), `transform` / `audio`, and optional `angle` (multicam: show only that video track of the nested sequence).
- `Sequence.multicam?: boolean`: marks a multicam source sequence (one camera per video track; track names are angle names).
- `Engine.getAudioSamples?(mediaId, start, end, { sampleRate })` (from the lip-sync work): one asset's decoded audio, mono.


## 2026-12-06 — speaker detection
- `MediaAsset.speakers?: { names; colors?; segments: { start; end; speaker }[] }`: who talks when, in the asset's source time. Speaker numbers are shared across assets detected together. `colors` (optional, per speaker, `null` = default) sets caption colours.
- `ModelObject.speaker?: number`: the detected speaker a 3D character voices. Lip-sync should mask its curves to that speaker's segments (engine account).

## 2026-12-06 — map library (check-in)
- `ModelObject.isMap?: boolean`: level geometry from the map library. Static (no poses or animation), and the surface ground snapping lands on.
- `SceneViewport.surfaceBelow?(point, { ignore? })`: casts a ray straight down from a world point and returns the first model surface hit (`y`, `normal`, `objectId`), for ground snapping of spawns, characters and cameras.
- `ApexBridge.getMapLibraryDir?()` and `scanMapLibrary?(roots)` with type `MapFolderScan` (folder, `map.json` text, model files largest first, thumbnail): every sub-folder of a library root is one map.

## 2026-12-06 — map posters
- `Engine.renderModelPoster?(mediaId, width, height, { framing })`: model poster image; `framing: "map"` gives a closer three-quarter aerial view of a large environment with sun and shadows (Maps library thumbnails).

## 2026-12-06 — map physics (check-in)
- Comment only: `ModelObject.isMap` now also means "collides in the physics bake" (fixed triangle mesh; keyed part poses move as kinematic bodies). No type change.

## 2026-12-06 — asset browser
- `ApexBridge`: optional `assetLibraryDir`, `scanAssets`, `sketchfabSearch`, `setSketchfabToken`, `hasSketchfabToken`, `sketchfabDownload`, `onAssetProgress` for the 3D Assets tab (Sketchfab CC0/CC-BY models into Documents/Apex Edit/Asset Library).

## 2026-12-07 — CAD Part Studio (engine account)
- New `cad.ts`: `PartDoc` (feature history, `units`, `rollback`, `color`, `material`, `density`), sketch types (`CadSketchFeature`, `SketchPoint`, `SketchCurve` line/arc/circle, `SketchConstraint`), solid features (`CadExtrudeFeature`, `CadRevolveFeature`, `CadFilletFeature`, `CadChamferFeature`, `CadShellFeature`, `CadHoleFeature` incl. `flip?`, `CadPatternFeature`), edge/face references by position (`CadEdgeRef`, `CadFaceRef`), kernel results (`CadBuildResult`, `CadMeshBody`, `CadSketchInfo`) and `CadService` (`rebuild`, `exportPart` STEP/STL, `measureStep`).
- `Project.parts?: PartDoc[]`.
- `Engine.cad?: CadService` (OpenCascade via replicad in a worker; ~23 MB wasm loaded on first use).
- Units: every length in mm and angle in degrees; `units` is display only. Sketches are stored solved (the UI's solver writes point positions).

## 2026-12-07 — CAD assemblies (check-in)
- New `assembly.ts`: `AssemblyDoc` (instances, mates, `duration`, `sent` snapshot), `AssemblyInstance` (`partId`, `pose`, `fixed`, `hidden`, `color`), `AssemblyMate` (`fastened` | `revolute` | `slider`, two `MateSide`s with a `MateConnector`, `flip`, `value: Animatable<number>`, `limits`, `suppressed`), `RigidPose`/`Quat`, and the shared solver `solveAssembly()` with `assemblyDof()`, `mateValue()`, `placeOther()` and rigid-maths helpers (`composePose`, `invertPose`, `quatFromAxisAngle`, `quatToAxisAngle`, `quatFromEuler`, `eulerFromQuat`, …).
- `Project.assemblies?: AssemblyDoc[]`.
- `ModelObject.assembly?`: a sent assembly's snapshot (`instances`, `mates` keyed in scene time, `nodes` instance → node name, `rest` placements written to the file, `sourceId`). The engine moves each node with the solved mates at scene time.
- `CadService.exportAssembly?(items: CadAssemblyItem[], format, opts)` and `CadAssemblyItem` (`part`, `name`, `color`, `pose`).

## 2026-12-07 — CAD phase 3: more mates and closed loops (check-in)
- `MateType` adds `"cylindrical" | "planar" | "ball"`. New `MateDof` (`"rz" | "tz" | "tx" | "ty" | "ry" | "rx"`), `MATE_DOFS` (each type's motions; the first is `value`) and `isAngleDof`.
- `AssemblyMate` adds optional `dofs` (the other motions' values, animatable), `dofLimits` and `drive` (keep this mate's values when a loop is solved).
- `AssemblySolution` adds optional `dofValues` (every motion per mate), `loopRank`, `dof` and `closing` (mates that close a loop).
- `jointPose(type, value, dofs?)` and `placeOther(..., dofs?)` take the extra motions (optional argument); new `mateDofValues()` and `measureJoint()`.
- `solveAssembly()` now satisfies loop-closing mates by moving the free motions on the loop (status "ok"); before, they were only checked. Assemblies without loops solve exactly as before. `assemblyDof()` counts every motion and subtracts the loop constraints.

## Dec 7 — natural joint limits and pins (engine account)
- `Engine.setIkOptions?` takes optional `limits` (keep joints within natural human ranges, default on) and `pins` (per-bone pin choices by name: true = held while pulling, false = free; others follow `pinFeet`).

## Dec 7 — collisions between models (engine account)
- `ModelObject.collision?: ModelCollision` (`{ enabled, shape: CollisionShape }`, shape "auto" | "bones" | "box" | "sphere" | "capsule" | "convex" | "mesh"). Absent = collides, "auto".
- `Scene3D.physics.modelsCollide?: boolean` (default true): dragged/posed models stop at contact (Alt passes through); in the physics bake every non-simulated model is a moving collider (bone capsules for rigged characters).

## 2026-12-07 — CAD phase 3: dragging mated parts (check-in)
- New `dragAssembly(asm, t, instance, grab, target, opts?)` and `AssemblyDragResult` (`values` per mate and motion, `poses`, `error` in mm, `closed`): the mate values that bring a point on a part as close as the mates allow to a target, with loops kept closed and limits held. Returns null for fixed, floating or fastened-only parts.
- Internal only: `solveAssembly()` now wraps a `solveCore()` that also returns the mate tree; its results are unchanged.

## Dec 7 — soft bodies and the property brush (engine account)
- `ModelObject.softBody?: SoftBodyPhysics` (solid | surface, start, mass, stiffness, damping, volume, friction, memory, jiggle, resolution, optional throw `velocity`/`spin`, and `paint` per channel per mesh as base64 bytes). New `SoftPaintChannel`, `encodePaint`/`decodePaint`, `PAINT_UNSET`, `SOFT_DEFAULTS`.
- `PhysicsBake.softs` (lattice node tracks + vertex bindings).
- Scene viewport: optional `setPaintMode`/`onPaint` (property brush, heat map) and `setThrowMode`/`onThrow` (drag to throw, Shift = spin).

## Dec 7 — soft flesh on characters (engine account)
- `ModelObject.flesh?: FleshPhysics` (`enabled`, `stiffness`, `jiggle`, `depth`, `paint` for stiffness/jiggle). New `FLESH_DEFAULTS`.
- `PhysicsBake.flesh` (per-point offsets from the skin per sample + vertex bindings); shown as an extra blend shape "apexFlesh" on each skinned mesh.

## Dec 7 — spring chains (engine account)
- `ModelObject.springs?: SpringChain[]` (`root`, `enabled`, `stiffness`, `droop`, `damping`, optional `radius`).
- `PhysicsBake.springs` (local rotations of every chain bone per sample).

## 2026-12-08 — CAD phase 3: gear, rack, screw and linear relations (check-in)
- New `MateRelation` (`type`: `RelationType` = "gear" | "rack" | "screw" | "linear", sides `a`/`b` as `RelationSide` { `mate`, optional `dof` }, `ratio`, optional `reverse`, `offset`, `suppressed`), `RELATION_KINDS`, `relationDof()` and `relationFactor()`. The follower motion = factor · leader motion + offset; the keyed or driving side leads (A when both or neither are).
- `AssemblyDoc.relations?`, `AssemblyDoc.sent.relations?` and `ModelObject.assembly.relations?` (a sent assembly's relations, so 3D objects move gears with their drivers).
- `AssemblySolution.relations?` (status per relation) and `followed?` (mate → motion → relation that sets it); `dof` subtracts one per active relation.
- `solveAssembly()`, `assemblyDof()` and `dragAssembly()` read `relations` (their input type now includes it as an optional field). With no relations, results are unchanged. With relations, mates in a relation join the mate tree before others, so a relation rarely runs through a loop-closing mate (that case is a "conflict").

## Dec 8 — direct controls, delete joints, throw for props (engine account)
- Scene viewport (all optional): `setRotateAxis`, `setJointDrag`, `rotateSelection`, `onContextMenu`, `helperBones`; `setIkOptions` takes `helpers`.
- `ModelObject.deletedBones?: string[]` (mesh follows the nearest kept parent; posing skips them).
- `RigidBodyPhysics.velocity?` / `spin?` (thrown at the start, added to the keyframes' velocity).

## Dec 8 — ghost poses (engine account)
- Scene viewport (optional): `setGhosts(on)` draws the previous/next keyframe pose of the selected character as orange/green lines.

## Dec 8 — shared humanoid mapping, bone hover (engine account)
- New `@apex/contract` exports `mapHumanoid`, `normBone`, `Role` (moved from engine physics/humanoid.ts, which re-exports them). `normBone` now strips Maya/Sketchfab joint tags ("L_Thigh_Jnt_16" → "lthigh").
- Scene viewport (optional): `highlightBone(objectId, bone)` — magenta joint, ring and bone rod while a bone list row is hovered.
- 3D view mouse: right-drag orbits (Shift/Ctrl pans), middle-drag pans, right click without dragging opens the menu (matches the CAD views).

## Dec 8 — native edit keys on macOS (engine account)
- `ApexBridge.nativeEdit?(op)` (optional): runs undo/redo/cut/copy/paste/selectAll in the focused field via main (`apex:native-edit`). Cmd+V etc. in text fields on macOS.

## Dec 8 — sections, pop-outs, customize (engine account, UI files)
- Scene viewport (optional): `setViewOptions({ background, grid, gridSize, jointSize, gizmoSize, hoverColor, fps })`, `onFps(cb)`.
- Renderer: `state/layout.ts` (section modes docked/minimized/closed/popped, saved layouts, look prefs) and `ui/sections.tsx` (persistent section hosts moved between slots, pop-out windows and the bottom strip). `showContextMenu` opens in the window its event came from. `Split` collapses to one pane when a side is empty.
- Main: `window.open("about:blank", "apex-section-<id>")` is allowed (pop-out windows inherit the main window's preferences); they close with the main window.

## Dec 8 — screen content (engine account)
- `ModelObject.screen?: ScreenContent` — `{ mediaId?, target? ("screen"), fit? ("cover"|"stretch"), brightness?, start?, offset?, speed?, loop? (default true) }`. The scene graph shows the image/video on meshes whose name or material name contains the target; videos are seeked frame-exactly and the scene reports pending while a frame loads (exports wait).

## 2026-12-11 — retargeting (stage 0, engine account)
- New module `retarget.ts`: `mapRig`, `retargetClip`, `bakeRetarget`, `roleLabel`, `allRoles`, `vrmAlias`, `quatSlerp`, `quatArc`, `unwrapEuler`, `reduceKeys`, and types `RigBone`, `RigMap`, `RetargetRole`, `SourceFrame`, `RetargetOptions`, `RetargetClip`, `RetargetContact`, `RetargetError`, `BakedBone`, `BakeOptions`. Pure math shared by the editor's Copy from / Bake, the renderer and the proof run.
- New module `joint-limits.ts`: `JOINT_LIMIT_TABLE`, `limitFor`, `limitSide`, `limitCanon`, `checkJointLimit`, `bodyAxesFrom`, types `JointLimit`, `LimitAxis`, `BodyAxes`. The engine's posing limits now import this table (no change in behaviour).
- `humanoid.ts`: `mapHumanoidPartial` and `HUMANOID_REQUIRED` (additive; `mapHumanoid` unchanged).
- New module `mannequin.ts`: `buildMannequin`, `mannequinParams`, `mannequinKey`, `parseMannequinKey`, `MANNEQUIN_HEIGHT_RANGE`, `MANNEQUIN_SHAPES`, types `MannequinParams`, `MannequinData`. The built-in mannequin as pure data (Mixamo bone names with full fingers, rigid shells weighted to one bone each, jawOpen/eyeBlinkLeft/eyeBlinkRight shapes, height 1.5–2.1 m and build 0–1).
- Desktop: 3D → Add Mannequin (`scene.addMannequin`) writes `Built-in props/mannequin-h<cm>-b<pct>-v<n>.glb` once and adds it; the Inspector's Model section shows Height and Build sliders for it, which swap `mediaId` to a mannequin with those proportions.
- `Model3DFormat` gains `"bvh"` (additive): motion-capture files import as a model with their skeleton, one clip and a plain stick figure. Rest heights outside 1–2.5 units are scaled to 1.75 m (CMU files use inch-like units). Engine: `scene/bvh.ts` (`parseBvh`).
- `retarget.ts`: `checkRetarget` and type `RetargetCheck` (joint-limit excess, planted-foot slide, contact error, limbs inside the body; with `baseline`, limits count only past the recording's own reach). `RetargetOptions` gains `clearance` (default on: arms kept out of the torso, shins out of each other, knees swung apart around the hip–ankle line, two planted feet kept apart) and `torsoRadius`. Contact IK now repeats with the limits and, when a limit still blocks, swings the knee or elbow around the root–goal line; foot pins follow the recording's own movement beyond 2% of hip height, still hands follow it exactly; blend frames fade the correction, not the position. Each joint may go as far past the table as the recording does on that skeleton at that frame. Limits are looked up by role, so rigs with unusual names get them too.
- `joint-limits.ts`: `checkJointLimit` takes optional `slack` (widens ranges of 10° or more) and `parentDir` (a bent-rest hinge can still straighten); `JointLimit.hinge`; `ROLE_LIMIT_NAME`. `limitCanon` reads game-rig names (`L_UpperArm_Jnt_44`, `R_LowerArmIK`, `L_Thumb01`, `UpperSpine`, `L_Toes`). Table: knee sideways 4→6°, knee twist 10→30° (the shin turns once the knee bends), elbow hyperextension 3→8°. The engine's posing reads the same table.
- `tools/retarget-proof/run.ts`: the proof run (local test files only; never committed). Rigs use their bind pose as rest.
- `Engine.modelMotion?(mediaId, { clipName?, fps? })` and type `ModelMotion` (additive, optional): a rigged model's bones at bind pose, its VRM humanoid names, its torso radius, and optionally one embedded clip sampled per frame. Engine: `scene/rig-motion.ts` (`bindPose`, `rigBones`, `vrmOverrides`, `torsoRadius`, `measureTorso`, `sampleModelMotion`), shared with the proof tool.
- `MediaAsset.rigMap` (additive, optional): the bone pairing a user changed for copying motion onto or from that model, by role; roles left out use the automatic pairing.
- `retargetClip` with `inPlace`: travel is taken out with a line fitted around each frame (was a moving average), so a steady walk stays put right up to the clip's ends.
- Desktop: Inspector → Animation → Copy from… (`CopyMotionRows`, `model/copy-motion.ts`): another character's playing clip, any of its clips or its keyed poses, retargeted and baked as ordinary pose keys with time range, parts (body/hands/face), time offset, In place and proportion; the pairing table is editable and saved in `MediaAsset.rigMap`. Baking turns off the target's own embedded clip, since the keys are offsets from rest.
- Desktop: Inspector → My moves (`MovesSection`, `model/moves.ts`, `model/moves-store.ts`) replaces the built-in Actions (`model/actions.ts` and `e2e-actions` removed). A move is a skeleton plus rotation frames (`SavedMove` version 1), saved as JSON in the "My moves" folder beside the asset library, and baked onto any rig through `bakeFrames` with speed, size, repeat and In place.
- `retargetClip` contacts (behavior only, no type changes): foot and hand pins ease in and out over their spans (smoothstep), hands-together and hand-rest pins blend from the copied pose instead of switching on at full weight, the elbow/knee pole follows the limb's own bend direction, and the swivel search keeps the previous frame's swivel unless another is clearly better. Removes single-frame limb jolts where a contact starts or ends.
- Desktop: move files keep rotations to 6 decimals and are normalized on read; repeats of a move that doesn't end the way it began ease into each new pass.

## 2026-12-12 — motion capture stage 1 (video → body)
- New `mocap.ts` (additive): the 33 pose points (`POSE_LANDMARKS`, `POSE_CONNECTIONS`), `PoseTrack` (cached tracker output), `solveMocap(track, MocapOptions)` → `MocapResult` (mannequin bones and frames, planted feet, per-part confidence, floor level, warnings) or `{ error }`. Pieces: `followPerson`, `fixSwaps` (left/right limb mix-ups, Viterbi on picture points), `liftToPicture` (limb points moved onto their line of sight at the clip's limb lengths; near/far chosen over time, knees bend one way), `estimateUp` (floor from still feet, else standing straight, else camera level), `solveRoot`, `oneEuro`/`oneEuroZeroLag`/`smoothingParams`, `fillGaps`, `findPlants`, `mocapRig`. Checks: `mocapAngleError` (limb direction in the body's frame), `mocapJointAngleError` (each bone in its parent's frame), `mannequinLandmarks`/`projectLandmarks`/`cameraBasis` for synthetic and rendered ground truth.
- `MocapService` and `Engine.mocap?` (additive, optional): tracker download status/install/remove, and `track(mediaId, { start, end, fps, signal?, onProgress? })` → `PoseTrack` (cached per asset and range). Engine: `engine/mocap-tracker.ts` (MediaPipe Tasks Vision 1.3.0, heavy pose model, GPU then CPU, frames from `getSourceFrame` at 720p, cache in memory and IndexedDB); main: `main/mocap-models.ts` and channels `apex-engine:mocap-status|install|remove`, event `mocap-download` (pinned files with sizes and SHA-256, written to `<userData>/Mocap/1.3.0`).
- `RetargetOptions.footContacts?` (use these plants instead of detecting them) and `handContacts?` (default true).
- `ModelObject.takes?: ModelTake[]` and `takeName?` (additive): other versions of a character's animation; switching swaps `poses`/`animation`.
- Desktop: Inspector → Animation → Capture from video… (`CaptureWindow`, `CaptureRows`, `model/mocap-capture.ts`): engine download, Track with frames-a-second readout, video + tracked points and solved body with one scrubber, confidence strip, Trim, Person, Smoothing, Lock feet + sensitivity, Moving/In place, Height match, Facing, Keys (every frame / reduced 0.5°), Re-run part (arms or legs), Apply / Apply as new take (default). `bakeFrames` takes `tolerance`. About lists the MediaPipe licence.
- `tools/mocap-proof`: CMU clips on the mannequin, rendered with skin and clothes at 1280×720, tracked with the pinned model (Python, CPU), solved and retargeted to the test rigs.

## Dec 12 — motion capture depth model (engine account)
- New `mocap-depth.ts`: `parseDepthModel`, `runDepthModel`, `liftWithModel`. `MocapOptions.depthModel?: DepthModel | DepthModel[]` replaces the tracker's 3D guess with Apex Edit's own depth model (then skips the picture snap unless `lift: true`). Results are cached per track, person and range.
- `MocapService.depthModel?()` loads it; `MocapEngineStatus.depthPath?` points at `resources/engine/mocap/depth.bin` (shipped in the installer, 4.4 MB; `.gitignore` now keeps `packages/engine/resources/mocap/`).
