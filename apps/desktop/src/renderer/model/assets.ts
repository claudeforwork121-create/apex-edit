/**
 * Asset browser: Sketchfab search results for free-licence models, the filters that keep the list
 * clean (licence, age-restricted, game rips), the local asset library and credits text.
 * Network calls happen in the main process (src/main/sketchfab.ts); this file is pure.
 */

export interface AssetCategory {
  id: string; label: string; group: string; q: string; sketchfabCategory?: string;
  /** Realistic mode: fewer triangles than this is too crude to pass as real. */
  minFaces?: number;
}

/** Minimum triangles for realistic models by group (vehicles and aircraft need much more detail than a grenade). */
export const REALISTIC_MIN_FACES: Record<string, number> = { Weapons: 8_000, Vehicles: 40_000, Aircraft: 40_000, Gear: 6_000, Props: 1_500, Characters: 15_000 };
export const minFacesFor = (c: AssetCategory) => c.minFaces ?? REALISTIC_MIN_FACES[c.group] ?? 5_000;

/** Military categories: one Sketchfab query each. */
export const ASSET_CATEGORIES: AssetCategory[] = [
  { id: "rifles", label: "Rifles", group: "Weapons", q: "rifle", sketchfabCategory: "weapons-military" },
  { id: "pistols", label: "Pistols", group: "Weapons", q: "pistol", sketchfabCategory: "weapons-military" },
  { id: "smgs", label: "SMGs", group: "Weapons", q: "submachine gun", sketchfabCategory: "weapons-military" },
  { id: "machine-guns", label: "Machine guns", group: "Weapons", q: "machine gun", sketchfabCategory: "weapons-military" },
  { id: "shotguns", label: "Shotguns", group: "Weapons", q: "shotgun", sketchfabCategory: "weapons-military" },
  { id: "snipers", label: "Sniper rifles", group: "Weapons", q: "sniper rifle", sketchfabCategory: "weapons-military" },
  { id: "launchers", label: "Launchers", group: "Weapons", q: "rocket launcher", sketchfabCategory: "weapons-military" },
  { id: "grenades", label: "Grenades", group: "Weapons", q: "grenade", sketchfabCategory: "weapons-military", minFaces: 2_000 },
  { id: "knives", label: "Knives", group: "Weapons", q: "combat knife", sketchfabCategory: "weapons-military", minFaces: 2_000 },
  { id: "attachments", label: "Optics and attachments", group: "Weapons", q: "scope sight suppressor", sketchfabCategory: "weapons-military", minFaces: 3_000 },
  { id: "tanks", label: "Tanks", group: "Vehicles", q: "military tank" },
  { id: "armoured", label: "Armoured vehicles", group: "Vehicles", q: "armored vehicle apc" },
  { id: "trucks", label: "Military trucks and jeeps", group: "Vehicles", q: "military truck humvee" },
  { id: "artillery", label: "Artillery", group: "Vehicles", q: "artillery howitzer" },
  { id: "helicopters", label: "Helicopters", group: "Aircraft", q: "military helicopter" },
  { id: "jets", label: "Jets", group: "Aircraft", q: "fighter jet" },
  { id: "planes", label: "Transport and other aircraft", group: "Aircraft", q: "military aircraft transport plane" },
  { id: "drones", label: "Drones", group: "Aircraft", q: "military drone", minFaces: 15_000 },
  { id: "boats", label: "Boats and ships", group: "Vehicles", q: "military boat warship" },
  { id: "helmets", label: "Helmets", group: "Gear", q: "military helmet" },
  { id: "vests", label: "Vests and plate carriers", group: "Gear", q: "plate carrier tactical vest" },
  { id: "nvg", label: "Night vision", group: "Gear", q: "night vision goggles" },
  { id: "radios", label: "Radios and electronics", group: "Gear", q: "military radio" },
  { id: "backpacks", label: "Backpacks and pouches", group: "Gear", q: "military backpack" },
  { id: "crates", label: "Crates and ammo boxes", group: "Props", q: "ammo crate military" },
  { id: "fortifications", label: "Sandbags and barriers", group: "Props", q: "sandbags barrier military" },
  { id: "camp", label: "Tents and camp", group: "Props", q: "military tent camp" },
  { id: "soldiers", label: "Soldiers (rigged)", group: "Characters", q: "soldier rigged" },
];

/** Licences we import: free to use in videos; CC-BY needs a credit. */
export const ALLOWED_LICENSES: Record<string, { label: string; url: string; credit: boolean }> = {
  cc0: { label: "CC0 Public Domain", url: "https://creativecommons.org/publicdomain/zero/1.0/", credit: false },
  by: { label: "CC Attribution", url: "https://creativecommons.org/licenses/by/4.0/", credit: true },
};

/**
 * Words that mark an upload as taken from a commercial game. These are often posted under a
 * free licence the uploader had no right to give, so using them can get a video claimed.
 */
