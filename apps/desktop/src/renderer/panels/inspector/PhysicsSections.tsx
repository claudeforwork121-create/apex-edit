/**
 * Physics in the Inspector: active ragdolls (Endorphin-style behaviours, hit
 * reactions, cartoon launches), rigid-body props, and the scene's hits and
 * explosions. The engine bakes the simulation whenever any of this changes.
 */
import type { CollisionShape,
  MediaAsset, ModelObject, PhysicsBehaviour, Project, RagdollPhysics, RigidBodyPhysics, Scene3D, ScenePhysicsEvent, Vec3,
} from "@apex/contract";
import { constant, evaluate, flicksToSeconds, secondsToFlicks } from "@apex/contract";
import { useEditor } from "../../state/store";
import { newId } from "../../model/factory";
import { Section, NumberProp, Row, type PropContext, type Locator } from "./props";
import { FleshSection, SoftBodySection, SpringsSection, ThrowRow } from "./SoftBodySection";

type Apply = (label: string, fn: (o: ModelObject) => void) => void;

const BEHAVIOURS: { id: PhysicsBehaviour; label: string; hint: string }[] = [
  { id: "animated", label: "Follow animation", hint: "Muscles track the animation; reacts to hits" },
  { id: "stumble", label: "Stumble", hint: "Self-balancing catch steps, then falls and writhes (Bodycam-style)" },
  { id: "relax", label: "Limp", hint: "No muscles: a dead ragdoll" },
  { id: "brace", label: "Brace for fall", hint: "Arms reach out toward the fall" },
  { id: "protectHead", label: "Protect head", hint: "Arms come up around the head" },
  { id: "writhe", label: "Writhe", hint: "On the ground, curling and clutching the wound" },
  { id: "flail", label: "Flail", hint: "Airborne windmilling (cartoon launches)" },
];
const behaviourLabel = (b: PhysicsBehaviour) => BEHAVIOURS.find((x) => x.id === b)?.label ?? b;

function BehaviourSelect({ value, onChange, allowNone }: { value: PhysicsBehaviour | ""; onChange: (b: PhysicsBehaviour | "") => void; allowNone?: string }) {
  return (
    <select className="input" style={{ flex: 1 }} value={value} title={BEHAVIOURS.find((b) => b.id === value)?.hint} onChange={(e) => onChange(e.target.value as PhysicsBehaviour | "")}>
      {allowNone !== undefined && <option value="">{allowNone}</option>}
      {BEHAVIOURS.map((b) => <option key={b.id} value={b.id} title={b.hint}>{b.label}</option>)}
    </select>
  );
}

/** Log-scale multiplier: 0.1× … 1000×, with named stops. */
function ScaleRow({ label, value, onChange, title }: { label: string; value: number; onChange: (v: number) => void; title: string }) {
  const v = Math.max(0.1, value);
  const name = v <= 1.05 ? "real" : v < 8 ? "hard" : v < 150 ? "flung" : "orbit";
  return (
    <Row label={label}>
      <input type="range" min={-1} max={3} step={0.01} value={Math.log10(v)} title={title} style={{ flex: 1 }}
        onChange={(e) => { const x = 10 ** Number(e.target.value); onChange(Math.abs(x - 1) < 0.06 ? 1 : Number(x.toPrecision(3))); }} />
      <input className="input" type="number" min={0} step={0.5} style={{ width: 64 }} value={Number(v.toPrecision(3))} onChange={(e) => onChange(Math.max(0, Number(e.target.value) || 0))} />
      <span className="muted" style={{ width: 34 }}>{name}</span>
    </Row>
  );
}

export function SecondsInput({ value, onChange, width = 64 }: { value: number; onChange: (flicks: number) => void; width?: number }) {
  return <input className="input" type="number" step={0.05} min={0} style={{ width, minWidth: width, flexShrink: 0 }} value={Number(flicksToSeconds(value).toFixed(3))} onChange={(e) => onChange(secondsToFlicks(Math.max(0, Number(e.target.value) || 0)))} />;
}

