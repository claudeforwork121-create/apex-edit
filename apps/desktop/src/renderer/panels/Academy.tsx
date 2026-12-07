/**
 * Apex Academy: a guided, basic-to-pro course inside the app. The home screen lists the
 * lessons; the coach card walks through one lesson, checking the real project after every
 * change and moving on by itself when a step is done.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import { useEditor, type EditorState } from "../state/store";
import { useCad, type CadUiState } from "./cad/cad-state";
import { LESSONS, TRACKS, lessonById, nextLesson, type Ctx, type Lesson } from "../model/academy/lessons";
import { openPractice } from "../model/academy/practice";
import { Modal } from "../ui/common";

interface AcademyState {
  homeOpen: boolean;
  lessonId: string | null;
  phase: "intro" | "step" | "done";
  step: number;
  justPassed: boolean;
  base: EditorState | null;
  baseCad: CadUiState | null;
  mainSequenceId: string;
  done: string[];
  loading: boolean;
  set: (p: Partial<AcademyState>) => void;
}

export const useAcademy = create<AcademyState>()((set) => ({
  homeOpen: false, lessonId: null, phase: "intro", step: 0, justPassed: false, base: null, baseCad: null, mainSequenceId: "", done: [], loading: false,
  set: (p) => set(p),
}));
const ac = () => useAcademy.getState();

let progressLoaded = false;
async function loadProgress() {
  if (progressLoaded) return; progressLoaded = true;
  try { const d = await window.apex.getSetting<string[]>("academy.done", []); if (Array.isArray(d)) ac().set({ done: d }); } catch { /* settings unavailable */ }
}
function markDone(id: string) {
  const done = [...new Set([...ac().done, id])]; ac().set({ done });
  void window.apex.setSetting("academy.done", done).catch(() => undefined);
}

export function openAcademy() { void loadProgress(); ac().set({ homeOpen: true }); }

function snapshot(step: number) {
  ac().set({ step, base: useEditor.getState(), baseCad: useCad.getState(), justPassed: false });
}

export async function startLesson(id: string) {
  const lesson = lessonById(id); if (!lesson) return;
  void loadProgress();
  ac().set({ homeOpen: false, lessonId: id, phase: "intro", step: 0, loading: false });
}

async function beginSteps() {
  const lesson = lessonById(ac().lessonId ?? ""); if (!lesson) return;
  ac().set({ loading: true });
  try {
    const ok = await openPractice(lesson.practice, lesson.title);
    if (!ok) { ac().set({ loading: false }); return; }
  } catch (err) {
    useEditor.getState().toast("error", `Couldn't open the practice project: ${(err as Error).message}`);
    ac().set({ loading: false }); return;
  }
  if (lesson.practice !== "none") useEditor.getState().set({ workspace: "edit", playhead: 0, selectedClips: [] });
  ac().set({ phase: "step", loading: false, mainSequenceId: useEditor.getState().project.activeSequenceId });
  snapshot(0);
}

function advance() {
  const lesson = lessonById(ac().lessonId ?? ""); if (!lesson) return;
  const n = ac().step + 1;
  if (n >= lesson.steps.length) { markDone(lesson.id); ac().set({ phase: "done", justPassed: false }); return; }
  snapshot(n);
}

function exitLesson() { ac().set({ lessonId: null, phase: "intro", step: 0, base: null, baseCad: null }); }

/* ---------------- step checking ---------------- */

function useStepWatcher() {
  const lessonId = useAcademy((s) => s.lessonId);
  const phase = useAcademy((s) => s.phase);
  const step = useAcademy((s) => s.step);
  useEffect(() => {
    if (!lessonId || phase !== "step") return;
    const lesson = lessonById(lessonId); const st = lesson?.steps[step]; if (!st) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const evaluate = () => {
      const a = ac(); if (a.justPassed || !a.base || !a.baseCad) return;
      const ctx: Ctx = { s: useEditor.getState(), base: a.base, cad: useCad.getState(), baseCad: a.baseCad, mainSequenceId: a.mainSequenceId };
      let ok = false; try { ok = st.check(ctx); } catch { ok = false; }
      if (ok) { a.set({ justPassed: true }); timer = setTimeout(advance, 750); }
    };
    const off1 = useEditor.subscribe(evaluate); const off2 = useCad.subscribe(evaluate);
    const poll = setInterval(evaluate, 500); // some checks read non-store state (dialogs closing, toasts)
    return () => { off1(); off2(); clearInterval(poll); if (timer) clearTimeout(timer); };
  }, [lessonId, phase, step]);
}

/* ---------------- text ---------------- */

/** **bold** spans only. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return <>{parts.map((p, i) => (p.startsWith("**") ? <b key={i}>{p.slice(2, -2)}</b> : <span key={i}>{p}</span>))}</>;
}

/* ---------------- home ---------------- */

