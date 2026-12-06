/**
 * Decoders for compressed glTF content, shipped with the app (no CDN):
 * KTX2/Basis textures, Draco and meshopt geometry. Optimised exports (Sketchfab,
 * gltf-transform, Ready Player Me, the three.js examples) use these.
 */
import * as THREE from "three";
import type { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import basisJs from "three/examples/jsm/libs/basis/basis_transcoder.js?url";
import basisWasm from "three/examples/jsm/libs/basis/basis_transcoder.wasm?url";
import dracoJs from "three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url";
import dracoWasm from "three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url";

let ktx2: Promise<import("three/examples/jsm/loaders/KTX2Loader.js").KTX2Loader> | null = null;
let draco: Promise<import("three/examples/jsm/loaders/DRACOLoader.js").DRACOLoader> | null = null;

function ktx2Loader() {
  return (ktx2 ??= (async () => {
    const { KTX2Loader } = await import("three/examples/jsm/loaders/KTX2Loader.js");
    // The transcoder files are fetched by name from the transcoder path: point them at the bundled copies.
    const manager = new THREE.LoadingManager();
    manager.setURLModifier((u) => (u.endsWith("basis_transcoder.js") ? basisJs : u.endsWith("basis_transcoder.wasm") ? basisWasm : u));
    const l = new KTX2Loader(manager).setTranscoderPath("apex-basis/");
    // Decode to plain RGBA: works on every renderer here (WebGL, WebGPU compositor, path tracer)
    // and keeps full quality. No GPU-compressed formats.
    l.detectSupport({ extensions: { has: () => false, get: () => null } } as unknown as THREE.WebGLRenderer);
    return l;
  })());
}

function dracoLoader() {
  return (draco ??= (async () => {
    const { DRACOLoader } = await import("three/examples/jsm/loaders/DRACOLoader.js");
    const l = new DRACOLoader();
    (l as unknown as { setDecoderPath(p: { js: string; wasm: string }): void }).setDecoderPath({ js: dracoJs, wasm: dracoWasm });
    l.setDecoderConfig({ type: "wasm" });
    return l;
  })());
}

/** Give a GLTFLoader everything it needs for compressed files. Cheap: decoders load on first use. */
export async function withGltfDecoders(loader: GLTFLoader, data: ArrayBuffer | string): Promise<void> {
  const head = gltfJson(data);
  const { MeshoptDecoder } = await import("three/examples/jsm/libs/meshopt_decoder.module.js");
  loader.setMeshoptDecoder(MeshoptDecoder);
  if (head.includes("KHR_texture_basisu")) {
    // The Basis transcoder needs runtime code generation; where the page's Content-Security-Policy
    // forbids it (the packaged app), skip it: files with PNG/JPEG fallbacks load those, others
    // fail with a clear message (see model-loader).
    if (evalAllowed()) loader.setKTX2Loader(await ktx2Loader());
    else if (/"extensionsRequired"\s*:\s*\[[^\]]*KHR_texture_basisu/.test(head)) throw new Error(KTX2_UNSUPPORTED);
  }
  if (head.includes("KHR_draco_mesh_compression")) loader.setDRACOLoader(await dracoLoader());
}

/** The glTF JSON: the whole text for .gltf, the JSON chunk for .glb. */
function gltfJson(data: ArrayBuffer | string): string {
  if (typeof data === "string") return data;
  const v = new DataView(data);
  if (data.byteLength >= 20 && v.getUint32(0, true) === 0x46546c67 /* glTF */ && v.getUint32(16, true) === 0x4e4f534a /* JSON */) {
    const len = Math.min(v.getUint32(12, true), data.byteLength - 20);
    return new TextDecoder().decode(new Uint8Array(data, 20, len));
  }
  return new TextDecoder().decode(new Uint8Array(data, 0, Math.min(data.byteLength, 1 << 20)));
}

export const KTX2_UNSUPPORTED = "This model's textures are KTX2/Basis-compressed, which the app can't decode yet. Re-export it with PNG or JPEG textures (in Blender: File → Export → glTF, Images: Automatic).";

/** False when a Content-Security-Policy meta tag without 'unsafe-eval' governs the page. */
function evalAllowed(): boolean {
  if (typeof document === "undefined") return true;
  const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
  const csp = meta?.getAttribute("content");
  if (!csp) return true;
  const script = /script-src([^;]*)/.exec(csp)?.[1] ?? /default-src([^;]*)/.exec(csp)?.[1] ?? "";
  return /'unsafe-eval'/.test(script);
}
