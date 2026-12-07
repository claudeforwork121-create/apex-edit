/**
 * Ask Apex knowledge base: one short article per feature or common problem. Steps are separate
 * lines. `actions` become buttons that do the thing (every edit is one undoable step).
 * Keep these in sync with the UI: the test suite checks every command id and tab exists.
 */

export type HelpAction =
  | { kind: "command"; id: string; label?: string }
  | { kind: "tab"; panel: "left" | "scene"; tab: string; label: string }
  | { kind: "effect"; type: string; label?: string }
  | { kind: "look"; id: string; label?: string }
  | { kind: "check"; label: string };

export interface Article {
  id: string;
  title: string;
  keywords: string[];
  steps: string[];
  actions?: HelpAction[];
  /** Diagnostics worth running when this article comes up for a problem. */
  checks?: string[];
  /** Problem articles lead the list for troubleshooting questions. */
  problem?: boolean;
}

export const ARTICLES: Article[] = [
  /* ---------------- getting started & files ---------------- */
  { id: "academy", title: "Learn Apex Edit step by step (Apex Academy)", keywords: ["tutorial", "learn", "lessons", "course", "how to use", "beginner", "getting started", "teach me", "academy", "training"],
    steps: ["Click Learn at the top to open Apex Academy: short hands-on lessons from the basics to a finished cinematic edit, 3D and CAD.", "Each lesson opens a practice project; a coach card gives one step at a time and moves on when you've done it. Show me does a step for you.", "Your progress is saved; Continue picks up where you left off."],
    actions: [{ kind: "command", id: "help.academy" }] },
  { id: "import", title: "Import video, audio, images and 3D models", keywords: ["import", "add footage", "drag and drop", "media bin", "files"],
    steps: ["Press Ctrl+I (or File → Import Media), or drag files onto the Media panel or straight onto the timeline.", "3D models (FBX, GLB/glTF, OBJ, USD, STEP…) import with Ctrl+Shift+I.", "A .zip (a Sketchfab download, say) is unpacked for you: the model, or the media inside, is imported."],
    actions: [{ kind: "command", id: "file.import" }, { kind: "command", id: "file.import3d" }] },
  { id: "save", title: "Save, autosave and recovering lost work", keywords: ["save", "autosave", "recover", "crash recovery", "backup"],
    steps: ["Ctrl+S saves the project; Ctrl+Shift+S saves a copy.", "Autosave keeps a recent copy while you work.", "After a crash, the welcome screen lists recoverable projects under Recover: open one to get your work back."],
    actions: [{ kind: "command", id: "file.save" }, { kind: "command", id: "file.saveAs" }] },
  { id: "sequence-settings", title: "Change resolution, frame rate or colour space (4K, 120 fps, HDR)", keywords: ["sequence settings", "project settings", "resolution", "frame rate", "fps", "4k", "1080p", "vertical", "aspect"],
    steps: ["Open Sequence Settings (File → Project Settings).", "Pick a preset or type width, height and frame rate (up to 4K 120 fps).", "Colour space: Rec.709 for normal SDR; Rec.2020 PQ or HLG for HDR."],
    actions: [{ kind: "command", id: "sequence.settings" }] },
  { id: "shortcuts", title: "Keyboard shortcuts", keywords: ["shortcut", "hotkeys", "keys", "keyboard"],
    steps: ["Ctrl+Alt+K lists every shortcut.", "Space plays, J/K/L shuttle, S splits, Q/W trim to the playhead, Ctrl+Z undoes.", "Tools: V select, C razor, B ripple, Y slip, H hand."],
    actions: [{ kind: "command", id: "edit.shortcuts" }] },
  { id: "undo", title: "Undo a mistake, or go back to an earlier state", keywords: ["undo", "history", "revert"],
    steps: ["Ctrl+Z undoes, Ctrl+Shift+Z redoes.", "The History tab (next to the Inspector) lists every step: click one to jump back to it."],
    actions: [{ kind: "command", id: "edit.undo" }, { kind: "command", id: "edit.redo" }] },

  /* ---------------- timeline editing ---------------- */
  { id: "split", title: "Cut (split) a clip at the playhead", keywords: ["split", "cut clip", "razor", "blade"],
    steps: ["Put the playhead where you want the cut and press S (or Ctrl+K).", "Or pick the Razor tool (C) and click on the clip.", "With no clip selected, every clip under the playhead is split."],
    actions: [{ kind: "command", id: "clip.split" }, { kind: "command", id: "tool.razor" }] },
  { id: "trim", title: "Trim the start or end of a clip", keywords: ["trim", "shorten", "in point", "out point", "edge"],
    steps: ["Drag a clip's left or right edge on the timeline.", "Or put the playhead on the clip and press Q (trim start to playhead) or W (trim end).", "The Ripple tool (B) trims and closes the gap in one go; Slip (Y) moves the footage inside the clip."],
    actions: [{ kind: "command", id: "clip.trimStart" }, { kind: "command", id: "clip.trimEnd" }, { kind: "command", id: "tool.ripple" }] },
  { id: "gaps", title: "Delete a clip and close the gap", keywords: ["ripple delete", "close gap", "gap", "remove empty space"],
    steps: ["Shift+Delete removes the selected clips and pulls everything after them back.", "Alt+Backspace closes an empty gap at the playhead."],
    actions: [{ kind: "command", id: "edit.rippleDelete" }, { kind: "command", id: "clip.closeGap" }] },
  { id: "tracks", title: "Add video or audio tracks", keywords: ["track", "layer", "new track", "overlay"],
    steps: ["Right-click a track header, or use the commands below.", "Higher video tracks draw on top of lower ones."],
    actions: [{ kind: "command", id: "sequence.addVideoTrack" }, { kind: "command", id: "sequence.addAudioTrack" }] },
  { id: "markers", title: "Markers, in and out points", keywords: ["marker", "in point", "out point", "range", "work area"],
    steps: ["M adds a marker at the playhead.", "I and O set in and out points (used by export and captions to limit the range); Ctrl+Shift+X clears them."],
    actions: [{ kind: "command", id: "sequence.addMarker" }, { kind: "command", id: "sequence.markIn" }, { kind: "command", id: "sequence.markOut" }] },
  { id: "snap", title: "Snapping on the timeline", keywords: ["snap", "magnet", "align clips"],
    steps: ["N toggles snapping: clips stick to edits, markers and the playhead."], actions: [{ kind: "command", id: "sequence.toggleSnap" }] },
  { id: "link", title: "Unlink audio from video (or link them)", keywords: ["unlink", "link", "separate audio", "detach audio"],
    steps: ["Select the clip and press Ctrl+L to unlink or relink its audio and video."], actions: [{ kind: "command", id: "clip.toggleLink" }] },
  { id: "speed", title: "Change a clip's speed (slow motion, fast forward, reverse)", keywords: ["speed", "slow motion", "slowmo", "slow mo", "duration", "reverse", "60fps to 24fps"],
    steps: ["Select the clip and press Ctrl+R (Speed / Duration).", "Set a percentage, or a target duration; turn on frame blending for smoother slow motion.", "For speed that changes over time, use a speed ramp (below)."],
    actions: [{ kind: "command", id: "clip.speed" }] },
  { id: "speed-ramp", title: "Speed ramp: fast, then slow motion, then fast", keywords: ["speed ramp", "ramp", "time remap", "velocity", "slow down mid clip"],
    steps: ["Select a video clip and open Speed ramp in the Inspector.", "Pick a preset (for example fast → slow → fast) or add your own keys on the speed curve.", "The clip's length updates to match; audio follows the ramp."] },
  { id: "nest", title: "Nest clips into one (compound clip)", keywords: ["nest", "nested sequence", "compound", "group clips", "precompose"],
    steps: ["Select the clips and press Alt+N.", "Double-click the nested clip (or use Open Nested Sequence) to edit inside it; Alt+Up goes back."],
    actions: [{ kind: "command", id: "clip.nest" }, { kind: "command", id: "sequence.openNested" }, { kind: "command", id: "sequence.parent" }] },
  { id: "multicam", title: "Multicam: sync camera angles and switch between them", keywords: ["multicam", "angles", "switch camera", "sync by sound"],
    steps: ["Select the clips of each angle and press Alt+M: they're synced by their sound.", "Play the multicam clip and press 1–9 to cut to an angle as it plays."],
    actions: [{ kind: "command", id: "clip.multicam" }] },
  { id: "transitions", title: "Add a transition between clips", keywords: ["transition", "crossfade", "dissolve", "wipe"],
    steps: ["Select a clip next to the cut and press Ctrl+T.", "Select the transition to change its type and length in the Inspector."], actions: [{ kind: "command", id: "clip.addTransition" }] },

  /* ---------------- text, titles, captions ---------------- */
  { id: "text", title: "Add text or a title", keywords: ["text", "title", "lower third", "font", "words on screen"],
    steps: ["Press T to add a text clip at the playhead.", "Edit the words, font, size, colour, stroke and drop shadow in the Inspector.", "The Titles tab has animated templates (slam word, typewriter)."],
    actions: [{ kind: "command", id: "clip.addText" }, { kind: "tab", panel: "left", tab: "titles", label: "Open Titles" }] },
  { id: "text-animation", title: "Animate text or a clip in and out (pop, slam, slide, punch-in)", keywords: ["animate in", "animate out", "pop", "slam", "slide in", "typewriter", "motion preset", "intro text", "text animation", "animated text"],
    steps: ["Select the clip; in the Inspector's Transform section pick Animate in / Animate out.", "Presets: pop, slam, slide, fade, punch-in zoom, zoom out.", "For letter-by-letter text, turn on Typewriter in the Text section."] },
  { id: "captions", title: "Auto captions (speech to text)", keywords: ["captions", "subtitles", "transcribe", "srt", "whisper"],
    steps: ["Open the Captions tab (left panel).", "Pick a style and range, then Transcribe: it runs on your computer (the speech model downloads once).", "Captions land as text clips on a Captions track; click one to fix words or timing.", "Import or export .srt files from the same tab."],
    actions: [{ kind: "tab", panel: "left", tab: "captions", label: "Open Captions" }] },
  { id: "speakers", title: "Detect who is talking and colour captions per speaker", keywords: ["speaker", "who is talking", "speaker colours", "diarization"],
    steps: ["Captions tab → Speakers → Detect speakers (Auto, or set how many people talk).", "Captions are coloured per speaker and split when the speaker changes.", "Rename, recolour or merge speakers in the list; 3D characters can follow one speaker for lip-sync."],
    actions: [{ kind: "tab", panel: "left", tab: "captions", label: "Open Captions" }] },

  /* ---------------- effects, colour, looks ---------------- */
  { id: "effects", title: "Add an effect to a clip", keywords: ["effect", "fx", "filter", "blur", "glow", "grain"],
    steps: ["Select the clip, then the + in the Inspector's Effects section.", "Search or browse by category; every setting can be keyframed with its stopwatch.", "Effects run in order, top to bottom; use the move up/down buttons to reorder."] },
  { id: "looks", title: "One-click looks: night vision, thermal, military daylight", keywords: ["look", "night vision", "nvg", "thermal", "flir", "preset look"],
    steps: ["Select a clip and use + Look in the Inspector's Effects section.", "Night vision (white or green phosphor, binocular or quad tube), thermal (white or black hot), red alarm, sodium night, military daylight."],
    actions: [{ kind: "look", id: "nvg-white" }, { kind: "look", id: "thermal-white" }] },
  { id: "masks", title: "Masks: show or hide part of a clip", keywords: ["mask", "matte", "rectangle", "ellipse", "draw shape", "vignette"],
    steps: ["Select a clip and pick a shape from + Mask in the Inspector (rectangle, ellipse, polygon, NVG binocular or quad outline).", "Drag the mask's points in the program monitor; set feather and invert in the Inspector.", "Keyframe the mask path to animate it, or attach it to a motion track."] },
  { id: "color", title: "Colour correction and grading", keywords: ["color", "grade", "lut", "wheels", "curves", "white balance", "exposure", "saturation"],
    steps: ["Ctrl+2 opens the Color workspace with scopes.", "Add Basic Correction for exposure, contrast and white balance; Lift/Gamma/Gain, colour wheels and curves for grading; LUT for a .cube file.", "Scopes (waveform, vectorscope, histogram) show what you're changing."],
    actions: [{ kind: "command", id: "view.color" }, { kind: "effect", type: "color.basic" }, { kind: "effect", type: "color.lut" }] },
  { id: "tracking", title: "Motion tracking: make text, a mask or an effect follow something", keywords: ["track", "motion tracking", "follow object", "follow a moving object", "moving car", "pin text", "text follows", "stick to", "attach"],
    steps: ["Select the video clip; in the Inspector's Tracking section add a track point.", "Drag the box onto the thing to follow, then Track forward (or backward) from the playhead.", "Point text, masks or effects at the track with their Attach to setting."] },
  { id: "stabilize", title: "Stabilise shaky footage", keywords: ["stabilize", "shaky", "warp stabilizer", "smooth camera"],
    steps: ["Select the clip and add the Stabilize effect.", "Raise Smoothing for a locked-off look; it crops slightly to hide the edges."], actions: [{ kind: "effect", type: "transform.stabilize" }] },
  { id: "keyframes", title: "Keyframe anything (animate position, scale, opacity, effects)", keywords: ["keyframe", "animate", "stopwatch", "graph editor", "easing"],
    steps: ["Click the stopwatch next to a setting in the Inspector to start keying it, then move the playhead and change the value.", "In 3D, Shift+K turns on Auto-key so moving objects records keys.", "The Graph editor (3D) shapes the easing between keys."] },
  { id: "adjustment", title: "Adjustment layer: one effect over several clips", keywords: ["adjustment layer", "effect on multiple clips", "global effect"],
    steps: ["Add an adjustment layer on a track above the clips, stretch it over them and add effects to it."], actions: [{ kind: "command", id: "clip.addAdjustment" }] },

  /* ---------------- audio ---------------- */
  { id: "audio-volume", title: "Change volume, fade audio, or mix tracks", keywords: ["volume", "louder", "quieter", "fade audio", "mixer", "gain"],
    steps: ["Select the clip: the Inspector's Audio section has volume and pan (both keyframable).", "For fades, key the volume (stopwatch) down to 0, or add a crossfade transition at the cut (Ctrl+T).", "The Mixer tab sets track levels and shows meters."],
    actions: [{ kind: "tab", panel: "left", tab: "mixer", label: "Open Mixer" }, { kind: "effect", type: "audio.gain" }] },
  { id: "audio-clean", title: "Clean up audio: noise, hum, EQ, compression", keywords: ["noise reduction", "denoise", "hiss", "eq", "compressor", "limiter", "voice"],
    steps: ["Add Denoise for background hiss, Parametric EQ to shape the voice, Compressor and Limiter to even out levels."],
    actions: [{ kind: "effect", type: "audio.denoise" }, { kind: "effect", type: "audio.parametric-eq" }, { kind: "effect", type: "audio.compressor" }] },
  { id: "sounds", title: "Sound effects and music library", keywords: ["sound effects", "music", "sfx", "library"],
    steps: ["The Sounds tab lists your sound effects and music (Documents/Apex Edit/Sound Library).", "Click to preview, drag onto the timeline to use."], actions: [{ kind: "tab", panel: "left", tab: "sounds", label: "Open Sounds" }] },

  /* ---------------- export ---------------- */
  { id: "export", title: "Export a video (YouTube, 4K, NVENC)", keywords: ["export", "render", "youtube", "mp4", "h264", "hevc", "av1", "prores", "nvenc"],
    steps: ["Ctrl+M opens Export.", "Pick a preset (YouTube 4K, ProRes, audio only…) or set codec, quality and range.", "NVIDIA (NVENC) encoders are much faster than software ones on your RTX card."],
    actions: [{ kind: "command", id: "file.export" }, { kind: "command", id: "file.exportFrame" }] },
  { id: "proxies", title: "Smooth playback for heavy footage (proxies)", keywords: ["proxy", "optimized media", "playback lag", "4k lag"],
    steps: ["Right-click a video in the Media panel → Create Proxy (½ res).", "Lower Preview quality (½ or ¼) in the program monitor's menu for more speed; exports always use full quality."] },
  { id: "hdr", title: "HDR preview and HDR export", keywords: ["hdr", "pq", "hlg", "rec2020", "hdr preview"],
    steps: ["Set the sequence colour space to Rec.2020 PQ or HLG.", "Turn on HDR in Windows display settings; the program monitor then shows an HDR/SDR switch.", "Without an HDR display, HDR sequences are previewed tone-mapped to SDR."], actions: [{ kind: "command", id: "sequence.settings" }] },

  /* ---------------- 3D ---------------- */
  { id: "3d-start", title: "Make a 3D scene (SFM-style animation)", keywords: ["3d", "scene", "sfm", "animation", "cgi"],
    steps: ["New 3D Scene makes a scene clip on the timeline and opens the 3D editor (Ctrl+3).", "Import models (Ctrl+Shift+I), add cameras and lights, animate with keys, and the clip renders on the timeline like footage."],
    actions: [{ kind: "command", id: "scene.new" }, { kind: "command", id: "scene.open" }, { kind: "command", id: "view.scene" }] },
  { id: "3d-camera-shots", title: "Camera locked to a gun, vehicle or character (fixed-angle shots)", keywords: ["gun camera", "camera on gun", "rigid camera", "fixed angle", "fixed camera", "mounted camera", "camera on a moving vehicle", "truck", "vehicle camera", "follow camera", "close up", "tracking shot"],
    steps: ["Select the model (a soldier, a vehicle) and open the Shots button in the 3D toolbar.", "Gun-locked camera rides on the weapon or right-hand bone, rigid while the character runs; vehicle-mounted, low tracking and close-up shots are there too.", "Each shot is a normal camera: adjust its offset, focal length and focus in the Inspector."],
    actions: [{ kind: "command", id: "scene.addCamera" }] },
  { id: "3d-cameras", title: "Cameras: focal length, depth of field, motion blur", keywords: ["camera", "focal length", "depth of field", "dof", "motion blur", "focus", "lens"],
    steps: ["Add a camera (or New camera from current view), then set focal length, depth of field (focus distance, f-stop) and motion blur in the Inspector.", "Right-click a camera → Make Active Camera; or pick the camera per scene clip on the timeline."],
    actions: [{ kind: "command", id: "scene.addCamera" }] },
  { id: "3d-lights", title: "Lighting and shadows in 3D", keywords: ["light", "sun", "shadows", "hdri", "environment light"],
    steps: ["Add Light (directional sun, point, spot or hemisphere); turn on Cast shadows.", "Scene → Environment holds the background, HDRI, fog and ground plane; Render has tone mapping, ambient occlusion and bloom."],
    actions: [{ kind: "command", id: "scene.addLight" }] },
  { id: "3d-posing", title: "Pose and keyframe every bone (fingers to toes)", keywords: ["pose", "bones", "skeleton", "rig", "fingers", "joints", "mirror pose"],
    steps: ["Select a rigged model; the Skeleton section lists every bone (search it).", "Turn on Pose bones and click joints in the viewport to rotate them with the gizmo.", "Mirror to the other side, copy/paste poses and key the whole pose with the buttons there."] },
  { id: "3d-face", title: "Facial expressions and lip-sync", keywords: ["face", "expression", "emotion", "lip sync", "mouth", "mouth moves", "talking", "speech", "blend shapes", "visemes"],
    steps: ["Select a character with face shapes; the Face section has sliders for each shape and expression presets (smile, angry, sad, surprised…).", "Lip-sync to: pick a voice clip under the scene and the mouth follows the speech sounds.", "With detected speakers, set Speaker so the character mouths only their lines."] },
  { id: "3d-body", title: "Body language presets", keywords: ["body language", "idle", "stance", "gesture"],
    steps: ["Select a rigged character and use the Body language section for ready-made poses and idles."] },
  { id: "3d-physics", title: "Physics: ragdolls, hits and explosions", keywords: ["physics", "ragdoll", "explosion", "hit", "fall", "rigid body"],
    steps: ["Select a model; in Physics turn on Ragdoll (characters) or Rigid body (props).", "Add hits and explosions in the list; set when the ragdoll takes over.", "Maps collide, so bodies land on floors and roofs."] },
  { id: "3d-maps", title: "Maps: environments for your scenes", keywords: ["map", "environment", "desert", "urban", "forest", "airfield", "interior", "beach"],
    steps: ["3D editor → Maps tab. Add the six starter maps or import your own (a model or .zip).", "Double-click a map to place it with its lighting; spawn points put characters and cameras on the ground.", "Big maps load in chunks with distance detail, so they stay fast."],
    actions: [{ kind: "tab", panel: "scene", tab: "maps", label: "Open Maps" }] },
  { id: "3d-doors", title: "Open a door on a map", keywords: ["door", "open door", "hinge", "breach"],
    steps: ["Select the map; doors are listed as Door_1, Door_2… in the Skeleton section.", "Pick a door, turn on Pose bones and key its rotation Y to about 90° to swing it open."] },
  { id: "3d-assets", title: "Download realistic weapons, vehicles and gear", keywords: ["assets", "sketchfab", "download models", "weapons", "vehicles", "rifle", "tank", "helicopter", "gear", "credits"],
    steps: ["3D editor → Assets tab → Find on Sketchfab; pick a category.", "Paste your free Sketchfab API token once, then Download: the model goes into your asset library and the scene.", "Realistic (on by default) hides stylised, low-poly and sci-fi models; Copy credits in the menu makes the CC-BY attribution text."],
    actions: [{ kind: "tab", panel: "scene", tab: "assets", label: "Open Assets" }] },
  { id: "3d-reference", title: "Reference list: recognisable military items (A-10, Bradley, T-90…)", keywords: ["reference list", "badger", "a-10", "warthog", "bradley", "t-90", "abrams", "apache", "iconic vehicles", "culturally significant"],
    steps: ["3D editor → Assets tab → Reference list: 126 vehicles, aircraft, weapons, gear and props seen in TheRussianBadger's most-viewed videos.", "Click one to search Sketchfab for realistic free models of exactly that item (a T-90 search won't show a T-72).", "Items marked None yet had no realistic free model when the list was made."],
    actions: [{ kind: "tab", panel: "scene", tab: "assets", label: "Open Assets" }] },
  { id: "3d-pathtrace", title: "Cinematic path-traced 3D renders", keywords: ["path traced", "ray tracing", "realistic render", "samples", "bounces"],
    steps: ["Select the scene; Render → Path-traced export on.", "Raise samples per frame for cleaner light (slower); it applies to export, the viewport stays fast."] },
  { id: "3d-snap", title: "Put a character on the ground", keywords: ["snap to ground", "floating", "sinking", "ground", "spawn"],
    steps: ["Select the object and press End (or the snap-to-ground button in the 3D toolbar): it drops onto the surface below.", "On maps, spawn points place characters standing on the floor."] },

  /* ---------------- CAD Part Studio ---------------- */
  { id: "cad-start", title: "Model a part in CAD (Part Studio)", keywords: ["cad", "part studio", "model a part", "onshape", "solidworks", "design a part", "machining", "3d print part", "engineering"],
    steps: ["Open the CAD workspace (Ctrl+4) and click New Part Studio.", "Click Sketch (Shift+S) to draw on the Top plane, or double-click Top, Front or Right in the feature list. Select a flat face first to sketch on it.", "Draw, add dimensions, click Done, then Extrude (Shift+E). Everything is exact: lengths are stored in millimetres."],
    actions: [{ kind: "command", id: "view.cad" }] },
  { id: "cad-sketch", title: "Sketch tools, constraints and dimensions", keywords: ["sketch", "constraint", "dimension", "fully defined", "line", "rectangle", "circle", "arc", "construction", "coincident", "tangent"],
    steps: ["Tools: L line, R rectangle, C circle, A arc (centre, start, end), P point, D dimension, Q construction, Esc back to select.", "Select geometry and press H horizontal, V vertical, I coincident, E equal, T tangent, B parallel, M midpoint, F fix.", "D on a line gives its length, on a circle its diameter, on two points their distance, on two lines their angle. Type values with units: 12.7 mm, 0.5 in, 1/4\", 2*6.35.", "Blue geometry can still move; white is fully defined; red dimensions conflict. Enter finishes the sketch."],
    actions: [{ kind: "command", id: "view.cad" }] },
  { id: "cad-features", title: "Extrude, revolve, fillet, chamfer, shell, hole and pattern", keywords: ["extrude", "revolve", "fillet", "chamfer", "shell", "hole", "counterbore", "countersink", "pattern", "feature"],
    steps: ["Extrude (Shift+E): New, Add, Remove or Intersect; Blind, Symmetric or Through all.", "Revolve (Shift+W) spins a sketch around one of its lines (draw it as construction).", "Fillet (Shift+F) and Chamfer (Shift+C): click edges in the view. Shell (Shift+L): click the faces to open.", "Hole (Shift+H) drills simple, counterbore or countersink holes at a sketch's points. Pattern (Shift+P) repeats extrudes, revolves and holes in a line or around an axis.", "The dialog previews live; Enter applies. Double-click a feature to edit it; right-click to suppress, roll back or delete."],
    actions: [{ kind: "command", id: "view.cad" }] },
  { id: "cad-export", title: "Export STEP for machining or STL for 3D printing", keywords: ["step", "stp", "stl", "export cad", "cnc", "machine", "3d print", "slicer", "send to 3d"],
    steps: ["In the CAD workspace click Export STEP: exact solids, in mm or inches (the units menu). The file is read back and checked against the model.", "Export STL writes a fine binary mesh (0.01 mm) for slicers.", "Send to 3D saves a STEP in the project's Parts folder and adds it to Media for 3D scenes."],
    actions: [{ kind: "command", id: "view.cad" }] },
  { id: "cad-assembly", title: "Assemble parts with mates and animate them", keywords: ["assembly", "assemble", "mate", "mates", "fastened", "revolute", "hinge", "pivot", "slider", "cylindrical", "planar", "ball", "ball joint", "socket", "joint", "mechanism", "animate mate", "insert part", "instance"],
    steps: ["In the CAD workspace click + Assembly, then Insert (I) and pick a Part Studio. The first instance is fixed (anchor icon); later ones go beside it and can be dragged until mated.", "Pick a mate: Fastened (Shift+F) locks two parts, Revolute (Shift+R) turns about an axis, Slider (Shift+D) moves along it, Cylindrical (Shift+C) turns and slides like a pin in a hole, Planar (Shift+P) slides and turns on a flat face, Ball (Shift+B) turns any way about a point. Click a face, cylinder, sphere or round edge on each part: round edges and cylinders give their axis, flat faces their normal, spheres their centre. Flip makes the faces meet.", "Set the angle, offset or other motions (and limits if you like). Click ◆ on a mate to key its value at the current time, move the time slider, change the value, and press Play to watch it move.", "Export STEP writes every part in place; Send to 3D adds the assembly to Media (and the open scene). In the 3D Inspector, Mates keys the same joints on the scene timeline."],
    actions: [{ kind: "command", id: "view.cad" }] },
  { id: "cad-linkage", title: "Build a linkage (four-bar, slider-crank) that moves", keywords: ["linkage", "four bar", "four-bar", "4 bar", "crank", "rocker", "coupler", "slider crank", "piston", "closed loop", "loop", "drive mate", "driving mate", "mechanism", "drag mated part", "move along mate", "drag linkage"],
    steps: ["Mate the links into a chain with Revolute mates on their hole rims, then mate the last link back to the base: that mate closes the loop and the solver folds the chain to fit.", "Open the mate you want to turn (the crank), tick Drive and set its angle. The other mates follow and store the closed pose.", "Key the driving mate (◆), move the time slider, set a new angle (450° makes a full turn and a quarter) and press Play. The linkage stays on the branch it was built in.", "Or just drag a link in the view: the mates turn so the point you grabbed follows the cursor, the loop stays closed, and keyed mates get a key at the playhead. One undo puts it back.", "The status shows the degrees of freedom left: a four-bar has 1. A slider-crank is the same with a Slider mate for the piston."],
    actions: [{ kind: "command", id: "view.cad" }] },
  { id: "cad-mate-conflict", title: "A mate turned red or a part won't move", keywords: ["mate conflict", "mate red", "over constrained assembly", "part won't move", "redundant mate", "can't drag part"], problem: true,
    steps: ["A red mate can't hold together with the others (often a second mate between the same two parts). Hover it to read why, then suppress or delete one.", "Parts mated to the fixed part move through their mates: drag them in the view and the mate values follow (fastened-only parts can't move). Free parts (tagged free) drag rigidly. The fixed part never moves.", "In a closed loop (a four-bar linkage), the last mate that closes it follows the others. Tick Drive on the mate you want to set; keyed mates always drive.", "A loop that can't close (links too short to reach) marks its closing mate red."],
    actions: [{ kind: "command", id: "view.cad" }] },
  { id: "cad-fail", title: "A CAD feature turned red or won't build", keywords: ["feature failed", "red feature", "cad error", "fillet failed", "no closed region", "edges no longer exist"], problem: true,
    steps: ["Hover the red feature to read why it failed; the rest of the part still builds without it.", "\"No closed region\": a sketch loop doesn't close; drag the loose end onto the other point.", "\"Edges no longer exist\": an earlier change moved them; edit the fillet or chamfer and pick the edges again.", "A fillet bigger than the face it sits on fails: try a smaller radius."],
    actions: [{ kind: "command", id: "view.cad" }] },

  /* ---------------- problems ---------------- */
  { id: "fix-black", title: "Preview is black or a clip doesn't show", problem: true, keywords: ["black screen", "nothing shows", "clip invisible", "blank preview"],
    steps: ["Check the clip isn't disabled (Shift+E), its opacity isn't 0 and no track above covers it.", "Offline (red) media: right-click → relink to the moved file.", "3D clips: check the scene has a camera and a light."],
    checks: ["offline", "disabled-clips", "zero-opacity", "scene-camera", "scene-light", "playhead-empty", "renderer"] },
  { id: "fix-audio", title: "No sound", problem: true, keywords: ["no sound", "silent", "no audio", "can't hear"],
    steps: ["Check track mute/solo buttons and the Mixer levels.", "Check the clip's volume in the Inspector and that its audio isn't unlinked and deleted.", "Check Windows' output device."],
    checks: ["muted-tracks", "solo-tracks", "silent-clips", "no-audio-clips"], actions: [{ kind: "tab", panel: "left", tab: "mixer", label: "Open Mixer" }] },
  { id: "fix-slow", title: "Playback is laggy or drops frames", problem: true, keywords: ["lag", "stutter", "choppy", "slow", "dropped frames", "performance"],
    steps: ["Lower Preview quality in the program monitor menu (½ or Auto).", "Create proxies for heavy 4K/120 footage.", "Make sure the renderer is WebGPU on your RTX card (bottom-right of the window)."],
    checks: ["renderer", "heavy-media", "preview-quality", "effects-heavy", "big-scene"], actions: [{ kind: "command", id: "view.stats" }] },
  { id: "fix-export", title: "Export fails or is slow", problem: true, keywords: ["export failed", "render error", "export slow", "encoder"],
    steps: ["Use an NVENC (NVIDIA) encoder for speed.", "Offline media or a path-traced 3D scene can stop or slow an export; see the checks below.", "Very long path-traced exports: lower samples per frame."],
    checks: ["offline", "encoders", "pathtrace-export", "recent-errors"], actions: [{ kind: "command", id: "file.export" }] },
  { id: "fix-offline", title: "Media offline (red clips)", problem: true, keywords: ["offline", "missing", "relink", "moved file"],
    steps: ["The file was moved, renamed or is on a drive that's not connected.", "Right-click the item in the Media panel → relink, and point at the file's new place."], checks: ["offline"] },
  { id: "fix-sync", title: "Audio out of sync with video", problem: true, keywords: ["out of sync", "audio delay", "drift", "lip sync off"],
    steps: ["Variable frame rate phone or OBS footage drifts: make a proxy, or re-export it at a constant frame rate.", "If the audio is unlinked, nudge it with the arrow keys while it's selected.", "Check the sequence frame rate matches the footage."], checks: ["fps-mismatch", "unlinked-audio"] },
  { id: "fix-3d-model", title: "3D model is white, untextured, floating or the wrong size", problem: true, keywords: ["white model", "no textures", "pink", "wrong size", "huge", "tiny", "floating model"],
    steps: ["Keep the model's textures folder next to it (or import the original .zip).", "Big or tiny: set Scale in the Inspector; Sketchfab models are often in centimetres.", "Floating: select it and press End to snap it to the ground."], checks: ["model-missing-textures", "recent-errors"] },
  { id: "fix-crash", title: "Something broke or crashed", problem: true, keywords: ["crash", "error", "bug", "broken", "frozen"],
    steps: ["Your work autosaves: reopen and pick it under Recover if needed.", "The checks below list recent errors and anything odd in the project."], checks: ["recent-errors", "offline", "renderer"] },
  { id: "fix-captions", title: "Captions or speaker detection don't work", problem: true, keywords: ["captions not working", "transcribe failed", "no speech", "speaker detection failed"],
    steps: ["The speech and voice models download once from Hugging Face; the first run needs internet.", "Make sure the range has audible speech and the audio track isn't muted."], checks: ["no-audio-clips", "muted-tracks", "recent-errors"] },
];
