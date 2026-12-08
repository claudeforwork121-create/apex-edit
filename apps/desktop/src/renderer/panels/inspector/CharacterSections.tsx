/**
 * Character animation in the Inspector: a bone tree (pose any bone from the
 * toes to the fingertips with the viewport gizmo), face blend shapes with
 * expression presets, audio-driven lip-sync, and body-language presets.
 */
import { useEffect, useMemo, useState } from "react";
import type { MediaAsset, ModelObject, Project, Scene3D, Vec3, Clip } from "@apex/contract";
import { coveringByName } from "@apex/contract";
import { evaluate, frameDuration, constant } from "@apex/contract";
import { useEditor, activeSequence } from "../../state/store";
import { engine } from "../../engine";
import { Section, NumberProp, VecProp, Row, type PropContext, type Locator } from "./props";
import {
  usePosing, jointPinned, setJointPinned, poseOf, mirrorName, mirrorRotation, capturePose, keyWholePose, EXPRESSIONS, applyExpression,
  lipSyncTarget, speechEnvelope, applyLipSync, talkBones, applyTalkMotion, BODY_PRESETS, applyBodyPreset, setBoneRotation,
} from "../../model/posing";
import { applyFullBody, applySpeechGestures, FULL_BODY } from "../../model/body-motion";
import { ACTIONS, ACTION_GROUPS, actionSeconds, applyAction } from "../../model/actions";
import { analyzeVisemes, applyVisemes, gateCurves, morphCurves, speakerGate, visemeRig } from "../../model/visemes";

type Apply = (label: string, fn: (o: ModelObject) => void) => void;

const objIn = (p: Project, sceneId: string, id: string) => p.scenes.find((s) => s.id === sceneId)?.objects.find((o) => o.id === id);

