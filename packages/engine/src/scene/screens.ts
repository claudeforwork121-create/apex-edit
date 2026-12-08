/**
 * Screen content: a picture or video clip shown on a model's screen faces (built-in TV, monitor,
 * phone and billboard props name theirs "Screen"; any model works by naming the faces to use).
 *
 * Videos are seeked to the exact frame for each scene time (not free-running), so the viewport,
 * scrubbing and final renders all agree; while a seek is in flight the scene reports itself busy and
 * the exporter waits for the frame.
 */
import * as THREE from "three";
import { flicksToSeconds, type Flicks, type MediaAsset, type ScreenContent } from "@apex/contract";
import { mediaUrl } from "../bridge/client";

export interface Media { tex: THREE.Texture | null; video?: HTMLVideoElement; w: number; h: number; ready: boolean; error?: string; seeking?: number }

const VIDEO = /\.(mp4|m4v|mov|webm|mkv|ogv)$/i;

export class ScreenMedia {
  private media = new Map<string, Media>();
  constructor(private readonly onChange: () => void) {}

  /** Texture for a media asset, loading it on first use (null while loading or on error). */
  get(asset: MediaAsset): Media {
    let m = this.media.get(asset.id);
    if (m) return m;
    const url = mediaUrl(asset.path);
    m = { tex: null, w: 16, h: 9, ready: false };
    this.media.set(asset.id, m);
    const mm = m;
    if (asset.kind === "video" || VIDEO.test(asset.path)) {
      const v = document.createElement("video");
      v.crossOrigin = "anonymous"; v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = url;
      mm.video = v;
      v.addEventListener("loadeddata", () => {
        mm.w = v.videoWidth || 16; mm.h = v.videoHeight || 9;
        const t = new THREE.VideoTexture(v); t.colorSpace = THREE.SRGBColorSpace; mm.tex = t; mm.ready = true; this.onChange();
      }, { once: true });
      v.addEventListener("seeked", () => { mm.seeking = undefined; if (mm.tex) mm.tex.needsUpdate = true; this.onChange(); });
      v.addEventListener("error", () => { mm.error = "Couldn't play this clip"; mm.ready = true; this.onChange(); }, { once: true });
      v.load();
    } else {
      new THREE.TextureLoader().loadAsync(url).then((t) => {
        t.colorSpace = THREE.SRGBColorSpace; mm.tex = t;
        const img = t.image as { width?: number; height?: number } | undefined; mm.w = img?.width || 16; mm.h = img?.height || 9;
        mm.ready = true; this.onChange();
      }).catch(() => { mm.error = "Couldn't load this image"; mm.ready = true; this.onChange(); });
    }
    return m;
  }

  /** True while a picture is loading or a video frame is being fetched. */
  get busy(): boolean { for (const m of this.media.values()) if (!m.ready || m.seeking !== undefined) return true; return false; }

  /** Seek a video to the clip time for scene time t. */
  sync(m: Media, sc: ScreenContent, t: Flicks): void {
    const v = m.video; if (!v || !m.ready || m.error) return;
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
    let s = (sc.offset ?? 0) + (flicksToSeconds(t) - flicksToSeconds(sc.start ?? 0)) * (sc.speed ?? 1);
    if (dur) s = (sc.loop ?? true) ? ((s % dur) + dur) % dur : Math.min(Math.max(0, s), Math.max(0, dur - 0.001));
    else s = Math.max(0, s);
    if (Math.abs(v.currentTime - s) > 1 / 120 && m.seeking !== s) { m.seeking = s; v.currentTime = s; }
  }

  dispose(): void {
    for (const m of this.media.values()) { m.tex?.dispose(); if (m.video) { m.video.removeAttribute("src"); m.video.load(); } }
    this.media.clear();
  }
}

/** Faces a screen uses: meshes whose own name or (original) material name contains the target text. */
export function screenMeshes(root: THREE.Object3D, target = "screen"): THREE.Mesh[] {
  const want = (target || "screen").toLowerCase();
  const out: THREE.Mesh[] = [];
  root.traverse((c) => {
    const m = c as THREE.Mesh; if (!m.isMesh || m.userData.apexPaintOverlay) return;
    const cur = m.material === m.userData.apexScreenMat ? (m.userData.apexScreenOriginal as THREE.Material | THREE.Material[]) : m.material;
    const mats = Array.isArray(cur) ? cur : [cur];
    const names = [m.name, ...mats.map((x) => ((x?.userData.apexOriginal as THREE.Material | undefined)?.name ?? x?.name ?? ""))];
    if (names.some((n) => n && n.toLowerCase().includes(want))) out.push(m);
  });
  return out;
}

