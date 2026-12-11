/**
 * The engine's 3D subsystem: model cache, scene3d clip rendering for the
 * compositor, scene thumbnails, model posters and the interactive viewport.
 */
import { fitShadowsToView } from "./shadow-fit";
import * as THREE from "three";
import type { EngineEvents, Flicks, Id, MediaAsset, Project, Scene3D, Scene3DClip } from "@apex/contract";
import { getBridge, mediaUrl } from "../bridge/client";
import { applyTextureSets } from "./texture-sets";

const TEXTURED_FORMATS = new Set(["fbx", "obj", "dae", "gltf", "glb", "3ds", "usdz"]); // USD (.usd/.usda/.usdc) maps to "usdz"
import { modelFormatFromPath } from "../core/formats";
import type { SceneModule } from "../engine/real-engine";
import type { SceneProvider } from "../engine/timeline-resolver";
import type { MediaManager } from "../media/media-manager";
import { TRANSFER_SRGB } from "../render/plan";
import type { Resolved } from "../render/plan-builder";
import { modelInfo, parseModel, type LoadedModel } from "./model-loader";
import { applyRenderSettings, fitCamera, prepareCamera, SceneGraph, type ModelSource } from "./scene-graph";
import { SceneViewportImpl } from "./viewport";
import { sampleModelMotion } from "./rig-motion";
import { PhysicsBakery } from "./physics/bake";
import { applyHdri, HdriCache, needsPost, PostChain } from "./post";
import { loadPathTracer, pathTracerReady, PathTraceRenderer } from "./pathtrace";

type Emit = <K extends keyof EngineEvents>(event: K, ...args: Parameters<EngineEvents[K]>) => void;

const dirOf = (p: string) => p.replace(/[\\/][^\\/]*$/, "");
const joinPath = (dir: string, rel: string) => {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  const parts = `${dir}${sep}${decodeURIComponent(rel)}`.split(/[\\/]/);
  const out: string[] = [];
  for (const p of parts) { if (p === "..") out.pop(); else if (p !== ".") out.push(p); }
  return out.join(sep);
};

export async function loadModelFile(path: string): Promise<LoadedModel> {
  const format = modelFormatFromPath(path);
  if (!format) throw new Error(`Unsupported 3D format: ${path}`);
  const r = await fetch(mediaUrl(path));
  if (!r.ok) throw new Error(`Can't read ${path} (HTTP ${r.status})`);
  const data = await r.arrayBuffer();
  const dir = dirOf(path);
  const model = await parseModel(format, data, (rel) => mediaUrl(joinPath(dir, rel)));
  // Loose PBR maps named after materials (common for downloaded FBX/OBJ).
  const bridge = getBridge();
  if (bridge && TEXTURED_FORMATS.has(format)) {
    try {
      const files = await bridge.invoke("apex-engine:find-textures", path);
      if (files.length) await applyTextureSets(model.root, files, mediaUrl);
    } catch { /* textures are optional */ }
  }
  return model;
}

export class ModelCache implements ModelSource {
  private loaded = new Map<Id, LoadedModel | null>();
  private loading = new Map<Id, Promise<LoadedModel | null>>();
  private warned = new Set<Id>();
  constructor(private readonly media: MediaManager, private readonly project: () => Project | null, private readonly emit: Emit) {}

  asset(id: Id): MediaAsset | undefined { return this.media.asset(id) ?? this.project()?.media.find((m) => m.id === id); }
  get(id: Id): LoadedModel | null { return this.loaded.get(id) ?? null; }
  isSettled(id: Id): boolean { return this.loaded.has(id); }

  request(asset: MediaAsset): Promise<LoadedModel | null> {
    const hit = this.loaded.get(asset.id);
    if (hit !== undefined) return Promise.resolve(hit);
    let p = this.loading.get(asset.id);
    if (!p) {
      p = loadModelFile(asset.path).catch((e: unknown) => {
        if (!this.warned.has(asset.id)) {
          this.warned.add(asset.id);
          this.emit("warning", { code: "model-load-failed", message: `Can't load 3D model ${asset.name}: ${e instanceof Error ? e.message : String(e)}`, mediaId: asset.id });
        }
        return null;
      }).then((m) => { this.loaded.set(asset.id, m); this.loading.delete(asset.id); return m; });
      this.loading.set(asset.id, p);
    }
    return p;
  }
}

