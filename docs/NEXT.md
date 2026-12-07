# Work queue (read this first in every scheduled check-in)

Owner: this repo is built by Claude for Charles. The editor list comes first, then the CAD work. Charles's PC is not available for testing; skip the Apple developer certificate.

## Standing permissions from Charles (Dec 5, 2026)
- Download free CC0/CC-BY test models, rigs and animations (GitHub sources), kept in the workspace for testing.
- Add npm packages with permissive licences (MIT, Apache, BSD).
- Publish every build as a GitHub pre-release.
- Read-only use of his Chrome (new tabs only; no sign-ins, posts or purchases).
- Labels must be sentence case, never all caps.

## Done
- Dec 7 (engine account, live): spring chains (hair, ponytails, straps, tails; detected by name or any selected bone) — droop, swing, settle, collide with the body and other models; Academy lesson "Things that touch, squish and swing" and Ask Apex articles (collisions, soft bodies, flesh/hair). Tests: springs.test.ts, e2e-springs (Xbot arm as a loose chain). Known limits: flesh/springs don't follow ragdolls yet; soft-body bakes take a few seconds per object.
- Dec 7 (engine account, live): soft flesh on rigged characters — painted regions wobble when the body moves and dent when moving things hit them (fists, props, other characters; not the floor), always springing back; shown as a blend shape so it rides the GPU skinning. Not yet on ragdolls. Tests: flesh.test.ts (punch dent >8 mm and back within 1 mm, arm wobble settles), e2e-flesh (Xbot: displayed face 14 mm dent, recovers exactly). Next: hair / loose-part spring chains.
- Dec 7 (engine account, live): soft bodies (XPBD lattice embedding any mesh: solid volumes and thin surfaces, stiffness/jiggle/memory/volume, strain-limited so floppy things bend instead of stretching), property brush with heat map (paint/smooth/fill/erase, one undo per stroke), drag-to-throw tool, hits push soft bodies locally. Tests: softbody.test.ts (pizza on a table edge, jelly with/without memory), e2e-soft. Next: soft flesh on characters (punch dents, jiggle), hair chains.
- Dec 7 (engine account, live): collisions between all models — viewport drags stop at contact and slide (Alt passes through), pose pulls stop limbs at other models and the floor, physics bake treats every plain model as a moving collider (skin-sized capsules on bones). Inspector: Collides + shape per model, Models collide per scene. Tests: collisions.test.ts, e2e-collide. Next: soft bodies + property brush.
- CAD phase 3, part 2 (Dec 7, check-in): drag mated parts in the assembly view. The grabbed point follows the cursor as closely as the mates allow; the mates from the part to the ground and every mate on a loop with them take new values (contract `dragAssembly`: constrained Gauss–Newton with the loop residuals as KKT equality constraints, capped steps so a drag stays on its branch, a light pull to the start values for redundant chains, limits held; ~1–2 ms a pointer move). Keyed mates get a key at the playhead; one undo step. Tests: 5 contract cases (hinge incl. off-circle and limits, slider projection, two-link reach along a path keeping the elbow side, four-bar coupler drag lands on the nearest coupler-curve point with the loop closed, null cases) and smoke step `asm6-drag-mates`. Ask Apex and docs/CAD.md updated.
- Installers (Dec 7, check-in): the macOS job moved to the Intel runner pool (`macos-15-intel`; the arm64 pool failed to pick it up for builds 82–92, so no build since 81 has a dmg). It still builds both arm64 and x64 apps (no native node modules). Re-runs now publish as `build-<n>.<attempt>` instead of failing on the first attempt's tag (that's what made build 91's re-run red). Check the next run's macOS job.
- Dec 7 (engine account, live): natural joint limits for posing (swing/twist ranges per joint; knees and elbows fold one way; the solver picks the natural bend plane) and pin/unpin any joint (P, Inspector, red diamonds). Tests: ik.test.ts, e2e-ik (fuzz: 120 random pulls, 0° over range). Next: toggleable collisions between models; paintable soft-body stiffness (plan first).
- Dec 7 (engine account, live): talk motion for faceless characters; face coverings (rigid helmets/visors, soft balaclavas with transferred blend shapes); full-body motions (stand up / sit down cross-legged) and speech-driven hand gestures via an FK aim solver; pull/push IK posing (Move on a joint, feet pinned or free). Next: per-joint angle limits for IK.
- Installers (Dec 7, check-in): builds 82 and 83 published nothing because GitHub's macOS arm64 runners were too busy to pick up the macOS job ("not acquired by Runner … capacity constraints"), which blocked the release job. The release now publishes whatever built as long as the Windows installer is there, and the notes name the missing platform.
- CAD phase 3, part 1 (Dec 7, check-in): cylindrical, planar and ball mates (each motion keyable, with limits; sphere faces give ball connectors) and closed-loop solving. Loop-closing mates are satisfied by Levenberg–Marquardt over the free motions on the loop; keyed or **Drive** mates keep their values; continuation from the rest pose keeps a linkage on its branch, cached for a single driver (~0.1–0.5 ms a frame); nudged restarts handle straight, unfolded starts; DOF subtracts the loop rank (four-bar = 1). Workspace: six mate buttons (Shift+C/P/B), a field per motion, Drive checkbox and right-click, loop hint on the closing mate, solved values stored back (`settleLoops`), 3D Inspector and dope sheet key every motion. Academy lesson "A moving linkage" (Show me passes for every step); Ask Apex article "Build a linkage". Tests: contract (four-bar vs closed form over a full turn, slider-crank vs formula, branch, order independence, conflicts), app (revolved sphere, ball mate, keys, settleLoops), smoke step `asm5-linkage`. Guide: docs/CAD.md.
- CAD assemblies v1 (Dec 7, check-in): "+ Assembly" in the CAD workspace. Insert Part Studio instances (first is fixed, later ones placed clear and draggable while free); fastened, revolute and slider mates picked on flat faces, cylinders and round or straight edges (connectors inferred exactly from the kernel mesh), flip, values with limits, live preview, DOF and conflict status. Mate values keyframe on the assembly's own animation strip (play, scrub, key ticks). Exact assembly STEP (one named product per instance, read back) and STL. Send to 3D links the scene object to the mates (`ModelObject.assembly`), so the engine moves each part at scene time; the 3D Inspector's Mates section and the dope sheet key them. Shared solver in the contract. Tests: contract solver, connectors on real geometry, kernel export, STEP → scene graph end to end, UI smoke `test/smoke/cad-assembly.json`. Guide: docs/CAD.md. Also fixed `run-check.mjs` (worker bundles now get the ?url plugin, so the CAD worker's wasm no longer breaks every browser e2e).
- Apex Academy v1 (Dec 7): Learn button / help.academy; 25 lessons in 10 tracks, basic to pro (workspaces → cutting → sound → titles/layers/captions → keyframes/speed → effects/looks/transitions/masks → 3D scenes/cameras/characters → CAD → export/4K HDR → nesting/multicam → capstone). Generated practice projects (shot cards + 120 BPM music bed), a coach card that checks the real project state and advances by itself, Show me for every step that doesn't need your own file, saved progress, Ask Apex article. Written version: docs/HANDBOOK.md (generated from the lessons; a test keeps them in sync).
- CAD Part Studio v1 (Dec 7): Onshape-style sketches with a constraint solver, extrude/revolve/fillet/chamfer/shell/hole/pattern on OpenCascade, exact STEP (mm/in, verified by read-back) and STL export, mass properties, Send to 3D. Guide: docs/CAD.md
- Final integration check (Dec 7): CI, unit, smoke and every headless e2e on both GPU paths pass; full in-app workflow exports a verified MP4. Fixed WebM black frames, decoder fallback, protocol range/MIME. Report: docs/INTEGRATION.md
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

- Nested sequences + multicam (Dec 6, engine account; UI built too while the UI account was busy):
  - Contract: `SequenceClip` (type "sequence": `sequenceId`, `sourceIn`, linked video/audio streams, optional multicam `angle`), `Sequence.multicam`.
  - Engine: a nested sequence renders as one layer (its own plan composited to a texture on WebGPU and WebGL2, at displayed size), so the outer clip's transform, crop, opacity, effects and transitions apply to the whole nested picture; the mixer mixes nested audio through a child mixer; export waits for nested PCM; self-nesting is ignored; editing a nested sequence redraws the parent.
  - UI: Clip → Nest Selection (Alt+N), Create Multicam Clip (Alt+M; syncs cameras by their sound, falls back to timeline spacing), keys 1–9 cut to that camera at the playhead (also during playback; the sound stays one clip), double-click / Open Sequence, ↑ parent button and Alt+Up, Inspector "Multicam" angle buttons and "Nested sequence" section, right-click camera list. Alt shortcuts use the physical key, so they work with macOS Option.
  - Tests: `packages/engine/test/nesting.test.ts`, `apps/desktop/test/nesting.test.ts` (nest, multicam stacking, sync offsets, angle cuts, clap sync), `tools/headless/e2e-nested.ts` (both compositors). Checked in the app: three clap-synced cameras landed at the expected offsets and cut correctly; a nested solid + title scaled/rotated as one picture.
  - Not done: a multicam viewer grid (all angles at once) and audio-follows-video switching.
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

- Speaker detection (Dec 6, UI account; engine-account handoff): Captions → Speakers ("Detect speakers", Auto or 1–6 speakers; rename, recolour, merge). Energy speech detection → WavLM embeddings (`Xenova/wavlm-base-plus-sv`, spectral fallback offline) → cosine k-means with silhouette + same-voice merge → segments smoothed under 0.5 s. Stored as `MediaAsset.speakers`; captions split and coloured by speaker; 3D Speech section has a per-character "Speaker" (`ModelObject.speaker`), and lip-sync follows only that speaker (engine account). WavLM path untested in the UI account's workspace (Hugging Face blocked there).
- Ask Apex (Dec 6, UI account; Charles: "not a real LLM, just a smarter search engine", explain and operate): F1, Ctrl+/ or the Ask button in the title bar. Local search (`model/help/search.ts`): stemming, editing-vocabulary synonyms as concepts (each scores once, through its best term), typo correction (Damerau-Levenshtein), BM25 over title/keywords/body, phrase and coverage bonuses, troubleshooting detection. Indexes ~60 articles (`model/help/articles.ts`, every feature and common problem, with action buttons) plus every command, effect, look and asset category as "Do it" items (Enter runs the first). Problem questions run project checks (`model/help/diagnostics.ts`: offline media, disabled/hidden/transparent clips, scenes without camera or light, muted/solo/silent audio, WebGL fallback, heavy media without proxies, heavy effects/scenes, no NVENC, slow path-trace settings, VFR and frame-rate mismatch, texture errors, recent errors from `model/help/error-log.ts`) with one-click undoable fixes. Tests: `apps/desktop/test/ask-apex.test.ts` (20 real phrasings, typos, problems, every action/check exists); smoke 06e/06f. When adding a feature, add an article (the test checks its commands, tabs, effects and checks exist).
- Asset browser (Dec 6, UI account): 3D editor → Assets tab. Searches Sketchfab (public API) for downloadable CC0 / CC-BY models in 28 military categories (weapons, vehicles, aircraft, gear, props, rigged soldiers), sorted by likes / staff picks / newest; hides age-restricted, non-CC0/CC-BY and likely game-ripped uploads (`model/assets.ts`, `looksRipped`). "Realistic" (default on, per Charles: no fake or weird models) also hides stylised/low-poly/toy/sci-fi/fantasy/WIP models (`looksStylized`) and anything under a per-category triangle minimum (`REALISTIC_MIN_FACES`: weapons 8k, vehicles/aircraft 40k, gear 6k, soldiers 15k), sent to Sketchfab as `min_face_count` too. Downloads with Charles's own API token (stored encrypted via safeStorage; never sent back to the renderer), re-checking the licence on the model page first, into Documents/Apex Edit/Asset Library/<category>/<name (uid)>/ with asset.json and thumbnail, then adds it to the scene. "Copy credits" (project or whole library) makes CC-BY attribution text. Main side: `src/main/sketchfab.ts`; smoke steps 08f/08g run the whole flow against `test/smoke/sketchfab-fixture.json` (APEX_SKETCHFAB_MOCK). Not verified against live Sketchfab (blocked in the UI account's workspace).
- Map library, part 2 (Dec 6, UI account):
  - Sun shadows fitted to the camera view every frame (`scene/shadow-fit.ts`): view slice clipped to the scene, casters behind the view included, texel-snapped, 2048 or 4096 maps. Before this, directional shadows covered a fixed 10 m box.
  - Map thumbnails: `Engine.renderModelPoster(id, w, h, { framing: "map" })`, a closer three-quarter aerial with sun and shadows (the Maps tab uses it; "Render new thumbnail" refreshes old ones).
  - Large models (over 1M triangles) load as spatial chunks with two meshoptimizer LOD levels (`scene/large-model.ts`); lower levels are `userData.lodLevel > 0` and are skipped by triangle counts, snapping and the path tracer. `e2e-bigmap.ts`: a 1.6M-triangle map draws 0.54M triangles at eye level, frame time halved, snapping exact.
  - Starter maps v2: tiling detail textures generated from noise (`starter-maps/textures.ts`: sand, grass, asphalt, concrete, plaster, brick, bark, wood, rock, tile; albedo detail, normal and roughness maps, world-projected UVs), and closed doors as posable "Door n" parts (building fronts, interior offices). Map objects accept poses on named parts, so a door can be keyed open (`e2e-maps.ts` swings one 90° and back).

