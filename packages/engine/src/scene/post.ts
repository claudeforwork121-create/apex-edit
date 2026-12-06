/**
 * Scene3D render extras: ambient occlusion (GTAO), bloom, depth of field from
 * the camera's focus distance / f-stop, and HDRI environments.
 */
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { BokehPass } from "three/examples/jsm/postprocessing/BokehPass.js";
import { evaluate, type Flicks, type Scene3D } from "@apex/contract";
import { mediaUrl } from "../bridge/client";

export interface DofInfo { focus: number; fStop: number }

export function needsPost(s: Scene3D, cam: THREE.Camera): boolean {
  return s.render.ambientOcclusion || s.render.bloom.enabled || !!cam.userData.dof;
}

/** One composer per renderer, rebuilt when the size or pass set changes. */
export class PostChain {
  private composer: EffectComposer | null = null;
  private key = "";
  private render: RenderPass | null = null;
  private ao: GTAOPass | null = null;
  private bloom: UnrealBloomPass | null = null;
  private bokeh: BokehPass | null = null;

  constructor(private readonly renderer: THREE.WebGLRenderer) {}

  run(scene: THREE.Scene, cam: THREE.Camera, s: Scene3D, t: Flicks, w: number, h: number): void {
    const dof = cam.userData.dof as DofInfo | null | undefined;
    const key = `${w}x${h}|${s.render.ambientOcclusion}|${s.render.bloom.enabled}|${!!dof}`;
    if (key !== this.key || !this.composer) this.build(scene, cam, s, w, h, !!dof, key);
    const c = this.composer!;
    this.render!.scene = scene; this.render!.camera = cam;
    if (this.ao) { this.ao.scene = scene; this.ao.camera = cam; }
    if (this.bloom) {
      this.bloom.strength = s.render.bloom.strength;
      this.bloom.threshold = s.render.bloom.threshold;
    }
    if (this.bokeh && dof) {
      const u = (this.bokeh as unknown as { uniforms: Record<string, { value: number }> }).uniforms;
      u.focus!.value = dof.focus;
      // Wider apertures (small f-numbers) blur more; tuned for metre-scale scenes.
      u.aperture!.value = 0.0025 / Math.max(0.5, dof.fStop);
      u.maxblur!.value = 0.012;
      (this.bokeh as unknown as { scene: THREE.Scene; camera: THREE.Camera }).scene = scene;
      (this.bokeh as unknown as { scene: THREE.Scene; camera: THREE.Camera }).camera = cam;
    }
    void t;
    c.render();
  }

  private build(scene: THREE.Scene, cam: THREE.Camera, s: Scene3D, w: number, h: number, dof: boolean, key: string): void {
    this.composer?.dispose();
    const c = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: s.render.antialias === "msaa4" ? 4 : 0 }));
    c.setPixelRatio(1);
    c.setSize(w, h);
    this.render = new RenderPass(scene, cam);
    c.addPass(this.render);
    this.ao = null; this.bloom = null; this.bokeh = null;
    if (s.render.ambientOcclusion) { this.ao = new GTAOPass(scene, cam, w, h); c.addPass(this.ao); }
    if (dof) { this.bokeh = new BokehPass(scene, cam, { focus: 5, aperture: 0.0005, maxblur: 0.01 }); c.addPass(this.bokeh); }
    if (s.render.bloom.enabled) { this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), s.render.bloom.strength, 0.4, s.render.bloom.threshold); c.addPass(this.bloom); }
    c.addPass(new OutputPass());
    this.composer = c;
    this.key = key;
  }

  dispose(): void { this.composer?.dispose(); this.composer = null; this.key = ""; }
}

/** Loads equirectangular .hdr / .exr (or LDR images) for backgrounds and lighting. */
export class HdriCache {
  private tex = new Map<string, THREE.Texture | null>();
  private loading = new Map<string, Promise<void>>();
  onLoaded: (() => void) | null = null;
  onError: ((path: string, msg: string) => void) | null = null;

  get(path: string): THREE.Texture | null | undefined {
    if (!this.tex.has(path) && !this.loading.has(path)) this.load(path);
    return this.tex.get(path);
  }

  private load(path: string): void {
    const url = mediaUrl(path);
    const lower = path.toLowerCase();
    const p = (async () => {
      let t: THREE.Texture;
      if (lower.endsWith(".hdr")) {
        const { HDRLoader } = await import("three/examples/jsm/loaders/HDRLoader.js");
        t = await new HDRLoader().loadAsync(url);
      } else if (lower.endsWith(".exr")) {
        const { EXRLoader } = await import("three/examples/jsm/loaders/EXRLoader.js");
        t = await new EXRLoader().loadAsync(url);
      } else {
        t = await new THREE.TextureLoader().loadAsync(url);
        t.colorSpace = THREE.SRGBColorSpace;
      }
      t.mapping = THREE.EquirectangularReflectionMapping;
      this.tex.set(path, t);
    })().catch((e: unknown) => {
      this.tex.set(path, null);
      this.onError?.(path, e instanceof Error ? e.message : String(e));
    }).finally(() => { this.loading.delete(path); this.onLoaded?.(); });
    this.loading.set(path, p);
  }

  get busy(): boolean { return this.loading.size > 0; }
  whenIdle(): Promise<void> { return Promise.all([...this.loading.values()]).then(() => undefined); }
}

const DEG = Math.PI / 180;

/** Apply the scene's HDRI background/lighting; returns false while an image is still loading. */
export function applyHdri(scene: THREE.Scene, s: Scene3D, hdri: HdriCache): boolean {
  let ready = true;
  const bg = s.environment.background;
  if (bg.type === "hdri") {
    const t = hdri.get(bg.path);
    if (t === undefined) ready = false;
    scene.background = t ?? null;
    scene.backgroundBlurriness = Math.max(0, Math.min(1, bg.blur));
    scene.backgroundRotation.set(0, bg.rotation * DEG, 0);
  }
  const light = s.environment.lightingHdri;
  if (light) {
    const t = hdri.get(light.path);
    if (t === undefined) ready = false;
    scene.environment = t ?? null;
    scene.environmentIntensity = light.intensity;
    scene.environmentRotation.set(0, light.rotation * DEG, 0);
  } else if (bg.type === "hdri") {
    scene.environment = (scene.background as THREE.Texture | null) ?? null;
    scene.environmentIntensity = 1;
  } else {
    scene.environment = null;
  }
  void evaluate;
  return ready;
}
