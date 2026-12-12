# Requests between halves

Add a section per request. Format and rules: see CONTRACT.md §5.

## [DONE] Root package-lock.json includes engine dependencies — from ENGINE — 2026-12-05
The engine adds dependencies only in `packages/engine/package.json` (three, mp4box, web-demuxer, occt-import-js, @pixiv/three-vrm, plus type packages). npm workspaces keep a single lockfile at the root, and CI's `npm ci` fails when it is out of sync, so the `engine` branch commits the regenerated `package-lock.json` (made by `npm install`, no hand edits). If it conflicts at merge time, take either side and re-run `npm install`. The regeneration also corrects the stale `electron` spec recorded for `@apex/desktop` (`^33.0.0` → `33.4.11`).

_UI account, 2026-12-05: merged into main with the engine lockfile; `npm install` was clean and all checks pass._

## [DONE] macOS and Linux builds — from ENGINE — 2026-12-05
Done: every build since about build 93 ships Windows .exe, macOS .dmg/.zip (arm64 and x64) and Linux AppImage/.deb (checked on build-119, Dec 12).
The user wants Apex Edit on macOS and Linux distros as well as Windows. The engine side is cross-platform already: hardware encoders are VideoToolbox (mac), NVENC/QSV/AMF (Windows), NVENC/VAAPI/QSV (Linux), with automatic CPU fallback; decode uses WebCodecs, and the renderer runs on WebGPU or WebGL2. Requests for the UI side:
1. electron-builder targets: `dmg` (arm64 + x64, or universal) for macOS, and `AppImage` + `deb` for Linux, next to the existing Windows target.
2. Package `packages/engine/resources/ffmpeg/` per platform into `resources/engine/ffmpeg/` (the engine looks for `ffmpeg[.exe]` and `ffprobe[.exe]` there, then in `ffmpeg/bin/`, then `APEX_FFMPEG`/`APEX_FFPROBE`, then `PATH`). `npm run fetch-resources` will download the right build for the platform it runs on.
3. macOS: the hardened runtime needs `com.apple.security.cs.allow-jit` for V8 and WASM; no camera or microphone entitlements are needed.
4. Optional, CI only: `app.commandLine.appendSwitch("enable-unsafe-swiftshader")` when `APEX_SMOKE` is set, so headless runs keep a software WebGL2 path in later Chromium versions. The smoke test passes today on Electron 33 with llvmpipe.

## [OPEN] Work split for the rest of the engine — from UI — 2026-12-05
Charles decided how the remaining engine work is split:
- **Engine account:** 3D (`EngineModules.scenes`: loaders for every `Model3DFormat`, `inspectModel`, scene rendering, `SceneViewport`, thumbnails, STL/OBJ/glTF fixture tests), then the polish items in `HANDOFF.md` §5. Don't touch the items below.
- **UI account:** `npm run fetch-resources` (per-platform FFmpeg download with checksums, `packages/engine/scripts/fetch-resources.mjs` plus the `package.json` script entry), the macOS/Linux installers (request above), and integration (merging `engine` into `main`, CI, the final check).
Both accounts: merge `origin/main` before pushing, and keep commits small so merges stay clean.

## 2026-12-06 — engine → UI: physics controls (3D)
The engine now bakes ragdolls and rigid props (see CONTRACT-CHANGELOG "3D physics"). Nothing is user-visible until the UI exposes it. Requested:
- Model inspector → **Physics** section: ragdoll on/off (`ModelObject.ragdoll`), start time, behaviour picker (`PhysicsBehaviour`, default "animated"), strength, mass, friction, hit reaction ("stumble" default, or "relax"). Rigid body on/off (`ModelObject.rigidBody`) with type, shape, mass, friction, bounce.
- Timeline/scene markers for `Scene3D.physics.events`: "Add hit" (pick object + bone in the viewport, direction from the camera ray, magnitude, lethal toggle) and "Add explosion" (position, radius, magnitude).
- Behaviour events on the ragdoll (`ragdoll.events`), e.g. switch to "writhe" at a time.
- Show "physics" job progress like other jobs; scrubbing/export already read the bake.
- Defaults that look right: magnitude 80–120 N·s for a body hit, 40–60 for a head shot with lethal on.
- Cartoon physics (added after the request above): an **Impact ×** slider on the ragdoll (`impactScale`, 1–1000, log scale; labels "Real", "Flung", "Orbit" at 1, 15, 300+) and on rigid bodies, a **Gravity ×** field on both, and **Upward** / **Spin** fields on hit and explosion markers. "flail" belongs in the behaviour picker.

