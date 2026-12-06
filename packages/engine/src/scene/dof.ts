/**
 * Physically based depth of field for scene cameras.
 *
 * The circle of confusion comes from the thin-lens model on a full-frame
 * (36x24 mm) sensor: c = f² / (N (s - f)) · |1 - s/d|, with focal length f,
 * f-number N, focus distance s and pixel depth d, all in metres (scene units
 * times Scene3D.unitScale). The blur is a scatter-as-gather on the linear HDR
 * image (golden-angle spiral, Gustafsson 2018), so bright highlights bloom
 * into round bokeh and sharp foreground edges don't bleed into an
 * out-of-focus background.
 *
 * Passes: depth → signed CoC (pixels) → 16 px tile max → 3x3 dilate → gather.
 * Each pixel's spiral only reaches as far as the largest blur nearby, with a
 * fixed sample budget, so in-focus areas cost almost nothing and the worst
 * case stays bounded on any GPU.
 */
import * as THREE from "three";
import { Pass, FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";

export interface DofInfo {
  /** Focus distance in scene units. */
  focus: number;
  fStop: number;
  focalMm: number;
  /** Metres per scene unit. */
  unitScale: number;
}

/** Sensor height of a full-frame camera, metres. */
const SENSOR_H = 0.024;

/**
 * Circle-of-confusion radius as a fraction of the frame height for a point at
 * depth `d` (scene units). Signed: negative in front of the focus plane.
 */
export function cocRadius(dof: DofInfo, d: number): number {
  const f = Math.max(1, dof.focalMm) / 1000;
  const s = Math.max(f * 1.001, dof.focus * dof.unitScale);
  const dm = Math.max(1e-6, d * dof.unitScale);
  const scale = (f * f) / (Math.max(0.5, dof.fStop) * (s - f));
  return (0.5 * scale * (1 - s / dm)) / SENSOR_H;
}

const vertexShader = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/** Signed CoC radius in pixels (negative in front of the focus plane). */
const cocShader = /* glsl */ `
#include <packing>
uniform sampler2D tDepth;
uniform float nearClip;
uniform float farClip;
uniform bool ortho;
uniform float unitScale;
uniform float focusM;
uniform float cocScale;
uniform float heightPx;
uniform float maxRadius;
varying vec2 vUv;
void main() {
  float z = unpackRGBAToDepth(texture2D(tDepth, vUv));
  float viewZ = ortho ? orthographicDepthToViewZ(z, nearClip, farClip) : perspectiveDepthToViewZ(z, nearClip, farClip);
  float d = max(1e-6, -viewZ * unitScale);
  gl_FragColor = vec4(clamp(cocScale * (1.0 - focusM / d) * heightPx, -maxRadius, maxRadius), 0.0, 0.0, 1.0);
}`;

/** Max |CoC| over a TILE x TILE block. */
const tileShader = /* glsl */ `
uniform sampler2D tCoc;
uniform vec2 srcTexel;
varying vec2 vUv;
void main() {
  vec2 origin = vUv - 0.5 * float(TILE) * srcTexel;
  float m = 0.0;
  for (int y = 0; y < TILE; y++) for (int x = 0; x < TILE; x++)
    m = max(m, abs(texture2D(tCoc, origin + (vec2(float(x), float(y)) + 0.5) * srcTexel).r));
  gl_FragColor = vec4(m, 0.0, 0.0, 1.0);
}`;

/** 3x3 max, so a pixel sees blur spilling in from neighbouring tiles. */
const dilateShader = /* glsl */ `
uniform sampler2D tTile;
uniform vec2 tileTexel;
varying vec2 vUv;
void main() {
  float m = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++)
    m = max(m, texture2D(tTile, vUv + vec2(float(x), float(y)) * tileTexel).r);
  gl_FragColor = vec4(m, 0.0, 0.0, 1.0);
}`;

const gatherShader = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tCoc;
uniform sampler2D tTileMax;
uniform vec2 texel;
uniform float budget;
varying vec2 vUv;
void main() {
  const float GOLDEN = 2.39996323;
  vec4 centre = texture2D(tColor, vUv);
  float reach = texture2D(tTileMax, vUv).r;
  if (reach < 0.5) { gl_FragColor = centre; return; }
  float cCoc = texture2D(tCoc, vUv).r;
  float cSize = abs(cCoc);
  // Spiral step so the samples out to "reach" stay within the budget.
  float radStep = max(0.5, reach * reach / (2.0 * budget));
  vec4 acc = centre;
  float tot = 1.0;
  float radius = radStep;
  float ang = 0.0;
  for (int i = 0; i < 2048; i++) {
    if (radius >= reach) break;
    vec2 tc = vUv + vec2(cos(ang), sin(ang)) * texel * radius;
    vec4 sc = texture2D(tColor, tc);
    float sCoc = texture2D(tCoc, tc).r;
    float sSize = abs(sCoc);
    // A sharper sample behind this pixel can't spill onto it (no halo around blurry foregrounds).
    if (sCoc > cCoc) sSize = clamp(sSize, 0.0, cSize * 2.0);
    float m = smoothstep(radius - 0.5, radius + 0.5, sSize);
    acc += mix(acc / tot, sc, m);
    tot += 1.0;
    radius += radStep / radius;
    ang += GOLDEN;
  }
  gl_FragColor = acc / tot;
}`;

const TILE = 16;

/** Composer pass: depth pre-pass, CoC, tile max, then the gather blur. */
export class PhysicalDofPass extends Pass {
  scene: THREE.Scene;
  camera: THREE.Camera;
  dof: DofInfo = { focus: 5, fStop: 2.8, focalMm: 35, unitScale: 1 };
  /** Samples per pixel at most (in blurry areas): more is smoother, slower. */
  samples = 128;
  private readonly depthTarget: THREE.WebGLRenderTarget;
  private readonly cocTarget: THREE.WebGLRenderTarget;
  private readonly tileTarget: THREE.WebGLRenderTarget;
  private readonly dilateTarget: THREE.WebGLRenderTarget;
  private readonly depthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, blending: THREE.NoBlending });
  private readonly cocMat: THREE.ShaderMaterial;
  private readonly tileMat: THREE.ShaderMaterial;
  private readonly dilateMat: THREE.ShaderMaterial;
  private readonly gatherMat: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();
  private height = 1;

  constructor(scene: THREE.Scene, camera: THREE.Camera, width: number, height: number) {
    super();
    this.scene = scene;
    this.camera = camera;
    const nearest = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter } as const;
    const float = { ...nearest, type: THREE.HalfFloatType, format: THREE.RedFormat, depthBuffer: false } as const;
    this.depthTarget = new THREE.WebGLRenderTarget(1, 1, nearest);
    this.cocTarget = new THREE.WebGLRenderTarget(1, 1, float);
    this.tileTarget = new THREE.WebGLRenderTarget(1, 1, float);
    this.dilateTarget = new THREE.WebGLRenderTarget(1, 1, float);
    const mat = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>, defines: Record<string, number> = {}) =>
      new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, defines, depthTest: false, depthWrite: false, blending: THREE.NoBlending });
    this.cocMat = mat(cocShader, {
      tDepth: { value: this.depthTarget.texture }, nearClip: { value: 0.1 }, farClip: { value: 1000 }, ortho: { value: false },
      unitScale: { value: 1 }, focusM: { value: 5 }, cocScale: { value: 0 }, heightPx: { value: 1 }, maxRadius: { value: 1 },
    });
    this.tileMat = mat(tileShader, { tCoc: { value: this.cocTarget.texture }, srcTexel: { value: new THREE.Vector2() } }, { TILE });
    this.dilateMat = mat(dilateShader, { tTile: { value: this.tileTarget.texture }, tileTexel: { value: new THREE.Vector2() } });
    this.gatherMat = mat(gatherShader, {
      tColor: { value: null }, tCoc: { value: this.cocTarget.texture }, tTileMax: { value: this.dilateTarget.texture },
      texel: { value: new THREE.Vector2() }, budget: { value: 128 },
    });
    this.setSize(width, height);
  }

  override setSize(width: number, height: number): void {
    const tw = Math.max(1, Math.ceil(width / TILE)), th = Math.max(1, Math.ceil(height / TILE));
    this.depthTarget.setSize(width, height);
    this.cocTarget.setSize(width, height);
    this.tileTarget.setSize(tw, th);
    this.dilateTarget.setSize(tw, th);
    (this.tileMat.uniforms.srcTexel!.value as THREE.Vector2).set(1 / width, 1 / height);
    (this.dilateMat.uniforms.tileTexel!.value as THREE.Vector2).set(1 / tw, 1 / th);
    (this.gatherMat.uniforms.texel!.value as THREE.Vector2).set(1 / width, 1 / height);
    this.cocMat.uniforms.heightPx!.value = height;
    this.height = height;
  }

  private draw(renderer: THREE.WebGLRenderer, material: THREE.Material, target: THREE.WebGLRenderTarget | null): void {
    renderer.setRenderTarget(target);
    this.quad.material = material;
    this.quad.render(renderer);
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    // Depth pre-pass (skinned meshes are handled by the override material).
    const prevOverride = this.scene.overrideMaterial, prevBg = this.scene.background;
    const prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
    this.scene.overrideMaterial = this.depthMaterial;
    this.scene.background = null;
    renderer.setClearColor(0xffffff, 1);
    renderer.setRenderTarget(this.depthTarget);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    this.scene.overrideMaterial = prevOverride;
    this.scene.background = prevBg;
    renderer.setClearColor(prevClear, prevAlpha);

    const cam = this.camera as THREE.PerspectiveCamera & THREE.OrthographicCamera;
    const d = this.dof;
    const f = Math.max(1, d.focalMm) / 1000;
    const s = Math.max(f * 1.001, d.focus * d.unitScale);
    const u = this.cocMat.uniforms;
    u.nearClip!.value = cam.near; u.farClip!.value = cam.far;
    u.ortho!.value = !!cam.isOrthographicCamera;
    u.unitScale!.value = d.unitScale;
    u.focusM!.value = s;
    u.cocScale!.value = (0.5 * (f * f)) / (Math.max(0.5, d.fStop) * (s - f)) / SENSOR_H;
    // Cap the blur radius at 3% of the frame height.
    u.maxRadius!.value = Math.max(1, 0.03 * this.height);
    this.draw(renderer, this.cocMat, this.cocTarget);
    this.draw(renderer, this.tileMat, this.tileTarget);
    this.draw(renderer, this.dilateMat, this.dilateTarget);
    this.gatherMat.uniforms.tColor!.value = readBuffer.texture;
    this.gatherMat.uniforms.budget!.value = Math.max(16, this.samples);
    this.draw(renderer, this.gatherMat, this.renderToScreen ? null : writeBuffer);
  }

  override dispose(): void {
    for (const t of [this.depthTarget, this.cocTarget, this.tileTarget, this.dilateTarget]) t.dispose();
    for (const m of [this.depthMaterial, this.cocMat, this.tileMat, this.dilateMat, this.gatherMat]) m.dispose();
    this.quad.dispose();
  }
}
