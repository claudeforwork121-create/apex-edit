# Integration check (queue item 5), 2026-12-07

Run by the engine account on Linux (Xvfb, SwiftShader, no physical GPU) at main + the fixes below.

## Results

| Area | Result |
|---|---|
| CI (check job + Windows, macOS, Linux installers) | Green; no failures in the last 60 runs |
| `npm run typecheck` | Pass |
| `npx vitest run` | 28 files, 255 tests pass (1 skipped) |
| UI smoke (`xvfb-run -a npm run smoke`) | Pass, zero console errors |
| Headless e2e, WebGPU and WebGL2 | All pass: e2e, track, formats (USDZ, VOX, STEP incl. as1_pe_203), nested, motionblur, maps, shots. Also run once: hdr, bones, visemes, ragdoll, cartoon, bigmap, mapphysics. looks/captions/templates print counts, not `ok`, and showed no errors |
| Full workflow in the real app (`test/smoke/workflow-export.json`) | Pass: new project → import WebM (VP9 + Opus) → timeline → title → export H.264/AAC MP4 |

Export output checked with ffprobe: H.264 3840×2160, 360 frames (3.000 s at 120 fps), AAC 48 kHz stereo 3.000 s, mean −31.8 dB / max −5.0 dB, frame at 1 s shows the clip with the title composited. Under SwiftShader a 3 s 4K120 export takes about 155 s; real GPUs are much faster.

## Fixed during the check

- **WebM/MKV showed black in the app.** Several video sources shared one stateful web-demuxer and their reads interleaved. Each video source now opens its own `GenericDemuxer` and closes it with the source (`media-manager.ts`, `video-source.ts`).
- **Hardware decode failure had no fallback.** A decoder error under `prefer-hardware` now retries once with `prefer-software`, and later sources of that codec family start in software (`video-source.ts`, new `decode-fallback.test.ts`).
- **apex-media:// returned 416 for ranges running past EOF.** It now clamps the end to the last byte (RFC 9110), and only a start past EOF fails (`main.ts`).
- **wasm loaded with the wrong MIME type.** The protocol now serves `.wasm` as `application/wasm` (and `.js`/`.mjs`), which removes the "wasm streaming compile failed" errors.
- **GenericDemuxer in a worker could not resolve page-relative URLs.** URLs are made absolute before they are handed to the worker (`demux/generic.ts`).
- **e2e harness** hard-coded the test.mp4 size from one FFmpeg build. It now reads real sizes with HEAD.

## Known gaps

- CI builds the macOS and Windows installers but never launches them. A launch smoke on those runners would catch platform-only start-up failures.
- This headless Electron cannot decode some lavfi-made H.264 files; the app makes proxies for them. Not seen with camera files.
- GPU-specific paths (NVENC, real WebGPU adapters) were not exercised here; they need a run on Charles's machine.

## How to rerun the workflow

```
mkdir -p /tmp/apex-wf && cp <a short .webm with audio> /tmp/apex-wf/camA.webm
cd apps/desktop && npm run build
APEX_SMOKE=/tmp/apex-wf-smoke APEX_SMOKE_SCRIPT=test/smoke/workflow-export.json xvfb-run -a ../../node_modules/.bin/electron . --no-sandbox
ffprobe /tmp/apex-wf/out.mp4
```
