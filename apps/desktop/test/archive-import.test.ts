import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import fsp from "node:fs/promises";
import { zipSync, strToU8 } from "fflate";
import { pickArchiveImports } from "../src/renderer/model/archive-import";
import { extractArchive, safeEntryPath } from "../src/main/archive";

const exts = { video: ["mp4"], audio: ["wav"], image: ["png", "jpg", "jpeg"], model3d: ["fbx", "glb", "gltf", "obj"] };

describe("zip import", () => {
  it("picks one model per name in the best format and skips its textures", () => {
    const files = ["/x/source/Man.fbx", "/x/source/Man.obj", "/x/textures/Man_Texture.jpeg", "/x/scene.gltf", "/x/scene.bin"];
    expect(pickArchiveImports(files, exts)).toEqual(["/x/scene.gltf", "/x/source/Man.fbx"]);
  });
  it("imports media when there are no models", () => {
    expect(pickArchiveImports(["/x/a.mp4", "/x/readme.txt", "/x/b.wav", "/x/c.png"], exts)).toEqual(["/x/a.mp4", "/x/b.wav", "/x/c.png"]);
  });
  it("rejects entries that escape the folder and Mac junk", () => {
    expect(safeEntryPath("../evil.txt")).toBeNull();
    expect(safeEntryPath("/abs/../../x")).toBeNull();
    expect(safeEntryPath("C:/Windows/x")).toBeNull();
    expect(safeEntryPath("__MACOSX/._a.fbx")).toBeNull();
    expect(safeEntryPath("source/")).toBeNull();
    expect(safeEntryPath("source/Man.fbx")).toBe(path.join("source", "Man.fbx"));
  });
  it("unpacks Sketchfab-style zips, including a zip inside, and reuses the cache", async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "apex-zip-"));
    const inner = zipSync({ "Man.fbx": strToU8("fbx") });
    const zip = path.join(tmp, "man.zip");
    await fsp.writeFile(zip, zipSync({ "source/Man.zip": inner, "textures/Man_Texture.jpeg": strToU8("jpg"), "../escape.txt": strToU8("no") }));
    const cache = path.join(tmp, "cache");
    const a = await extractArchive(zip, cache);
    const rel = a.files.map((f) => path.relative(a.dir, f).split(path.sep).join("/")).sort();
    expect(rel).toEqual(["source/Man.fbx", "textures/Man_Texture.jpeg"]);
    await expect(fsp.access(path.join(tmp, "escape.txt"))).rejects.toThrow();
    const b = await extractArchive(zip, cache);
    expect(b.dir).toBe(a.dir);
    expect(b.files.sort()).toEqual(a.files.sort());
    await fsp.rm(tmp, { recursive: true, force: true });
  });
});
