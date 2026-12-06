/** Inspector property rows: constant or keyframed values with stopwatch + keyframe navigation. */
import { useState, type ReactNode } from "react";
import type { Animatable, ParamValue, Project, Flicks, Color, ParamDescriptor } from "@apex/contract";
import { evaluate, frameDuration } from "@apex/contract";
import { useEditor, activeSequence } from "../../state/store";
import { setAnimatable, toggleAnimated, hasKeyAt, removeKeyAt } from "../../model/edit";
import { ScrubNumber, colorToHex, hexToColor } from "../../ui/common";
import { Icon } from "../../ui/icons";
import { seekTo } from "../../commands";

/** Locates an animatable inside a project (works on drafts and on frozen snapshots). */
export type Locator<T extends ParamValue = ParamValue> = (p: Project) => Animatable<T> | undefined;

export interface PropContext {
  /** Playhead time local to the owner (clip start or scene start). */
  local: Flicks;
  /** Absolute timeline time of the owner's t=0, for keyframe navigation. */
  ownerStart: Flicks;
  /** Clamp range of the owner in local time. */
  ownerDuration: Flicks;
}

let mergeCounter = 0;
const newMergeKey = () => `m${++mergeCounter}`;

/** Open/closed state of sections that ask to remember it (survives the inspector remounting). */
const rememberedOpen = new Map<string, boolean>();

export function Section({ title, children, defaultOpen = true, right, remember }: { title: ReactNode; children: ReactNode; defaultOpen?: boolean; right?: ReactNode; remember?: string }) {
  const [open, setOpenState] = useState(() => (remember && rememberedOpen.has(remember) ? rememberedOpen.get(remember)! : defaultOpen));
  const setOpen = (v: boolean) => { if (remember) rememberedOpen.set(remember, v); setOpenState(v); };
  return (
    <div className="insp-section">
      <div className={`insp-head ${open ? "open" : ""}`} onClick={() => setOpen(!open)}>
        <span className="chev"><Icon name="chevron" size={12} /></span>
        <span>{title}</span>
        <span className="spacer" />
        <span onClick={(e) => e.stopPropagation()} style={{ display: "flex", gap: 2 }}>{right}</span>
      </div>
      {open && <div className="insp-body">{children}</div>}
    </div>
  );
}

function KeyNav<T extends ParamValue>({ a, ctx, locate, label }: { a: Animatable<T>; ctx: PropContext; locate: Locator<T>; label: string }) {
  const frame = useEditor((s) => frameDuration(activeSequence(s).settings.fps));
  const keys = a.keyframes ?? [];
  if (!keys.length) return null;
  const onKey = hasKeyAt(a, ctx.local, frame / 2);
  const prev = [...keys].reverse().find((k) => k.t < ctx.local - frame / 2);
  const next = keys.find((k) => k.t > ctx.local + frame / 2);
  return (
    <span className="keynav">
      <button title="Previous keyframe" disabled={!prev} onClick={() => prev && void seekTo(ctx.ownerStart + prev.t)}>‹</button>
      <button className={`diamond ${onKey ? "on" : ""}`} title={onKey ? "Remove keyframe" : "Add keyframe"} onClick={() => {
        useEditor.getState().apply(onKey ? `Remove ${label} key` : `Add ${label} key`, (d) => {
          const x = locate(d); if (!x) return;
          if (onKey) removeKeyAt(x, ctx.local, frame / 2);
          else setAnimatable(x, ctx.local, evaluate(x, ctx.local), true, frame / 2);
        });
      }}><Icon name={onKey ? "keyFilled" : "key"} size={11} /></button>
      <button title="Next keyframe" disabled={!next} onClick={() => next && void seekTo(ctx.ownerStart + next.t)}>›</button>
    </span>
  );
}

function Stopwatch<T extends ParamValue>({ a, ctx, locate, label, animatable = true }: { a: Animatable<T>; ctx: PropContext; locate: Locator<T>; label: string; animatable?: boolean }) {
  if (!animatable) return <span />;
  const on = !!a.keyframes?.length;
  return (
    <button className={`stopwatch ${on ? "on" : ""}`} title={on ? "Stop animating (keeps current value)" : "Animate this property"}
      onClick={() => useEditor.getState().apply(on ? `Stop animating ${label}` : `Animate ${label}`, (d) => { const x = locate(d); if (x) toggleAnimated(x, ctx.local); })}>
      <Icon name="stopwatch" />
    </button>
  );
}