export function VecInput({ value, onChange, step = 0.1 }: { value: Vec3; onChange: (v: Vec3) => void; step?: number }) {
  return (
    <>
      {[0, 1, 2].map((i) => (
        <input key={i} className="input" type="number" step={step} style={{ flex: 1, minWidth: 0, width: 0 }} value={Number(value[i]!.toFixed(2))}
          onChange={(e) => { const n = [...value] as Vec3; n[i] = Number(e.target.value) || 0; onChange(n); }} />
      ))}
    </>
  );
}

function bonesOf(asset: MediaAsset | undefined): string[] {
  return (asset?.model?.bones ?? []).map((b) => b.name).filter((n) => !/_end$|end$/i.test(n));
}

/** Default hit direction: away from the active camera, flattened (as if shot from the camera). */
function awayFromCamera(scene: Scene3D, target: ModelObject, t: number): Vec3 {
  const cam = scene.objects.find((o) => o.id === scene.activeCameraId);
  if (!cam) return [0, 0, -1];
  const a = evaluate(cam.transform.position, t), b = evaluate(target.transform.position, t);
  const d: Vec3 = [b[0] - a[0], 0, b[2] - a[2]];
  const n = Math.hypot(d[0], d[2]);
  return n > 1e-6 ? [d[0] / n, 0.05, d[2] / n] : [0, 0, -1];
}

const sceneIn = (p: Project, id: string) => p.scenes.find((s) => s.id === id);
const applyScene = (sceneId: string, label: string, fn: (s: Scene3D) => void) =>
  useEditor.getState().apply(label, (d) => { const s = sceneIn(d, sceneId); if (s) fn(s); });

function addHit(scene: Scene3D, obj: ModelObject, t: number, bone?: string) {
  applyScene(scene.id, "Add hit", (s) => {
    s.physics ??= { gravity: [0, -9.81, 0], events: [] };
    const ragdoll = !!obj.ragdoll?.enabled;
    s.physics.events.push({
      id: newId(), time: t, kind: "impulse", objectId: obj.id, direction: awayFromCamera(scene, obj, t),
      magnitude: ragdoll ? 100 : 30 * Math.max(0.2, obj.rigidBody?.massKg ?? 10) / 10,
      ...(bone ? { bone } : {}),
    });
    s.physics.events.sort((a, b) => a.time - b.time);
  });
}

