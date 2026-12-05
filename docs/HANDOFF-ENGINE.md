# Prompt for the engine account

Charles: copy everything below the line and paste it into your other Claude account (in a session where GitHub is connected and it can access the `apex-edit` repo).

---

You are building the **engine half** of Apex Edit, a local Windows desktop video editor. Another Claude account is building the UI half at the same time, in the same repo. You can't talk to it directly. You coordinate through the repo's contract files, and I (Charles) relay anything urgent.

**Repo:** `github.com/claudeforwork121-create/apex-edit`. Clone it, run `git checkout -b engine origin/main`, then do all your work on the `engine` branch and push often.

**Read first, in order:** `README.md`, `docs/CONTRACT.md`, everything in `packages/contract/src/`, and `packages/engine-stub/src/index.ts` (the fake engine that you're replacing for real).

## Hard rules
- Only write inside `packages/engine/**`. Never edit `apps/desktop/**` or `packages/engine-stub/**`.
- Contract changes must be additive only, logged in `docs/CONTRACT-CHANGELOG.md` (CONTRACT.md §2). If you need something from the UI, add an `[OPEN]` entry to `docs/REQUESTS.md`.
- TypeScript strict. `npm run typecheck` and `npm test` must pass before every push.
- Implement **every** method of `Engine` and `SceneViewport` for real. No `TODO` throws left at the end.

## Target hardware
Windows 11, **RTX 5070** (NVDEC/NVENC with H.264, HEVC 4:2:2 10-bit, and AV1 encode/decode), 32 GB DDR5. The app runs in Electron 33 (Chromium 130) with WebGPU, HEVC platform decode, and zero-copy flags already enabled in main.

## What to build (`packages/engine`, package name `@apex/engine`)

Entry points and their exact signatures are in CONTRACT.md §4: `src/index.ts` (default `createEngine`), `src/main/index.ts` (`registerEngineMain`), and `src/preload/index.ts` (`exposeEngineBridge`, which puts your bridge on `window.apexEngine`). The desktop app switches from the stub to your engine automatically once `src/index.ts` exists.

1. **Media import and probing.** Use ffprobe in main to fill `MediaAsset` completely (codec, rational fps, bit depth, color, rotation, VFR, audio). Generate thumbnails and waveform peaks in the background with `job` events. Do proxy generation with FFmpeg NVENC at half or quarter resolution.
2. **Decode.** Use WebCodecs `VideoDecoder` with `hardwareAcceleration: "prefer-hardware"`. Demux MP4/MOV with mp4box.js, and MKV/WebM with a WASM demuxer (web-demuxer or similar), streaming over `apex-media://` (range requests work). Keep a per-clip decode-ahead queue and a GPU frame cache. Make seeks frame-accurate (decode from the previous keyframe). For codecs Chromium can't decode (ProRes, DNxHR, some 10-bit 4:2:2), automatically make an intermediate or proxy with FFmpeg and emit a `warning`.
3. **Playback clock and compositor.** Use an audio-clock-driven scheduler and composite on WebGPU (fall back to WebGL2) in linear light with 16-bit float textures. Apply the clip transforms, crop, opacity, all 13 blend modes, adjustment layers, transitions, and `speed` (nearest/blend/optical-flow). Auto preview downscaling should hold real time. Emit `stats` every second.
4. **Effects and transitions registries.** At least everything the stub lists, plus curves, HSL qualifier, color wheels, `.cube` LUTs, directional/radial blur, glow, chromatic aberration, lens distortion, drop shadow, stabilization (FFmpeg vidstab analysis pass), noise reduction, audio EQ, compressor, limiter, reverb, and de-noise. Every parameter gets a full `ParamDescriptor` so the UI can build the inspector automatically.
5. **Audio.** Use an AudioWorklet mixer at 48 kHz with sample-accurate clip placement, clip and track gain/pan with keyframes, crossfades, the audio effects above, and `meters` at ~30 Hz. Keep A/V sync within one frame at 120 fps.
6. **Source monitor.** `openSource()` plays a raw asset with J/K/L shuttle.
7. **3D (Three.js).** Load STL, OBJ+MTL, FBX, glTF/GLB, PLY, 3MF, DAE, USDZ, 3DS, VOX, AMF, VRM (@pixiv/three-vrm), and STEP/IGES via `occt-import-js` (keep the assembly tree in `Model3DInfo.parts`; CAD units are mm). Render `Scene3D` with all `SceneObject` kinds, keyframed transforms, material overrides, skeletal animation playback with offset/speed/loop/weight, bone/part pose overrides, exploded views, camera focal length/DoF/look-at/focus-target, motion blur, HDRI lighting, shadows, AO, bloom, and tone mapping. `Scene3DClip`s render into the compositor at sequence resolution. `SceneViewport` provides orbit/pan/zoom of the editor camera, TransformControls gizmos (`onTransform`, live and final), picking, `frameObjects`, shading modes, and grid.
8. **Export.** Render frames at full quality (no proxies). Encode with WebCodecs `VideoEncoder` hardware (H.264/HEVC/AV1) where supported, and pipe NV12 to FFmpeg (`h264_nvenc`, `hevc_nvenc`, `av1_nvenc`, `prores_ks`, `libx264` fallback) for everything else. Mux with FFmpeg and mix audio offline. Support progress, cancel, and every preset in `listExportPresets()` (the stub's five plus more). **4K120 HEVC NVENC should export at real time or faster.**
9. **FFmpeg binaries.** Add `npm run fetch-resources` to download a Windows x64 GPL FFmpeg build with NVENC/NVDEC into `packages/engine/resources/ffmpeg/` (gitignored), with a checksum check. Detect encoders at startup (`ffmpeg -encoders` plus a 1-frame test encode per NVENC codec) and report them in `getCapabilities()`.

## Acceptance tests (put them in `packages/engine/test/`; the ones that need a GPU can be skipped in CI)
- Unit: decode scheduler, frame-cache eviction, seek-to-keyframe math, audio placement (sample-exact), export FFmpeg argument building for every preset, `Model3DInfo` extraction for a small STL/OBJ/glTF fixture.
- Integration (run on Charles's PC): play a 4K 120 fps HEVC clip for 30 s with zero dropped frames at full quality; scrub without stalls; export a 60 s 4K120 timeline with a cross dissolve, text, a color effect and a 3D scene clip, and check it with ffprobe.

## Work order
Do (1) + (2) + (3) first, so real playback reaches the UI early. Then (5), (8), (7), (4), (6). Push after each milestone with a clear commit message, and update `packages/engine/STATUS.md` with what works, what doesn't yet, and any known issues, so the UI account can see where you are.

At the end, tell Charles in your reply what's done and what's left.
