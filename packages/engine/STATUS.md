# Engine status

_Last updated 2026-12-05 by the engine account._

## Done
- **IPC bridge** (`window.apexEngine`): channel whitelist in preload, argument validation in main.
- **Media import (main process):** ffprobe → `MediaAsset` fields (codec, exact rational fps with NTSC snapping, VFR detection, bit depth, colour tags, rotation, alpha, audio streams).
- **Background media jobs with `job` events:** keyframe thumbnail strips (cached on disk) and single-frame thumbnails, conformed audio (48 kHz float, aligned to the first video frame) with waveform peaks, proxies and full-res intermediates (NVENC with CPU fallback, VP9 for alpha), TIFF/EXR/DPX conversion, vidstab analysis, system font list.
- **Encoders:** `ffmpeg -encoders` plus a 1-frame test encode per NVENC codec (and 10-bit checks).
- **Export muxing:** FFmpeg argument builder for 25 presets (the stub's five first), export sessions with back-pressure, progress and cancel.
- **Tests:** 66 engine unit tests, including real FFmpeg encodes for every CPU preset.

## Not yet
- `packages/engine/src/index.ts` doesn't exist yet, so the app still runs the stub engine. Next: WebCodecs decode, WebGPU compositor and playback, then audio, export, 3D, effects and the source monitor.
- `npm run fetch-resources` (FFmpeg download) isn't added yet.

## Known issues
- The root `package-lock.json` changed for engine dependencies (see `docs/REQUESTS.md`).
