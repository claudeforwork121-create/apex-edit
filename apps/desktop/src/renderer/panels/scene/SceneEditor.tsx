import { useEffect, useRef, useState, useCallback, type ReactNode } from "react";
import type { SceneViewport, SceneObject, GizmoMode, ViewportShading, Scene3D, ModelObject } from "@apex/contract";
import { formatTimecode, frameDuration, flicksToSeconds, secondsToFlicks, evaluate } from "@apex/contract";
import { usePaintBrush } from "../../model/soft-paint";
import { useLayout } from "../../state/layout";
import { usePosing, setBoneRotation, setBonePosition, jointPinned, setJointPinned } from "../../model/posing";
import { useEditor, editingScene, activeSequence } from "../../state/store";
import { engine } from "../../engine";
import { run, addModelToScene, expandArchives } from "../../commands";
import { setAnimatable } from "../../model/edit";
import { newCamera } from "../../model/factory";
import { buildCameraShot, CAMERA_SHOTS, type CameraShotKind } from "../../model/camera-shots";
import { Icon, type IconName } from "../../ui/icons";
import { Split, showContextMenu, useElementSize } from "../../ui/common";
import { pushKeyHandler } from "../../shortcuts";
import { AnimationEditor } from "./AnimationEditor";
import { MapsPanel } from "./MapsPanel";
import { AssetsPanel } from "./AssetsPanel";
import { snapSelectionToGround } from "./ground-snap";
import { activeViewport } from "./viewport-ref";
import { sceneMenu, setRotAxis, rotateState } from "./scene-menu";

const KIND_ICON: Record<SceneObject["kind"], IconName> = { model: "cube", camera: "camera", light: "light", empty: "empty" };

/* ---------------- outliner ---------------- */