/** Offscreen Three.js renderer shared by clip frames, thumbnails and posters. */
class OffscreenRender {
  private renderer: THREE.WebGLRenderer | null = null;
  private canvas: OffscreenCanvas | null = null;
  private post: PostChain | null = null;

  get(): THREE.WebGLRenderer {
    if (!this.renderer) {
      this.canvas = new OffscreenCanvas(16, 16);
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas as unknown as HTMLCanvasElement, antialias: true, alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    }
    return this.renderer;
  }

  render(scene: THREE.Scene, cam: THREE.Camera, w: number, h: number, setup?: (r: THREE.WebGLRenderer) => void, settings?: { scene: Scene3D; t: Flicks; final?: boolean }): ImageBitmap {
    const r = this.get();
    r.setPixelRatio(1);
    r.setSize(w, h, false);
    r.setClearColor(0x000000, 0);
    setup?.(r);
    prepareCamera(cam, w, h);
    if (r.shadowMap.enabled) fitShadowsToView(scene, cam);
    if (settings && needsPost(settings.scene, cam)) {
      this.post ??= new PostChain(r);
      this.post.run(scene, cam, settings.scene, settings.t, w, h, settings.final);
    } else r.render(scene, cam);
    return this.canvas!.transferToImageBitmap();
  }

  /** Path-traced frame (export only). */
  pathTrace(scene: THREE.Scene, cam: THREE.Camera, w: number, h: number, data: Scene3D, t: Flicks): ImageBitmap {
    const r = this.get();
    r.setPixelRatio(1);
    r.setSize(w, h, false);
    r.setClearColor(0x000000, 0);
    applyRenderSettings(r, data, t);
    prepareCamera(cam, w, h);
    this.tracer ??= new PathTraceRenderer(r);
    const pt = data.render.pathTraced!;
    this.tracer.render(scene, cam, data, { samples: Math.max(1, Math.min(4096, Math.round(pt.samples))), bounces: pt.bounces });
    return this.canvas!.transferToImageBitmap();
  }

  private tracer: PathTraceRenderer | null = null;

  dispose(): void { this.tracer?.dispose(); this.post?.dispose(); this.renderer?.dispose(); this.renderer = null; }
}

/** Averages sub-frames in float so many motion-blur samples don't band. */
class FloatAccumulator {
  private sum: Float32Array;
  private n = 0;
  private readonly g: OffscreenCanvasRenderingContext2D;
  constructor(private readonly w: number, private readonly h: number) {
    this.sum = new Float32Array(w * h * 4);
    this.g = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true })!;
  }
  add(bmp: ImageBitmap): void {
    this.g.clearRect(0, 0, this.w, this.h);
    this.g.drawImage(bmp, 0, 0);
    const d = this.g.getImageData(0, 0, this.w, this.h).data;
    // Accumulate premultiplied so transparent sub-frames don't darken edges.
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3]! / 255;
      this.sum[i]! += d[i]! * a; this.sum[i + 1]! += d[i + 1]! * a; this.sum[i + 2]! += d[i + 2]! * a; this.sum[i + 3]! += a;
    }
    this.n++;
  }
  result(): ImageBitmap {
    const out = new ImageData(this.w, this.h), d = out.data, n = Math.max(1, this.n);
    for (let i = 0; i < d.length; i += 4) {
      const a = this.sum[i + 3]!;
      if (a <= 1e-6) continue;
      d[i] = Math.round(this.sum[i]! / a); d[i + 1] = Math.round(this.sum[i + 1]! / a); d[i + 2] = Math.round(this.sum[i + 2]! / a);
      d[i + 3] = Math.round((a / n) * 255);
    }
    const c = new OffscreenCanvas(this.w, this.h);
    c.getContext("2d")!.putImageData(out, 0, 0);
    return c.transferToImageBitmap();
  }
}

const MAX_SHUTTER_SAMPLES = 64;
const SHUTTER_PX_PER_SAMPLE = 1.25;

/**
 * Largest on-screen path length (pixels) of anything in the scene across the given
 * times: model bounding-box corners and every bone, seen through the camera as it is
 * at each time (so camera moves count too). Leaves the graph at the last time.
 */