export function PhysicsSection({ obj, scene, asset, ctx, apply }: { obj: ModelObject; scene: Scene3D; asset: MediaAsset | undefined; ctx: PropContext; apply: Apply }) {
  const sceneTime = ctx.local;
  const bones = bonesOf(asset);
  const humanoid = bones.length >= 10;
  const rd = obj.ragdoll, rb = obj.rigidBody;
  const hits = (scene.physics?.events ?? []).filter((e) => e.kind === "impulse" && e.objectId === obj.id);
  const setRd = (label: string, fn: (r: RagdollPhysics) => void) => apply(label, (o) => { if (o.ragdoll) fn(o.ragdoll); });
  const setRb = (label: string, fn: (r: RigidBodyPhysics) => void) => apply(label, (o) => { if (o.rigidBody) fn(o.rigidBody); });
  const rdLoc: Locator<number> = (p) => { const o = sceneIn(p, scene.id)?.objects.find((x) => x.id === obj.id); return o?.kind === "model" ? o.ragdoll?.strength : undefined; };

  return (
    <Section title="Physics" defaultOpen={!!(rd?.enabled || rb || obj.softBody?.enabled || obj.flesh?.enabled || obj.springs?.some((c) => c.enabled))} remember={`physics:${obj.id}`}>
      {humanoid && (
        <Row label="Ragdoll">
          <input type="checkbox" checked={!!rd?.enabled} title="Simulate the character as an active ragdoll (muscles, balance, hit reactions)"
            onChange={(e) => apply("Ragdoll", (o) => {
              if (!e.target.checked) { if (o.ragdoll) o.ragdoll.enabled = false; return; }
              delete o.rigidBody;
              o.ragdoll = o.ragdoll
                ? { ...o.ragdoll, enabled: true }
                : { enabled: true, start: scene.duration, massKg: 80, behaviour: "animated", strength: constant(1), selfCollision: false, friction: 0.8, events: [], hitReaction: "stumble" };
            })} />
          <span className="muted">active ragdoll</span>
        </Row>
      )}
      {!rd?.enabled && !rb && (
        <Row label="Collides">
          <input type="checkbox" checked={obj.collision?.enabled !== false} title="Other models stop at this one when dragged or posed, and simulated objects bounce off it"
            onChange={(e) => apply("Collides", (o) => { o.collision = { enabled: e.target.checked, shape: o.collision?.shape ?? "auto" }; })} />
          <select className="input" style={{ flex: 1 }} disabled={obj.collision?.enabled === false} value={obj.collision?.shape ?? "auto"} title="Collision shape"
            onChange={(e) => apply("Collision shape", (o) => { o.collision = { enabled: o.collision?.enabled ?? true, shape: e.target.value as CollisionShape }; })}>
            <option value="auto">Auto (bones for characters)</option><option value="bones">Capsules on bones</option><option value="convex">Convex hull</option>
            <option value="mesh">Exact mesh</option><option value="box">Box</option><option value="sphere">Sphere</option><option value="capsule">Capsule</option>
          </select>
        </Row>
      )}
      {humanoid && <FleshSection obj={obj} apply={apply} />}
      {!rd?.enabled && <SpringsSection obj={obj} asset={asset} apply={apply} />}
      {(rd?.enabled || (rb && rb.type === "dynamic")) && <ThrowRow obj={obj} />}
      {!rd?.enabled && !rb && <SoftBodySection obj={obj} scene={scene} asset={asset} sceneTime={sceneTime} apply={apply} />}
      {!rd?.enabled && !obj.softBody?.enabled && (
        <Row label="Rigid body">
          <input type="checkbox" checked={!!rb} title="Simulate this object as a solid body: falls, collides, gets knocked around"
            onChange={(e) => apply("Rigid body", (o) => {
              if (!e.target.checked) { delete o.rigidBody; return; }
              if (o.softBody) o.softBody.enabled = false;
              o.rigidBody = { type: "dynamic", shape: "convex", massKg: 10, friction: 0.6, restitution: 0.2, start: 0 };
            })} />
          <span className="muted">{humanoid ? "solid prop (no limbs)" : "prop, debris, projectile…"}</span>
        </Row>
      )}

      {rd?.enabled && <>
        <Row label="Takes over">
          {rd.start >= scene.duration
            ? <span className="muted" style={{ flex: 1 }}>on the first hit</span>
            : <><SecondsInput value={rd.start} onChange={(t) => setRd("Ragdoll start", (r) => { r.start = t; })} /><span className="muted" style={{ flex: 1 }}>s (or first hit)</span></>}
          <button className="btn ghost" title="Physics takes over at the playhead" onClick={() => setRd("Ragdoll start", (r) => { r.start = sceneTime; })}>At playhead</button>
          {rd.start < scene.duration && <button className="btn ghost" title="Only a hit hands the character to physics" onClick={() => setRd("Ragdoll start", (r) => { r.start = scene.duration; })}>On hit</button>}
        </Row>
        <Row label="Behaviour"><BehaviourSelect value={rd.behaviour} onChange={(b) => setRd("Ragdoll behaviour", (r) => { r.behaviour = (b || "animated") as PhysicsBehaviour; })} /></Row>
        <Row label="When hit"><BehaviourSelect value={rd.hitReaction ?? "stumble"} onChange={(b) => setRd("Hit reaction", (r) => { r.hitReaction = (b || "stumble") as PhysicsBehaviour; })} /></Row>
        <NumberProp label="Muscle strength" a={rd.strength} locate={rdLoc} ctx={ctx} step={0.01} min={0} max={1} decimals={2} scale={100} unit="%" slider={[0, 100]} />
        <Row label="Mass">
          <input className="input" type="number" min={20} max={300} step={1} style={{ width: 64 }} value={rd.massKg} onChange={(e) => setRd("Mass", (r) => { r.massKg = Math.max(1, Number(e.target.value) || 80); })} /> kg
          <span className="muted">friction</span>
          <input className="input" type="number" min={0} max={2} step={0.05} style={{ width: 56 }} value={rd.friction} onChange={(e) => setRd("Friction", (r) => { r.friction = Math.max(0, Number(e.target.value) || 0); })} />
        </Row>
        <Row label="Self collision"><input type="checkbox" checked={rd.selfCollision} title="Arms and legs collide with the body (slower; adjacent parts never collide)" onChange={(e) => setRd("Self collision", (r) => { r.selfCollision = e.target.checked; })} /></Row>
        <ScaleRow label="Impact ×" value={rd.impactScale ?? 1} title="1 = realistic. Higher launches the whole body: ~15 flings it, 300+ sends it into orbit."
          onChange={(v) => setRd("Impact scale", (r) => { if (v === 1) delete r.impactScale; else r.impactScale = v; })} />
        <Row label="Gravity ×">
          <input className="input" type="number" step={0.1} style={{ width: 64 }} value={rd.gravityScale ?? 1} title="0.3 = floaty, 0 = drifts away" onChange={(e) => setRd("Gravity scale", (r) => { const v = Number(e.target.value); if (v === 1 || Number.isNaN(v)) delete r.gravityScale; else r.gravityScale = v; })} />
        </Row>
        <Row label="After launch">
          <BehaviourSelect value={rd.launchReaction ?? ""} allowNone={(rd.impactScale ?? 1) > 1 ? "Flail (default)" : "(none)"} onChange={(b) => setRd("Launch reaction", (r) => { if (!b) delete r.launchReaction; else r.launchReaction = b; })} />
        </Row>

        <div className="muted" style={{ fontSize: 11, margin: "6px 0 2px" }}>Behaviour changes</div>
        {rd.events.length === 0 && <div className="muted" style={{ fontSize: 11 }}>None. Add one to switch behaviour at a moment (e.g. "Protect head" before an explosion).</div>}
        {[...rd.events].sort((a, b) => a.time - b.time).map((ev) => (
          <Row key={ev.id} label={`${flicksToSeconds(ev.time).toFixed(2)} s`}>
            <SecondsInput value={ev.time} onChange={(t) => setRd("Behaviour time", (r) => { const x = r.events.find((y) => y.id === ev.id); if (x) x.time = t; })} width={56} />
            <BehaviourSelect value={ev.behaviour} onChange={(b) => setRd("Behaviour", (r) => { const x = r.events.find((y) => y.id === ev.id); if (x && b) x.behaviour = b; })} />
            <button className="icon-btn small" title="Remove" onClick={() => setRd("Remove behaviour change", (r) => { r.events = r.events.filter((y) => y.id !== ev.id); })}>×</button>
          </Row>
        ))}
        <button className="btn ghost" onClick={() => setRd("Add behaviour change", (r) => { r.events.push({ id: newId(), time: sceneTime, behaviour: r.behaviour === "animated" ? "brace" : "animated" }); })}>+ Behaviour change at playhead</button>
      </>}

      {rb && <>
        <Row label="Type">
          <select className="input" value={rb.type} onChange={(e) => setRb("Body type", (r) => { r.type = e.target.value as RigidBodyPhysics["type"]; if (r.type !== "dynamic" && r.shape === "convex") r.shape = "mesh"; })}>
            <option value="dynamic">Dynamic (simulated)</option><option value="kinematic">Kinematic (follows keyframes, pushes)</option><option value="static">Static (immovable)</option>
          </select>
        </Row>
        <Row label="Shape">
          <select className="input" value={rb.shape} onChange={(e) => setRb("Collision shape", (r) => { r.shape = e.target.value as RigidBodyPhysics["shape"]; })}>
            <option value="box">Box</option><option value="sphere">Sphere</option><option value="capsule">Capsule</option><option value="convex">Convex hull</option>
            <option value="mesh" disabled={rb.type === "dynamic"}>Exact mesh (static/kinematic)</option>
          </select>
        </Row>
        {rb.type === "dynamic" && <Row label="Starts">
          <SecondsInput value={rb.start} onChange={(t) => setRb("Body start", (r) => { r.start = t; })} />
          <span className="muted" style={{ flex: 1 }}>s (keyframes play before; speed carries over)</span>
          <button className="btn ghost" onClick={() => setRb("Body start", (r) => { r.start = sceneTime; })}>At playhead</button>
        </Row>}
        <Row label="Mass">
          <input className="input" type="number" min={0.01} step={0.5} style={{ width: 64 }} value={rb.massKg} onChange={(e) => setRb("Mass", (r) => { r.massKg = Math.max(0.01, Number(e.target.value) || 1); })} /> kg
        </Row>
        <Row label="Friction">
          <input className="input" type="number" min={0} max={2} step={0.05} style={{ width: 56 }} value={rb.friction} onChange={(e) => setRb("Friction", (r) => { r.friction = Math.max(0, Number(e.target.value) || 0); })} />
          <span className="muted">bounce</span>
          <input className="input" type="number" min={0} max={1} step={0.05} style={{ width: 56 }} value={rb.restitution} onChange={(e) => setRb("Bounce", (r) => { r.restitution = Math.min(1, Math.max(0, Number(e.target.value) || 0)); })} />
        </Row>
        <ScaleRow label="Hits ×" value={rb.impactScale ?? 1} title="How much harder than real this object hits whatever it strikes (20 = home-run bat)"
          onChange={(v) => setRb("Impact scale", (r) => { if (v === 1) delete r.impactScale; else r.impactScale = v; })} />
        <Row label="Gravity ×">
          <input className="input" type="number" step={0.1} style={{ width: 64 }} value={rb.gravityScale ?? 1} onChange={(e) => setRb("Gravity scale", (r) => { const v = Number(e.target.value); if (v === 1 || Number.isNaN(v)) delete r.gravityScale; else r.gravityScale = v; })} />
        </Row>
      </>}

      {(rd?.enabled || rb?.type === "dynamic") && <>
        <div className="muted" style={{ fontSize: 11, margin: "6px 0 2px" }}>Hits on this object ({hits.length}) · edit them under Scene → Physics</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "4px 0" }}>
          <button className="btn" onClick={() => addHit(scene, obj, sceneTime, rd?.enabled ? bones.find((b) => /spine2|chest|spine_03|upperchest/i.test(b)) : undefined)}>+ Hit at playhead</button>
          {rd?.enabled && <button className="btn ghost" title="A fatal head shot: goes limp at once" onClick={() => {
            addHit(scene, obj, sceneTime, bones.find((b) => /head$/i.test(b.replace(/^.*[:|]/, ""))));
            applyScene(scene.id, "Lethal", (s) => { const e = s.physics!.events.filter((x) => x.objectId === obj.id && x.time === sceneTime).pop(); if (e) { e.lethal = true; e.magnitude = 50; } });
          }}>+ Head shot</button>}
        </div>
      </>}
      {!humanoid && !rb && <div className="muted" style={{ fontSize: 11 }}>Characters with a humanoid skeleton can also be ragdolls.</div>}
    </Section>
  );
}

