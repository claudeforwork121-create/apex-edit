# UI half — status

_Last updated 2026-12-05 by the UI account._

## Done
- **App shell:** Electron 33 window, native menus, single instance, `.apex` file association, crash recovery dialog, window-state memory, `apex-media://` range streaming for local 4K files, atomic saves, a native "Save changes?" prompt, autosave.
- **Installer:** NSIS x64 with a desktop shortcut, Start-menu entry, app icon and `.apex` association. GitHub Actions builds it on `windows-latest` for every push to `main` (artifact: **Apex-Edit-Setup**). Tags `v*` publish a GitHub Release.
- **Edit workspace:** media bin (drag-drop import, search/filter, thumbnails, relink, proxies, remove), program and source monitors (In/Out, insert/overwrite, J/K/L), and a timeline:
  - Tools: select, razor, ripple, slip, hand.
  - Clip editing: move across tracks, trims, ripple trims, snapping, marquee select, linked A/V.
  - Track and timeline features: transitions, markers, In/Out, track lock/hide/mute/solo/rename/resize, zoom at cursor, filmstrip thumbnails, waveforms.
- **Inspector:** keyframable transform and crop, opacity, all 13 blend modes, text (font/weight/size/fill/stroke/shadow), solids, audio gain and pan. Effects are built from the engine registry (add, reorder, enable, reset). Transition settings and speed/time interpolation are there too, plus stopwatches, keyframe navigation and auto-key.
- **Color workspace:** GPU scopes (waveform, vectorscope, histogram, RGB parade) alongside the inspector.
- **3D workspace:** outliner with parenting (drag to reparent), and a viewport with move/rotate/scale gizmos, world/local space, snapping, shading modes, look-through-camera and camera-from-view. The inspector covers scenes, cameras, lights, models, material overrides, embedded animation, pose overrides and exploded views. The dope sheet and graph editor support box select, key dragging, bezier handles, linear/smooth/hold interpolation, and copy/paste.
- **Dialogs:** export (presets, encoders, range, rate control, 10-bit, audio, progress with preview, cancel), sequence/project settings, speed/duration, keyboard shortcuts, preferences and about.
- **Quality:** strict TypeScript, 23 unit tests, and a headless smoke test (`npm run smoke`) that clicks through every workspace and fails on any console error. CI runs all of it.

## Waiting on the engine
Real decode, playback, compositing, scopes, meters, 3D rendering and export all come from `packages/engine`. Until it lands, the stub engine draws a Canvas2D preview and fakes export progress.