const RIP_PATTERNS: RegExp[] = [
  /\brip(ped|s)?\b/i, /\bextract(ed|ion)\b/i, /\bfrom the game\b/i, /\bgame\s*asset\s*rip/i, /\bported? from\b/i,
  /call\s*of\s*duty/i, /\bcod\s*(mw|bo|ww|ghosts|ii|2|3|4|cold war|vanguard)?\b/i, /modern\s*warfare/i, /black\s*ops/i, /warzone/i,
  /battlefield/i, /\bbf\s*(1|2|3|4|5|v|2042|bc2|hardline)\b/i, /tarkov/i, /\beft\b/i, /\bpubg\b/i, /playerunknown/i,
  /counter[\s-]*strike/i, /\bcs\s*:?\s*go\b/i, /\bcs2\b/i, /rainbow\s*six/i, /\br6\s*s?\b/i, /siege/i, /apex\s*legends/i, /fortnite/i, /valorant/i,
  /\bgta\b/i, /grand\s*theft\s*auto/i, /ghost\s*recon/i, /\bdivision\s*2\b/i, /\bhalo\b/i, /destiny\s*2?\b/i, /titanfall/i,
  /\bmetro\s*(2033|last\s*light|exodus)/i, /stalker/i, /insurgency/i, /hell\s*let\s*loose/i, /\bsquad\b/i, /\barma\s*(2|3|reforger)?\b/i,
  /world\s*of\s*tanks/i, /war\s*thunder/i, /\bdayz\b/i, /ready\s*or\s*not/i, /\bswat\s*4\b/i, /far\s*cry/i, /\bcrysis\b/i, /bioshock/i, /gears\s*of\s*war/i,
  /\bmgs\b/i, /metal\s*gear/i, /\bdoom\b/i, /half[\s-]*life/i, /\bl4d2?\b/i, /left\s*4\s*dead/i, /borderlands/i, /cyberpunk/i, /fallout/i,
];

/** Words that mark a model as stylised rather than realistic. */
const STYLIZED_PATTERNS: RegExp[] = [
  /low[\s-]*poly/i, /\blp\b/i, /stylized|stylised/i, /cartoon|toon\b|cel[\s-]*shad/i, /\bchibi\b/i, /\banime\b/i, /\bkawaii\b/i, /\bcute\b/i,
  /\btoy\b|\btoys\b|nerf/i, /\blego\b|\bbrick[\s-]*built\b/i, /voxel|minecraft|blocky/i, /pixel[\s-]*art/i, /\bpsx\b|ps1[\s-]*style|retro\s*3d/i,
  /sci[\s-]*fi|futuristic|cyber(?!netic)|plasma|laser\s*(gun|rifle|blaster)|blaster|ray\s*gun|space\s*marine|mech\b|mecha\b/i,
  /fantasy|steampunk|magic|wizard|elf|orc|dwarf|zombie|alien/i, /\bmeme\b|\bfunny\b|joke/i, /hand[\s-]*painted/i, /\bkitbash\b/i,
  /\bwip\b|work\s*in\s*progress|unfinished|\bconcept\b|practice|my\s*first|beginner|\bblockout\b|\bgreybox\b/i,
  /\bpaper\s*(model|craft)\b|origami|\bclay\b|plasticine|\bplush\b/i, /\bminiature\b|tabletop|wargaming\s*mini/i, /\bwater\s*gun\b|squirt/i,
];

export function looksStylized(text: string): boolean {
  return STYLIZED_PATTERNS.some((r) => r.test(text));
}

export function looksRipped(text: string): boolean {
  return RIP_PATTERNS.some((r) => r.test(text));
}

export interface SketchfabResult {
  uid: string;
  name: string;
  author: string;
  authorUrl: string;
  url: string;
  license: string; // "cc0" | "by"
  thumbnail: string | null;
  faces: number;
  likes: number;
  staffPick: boolean;
  animated: boolean;
  rigged: boolean;
  /** Name + tags, for checking the model really is the item searched for. */
  text?: string;
}