function screenMotion(g: SceneGraph, scene: Scene3D, camId: Id | undefined, times: Flicks[], w: number, h: number): number {
  const tracks: (THREE.Vector2 | null)[][] = [];
  const box = new THREE.Box3(), v = new THREE.Vector3();
  times.forEach((ts, ti) => {
    g.update(ts);
    const cam = g.cameraOf(camId) ?? g.frameAuto(w / h);
    prepareCamera(cam, w, h);
    cam.updateMatrixWorld(true);
    let k = 0;
    const add = (p: THREE.Vector3) => {
      v.copy(p).project(cam);
      (tracks[k] ??= [])[ti] = v.z > -1 && v.z < 1 ? new THREE.Vector2((v.x + 1) * w / 2, (1 - v.y) * h / 2) : null;
      k++;
    };
    for (const o of scene.objects) {
      if (o.kind !== "model") continue;
      const root = g.modelRootOf(o.id);
      if (!root) continue;
      box.setFromObject(root);
      if (!box.isEmpty()) for (let c = 0; c < 8; c++) add(new THREE.Vector3(c & 1 ? box.max.x : box.min.x, c & 2 ? box.max.y : box.min.y, c & 4 ? box.max.z : box.min.z));
      root.traverse((b) => { if ((b as THREE.Bone).isBone) add(new THREE.Vector3().setFromMatrixPosition(b.matrixWorld)); });
    }
  });
  let max = 0;
  for (const tr of tracks) {
    let len = 0;
    for (let i = 1; i < times.length; i++) { const a = tr[i - 1], b = tr[i]; if (a && b) len += a.distanceTo(b); }
    max = Math.max(max, len);
  }
  return Number.isFinite(max) ? max : 0;
}

class ClipFrames implements SceneProvider {
  private graphs = new Map<Id, SceneGraph>();
  private last = new Map<string, { key: string; bmp: ImageBitmap; version: number }>();
  private version = 0;
  onLoaded: (() => void) | null = null;

  constructor(private readonly models: ModelCache, private readonly offscreen: OffscreenRender, private readonly project: () => Project | null, readonly hdri: HdriCache, readonly physics: PhysicsBakery) {}

  private hdriPaths(scene: Scene3D): string[] {
    const out: string[] = [];
    if (scene.environment.background.type === "hdri") out.push(scene.environment.background.path);
    if (scene.environment.lightingHdri) out.push(scene.environment.lightingHdri.path);
    return out;
  }

  graph(sceneId: Id): { g: SceneGraph; scene: Scene3D } | null {
    const scene = this.project()?.scenes.find((s) => s.id === sceneId);
    if (!scene) return null;
    let g = this.graphs.get(sceneId);
    if (!g) { g = new SceneGraph(this.models, () => this.onLoaded?.(), this.physics); this.graphs.set(sceneId, g); }
    g.sync(scene);
    return { g, scene };
  }

  modelIds(scene: Scene3D): Id[] { return scene.objects.flatMap((o) => (o.kind === "model" ? [o.mediaId] : [])); }

  isReady(clip: Scene3DClip): boolean {
    const scene = this.project()?.scenes.find((s) => s.id === clip.sceneId);
    return !scene || (this.modelIds(scene).every((id) => this.models.isSettled(id) || !this.models.asset(id))
      && this.hdriPaths(scene).every((p) => this.hdri.get(p) !== undefined)
      && this.physics.status(scene) !== "baking");
  }

  async ready(clip: Scene3DClip): Promise<void> {
    const scene = this.project()?.scenes.find((s) => s.id === clip.sceneId);
    if (!scene) return;
    for (const p of this.hdriPaths(scene)) this.hdri.get(p);
    if (scene.render.pathTraced?.enabled) await loadPathTracer();
    await Promise.all([...this.modelIds(scene).map((id) => { const a = this.models.asset(id); return a ? this.models.request(a) : null; }), this.hdri.whenIdle()]);
    await this.physics.whenReady(scene);
  }