function Outliner({ scene, tabs }: { scene: Scene3D; tabs: ReactNode }) {
  const selected = useEditor((s) => s.selectedObjects);
  const set = useEditor((s) => s.set);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [dragId, setDragId] = useState<string | null>(null);

  const children = (pid: string | undefined) => scene.objects.filter((o) => (o.parentId ?? undefined) === pid);
  const reparent = (id: string, parentId: string | undefined) => {
    let p = parentId;
    while (p) { if (p === id) return; p = scene.objects.find((o) => o.id === p)?.parentId; }
    useEditor.getState().apply("Reparent", (d) => { const o = d.scenes.find((x) => x.id === scene.id)?.objects.find((x) => x.id === id); if (o) { if (parentId) o.parentId = parentId; else delete o.parentId; } });
  };

  const rows: JSX.Element[] = [];
  const walk = (pid: string | undefined, depth: number) => {
    for (const o of children(pid)) {
      const kids = children(o.id).length;
      rows.push(
        <div key={o.id} className={`outliner-row ${selected.includes(o.id) ? "selected" : ""}`} style={{ paddingLeft: 8 + depth * 14 }}
          draggable onDragStart={() => setDragId(o.id)} onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); e.stopPropagation(); if (dragId && dragId !== o.id) reparent(dragId, o.id); setDragId(null); }}
          onClick={(e) => set({ selectedObjects: e.ctrlKey || e.shiftKey ? (selected.includes(o.id) ? selected.filter((x) => x !== o.id) : [...selected, o.id]) : [o.id] })}
          onContextMenu={(e) => { if (!selected.includes(o.id)) set({ selectedObjects: [o.id] }); showContextMenu(e, [
            { label: "Duplicate", onClick: () => duplicateObjects(scene.id, [o.id]) },
            { label: "Unparent", disabled: !o.parentId, onClick: () => reparent(o.id, undefined) },
            ...(o.kind === "camera" ? [{ label: "Make Active Camera", onClick: () => useEditor.getState().apply("Active camera", (d) => { const s = d.scenes.find((x) => x.id === scene.id); if (s) s.activeCameraId = o.id; }) }, { label: "Look Through", onClick: () => set({ sceneViewCamera: o.id }) }] : []),
            { separator: true },
            { label: "Delete", shortcut: "Del", onClick: () => run("edit.delete") },
          ]); }}>
          <span style={{ width: 12, cursor: "pointer", color: "var(--text-3)" }} onClick={(e) => { e.stopPropagation(); const n = new Set(collapsed); if (n.has(o.id)) n.delete(o.id); else n.add(o.id); setCollapsed(n); }}>{kids ? (collapsed.has(o.id) ? "▸" : "▾") : ""}</span>
          <span className="ico"><Icon name={KIND_ICON[o.kind]} /></span>
          <span className="nm">{o.name}</span>
          {scene.activeCameraId === o.id && <span className="tag">Active</span>}
          <button className="icon-btn small" title="Visible" onClick={(e) => { e.stopPropagation(); useEditor.getState().apply("Toggle visible", (d) => { const x = d.scenes.find((s) => s.id === scene.id)?.objects.find((y) => y.id === o.id); if (x) { x.visible.value = !x.visible.value; delete x.visible.keyframes; } }); }}>
            <Icon name={evaluate(o.visible, 0) ? "eye" : "eyeOff"} />
          </button>
        </div>,
      );
      if (!collapsed.has(o.id)) walk(o.id, depth + 1);
    }
  };
  walk(undefined, 0);

  return (
    <div className="panel">
      <div className="panel-head">
        {tabs}<span className="spacer" />
        <button className="icon-btn small" title="Add camera" onClick={() => run("scene.addCamera")}><Icon name="camera" /></button>
        <button className="icon-btn small" title="Add light" onClick={() => run("scene.addLight")}><Icon name="light" /></button>
        <button className="icon-btn small" title="Add empty (group)" onClick={() => run("scene.addEmpty")}><Icon name="empty" /></button>
        <button className="icon-btn small" title="Add mannequin (a posable figure)" data-testid="add-mannequin" onClick={() => run("scene.addMannequin")}><Icon name="person" /></button>
        <button className="icon-btn small" title="Import 3D model into scene" onClick={() => void importModelsIntoScene()}><Icon name="import" /></button>
      </div>
      <div className="panel-body" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { if (dragId) reparent(dragId, undefined); setDragId(null); }}
        onClick={(e) => { if (e.target === e.currentTarget) set({ selectedObjects: [] }); }}>
        <div className={`outliner-row ${selected.length === 0 ? "selected" : ""}`} onClick={() => set({ selectedObjects: [] })}>
          <span className="ico"><Icon name="settings" /></span><span className="nm"><strong>{scene.name}</strong> — scene settings</span>
        </div>
        {rows}
        {scene.objects.length === 0 && <div className="empty-state">Empty scene. Add a model from the Media panel, or import one.</div>}
      </div>
    </div>
  );
}

async function importModelsIntoScene() {
  const caps = engine.getCapabilities().importExtensions;
  const chosen = await window.apex.openFileDialog({ title: "Import 3D Model", filters: [{ name: "3D Models & CAD", extensions: [...caps.model3d, "zip"] }], multi: true });
  const paths = (await expandArchives(chosen)).filter((p) => caps.model3d.includes((/\.([^.]+)$/.exec(p)?.[1] ?? "").toLowerCase()));
  for (const p of paths) {
    try {
      const a = await engine.importFile(p);
      useEditor.getState().apply(`Import ${a.name}`, (d) => { if (!d.media.some((m) => m.id === a.id)) d.media.push(a); });
      addModelToScene(a);
    } catch (err) { useEditor.getState().toast("error", `Couldn't import ${p.split(/[\\/]/).pop()}`, String(err)); }
  }
}

function duplicateObjects(sceneId: string, ids: string[]) {
  const map = new Map<string, string>();
  const created: string[] = [];
  useEditor.getState().apply("Duplicate objects", (d) => {
    const sc = d.scenes.find((x) => x.id === sceneId); if (!sc) return;
    for (const id of ids) {
      const o = sc.objects.find((x) => x.id === id); if (!o) continue;
      const c = JSON.parse(JSON.stringify(o)) as SceneObject;
      c.id = Math.random().toString(36).slice(2, 14);
      c.name = `${o.name} copy`;
      map.set(id, c.id);
      sc.objects.push(c); created.push(c.id);
    }
  });
  useEditor.getState().set({ selectedObjects: created });
}