/** Raw search/model JSON → a result we show, or null if it should be hidden. */
export function parseSketchfabModel(raw: unknown, licenseHint?: string, realistic?: { minFaces: number }): SketchfabResult | null {
  const m = raw as {
    uid?: string; name?: string; viewerUrl?: string; isAgeRestricted?: boolean; isDownloadable?: boolean; description?: string;
    user?: { displayName?: string; username?: string; profileUrl?: string };
    license?: { slug?: string; label?: string } | string | null;
    thumbnails?: { images?: { url: string; width: number; height: number }[] };
    faceCount?: number; likeCount?: number; staffpickedAt?: string | null; animationCount?: number;
    tags?: ({ name?: string; slug?: string } | string)[]; isRigged?: boolean;
  };
  if (!m?.uid || !m.name) return null;
  if (m.isAgeRestricted) return null;
  if (m.isDownloadable === false) return null;
  const lic = typeof m.license === "string" ? m.license : m.license?.slug ?? licenseSlugFromLabel(m.license?.label) ?? licenseHint;
  if (!lic || !ALLOWED_LICENSES[lic]) return null;
  const tags = (m.tags ?? []).map((t) => (typeof t === "string" ? t : t.name ?? t.slug ?? "")).join(" ");
  const text = `${m.name} ${tags} ${(m.description ?? "").slice(0, 600)}`;
  if (looksRipped(text)) return null;
  // Realistic mode: no stylised/toy/sci-fi models, and enough geometry to hold up on camera.
  if (realistic && (looksStylized(text) || (m.faceCount ?? 0) < realistic.minFaces)) return null;
  const imgs = [...(m.thumbnails?.images ?? [])].sort((a, b) => a.width - b.width);
  const thumb = imgs.find((i) => i.width >= 400) ?? imgs[imgs.length - 1];
  return {
    uid: m.uid,
    name: m.name.trim(),
    author: m.user?.displayName || m.user?.username || "Unknown",
    authorUrl: m.user?.profileUrl ?? (m.user?.username ? `https://sketchfab.com/${m.user.username}` : ""),
    url: m.viewerUrl ?? `https://sketchfab.com/3d-models/${m.uid}`,
    license: lic,
    thumbnail: thumb?.url ?? null,
    faces: m.faceCount ?? 0,
    likes: m.likeCount ?? 0,
    staffPick: !!m.staffpickedAt,
    animated: (m.animationCount ?? 0) > 0,
    rigged: !!m.isRigged,
    text: `${m.name} ${tags}`,
  };
}

function licenseSlugFromLabel(label?: string): string | undefined {
  if (!label) return undefined;
  if (/cc0|public domain/i.test(label)) return "cc0";
  if (/^cc attribution$/i.test(label.trim()) || /^cc[- ]by( 4\.0)?$/i.test(label.trim())) return "by";
  return undefined;
}

/** Merge result pages (CC-BY and CC0 queries), dropping duplicates, best first. */
export function mergeResults(lists: SketchfabResult[][], sort: "likes" | "staff" | "newest" = "likes"): SketchfabResult[] {
  const seen = new Set<string>(), out: SketchfabResult[] = [];
  for (const list of lists) for (const r of list) if (!seen.has(r.uid)) { seen.add(r.uid); out.push(r); }
  if (sort === "likes") out.sort((a, b) => b.likes - a.likes);
  if (sort === "staff") out.sort((a, b) => Number(b.staffPick) - Number(a.staffPick) || b.likes - a.likes);
  return out;
}

/* ----------------------------- library ----------------------------- */

/** What's saved next to each downloaded model (asset.json). */
export interface AssetManifest {
  uid: string;
  name: string;
  author: string;
  authorUrl: string;
  url: string;
  license: string;
  licenseLabel: string;
  licenseUrl: string;
  category: string;
  downloadedAt: string;
  faces?: number;
}

export interface AssetEntry extends AssetManifest { dir: string; modelPath: string | null; thumbnail: string | null }

export function manifestFor(r: SketchfabResult, category: string, now = new Date()): AssetManifest {
  const l = ALLOWED_LICENSES[r.license]!;
  return {
    uid: r.uid, name: r.name, author: r.author, authorUrl: r.authorUrl, url: r.url,
    license: r.license, licenseLabel: l.label, licenseUrl: l.url, category, downloadedAt: now.toISOString(), faces: r.faces,
  };
}

/** Folder name for a download: readable and unique ("M4A1 (a1b2c3d4)"). */
export function assetFolderName(name: string, uid: string): string {
  const clean = name.replace(/[^\p{L}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Model";
  return `${clean} (${uid.slice(0, 8)})`;
}

/** One credit line per asset (CC-BY needs it; CC0 is listed as a courtesy). */
export function creditLine(a: AssetManifest): string {
  return `"${a.name}" by ${a.author}${a.authorUrl ? ` (${a.authorUrl})` : ""}, ${a.licenseLabel} (${a.licenseUrl}), ${a.url}`;
}

/** Credits block for a video description: CC-BY first (required), then CC0. */
export function creditsText(assets: AssetManifest[]): string {
  const uniq = [...new Map(assets.map((a) => [a.uid, a])).values()];
  const by = uniq.filter((a) => ALLOWED_LICENSES[a.license]?.credit), cc0 = uniq.filter((a) => !ALLOWED_LICENSES[a.license]?.credit);
  const lines: string[] = [];
  if (by.length) lines.push("3D models:", ...by.map(creditLine));
  if (cc0.length) lines.push(...(by.length ? [""] : []), "Public domain (CC0) 3D models:", ...cc0.map(creditLine));
  return lines.join("\n");
}

export function filterAssets(list: AssetEntry[], q: string, category: string | null): AssetEntry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((a) => (!category || a.category === category) && words.every((w) => `${a.name} ${a.author} ${a.category}`.toLowerCase().includes(w)));
}
