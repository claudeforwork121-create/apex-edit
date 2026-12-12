/**
 * Help → Report a 3D problem: a plain-text report of this computer's WebGL limits and the
 * selected model's meshes, for bugs that only show on some machines (a model that imports but
 * draws nothing on an Intel Mac, say). The model is read again with the same three.js loaders the
 * app uses; nothing is changed and nothing is sent anywhere.
 */
import * as THREE from "three";
import type { MediaAsset } from "@apex/contract";
import { recentLog } from "./error-log";

export interface GlInfo {
  api: string; vendor: string; renderer: string; unmaskedVendor: string | null; unmaskedRenderer: string | null;
  maxTextureSize: number; maxVertexUniformVectors: number; maxVertexTextureUnits: number;
  floatTextures: string; colorBufferFloat: boolean; floatLinear: boolean;
}

export function glInfo(): GlInfo | { error: string } {
  const c = document.createElement("canvas");
  const gl2 = c.getContext("webgl2");
  const gl = (gl2 ?? c.getContext("webgl")) as WebGLRenderingContext | null;
  if (!gl) return { error: "WebGL isn't available in this window." };
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  const info: GlInfo = {
    api: gl2 ? "WebGL 2" : "WebGL 1",
    vendor: String(gl.getParameter(gl.VENDOR)), renderer: String(gl.getParameter(gl.RENDERER)),
    unmaskedVendor: dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) : null,
    unmaskedRenderer: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : null,
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    maxVertexUniformVectors: gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS) as number,
    maxVertexTextureUnits: gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) as number,
    floatTextures: gl2 ? "yes (WebGL 2)" : gl.getExtension("OES_texture_float") ? "yes (OES_texture_float)" : "no",
    colorBufferFloat: !!gl.getExtension("EXT_color_buffer_float"),
    floatLinear: !!gl.getExtension("OES_texture_float_linear"),
  };
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return info;
}

export interface MeshInfo {
  name: string; vertices: number; skinned: boolean; bones: number; material: string; textures: string[];
  visible: boolean; frustumCulled: boolean; sphere: { centre: [number, number, number]; radius: number } | null;
}

function texSize(t: THREE.Texture | null | undefined): string | null {
  if (!t) return null;
  const img = t.image as { width?: number; height?: number } | undefined;
  return `${(t as { name?: string }).name || "texture"} ${img?.width ?? "?"}×${img?.height ?? "?"}`;
}

export function describeMeshes(root: THREE.Object3D): MeshInfo[] {
  root.updateMatrixWorld(true);
  const out: MeshInfo[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh && !(o as THREE.Points).isPoints) return;
    const g = m.geometry as THREE.BufferGeometry;
    const mats = (Array.isArray(m.material) ? m.material : [m.material]) as THREE.Material[];
    const textures = new Set<string>();
    for (const mat of mats) for (const k of ["map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap", "aoMap", "alphaMap"]) {
      const s = texSize((mat as unknown as Record<string, THREE.Texture | null>)[k]); if (s) textures.add(`${k}: ${s}`);
    }
    if (!g.boundingSphere) g.computeBoundingSphere();
    const s = g.boundingSphere ? g.boundingSphere.clone().applyMatrix4(m.matrixWorld) : null;
    const sk = m as THREE.SkinnedMesh;
    out.push({
      name: m.name || "(unnamed)", vertices: g.attributes.position?.count ?? 0, skinned: !!sk.isSkinnedMesh, bones: sk.skeleton?.bones.length ?? 0,
      material: [...new Set(mats.map((x) => `${x.type}${x.transparent ? " transparent" : ""}${x.visible === false ? " hidden" : ""}`))].join(", "),
      textures: [...textures], visible: m.visible, frustumCulled: m.frustumCulled,
      sphere: s && Number.isFinite(s.radius) ? { centre: s.center.toArray().map((v) => +v.toFixed(3)) as [number, number, number], radius: +s.radius.toFixed(3) } : null,
    });
  });
  return out;
}

/** Load a model file the way the app does (glTF/GLB/FBX/OBJ), without textures failing the load. */
export async function loadForReport(url: string, ext: string): Promise<THREE.Object3D> {
  const e = ext.toLowerCase();
  if (e === "glb" || e === "gltf" || e === "vrm") {
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    return (await new GLTFLoader().loadAsync(url)).scene;
  }
  if (e === "fbx") { const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js"); return new FBXLoader().loadAsync(url); }
  if (e === "obj") { const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js"); return new OBJLoader().loadAsync(url); }
  throw new Error(`The report can list meshes for glTF, GLB, FBX and OBJ models; this one is .${e}.`);
}

export function formatReport(o: { app: string; platform: string; gl: GlInfo | { error: string }; asset: MediaAsset | null; meshes: MeshInfo[] | { error: string } | null; log: { at: number; message: string; level: string }[] }): string {
  const L: string[] = ["Apex Edit 3D problem report", `App: ${o.app}`, `Platform: ${o.platform}`, `Time: ${new Date().toISOString()}`, "", "WebGL"];
  if ("error" in o.gl) L.push(`  ${o.gl.error}`);
  else {
    const g = o.gl;
    L.push(`  API: ${g.api}`, `  Vendor / renderer: ${g.vendor} / ${g.renderer}`, `  Unmasked: ${g.unmaskedVendor ?? "not available"} / ${g.unmaskedRenderer ?? "not available"}`,
      `  Max texture size: ${g.maxTextureSize}`, `  Max vertex uniform vectors: ${g.maxVertexUniformVectors}`, `  Max vertex texture units: ${g.maxVertexTextureUnits}`,
      `  Float textures: ${g.floatTextures}; render to float: ${g.colorBufferFloat ? "yes" : "no"}; float filtering: ${g.floatLinear ? "yes" : "no"}`);
  }
  L.push("", "Selected model");
  if (!o.asset) L.push("  (none selected)");
  else {
    const m = o.asset.model;
    L.push(`  ${o.asset.name} (${o.asset.path.split(/[\\/]/).pop()})`, `  Format ${m?.format ?? "?"}, ${m?.meshCount ?? "?"} meshes, ${m?.triangleCount ?? "?"} triangles, ${m?.bones?.length ?? 0} bones, ${m?.materialCount ?? "?"} materials`);
    if (m?.bounds) L.push(`  Bounds ${JSON.stringify(m.bounds.min)} to ${JSON.stringify(m.bounds.max)}`);
    if (!o.meshes) L.push("  Meshes: not read");
    else if ("error" in o.meshes) L.push(`  Meshes: couldn't read (${o.meshes.error})`);
    else for (const x of o.meshes) {
      L.push(`  - ${x.name}: ${x.vertices} vertices, ${x.skinned ? `skinned (${x.bones} bones)` : "not skinned"}, ${x.material}, visible ${x.visible ? "yes" : "no"}, frustum-culled ${x.frustumCulled ? "yes" : "no"}, bounding sphere ${x.sphere ? `${JSON.stringify(x.sphere.centre)} r ${x.sphere.radius}` : "none"}`);
      L.push(`      textures: ${x.textures.length ? x.textures.join("; ") : "none"}`);
    }
  }
  L.push("", `Recent warnings and errors (${o.log.length})`);
  if (!o.log.length) L.push("  none");
  for (const e of o.log) L.push(`  [${new Date(e.at).toISOString().slice(11, 19)}] ${e.level}: ${e.message}`);
  return L.join("\n");
}

export { recentLog };