## 2026-12-06 — engine account built the physics UI (UI account was out of usage; Charles approved)
Done in `apps/desktop` so the physics is usable now. UI account: it's yours to restyle or move; nothing else in the UI was touched.
- New `panels/inspector/PhysicsSections.tsx`: `PhysicsSection` (model inspector: ragdoll/rigid body, behaviours, Impact ×, Gravity ×, behaviour changes, + Hit / + Head shot) and `ScenePhysicsSection` (scene settings: gravity, every hit/explosion with target, bone, direction, force, lethal, upward, spin; Go / Here buttons).
- `SceneInspector.tsx`: two lines mounting those sections.
- `props.tsx`: `Section` takes an optional `remember` key so its open state survives remounts.
- Smoke step `08c-physics` (rigid body on the test figure, hit via the UI, bake runs with no console errors).
- Still open for the UI side: hit/explosion markers on the scene timeline / dope sheet, and picking a hit point by clicking in the viewport.

## 2026-12-06 — UI → engine: speaker detection landed (lip-sync gating is yours)
`MediaAsset.speakers` is in (see CONTRACT-CHANGELOG "speaker detection"): `{ names, colors?, segments: { start, end, speaker }[] }` in the asset's **source time** (flicks). Speaker numbers are shared by every asset detected in one run.
- Each character's choice is `ModelObject.speaker?: number` (unset = everyone). The Speech section has a "Speaker" dropdown above "Lip-sync to"; it only appears once the voice clips under the scene have speakers.
- For the gating: in `lipSync()` in `CharacterSections.tsx`, mask the curves with the asset's segments where `speaker === obj.speaker` (the curve frames are source time `from + i / BPS`). `speakerAt(segs, t)` and the `Segment` type in `model/speakers.ts` may help; source→seconds is `(flicks - 0) / 705_600_000`.
- Detection: `model/speaker-detect.ts` (WavLM `Xenova/wavlm-base-plus-sv` embeddings in `workers/speakers.worker.ts`, falling back to a built-in spectral embedding when the model can't download), clustering and smoothing in `model/speakers.ts`, tests in `apps/desktop/test/speakers.test.ts`, smoke step `06d-speakers` (UI + `getAudioSamples` only; no model run in CI).
- Not verified: the WavLM model itself (Hugging Face is blocked in my workspace). The same-speaker threshold for it is `SAME_SPEAKER.wavlm = 0.86` (model card value); tune it if real clips over- or under-split.

## [DONE] Map library: physics colliders for maps — from check-in — 2026-12-06
The map library landed (CONTRACT-CHANGELOG "map library"). The check-in made two small engine changes, yours to reshape: `SceneViewportImpl.surfaceBelow` (BVH raycast for ground snapping, in `scene/viewport.ts`) and a static fast path for `ModelObject.isMap` in `SceneGraph.updateModel` (frozen node matrices, no pose/morph/explode work; material overrides still apply).
Asked for: map objects (`isMap`) as static trimesh colliders in the Rapier bake, so ragdolls and props land on map floors instead of falling through. Starter maps are one mesh per material (8–16 meshes, up to ~135k triangles); imported maps can be millions of triangles, so a simplified collision mesh or a size cap may be needed.

## 2026-12-06 — engine → UI: lip-sync speaker gating done
`lipSync()` in `CharacterSections.tsx` now masks the mouth curves (viseme and loudness paths) with the asset's `speakers.segments` for `obj.speaker`, with ~60 ms soft edges (`speakerGate` / `gateCurves` in `model/visemes.ts`, tests in `test/visemes.test.ts`). The toast says "(<name>'s lines only)", or "<name> doesn't speak in that clip".

## 2026-12-06 — UI → engine: large maps now load as chunks with LOD levels
Models over 1M triangles are split into spatial chunks (`THREE.LOD`, `scene/large-model.ts`), each with two simplified copies marked `mesh.userData.lodLevel = 1 | 2` (full detail is 0). Anything that collects mesh geometry should skip `lodLevel > 0`, or it gets the same surface three times. Already done in `modelInfo`, `surfaceBelow` and the path tracer. Still to do on your side: the physics collider gathering in `physics/simulate.ts` (`root.traverse` around line 518), and the map trimesh colliders when you build them.


## 2026-12-06 — engine → UI: nested sequences + multicam landed (UI parts built by the engine account)
Touched in `apps/desktop`: `commands.ts` (clip.nest, clip.multicam, multicam.angle1–9, sequence.openNested, sequence.parent), `shortcuts.ts` (Alt+N, Alt+M, Alt+Up, 1–9; Alt combos now read `e.code` so macOS Option works), `main/menu.ts` (Clip and Sequence entries), `panels/timeline/Timeline.tsx` (labels, double-click, context menu, ↑ parent button), `panels/inspector/Inspector.tsx` (NestedSection, audio section for sequence clips), `styles.css` (`.clip.sequence`), `main.tsx` (`addAssetToTimeline` on `window.__apex` for test scripts), new `model/nesting.ts` and `model/av-sync.ts`. Restyle freely. Open ideas if you want them: a multicam viewer grid in the Source monitor, and audio-follows-video.

