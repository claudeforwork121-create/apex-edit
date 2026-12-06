# Work queue (read this first in every scheduled check-in)

Owner: this repo is built by Claude for Charles. The editor list comes first, then the CAD work. Charles's PC is not available for testing; skip the Apple developer certificate.

## Done
- History panel + crash recovery, media bins, audio mixer + volume rubber bands, title templates, speed ramps
- Masks: the engine effect `utility.mask` (rectangle, ellipse, pen path, feather, expansion, invert) with e2e checks on WebGPU. The WebGPU auto-layout bug that hit effects not using every binding is fixed in `wgslEffect` / `wgslTransition`.

- Real 3D files from Charles verified: a binary STL (40x40 aluminium profile, 13,404 triangles) and a skinned FBX (Halo Mark IV armor, 54k triangles, 4 materials). Loose PBR maps in a sibling `textures/` folder are matched to materials by name (`src/scene/texture-sets.ts` plus main-process `findTextures`) and downscaled to at most 4096 px. `tools/headless/e2e-model.ts` renders the model; it needs the files linked into `www/media`.

## Next, in order
1. Masks UI: a Masks section in the Inspector (add, remove, shape, feather, invert) and on-monitor handles to drag the center, size and path points.
2. Motion tracking: a point/region tracker that writes position keyframes to a clip transform or mask center.
3. Nested sequences + multicam.
4. Captions: a captions track, local Whisper transcription (FFmpeg whisper filter; model downloaded on first use), SRT import/export, burn-in styling.
5. HDR preview + checks against USDZ/VOX/STEP samples (STL and FBX are done).
6. Final integration check: typecheck, all tests, browser e2e (WebGPU and `GL=1` WebGL2), Electron smoke under xvfb, CI and installers green.
7. CAD Part Studio on OpenCascade: feature tree, constrained sketches, extrude, revolve, sweep, loft, fillet, chamfer, shell, booleans, patterns, mirror, holes, variables, STEP/STL export, send-to-3D-scene. Then assemblies with mates. No drawings, sheet metal or FeatureScript.

## How to verify before pushing
- `npm run typecheck && npx vitest run`
- `cd packages/engine/tools/headless && node run-check.mjs e2e.ts 150000` (and `GL=1` for WebGL2)
- `cd apps/desktop && npm run build && xvfb-run -a npm run smoke`
- Push `main`, then `git push origin main:ui main:engine`. The Installers workflow publishes a `build-<n>` pre-release.
