# Work queue (read this first in every scheduled check-in)

Owner: this repo is built by Claude for Charles. The editor list comes first, then the CAD work. Charles's PC is not available for testing; skip the Apple developer certificate.

## Standing permissions from Charles (Dec 5, 2026)
- Download free CC0/CC-BY test models, rigs and animations (GitHub sources), kept in the workspace for testing.
- Add npm packages with permissive licences (MIT, Apache, BSD).
- Publish every build as a GitHub pre-release.
- Read-only use of his Chrome (new tabs only; no sign-ins, posts or purchases).
- Labels must be sentence case, never all caps.

## Done
- History panel + crash recovery, media bins, audio mixer + volume rubber bands, title templates, speed ramps
- Masks: the engine effect `utility.mask` (rectangle, ellipse, pen path, feather, expansion, invert) with e2e checks on WebGPU. The WebGPU auto-layout bug that hit effects not using every binding is fixed in `wgslEffect` / `wgslTransition`.

- Text and motion:
  - Typewriter reveal on text clips.
  - Title templates "Slam word" and "Typewriter transcript".
  - "Animate In/Out" presets on every visual clip: pop, slam, slides, fade, punch-in zoom, zoom out.
- Captions tab:
  - Transcribes locally with Whisper (transformers.js; WebGPU with a WASM fallback; model downloaded once from Hugging Face; ONNX Runtime wasm shipped in `out/renderer/ort`).
  - Styles: punch word groups, punch upper case, one word at a time, classic subtitles. Per-speaker colours.
  - SRT import/export.
  - Captions are text clips on a "Captions" track.
  - NOT YET VERIFIED: a full transcription run. The sandbox can't reach huggingface.co; check on a real machine or in CI.
- Looks: a "+ Look" menu adds editable effect stacks (night vision white/green, binocular and quad tube, thermal white-hot/black-hot, red alarm, sodium-light night, military daylight), built on the new Gradient Map and Scan Lines effects. `tools/headless/e2e-looks.ts` renders all of them.
- Halo punch test (`tools/headless/punch-render.sh`): bone-keyframed punch with a camera rigidly attached to the fist, rendered through the engine.
- Masks UI: a "+ Mask" menu in Effects (ellipse, rectangle, pen path, night-vision binocular and quad tube), shape-aware parameters, and handles on the program monitor (drag the centre, corners and points; Shift-click an edge to add a point, Alt-click to remove one).
- Rigid bone attachment: scene objects can attach to a bone or part of a parent model (`parentBone`, optional `keepLevel`) for cameras locked to a rifle or a vehicle. Non-looping animations now hold their last frame.
- Real 3D files from Charles verified: a binary STL (40x40 aluminium profile, 13,404 triangles) and a skinned FBX (Halo Mark IV armor, 54k triangles, 4 materials). Loose PBR maps in a sibling `textures/` folder are matched to materials by name (`src/scene/texture-sets.ts` plus main-process `findTextures`) and loaded at full resolution and bit depth (no downscaling, per Charles); 16-bit normal maps decode in a worker into half-float textures. `tools/headless/e2e-model.ts` renders the model; it needs the files linked into `www/media`.

- Motion tracking (Dec 6): point/region tracker in Inspector → Tracking. Writes position keyframes to another clip, a mask centre or pen path, or stabilises the clip; smoothing option. Accuracy: 0.003 px on synthetic motion (unit tests), 0.03 px on real H.264 (`tools/headless/e2e-track.ts`, WebGPU and WebGL2). The smoke test tracks an exported HEVC file and applies the track. New contract: `MediaClip.motionTracks`, `Engine.getSourceFrame`.
  - Later, if wanted: rotation/scale tracking from two points, and corner-pin (planar) tracking for screen replacements.

- Character animation (Dec 6, live session):
  - Skeleton section with a searchable bone tree. "Pose bones" puts the rotate gizmo on any bone, and clicking joint markers in the viewport selects bones.
  - Mirror to the opposite bone; copy, paste and paste mirrored pose; key the whole pose.
  - Face section: every blend shape gets a keyframable slider, plus expression presets that match ARKit, VRM, CC and Fcl names.
  - Lip-sync from a voice clip under the scene, using waveform peaks to build an envelope. It drives the jaw blend shape (plus a rounder secondary shape), or a jaw bone, or small head motion for masked models.
  - Body-language presets: nod, shake, tilt, shrug, talking gestures, point, look around.
  - Tests: `apps/desktop/test/posing.test.ts` and `packages/engine/test/character.test.ts`, which uses the RobotExpressive fixture (CC0).
  - `tools/headless/e2e-bones.ts` drives the real viewport: joint pick, gizmo on the bone, and a 30° drag reproduced within 0.03°.
  - Still to do:
    - test on Charles's Sketchfab male model with 50 blend shapes once he attaches it
    - visemes from the speech spectrum (the lip-sync is amplitude-only for now)
