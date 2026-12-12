import type { Project, SceneObject, Scene3D, Color, Transform3D, MaterialOverride, Animatable } from "@apex/contract";
import { secondsToFlicks, flicksToSeconds, constant, evaluate, isAngleDof, MATE_DOFS, solveAssembly } from "@apex/contract";

const MATE_DOF_NAMES: Record<string, string> = { rz: "angle", tz: "offset", tx: "X", ty: "Y", ry: "tilt", rx: "roll", turn: "turn" };
import { useEditor, editingScene } from "../../state/store";
import { colorToHex, hexToColor } from "../../ui/common";
import { SkeletonSection, FaceSection, BodyLanguageSection } from "./CharacterSections";
import { MovesSection } from "./MovesSection";
import { PhysicsSection, ScenePhysicsSection } from "./PhysicsSections";
import { ScreenSection } from "./ScreenSection";
import { Section, NumberProp, VecProp, ColorProp, BoolProp, Row, type PropContext, type Locator } from "./props";
import { LensRow } from "./LensRow";
import { MannequinRows } from "./MannequinRows";
import { CopyMotionRows } from "./CopyMotionRows";
import { CaptureRows } from "./CaptureRows";

const sceneIn = (p: Project, id: string | null): Scene3D | undefined => p.scenes.find((s) => s.id === id);
const objIn = (p: Project, sceneId: string | null, objId: string): SceneObject | undefined => sceneIn(p, sceneId)?.objects.find((o) => o.id === objId);

function TransformRows({ tf, loc, ctx }: { tf: Transform3D; loc: (f: (t: Transform3D) => Animatable) => Locator; ctx: PropContext }) {
  return (
    <>
      <VecProp label="Position" a={tf.position} locate={loc((t) => t.position) as Locator<[number, number, number]>} ctx={ctx} step={0.01} decimals={3} unit="m" />
      <VecProp label="Rotation" a={tf.rotation} locate={loc((t) => t.rotation) as Locator<[number, number, number]>} ctx={ctx} step={0.5} decimals={1} unit="°" />
      <VecProp label="Scale" a={tf.scale} locate={loc((t) => t.scale) as Locator<[number, number, number]>} ctx={ctx} step={0.01} decimals={3} linkable />
    </>
  );
}