/** Commit helpers shared by every row type. */
function useSetter<T extends ParamValue>(locate: Locator<T>, ctx: PropContext, label: string) {
  const autoKey = useEditor((s) => s.autoKey);
  const frame = useEditor((s) => frameDuration(activeSequence(s).settings.fps));
  const [key, setKey] = useState(newMergeKey);
  return {
    begin: () => setKey(newMergeKey()),
    set: (v: T) => useEditor.getState().apply(`Change ${label}`, (d) => { const x = locate(d); if (x) setAnimatable(x, Math.max(0, Math.min(ctx.local, ctx.ownerDuration)), v, autoKey, frame / 2); }, key),
  };
}

export function NumberProp({ label, a, locate, ctx, step = 0.1, min, max, decimals = 2, unit, scale = 1, animatable = true, slider }: {
  label: string; a: Animatable<number>; locate: Locator<number>; ctx: PropContext;
  step?: number; min?: number; max?: number; decimals?: number; unit?: string; scale?: number; animatable?: boolean; slider?: [number, number];
}) {
  const v = evaluate(a, ctx.local);
  const s = useSetter(locate, ctx, label);
  return (
    <div className="prop">
      <Stopwatch a={a} ctx={ctx} locate={locate} label={label} animatable={animatable} />
      <span className="label" title={label}>{label}</span>
      <span className="ctrl">
        {slider && <input type="range" min={slider[0]} max={slider[1]} step={step} value={v * scale} onPointerDown={s.begin} onChange={(e) => s.set(Number(e.target.value) / scale)} />}
        <ScrubNumber value={v * scale} step={step} min={min} max={max} decimals={decimals} unit={unit} onBegin={s.begin} onChange={(x) => s.set(x / scale)} />
        <KeyNav a={a} ctx={ctx} locate={locate} label={label} />
      </span>
    </div>
  );
}

export function VecProp({ label, a, locate, ctx, step = 1, decimals = 1, scale = 1, unit, labels, linkable = false }: {
  label: string; a: Animatable<[number, number]> | Animatable<[number, number, number]>; locate: Locator<[number, number]> | Locator<[number, number, number]>; ctx: PropContext;
  step?: number; decimals?: number; scale?: number; unit?: string; labels?: string[]; linkable?: boolean;
}) {
  const v = evaluate(a as Animatable<number[] & ParamValue>, ctx.local) as number[];
  const s = useSetter(locate as Locator, ctx, label);
  const [linked, setLinked] = useState(linkable && v.every((x) => x === v[0]));
  return (
    <div className="prop">
      <Stopwatch a={a as Animatable} ctx={ctx} locate={locate as Locator} label={label} />
      <span className="label" title={label}>{label}</span>
      <span className="ctrl">
        <span className="vec">
          {v.map((x, i) => (
            <ScrubNumber key={i} value={x * scale} step={step} decimals={decimals} width={50} unit={i === v.length - 1 ? unit : undefined}
              onBegin={s.begin}
              onChange={(nv) => {
                const val = nv / scale;
                const out = linked ? v.map((old) => (x === 0 ? val : (old * val) / x)) : v.map((old, j) => (j === i ? val : old));
                s.set(out as ParamValue);
              }} />
          ))}
        </span>
        {linkable && <button className={`icon-btn small ${linked ? "active" : ""}`} title="Uniform" onClick={() => setLinked(!linked)}><Icon name="link" /></button>}
        {labels && <span className="muted" style={{ fontSize: 10 }}>{labels.join(" ")}</span>}
        <KeyNav a={a as Animatable} ctx={ctx} locate={locate as Locator} label={label} />
      </span>
    </div>
  );
}