/** Take screen content off every face of a model (e.g. when the target text changes). */
export function clearScreens(root: THREE.Object3D): void {
  root.traverse((c) => {
    const m = c as THREE.Mesh; const sm = m.userData?.apexScreenMat as THREE.MeshStandardMaterial | undefined; if (!sm) return;
    if (m.material === sm) m.material = m.userData.apexScreenOriginal as THREE.Material;
    sm.dispose(); delete m.userData.apexScreenMat; delete m.userData.apexScreenOriginal;
  });
}

/** Show screen content on a model's screen faces (or take it off). Returns the faces used. */
export function applyScreen(root: THREE.Object3D, sc: ScreenContent | undefined, media: Media | null): number {
  const on = !!sc?.mediaId && !!media?.tex;
  const meshes = on ? screenMeshes(root, sc!.target) : [];
  // Faces no longer targeted go back to how they were.
  root.traverse((c) => { const m = c as THREE.Mesh; if (m.userData?.apexScreenMat && !meshes.includes(m)) { if (m.material === m.userData.apexScreenMat) m.material = m.userData.apexScreenOriginal as THREE.Material; (m.userData.apexScreenMat as THREE.Material).dispose(); delete m.userData.apexScreenMat; delete m.userData.apexScreenOriginal; } });
  if (!on) return 0;
  const tex = media!.tex!;
  for (const m of meshes) {
    let mat = m.userData.apexScreenMat as THREE.MeshStandardMaterial | undefined;
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.25, metalness: 0, emissive: 0xffffff });
      mat.name = "Screen (picture)";
      m.userData.apexScreenMat = mat;
    }
    if (m.material !== mat) { m.userData.apexScreenOriginal = m.material; m.material = mat; }
    if (mat.emissiveMap !== tex) { mat.emissiveMap = tex; mat.needsUpdate = true; }
    mat.emissiveIntensity = Math.max(0, sc!.brightness ?? 1);
    fitTexture(tex, m, media!.w / media!.h, sc!.fit ?? "cover");
  }
  return meshes.length;
}

/** Crop (cover) or squash (stretch) the picture to the face's shape. */
function fitTexture(tex: THREE.Texture, m: THREE.Mesh, aspect: number, fit: "cover" | "stretch"): void {
  tex.repeat.set(1, 1); tex.offset.set(0, 0);
  if (fit === "stretch") return;
  const g = m.geometry; g.computeBoundingBox();
  const s = g.boundingBox!.getSize(new THREE.Vector3()).toArray().sort((a, b) => b - a);
  const face = s[1]! > 1e-9 ? s[0]! / s[1]! : 1;
  // Assume the face's long side runs along U when it's wider than tall (planes, boxes): compare with UV extent.
  const uv = g.getAttribute("uv"); let du = 1, dv = 1;
  if (uv) { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let i = 0; i < uv.count; i++) { a = Math.min(a, uv.getX(i)); b = Math.max(b, uv.getX(i)); c = Math.min(c, uv.getY(i)); d = Math.max(d, uv.getY(i)); } du = Math.max(1e-6, b - a); dv = Math.max(1e-6, d - c); }
  const pos = g.getAttribute("position"); let faceAspect = face;
  if (uv && pos) {
    // Measure the face along its U and V directions from the first triangle's UV gradient.
    const box = g.boundingBox!; const size = box.getSize(new THREE.Vector3());
    const dims = [size.x, size.y, size.z]; const ax = dims.map((v, i) => [v, i] as const).sort((p, q) => q[0] - p[0]);
    const uAlong = Math.abs(corr(pos, uv, ax[0]![1], 0)) >= Math.abs(corr(pos, uv, ax[0]![1], 1));
    faceAspect = uAlong ? ax[0]![0] / Math.max(1e-9, ax[1]![0]) : ax[1]![0] / Math.max(1e-9, ax[0]![0]);
    faceAspect *= dv / du;
  }
  if (aspect > faceAspect) { const r = faceAspect / aspect; tex.repeat.x = r; tex.offset.x = (1 - r) / 2; }
  else { const r = aspect / faceAspect; tex.repeat.y = r; tex.offset.y = (1 - r) / 2; }
}
function corr(pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, uv: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, axis: number, uvc: 0 | 1): number {
  const n = Math.min(pos.count, 400); let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { const x = pos.getComponent(i, axis), y = uvc ? uv.getY(i) : uv.getX(i); sx += x; sy += y; sxy += x * y; sxx += x * x; }
  return sxy / n - (sx / n) * (sy / n);
}
