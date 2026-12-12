import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { AskApex, type AskSources } from "../src/renderer/model/help/ask";
import { ARTICLES } from "../src/renderer/model/help/articles";
import { editDistance, expandQuery, isTroubleshooting, stem } from "../src/renderer/model/help/search";
import { CHECKS, runChecks, type DiagContext } from "../src/renderer/model/help/diagnostics";
import { LOOKS } from "../src/renderer/model/looks";
import { ASSET_CATEGORIES } from "../src/renderer/model/assets";
import { SHORTCUTS } from "../src/renderer/shortcuts";

const root = path.resolve(__dirname, "../../..");
const commandsSrc = fs.readFileSync(path.join(root, "apps/desktop/src/renderer/commands.ts"), "utf8");
const COMMANDS = [...commandsSrc.matchAll(/"([a-z0-9A-Z.]+)": \{ label: "([^"]+)"/g)].map((m) => ({ id: m[1]!, label: m[2]! }));
const effectsSrc = fs.readdirSync(path.join(root, "packages/engine/src/effects")).map((f) => fs.readFileSync(path.join(root, "packages/engine/src/effects", f), "utf8")).join("\n");
const EFFECTS = [...effectsSrc.matchAll(/type: "((?:color|blur|stylize|utility|distort|transform|audio)\.[a-z0-9-]+)",\s*label: "([^"]+)",\s*category: "([^"]+)"/g)].map((m) => ({ type: m[1]!, label: m[2]!, category: m[3]! as never }));
const shortcutOf = (id: string) => Object.entries(SHORTCUTS).find(([, c]) => c === id)?.[0];

const src: AskSources = {
  commands: COMMANDS.map((c) => ({ ...c, shortcut: shortcutOf(c.id) })),
  effects: EFFECTS, looks: LOOKS.map((l) => ({ id: l.id, label: l.label })), assetCategories: ASSET_CATEGORIES,
};
const apex = new AskApex(src);
const top = (q: string) => apex.ask(q).articles[0]?.id;

describe("Ask Apex search", () => {
  it("found the app's commands and effects to index", () => {
    expect(COMMANDS.length).toBeGreaterThan(60);
    expect(EFFECTS.length).toBeGreaterThan(20);
  });

  it("answers how-to questions in people's own words", () => {
    const cases: [string, string][] = [
      ["how do i add subtitles", "captions"],
      ["copy the walk from one character to another", "3d-moves"],
      ["use motion capture on my character", "3d-moves"],
      ["save an animation to reuse later", "3d-moves"],
      ["auto transcribe my video", "captions"],
      ["cut the clip in half", "split"],
      ["slowmo", "speed"],
      ["speed ramp into slow motion", "speed-ramp"],
      ["make the camera stick to the gun while he runs", "3d-camera-shots"],
      ["fixed camera angle on a moving truck", "3d-camera-shots"],
      ["nvg effect", "looks"],
      ["colour grade my footage", "color"],
      ["make the mouth move when he talks", "3d-face"],
      ["open a door", "3d-doors"],
      ["download a realistic tank", "3d-assets"],
      ["render to youtube", "export"],
      ["who is talking colours", "speakers"],
      ["follow a moving car with text", "tracking"],
      ["make a ragdoll fall", "3d-physics"],
      ["4k 120fps sequence", "sequence-settings"],
      ["move his fingers", "3d-posing"],
      ["get rid of background hiss", "audio-clean"],
      ["text slam in animation", "text-animation"],
    ];
    const misses = cases.filter(([q, want]) => top(q) !== want).map(([q, want]) => `${q} → ${top(q)} (want ${want})`);
    expect(misses).toEqual([]);
  });

  it("corrects typos", () => {
    expect(top("captoins")).toBe("captions");
    expect(top("stabalize shaky footage")).toBe("stabilize");
    expect(top("ragdol")).toBe("3d-physics");
    expect(top("exprot video")).toBe("export");
  });

  it("leads with problem articles for troubleshooting questions", () => {
    const cases: [string, string, string][] = [
      ["why is there no sound", "fix-audio", "muted-tracks"],
      ["playback is laggy and choppy", "fix-slow", "renderer"],
      ["black screen in the preview", "fix-black", "disabled-clips"],
      ["my export failed", "fix-export", "encoders"],
      ["audio is out of sync", "fix-sync", "fps-mismatch"],
      ["the model is all white with no textures", "fix-3d-model", "model-missing-textures"],
      ["media offline red clips", "fix-offline", "offline"],
    ];
    for (const [q, art, check] of cases) {
      const r = apex.ask(q);
      expect(r.troubleshooting, q).toBe(true);
      expect(r.articles[0]?.id, q).toBe(art);
      expect(r.checks, q).toContain(check);
    }
    expect(isTroubleshooting("how do i add captions")).toBe(false);
  });

  it("offers things to do right now", () => {
    const blur = apex.ask("add a blur").doItems.map((d) => d.action);
    expect(blur).toContainEqual(expect.objectContaining({ kind: "effect", type: "blur.gaussian" }));
    const split = apex.ask("split").doItems[0]!;
    expect(split.action).toEqual({ kind: "command", id: "clip.split" });
    expect(split.shortcut).toBe("s");
    expect(apex.ask("thermal white hot").doItems.map((d) => d.action)).toContainEqual(expect.objectContaining({ kind: "look", id: "thermal-white" }));
    expect(apex.ask("helicopter models").doItems.map((d) => d.action)).toContainEqual(expect.objectContaining({ kind: "tab", tab: "assets:helicopters" }));
  });

  it("articles only point at things that exist", () => {
    const cmdIds = new Set(COMMANDS.map((c) => c.id)), fx = new Set(EFFECTS.map((e) => e.type)), looks = new Set(LOOKS.map((l) => l.id));
    const tabs: Record<string, string[]> = { left: ["media", "sounds", "titles", "captions", "mixer"], scene: ["outliner", "maps", "assets"] };
    for (const a of ARTICLES) {
      for (const act of a.actions ?? []) {
        if (act.kind === "command") expect(cmdIds.has(act.id), `${a.id}: ${act.id}`).toBe(true);
        if (act.kind === "effect") expect(fx.has(act.type), `${a.id}: ${act.type}`).toBe(true);
        if (act.kind === "look") expect(looks.has(act.id), `${a.id}: ${act.id}`).toBe(true);
        if (act.kind === "tab") expect(tabs[act.panel]).toContain(act.tab);
      }
      for (const c of a.checks ?? []) expect(CHECKS[c], `${a.id}: check ${c}`).toBeTruthy();
    }
    expect(new Set(ARTICLES.map((a) => a.id)).size).toBe(ARTICLES.length);
  });

  it("search basics", () => {
    expect(stem("masking")).toBe("mask");
    expect(stem("stopped")).toBe("stop");
    expect(editDistance("captoins", "captions")).toBe(1);
    expect(expandQuery("subtitles").map((t) => t.term)).toContain("caption");
  });
});

describe("Ask Apex checks", () => {
  const F = 705_600_000;
  const z = <T,>(v: T) => ({ value: v });
  const tf = { position: z([0, 0]), scale: z([1, 1]), rotation: z(0), anchor: z([0, 0]), crop: { left: z(0), right: z(0), top: z(0), bottom: z(0) }, opacity: z(1), blendMode: "normal" };
  const ctx = (): DiagContext => ({
    playhead: F / 2, errors: [], renderBackend: "webgl2", gpuName: "Test GPU", hardwareEncoders: 0,
    project: {
      media: [{ id: "m1", kind: "video", name: "clip.mp4", path: "/x/clip.mp4", offline: true, video: { codec: "hevc", width: 3840, height: 2160, fps: { num: 120, den: 1 }, pixelFormat: "yuv420p10le", bitDepth: 10, variableFrameRate: true } }],
      scenes: [{ id: "sc", name: "Scene 1", objects: [], environment: { ambient: z([0, 0, 0, 1]), background: { type: "color", color: [0, 0, 0, 1] } }, render: { pathTraced: { enabled: true, samples: 512, bounces: 4 } } }],
    } as never,
    sequence: {
      id: "s", settings: { width: 3840, height: 2160, fps: { num: 30, den: 1 } },
      videoTracks: [{ id: "v1", name: "V1", muted: false, clips: [
        { id: "c1", type: "media", name: "clip", mediaId: "m1", start: 0, duration: F, enabled: false, effects: [], transform: { ...tf, opacity: z(0) } },
      ] }, { id: "v2", name: "V2", muted: false, clips: [{ id: "c2", type: "scene3d", name: "3D", sceneId: "sc", start: 0, duration: F, enabled: true, effects: [], transform: tf }] }],
      audioTracks: [{ id: "a1", name: "A1", muted: true, solo: true, clips: [{ id: "c3", type: "media", name: "voice", mediaId: "m1", start: 0, duration: F, enabled: true, effects: [], audio: { gainDb: z(-80), pan: z(0), muted: false } }] }],
    } as never,
  });

  it("finds the problems a black, silent, slow project has", () => {
    const f = runChecks(ctx());
    const titles = f.map((x) => `${x.level}:${x.check}`);
    for (const want of ["problem:offline", "problem:disabled-clips", "problem:zero-opacity", "problem:scene-camera", "problem:scene-light", "problem:muted-tracks",
      "warning:solo-tracks", "problem:silent-clips", "warning:renderer", "warning:heavy-media", "warning:encoders", "warning:pathtrace-export", "problem:fps-mismatch"]) expect(titles).toContain(want);
    expect(f.findIndex((x) => x.level === "warning")).toBeGreaterThan(f.findLastIndex((x) => x.level === "problem"));
  });

  it("fixes are undoable project edits that clear the problem", () => {
    const c = ctx();
    for (const f of runChecks(c)) if (f.fix) f.fix.edit(c.project.sequences ? c.project : ({ ...c.project, sequences: [c.sequence] } as never));
    const after = runChecks({ ...c, project: { ...c.project, sequences: [c.sequence] } as never }).filter((f) => f.level === "problem").map((f) => f.check);
    for (const fixed of ["disabled-clips", "zero-opacity", "muted-tracks", "silent-clips"]) expect(after).not.toContain(fixed);
  });

  it("reports recent errors", () => {
    const f = runChecks({ ...ctx(), errors: [{ at: Date.now(), message: "Failed to load texture body.png" }] }, ["recent-errors", "model-missing-textures"]);
    expect(f.map((x) => x.check)).toEqual(["model-missing-textures", "recent-errors"]);
  });
});
