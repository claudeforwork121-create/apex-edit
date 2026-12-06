import type { SceneViewport } from "@apex/contract";

/** The live 3D viewport, for panels beside it (map library, ground snapping). Null while none is open. */
export const activeViewport: { current: SceneViewport | null } = { current: null };