function AcademyHome() {
  const done = useAcademy((s) => s.done);
  const total = LESSONS.length; const n = LESSONS.filter((l) => done.includes(l.id)).length;
  const next = LESSONS.find((l) => !done.includes(l.id));
  return (
    <Modal title="Apex Academy" width={860} onClose={() => ac().set({ homeOpen: false })}
      footer={<>
        <span className="academy-progress">{n} of {total} lessons done</span>
        <span className="spacer" />
        {next && <button className="btn primary" data-testid="academy-next" onClick={() => void startLesson(next.id)}>{n ? "Continue" : "Start"}: {next.title}</button>}
      </>}>
      <p className="academy-lede">Short, hands-on lessons from your first cut to a finished cinematic edit, 3D shots and exact CAD parts. Each lesson opens a practice project and checks your work as you go.</p>
      <div className="academy-tracks">
        {TRACKS.map((t) => {
          const lessons = LESSONS.filter((l) => l.track === t.id); if (!lessons.length) return null;
          return (
            <section key={t.id} className="academy-track">
              <h4>{t.title} <span className={`academy-level lvl-${t.level.toLowerCase()}`}>{t.level}</span></h4>
              {lessons.map((l) => (
                <button key={l.id} className={`academy-lesson ${done.includes(l.id) ? "done" : ""}`} data-testid={`academy-lesson-${l.id}`} onClick={() => void startLesson(l.id)} title={l.goal}>
                  <span className="academy-check">{done.includes(l.id) ? "✓" : ""}</span>
                  <span className="academy-lesson-title">{l.title}</span>
                  <span className="academy-min">{l.minutes} min</span>
                </button>
              ))}
            </section>
          );
        })}
      </div>
    </Modal>
  );
}

/* ---------------- coach ---------------- */

function Coach({ lesson }: { lesson: Lesson }) {
  const phase = useAcademy((s) => s.phase);
  const step = useAcademy((s) => s.step);
  const passed = useAcademy((s) => s.justPassed);
  const loading = useAcademy((s) => s.loading);
  const [hint, setHint] = useState(false);
  const [min, setMin] = useState(false);
  useEffect(() => setHint(false), [step, phase]);
  const st = lesson.steps[step];
  const track = TRACKS.find((t) => t.id === lesson.track)!;
  const nxt = nextLesson(lesson.id);
  let body: ReactNode;
  if (phase === "intro") {
    body = (<>
      <p className="coach-goal"><Rich text={lesson.goal} /></p>
      <p><Rich text={lesson.intro} /></p>
      {lesson.practice !== "none" && <p className="coach-note">This opens a practice project. You'll be asked to save your current work first if it has changes.</p>}
      <div className="coach-actions">
        <button className="btn" onClick={exitLesson}>Not now</button>
        <button className="btn primary" data-testid="coach-begin" disabled={loading} onClick={() => void beginSteps()}>{loading ? "Preparing…" : "Begin"}</button>
      </div>
    </>);
  } else if (phase === "done") {
    body = (<>
      <p className="coach-done">✓ Lesson complete</p>
      <p><Rich text={lesson.outro} /></p>
      <div className="coach-actions">
        <button className="btn" onClick={() => { exitLesson(); openAcademy(); }}>All lessons</button>
        {nxt ? <button className="btn primary" data-testid="coach-next-lesson" onClick={() => void startLesson(nxt.id)}>Next: {nxt.title}</button> : <button className="btn primary" onClick={exitLesson}>Finish</button>}
      </div>
    </>);
  } else if (st) {
    body = (<>
      <div className="coach-dots">{lesson.steps.map((_, i) => <span key={i} className={i < step || (i === step && passed) ? "on" : i === step ? "cur" : ""} />)}</div>
      <p className={`coach-step ${passed ? "passed" : ""}`} data-testid="coach-step"><span className="coach-num">{step + 1}</span><Rich text={st.text} />{st.optional && <span className="coach-opt">optional</span>}</p>
      {passed && <p className="coach-nice">✓ Nice.</p>}
      {hint && st.hint && <p className="coach-hint"><Rich text={st.hint} /></p>}
      <div className="coach-actions">
        {st.hint && !hint && <button className="btn ghost" onClick={() => setHint(true)}>Hint</button>}
        {st.show && <button className="btn" data-testid="coach-show" disabled={passed} onClick={() => { void Promise.resolve(st.show!()).catch((e: Error) => useEditor.getState().toast("error", e.message)); }}>Show me</button>}
        <span className="spacer" />
        <button className="btn ghost" data-testid="coach-skip" disabled={passed} onClick={advance} title={st.optional ? "Skip this optional step" : "Skip this step"}>Skip</button>
      </div>
    </>);
  }
  return (
    <div className={`coach ${min ? "min" : ""}`} data-testid="coach">
      <div className="coach-head">
        <span className="coach-track">{track.title} · {track.level}</span>
        <span className="spacer" />
        <button className="icon-btn small" title={min ? "Expand" : "Minimise"} onClick={() => setMin(!min)}>{min ? "▴" : "▾"}</button>
        <button className="icon-btn small" title="Leave the lesson" data-testid="coach-exit" onClick={exitLesson}>✕</button>
      </div>
      <div className="coach-title">{lesson.title}</div>
      {!min && body}
    </div>
  );
}

export function Academy() {
  const homeOpen = useAcademy((s) => s.homeOpen);
  const lessonId = useAcademy((s) => s.lessonId);
  useStepWatcher();
  const lesson = lessonId ? lessonById(lessonId) : undefined;
  const mounted = useRef(false);
  useEffect(() => { if (!mounted.current) { mounted.current = true; void loadProgress(); } }, []);
  return (<>
    {homeOpen && <AcademyHome />}
    {lesson && <Coach lesson={lesson} />}
  </>);
}
