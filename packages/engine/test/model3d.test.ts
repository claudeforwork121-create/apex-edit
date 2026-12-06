import { describe, expect, it } from "vitest";
import { modelInfo, parseModel } from "../src/scene/model-loader";

// Node lacks ProgressEvent (three's FileLoader uses it for data: URIs).
const g = globalThis as { ProgressEvent?: unknown };
if (!g.ProgressEvent) g.ProgressEvent = class extends Event { loaded: number; total: number; lengthComputable: boolean; constructor(t: string, i: { loaded?: number; total?: number; lengthComputable?: boolean } = {}) { super(t); this.loaded = i.loaded ?? 0; this.total = i.total ?? 0; this.lengthComputable = !!i.lengthComputable; } };

const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

describe("Model3DInfo extraction", () => {
  it("STL (ascii tetrahedron)", async () => {
    const f = (a: string, b: string, c: string) => `facet normal 0 0 0\nouter loop\nvertex ${a}\nvertex ${b}\nvertex ${c}\nendloop\nendfacet\n`;
    const stl = `solid t\n${f("0 0 0", "10 0 0", "0 10 0")}${f("0 0 0", "0 10 0", "0 0 10")}${f("0 0 0", "0 0 10", "10 0 0")}${f("10 0 0", "0 10 0", "0 0 10")}endsolid t\n`;
    const info = modelInfo("stl", await parseModel("stl", enc(stl)));
    expect(info).toMatchObject({ format: "stl", meshCount: 1, triangleCount: 4, materialCount: 1, hasSkeleton: false, animations: [] });
    expect(info.bounds).toEqual({ min: [0, 0, 0], max: [10, 10, 10] });
  });

  it("OBJ (two named objects, quads triangulated)", async () => {
    const obj = `o A\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\no B\nv 0 0 2\nv 1 0 2\nv 0 1 2\nf 5 6 7\n`;
    const info = modelInfo("obj", await parseModel("obj", enc(obj)));
    expect(info.meshCount).toBe(2);
    expect(info.triangleCount).toBe(3);
    expect(info.bounds).toEqual({ min: [0, 0, 0], max: [1, 1, 2] });
    expect(info.parts.map((p) => p.name).sort()).toEqual(["A", "B"]);
  });

  it("glTF (embedded buffer, node animation)", async () => {
    const pos = new Float32Array([0, 0, 0, 2, 0, 0, 0, 3, 0]);
    const times = new Float32Array([0, 1.5]);
    const vals = new Float32Array([0, 0, 0, 0, 0, 5]);
    const buf = new Uint8Array(pos.byteLength + times.byteLength + vals.byteLength);
    buf.set(new Uint8Array(pos.buffer), 0); buf.set(new Uint8Array(times.buffer), 36); buf.set(new Uint8Array(vals.buffer), 44);
    const b64 = Buffer.from(buf).toString("base64");
    const gltf = {
      asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }],
      nodes: [{ name: "Tri", mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
      materials: [{ name: "M" }],
      buffers: [{ byteLength: buf.byteLength, uri: `data:application/octet-stream;base64,${b64}` }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 8 }, { buffer: 0, byteOffset: 44, byteLength: 24 }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [2, 3, 0] },
        { bufferView: 1, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1.5] },
        { bufferView: 2, componentType: 5126, count: 2, type: "VEC3" },
      ],
      animations: [{ name: "Move", channels: [{ sampler: 0, target: { node: 0, path: "translation" } }], samplers: [{ input: 1, output: 2 }] }],
    };
    const info = modelInfo("gltf", await parseModel("gltf", enc(JSON.stringify(gltf))));
    expect(info).toMatchObject({ meshCount: 1, triangleCount: 1, materialCount: 1 });
    expect(info.bounds).toEqual({ min: [0, 0, 0], max: [2, 3, 0] });
    expect(info.animations).toEqual([{ name: "Move", duration: 1.5 * 705_600_000 }]);
  });
});