  frame(clip: Scene3DClip, local: Flicks, width: number, height: number, final: boolean, opts?: { frameDuration: Flicks; temporalSamples: number }): Resolved {
    const r = this.graph(clip.sceneId);
    if (!r) return null;
    const t = clip.sceneIn + local;
    const w = Math.max(1, Math.round(width)), h = Math.max(1, Math.round(height));
    const key = `${t}|${w}|${h}|${clip.cameraId ?? ""}|${final ? opts?.temporalSamples ?? 1 : 0}|${r.scene === r.g.source ? this.sceneVersion(r.scene) : ""}|${this.physics.revision(clip.sceneId)}`;
    const prev = this.last.get(clip.id);
    if (prev && prev.key === key) return this.layer(clip, prev.bmp, prev.version);
    r.g.update(t);
    const envReady = applyHdri(r.g.scene, r.scene, this.hdri);
    if ((r.g.pending > 0 || r.g.screens.busy || !envReady) && (final || !prev)) return "pending";
    const camId = clip.cameraId ?? r.scene.activeCameraId;
    const cam = r.g.cameraOf(camId) ?? r.g.frameAuto(w / h);
    const camData = r.scene.objects.find((o) => o.id === camId);
    const mb = camData?.kind === "camera" && camData.motionBlur.enabled;
    let samples = final && opts && opts.frameDuration > 0 ? Math.max(opts.temporalSamples, mb ? 8 : 1) : 1;
    if (samples > 1) {
      // Enough sub-frames that the smear has no visible steps: ~1 px of screen motion per sub-frame.
      const shutterFrac = mb && camData?.kind === "camera" ? Math.max(1, camData.motionBlur.shutterAngle) / 360 : 0.5;
      const half = (shutterFrac * opts!.frameDuration) / 2;
      const px = screenMotion(r.g, r.scene, camId, [Math.round(t - half), t, Math.round(t + half)], w, h);
      samples = Math.max(samples, Math.min(MAX_SHUTTER_SAMPLES, Math.ceil(px / SHUTTER_PX_PER_SAMPLE)));
    }
    const pt = final && r.scene.render.pathTraced?.enabled && pathTracerReady();
    let bmp: ImageBitmap;
    if (pt) {
      // Path tracing: split the sample budget across shutter sub-frames for motion blur.
      const subs = samples > 1 ? Math.min(samples, 32) : 1;
      const shutter = (mb && camData?.kind === "camera" ? Math.max(1, camData.motionBlur.shutterAngle) / 360 : 0.5) * (opts?.frameDuration ?? 0);
      const per = { ...r.scene, render: { ...r.scene.render, pathTraced: { ...r.scene.render.pathTraced!, samples: Math.max(1, Math.ceil(r.scene.render.pathTraced!.samples / subs)) } } };
      const acc = new FloatAccumulator(w, h);
      for (let i = 0; i < subs; i++) {
        const ts = subs > 1 ? Math.round(t - shutter / 2 + (shutter * (i + 0.5)) / subs) : t;
        r.g.update(ts);
        applyHdri(r.g.scene, r.scene, this.hdri);
        const c = r.g.cameraOf(camId) ?? r.g.frameAuto(w / h);
        const sub = this.offscreen.pathTrace(r.g.scene, c, w, h, per, ts);
        if (subs === 1) { bmp = sub; break; }
        acc.add(sub); sub.close();
      }
      bmp ??= acc.result();
    } else if (samples > 1) {
      // Motion blur: average sub-frames across the shutter interval.
      const shutter = (mb && camData?.kind === "camera" ? Math.max(1, camData.motionBlur.shutterAngle) / 360 : 0.5) * opts!.frameDuration;
      const acc = new FloatAccumulator(w, h);
      for (let i = 0; i < samples; i++) {
        const ts = Math.round(t - shutter / 2 + (shutter * (i + 0.5)) / samples);
        r.g.update(ts);
        applyHdri(r.g.scene, r.scene, this.hdri);
        const c = r.g.cameraOf(camId) ?? r.g.frameAuto(w / h);
        const sub = this.offscreen.render(r.g.scene, c, w, h, (rr) => applyRenderSettings(rr, r.scene, ts), { scene: r.scene, t: ts, final });
        acc.add(sub);
        sub.close();
      }
      bmp = acc.result();
    } else {
      bmp = this.offscreen.render(r.g.scene, cam, w, h, (rr) => applyRenderSettings(rr, r.scene, t), { scene: r.scene, t, final });
    }
    prev?.bmp.close();
    const version = ++this.version;
    this.last.set(clip.id, { key: r.g.pending > 0 || r.g.screens.busy ? "" : key, bmp, version });
    return this.layer(clip, bmp, version);
  }