- Map library, part 3: physics (Dec 6, check-in):
  - Maps (`isMap`) collide in the physics bake as fixed triangle meshes (`packages/engine/src/scene/physics/map-colliders.ts`): two-sided internal-edge fixing so bodies don't catch on seams between floor triangles, degenerate triangles dropped, LOD copies (`lodLevel > 0`) skipped (also in rigid-body prop shapes now). Maps over 4M triangles collide with their first simplified level, with a warning.
  - Keyed map part poses (a door swinging, a lift) become kinematic bodies that push and carry what touches them.
  - Stumbling reads the real floor: under the pelvis, under each foot and at each catch-step target (raycasts), so characters stagger and fall on roofs, upper floors and stairs. Steps up clear the rise.
  - With the ground plane off (as maps leave it), the safety slab sits 1 m below the lowest map point, so terrain under the old plane height stays solid.
  - Bake signature now includes `isMap`, map visibility and the ground plane's on/off state.
  - Tests: five new cases in `packages/engine/test/physics.test.ts` (roof landing, stumble on an upper floor, a keyed lift carrying a crate, terrain below a disabled plane, LOD skipping + stairs heights) and `tools/headless/e2e-mapphysics.ts` on the desert compound (WebGPU and GL=1): a soldier hit on the 6.5 m roof steps 1.15 m and collapses on the roof, a lethal head shot drops onto the courtyard, a crate lands on the 3.22 m upper floor, a limp body lands on the outside stairs. Bake 1.1 s for 64k map triangles; 1.6M triangles build in ~3 s.
  - Not done: map colliders are rebuilt on every re-bake (a few seconds for multi-million-triangle maps); caching them across bakes would help heavy imported maps.