/* ---------------- viewport ---------------- */

function Viewport({ scene }: { scene: Scene3D }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [wrapRef, size] = useElementSize<HTMLDivElement>();
  const vp = useRef<SceneViewport | null>(null);
  const [ready, setReady] = useState(false);
  const [gizmo, setGizmo] = useState<GizmoMode>("translate");
  const [space, setSpace] = useState<"local" | "world">("world");
  const [shading, setShading] = useState<ViewportShading>("material");
  const [grid, setGrid] = useState(true);
  const [snapOn, setSnapOn] = useState(false);
  const selected = useEditor((s) => s.selectedObjects);
  const sceneTime = useEditor((s) => s.sceneTime);
  const viewCam = useEditor((s) => s.sceneViewCamera);
  const project = useEditor((s) => s.project);

  useEffect(() => {
    let alive = true;
    const c = canvasRef.current; if (!c) return;
    engine.createSceneViewport(c, scene.id).then((v) => {
      if (!alive) { v.dispose(); return; }
      vp.current = v; activeViewport.current = v; setReady(true);
      v.onSelect((ids, additive) => {
        const cur = useEditor.getState().selectedObjects;
        useEditor.setState({ selectedObjects: additive ? [...new Set([...cur, ...ids])] : ids });
      });
      let gestureOpen = false;
      v.onBoneSelect?.((objectId, bone) => usePosing.getState().set({ objectId, bone }));
      v.setRotateAxis?.(rotateState.axis); v.setJointDrag?.(rotateState.jointDrag);
      v.onContextMenu?.((e) => {
        const items = sceneMenu(v, e);
        if (items.length) showContextMenu({ clientX: e.x, clientY: e.y, preventDefault: () => undefined, target: canvasRef.current }, items);
      });
      v.onPaint?.((e) => {
        useEditor.getState().apply(`Paint ${e.channel}`, (d) => {
          const o = d.scenes.find((x) => x.id === scene.id)?.objects.find((x) => x.id === e.objectId);
          if (o?.kind !== "model") return;
          const target = o.flesh?.enabled ? o.flesh : o.softBody; if (!target) return;
          target.paint ??= {};
          if (Object.keys(e.maps).length) target.paint[e.channel] = e.maps; else delete target.paint[e.channel];
        });
      });
      v.onThrow?.((e) => {
        useEditor.getState().apply(e.spin ? "Throw spin" : "Throw", (d) => {
          const o = d.scenes.find((x) => x.id === scene.id)?.objects.find((x) => x.id === e.objectId);
          if (o?.kind !== "model") return;
          if (o.softBody?.enabled) { if (e.velocity) o.softBody.velocity = e.velocity; if (e.spin) o.softBody.spin = e.spin; return; }
          if (o.rigidBody) { if (e.velocity) o.rigidBody.velocity = e.velocity; if (e.spin) o.rigidBody.spin = e.spin; return; }
          if (o.ragdoll?.enabled && e.velocity) {
            // A character: one push at the moment it goes limp (mass × speed), replacing an earlier throw.
            const sc = d.scenes.find((x) => x.id === scene.id)!; sc.physics ??= { gravity: [0, -9.81, 0], events: [] };
            const id = `throw-${o.id}`; const speed = Math.hypot(...e.velocity);
            sc.physics.events = sc.physics.events.filter((x) => x.id !== id);
            if (speed > 0.01) sc.physics.events.push({ id, time: o.ragdoll.start, kind: "impulse", objectId: o.id, direction: e.velocity.map((v) => v / speed) as [number, number, number], magnitude: speed * o.ragdoll.massKg });
          }
        });
      });
      v.onTransform((e) => {
        const st = useEditor.getState();
        if (!gestureOpen) { st.beginGesture(); gestureOpen = true; }
        const tol = frameDuration(activeSequence(st).settings.fps) / 2;
        st.applyTransient((d) => {
          const o = d.scenes.find((x) => x.id === scene.id)?.objects.find((x) => x.id === e.objectId);
          if (!o) return;
          const t = st.sceneTime;
          if (e.bones) {
            // Pull/push posing: every bone the IK moved (and the hips when the body was pulled along).
            if (o.kind === "model") for (const b of e.bones) { setBoneRotation(o, b.bone, t, b.rotation, st.autoKey, tol); if (b.position) setBonePosition(o, b.bone, t, b.position, st.autoKey, tol); }
            return;
          }
          if (e.bone) {
            if (o.kind === "model") setBoneRotation(o, e.bone, t, e.rotation, st.autoKey, tol);
            return;
          }
          setAnimatable(o.transform.position, t, e.position, st.autoKey, tol);
          setAnimatable(o.transform.rotation, t, e.rotation, st.autoKey, tol);
          setAnimatable(o.transform.scale, t, e.scale, st.autoKey, tol);
        });
        if (e.final) { st.commitGesture(e.bone ? `Pose ${e.bone}` : "Transform object"); gestureOpen = false; }
      });
    }).catch((err) => useEditor.getState().toast("error", "3D viewport failed to start", String(err)));
    return () => { alive = false; if (activeViewport.current === vp.current) activeViewport.current = null; vp.current?.dispose(); vp.current = null; setReady(false); };
  }, [scene.id]);

  useEffect(() => { if (ready) vp.current?.resize(size.width, size.height, devicePixelRatio); }, [ready, size.width, size.height]);
  useEffect(() => { if (ready) vp.current?.setTime(sceneTime); }, [ready, sceneTime, project]);
  useEffect(() => { if (ready) vp.current?.setSelection(selected); }, [ready, selected]);
  const posing = usePosing();
  useEffect(() => {
    if (!ready) return;
    const on = posing.objectId && scene.objects.some((o) => o.id === posing.objectId) ? posing.objectId : null;
    vp.current?.setBoneSelection?.(on, on ? posing.bone : null);
  }, [ready, posing.objectId, posing.bone, scene.objects]);
  useEffect(() => { if (ready) vp.current?.setGizmo(gizmo, space); }, [ready, gizmo, space]);
  const brush = usePaintBrush();
  useEffect(() => {
    if (!ready) return;
    const on = brush.objectId && scene.objects.some((o) => o.id === brush.objectId && o.kind === "model" && (!!o.softBody?.enabled || !!o.flesh?.enabled)) ? brush.objectId : null;
    vp.current?.setPaintMode?.(on ? { objectId: on, channel: brush.channel, value: brush.value, radius: brush.radius, strength: brush.strength, mode: brush.mode } : null);
  }, [ready, brush.objectId, brush.channel, brush.value, brush.radius, brush.strength, brush.mode, scene.objects]);
  useEffect(() => {
    if (!ready) return;
    vp.current?.setThrowMode?.(brush.throwId && scene.objects.some((o) => o.id === brush.throwId && o.kind === "model" && (!!o.softBody?.enabled || !!o.rigidBody || !!o.ragdoll?.enabled)) ? brush.throwId : null);
  }, [ready, brush.throwId, scene.objects]);
  useEffect(() => { if (ready) vp.current?.setGhosts?.(posing.ghosts); }, [ready, posing.ghosts]);
  // Customize → 3D viewer: background, grid, joint/gizmo size, hover color, FPS counter.
  const viewer = useLayout((s) => s.viewer);
  const [fps, setFps] = useState<number | null>(null);
  useEffect(() => { if (ready) vp.current?.setViewOptions?.(viewer); }, [ready, viewer]);
  useEffect(() => { if (!ready || !viewer.fps) { setFps(null); return; } vp.current?.onFps?.(setFps); return () => { vp.current?.onFps?.(null); }; }, [ready, viewer.fps]);
  useEffect(() => { if (ready) vp.current?.highlightBone?.(posing.hover?.objectId ?? null, posing.hover?.bone ?? null); }, [ready, posing.hover]);
  useEffect(() => { if (ready) vp.current?.setIkOptions?.({ pinFeet: posing.pinFeet, limits: posing.limits, pins: (posing.objectId && posing.pins[posing.objectId]) || {}, helpers: posing.helpers }); }, [ready, posing.pinFeet, posing.limits, posing.pins, posing.objectId, posing.helpers]);
  useEffect(() => { if (ready) vp.current?.setShading(shading); }, [ready, shading]);
  useEffect(() => { if (ready) vp.current?.setGrid(grid); }, [ready, grid]);
  useEffect(() => { if (ready) vp.current?.setSnap(snapOn ? { translate: 0.05, rotateDeg: 15, scale: 0.1 } : null); }, [ready, snapOn]);
  useEffect(() => {
    if (!ready) return;
    const exists = viewCam === "editor" || scene.objects.some((o) => o.id === viewCam);
    vp.current?.setViewCamera(exists ? viewCam : "editor");
  }, [ready, viewCam, scene.objects]);

  // W/E/R gizmo keys, F to frame, Q for none, P to pin/unpin the selected joint — only while the scene workspace is up.
  const lastArrow = useRef({ t: 0, combo: "", n: 0 });
  useEffect(() => pushKeyHandler((combo) => {
    if (useEditor.getState().workspace !== "scene") return false;
    if (combo === "w") { setGizmo("translate"); return true; }
    if (combo === "e") { setGizmo("rotate"); return true; }
    if (combo === "r") { setGizmo("scale"); return true; }
    if (combo === "q") { setGizmo("none"); return true; }
    if (combo === "b") {
      const pb = usePaintBrush.getState(); if (pb.objectId) { pb.set({ objectId: null }); return true; }
      const sel = useEditor.getState().selectedObjects; const o = scene.objects.find((x) => x.id === sel[0]);
      if (sel.length === 1 && o?.kind === "model" && (o.softBody?.enabled || o.flesh?.enabled)) { pb.set({ objectId: o.id }); return true; }
      return false;
    }
    if (combo === "p") { const ps = usePosing.getState(); if (ps.objectId && ps.bone) { setJointPinned(ps.objectId, ps.bone, !jointPinned(ps, ps.objectId, ps.bone)); return true; } return false; }
    if (combo === "f") { vp.current?.frameObjects(useEditor.getState().selectedObjects); return true; }
    const hasSel = !!usePosing.getState().bone || useEditor.getState().selectedObjects.length > 0;
    // X / Y / Z pick the axis that scroll and the arrow keys rotate around.
    if (hasSel && (combo === "x" || combo === "y" || combo === "z")) { setRotAxis(vp.current, combo); return true; }
    if (combo === "x" || combo === "shift+x") { setSpace((s) => (s === "world" ? "local" : "world")); return true; }
    // [ and ]: jump to the previous / next keyframe of the selected model (or any animated object).
    if (combo === "[" || combo === "]") {
      const st = useEditor.getState(); const sc = editingScene(st); if (!sc) return false;
      const ids = new Set([...(usePosing.getState().objectId ? [usePosing.getState().objectId!] : []), ...st.selectedObjects]);
      const times = new Set<number>(); const visit = (v: unknown) => { if (!v || typeof v !== "object") return; const a = v as { keyframes?: { t: number }[] }; if (Array.isArray(a.keyframes)) a.keyframes.forEach((k) => times.add(k.t)); for (const x of Object.values(v as Record<string, unknown>)) if (x && typeof x === "object") visit(x); };
      for (const o of sc.objects) if (!ids.size || ids.has(o.id)) visit(o);
      const ts = [...times].sort((a, b) => a - b); const now = st.sceneTime;
      const t = combo === "[" ? [...ts].reverse().find((x) => x < now - 1) : ts.find((x) => x > now + 1);
      if (t !== undefined) st.set({ sceneTime: t });
      return true;
    }
    if (combo === "escape" && hasSel) { usePosing.getState().set({ bone: null }); useEditor.setState({ selectedObjects: [] }); return true; }
    // Arrow keys nudge-rotate the selection: 0.5° steps; Shift = 5° and speeds up while held.
    const arrow = /^(shift\+)?arrow(left|right|up|down)$/.exec(combo);
    if (arrow && hasSel) {
      const now = performance.now(); const held = now - lastArrow.current.t < 140 && lastArrow.current.combo === combo; lastArrow.current = { t: now, combo, n: held ? lastArrow.current.n + 1 : 0 };
      const step = arrow[1] ? Math.min(30, 5 * (1 + lastArrow.current.n * 0.12)) : 0.5;
      const dir = arrow[2] === "left" || arrow[2] === "down" ? -1 : 1;
      vp.current?.rotateSelection?.(arrow[2] === "up" || arrow[2] === "down" ? "tilt" : "current", step * dir);
      return true;
    }
    if (combo === "end") { snapSelectionToGround(); return true; }
    if (combo === "s" || combo === "ctrl+k") return true; // no razor in the 3D view
    if (combo === "arrowleft" || combo === "arrowright") {
      const st = useEditor.getState();
      const fd = frameDuration(activeSequence(st).settings.fps);
      const sc = editingScene(st);
      const t = Math.max(0, Math.min(sc?.duration ?? 0, st.sceneTime + (combo === "arrowleft" ? -fd : fd)));
      st.set({ sceneTime: t });
      return true;
    }
    if (combo === " ") { window.dispatchEvent(new CustomEvent("apex:scene-play")); return true; }
    if (combo === "ctrl+d") { duplicateObjects(scene.id, useEditor.getState().selectedObjects); return true; }
    return false;
  }), [scene.id]);

  const cameraFromView = () => {
    const v = vp.current; if (!v) return;
    const tf = v.getEditorCameraTransform();
    const cam = newCamera(`Camera ${scene.objects.filter((o) => o.kind === "camera").length + 1}`, tf.position, tf.rotation, tf.focalLengthMm);
    useEditor.getState().apply("Camera from view", (d) => { const s = d.scenes.find((x) => x.id === scene.id); if (s) { s.objects.push(cam); s.activeCameraId ??= cam.id; } });
    useEditor.getState().set({ selectedObjects: [cam.id] });
  };

  const shotMenu = (e: React.MouseEvent) => {
    const st = useEditor.getState();
    const models = scene.objects.filter((o): o is ModelObject => o.kind === "model");
    const subject = models.find((o) => st.selectedObjects.includes(o.id)) ?? (models.length === 1 ? models[0] : undefined);
    const make = (kind: CameraShotKind) => {
      const v = vp.current;
      if (!v || !subject) return;
      const asset = st.project.media.find((m) => m.id === subject.mediaId);
      const n = scene.objects.filter((o) => o.kind === "camera").length + 1;
      const r = buildCameraShot(kind, subject, asset, (id, bone) => v.getWorldPose(id, bone), scene.unitScale, n);
      if ("error" in r) { st.toast("warning", r.error); return; }
      st.apply(r.camera.name, (d) => { const sc = d.scenes.find((x) => x.id === scene.id); if (sc) { sc.objects.push(...r.objects); sc.activeCameraId ??= r.camera.id; } });
      st.set({ selectedObjects: [r.camera.id], sceneViewCamera: r.camera.id });
    };
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    showContextMenu({ clientX: rect.left, clientY: rect.bottom + 2, preventDefault: () => e.preventDefault(), target: e.currentTarget }, subject
      ? CAMERA_SHOTS.map((s) => ({ label: `${s.label} on ${subject.name}`, onClick: () => make(s.kind) }))
      : [{ label: models.length ? "Select a model to shoot first" : "Add a model to the scene first", disabled: true }]);
  };

  const cams = scene.objects.filter((o) => o.kind === "camera");
  return (
    <div className="panel" style={{ position: "relative" }}>
      <div ref={wrapRef} className="monitor-canvas-wrap" data-viewport="scene"
        onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-apex-media")) e.preventDefault(); }}
        onDrop={(e) => {
          const ids = JSON.parse(e.dataTransfer.getData("application/x-apex-media") || "[]") as string[];
          for (const id of ids) { const a = useEditor.getState().project.media.find((m) => m.id === id); if (a?.kind === "model3d") addModelToScene(a); }
        }}>
        <canvas ref={canvasRef} tabIndex={0} />
        {viewer.fps && fps !== null && <div className="fps-readout" data-testid="fps">{fps} fps</div>}
        <div className="viewport-toolbar">
          {(["translate", "rotate", "scale"] as const).map((m) => (
            <button key={m} className={`icon-btn ${gizmo === m ? "active" : ""}`} title={`${m} (${m === "translate" ? "W" : m === "rotate" ? "E" : "R"})`} onClick={() => setGizmo(m)}>
              <Icon name={m === "translate" ? "move" : m === "rotate" ? "rotate" : "scale"} />
            </button>
          ))}
          <button className="icon-btn" title={`Gizmo space: ${space} (X)`} onClick={() => setSpace(space === "world" ? "local" : "world")} style={{ width: "auto", padding: "0 6px", fontSize: 11 }}>{space === "world" ? "World" : "Local"}</button>
          <button className={`icon-btn ${snapOn ? "active" : ""}`} title="Snap (5 cm / 15° / 0.1)" onClick={() => setSnapOn(!snapOn)}><Icon name="magnet" /></button>
          <span className="vp-sep" />
          <button className="icon-btn" title="Frame selection (F)" onClick={() => vp.current?.frameObjects(selected)}><Icon name="focus" /></button>
          <button className={`icon-btn ${grid ? "active" : ""}`} title="Grid" onClick={() => setGrid(!grid)}><Icon name="grid" /></button>
          <button className="icon-btn" data-testid="snap-ground" title="Snap selection to the ground below (End)" onClick={() => snapSelectionToGround()}><Icon name="ground" /></button>
        </div>
        <div className="viewport-toolbar right">
          <select value={shading} onChange={(e) => setShading(e.target.value as ViewportShading)} title="Shading">
            <option value="solid">Solid</option><option value="material">Material</option><option value="rendered">Rendered</option><option value="wireframe">Wireframe</option>
          </select>
          <span className="vp-sep" />
          <select value={viewCam} onChange={(e) => useEditor.getState().set({ sceneViewCamera: e.target.value })} title="View through">
            <option value="editor">Editor camera</option>
            {cams.map((c) => <option key={c.id} value={c.id}>{c.name}{scene.activeCameraId === c.id ? " (active)" : ""}</option>)}
          </select>
          <button className="icon-btn" title="New camera from current view" onClick={cameraFromView}><Icon name="camera" /></button>
          <button className="icon-btn" data-testid="camera-shots" title="Add a preset camera shot on the selected model (gun-locked, vehicle-mounted, low tracking, close-up)" onClick={shotMenu} style={{ width: "auto", padding: "0 6px", fontSize: 11 }}>Shots ▾</button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- scene transport ---------------- */

function SceneTransport({ scene }: { scene: Scene3D }) {
  const sceneTime = useEditor((s) => s.sceneTime);
  const autoKey = useEditor((s) => s.autoKey);
  const fps = useEditor((s) => activeSequence(s).settings.fps);
  const [playing, setPlaying] = useState(false);
  const raf = useRef(0);

  const toggle = useCallback(() => setPlaying((p) => !p), []);
  useEffect(() => {
    const h = () => toggle();
    window.addEventListener("apex:scene-play", h);
    return () => window.removeEventListener("apex:scene-play", h);
  }, [toggle]);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const tick = (now: number) => {
      const st = useEditor.getState();
      const sc = editingScene(st); if (!sc) return;
      let t = st.sceneTime + secondsToFlicks((now - last) / 1000); last = now;
      if (t >= sc.duration) t = 0;
      st.set({ sceneTime: t });
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [playing]);

  return (
    <div className="transport">
      <button className="btn ghost" onClick={() => useEditor.getState().set({ workspace: "edit" })}><Icon name="chevLeft" /> Back to timeline</button>
      <strong style={{ marginLeft: 8 }}>{scene.name}</strong>
      <span className="spacer" />
      <button className="icon-btn" onClick={() => useEditor.getState().set({ sceneTime: 0 })} title="Start"><Icon name="toStart" /></button>
      <button className="icon-btn" onClick={() => useEditor.getState().set({ sceneTime: Math.max(0, sceneTime - frameDuration(fps)) })} title="Previous frame"><Icon name="stepBack" /></button>
      <button className="icon-btn play" onClick={toggle} title="Play scene (Space)"><Icon name={playing ? "pause" : "play"} /></button>
      <button className="icon-btn" onClick={() => useEditor.getState().set({ sceneTime: Math.min(scene.duration, sceneTime + frameDuration(fps)) })} title="Next frame"><Icon name="stepFwd" /></button>
      <span className="timecode" style={{ marginLeft: 6 }}>{formatTimecode(sceneTime, fps)}</span>
      <span className="muted"> / {flicksToSeconds(scene.duration).toFixed(1)} s</span>
      <span className="spacer" />
      <button className={`btn ${autoKey ? "primary" : ""}`} title="Auto-key: moving objects records keyframes (Shift+K)" onClick={() => run("scene.toggleAutoKey")}>
        <span style={{ width: 8, height: 8, borderRadius: 4, background: autoKey ? "#ff4d5a" : "var(--text-3)", display: "inline-block" }} /> Auto-key
      </button>
    </div>
  );
}

/** Left column of the 3D workspace: the outliner and the map library. */
function SceneSidebar({ scene }: { scene: Scene3D }) {
  type SideTab = "outliner" | "maps" | "assets";
  const [tab, setTab] = useState<SideTab>(() => { const v = localStorage.getItem("sceneSideTab"); return v === "maps" || v === "assets" ? v : "outliner"; });
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ panel: string; tab: string; sub?: string }>).detail;
      if (d.panel !== "scene" || !["outliner", "maps", "assets"].includes(d.tab)) return;
      if (d.tab === "assets" && d.sub) { try { localStorage.setItem("assetsMode", "find"); localStorage.setItem("assetsCategory", d.sub); } catch { /* storage off */ } }
      pick(d.tab as SideTab);
    };
    window.addEventListener("apex:open-tab", on);
    return () => window.removeEventListener("apex:open-tab", on);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (t: SideTab) => { setTab(t); try { localStorage.setItem("sceneSideTab", t); } catch { /* storage off */ } };
  const tabs = (
    <div className="panel-tabs">
      <button className={`panel-tab ${tab === "outliner" ? "active" : ""}`} data-testid="scene-tab-outliner" onClick={() => pick("outliner")}>Outliner</button>
      <button className={`panel-tab ${tab === "maps" ? "active" : ""}`} data-testid="scene-tab-maps" onClick={() => pick("maps")}>Maps</button>
      <button className={`panel-tab ${tab === "assets" ? "active" : ""}`} data-testid="scene-tab-assets" onClick={() => pick("assets")}>Assets</button>
    </div>
  );
  return tab === "maps" ? <MapsPanel tabs={tabs} /> : tab === "assets" ? <AssetsPanel tabs={tabs} /> : <Outliner scene={scene} tabs={tabs} />;
}

export function SceneEditor() {
  const scene = useEditor(editingScene);
  const scenes = useEditor((s) => s.project.scenes);
  useEffect(() => {
    if (!scene && scenes.length) useEditor.getState().set({ editingSceneId: scenes[0]!.id });
  }, [scene, scenes]);
  if (!scene) {
    return (
      <div className="panel"><div className="empty-state" style={{ margin: "auto" }}>
        <strong>No 3D scenes yet</strong><br />Create one, then drop STL, OBJ, FBX, glTF or STEP models into it.<br /><br />
        <button className="btn primary" onClick={() => run("scene.new")}><Icon name="cube" /> New 3D scene</button>
      </div></div>
    );
  }
  return (
    <div className="panel">
      <SceneTransport scene={scene} />
      <Split dir="col" initial={260} min={140} persistKey="scene-anim" second>
        <Split dir="row" initial={230} min={160} persistKey="scene-outliner">
          <SceneSidebar scene={scene} />
          <Viewport scene={scene} />
        </Split>
        <AnimationEditor scene={scene} />
      </Split>
    </div>
  );
}
