/** File-extension tables and format helpers shared by main and renderer. */
import type { MediaKind, Model3DFormat } from "@apex/contract";

export const IMPORT_EXTENSIONS: Record<MediaKind, string[]> = {
  video: ["mp4", "mov", "mkv", "webm", "m4v", "avi", "mxf", "mts", "m2ts", "ts", "mpg", "mpeg", "wmv", "flv", "3gp", "ogv"],
  audio: ["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "aiff", "aif", "wma", "ac3", "eac3", "caf"],
  image: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff", "exr", "hdr", "svg", "avif", "tga", "dpx"],
  model3d: ["stl", "obj", "fbx", "gltf", "glb", "ply", "3mf", "dae", "usdz", "usd", "usda", "usdc", "3ds", "step", "stp", "iges", "igs", "vrm", "vox", "amf", "bvh"],
};

export const MODEL3D_FORMATS: Model3DFormat[] = [
  "stl", "obj", "fbx", "gltf", "glb", "ply", "3mf", "dae", "usdz", "3ds", "step", "iges", "vrm", "vox", "amf", "bvh",
];

/** Images the renderer can decode natively with createImageBitmap. */
export const BROWSER_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "avif"];

export const extensionOf = (path: string): string => {
  const base = path.split(/[\\/]/).pop() ?? path;
  const dot = base.lastIndexOf(".");
  return dot < 0 ? "" : base.slice(dot + 1).toLowerCase();
};

export const baseName = (path: string): string => path.split(/[\\/]/).pop() ?? path;

export function kindFromPath(path: string): MediaKind | null {
  const ext = extensionOf(path);
  for (const k of Object.keys(IMPORT_EXTENSIONS) as MediaKind[]) {
    if (IMPORT_EXTENSIONS[k].includes(ext)) return k;
  }
  return null;
}

export function modelFormatFromPath(path: string): Model3DFormat | null {
  const ext = extensionOf(path);
  if (ext === "stp") return "step";
  if (ext === "igs") return "iges";
  if (ext === "usd" || ext === "usda" || ext === "usdc") return "usdz"; // one USD loader reads all four
  return (MODEL3D_FORMATS as string[]).includes(ext) ? (ext as Model3DFormat) : null;
}

/** True for transfer characteristics that need HDR handling. */
export const isHdrTransfer = (transfer: string | undefined): boolean =>
  transfer === "smpte2084" || transfer === "arib-std-b67";