export function ColorProp({ label, a, locate, ctx, animatable = true }: { label: string; a: Animatable<Color>; locate: Locator<Color>; ctx: PropContext; animatable?: boolean }) {
  const v = evaluate(a, ctx.local);
  const s = useSetter(locate, ctx, label);
  return (
    <div className="prop">
      <Stopwatch a={a} ctx={ctx} locate={locate} label={label} animatable={animatable} />
      <span className="label">{label}</span>
      <span className="ctrl">
        <input type="color" className="swatch" value={colorToHex(v)} onFocus={s.begin} onChange={(e) => s.set(hexToColor(e.target.value, v[3]))} />
        <ScrubNumber value={v[3] * 100} step={1} min={0} max={100} decimals={0} unit="%" width={54} onBegin={s.begin} onChange={(x) => s.set([v[0], v[1], v[2], x / 100])} />
        <KeyNav a={a} ctx={ctx} locate={locate} label={label} />
      </span>
    </div>
  );
}

export function BoolProp({ label, a, locate, ctx, animatable = true }: { label: string; a: Animatable<boolean>; locate: Locator<boolean>; ctx: PropContext; animatable?: boolean }) {
  const v = evaluate(a, ctx.local);
  const s = useSetter(locate, ctx, label);
  return (
    <div className="prop">
      <Stopwatch a={a} ctx={ctx} locate={locate} label={label} animatable={animatable} />
      <span className="label">{label}</span>
      <span className="ctrl"><input type="checkbox" checked={v} onChange={(e) => { s.begin(); s.set(e.target.checked); }} /><KeyNav a={a} ctx={ctx} locate={locate} label={label} /></span>
    </div>
  );
}

/** Plain (non-animatable) row. */
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="prop"><span /><span className="label" title={label}>{label}</span><span className="ctrl">{children}</span></div>;
}

/** Row generated from an engine ParamDescriptor (effects/transitions). */
export function DescriptorProp({ desc, a, locate, ctx }: { desc: ParamDescriptor; a: Animatable; locate: Locator; ctx: PropContext }) {
  const animatable = desc.animatable;
  switch (desc.type) {
    case "number": case "angle": case "percent": {
      const lo = desc.softMin ?? desc.min ?? 0, hi = desc.softMax ?? desc.max ?? 100;
      const span = hi - lo;
      const step = desc.step ?? (span <= 2 ? 0.01 : span <= 20 ? 0.1 : 1);
      return <NumberProp label={desc.label} a={a as Animatable<number>} locate={locate as Locator<number>} ctx={ctx} step={step} min={desc.min} max={desc.max}
        decimals={step >= 1 ? 0 : step >= 0.1 ? 1 : 2} unit={desc.unit ?? (desc.type === "angle" ? "°" : desc.type === "percent" ? "%" : undefined)} animatable={animatable} slider={[lo, hi]} />;
    }
    case "boolean":
      return <BoolProp label={desc.label} a={a as Animatable<boolean>} locate={locate as Locator<boolean>} ctx={ctx} animatable={animatable} />;
    case "color":
      return <ColorProp label={desc.label} a={a as Animatable<Color>} locate={locate as Locator<Color>} ctx={ctx} animatable={animatable} />;
    case "vec2": case "vec3":
      return <VecProp label={desc.label} a={a as Animatable<[number, number]>} locate={locate as Locator<[number, number]>} ctx={ctx} step={desc.step ?? 1} unit={desc.unit} />;
    case "enum":
      return (
        <Row label={desc.label}>
          <select className="input" value={String(a.value)} onChange={(e) => useEditor.getState().apply(`Change ${desc.label}`, (d) => { const x = locate(d); if (x) x.value = e.target.value; })}>
            {desc.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Row>
      );
    case "string": case "curve":
    default:
      return (
        <Row label={desc.label}>
          <input className="input" style={{ flex: 1 }} defaultValue={String(a.value)} key={String(a.value)}
            onBlur={(e) => useEditor.getState().apply(`Change ${desc.label}`, (d) => { const x = locate(d); if (x) x.value = e.target.value; })}
            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
          {desc.key.toLowerCase().includes("path") && !String(desc.default).includes(";") && (
            <button className="btn" onClick={async () => {
              const [p] = await window.apex.openFileDialog({ title: desc.label });
              if (p) useEditor.getState().apply(`Change ${desc.label}`, (d) => { const x = locate(d); if (x) x.value = p; });
            }}>…</button>
          )}
        </Row>
      );
  }
}