## Quality bar for 3D (Charles, Dec 5)
3D renders must reach the look of cinematic YouTube animation (Russian Badger / Operator Drewski style): physically based materials at full texture resolution, soft shadows, image-based lighting, depth of field, motion blur, bloom and filmic tone mapping. Never downscale user textures. Charles named the newest Operator Drewski video as the near-exact target. If he sends reference stills, save them in docs/reference/ and compare renders against them.

## Claims (avoid duplicate work)
A live session and the 6-hourly check-ins both work from this queue. Before starting an item, add a line here with `CLAIMED <item> by <live session|check-in> <UTC time>`, then commit and push it at once. If an item is claimed and the claim is less than 8 hours old, skip to the next item. When an item is done, remove its claim.

## Next, in order
Read docs/REFERENCE-STYLE.md first. It describes the target look and edit style (Operator Drewski / TheRussianBadger Arma 3 videos).
2. Character animation, part 2: spectral visemes done (see Done). Verified Dec 7 on three rig families without his model (ARKit facecap, Ready Player Me/Oculus visemes, VRM 1.0/VRoid; `e2e-visemes.ts?model=`). Left: a final check on Charles's own face rig when he attaches it.
   Original brief (Dec 6):
   - keyframe every bone from the toes to the fingers: a bone tree, rotate gizmo on the selected bone, mirror and copy pose
   - a face/mouth system: morph targets/blend shapes, a jaw bone fallback, audio-driven lip-sync
   - expression presets for emotion on unmasked models
