# UI half — status

_Last updated 2026-12-08 (gear, rack, screw and linear relations in CAD assemblies)._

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

## Added since
- **Arma 3 export** (Dec 21): My moves → ✋ Hand shape (finger presets over a time range) and Export for Arma 3… (writes a loadable `@ApexMoves` mod: RTM animations + PBO, no other tools). See `docs/ARMA.md`; game checks still to do there.
- **Sound library** (Sounds tab): scans `Documents/Apex Edit/Sound Library` (Sound Effects + Music) plus user-added folders, with categories from subfolders, search, SFX/Music/favorites, preview (loop, volume, ↑/↓/Space/Enter), and drag or double-click onto a free audio track.
- **Branding:** the AAA-2 monogram is the app/installer/document icon and the in-app logo. Theme is soft black, with colour only on clip types and interactive UI.
- **Installers for all three platforms**, built on every push to `main` (`.github/workflows/installers.yml`): Windows NSIS (desktop shortcut, `.apex` association), macOS dmg/zip (arm64 + x64, ad-hoc signed, so the first launch needs right-click → Open), Linux AppImage + deb. Each bundles a checksum-verified FFmpeg (`npm run fetch-resources -w @apex/engine`).
- **Smoke test** now does a real 720p export and fails unless the file is written.

- **Motion tracking** (Inspector → Tracking on any video clip): add a track point, drag its box onto a detail on the program monitor, then track forward or back from the playhead. ZNCC template matching, coarse-to-fine, with Lucas–Kanade sub-pixel refinement and re-anchoring to the first frame to stop drift; lost points stop the run with a message. Apply a track to another clip's position (titles and graphics follow the point), to a mask's centre or pen path, or as stabilisation, with optional smoothing. Tracks are saved on the clip (`MediaClip.motionTracks`) and every run or apply is one undo step.

- **3D camera shots** (3D viewport → Shots ▾, on the selected model): gun-locked, vehicle-mounted, low tracking and shallow-focus close-up presets, placed from the model's live pose and bones. Camera inspector: "Ground track" for bone-attached objects (follows the bone along the ground only). Turning on depth of field focuses on the camera's look-at target by default; the focus distance field hides while a focus target is set.

- **Map library** (3D workspace → Maps tab): browse maps with thumbnails, search and tags; import any 3D model or .zip as a map; six original starter maps (desert compound, urban street, forest, airfield, office/warehouse interior, beach landing) generated on demand. "Add to scene" places the map locked with its look and lights. Spawn points place characters and cameras on the ground; the toolbar's ground button (End) snaps the selection onto the surface below. Maps are solid in physics: ragdolls and props land on floors, roofs and stairs, and keyed doors push things.

- **CAD assemblies** (CAD workspace → + Assembly): instances of Part Studios joined by fastened, revolute and slider mates picked on faces, cylinders and edges; keyframed mate values with playback; exact multi-part STEP export; Send to 3D keeps the mates live, so joints animate on the scene timeline (Inspector → Mates). See docs/CAD.md.
- **Linkages and more mates**: cylindrical, planar and ball mates; closed loops (four-bars, slider-cranks) solve live, with a Drive option for the mate you set; every motion keys in the CAD strip, the 3D Inspector and the dope sheet. Academy lesson "A moving linkage".
- **Drag mated parts**: drag any mated part in the assembly view and its mates follow (loops stay closed, limits hold, keyed mates get a key at the playhead, one undo step).
- **Mate relations**: Gear, Rack, Screw and Linear couple one mate's motion to another (ratio from the parts' sizes, direction worked out so gears mesh); key or drag either side, gear trains chain, limits hold through them, and they carry over to 3D.

## Engine (merged into main)
Real decode/playback, compositor (WebGPU with copy and CPU fallbacks, and WebGL2), audio, export and 3D all come from `packages/engine`; see `packages/engine/STATUS.md`.

## Not verified yet
- Real-hardware performance (4K 120 fps playback, NVENC export speed on the RTX 5070). Everything so far ran on software GPUs in CI.
- Installing the built installers on a real Windows/macOS/Linux machine.

## Previously waiting on the engine
Real decode, playback, compositing, scopes, meters, 3D rendering and export all come from `packages/engine`. Until it lands, the stub engine draws a Canvas2D preview and fakes export progress.
