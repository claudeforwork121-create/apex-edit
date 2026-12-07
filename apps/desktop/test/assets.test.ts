import { describe, expect, it } from "vitest";
import fixture from "./smoke/sketchfab-fixture.json";
import { ASSET_CATEGORIES, assetFolderName, looksStylized, minFacesFor, creditsText, filterAssets, looksRipped, manifestFor, mergeResults, parseSketchfabModel, type AssetEntry } from "../src/renderer/model/assets";

describe("asset browser", () => {
  it("keeps only downloadable CC0 / CC-BY models that aren't age-restricted or game rips", () => {
    const kept = fixture.results.map((r) => parseSketchfabModel(r)).filter(Boolean);
    expect(kept.map((r) => r!.name)).toEqual(["Test rifle", "Public domain crate", "Low poly rifle", "Plasma blaster"]);
    const rifle = kept[0]!;
    expect(rifle).toMatchObject({ license: "by", author: "Smoke Author", staffPick: true, faces: 21000 });
    // A licence hint from the search query fills in when the result has no licence object.
    expect(parseSketchfabModel({ uid: "u1", name: "Crate", user: { username: "bob" } }, "cc0")?.license).toBe("cc0");
    expect(parseSketchfabModel({ uid: "u1", name: "Crate", user: { username: "bob" } })).toBeNull();
  });

  it("realistic mode drops stylised, sci-fi and too-crude models", () => {
    const real = { minFaces: 8000 };
    const names = fixture.results.map((r) => parseSketchfabModel(r, undefined, real)?.name).filter(Boolean);
    // The CC0 crate has 800 triangles, the low-poly rifle and plasma blaster are filtered by name.
    expect(names).toEqual(["Test rifle"]);
    expect(fixture.results.map((r) => parseSketchfabModel(r)?.name).filter(Boolean)).toContain("Low poly rifle");
    for (const t of ["Low-poly AK", "Stylized tank", "Toy soldier", "Sci-fi rifle", "Lego Humvee", "Voxel M4", "WIP helmet", "Cartoon jeep"]) expect(looksStylized(t), t).toBe(true);
    for (const t of ["M4A1 carbine", "T-72B3 main battle tank", "Ops-Core FAST helmet", "AN/PVS-31", "HMMWV M1151", "Cybernetic"]) expect(looksStylized(t), t).toBe(false);
    expect(minFacesFor(ASSET_CATEGORIES.find((c) => c.id === "tanks")!)).toBe(40000);
    expect(minFacesFor(ASSET_CATEGORIES.find((c) => c.id === "grenades")!)).toBe(2000);
  });

  it("spots game rips but not ordinary military names", () => {
    for (const t of ["M4A1 ripped from Modern Warfare", "AK-74 | Escape from Tarkov", "CS:GO AWP", "Battlefield 4 tank", "Halo assault rifle", "Arma 3 Hunter", "R6 Siege shield"]) expect(looksRipped(t), t).toBe(true);
    for (const t of ["M4A1 carbine", "AK-74M", "M1A2 Abrams tank", "UH-60 Black Hawk", "PVS-14 night vision", "Ammo crate", "Sandbag wall"]) expect(looksRipped(t), t).toBe(false);
  });

  it("merges CC-BY and CC0 pages without duplicates, best first", () => {
    const a = parseSketchfabModel(fixture.results[0])!, b = parseSketchfabModel(fixture.results[4])!;
    expect(mergeResults([[b], [a, b]]).map((r) => r.uid)).toEqual([a.uid, b.uid]);
    expect(mergeResults([[b, a]], "staff")[0]!.uid).toBe(a.uid);
  });

  it("writes manifests, folder names and credits", () => {
    const r = parseSketchfabModel(fixture.results[0])!, c = parseSketchfabModel(fixture.results[4])!;
    const ma = manifestFor(r, "Rifles", new Date("2026-12-06T00:00:00Z")), mc = manifestFor(c, "Crates and ammo boxes");
    expect(ma).toMatchObject({ licenseLabel: "CC Attribution", licenseUrl: "https://creativecommons.org/licenses/by/4.0/", category: "Rifles", downloadedAt: "2026-12-06T00:00:00.000Z" });
    expect(assetFolderName('M4A1 "Block II" / SOPMOD', "abcdef1234567")).toBe("M4A1 Block II SOPMOD (abcdef12)");
    const text = creditsText([mc, ma, ma]);
    expect(text.split("\n")).toEqual([
      "3D models:",
      '"Test rifle" by Smoke Author (https://sketchfab.com/smoke), CC Attribution (https://creativecommons.org/licenses/by/4.0/), https://sketchfab.com/3d-models/test-rifle-aaaa1111bbbb2222',
      "",
      "Public domain (CC0) 3D models:",
      expect.stringContaining('"Public domain crate" by Smoke Author'),
    ]);
    const lib: AssetEntry[] = [{ ...ma, dir: "/a", modelPath: "/a/model.glb", thumbnail: null }, { ...mc, dir: "/b", modelPath: null, thumbnail: null }];
    expect(filterAssets(lib, "rifle", null)).toHaveLength(1);
    expect(filterAssets(lib, "", "Crates and ammo boxes")).toHaveLength(1);
  });

  it("covers weapons, vehicles, aircraft, gear, props and soldiers", () => {
    expect(new Set(ASSET_CATEGORIES.map((c) => c.group))).toEqual(new Set(["Weapons", "Vehicles", "Aircraft", "Gear", "Props", "Characters"]));
    expect(new Set(ASSET_CATEGORIES.map((c) => c.id)).size).toBe(ASSET_CATEGORIES.length);
  });
});

import { BADGER_REFERENCE, namesItem } from "../src/renderer/model/badger-reference";
describe("Badger reference list", () => {
  it("covers the key items, each in a real category", () => {
    const names = BADGER_REFERENCE.map((r) => r.name);
    for (const n of ["A-10 Warthog", "M2 Bradley", "T-90", "AH-64 Apache", "M1 Abrams", "RPG-7", "AK-47 / AKM", "M4 carbine", "Desert Eagle", "Plate carrier", "Ghillie suit"]) expect(names).toContain(n);
    const cats = new Set(ASSET_CATEGORIES.map((c) => c.id));
    for (const r of BADGER_REFERENCE) expect(cats.has(r.category), r.name).toBe(true);
    expect(BADGER_REFERENCE.filter((r) => r.verified > 0).length).toBeGreaterThan(100);
  });
  it("checks a model names the item", () => {
    expect(namesItem("T-90M with interior", "T-90")).toBe(true);
    expect(namesItem("T-72B3", "T-90")).toBe(false);
    expect(namesItem("Grumman F14 Tomcat", "F-14 Tomcat")).toBe(true);
    expect(namesItem("Su27", "F-14 Tomcat")).toBe(false);
    expect(namesItem("Sandbag barricade", "sandbag wall")).toBe(true);
  });
});