function SceneSettings({ scene, ctx }: { scene: Scene3D; ctx: PropContext }) {
  const apply = (label: string, fn: (s: Scene3D) => void) => useEditor.getState().apply(label, (d) => { const s = sceneIn(d, scene.id); if (s) fn(s); });
  const env = scene.environment;
  const L = <T,>(f: (s: Scene3D) => T) => (p: Project) => { const s = sceneIn(p, scene.id); return s ? f(s) : undefined; };
  return (
    <>
      <Section title="Scene">
        <Row label="Name"><input className="input" style={{ flex: 1 }} defaultValue={scene.name} key={scene.id} onBlur={(e) => { const v = e.target.value.trim(); if (v) apply("Rename scene", (s) => { s.name = v; }); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} /></Row>
        <Row label="Duration">
          <input className="input" type="number" min={0.1} step={0.5} style={{ width: 80 }} value={flicksToSeconds(scene.duration).toFixed(2)} onChange={(e) => { const v = Number(e.target.value); if (v > 0) apply("Scene duration", (s) => { s.duration = secondsToFlicks(v); }); }} /> s
        </Row>
        <Row label="Active camera">
          <select className="input" style={{ flex: 1 }} value={scene.activeCameraId ?? ""} onChange={(e) => apply("Active camera", (s) => { s.activeCameraId = e.target.value || undefined; })}>
            <option value="">(none)</option>
            {scene.objects.filter((o) => o.kind === "camera").map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </Row>
        <Row label="Units">
          <select className="input" value={String(scene.unitScale)} onChange={(e) => apply("Scene units", (s) => { s.unitScale = Number(e.target.value); })}>
            <option value="1">Metres</option><option value="0.01">Centimetres</option><option value="0.001">Millimetres</option><option value="0.0254">Inches</option>
          </select>
        </Row>
      </Section>
      <Section title="Environment">
        <Row label="Background">
          <select className="input" value={env.background.type} onChange={(e) => apply("Background", (s) => {
            const t = e.target.value;
            s.environment.background = t === "color" ? { type: "color", color: [0.06, 0.065, 0.08, 1] } : t === "hdri" ? { type: "hdri", path: "", blur: 0, rotation: 0 } : { type: "transparent" };
          })}>
            <option value="color">Color</option><option value="hdri">HDRI image</option><option value="transparent">Transparent</option>
          </select>
          {env.background.type === "color" && <input type="color" className="swatch" value={colorToHex(env.background.color)} onChange={(e) => apply("Background color", (s) => { if (s.environment.background.type === "color") s.environment.background.color = hexToColor(e.target.value); })} />}
        </Row>
        {env.background.type === "hdri" && (
          <Row label="HDRI file">
            <span className="muted" style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>{env.background.path.split(/[\\/]/).pop() || "none"}</span>
            <button className="btn" onClick={async () => {
              const [p] = await window.apex.openFileDialog({ title: "Choose HDRI", filters: [{ name: "HDR images", extensions: ["hdr", "exr"] }] });
              if (p) apply("HDRI", (s) => { s.environment.background = { type: "hdri", path: p, blur: 0, rotation: 0 }; s.environment.lightingHdri = { path: p, intensity: 1, rotation: 0 }; });
            }}>Choose…</button>
          </Row>
        )}
        <ColorProp label="Ambient" a={env.ambient} locate={L((s) => s.environment.ambient) as Locator<Color>} ctx={ctx} />
        <Row label="Ground plane">
          <label className="check"><input type="checkbox" checked={env.groundPlane.enabled} onChange={(e) => apply("Ground", (s) => { s.environment.groundPlane.enabled = e.target.checked; })} />On</label>
          <label className="check"><input type="checkbox" checked={env.groundPlane.shadowOnly} onChange={(e) => apply("Ground", (s) => { s.environment.groundPlane.shadowOnly = e.target.checked; })} />Shadow only</label>
        </Row>
      </Section>
      <Section title="Render">
        <Row label="Tone mapping">
          <select className="input" value={scene.render.toneMapping} onChange={(e) => apply("Tone mapping", (s) => { s.render.toneMapping = e.target.value as Scene3D["render"]["toneMapping"]; })}>
            <option value="agx">AgX</option><option value="aces">ACES</option><option value="neutral">Neutral</option><option value="none">None</option>
          </select>
        </Row>
        <NumberProp label="Exposure" a={scene.render.exposure} locate={L((s) => s.render.exposure) as Locator<number>} ctx={ctx} step={0.05} decimals={2} unit="EV" slider={[-5, 5]} />
        <Row label="Shadows">
          <select className="input" value={scene.render.shadows} onChange={(e) => apply("Shadows", (s) => { s.render.shadows = e.target.value as Scene3D["render"]["shadows"]; })}>
            <option value="off">Off</option><option value="basic">Basic</option><option value="soft">Soft</option>
          </select>
        </Row>
        <Row label="Anti-aliasing">
          <select className="input" value={scene.render.antialias} onChange={(e) => apply("Anti-aliasing", (s) => { s.render.antialias = e.target.value as Scene3D["render"]["antialias"]; })}>
            <option value="fxaa">FXAA</option><option value="msaa4">MSAA 4×</option><option value="taa">TAA</option>
          </select>
        </Row>
        <Row label="Ambient occlusion"><input type="checkbox" checked={scene.render.ambientOcclusion} onChange={(e) => apply("AO", (s) => { s.render.ambientOcclusion = e.target.checked; })} /></Row>
        <Row label="Bloom">
          <input type="checkbox" checked={scene.render.bloom.enabled} onChange={(e) => apply("Bloom", (s) => { s.render.bloom.enabled = e.target.checked; })} />
          {scene.render.bloom.enabled && <>
            <span className="muted">strength</span><input type="range" min={0} max={3} step={0.05} value={scene.render.bloom.strength} onChange={(e) => apply("Bloom strength", (s) => { s.render.bloom.strength = Number(e.target.value); })} />
          </>}
        </Row>
        <Row label="Path-traced export">
          <input type="checkbox" checked={!!scene.render.pathTraced?.enabled} title="Exports use a path tracer: real bounced light, soft shadows and lens blur. Much slower than the live view."
            onChange={(e) => apply("Path-traced export", (s) => { s.render.pathTraced = { samples: 256, bounces: 5, ...s.render.pathTraced, enabled: e.target.checked }; })} />
        </Row>
        {scene.render.pathTraced?.enabled && <>
          <Row label="Samples per frame">
            <select className="input" value={scene.render.pathTraced.samples} onChange={(e) => apply("Path-trace samples", (s) => { s.render.pathTraced!.samples = Number(e.target.value); })}>
              {[32, 64, 128, 256, 512, 1024, 2048].map((n) => <option key={n} value={n}>{n}{n === 256 ? " (balanced)" : n <= 64 ? " (draft)" : n >= 1024 ? " (final)" : ""}</option>)}
            </select>
          </Row>
          <Row label="Light bounces">
            <select className="input" value={scene.render.pathTraced.bounces} onChange={(e) => apply("Path-trace bounces", (s) => { s.render.pathTraced!.bounces = Number(e.target.value); })}>
              {[2, 3, 4, 5, 6, 8, 12].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </Row>
          <div className="muted" style={{ fontSize: 11 }}>The viewport stays real-time; exports and "render frame" are path traced. Motion blur splits the samples across the shutter.</div>
        </>}
      </Section>
      <ScenePhysicsSection scene={scene} ctx={ctx} />
    </>
  );
}

export function SceneObjectInspector({ objectId }: { objectId: string | null }) {
  const scene = useEditor(editingScene);
  const sceneTime = useEditor((s) => s.sceneTime);
  const media = useEditor((s) => s.project.media);
  if (!scene) return <div className="empty-state">No 3D scene open.</div>;
  const ctx: PropContext = { local: sceneTime, ownerStart: 0, ownerDuration: scene.duration };
  if (!objectId) return <SceneSettings scene={scene} ctx={ctx} />;
  const obj = scene.objects.find((o) => o.id === objectId);
  if (!obj) return <SceneSettings scene={scene} ctx={ctx} />;

  const sid = scene.id;
  const apply = (label: string, fn: (o: SceneObject) => void, merge?: string) => useEditor.getState().apply(label, (d) => { const o = objIn(d, sid, obj.id); if (o) fn(o); }, merge);
  const loc = (f: (o: SceneObject) => Animatable | undefined): Locator => (p) => { const o = objIn(p, sid, obj.id); return o ? f(o) : undefined; };
  const tloc = (f: (t: Transform3D) => Animatable) => loc((o) => f(o.transform));
  const parents = scene.objects.filter((o) => o.id !== obj.id);
  const asset = obj.kind === "model" ? media.find((m) => m.id === obj.mediaId) : undefined;
  const parentObj = obj.parentId ? scene.objects.find((o) => o.id === obj.parentId) : undefined;
  const parentModelParts = parentObj?.kind === "model" ? [...new Set((media.find((m) => m.id === parentObj.mediaId)?.model?.parts ?? []).map((p) => p.name))].sort((x, y) => x.localeCompare(y)) : [];

  return (
    <>
      <Section title={`${obj.kind[0]!.toUpperCase()}${obj.kind.slice(1)}`}>
        <Row label="Name"><input className="input" style={{ flex: 1 }} defaultValue={obj.name} key={obj.id} onBlur={(e) => { const v = e.target.value.trim(); if (v) apply("Rename", (o) => { o.name = v; }); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} /></Row>
        <Row label="Parent">
          <select className="input" style={{ flex: 1 }} value={obj.parentId ?? ""} onChange={(e) => {
            const v = e.target.value;
            // Refuse cycles.
            let p = v; while (p) { if (p === obj.id) { useEditor.getState().toast("warning", "That would make an object its own parent"); return; } p = scene.objects.find((o) => o.id === p)?.parentId ?? ""; }
            apply("Set parent", (o) => { if (v) o.parentId = v; else { delete o.parentId; delete o.parentBone; delete o.keepLevel; delete o.groundTrack; } if (!v || scene.objects.find((x) => x.id === v)?.kind !== "model") { delete o.parentBone; delete o.groundTrack; } });
          }}>
            <option value="">(none)</option>
            {parents.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Row>
        {parentModelParts.length > 0 && (
          <Row label="Attach to">
            <select className="input" style={{ flex: 1 }} value={obj.parentBone ?? ""} title="Follow a bone or part of the parent rigidly (e.g. lock a camera to a rifle while the character runs)"
              onChange={(e) => { const v = e.target.value; apply(v ? `Attach to ${v}` : "Detach from bone", (o) => { if (v) o.parentBone = v; else { delete o.parentBone; delete o.keepLevel; delete o.groundTrack; } }); }}>
              <option value="">Whole object</option>
              {parentModelParts.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </Row>
        )}
        {obj.parentBone && (
          <>
            <Row label="Ground track"><input type="checkbox" checked={!!obj.groundTrack} title="Follow only the bone's movement along the ground: no bob or sway from the gait (smooth tracking shots)" onChange={(e) => apply("Ground track", (o) => { if (e.target.checked) o.groundTrack = true; else delete o.groundTrack; })} /></Row>
            {!obj.groundTrack && <Row label="Keep level"><input type="checkbox" checked={!!obj.keepLevel} title="Ignore the bone's roll so the horizon stays level" onChange={(e) => apply("Keep level", (o) => { if (e.target.checked) o.keepLevel = true; else delete o.keepLevel; })} /></Row>}
          </>
        )}
        <BoolProp label="Visible" a={obj.visible} locate={loc((o) => o.visible) as Locator<boolean>} ctx={ctx} />
        <Row label="Locked"><input type="checkbox" checked={obj.locked} onChange={(e) => apply("Lock", (o) => { o.locked = e.target.checked; })} /></Row>
      </Section>
      <Section title="Transform"><TransformRows tf={obj.transform} loc={tloc} ctx={ctx} /></Section>

      {obj.kind === "camera" && (
        <Section title="Camera">
          <Row label="Projection">
            <select className="input" value={obj.projection} onChange={(e) => apply("Projection", (o) => { if (o.kind === "camera") o.projection = e.target.value as "perspective" | "orthographic"; })}>
              <option value="perspective">Perspective</option><option value="orthographic">Orthographic</option>
            </select>
          </Row>
          {obj.projection === "perspective"
            ? <>
              <NumberProp label="Focal length" a={obj.focalLengthMm} locate={loc((o) => o.kind === "camera" ? o.focalLengthMm : undefined) as Locator<number>} ctx={ctx} step={0.5} min={4} max={1200} decimals={1} unit="mm" slider={[10, 200]} />
              <LensRow obj={obj} />
            </>
            : <NumberProp label="Ortho height" a={obj.orthoHeight} locate={loc((o) => o.kind === "camera" ? o.orthoHeight : undefined) as Locator<number>} ctx={ctx} step={0.05} min={0.01} decimals={2} unit="m" />}
          <Row label="Clip near / far">
            <input className="input" type="number" step={0.01} style={{ width: 70 }} value={obj.near} onChange={(e) => apply("Near", (o) => { if (o.kind === "camera") o.near = Math.max(0.0001, Number(e.target.value)); })} />
            <input className="input" type="number" step={10} style={{ width: 80 }} value={obj.far} onChange={(e) => apply("Far", (o) => { if (o.kind === "camera") o.far = Math.max(1, Number(e.target.value)); })} />
          </Row>
          <Row label="Look at">
            <select className="input" style={{ flex: 1 }} value={obj.lookAtId ?? ""} onChange={(e) => apply("Look at", (o) => { if (o.kind === "camera") o.lookAtId = e.target.value || undefined; })}>
              <option value="">(free)</option>{parents.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Row>
          <Row label="Depth of field"><input type="checkbox" checked={obj.depthOfField.enabled} title="Physically based: blur follows focal length, f-stop and focus distance (full-frame sensor)"
            onChange={(e) => apply("DoF", (o) => {
              if (o.kind !== "camera") return;
              o.depthOfField.enabled = e.target.checked;
              // Default to keeping whatever the camera looks at in focus.
              if (e.target.checked && !o.depthOfField.focusTargetId && o.lookAtId) o.depthOfField.focusTargetId = o.lookAtId;
            })} /></Row>
          {obj.depthOfField.enabled && <>
            {!obj.depthOfField.focusTargetId && <NumberProp label="Focus distance" a={obj.depthOfField.focusDistance} locate={loc((o) => o.kind === "camera" ? o.depthOfField.focusDistance : undefined) as Locator<number>} ctx={ctx} step={0.01} min={0.01} decimals={2} unit={scene.unitScale === 1 ? "m" : ""} />}
            <NumberProp label="f-stop" a={obj.depthOfField.fStop} locate={loc((o) => o.kind === "camera" ? o.depthOfField.fStop : undefined) as Locator<number>} ctx={ctx} step={0.1} min={0.7} max={64} decimals={1} slider={[1, 22]} />
            <Row label="Focus on">
              <select className="input" style={{ flex: 1 }} value={obj.depthOfField.focusTargetId ?? ""} onChange={(e) => apply("Focus target", (o) => { if (o.kind === "camera") o.depthOfField.focusTargetId = e.target.value || undefined; })}>
                <option value="">(fixed distance)</option>{parents.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Row>
          </>}
          <Row label="Motion blur">
            <input type="checkbox" checked={obj.motionBlur.enabled} onChange={(e) => apply("Motion blur", (o) => { if (o.kind === "camera") o.motionBlur.enabled = e.target.checked; })} />
            {obj.motionBlur.enabled && <><input className="input" type="number" min={1} max={360} style={{ width: 64 }} value={obj.motionBlur.shutterAngle} onChange={(e) => apply("Shutter", (o) => { if (o.kind === "camera") o.motionBlur.shutterAngle = Number(e.target.value); })} /><span className="muted">° shutter</span></>}
          </Row>
          <button className="btn" style={{ marginTop: 6 }} onClick={() => useEditor.getState().apply("Set active camera", (d) => { const s = sceneIn(d, sid); if (s) s.activeCameraId = obj.id; })}>Make active camera</button>
        </Section>
      )}

      {obj.kind === "light" && (
        <Section title="Light">
          <Row label="Type">
            <select className="input" value={obj.lightType} onChange={(e) => apply("Light type", (o) => {
              if (o.kind !== "light") return;
              o.lightType = e.target.value as typeof obj.lightType;
              if (o.lightType === "spot") { o.spotAngle ??= constant(35); o.spotPenumbra ??= constant(0.3); }
              if (o.lightType === "area") o.areaSize ??= [2, 2];
              if (o.lightType === "point" || o.lightType === "spot") o.range ??= constant(0);
            })}>
              <option value="directional">Directional (sun)</option><option value="point">Point</option><option value="spot">Spot</option><option value="area">Area</option><option value="hemisphere">Hemisphere (sky)</option>
            </select>
          </Row>
          <ColorProp label="Color" a={obj.color} locate={loc((o) => o.kind === "light" ? o.color : undefined) as Locator<Color>} ctx={ctx} />
          <NumberProp label="Intensity" a={obj.intensity} locate={loc((o) => o.kind === "light" ? o.intensity : undefined) as Locator<number>} ctx={ctx} step={0.05} min={0} decimals={2} slider={[0, obj.lightType === "directional" || obj.lightType === "hemisphere" ? 10 : 500]} />
          {obj.range && <NumberProp label="Range (0 = ∞)" a={obj.range} locate={loc((o) => o.kind === "light" ? o.range : undefined) as Locator<number>} ctx={ctx} step={0.1} min={0} decimals={1} unit="m" />}
          {obj.spotAngle && <NumberProp label="Cone angle" a={obj.spotAngle} locate={loc((o) => o.kind === "light" ? o.spotAngle : undefined) as Locator<number>} ctx={ctx} step={0.5} min={1} max={179} decimals={1} unit="°" />}
          {obj.spotPenumbra && <NumberProp label="Softness" a={obj.spotPenumbra} locate={loc((o) => o.kind === "light" ? o.spotPenumbra : undefined) as Locator<number>} ctx={ctx} step={0.01} min={0} max={1} decimals={2} slider={[0, 1]} />}
          <Row label="Cast shadows"><input type="checkbox" checked={obj.castShadow} onChange={(e) => apply("Shadows", (o) => { if (o.kind === "light") o.castShadow = e.target.checked; })} /></Row>
        </Section>
      )}

      {obj.kind === "model" && (
        <>
          <Section title="Model">
            <Row label="File"><span className="muted" title={asset?.path} style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{asset?.name ?? "missing"}</span></Row>
            <MannequinRows key={`dummy-${obj.id}`} obj={obj} asset={asset} />
            {asset?.model && <Row label="Geometry"><span className="muted">{asset.model.triangleCount.toLocaleString()} tris · {asset.model.meshCount} meshes</span></Row>}
            <Row label="Shadows">
              <label className="check"><input type="checkbox" checked={obj.castShadow} onChange={(e) => apply("Cast shadow", (o) => { if (o.kind === "model") o.castShadow = e.target.checked; })} />Cast</label>
              <label className="check"><input type="checkbox" checked={obj.receiveShadow} onChange={(e) => apply("Receive shadow", (o) => { if (o.kind === "model") o.receiveShadow = e.target.checked; })} />Receive</label>
            </Row>
            {obj.explode && <NumberProp label="Exploded view" a={obj.explode} locate={loc((o) => o.kind === "model" ? o.explode : undefined) as Locator<number>} ctx={ctx} step={0.01} min={0} max={1} decimals={2} scale={100} unit="%" slider={[0, 100]} />}
            {!obj.explode && (asset?.model?.parts.length ?? 0) > 1 && <button className="btn" onClick={() => apply("Enable exploded view", (o) => { if (o.kind === "model") o.explode = constant(0); })}>Enable exploded view</button>}
          </Section>

          {obj.assembly && obj.assembly.mates.some((m) => m.type !== "fastened" && !m.suppressed) && (
            <Section title="Mates">
              {(() => { const asmObj = obj.assembly; const followed = asmObj.relations?.length ? solveAssembly(asmObj, 0).followed : undefined; return asmObj.mates.flatMap((m, i) => m.type === "fastened" || m.suppressed ? [] : MATE_DOFS[m.type].map((d, k) => {
                const a = k === 0 ? m.value : m.dofs?.[d]; if (!a) return null;
                const angle = isAngleDof(d); const lim = k === 0 ? m.limits : m.dofLimits?.[d];
                const by = followed?.[m.id]?.[d]; const rel = by ? asmObj.relations?.find((r) => r.id === by)?.name : undefined;
                const base = MATE_DOFS[m.type].length > 1 ? `${m.name} ${MATE_DOF_NAMES[m.type === "ball" && d === "rz" ? "turn" : d]}` : m.name;
                // A motion set by a gear or screw relation follows its driver (keying it makes it the driver instead).
                const label = rel ? `${base} (follows ${rel})` : base;
                return (
                  <NumberProp key={`${m.id}-${d}`} label={label} a={a} locate={loc((o) => o.kind === "model" ? (k === 0 ? o.assembly?.mates[i]?.value : o.assembly?.mates[i]?.dofs?.[d]) : undefined) as Locator<number>} ctx={ctx}
                    step={angle ? 1 : 0.1} decimals={angle ? 1 : 2} unit={angle ? "°" : "mm"}
                    {...(lim ? { min: Math.min(lim.min, lim.max), max: Math.max(lim.min, lim.max), slider: [Math.min(lim.min, lim.max), Math.max(lim.min, lim.max)] as [number, number] } : angle ? { slider: [-180, 180] as [number, number] } : {})} />
                );
              })); })()}
            </Section>
          )}

          {((asset?.model?.animations.length ?? 0) > 0 || (asset?.model?.bones?.length ?? 0) > 0) && (
            <Section title="Animation" defaultOpen={(asset?.model?.animations.length ?? 0) > 0} remember={`animation:${obj.id}`}>
              {(asset?.model?.animations.length ?? 0) > 0 && <Row label="Clip">
                <select className="input" style={{ flex: 1 }} value={obj.animation?.clipName ?? ""} onChange={(e) => apply("Animation clip", (o) => {
                  if (o.kind !== "model") return;
                  if (!e.target.value) { delete o.animation; return; }
                  o.animation = o.animation ? { ...o.animation, clipName: e.target.value } : { clipName: e.target.value, offset: 0, speed: constant(1), loop: true, weight: constant(1) };
                })}>
                  <option value="">(none — bind pose)</option>
                  {asset!.model!.animations.map((a) => <option key={a.name} value={a.name}>{a.name} ({flicksToSeconds(a.duration).toFixed(1)} s)</option>)}
                </select>
              </Row>}
              {obj.animation && <>
                <NumberProp label="Speed" a={obj.animation.speed} locate={loc((o) => o.kind === "model" ? o.animation?.speed : undefined) as Locator<number>} ctx={ctx} step={0.01} decimals={2} scale={100} unit="%" />
                <NumberProp label="Weight" a={obj.animation.weight} locate={loc((o) => o.kind === "model" ? o.animation?.weight : undefined) as Locator<number>} ctx={ctx} step={0.01} min={0} max={1} decimals={2} slider={[0, 1]} />
                <Row label="Start offset">
                  <input className="input" type="number" step={0.1} style={{ width: 80 }} value={flicksToSeconds(obj.animation.offset).toFixed(2)} onChange={(e) => apply("Anim offset", (o) => { if (o.kind === "model" && o.animation) o.animation.offset = secondsToFlicks(Number(e.target.value)); })} /> s
                  <label className="check"><input type="checkbox" checked={obj.animation.loop} onChange={(e) => apply("Loop", (o) => { if (o.kind === "model" && o.animation) o.animation.loop = e.target.checked; })} />Loop</label>
                </Row>
              </>}
              <CopyMotionRows key={`copy-${obj.id}`} obj={obj} scene={scene} asset={asset} apply={(label, fn) => apply(label, (o) => { if (o.kind === "model") fn(o); })} />
              <CaptureRows key={`capture-${obj.id}`} obj={obj} asset={asset} apply={(label, fn) => apply(label, (o) => { if (o.kind === "model") fn(o); })} />
            </Section>
          )}

          <Section title={`Materials${obj.materials.length ? ` (${obj.materials.length})` : ""}`} defaultOpen={false}
            right={<button className="icon-btn small" title="Add override" onClick={() => apply("Add material override", (o) => { if (o.kind === "model") o.materials.push({ target: "*", baseColor: constant<Color>([0.8, 0.8, 0.82, 1]), metalness: constant(0), roughness: constant(0.5) }); })}>+</button>}>
            {obj.materials.length === 0 && <div className="muted">Using the file's own materials. Click + to override (e.g. give an STL a metal finish).</div>}
            {obj.materials.map((m: MaterialOverride, i) => {
              const ml = (f: (mm: MaterialOverride) => Animatable | undefined): Locator => loc((o) => o.kind === "model" ? (o.materials[i] ? f(o.materials[i]!) : undefined) : undefined);
              return (
                <div key={i} style={{ border: "1px solid var(--line-soft)", borderRadius: 6, padding: "4px 6px", margin: "6px 0" }}>
                  <Row label="Target">
                    <input className="input" style={{ flex: 1 }} defaultValue={m.target} onBlur={(e) => apply("Material target", (o) => { if (o.kind === "model" && o.materials[i]) o.materials[i]!.target = e.target.value || "*"; })} title="Material name, or * for all" />
                    <button className="icon-btn small" title="Remove" onClick={() => apply("Remove override", (o) => { if (o.kind === "model") o.materials.splice(i, 1); })}>×</button>
                  </Row>
                  {m.baseColor && <ColorProp label="Base color" a={m.baseColor} locate={ml((x) => x.baseColor) as Locator<Color>} ctx={ctx} />}
                  {m.metalness && <NumberProp label="Metalness" a={m.metalness} locate={ml((x) => x.metalness) as Locator<number>} ctx={ctx} step={0.01} min={0} max={1} decimals={2} slider={[0, 1]} />}
                  {m.roughness && <NumberProp label="Roughness" a={m.roughness} locate={ml((x) => x.roughness) as Locator<number>} ctx={ctx} step={0.01} min={0} max={1} decimals={2} slider={[0, 1]} />}
                  <Row label="Wireframe"><input type="checkbox" checked={!!m.wireframe} onChange={(e) => apply("Wireframe", (o) => { if (o.kind === "model" && o.materials[i]) o.materials[i]!.wireframe = e.target.checked; })} /></Row>
                  {!m.emissive && <button className="btn ghost" onClick={() => apply("Add emission", (o) => { if (o.kind === "model" && o.materials[i]) { o.materials[i]!.emissive = constant<Color>([1, 0.5, 0.1, 1]); o.materials[i]!.emissiveIntensity = constant(1); } })}>+ Emission</button>}
                  {m.emissive && <ColorProp label="Emissive" a={m.emissive} locate={ml((x) => x.emissive) as Locator<Color>} ctx={ctx} />}
                  {m.emissiveIntensity && <NumberProp label="Emission" a={m.emissiveIntensity} locate={ml((x) => x.emissiveIntensity) as Locator<number>} ctx={ctx} step={0.05} min={0} decimals={2} />}
                </div>
              );
            })}
          </Section>

          <SkeletonSection obj={obj} scene={scene} asset={asset} ctx={ctx} apply={(label, fn) => apply(label, (o) => { if (o.kind === "model") fn(o); })} />
          <FaceSection obj={obj} scene={scene} asset={asset} ctx={ctx} apply={(label, fn) => apply(label, (o) => { if (o.kind === "model") fn(o); })} />
          <BodyLanguageSection obj={obj} asset={asset} ctx={ctx} apply={(label, fn) => apply(label, (o) => { if (o.kind === "model") fn(o); })} />
          <MovesSection key={`moves-${obj.id}`} obj={obj} asset={asset} ctx={ctx} apply={(label, fn) => apply(label, (o) => { if (o.kind === "model") fn(o); })} />
          <ScreenSection obj={obj} ctx={ctx} apply={(label, fn) => apply(label, (o) => { if (o.kind === "model") fn(o); })} />
          <PhysicsSection obj={obj} scene={scene} asset={asset} ctx={ctx} apply={(label, fn) => apply(label, (o) => { if (o.kind === "model") fn(o); })} />
        </>
      )}
      <div style={{ padding: 8 }} className="muted">Value at {flicksToSeconds(sceneTime).toFixed(2)} s: position {evaluate(obj.transform.position, sceneTime).map((v) => v.toFixed(2)).join(", ")}</div>
    </>
  );
}

