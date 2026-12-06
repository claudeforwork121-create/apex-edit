/**
 * Path-traced frames for export (three-gpu-pathtracer, WebGL). Physically based
 * global illumination, soft shadows, reflections and real thin-lens depth of
 * field. Used only for final renders: it takes seconds per frame, not ms.
 */
import * as THREE from "three";
import type { Scene3D } from "@apex/contract";
import type { DofInfo } from "./dof";

type PT = typeof import("three-gpu-pathtracer");
let mod: PT | null = null;
let loading: Promise<PT> | null = null;

/** Load the path tracer module (call before the first sync render). */
export function loadPathTracer(): Promise<PT> {
  if (mod) return Promise.resolve(mod);
  loading ??= import("three-gpu-pathtracer").then((m) => (mod = m));
  return loading;
}
export const pathTracerReady = (): boolean => mod !== null;

export interface PathTraceSettings { samples: number; bounces: number }

export class PathTraceRenderer {
  private tracer: InstanceType<PT["WebGLPathTracer"]> | null = null;
  private camera: InstanceType<PT["PhysicalCamera"]> | null = null;

  constructor(private readonly renderer: THREE.WebGLRenderer) {}

  /**
   * Render `scene` through `cam` into the renderer's canvas with `samples`
   * full-frame samples. Lights the scene with the ambient colour as a sky/ground
   * gradient when no HDRI is set (ambient and hemisphere lights don't exist in
   * a path tracer).
   */
  render(scene: THREE.Scene, cam: THREE.Camera, data: Scene3D, s: PathTraceSettings): void {
    if (!mod) throw new Error("Path tracer not loaded");
    const r = this.renderer;
    if (!this.tracer) {
      this.tracer = new mod.WebGLPathTracer(r);
      this.tracer.renderDelay = 0;
      this.tracer.fadeDuration = 0;
      this.tracer.minSamples = 0;
      this.tracer.dynamicLowRes = false;
      this.tracer.rasterizeScene = false;
      this.tracer.tiles.set(1, 1);
      this.camera = new mod.PhysicalCamera();
    }
    const t = this.tracer, pc = this.camera!;
    t.bounces = Math.max(1, Math.min(16, Math.round(s.bounces)));
    t.filterGlossyFactor = 0.5;
    // Physical camera mirroring the scene camera, with real aperture depth of field.
    const src = cam as THREE.PerspectiveCamera;
    cam.updateMatrixWorld(true);
    pc.position.setFromMatrixPosition(cam.matrixWorld);
    pc.quaternion.setFromRotationMatrix(cam.matrixWorld);
    pc.fov = src.fov ?? 40; pc.aspect = src.aspect ?? 16 / 9; pc.near = src.near; pc.far = src.far;
    pc.updateProjectionMatrix(); pc.updateMatrixWorld(true);
    const dof = cam.userData.dof as DofInfo | null | undefined;
    if (dof) {
      // The tracer treats world units as metres; scale the aperture by unitScale.
      pc.focusDistance = dof.focus;
      pc.bokehSize = Math.max(0, dof.focalMm / Math.max(0.5, dof.fStop) / Math.max(1e-6, dof.unitScale));
      pc.apertureBlades = 7;
    } else pc.bokehSize = 0;
    // Ambient → gradient environment when there's no HDRI lighting.
    const prevEnv = scene.environment;
    let grad: THREE.Texture | null = null;
    if (!scene.environment) {
      const a = scene.children.find((c) => (c as THREE.AmbientLight).isAmbientLight) as THREE.AmbientLight | undefined;
      const hemi = scene.getObjectsByProperty("isHemisphereLight", true) as THREE.HemisphereLight[];
      const g = new mod.GradientEquirectTexture();
      const amb = a ? a.color.clone().multiplyScalar(a.intensity) : new THREE.Color(0, 0, 0);
      const sky = amb.clone(), ground = amb.clone().multiplyScalar(0.5);
      for (const h of hemi) { if (!h.visible) continue; sky.add(h.color.clone().multiplyScalar(h.intensity)); ground.add(h.groundColor.clone().multiplyScalar(h.intensity)); }
      g.topColor.copy(sky); g.bottomColor.copy(ground); g.exponent = 2; g.update();
      scene.environment = g; grad = g;
    }
    // Large-model chunks: trace the full-detail level only (the simpler LOD levels are copies).
    const lodVis: [THREE.Object3D, boolean][] = [];
    scene.traverse((o) => { if (o.userData.lodLevel !== undefined) { lodVis.push([o, o.visible]); o.visible = o.userData.lodLevel === 0; } });
    t.setScene(scene, pc);
    for (const [o, v] of lodVis) o.visible = v;
    t.reset();
    let guard = 0;
    // Offline: compile synchronously on first draw instead of waiting for
    // the async compile the interactive viewer uses (we can't yield mid-frame).
    const inner = (t as unknown as { _pathTracer: { _compilePromise: unknown } })._pathTracer;
    while (t.samples < s.samples && guard++ < s.samples * 4 + 16) { inner._compilePromise = null; t.renderSample(); }
    (globalThis as { __ptdbg?: unknown }).__ptdbg = { samples: t.samples };
    scene.environment = prevEnv;
    grad?.dispose();
  }

  dispose(): void { this.tracer?.dispose(); this.tracer = null; }
}
