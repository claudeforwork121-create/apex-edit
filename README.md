# Apex Edit

A local Windows desktop video editor for 4K footage up to 120 fps, with a built-in 3D animation layer (import STL/OBJ/FBX/glTF/STEP and more, keyframe objects, cameras and lights the way Source Filmmaker does, and render scenes straight onto the timeline).

**Stack:** Electron 33 · React 18 · TypeScript (strict) · Three.js (3D) · WebCodecs + WebGL2/WebGPU (GPU decode and compositing) · FFmpeg with NVENC (export).
**Target machine:** Windows 11, RTX 5070, 32 GB DDR5.

## Who builds what

The work is split between two Claude accounts. Each one writes code **only in its own folders**, so the two halves never collide.

| Folder | Owner | What's in it |
|---|---|---|
| `packages/contract/` | Shared (see rules) | Project data model, `Engine` interface, time math, keyframe evaluation |
| `apps/desktop/` | **UI account** | Electron shell, installer, menus, every panel and editor UI |
| `packages/engine-stub/` | **UI account** | Fake engine so the UI runs before the real engine exists |
| `packages/engine/` | **Engine account** | Decode, playback, compositing, effects, audio, 3D rendering, import, export |

Read [`docs/CONTRACT.md`](docs/CONTRACT.md) before writing any code.

## Install (Windows)

1. Open the repo on GitHub → **Actions** → **Windows installer** → the latest green run.
2. Download the **Apex-Edit-Setup** artifact, unzip it, and run `Apex-Edit-Setup-x.y.z.exe`.
3. It installs per-user, puts **Apex Edit** on your desktop and Start menu, and opens `.apex` project files.

Tagged versions (`v0.2.0`, etc.) are also attached to **Releases**.

## Status

- UI half: [`apps/desktop/STATUS.md`](apps/desktop/STATUS.md)
- Engine half: `packages/engine/STATUS.md`

## Run it

```bash
npm install
npm run dev          # launches the app with hot reload
npm run typecheck    # must be clean
npm test             # vitest
npm run dist:win     # builds release/Apex Edit Setup x.y.z.exe (installs with a desktop icon)
```

Set `APEX_ENGINE=stub` to force the fake engine, for example `APEX_ENGINE=stub npm run dev`.
