# Engine status

_Last updated 2026-12-11 (motion capture stage 0)._

The app now builds against the real engine (`packages/engine/src/index.ts`). The headless Electron smoke test passes with zero console errors; it ran on WebGL2 (llvmpipe) locally.

## Done
- **IPC bridge** (`window.apexEngine`): channel whitelist in preload, argument validation in main.
- **Media import (main process):** ffprobe → `MediaAsset` fields (codec, exact rational fps with NTSC snapping, VFR detection, bit depth, colour tags, rotation, alpha, audio streams). Renderer-side fallback probing when FFmpeg is missing.
- **Background media jobs with `job` events:** thumbnail strips, conformed audio + waveform peaks, proxies, full-res intermediates for codecs this machine can't decode (codec picked by what WebCodecs can decode here), image conversion, vid.stab analysis, system fonts.
- **Encoders (cross-platform):** NVENC, VideoToolbox, Quick Sync, AMF, VAAPI, CPU. Detected at startup with 1-frame test encodes, with automatic fallback chains.
- **Decode:** mp4box range-read demuxer (moov anywhere, edit lists) plus web-demuxer (FFmpeg WASM) for MKV/WebM/fragmented files. WebCodecs decode scheduler with frame-accurate seek, B-frame handling, decode-ahead queue and reverse playback.
- **Compositor:** WebGPU (zero-copy video import), with WebGL2 as a fully supported fallback. Linear-light float accumulation, transforms, crop, 13 blend modes, rotation metadata, HDR transfer decode, effect chains, transitions, adjustment layers, letterboxed present.
- **Effects:** 23 video effects (the stub's 8 plus curves, HSL qualifier, colour wheels, glow, chromatic aberration, lens, drop shadow, warp stabilizer, denoise and more) and 17 transitions. Audio effect descriptors are listed; their DSP lands with the audio milestone.
- **Program playback:** one decoder per clip, primed ahead so cuts don't stall. Scrubbing shows the nearest frame first, then the exact one. Buffering state, J/K/L rates, loop ranges. Auto preview resolution never renders above the monitor size and drops further when slow. Stats every second.
- **renderFrame** (exact, full-res originals, LUTs and stabilization awaited), **scopes** (waveform, parade, vectorscope, histogram), **source monitor**, **hardware decode capability probing**, text rendering.
- **Audio:** sample-exact mixer, DSP for all 8 audio effects (EQ, parametric EQ, compressor, limiter, reverb, de-noise, gain, delay), AudioWorklet output with about 150 ms lead, 30 Hz meters, and video slaved to the heard audio time. Verified in headless Chrome.
- **Export:** audio mixed to temp PCM, exact full-res frames packed on the GPU (NV12/P010/4:2:2 10-bit/RGBA), streamed to FFmpeg with back-pressure, previews about every 500 ms, cancel, and automatic encoder fallback. Verified byte-exact in headless Chrome.
- **3D:** loads all 15 formats (OCCT for STEP/IGES, three-vrm for VRM) with Model3DInfo. The scene graph covers transforms, parenting, animation clips, bone/part poses, CAD explode, material overrides, cameras (35 mm focal length, look-at, ortho) and lights. scene3d clips composite in program and export, with scene thumbnails, model posters and an interactive viewport (orbit, translate/rotate/scale gizmos, snapping, picking, solid/material/rendered/wireframe shading, grid, look through scene cameras).
- **getSourceFrame** (Dec 6): exact decoded source frames for motion tracking, on a decoder pool separate from playback, with rotation metadata applied and optional downscale. Codecs this machine can't decode wait for the optimized intermediate. `tools/headless/e2e-track.ts` checks frame exactness and tracks real H.264 footage (max error 0.03 px) on WebGPU and WebGL2.
- **3D shots** (Dec 6): physically based depth of field (`scene/dof.ts`: thin-lens CoC on a full-frame sensor, depth → CoC → 16 px tile max → dilate → bounded golden-angle gather; 96 samples in preview, 256 in exact renders), autofocus on `focusTargetId`, look-at aims at a model's posed bounds, `groundTrack` bone attachment, `SceneViewport.getWorldPose`. Fixed the mixer skipping unchanged bones after the per-update rest-pose reset (bind pose on repeated times).
- **Map physics** (Dec 6): maps (`ModelObject.isMap`) are fixed triangle-mesh colliders in the Rapier bake (`scene/physics/map-colliders.ts`; two-sided internal-edge fixing, degenerate triangles dropped, simplified LOD copies skipped; above 4M triangles the first simplified level is used). Map parts with keyed poses (doors) are kinematic bodies that follow their animation. The stumble controller reads the floor under the pelvis, each foot and each catch step by raycast, so characters stagger on roofs, upper floors and stairs. With the ground plane off, the safety slab drops below the map. 1.6M triangles build in ~3 s; a ground query takes ~0.4 µs. Tests: `test/physics.test.ts` ("maps collide") and `tools/headless/e2e-mapphysics.ts` (desert compound).
- **Motion copy** (Dec 11): `scene/rig-motion.ts` reads a rigged model's bind-pose skeleton, VRM humanoid names and torso size, and samples any of its clips (`Engine.modelMotion`); BVH motion capture import. The retarget itself is in `@apex/contract` (`retargetClip`), shared with the desktop's Copy from… and My moves, and checked by `tools/retarget-proof` against five rigs.
- **Tests:** engine unit tests for probe, export args (every preset), main tools, core timeline/seek/cache math, decode scheduler, scopes, stabilization and peaks.

## In progress / not yet (in build order) — see HANDOFF.md
1. 3D polish: check real FBX/USDZ/VOX files in the app. AO, bloom, DOF, HDRI, soft shadows and motion blur (exact renders) are done.
2. ~~`npm run fetch-resources`~~ Done (UI account): `scripts/fetch-resources.mjs`, per-platform with checksum verification; installers bundle it.

## Known limitations
- HDR sources preview tone-mapped to SDR (Chromium converts video frames to sRGB on import).
- Reverse playback of long-GOP camera files is decode-heavy; proxies (GOP 15/30) play back smoothly.