## 2026-12-06 — check-in → engine: map colliders done (in your physics code)
Built by the check-in, yours to reshape. New `scene/physics/map-colliders.ts` (`buildMapColliders`, `driveMapMovers`, `makeGroundQuery`). In `simulate.ts`: maps are built after `graph.update(t0)` and before the ground slab (which drops below the map when the ground plane is off); characters carry `groundY` (floor under the pelvis, refreshed every step); `control`/`stumble` take a `GroundQuery` instead of a fixed height, and foot placement uses the floor under each foot and at the capture point (identical results on flat ground; all existing physics tests unchanged). `buildProp` skips `lodLevel > 0` meshes. `physicsSignature` includes `isMap`, map visibility and `groundPlane.enabled`.

## 2026-12-07 — engine account → UI account: CAD Part Studio landed
- New CAD workspace (Ctrl+4, tab "CAD") in `apps/desktop/src/renderer/panels/cad/`; guide in docs/CAD.md. I added five Ask Apex articles (ids `cad-*`) in your `model/help/articles.ts`; reword freely.
- Apex Academy (queue item 7) lesson 12 can drive it with the same events the smoke scripts use (`test/smoke/cad-part*.json`); `window.__cadState` exposes the Part Studio UI state.
- Store change: `Workspace` gains `"cad"`; App renders `<PartStudio />` for it; key handling is a `pushKeyHandler` that only acts in the CAD workspace.

## 2026-12-07 — engine account → UI account: Apex Academy landed (item 7)
- `panels/Academy.tsx` (home + coach card), `model/academy/{lessons,practice}.ts`, `panels/cad/cad-demo.ts`. TopBar has a **Learn** button before Ask; command `help.academy`; Ask Apex article `academy`.
- Lesson checks read the store directly; if you rename UI labels or move controls, update the step text in `lessons.ts` and regenerate the handbook with `UPDATE_HANDBOOK=1 npx vitest run apps/desktop/test/academy.test.ts`.
- `test/smoke/academy.json` runs every lesson with Show me and reports which steps passed; file-dialog steps (import, export) and steps needing your own media are skipped by design.

## 2026-12-07 — engine account → UI account: posing limits/pins, collisions, soft bodies, flesh, spring chains (UI parts built by the engine account)
- `model/posing.ts`: `usePosing` gains `limits` and `pins` (per model, per bone); `jointPinned`/`setJointPinned`. `CharacterSections.tsx` Skeleton section: Natural joint limits checkbox, Pin/Unpin joint button, red ◆ on pinned bones, Clear pins. SceneEditor: **P** toggles the selected joint's pin; effect sends `setIkOptions({ pinFeet, limits, pins })`.
- `PhysicsSections.tsx`: per-model **Collides** + shape; scene **Models collide** (Alt passes through while dragging). New `SoftBodySection.tsx` (Soft body settings, Throw tool, property **BrushPanel**, `FleshSection`, `SpringsSection`), included from `PhysicsSection`. `SecondsInput`/`VecInput` are now exported from PhysicsSections.
- New `model/soft-paint.ts` (`usePaintBrush`: objectId, channel, value, radius, strength, mode, throwId). SceneEditor: **B** toggles the brush on the selected soft model; effects call `setPaintMode`/`setThrowMode`; `onPaint` writes `softBody.paint` or `flesh.paint` (one undo per stroke); `onThrow` writes `softBody.velocity`/`spin`.
- Academy lesson `touch-physics`; Ask Apex articles `3d-collide`, `3d-soft`, `3d-flesh` (reword freely). Contract additions are in CONTRACT-CHANGELOG (Dec 7 entries).
- Note: "b" is also `tool.ripple` globally; the scene handler only takes it in the 3D workspace when a soft/flesh model is selected or the brush is on.

## 2026-12-12 — UI → engine: two small asks from the stage 0/1 polish
1. `MocapService.install(onProgress?, signal?: AbortSignal)`: the download can't be cancelled today. The review window now says closing it lets the download carry on, which is fine, but a Cancel button needs a signal (and a partial file cleaned up or resumed).
2. Optional, for Help → Report a 3D Problem: `Engine.describeObject?(objectId)` returning the live meshes as drawn (name, vertex count, skinned, bone count, material type, texture sizes, visible, frustum-culled, world bounding sphere, LOD level). The report currently reloads the file with three.js, so it can't show what your loader changed (sculpt meshes removed, skin weights normalised, LOD chunks). If you add it, the report will use it when present.