- Shot presets re-tested on Charles's Halo Mark IV (`tools/headless/e2e-shots-halo.ts`). The gun camera found Right_wrist and stays rigid within 2e-6 units through the punch, and the close-up keeps the head framed.
- Path-traced export (Dec 6, live session):
  - `Scene3D.render.pathTraced { enabled, samples, bounces }`, using three-gpu-pathtracer 0.0.27 (pinned: the last version with the WebGL path tracer; 0.0.29+ is WebGPU-only).
  - Exports and renderFrame are path traced; the viewport stays real-time.
  - The tracer gets real thin-lens DOF from the camera's DOF settings (aperture scaled by unitScale), and the ambient/hemisphere colours become a gradient environment when there's no HDRI.
  - Motion blur splits the samples across up to 8 shutter sub-frames. Sub-frames now accumulate in float (rasterised motion blur too).
  - Offline renders compile the tracer's shader synchronously, which is why `_compilePromise` is cleared.
  - Test: `tools/headless/e2e-punch-pt.ts` (`QS=pt=<samples> HASH=<frame>`).
- 3D shot tools, part 1 (Dec 6):
  - "Shots ▾" in the 3D viewport adds a preset camera on the selected model, placed from its live pose:
    - Gun-locked: rigid on the weapon or right-hand bone, behind and above it.
    - Vehicle-mounted: a plain child low on the right flank, looking forward.
    - Low tracking: 25 cm off the ground, rides the hips with the new ground-track mode (no gait bob), aims at the subject.
    - Close-up: 85 mm f/2. Focus and aim empties sit on the head bone (eyes on the upper third), and the camera ground-tracks the hips.
    - Facing comes from the left/right bone pairs, because rigs disagree on +Z/-Z.
  - Depth of field is now physically based: thin-lens CoC on a full-frame sensor, in metres via `unitScale`, applied as a tile-max-bounded gather on the linear HDR image. `focusTargetId` autofocus works now (it was ignored before).
  - Turning on DOF for a camera with a look-at target focuses on that target by default.
  - Fixed: two evaluations at the same scene time showed the bind pose. three.js's mixer skips unchanged values, and we reset bones each update. This affected held last frames, re-renders while paused, and two clips at the same scene time.
  - Tests:
    - `tools/headless/e2e-shots.ts` uses the Soldier.glb Mixamo rig and passes on WebGPU and WebGL2. It checks that the gun camera stays rigid on the hand, the close-up keeps the head framed, the low tracking camera holds its height exactly, and the background is ~15x softer with DOF while the eyes stay sharp.
    - The smoke test now adds a close-up shot.
  - New contract: `SceneViewport.getWorldPose`, `SceneObjectBase.groundTrack`.