/** Scene-level physics: gravity and every hit and explosion, in time order. */
export function ScenePhysicsSection({ scene, ctx }: { scene: Scene3D; ctx: PropContext }) {
  const media = useEditor((s) => s.project.media);
  const events = scene.physics?.events ?? [];
  const targets = scene.objects.filter((o): o is ModelObject => o.kind === "model" && (!!o.ragdoll?.enabled || o.rigidBody?.type === "dynamic"));
  const edit = (id: string, label: string, fn: (e: ScenePhysicsEvent) => void) => applyScene(scene.id, label, (s) => { const e = s.physics?.events.find((x) => x.id === id); if (e) fn(e); s.physics?.events.sort((a, b) => a.time - b.time); });
  const any = targets.length > 0 || events.length > 0;
  const gravity = scene.physics?.gravity ?? [0, -9.81, 0];

  return (
    <Section title={`Physics${events.length ? ` (${events.length})` : ""}`} defaultOpen={any} remember={`scene-physics:${scene.id}`}>
      {!any && <div className="muted" style={{ fontSize: 11 }}>Turn on Ragdoll or Rigid body on a model (Inspector → Physics), then add hits and explosions here.</div>}
      <Row label="Models collide">
        <input type="checkbox" checked={scene.physics?.modelsCollide !== false} title="Dragged and posed models stop at contact (hold Alt to pass through); simulated objects bounce off every model"
          onChange={(e) => applyScene(scene.id, "Models collide", (s) => { s.physics ??= { gravity: [0, -9.81, 0], events: [] }; if (e.target.checked) delete s.physics.modelsCollide; else s.physics.modelsCollide = false; })} />
        <span className="muted">hold Alt while dragging to pass through</span>
      </Row>
      <Row label="Gravity"><VecInput value={gravity} onChange={(g) => applyScene(scene.id, "Gravity", (s) => { s.physics ??= { gravity: [0, -9.81, 0], events: [] }; s.physics.gravity = g; })} /> <span className="muted">m/s²</span></Row>
      {events.map((e) => {
        const target = targets.find((t) => t.id === e.objectId) ?? scene.objects.find((o) => o.id === e.objectId);
        const bones = target?.kind === "model" && target.ragdoll?.enabled ? bonesOf(media.find((m) => m.id === target.mediaId)) : [];
        return (
          <div key={e.id} style={{ border: "1px solid var(--line-soft)", borderRadius: 6, padding: "4px 6px", margin: "6px 0" }}>
            <Row label={e.kind === "explosion" ? "Explosion" : "Hit"}>
              <SecondsInput value={e.time} onChange={(t) => edit(e.id, "Event time", (x) => { x.time = t; })} width={62} /> <span className="muted">s</span>
              <button className="btn ghost" title="Move the playhead to this event" onClick={() => useEditor.getState().set({ sceneTime: e.time })}>Go</button>
              <button className="btn ghost" title="Move this event to the playhead" onClick={() => edit(e.id, "Event time", (x) => { x.time = ctx.local; })}>Here</button>
              <span style={{ flex: 1 }} />
              <button className="icon-btn small" title="Remove" onClick={() => applyScene(scene.id, "Remove physics event", (s) => { if (s.physics) s.physics.events = s.physics.events.filter((x) => x.id !== e.id); })}>×</button>
            </Row>
            {e.kind === "impulse" && <>
              <Row label="Target">
                <select className="input" style={{ flex: 1 }} value={e.objectId ?? ""} onChange={(ev) => edit(e.id, "Hit target", (x) => { x.objectId = ev.target.value; delete x.bone; })}>
                  {targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  {!target && <option value={e.objectId ?? ""}>(missing)</option>}
                </select>
                {bones.length > 0 && (
                  <select className="input" style={{ flex: 1 }} value={e.bone ?? ""} onChange={(ev) => edit(e.id, "Hit bone", (x) => { if (ev.target.value) x.bone = ev.target.value; else delete x.bone; })}>
                    <option value="">chest (default)</option>
                    {bones.map((b) => <option key={b} value={b}>{b.replace(/^mixamorig[:_]?/i, "")}</option>)}
                  </select>
                )}
              </Row>
              <Row label="Direction"><VecInput value={e.direction ?? [0, 0, -1]} onChange={(d) => edit(e.id, "Hit direction", (x) => { x.direction = d; })} /></Row>
              <Row label="Force">
                <input className="input" type="number" min={0} step={5} style={{ width: 70 }} value={e.magnitude} title="Impulse in N·s: ~100 knocks a person over, 40–60 for a head shot" onChange={(ev) => edit(e.id, "Hit force", (x) => { x.magnitude = Math.max(0, Number(ev.target.value) || 0); })} />
                <span className="muted">N·s</span>
                {target?.kind === "model" && target.ragdoll?.enabled && <label className="check"><input type="checkbox" checked={!!e.lethal} onChange={(ev) => edit(e.id, "Lethal", (x) => { if (ev.target.checked) x.lethal = true; else delete x.lethal; })} />Lethal</label>}
              </Row>
            </>}
            {e.kind === "explosion" && <>
              <Row label="Centre"><VecInput value={e.position ?? [0, 0, 0]} onChange={(p) => edit(e.id, "Explosion centre", (x) => { x.position = p; })} /></Row>
              <Row label="Radius">
                <input className="input" type="number" min={0.1} step={0.5} style={{ width: 64 }} value={e.radius ?? 5} onChange={(ev) => edit(e.id, "Explosion radius", (x) => { x.radius = Math.max(0.1, Number(ev.target.value) || 5); })} /> <span className="muted">m · force</span>
                <input className="input" type="number" min={0} step={10} style={{ width: 70 }} value={e.magnitude} title="N·s an 80 kg body at the centre gets; falls off with distance" onChange={(ev) => edit(e.id, "Explosion force", (x) => { x.magnitude = Math.max(0, Number(ev.target.value) || 0); })} />
              </Row>
            </>}
            <Row label="Upward">
              <input type="range" min={0} max={1} step={0.05} value={e.upward ?? 0} style={{ flex: 1 }} title="Tilts the push toward straight up" onChange={(ev) => edit(e.id, "Upward kick", (x) => { const v = Number(ev.target.value); if (v) x.upward = v; else delete x.upward; })} />
              <span className="muted">spin</span>
              <input className="input" type="number" min={0} step={0.25} style={{ width: 56 }} value={e.spin ?? 0} title="Tumble, turns per second" onChange={(ev) => edit(e.id, "Spin", (x) => { const v = Math.max(0, Number(ev.target.value) || 0); if (v) x.spin = v; else delete x.spin; })} />
            </Row>
          </div>
        );
      })}
      {any && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "4px 0" }}>
          {targets[0] && <button className="btn" onClick={() => addHit(scene, targets[0]!, ctx.local)}>+ Hit at playhead</button>}
          <button className="btn" onClick={() => applyScene(scene.id, "Add explosion", (s) => {
            s.physics ??= { gravity: [0, -9.81, 0], events: [] };
            const c: Vec3 = targets[0] ? evaluate(targets[0].transform.position, ctx.local) : [0, 0, 0];
            s.physics.events.push({ id: newId(), time: ctx.local, kind: "explosion", position: [c[0] + 1, 0, c[2]], radius: 5, magnitude: 300 });
            s.physics.events.sort((a, b) => a.time - b.time);
          })}>+ Explosion at playhead</button>
        </div>
      )}
      {targets.some((t) => t.ragdoll?.enabled) && <div className="muted" style={{ fontSize: 11 }}>Behaviours: {[...new Set(targets.filter((t) => t.ragdoll?.enabled).map((t) => behaviourLabel(t.ragdoll!.behaviour)))].join(", ")}. The simulation re-bakes a moment after each change; scrubbing and export use the bake.</div>}
    </Section>
  );
}
