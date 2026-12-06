# Engine hand-off (continue from here)

This is for the next Claude account picking up the **engine half** of Apex Edit. Read this file, then `STATUS.md`, `docs/CONTRACT.md` and `docs/HANDOFF-ENGINE.md`.

## Rules (unchanged)
- Work on branch `engine`. Only write inside `packages/engine/**`. Never edit `apps/desktop/**` or `packages/engine-stub/**`.
- Requests to the UI side go in `docs/REQUESTS.md`. Contract changes must be additive and logged in the changelog.
- `npm run typecheck` and `npm test` must pass before every push. CI also runs a headless Electron smoke test that **fails on any `console.error`**. Use `console.warn` for expected problems.
- End commits with:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  plus a `Claude-Session:` line for your own session.
- The app must work on **Windows, macOS and Linux**. Target hardware is an RTX 5070 with 32 GB RAM: 4K 120 fps real-time playback, and export at real time or faster.

## Where things are (`packages/engine/src`)
| Area | Files |
|---|---|
| Entry | `index.ts` (createEngine + module wiring), `engine/real-engine.ts` (implements `Engine`) |
| Main process | `main/*` (ffprobe, thumbnails, conform audio, proxies, encoders, fonts, vidstab, export sessions), `bridge/*`, `preload/*` |
| Media | `media/media-manager.ts` (import/relink/thumbs/waveforms/proxies/intermediates/openVideo), `media/demux/*`, `media/video-source.ts` (decode scheduler) |
| Render | `render/webgpu.ts`, `render/webgl2.ts`, `render/shaders.ts`, `render/plan*.ts`, `render/text.ts`, `render/lut-store.ts` |
| Playback | `engine/program-player.ts`, `engine/source-pool.ts`, `engine/timeline-resolver.ts`, `engine/offline-renderer.ts`, `engine/source-monitor.ts`, `engine/scopes.ts`, `engine/capabilities.ts` |
| Effects | `effects/video-effects.ts`, `effects/transitions.ts`, `effects/audio-effects.ts` (descriptors) |
| Audio | `audio/mixer.ts` (sample-exact, tested), `audio/dsp.ts`, `audio/pcm-cache.ts`, `audio/audio-engine.ts` (AudioWorklet output + A/V clock), `audio/driver.ts` |
| Export | `export/ffmpeg-args.ts`, `export/presets.ts`, `export/encoder-catalog.ts` (args are done and tested; the renderer-side exporter isn't written yet) |

## State at hand-off (2026-12-05, evening)
- The app runs the real engine. The smoke test passes with zero console errors.
- `tools/headless/e2e.ts` passes on **both** WebGPU (SwiftShader) and WebGL2 (llvmpipe). It covers:
  - Frame-exact `renderFrame`, including out-of-order and backward seeks.
  - Program seek, scopes, and 1.5 s of playback driven by the audio clock.
  - Audio meters, stop at the last frame, and reverse shuttle.
- Fixed since the first hand-off:
  - A decode-scheduler hang: a seek during the end-of-stream flush stopped pumping.
  - The end-of-sequence frame.
  - The WebGPU video import fallback: it now uploads through a canvas when `importExternalTexture` fails.
  - WebGPU `toBitmap`: it now reads back through a buffer.
  - The audio worklet now loads as a bundled `?worker&url` chunk, because the app's CSP blocks blob/data scripts.

## How to test in real Chromium
```
npm i --no-save puppeteer-core          # once
# test media (frame N has luma N*2+8; 440 Hz audio):
mkdir -p packages/engine/tools/headless/www/media && cd packages/engine/tools/headless/www/media
ffmpeg -y -f lavfi -i "color=c=black:s=1280x720:r=30:d=4,format=yuv420p,geq=lum='mod(N*2\,240)+8':cb=128:cr=128" \
  -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=4" -filter:a volume=4 \
  -c:v libx264 -crf 8 -g 30 -bf 2 -c:a aac -shortest test.mp4
ffmpeg -y -i test.mp4 -vn -ac 2 -ar 48000 -f f32le test.f32
cd ../.. && node run-check.mjs e2e.ts 60000   # needs /usr/bin/google-chrome; prints results or {timeout, progress}
# WebGL2 variant: in run-check.mjs, append ?gl to the check.html URL
```
- `e2e.ts` fakes `window.apex` and `window.apexEngine`, so no main process is needed.
- Update the hard-coded file sizes in `e2e.ts` if you regenerate the media (`stat -c %s`).
- Full app smoke test: `npm run build && xvfb-run -a npm run smoke -w @apex/desktop`. This needs the Electron binary: `node node_modules/electron/install.js`.

## Remaining work, in order
1. **Export** (`startExport`) as an `EngineModules.exporter` in `index.ts`:
   - For each frame, call `OfflineRenderer.renderThen(seq, t, scale, () => comp.readRaw(fmt, w, h, out, straightAlpha))`.
   - Stream the frames to main via `apex-engine:export-start`, then `export-data` sends with `export-drain` back-pressure, then `export-finish`. Raw pixel format comes from `rawInputFormatFor` in `export/ffmpeg-args.ts`. The main side `main/export-session.ts` is done.
   - Audio: run `AudioEngine.mixRange` into a temp f32 file with `write-temp`/`append-temp`, and pass `audioPcmPath`.
   - Pick the encoder with `resolveEncoder` against `getCapabilities().encoders`.
   - Report progress (preview about every 500 ms via `comp.toBitmap`) and support cancel.
   - Pipeline 2–3 frames of readback for speed.
2. **3D** as an `EngineModules.scenes` (`SceneModule` interface in `real-engine.ts`):
   - Three.js loaders for every `Model3DFormat` (occt-import-js for STEP/IGES, @pixiv/three-vrm), and `inspectModel` returning `Model3DInfo`.
   - Unit tests for STL/OBJ/glTF fixtures (required by HANDOFF-ENGINE.md).
   - A `SceneProvider` that renders scene3d clips to an OffscreenCanvas bitmap.
   - A `SceneViewport` built on OrbitControls/TransformControls: picking, gizmo, snap, shading, grid, camera view.
   - `renderThumbnail` and `modelPoster`.
3. **`npm run fetch-resources`**: a script in `packages/engine/scripts/` that downloads a per-platform FFmpeg with NVENC/QSV/AMF/VAAPI (BtbN builds for Windows/Linux, a static build for macOS) into `resources/ffmpeg/`, checked against the publisher's checksums. Then add the script entry to `packages/engine/package.json`.
4. Polish: stabilization sign check (synthetic shaky clip), HDR preview on HDR displays, and an `openSource` audio test.
5. Keep `STATUS.md` current. Merge `origin/main` before pushing (the UI account merges `engine` into `main`).