6. CAD phase 3 (more mates, closed loops, the Academy lesson and dragging mated parts done, see Done). Left: subassemblies (an assembly inserted as an instance), gear/rack and screw relations between mates.
7. Apex Academy follow-ups: a lesson on your own multicam footage once there's a sample with two cameras; more capstones (thermal/NVG look, 3D shot). v1 is done (see Done).
5c. Badger-style compositing (from docs/research/badger-analysis.md, Dec 7): text behind the subject (matte from 3D character alpha or person segmentation on footage); sticker/glow outline around a subject with a tracked name label; "Screen" 3D prop that shows any image/clip (signs in hands, TVs, phones, whiteboards), attachable to a bone; list-card, GOOD/BAD NEWS split-card, strike-through and date-label templates; PIP-with-border preset; "pose per beat" (stepped whole-pose keys on markers).

## How to verify before pushing
- `npm run typecheck && npx vitest run`
- `cd packages/engine/tools/headless && node run-check.mjs e2e.ts 150000` (and `GL=1` for WebGL2). Test media goes in `www/media` (see `packages/engine/HANDOFF.md`). The "played ~1.5 s" check is wall-clock based and can fail under load; rerun before suspecting playback.
- Map physics: `node run-check.mjs e2e-mapphysics.ts 600000`; needs `www/media/Soldier.glb`.
- Tracking: `node run-check.mjs e2e-track.ts 120000` (and `GL=1`); it needs `track.mp4` (commands at the top of the file).
- 3D shots: `node run-check.mjs e2e-shots.ts 800000` (and `GL=1`); it needs `www/media/Soldier.glb` (curl command at the top of the file) and prints `"ok": true`.
- Browser e2e needs `npm i --no-save puppeteer-core` once per fresh workspace.
- `cd apps/desktop && npm run build && xvfb-run -a npm run smoke`
- Push `main`, then `git push origin main:ui main:engine`. The Installers workflow publishes a `build-<n>` pre-release. To find the newest one, use `gh api 'repos/claudeforwork121-create/apex-edit/releases?per_page=30' --jq 'sort_by(.created_at) | last | .html_url'`, because the API's default order isn't chronological.