  private versions = new WeakMap<Scene3D, number>();
  private vSeq = 0;
  private sceneVersion(s: Scene3D): number {
    let v = this.versions.get(s);
    if (v === undefined) { v = ++this.vSeq; this.versions.set(s, v); }
    return v;
  }

  private layer(clip: Scene3DClip, bmp: ImageBitmap, version: number): Resolved {
    return { kind: "bitmap", image: bmp, width: bmp.width, height: bmp.height, transfer: TRANSFER_SRGB, gamut: "rec709", key: `scene|${clip.id}`, version };
  }

  dispose(): void {
    for (const g of this.graphs.values()) g.dispose();
    for (const l of this.last.values()) l.bmp.close();
    this.graphs.clear(); this.last.clear();
  }
}

export async function createSceneModule(ctx: { media: MediaManager; emit: Emit; project: () => Project | null }): Promise<SceneModule> {
  if (typeof OffscreenCanvas === "undefined") throw new Error("OffscreenCanvas is required for 3D");
  const probe = new OffscreenCanvas(1, 1).getContext("webgl2");
  if (!probe) throw new Error("WebGL2 is required for 3D");
  const models = new ModelCache(ctx.media, ctx.project, ctx.emit);
  const offscreen = new OffscreenRender();
  const hdri = new HdriCache();
  hdri.onError = (path, msg) => ctx.emit("warning", { code: "hdri-load-failed", message: `Can't load the HDRI ${path}: ${msg}` });
  const viewports = new Set<SceneViewportImpl>();
  let onChange: (() => void) | null = null;
  let project: Project | null = null;
  const jobIds = new Map<Id, string>();
  const physics = new PhysicsBakery({
    async makeGraph(scene) {
      const g = new SceneGraph(models, () => undefined);
      await Promise.all(scene.objects.flatMap((o) => (o.kind === "model" ? [o.mediaId] : [])).map((id) => { const a = models.asset(id); return a ? models.request(a) : null; }));
      g.sync(scene);
      g.update(0);
      return g;
    },
    onBaked() {
      onChange?.();
      const p = project ?? ctx.project();
      if (p) for (const v of viewports) v.projectChanged(p);
    },
    progress(sceneId, label, p, state, error) {
      let id = jobIds.get(sceneId);
      if (!id || state === "running" && p === 0) {
        // A new bake supersedes one still in flight: close the old job so it doesn't linger as "running".
        if (id) ctx.emit("job", { id, kind: "physics", label, progress: 0, state: "cancelled" });
        id = `physics_${sceneId}_${Date.now().toString(36)}`;
        jobIds.set(sceneId, id);
      }
      ctx.emit("job", { id, kind: "physics", label, progress: Math.max(0, Math.min(1, p)), state, ...(error ? { error } : {}) });
      if (state !== "running") jobIds.delete(sceneId);
    },
    warn(message) { ctx.emit("warning", { code: "physics", message }); },
  });
  const frames = new ClipFrames(models, offscreen, ctx.project, hdri, physics);

  return {
    provider: frames,
    setOnChange(cb: () => void) { onChange = cb; frames.onLoaded = cb; hdri.onLoaded = () => { cb(); for (const v of viewports) v.projectChanged(project ?? ctx.project()!); }; },
    setProject(p: Project) {
      project = p;
      for (const v of viewports) v.projectChanged(p);
    },
    async createViewport(canvas: HTMLCanvasElement, sceneId: Id) {
      const v = new SceneViewportImpl(canvas, sceneId, models, () => project ?? ctx.project(), hdri, physics);
      viewports.add(v);
      v.onDispose = () => viewports.delete(v);
      return v;
    },
    async renderThumbnail(sceneId: Id, t: Flicks, width: number, height: number) {
      const r = frames.graph(sceneId);
      if (!r) throw new Error("Scene not found");
      await Promise.all(frames.modelIds(r.scene).map((id) => { const a = models.asset(id); return a ? models.request(a) : null; }));
      await frames.ready({ sceneId } as Scene3DClip);
      r.g.update(t);
      applyHdri(r.g.scene, r.scene, hdri);
      const cam = r.g.cameraOf(r.scene.activeCameraId) ?? r.g.frameAuto(width / height);
      return offscreen.render(r.g.scene, cam, Math.max(1, Math.round(width)), Math.max(1, Math.round(height)), (rr) => applyRenderSettings(rr, r.scene, t), { scene: r.scene, t });
    },
    async modelPoster(asset: MediaAsset, width: number, height: number, opts?: { framing?: "object" | "map" }) {
      const m = await models.request(asset);
      if (!m) throw new Error("Model failed to load");
      if (opts?.framing === "map") return mapPoster(offscreen, m.root, width, height);
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x24272e);
      scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 1.4));
      const key = new THREE.DirectionalLight(0xffffff, 1.6);
      key.position.set(3, 5, 4);
      scene.add(key);
      const inst = m.root.clone();
      scene.add(inst);
      const cam = new THREE.PerspectiveCamera(35, width / height, 0.01, 1000);
      fitCamera(cam, new THREE.Box3().setFromObject(inst));
      return offscreen.render(scene, cam, Math.max(1, Math.round(width)), Math.max(1, Math.round(height)), (r) => { r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1; r.shadowMap.enabled = false; });
    },
    async modelMotion(asset: MediaAsset, opts?: { clipName?: string; fps?: number }) {
      const m = await models.request(asset);
      return m ? sampleModelMotion(m, opts) : null;
    },
    async inspectModel(path: string) {
      const format = modelFormatFromPath(path);
      if (!format) throw new Error("Unsupported 3D format");
      return modelInfo(format, await loadModelFile(path));
    },
    dispose() {
      for (const v of [...viewports]) v.dispose();
      frames.dispose();
      offscreen.dispose();
    },
  };
}

