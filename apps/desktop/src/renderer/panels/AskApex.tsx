/**
 * Ask Apex (F1): plain-language help search. Answers with short steps, buttons that do the thing
 * (each is one undoable step), and for problems, checks of the current project with one-click
 * fixes. Local and instant; no AI model.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { EffectInstance } from "@apex/contract";
import { useEditor, activeSequence } from "../state/store";
import { engine } from "../engine";
import { COMMANDS, run } from "../commands";
import { SHORTCUTS } from "../shortcuts";
import { Modal } from "../ui/common";
import { Icon } from "../ui/icons";
import { newId } from "../model/factory";
import { LOOKS } from "../model/looks";
import { ASSET_CATEGORIES } from "../model/assets";
import { AskApex, SUGGESTIONS, type DoItem } from "../model/help/ask";
import type { Article, HelpAction } from "../model/help/articles";
import { runChecks, type Finding } from "../model/help/diagnostics";
import { recentErrors } from "../model/help/error-log";

/** "ctrl+shift+e" → "Ctrl+Shift+E". */
export const prettyCombo = (c: string) => c.split("+").map((p) => (p === " " ? "Space" : p.length === 1 ? p.toUpperCase() : p[0]!.toUpperCase() + p.slice(1).replace("arrow", "Arrow "))).join("+");
const shortcutOf = (id: string) => { const c = Object.entries(SHORTCUTS).find(([, v]) => v === id)?.[0]; return c ? prettyCombo(c) : undefined; };

let cached: AskApex | null = null;
function askEngine(): AskApex {
  if (cached) return cached;
  let effects: ReturnType<typeof engine.listEffects> = [];
  try { effects = engine.listEffects(); } catch { /* engine not ready: commands and articles still work */ }
  cached = new AskApex({
    commands: Object.entries(COMMANDS).map(([id, c]) => ({ id, label: c.label, shortcut: shortcutOf(id) })),
    effects: effects.map((e) => ({ type: e.type, label: e.label, category: e.category, description: e.description })),
    looks: LOOKS.map((l) => ({ id: l.id, label: l.label })),
    assetCategories: ASSET_CATEGORIES,
  });
  if (!effects.length) setTimeout(() => { cached = null; }, 2000); // rebuild once the engine is up
  return cached;
}

/** Carry out a help action. Edits are single undoable steps; returns a message for the toast. */
export function runHelpAction(a: HelpAction): void {
  const st = useEditor.getState();
  switch (a.kind) {
    case "command": run(a.id); return;
    case "tab": {
      const [tab, sub] = a.tab.split(":");
      if (a.panel === "scene") {
        if (!st.editingSceneId) run(useEditor.getState().project.scenes.length ? "scene.open" : "scene.new");
        else run("view.scene");
      } else if (st.workspace === "scene") run("view.edit");
      setTimeout(() => window.dispatchEvent(new CustomEvent("apex:open-tab", { detail: { panel: a.panel, tab, sub } })), 120);
      return;
    }
    case "effect":
    case "look": {
      const seq = activeSequence(st);
      const clips = [...seq.videoTracks, ...seq.audioTracks].flatMap((t) => t.clips).filter((c) => st.selectedClips.includes(c.id));
      if (!clips.length) { st.toast("warning", "Select a clip first", "Click the clip on the timeline, then try again."); return; }
      let add: EffectInstance[];
      let label: string;
      if (a.kind === "effect") {
        const desc = engine.listEffects().find((e) => e.type === a.type);
        if (!desc) { st.toast("error", "That effect isn't available"); return; }
        add = [{ id: newId(), type: desc.type, enabled: true, params: Object.fromEntries(desc.params.map((p) => [p.key, { value: p.default }])) }];
        label = desc.label;
        const kinds = new Set(clips.map((c) => (seq.audioTracks.some((t) => t.clips.includes(c)) ? "audio" : "video")));
        if (![...kinds].every((k) => desc.appliesTo.includes(k as "video" | "audio"))) { st.toast("warning", `${desc.label} works on ${desc.appliesTo.join(" and ")} clips`); return; }
      } else {
        const look = LOOKS.find((l) => l.id === a.id);
        if (!look) return;
        const types = new Set(engine.listEffects().map((e) => e.type));
        add = look.build(seq.settings.width / seq.settings.height).filter((f) => types.has(f.type));
        label = `Look: ${look.label}`;
      }
      const ids = new Set(clips.map((c) => c.id));
      st.apply(`Add ${label}`, (d) => {
        const q = d.sequences.find((x) => x.id === seq.id)!;
        for (const t of [...q.videoTracks, ...q.audioTracks]) for (const c of t.clips) if (ids.has(c.id)) c.effects.push(...add.map((f) => ({ ...f, id: newId() })));
      });
      st.toast("success", `Added ${label}`, `On ${clips.length} clip${clips.length === 1 ? "" : "s"}. Ctrl+Z undoes it.`);
      return;
    }
    case "check": return;
  }
}

const actionLabel = (a: HelpAction): string => {
  switch (a.kind) {
    case "command": return COMMANDS[a.id]?.label ?? a.id;
    case "effect": return a.label ?? `Add ${engine.listEffects().find((e) => e.type === a.type)?.label ?? a.type}`;
    case "look": return a.label ?? `Look: ${LOOKS.find((l) => l.id === a.id)?.label ?? a.id}`;
    default: return a.label;
  }
};

function checkContext() {
  const st = useEditor.getState();
  let caps: ReturnType<typeof engine.getCapabilities> | null = null;
  try { caps = engine.getCapabilities(); } catch { /* engine not ready */ }
  return {
    project: st.project, sequence: activeSequence(st), playhead: st.playhead, errors: recentErrors(),
    renderBackend: caps?.renderBackend, gpuName: caps?.gpuName, hardwareEncoders: caps ? caps.encoders.filter((e) => e.hardware).length : undefined,
    previewQuality: localStorage.getItem("previewQuality") ?? "auto",
  };
}

