import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { BUILTIN_PROPS } from "../src/renderer/model/builtin-props";

describe("built-in props", () => {
  it("every prop builds, has unique id, real-world size, and sits on the ground", () => {
    // Canvas textures (the flag) need a DOM; stub a tiny canvas.
    (globalThis as any).document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: () => () => undefined, set: () => true }) }) };
    const ids = new Set<string>();
    for (const p of BUILTIN_PROPS) {
      expect(ids.has(p.id), p.id).toBe(false); ids.add(p.id);
      const g = p.build(); g.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(g); const size = box.getSize(new THREE.Vector3());
      expect(size.length(), p.id).toBeGreaterThan(0.005); expect(size.length(), p.id).toBeLessThan(25);
      expect(Math.abs(box.min.y), `${p.id} min y ${box.min.y}`).toBeLessThan(0.02);
    }
    expect(BUILTIN_PROPS.length).toBeGreaterThanOrEqual(60);
  });
});