/** Bones (parents first) from the model info, falling back to named parts. */
function boneList(asset: MediaAsset | undefined): { name: string; depth: number }[] {
  const m = asset?.model;
  if (!m) return [];
  const src = m.bones?.length ? m.bones : m.parts.map((p) => ({ name: p.name, parent: m.parts.find((q) => q.id === p.parentId)?.name }));
  const byParent = new Map<string | undefined, string[]>();
  const names = new Set(src.map((b) => b.name));
  for (const b of src) { const k = b.parent && names.has(b.parent) ? b.parent : undefined; byParent.set(k, [...(byParent.get(k) ?? []), b.name]); }
  const out: { name: string; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (p: string | undefined, d: number) => { for (const n of byParent.get(p) ?? []) { if (seen.has(n)) continue; seen.add(n); out.push({ name: n, depth: d }); walk(n, d + 1); } };
  walk(undefined, 0);
  return out.filter((b) => !/_end$|end$/i.test(b.name));
}

export function SkeletonSection({ obj, scene, asset, ctx, apply }: { obj: ModelObject; scene: Scene3D; asset: MediaAsset | undefined; ctx: PropContext; apply: Apply }) {
  const posing = usePosing();
  const [q, setQ] = useState("");
  const bones = useMemo(() => boneList(asset), [asset]);
  // A hovered row that disappears (panel closed, another object picked) mustn't leave the highlight on.
  useEffect(() => () => usePosing.getState().set({ hover: null }), [obj.id]);
  const all = bones.map((b) => b.name);
  const active = posing.objectId === obj.id;
  const sel = active ? posing.bone : null;
  const tol = useEditor((s) => frameDuration(activeSequence(s).settings.fps) / 2);
  const autoKey = useEditor((s) => s.autoKey);
  if (!bones.length) return null;
  const shown = q ? bones.filter((b) => b.name.toLowerCase().includes(q.toLowerCase())) : bones;
  const pose = sel ? obj.poses[sel] : undefined;
  const other = sel ? mirrorName(sel, all) : null;
  const t = ctx.local;
  const L = (f: (o: ModelObject) => unknown) => (p: Project) => { const o = objIn(p, scene.id, obj.id); return o?.kind === "model" ? f(o) : undefined; };

  return (
    <Section title={`Skeleton (${bones.length} bones)`} defaultOpen={active}>
      <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
        <button className={`btn ${active ? "primary" : ""}`} style={{ flex: 1 }} onClick={() => posing.set(active ? { objectId: null, bone: null } : { objectId: obj.id, bone: posing.bone && all.includes(posing.bone) ? posing.bone : null })}>
          {active ? "Done posing" : "Pose bones"}
        </button>
        <input className="input" placeholder="Find bone" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }} onKeyDown={(e) => e.stopPropagation()} />
      </div>
      {active && <div className="muted" style={{ fontSize: 11, marginBottom: 6 }}>Click a joint in the 3D view or a bone below. <b>Move (W)</b> pulls or pushes it: the bones above it turn to follow without stretching, the torso leans when the limb can't reach, and the body comes along last. <b>Rotate (E)</b> turns just that bone. <b>Pin (P)</b> holds a joint in place (red diamond) while you pull others — pin a hand on a table, then pull the hips. Turn on auto-key to keyframe as you pose.</div>}
      {active && <label className="check" style={{ fontSize: 12, marginBottom: 4, display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={posing.pinFeet} onChange={(e) => posing.set({ pinFeet: e.target.checked })} />Keep feet planted while pulling (off: the whole body follows)</label>}
      {active && <label className="check" style={{ fontSize: 12, marginBottom: 4, display: "flex", gap: 6, alignItems: "center" }} title="Knees and elbows bend one way, shoulders, hips, spine, neck and fingers stay within real human ranges. Turn off for cartoon or non-human rigs."><input type="checkbox" checked={posing.limits} onChange={(e) => posing.set({ limits: e.target.checked })} />Natural joint limits</label>}
      {active && <label className="check" style={{ fontSize: 12, marginBottom: 4, display: "flex", gap: 6, alignItems: "center" }} title="Joints that bend no part of the mesh: IK targets, weapon/attachment points, the armature root"><input type="checkbox" checked={posing.helpers} onChange={(e) => posing.set({ helpers: e.target.checked })} />Show helper joints</label>}
      {active && <label className="check" style={{ fontSize: 12, marginBottom: 4, display: "flex", gap: 6, alignItems: "center" }} title="Stick figures of the pose at the previous key (orange) and the next key (green). [ and ] jump between keys."><input type="checkbox" checked={posing.ghosts} onChange={(e) => posing.set({ ghosts: e.target.checked })} />Ghost poses (previous / next key)</label>}
      {active && Object.keys(posing.pins[obj.id] ?? {}).length > 0 && <button className="btn" style={{ fontSize: 11, marginBottom: 6 }} onClick={() => { const { [obj.id]: _drop, ...rest } = posing.pins; posing.set({ pins: rest }); }}>Clear pins (back to feet only)</button>}
      <div className="bone-tree">
        {shown.map((b) => (
          <div key={b.name} className={`bone-row ${sel === b.name ? "sel" : ""}`} style={{ paddingLeft: 6 + (q ? 0 : b.depth * 10) }}
            onClick={() => posing.set({ objectId: obj.id, bone: b.name })} title={b.name}
            onMouseEnter={() => posing.set({ hover: { objectId: obj.id, bone: b.name } })} onMouseLeave={() => posing.set({ hover: null })}>
            <span className={`bone-dot ${obj.poses[b.name] ? "posed" : ""}`} />{b.name}{active && jointPinned(posing, obj.id, b.name) && <span className="muted" title="Pinned: stays put while pulling" style={{ marginLeft: 4, color: "#ff4d5e" }}>◆</span>}
          </div>
        ))}
      </div>
      {active && sel && (
        <div style={{ marginTop: 8 }}>
          <div style={{ fontWeight: 600, margin: "4px 0" }}>{sel}</div>
          <VecProp label="Rotation" a={pose?.rotation ?? constant<Vec3>([0, 0, 0])} locate={L((o) => poseOf(o as ModelObject, sel).rotation) as Locator<Vec3>} ctx={ctx} step={0.5} decimals={1} unit="°" />
          <VecProp label="Offset" a={pose?.position ?? constant<Vec3>([0, 0, 0])} locate={L((o) => poseOf(o as ModelObject, sel).position) as Locator<Vec3>} ctx={ctx} step={0.01} decimals={3} />
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
            <button className={`btn ${jointPinned(posing, obj.id, sel) ? "primary" : ""}`} title="A pinned joint stays where it is while you pull other joints; its two parent bones bend to hold it (P)" onClick={() => setJointPinned(obj.id, sel, !jointPinned(posing, obj.id, sel))}>{jointPinned(posing, obj.id, sel) ? "Unpin joint" : "Pin joint"}</button>
            <button className="btn" onClick={() => apply(`Reset ${sel}`, (o) => { delete o.poses[sel]; })}>Reset bone</button>
            {other && <button className="btn" title={`Copy this rotation, mirrored, to ${other}`} onClick={() => apply(`Mirror to ${other}`, (o) => {
              const r = evaluate(poseOf(o, sel).rotation, t) as Vec3;
              setBoneRotation(o, other, t, mirrorRotation(r), autoKey || !!o.poses[other]?.rotation.keyframes?.length, tol);
            })}>Mirror to {other}</button>}
          </div>
        </div>
      )}
      {active && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
          <button className="btn" title="Keyframe every posed bone at the playhead" onClick={() => apply("Key whole pose", (o) => { keyWholePose(o, t, tol); })}>Key whole pose</button>
          <button className="btn" onClick={() => { posing.set({ clipboard: capturePose(obj, t) }); useEditor.getState().toast("success", "Pose copied", `${Object.keys(obj.poses).length} bones`); }}>Copy pose</button>
          <button className="btn" disabled={!posing.clipboard} onClick={() => apply("Paste pose", (o) => { for (const [b, r] of Object.entries(posing.clipboard ?? {})) if (all.includes(b)) setBoneRotation(o, b, t, r, true, tol); })}>Paste pose</button>
          <button className="btn" disabled={!posing.clipboard} title="Paste with left and right swapped" onClick={() => apply("Paste mirrored pose", (o) => {
            for (const [b, r] of Object.entries(posing.clipboard ?? {})) { const m = mirrorName(b, all) ?? b; if (all.includes(m)) setBoneRotation(o, m, t, m === b ? [r[0], -r[1], -r[2]] : mirrorRotation(r), true, tol); }
          })}>Paste mirrored</button>
          <button className="btn ghost" onClick={() => apply("Clear pose", (o) => { o.poses = {}; })}>Clear all</button>
        </div>
      )}
    </Section>
  );
}

export function FaceSection({ obj, scene, asset, ctx, apply }: { obj: ModelObject; scene: Scene3D; asset: MediaAsset | undefined; ctx: PropContext; apply: Apply }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [gestures, setGestures] = useState(0);
  const seq = useEditor((s) => activeSequence(s));
  const projectMedia = useEditor((s) => s.project.media);
  const tol = frameDuration(seq.settings.fps) / 2;
  const morphs = asset?.model?.morphTargets ?? [];
  const bones = (asset?.model?.bones ?? []).map((b) => b.name);
  const target = lipSyncTarget(morphs, bones.length ? bones : (asset?.model?.parts ?? []).map((p) => p.name));
  const partNames = (asset?.model?.parts ?? []).map((p) => p.name);
  const coverOf = (n: string) => obj.coverings?.[n] ?? coveringByName(n);
  const coverParts = partNames.filter((n) => coverOf(n) || obj.coverings?.[n]);
  // A hard helmet or mask over the face hides the mouth: perform the line with the head as well.
  const hardFace = partNames.some((n) => /(helmet|visor|face.?plate|gas.?mask|respirator)/i.test(n) && coverOf(n) === "rigid");
  // Audio clips that play while this scene is on the timeline.
  const sceneClips = seq.videoTracks.flatMap((tr) => tr.clips).filter((c): c is Clip & { type: "scene3d" } => c.type === "scene3d" && c.sceneId === scene.id);
  const audioClips = seq.audioTracks.flatMap((tr) => tr.clips).filter((c): c is Clip & { type: "media" } => c.type === "media" && sceneClips.some((s) => c.start < s.start + s.duration && c.start + c.duration > s.start));
  if (!morphs.length && !target) return null;
  const shown = morphs.filter((m) => m.toLowerCase().includes(q.toLowerCase()));
  const L = (name: string) => (p: Project) => { const o = objIn(p, scene.id, obj.id); return o?.kind === "model" ? ((o.morphs ??= {})[name] ??= constant(0)) : undefined; };

  const lipSync = async (clipId: string) => {
    const st = useEditor.getState();
    const ac = audioClips.find((c) => c.id === clipId);
    if (!ac || !target) return;
    setBusy(true);
    try {
      const BPS = 60;
      const F = 705_600_000;
      // Source time (flicks) → scene time, or null outside the clip or the scene.
      const sceneTimeOf = (src: number) => {
        if (src < ac.sourceIn || src > ac.sourceIn + ac.duration * ac.speed) return null;
        const tl = ac.start + (src - ac.sourceIn) / (ac.speed || 1);
        const sc = sceneClips.find((s) => tl >= s.start && tl < s.start + s.duration);
        return sc ? Math.round(sc.sceneIn + tl - sc.start) : null;
      };
      const rig = visemeRig(morphs);
      let n = 0; let gestureErr: string | null = null;
      // Only this character's lines, when speakers were detected and one is chosen for them.
      const segs = obj.speaker !== undefined ? projectMedia.find((m) => m.id === ac.mediaId)?.speakers?.segments : undefined;
      const who = obj.speaker !== undefined ? projectMedia.find((m) => m.id === ac.mediaId)?.speakers?.names[obj.speaker] ?? `Speaker ${obj.speaker + 1}` : null;
      if (rig && engine.getAudioSamples) {
        // Spectral visemes: vowel shapes from formants, s/f hiss, closed lips on m/b/p.
        const SR = 16000;
        const from = ac.sourceIn, to = ac.sourceIn + ac.duration * (ac.speed || 1);
        const samples = await engine.getAudioSamples(ac.mediaId, from, to, { sampleRate: SR });
        const curves = morphCurves(analyzeVisemes(samples, SR, BPS), rig);
        // Analysis frame i is centred 16 ms into its window.
        const frameSrc = (i: number) => from + ((i / BPS) + 0.016) * F;
        if (segs) gateCurves(curves, speakerGate(segs, obj.speaker!, curves.values().next().value?.length ?? 0, frameSrc, BPS));
        st.apply("Lip-sync", (d) => {
          const o = objIn(d, scene.id, obj.id);
          if (o?.kind !== "model") return;
          n = applyVisemes(o, curves, (i) => sceneTimeOf(frameSrc(i)));
          const env = new Float32Array(curves.values().next().value?.length ?? 0);
          for (const c of curves.values()) for (let i = 0; i < env.length; i++) env[i] = Math.max(env[i]!, c[i]!);
          if (gestures > 0) { const g = applySpeechGestures(o, asset?.model?.bones ?? [], env, BPS, (i) => sceneTimeOf(frameSrc(i)), gestures); if (typeof g === "number") n += g; else gestureErr = g.error; }
          if (hardFace) {
            const tb = talkBones(bones);
            let seed = 7; for (const ch of obj.id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
            if (tb) n += applyTalkMotion(o, tb, env, BPS, (i) => sceneTimeOf(frameSrc(i)), seed);
          }
        });
        st.toast(n ? "success" : "warning", n ? `Lip-sync: ${n} keyframes on ${curves.size} mouth shapes${who ? ` (${who}'s lines only)` : ""}` : who ? `${who} doesn't speak in that clip` : "No speech found in that clip",
          rig.family === "arkit" ? "Vowels, s/f and m/b/p shapes from the speech, on the ARKit mouth blend shapes." : "Vowels, s/f and m/b/p shapes from the speech, on the model's viseme blend shapes.");
      } else {
        const peaks = await engine.getWaveform(ac.mediaId, BPS);
        const env = speechEnvelope(peaks);
        if (segs) { const g = speakerGate(segs, obj.speaker!, env.length, (i) => (i / BPS) * F, BPS); for (let i = 0; i < env.length; i++) env[i] = env[i]! * g[i]!; }
        const tb = target.kind === "head" ? talkBones(bones.length ? bones : (asset?.model?.parts ?? []).map((p) => p.name)) : null;
        let seed = 7; for (const ch of obj.id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
        st.apply("Lip-sync", (d) => {
          const o = objIn(d, scene.id, obj.id);
          if (o?.kind !== "model") return;
          // No face to move (helmet, mask, robot): perform the line with the head, neck and chest instead.
          n = tb ? applyTalkMotion(o, tb, env, BPS, (i) => sceneTimeOf((i / BPS) * F), seed) : applyLipSync(o, target, env, (i) => sceneTimeOf((i / BPS) * F));
          if (gestures > 0) { const g = applySpeechGestures(o, asset?.model?.bones ?? [], env, BPS, (i) => sceneTimeOf((i / BPS) * F), gestures); if (typeof g === "number") n += g; else gestureErr = g.error; }
        });
        st.toast(n ? "success" : "warning", n ? `Lip-sync: ${n} keyframes` : "No speech found in that clip",
          target.kind === "head" ? "No face to animate, so the head nods on stressed words and turns per phrase, with the neck and chest following." : target.kind === "jaw" ? `Animated the ${target.bone} bone.` : `Animated ${target.name}${target.kind === "morph" && target.secondary ? ` and ${target.secondary}` : ""} (it has no separate vowel shapes, so the mouth follows loudness).`);
      }
      if (gestureErr) st.toast("warning", "Hand gestures", gestureErr);
    } catch (e) {
      st.toast("error", "Lip-sync failed", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };

  return (
    <Section title={morphs.length ? `Face (${morphs.length} shapes)` : "Speech"} defaultOpen={false}>
      {morphs.length > 0 && (
        <Row label="Expression">
          <select className="input" style={{ flex: 1 }} value="" onChange={(e) => {
            const id = e.target.value; if (!id) return;
            apply(`Expression: ${EXPRESSIONS.find((x) => x.id === id)?.label}`, (o) => { applyExpression(o, morphs, id, ctx.local, tol); });
          }}>
            <option value="">Key an expression…</option>
            {EXPRESSIONS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
        </Row>
      )}
      {(() => {
        // Detected speakers in the voice clips under this scene (Captions tab → Detect speakers).
        const names: string[] = [];
        for (const c of audioClips) projectMedia.find((m) => m.id === c.mediaId)?.speakers?.names.forEach((n, i) => { names[i] ??= n; });
        if (!names.length) return null;
        return (
          <Row label="Speaker">
            <select className="input" style={{ flex: 1 }} value={obj.speaker ?? ""} title="Which voice this character speaks with; lip-sync follows only their lines"
              onChange={(e) => apply("Character speaker", (o) => { if (e.target.value === "") delete o.speaker; else o.speaker = Number(e.target.value); })}>
              <option value="">Everyone</option>
              {names.map((n, i) => <option key={i} value={i}>{n}</option>)}
            </select>
          </Row>
        );
      })()}
      {(asset?.model?.bones?.length ?? 0) > 0 && (
        <Row label="Hand gestures">
          <select className="input" style={{ flex: 1 }} value={gestures} onChange={(e) => setGestures(Number(e.target.value))} title="Arms and hands move with the speech when you lip-sync">
            <option value={0}>Off</option><option value={1}>Natural</option><option value={2}>Animated</option><option value={3}>Theatrical</option>
          </select>
        </Row>
      )}
      <Row label="Lip-sync to">
        <select className="input" style={{ flex: 1 }} value="" disabled={busy || !audioClips.length} onChange={(e) => { if (e.target.value) void lipSync(e.target.value); }}>
          <option value="">{busy ? "Analysing…" : audioClips.length ? "Choose a voice clip…" : "No audio under this scene"}</option>
          {audioClips.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Row>
      {coverParts.length > 0 && (
        <div className="cover-list" data-testid="coverings">
          <div className="muted" style={{ fontSize: 11, margin: "6px 0 2px" }}>Face coverings: rigid gear (helmets, visors, metal) never bends with the face; soft gear (balaclavas, ski masks, scarves) moves like skin.{hardFace ? " A hard helmet hides the mouth, so lip-sync also moves the head." : ""}</div>
          {coverParts.map((n) => (
            <Row key={n} label={n}>
              <select className="input" style={{ flex: 1 }} value={obj.coverings?.[n] ?? "auto"} title={`Auto: ${coveringByName(n) ?? "not a covering"}`}
                onChange={(e) => apply(`Covering: ${n}`, (o) => { const v = e.target.value; o.coverings ??= {}; if (v === "auto") delete o.coverings[n]; else o.coverings[n] = v as "rigid" | "soft"; })}>
                <option value="auto">Auto ({coveringByName(n) === "soft" ? "soft" : "rigid"})</option>
                <option value="rigid">Rigid (helmet, metal)</option>
                <option value="soft">Soft (fabric, follows face)</option>
              </select>
            </Row>
          ))}
        </div>
      )}
      {partNames.length > 0 && morphs.length > 0 && (
        <Row label="Covering">
          <select className="input" style={{ flex: 1 }} value="" title="Mark another part as a face covering" onChange={(e) => { const n = e.target.value; if (n) apply(`Covering: ${n}`, (o) => { (o.coverings ??= {})[n] = "soft"; }); }}>
            <option value="">Mark a part as a face covering…</option>
            {partNames.filter((n) => !coverParts.includes(n)).slice(0, 200).map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </Row>
      )}
      {!morphs.length && target?.kind === "head" && <div className="muted" style={{ fontSize: 11 }}>No face shapes on this model, so lip-sync moves the head in time with the voice; body-language presets below help sell emotion. If the model should have a face rig, import its original file: converted downloads (Sketchfab's glTF/GLB, for example) often drop blend shapes, while the original FBX keeps them.</div>}
      {morphs.length > 0 && (
        <>
          <input className="input" placeholder="Find shape" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: "100%", margin: "6px 0" }} onKeyDown={(e) => e.stopPropagation()} />
          <div className="morph-list">
            {shown.map((m) => (
              <NumberProp key={m} label={m} a={obj.morphs?.[m] ?? constant(0)} locate={L(m) as Locator<number>} ctx={ctx} step={1} min={0} max={100} decimals={0} scale={100} unit="%" slider={[0, 100]} />
            ))}
          </div>
        </>
      )}
    </Section>
  );
}

export function BodyLanguageSection({ asset, ctx, apply }: { obj: ModelObject; asset: MediaAsset | undefined; ctx: PropContext; apply: Apply }) {
  const bones = (asset?.model?.bones ?? []).map((b) => b.name);
  if (!bones.length) return null;
  return (
    <Section title="Body language" defaultOpen={false}>
      <div className="muted" style={{ fontSize: 11, marginBottom: 6 }}>Adds editable keyframes starting at the playhead. Useful for masked characters with no face.</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {BODY_PRESETS.map((p) => (
          <button key={p.id} className="btn" onClick={() => apply(p.label, (o) => { applyBodyPreset(o, bones, p.id, ctx.local); })}>{p.label}</button>
        ))}
      </div>
      <div className="muted" style={{ fontSize: 11, margin: "8px 0 6px" }}>Full-body motions (whole skeleton, feet kept on the floor):</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {FULL_BODY.map((p) => (
          <button key={p.id} className="btn" data-testid={`fullbody-${p.id}`} onClick={() => {
            let err: string | null = null;
            apply(p.label, (o) => { const r = applyFullBody(o, asset?.model?.bones ?? [], p.id, ctx.local); if (typeof r !== "number") err = r.error; });
            if (err) useEditor.getState().toast("warning", p.label, err);
          }}>{p.label}</button>
        ))}
      </div>
    </Section>
  );
}

/** Ready-made actions: search, groups, speed, bigger/smaller, in place, repeats. */
export function ActionsSection({ asset, ctx, apply }: { obj: ModelObject; asset: MediaAsset | undefined; ctx: PropContext; apply: Apply }) {
  const [q, setQ] = useState("");
  const [speed, setSpeed] = useState(1);
  const [size, setSize] = useState(1);
  const [inPlace, setInPlace] = useState(false);
  const [repeat, setRepeat] = useState(1);
  const bones = asset?.model?.bones ?? [];
  if (!bones.length) return null;
  const needle = q.trim().toLowerCase();
  const hits = ACTIONS.filter((a) => !needle || a.label.toLowerCase().includes(needle) || a.group.toLowerCase().includes(needle) || a.id.toLowerCase().includes(needle));
  const run = (id: string, label: string) => {
    let err: string | null = null;
    apply(`Action: ${label}`, (o) => { const r = applyAction(o, bones, id, ctx.local, { speed, exaggeration: size, inPlace, repeat }); if (typeof r !== "number") err = r.error; });
    if (err) useEditor.getState().toast("warning", label, err);
  };
  const slider = (label: string, v: number, set: (n: number) => void, min: number, max: number, step: number, fmt: (n: number) => string, title: string) => (
    <Row label={label}>
      <input type="range" min={min} max={max} step={step} value={v} title={title} onChange={(e) => set(Number(e.target.value))} style={{ flex: 1 }} />
      <span className="muted" style={{ width: 44, textAlign: "right", fontSize: 11 }}>{fmt(v)}</span>
    </Row>
  );
  return (
    <Section title="Actions" defaultOpen={false}>
      <div className="muted" style={{ fontSize: 11, marginBottom: 6 }}>Ready-made moves, keyed from the playhead as ordinary keyframes you can edit or retime. Walks and jumps move the character unless "In place" is on.</div>
      <input className="input" data-testid="actions-search" placeholder="Search actions (walk, punch, wave…)" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} style={{ width: "100%", marginBottom: 6 }} />
      {slider("Speed", speed, setSpeed, 0.25, 3, 0.05, (n) => `${n.toFixed(2)}×`, "Playback speed")}
      {slider("Size", size, setSize, 0.3, 1.8, 0.05, (n) => (n < 0.95 ? "smaller" : n > 1.05 ? "bigger" : "normal"), "Smaller (subtle) to bigger (exaggerated)")}
      {slider("Repeat", repeat, setRepeat, 1, 10, 1, (n) => `${n}×`, "Times to play")}
      <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, margin: "4px 0 8px" }}>
        <input type="checkbox" checked={inPlace} onChange={(e) => setInPlace(e.target.checked)} /> In place (don't move the character)
      </label>
      {ACTION_GROUPS.map((g) => {
        const list = hits.filter((a) => a.group === g); if (!list.length) return null;
        return (
          <div key={g} style={{ marginBottom: 8 }}>
            <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>{g}</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
              {list.map((a) => (
                <button key={a.id} className="btn" data-testid={`action-${a.id}`} title={`${actionSeconds(a, { speed, repeat }).toFixed(1)} s${a.loop ? " · loops" : ""}`} onClick={() => run(a.id, a.label)}>{a.label}</button>
              ))}
            </div>
          </div>
        );
      })}
      {!hits.length && <div className="muted" style={{ fontSize: 11 }}>No actions match "{q}".</div>}
    </Section>
  );
}