/**
 * Map poster: a three-quarter aerial view of the middle of the map (about 40% of its width
 * across), with a low sun, shadows and a little haze, so a big map reads as a place rather
 * than a speck.
 */
function mapPoster(offscreen: OffscreenRender, root: THREE.Object3D, width: number, height: number): ImageBitmap {
  const scene = new THREE.Scene();
  const inst = root.clone();
  scene.add(inst);
  inst.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(inst);
  const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
  const span = Math.max(size.x, size.z, 1);
  // Interest point: the centre of the densest geometry (mesh centres weighted by triangle count) near the middle.
  const focus = new THREE.Vector3(), tmp = new THREE.Vector3();
  let wsum = 0;
  inst.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const g = mesh.geometry; if (!g.boundingBox) g.computeBoundingBox();
    const b = g.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
    const bs = b.getSize(tmp);
    if (Math.max(bs.x, bs.z) > span * 0.6) return; // terrain and sky domes don't pick the focus
    const tris = (g.index ? g.index.count : g.attributes.position!.count) / 3;
    focus.addScaledVector(b.getCenter(tmp), tris); wsum += tris;
  });
  if (wsum) focus.divideScalar(wsum); else focus.copy(centre);
  focus.lerp(centre, 0.3);
  focus.y = box.min.y + Math.min(size.y * 0.15, 3);
  const view = Math.min(span * 0.4, Math.max(25, span * 0.25)); // metres across the frame
  const cam = new THREE.PerspectiveCamera(40, width / height, 0.1, span * 6 + 100);
  const dist = (view / 2) / Math.tan((cam.fov * Math.PI) / 360) * 1.1;
  const dir = new THREE.Vector3(0.62, 0.55, 0.78).normalize();
  cam.position.copy(focus).addScaledVector(dir, dist);
  cam.lookAt(focus);
  cam.updateMatrixWorld();
  scene.background = new THREE.Color(0xb9c4cf);
  scene.fog = new THREE.Fog(0xb9c4cf, dist * 1.2, dist * 4 + span * 0.5);
  scene.add(new THREE.HemisphereLight(0xdfe8f2, 0x5a5348, 1.1));
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
  sun.position.copy(focus).add(new THREE.Vector3(-0.5, 0.75, 0.35).multiplyScalar(span));
  sun.target.position.copy(focus);
  sun.castShadow = true;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);
  inst.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.isMesh) { mesh.castShadow = true; mesh.receiveShadow = true; } });
  return offscreen.render(scene, cam, Math.max(1, Math.round(width)), Math.max(1, Math.round(height)), (r: THREE.WebGLRenderer) => {
    r.toneMapping = THREE.AgXToneMapping; r.toneMappingExposure = 1.1; r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
  });
}
