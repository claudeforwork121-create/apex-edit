import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { matchTextureSets } from "../src/scene/texture-sets";
import { findTextures } from "../src/main/index";

// Layout and names from a real downloaded model (Sketchfab-style FBX + loose PBR maps).
const NAMES = ["Legs_Roughness.png", "Chest_Metallic.png", "Arms_Base_color.png", "Helmet_Base_color.png", "Chest_Normal_OpenGL.png",
  "internal_ground_ao_texture.jpeg", "Legs_Metallic.png", "Arms_Normal_OpenGL.png", "Chest_Roughness.png", "Chest_Base_color.png",
  "Helmet_Roughness.png", "Arms_Roughness.png", "Legs_Base_color.png", "Helmet_Metallic.png", "Arms_Metallic.png", "Legs_Normal_OpenGL.png", "Helmet_Normal_OpenGL.png"];

describe("loose PBR texture sets", () => {
  it("finds ../textures next to source/model.fbx and matches maps to materials", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "apex-tex-"));
    fs.mkdirSync(path.join(root, "source")); fs.mkdirSync(path.join(root, "textures"));
    fs.writeFileSync(path.join(root, "source", "Model.fbx"), "");
    for (const n of NAMES) fs.writeFileSync(path.join(root, "textures", n), "");
    const files = await findTextures(path.join(root, "source", "Model.fbx"));
    expect(files.length).toBe(NAMES.length);
    const sets = matchTextureSets(["Legs", "Chest", "Arms", "Helmet"], files);
    expect([...sets.keys()].sort()).toEqual(["Arms", "Chest", "Helmet", "Legs"]);
    for (const s of sets.values()) expect(Object.keys(s).sort()).toEqual(["base", "metal", "normal", "rough"]);
    expect(path.basename(sets.get("Helmet")!.normal!)).toBe("Helmet_Normal_OpenGL.png");
  });
  it("handles common naming variants", () => {
    const s = matchTextureSets(["Body", "BodyTrim"], ["t/BodyTrim_albedo.jpg", "t/Body_diffuse.png", "t/Body_nrm.png", "t/Body_ORM.png", "t/Body_Normal_DirectX.png", "t/Other_basecolor.png"]);
    expect(s.get("Body")).toEqual({ base: "t/Body_diffuse.png", normal: "t/Body_nrm.png", orm: "t/Body_ORM.png" });
    expect(s.get("BodyTrim")).toEqual({ base: "t/BodyTrim_albedo.jpg" });
    expect(matchTextureSets(["M"], ["x/M_Normal_DirectX.png"]).get("M")).toEqual({ normalDX: "x/M_Normal_DirectX.png" });
  });
});