- Spectral visemes (Dec 6): `apps/desktop/src/renderer/model/visemes.ts` — 60 fps spectra → formants F1/F2 pick ah/eh/ee/oh/oo, hiss picks s or f, short dips between loud speech close the lips (m/b/p), with coarticulation smoothing. Drives Oculus/RPM visemes, VRM vowels, CC visemes or ARKit shapes (both `mouthSmileLeft` and `mouthSmile_L` spellings); jaw-only models keep the loudness lip-sync. New optional engine call `getAudioSamples` (one asset's audio, mono, any rate) so lip-sync hears only the voice clip. Tests: `apps/desktop/test/visemes.test.ts` (formant-synthesised speech) and `tools/headless/e2e-visemes.ts` on three.js's FaceCap (52 ARKit shapes; renders a contact sheet).
- glTF decoders (Dec 6): meshopt and Draco geometry, KTX2/Basis textures (`src/scene/gltf-decoders.ts`, decoders bundled). KTX2 needs runtime code generation: Charles approved adding 'unsafe-eval' to the packaged app's CSP (Dec 6), and FaceCap now imports in the app. If the CSP lacks it, KTX2-only models fail with a clear "re-export with PNG/JPEG" message. Draco is untested inside the packaged app.
- Motion blur check (Dec 6): `tools/headless/e2e-motionblur.ts` sweeps a box at 75 px/frame through renderFrame and measures smear length (matches shutter × speed), energy conservation and stepping. Found visible copies with the fixed 8 sub-frames; the shutter now takes ~1 sub-frame per 1.25 px of on-screen motion (model box corners and every bone, through the moving camera), 8–64, path tracing up to 32. Passes on WebGPU and WebGL2; e2e-shots still passes (fast shots render slower, slow shots unchanged).
- 3D physics (Dec 6, engine account; UI built too while the UI account was out, with Charles's OK):
  - Rapier (`@dimforge/rapier3d-compat`), deterministic 240 Hz, baked at 120 Hz; scrubbing and export read the bake. Code in `packages/engine/src/scene/physics/`.
  - Active ragdolls for humanoid rigs (Mixamo/Unreal/VRM/Rigify/Biped names): behaviours animated, stumble (Bodycam-style catch steps → fall → writhe), limp, brace, protect head, writhe, flail; hits on bones, lethal head shots, explosions, behaviour changes over time.
  - Rigid-body props (box/sphere/capsule/convex/mesh); a prop striking a still-animating character hands it to physics.
  - Cartoon physics: `impactScale` on ragdolls and props (whole-body launches, past Rapier's 400 m/s cap via carried drift, so orbit works), `gravityScale`, upward kick and spin per hit.
  - UI: Inspector → Physics (per model) and Scene → Physics (gravity, hits, explosions). Smoke step `08c-physics`.
  - Tests: `packages/engine/test/physics.test.ts`; `tools/headless/e2e-ragdoll.ts` and `e2e-cartoon.ts` (`QS=?video` records MP4 frames).
  - Still open: hit markers on the 3D timeline, click-to-place hits in the viewport, Bodycam stumble tuning.

- HDR preview + format checks (Dec 6, UI account):
  - HDR preview: PQ/HLG sequences show in extended range on HDR displays (WebGPU `rgba16float` canvas with extended tone mapping; output transfer 4 = extended sRGB, 1.0 = SDR white) instead of being tone-mapped to SDR. HDR/SDR switch on the program monitor (only for HDR sequences; follows the display's `dynamic-range` media query). WebGL2 stays SDR. `Engine.setHdrPreview?`. Test: `tools/headless/e2e-hdr.ts`.
  - USD: three.js `USDLoader` now reads .usdz, .usd, .usda and binary .usdc (old `USDZLoader` kept as a fallback). Untested: a real binary .usdc (no sample yet).
  - `tools/headless/e2e-formats.ts` loads and renders USDZ (textured), USDA, two MagicaVoxel VOX files (one 359k triangles) and two STEP files (a cube and the CAx-IF AS1 assembly, 18 bodies with colours) through OpenCascade. All pass.
  - Zip import: Sketchfab-style .zip files import directly (best model per name, textures load with it).

- Speaker detection (Dec 6, UI account; engine-account handoff): Captions → Speakers ("Detect speakers", Auto or 1–6 speakers; rename, recolour, merge). Energy speech detection → WavLM embeddings (`Xenova/wavlm-base-plus-sv`, spectral fallback offline) → cosine k-means with silhouette + same-voice merge → segments smoothed under 0.5 s. Stored as `MediaAsset.speakers`; captions split and coloured by speaker; 3D Speech section has a per-character "Speaker" (`ModelObject.speaker`). Lip-sync gating is the engine account's (REQUESTS.md). WavLM path untested here (Hugging Face blocked).
- Map library, part 1 (Dec 6, check-in):
  - 3D workspace → "Maps" tab beside the Outliner: thumbnail grid, search (name, tags, description), tag chips, import any 3D model or .zip as a map (the file stays where it is; the library folder points at it), extra library folders, edit name/tags/description, re-render thumbnail. Library: `Documents/Apex Edit/Map Library`, one sub-folder per map with `map.json` (name, tags, model, spawns, suggested background/fog, practical lights, licence).
  - Six original CC0 starter maps, generated procedurally on demand (`model/starter-maps/`): desert compound, urban street, forest, airfield, office and warehouse interior, beach landing. Walkable buildings with doors and windows, spawn points that stand on the surface (unit-tested by raycast), one mesh per material (8–16 draw calls), 3k–135k triangles, built in under 0.5 s each.
  - "Add to scene" places the map locked and static (`ModelObject.isMap`), applies its look and lights, and turns off the built-in ground plane. Spawn points: "Move selection here" stands characters (by their feet) or cameras (at 1.7 m eye height) on the spawn, facing its way; "From selection" saves new spawns into map.json.
  - Ground snapping: the toolbar button or End drops the selection onto the surface below (BVH raycast, ~2 ms per query under software GL). Engine: `SceneViewport.surfaceBelow`, and map objects skip per-frame pose work with frozen node matrices.
  - Tests: `apps/desktop/test/maps.test.ts`, smoke steps `08d-maps`/`08e-maps-done`, and `tools/headless/e2e-maps.ts` (builds, exports, reloads and renders all six maps through renderFrame; checks snapping on real geometry; contact sheet in `www/uploads/maps-sheet.png`). Passes on WebGPU and WebGL2.

## Quality bar for 3D (Charles, Dec 5)
3D renders must reach the look of cinematic YouTube animation (Russian Badger / Operator Drewski style): physically based materials at full texture resolution, soft shadows, image-based lighting, depth of field, motion blur, bloom and filmic tone mapping. Never downscale user textures. Charles named the newest Operator Drewski video as the near-exact target. If he sends reference stills, save them in docs/reference/ and compare renders against them.

## Claims (avoid duplicate work)
A live session and the 6-hourly check-ins both work from this queue. Before starting an item, add a line here with `CLAIMED <item> by <live session|check-in> <UTC time>`, then commit and push it at once. If an item is claimed and the claim is less than 8 hours old, skip to the next item. When an item is done, remove its claim.
- CLAIMED 3 (nested sequences + multicam) by live session (engine account) 2026-12-06T19:45Z
- CLAIMED 4 (map library part 2: thumbnails, large-map LODs, map shadows, starter textures; not the physics colliders) by live session (UI account) 2026-12-06T22:40Z

## Next, in order
Read docs/REFERENCE-STYLE.md first. It describes the target look and edit style (Operator Drewski / TheRussianBadger Arma 3 videos).
2. Character animation, part 2: spectral visemes done (see Done). Left: test on Charles's face-rig model when he attaches it.
   Original brief (Dec 6):
   - keyframe every bone from the toes to the fingers: a bone tree, rotate gizmo on the selected bone, mirror and copy pose
   - a face/mouth system: morph targets/blend shapes, a jaw bone fallback, audio-driven lip-sync
   - expression presets for emotion on unmasked models
3. Nested sequences + multicam.
4. Map library, part 2 (part 1 is in Done). Do NOT download or bundle ripped game/franchise maps; Charles supplies maps he has rights to. Left, in order:
   - Physics: map geometry as static trimesh colliders in the Rapier bake. Today ragdolls and props fall through map floors (the smoke test strips physics from its figure for this reason).
   - Large maps: generated LODs (meshoptimizer simplifier, MIT) and per-chunk culling for maps over ~1M triangles; a load-time and frame-time check on a big imported map.
   - Sun shadows that hold up on 400 m+ maps (cascades or a shadow frustum fitted to the camera view).
   - Thumbnails from a closer three-quarter angle (the engine's model poster frames the whole bounds, so big maps look small).
   - Starter map detail: tiling PBR textures (sand, asphalt, plaster, bark) instead of vertex colour only, and interiors with doors that open.
5. Final integration check.
6. CAD Part Studio on OpenCascade, then assemblies with mates.

## How to verify before pushing
- `npm run typecheck && npx vitest run`
- `cd packages/engine/tools/headless && node run-check.mjs e2e.ts 150000` (and `GL=1` for WebGL2). Note (Dec 6): in the check-in workspace's Chrome for Testing 158, the engine decides H.264 can't be decoded, so "renderFrame exact frames" fails there. It fails the same way on the unchanged previous commit, so it's the browser build, not the code; every other e2e check passes.
- Maps: `node run-check.mjs e2e-maps.ts 600000` (and `GL=1`); needs no media. Test media goes in `www/media` (see `packages/engine/HANDOFF.md`). The "played ~1.5 s" check is wall-clock based and can fail under load; rerun before suspecting playback.
- Tracking: `node run-check.mjs e2e-track.ts 120000` (and `GL=1`); it needs `track.mp4` (commands at the top of the file).
- 3D shots: `node run-check.mjs e2e-shots.ts 800000` (and `GL=1`); it needs `www/media/Soldier.glb` (curl command at the top of the file) and prints `"ok": true`.
- Browser e2e needs `npm i --no-save puppeteer-core` once per fresh workspace.
- `cd apps/desktop && npm run build && xvfb-run -a npm run smoke`
- Push `main`, then `git push origin main:ui main:engine`. The Installers workflow publishes a `build-<n>` pre-release. To find the newest one, use `gh api 'repos/claudeforwork121-create/apex-edit/releases?per_page=30' --jq 'sort_by(.created_at) | last | .html_url'`, because the API's default order isn't chronological.