export function AskApexDialog() {
  const close = () => useEditor.getState().openDialog("ask", false);
  const [q, setQ] = useState(() => sessionStorage.getItem("askQuery") ?? "");
  const [open, setOpen] = useState<string | null>(null);
  const [findings, setFindings] = useState<Finding[] | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  useEffect(() => { try { sessionStorage.setItem("askQuery", q); } catch { /* storage off */ } }, [q]);

  const result = useMemo(() => (q.trim() ? askEngine().ask(q) : null), [q]);
  // Problems run their checks right away.
  useEffect(() => {
    if (!result?.troubleshooting || !result.checks.length) { if (checked !== "all") setFindings(null); return; }
    setFindings(runChecks(checkContext(), result.checks)); setChecked(q);
  }, [result]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setOpen(result?.articles[0]?.id ?? null); }, [result]);

  const checkAll = () => { setFindings(runChecks(checkContext())); setChecked("all"); };
  const fix = (f: Finding) => {
    if (!f.fix) return;
    useEditor.getState().apply(f.fix.label, f.fix.edit);
    useEditor.getState().toast("success", f.fix.label, "Ctrl+Z undoes it.");
    setFindings(runChecks(checkContext(), checked === "all" ? undefined : result?.checks));
  };
  const doIt = (a: HelpAction) => { close(); runHelpAction(a); };
  const first: HelpAction | undefined = result?.doItems[0]?.action ?? result?.articles[0]?.actions?.[0];

  return (
    <Modal title="Ask Apex" onClose={close} width={640}>
      <div className="ask">
        <div className="ask-input">
          <Icon name="search" />
          <input ref={input} className="input" data-testid="ask-input" placeholder="Ask how to do something, or describe a problem" value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && first) doIt(first); if (e.key === "Escape") close(); }} />
        </div>
        {!q.trim() && (
          <div className="ask-empty">
            <div className="ask-suggest">{SUGGESTIONS.map((s) => <button key={s} className="chip" onClick={() => setQ(s)}>{s}</button>)}</div>
            <button className="btn" data-testid="ask-check-all" onClick={checkAll}>Check my project for problems</button>
          </div>
        )}
        {findings && <Findings findings={findings} onFix={fix} />}
        {result && !result.articles.length && !result.doItems.length && (
          <div className="muted ask-none">No match. Try other words, like "add captions", "camera on the gun" or "no sound".
            {!findings && <> <button className="btn small" onClick={checkAll}>Check my project</button></>}</div>
        )}
        {result && result.doItems.length > 0 && (
          <div className="ask-section">
            <div className="ask-head">Do it</div>
            {result.doItems.map((d: DoItem, i) => (
              <button key={d.key} className={`ask-do ${i === 0 ? "first" : ""}`} data-testid="ask-do" onClick={() => doIt(d.action)}>
                <span className="nm">{d.label}</span>{d.detail && <span className="muted">{d.detail}</span>}
                <span className="spacer" />{d.shortcut && <kbd>{d.shortcut}</kbd>}{i === 0 && <kbd className="enter">Enter</kbd>}
              </button>
            ))}
          </div>
        )}
        {result && result.articles.length > 0 && (
          <div className="ask-section">
            <div className="ask-head">{result.troubleshooting ? "Likely causes" : "How to"}</div>
            {result.articles.map((a: Article) => (
              <div key={a.id} className={`ask-article ${open === a.id ? "open" : ""}`} data-testid="ask-article">
                <button className="ask-article-title" onClick={() => setOpen(open === a.id ? null : a.id)}>
                  <Icon name="chevron" /><span>{a.title}</span>
                </button>
                {open === a.id && (
                  <div className="ask-article-body">
                    <ol>{a.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
                    {!!a.actions?.length && <div className="ask-actions">{a.actions.map((x, i) => <button key={i} className="btn small" onClick={() => doIt(x)}>{actionLabel(x)}</button>)}</div>}
                    {a.problem && !findings && !!a.checks?.length && <button className="btn small ghost" onClick={() => { setFindings(runChecks(checkContext(), a.checks)); setChecked(a.id); }}>Check my project</button>}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function Findings({ findings, onFix }: { findings: Finding[]; onFix: (f: Finding) => void }) {
  const [showOk, setShowOk] = useState(false);
  const bad = findings.filter((f) => f.level !== "ok"), ok = findings.filter((f) => f.level === "ok");
  return (
    <div className="ask-section" data-testid="ask-findings">
      <div className="ask-head">Checked your project</div>
      {bad.length === 0 && <div className="ask-finding ok">Nothing wrong found in what was checked.</div>}
      {bad.map((f, i) => (
        <div key={i} className={`ask-finding ${f.level}`}>
          <div className="t"><span className="dot" />{f.title}<span className="spacer" />
            {f.fix && <button className="btn small primary" data-testid="ask-fix" onClick={() => onFix(f)}>{f.fix.label}</button>}
            {!f.fix && f.action && <button className="btn small" onClick={() => runHelpAction(f.action!)}>{actionLabel(f.action)}</button>}
          </div>
          {f.detail && <div className="d">{f.detail}</div>}
        </div>
      ))}
      {ok.length > 0 && (
        <button className="ask-ok-toggle muted" onClick={() => setShowOk(!showOk)}>{showOk ? "Hide" : "Show"} {ok.length === 1 ? "1 thing that looks" : `${ok.length} things that look`} fine</button>
      )}
      {showOk && ok.map((f, i) => <div key={i} className="ask-finding ok"><div className="t"><span className="dot" />{f.title}</div></div>)}
    </div>
  );
}
