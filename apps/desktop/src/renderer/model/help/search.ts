/**
 * Ask Apex search: a local, instant "smarter search engine" (no language model).
 *
 * - Words are lower-cased, split, stemmed (light English suffix stripping) and stop words dropped.
 * - Editing vocabulary is expanded with synonyms ("subtitles" → captions, "chop" → split,
 *   "slow mo" → speed), so people can ask in their own words.
 * - Misspellings within one or two edits of a known word are corrected.
 * - Documents are ranked with BM25 over weighted fields (title, keywords, body), with a bonus
 *   when the query's words appear together as a phrase in the title.
 * - Questions that describe a problem ("no sound", "it's laggy", "black screen") are flagged as
 *   troubleshooting so the UI can lead with project checks.
 */

export interface HelpDoc {
  id: string;
  title: string;
  keywords?: string[];
  body?: string;
}

const STOP = new Set(("a an the and or but of to in on at for with by from into onto my your our me i you we it its this that these those is are was were be been being " +
  "do does did how what why when where which who can could should would will shall may might must there here up out off over under again just so too very " +
  "get got make makes making want wanna need please help hey hi apex use using go put have has had any some all add adding create creating he she they him her his them their its im ive").split(" "));

/** Phrases first (multi-word), then single words. Every list's words are treated as the same idea. */
const SYNONYM_GROUPS: string[][] = [
  ["split", "cut", "chop", "slice", "razor", "blade", "divide", "break"],
  ["trim", "shorten", "crop length", "cut off end", "cut off start"],
  ["delete", "remove", "erase", "get rid", "trash"],
  ["ripple delete", "close gap", "remove gap", "gap", "empty space"],
  ["caption", "subtitle", "subs", "transcribe", "transcript", "transcription", "speech to text", "closed caption"],
  ["speaker", "diarization", "voices", "speaker colours", "speaker colors"],
  ["speed", "slow motion", "slow mo", "slowmo", "fast forward", "time remap", "retime", "speed ramp", "ramp", "timewarp"],
  ["text", "title", "words", "lower third", "label", "typography", "font"],
  ["transition", "crossfade", "cross dissolve", "dissolve", "wipe", "fade between"],
  ["fade", "fade in", "fade out", "dip to black"],
  ["effect", "fx", "filter"],
  ["color", "colour", "grade", "grading", "lut", "colour correct", "color correct", "correction", "white balance", "saturation", "contrast", "exposure", "brightness"],
  ["look", "preset look", "style"],
  ["night vision", "nvg", "nods", "pvs", "gpnvg", "white phosphor", "green phosphor", "quad tube"],
  ["thermal", "flir", "white hot", "black hot", "heat vision"],
  ["mask", "masking", "matte", "cutout", "vignette shape"],
  ["track", "tracking", "motion track", "follow", "stick to", "pin"],
  ["stabilize", "stabilise", "stabilization", "shaky", "shake reduction", "warp stabilizer"],
  ["blur", "defocus", "soften", "gaussian"],
  ["sharpen", "crisp", "sharper"],
  ["grain", "film grain", "noise texture"],
  ["glow", "bloom", "halo light"],
  ["export", "render", "save video", "output", "encode", "mp4", "upload", "youtube", "deliver"],
  ["import", "add media", "bring in", "load", "open file", "drag in"],
  ["zip", "archive", "compressed"],
  ["audio", "sound", "volume", "loud", "quiet", "level", "mix"],
  ["music", "song", "soundtrack", "track music", "background music"],
  ["sfx", "sound effect", "sound effects", "foley", "gunshot", "explosion sound"],
  ["noise", "hiss", "hum", "denoise", "noise reduction", "background noise"],
  ["eq", "equalizer", "equaliser", "bass", "treble"],
  ["keyframe", "animate", "animation", "key", "auto key", "autokey", "stopwatch"],
  ["graph editor", "curve", "curves", "easing", "ease"],
  ["marker", "bookmark", "flag"],
  ["undo", "go back", "revert", "mistake", "oops"],
  ["redo"],
  ["shortcut", "hotkey", "keyboard", "keybind", "key binding"],
  ["3d", "scene", "three d", "blender", "sfm", "source filmmaker", "cgi"],
  ["camera", "cam", "shot", "angle", "pov", "first person", "fpv"],
  ["gun camera", "weapon camera", "rigid camera", "attached camera", "gun cam", "camera on gun", "camera to gun"],
  ["fixed camera", "fixed angle", "locked camera", "tripod", "follow camera", "tracking shot"],
  ["light", "lighting", "sun", "lamp", "shadow", "shadows"],
  ["model", "3d model", "mesh", "fbx", "glb", "gltf", "obj", "character", "prop"],
  ["map", "environment", "level", "terrain", "world", "location", "set"],
  ["asset", "assets", "sketchfab", "download model", "weapon model", "gun model", "vehicle", "tank", "helicopter", "rifle", "gear"],
  ["pose", "posing", "bone", "bones", "skeleton", "rig", "rigged", "joint", "finger", "fingers", "toe", "arm", "leg"],
  ["face", "expression", "emotion", "facial", "smile", "angry", "blend shape", "blendshape", "morph", "shape key"],
  ["lip sync", "lipsync", "mouth", "talking", "viseme", "jaw"],
  ["ragdoll", "physics", "simulation", "fall", "collide", "collision", "explosion", "hit", "rigid body"],
  ["door", "doors", "open door", "hinge"],
  ["spawn", "spawn point", "place character", "stand on ground", "snap to ground", "ground"],
  ["path trace", "path traced", "pathtracing", "ray trace", "raytracing", "realistic render", "cinematic render"],
  ["motion blur", "shutter", "shutter angle"],
  ["depth of field", "dof", "focus", "bokeh", "blurry background"],
  ["proxy", "proxies", "optimized media", "low res preview"],
  ["slow", "lag", "laggy", "stutter", "stuttering", "choppy", "fps drop", "dropped frames", "freezes", "frozen", "hangs", "performance", "sluggish", "not smooth"],
  ["black", "black screen", "blank", "nothing shows", "empty preview", "no picture", "no video", "invisible"],
  ["silent", "no sound", "no audio", "muted", "cant hear", "can't hear"],
  ["crash", "crashes", "closed", "quit", "error", "broken", "bug", "fails", "failed", "not working", "doesn't work", "doesnt work", "won't", "wont", "problem", "issue", "wrong"],
  ["offline", "missing", "missing media", "relink", "red clip", "media offline", "file moved"],
  ["out of sync", "sync", "desync", "audio delay", "lip sync off", "drift"],
  ["hdr", "pq", "hlg", "rec2020", "bright highlights"],
  ["nested", "nest", "compound clip", "precomp", "sub sequence"],
  ["multicam", "multi cam", "multiple cameras", "angles", "switch angle"],
  ["sequence", "timeline", "project settings", "resolution", "frame rate", "fps", "4k", "120fps", "1080p"],
  ["gpu", "graphics card", "nvidia", "rtx", "webgpu", "webgl", "driver", "nvenc", "hardware"],
  ["save", "autosave", "backup", "recover", "lost work"],
  ["template", "slam text", "typewriter", "intro", "animated text"],
  ["motion preset", "animate in", "animate out", "pop in", "slide in", "punch in", "zoom in effect"],
  ["chromatic aberration", "rgb split", "lens fringe"],
  ["scanlines", "crt", "vhs", "retro screen"],
  ["credit", "credits", "attribution", "license", "licence", "cc by", "cc0"],
];

/** Light stemmer: plural/verb/adjective endings, enough to match "masks"/"masking"/"masked". */
export function stem(w: string): string {
  if (w.length <= 3) return w;
  for (const [suf, rep] of [["ational", "ate"], ["ization", "ize"], ["isation", "ise"], ["iveness", "ive"], ["fulness", "ful"], ["ousness", "ous"],
    ["ation", "ate"], ["ies", "y"], ["ied", "y"], ["ing", ""], ["edly", ""], ["ed", ""], ["ly", ""], ["sses", "ss"], ["ches", "ch"], ["shes", "sh"], ["xes", "x"], ["zes", "z"], ["ss", "ss"], ["s", ""]] as const) {
    if (w.endsWith(suf) && w.length - suf.length >= 3) {
      if (suf === "ed" && w.endsWith("eed")) return w; // speed, need
      let r = w.slice(0, -suf.length) + rep;
      if (/(.)\1$/.test(r) && !/(ll|ss|zz)$/.test(r)) r = r.slice(0, -1); // stopp → stop
      return r;
    }
  }
  return w;
}

const words = (s: string) => s.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9.+#]+/g, " ").split(" ").filter(Boolean);
export const tokenize = (s: string): string[] => words(s).filter((w) => !STOP.has(w)).map(stem);

/** Synonym index: phrase (as stemmed tokens joined) → group id. */
const groupOf = new Map<string, number>();
const groupTerms: string[][] = [];
SYNONYM_GROUPS.forEach((g, i) => {
  const terms: string[] = [];
  for (const phrase of g) {
    const t = tokenize(phrase).join(" ");
    if (!t) continue;
    if (!groupOf.has(t)) groupOf.set(t, i);
    terms.push(t);
  }
  groupTerms.push(terms);
});
const maxPhrase = Math.max(...[...groupOf.keys()].map((k) => k.split(" ").length));

/**
 * The query as concepts: each typed word (or a multi-word phrase like "slow motion") with its
 * synonyms. A concept scores once, through its best-matching term, so a word with many
 * synonyms can't outweigh the rest of the question.
 */
export function queryConcepts(toks: string[]): { terms: Map<string, number> }[] {
  const out: { terms: Map<string, number> }[] = [];
  for (let i = 0; i < toks.length;) {
    let used = 1;
    const terms = new Map<string, number>();
    for (let n = Math.min(maxPhrase, toks.length - i); n >= 1; n--) {
      const g = groupOf.get(toks.slice(i, i + n).join(" "));
      if (g === undefined) continue;
      used = n;
      for (const syn of groupTerms[g]!) for (const part of syn.split(" ")) terms.set(part, Math.max(terms.get(part) ?? 0, 0.6));
      break;
    }
    for (const t of toks.slice(i, i + used)) terms.set(t, 1);
    out.push({ terms });
    i += used;
  }
  return out;
}

/** All query terms with their weights (1 typed, 0.6 synonym). */
export function expandQuery(q: string): { term: string; weight: number }[] {
  const all = new Map<string, number>();
  for (const c of queryConcepts(tokenize(q))) for (const [t, w] of c.terms) all.set(t, Math.max(all.get(t) ?? 0, w));
  return [...all].map(([term, weight]) => ({ term, weight }));
}

/** True when the question describes a problem rather than asking how to do something. */
export function isTroubleshooting(q: string): boolean {
  const t = ` ${words(q).join(" ")} `;
  // "slow motion" / "slow mo" is a technique, not a complaint.
  const tt = t.replace(/ slow (motion|mo|down) /g, " ");
  return /\b(not|no|nothing|cant|cannot|wont|doesnt|didnt|isnt|arent|fail|fails|failed|failing|error|errors|crash|crashes|crashed|broken|bug|stuck|lag|laggy|stutter|stutters|choppy|slow|frozen|freezes|black|blank|missing|offline|wrong|weird|glitch|glitchy|problem|issue)\b/.test(tt)
    || /\bwhy\b/.test(tt) || /\bout of sync\b/.test(tt);
}

/* ------------------------------ index ------------------------------ */

interface Indexed { doc: HelpDoc; fields: { tokens: string[]; weight: number }[]; titleText: string; len: number }

export interface HelpIndex { docs: Indexed[]; df: Map<string, number>; avgLen: number; vocab: string[] }

const FIELD_WEIGHTS = { title: 3, keywords: 2, body: 1 };

export function buildIndex(docs: HelpDoc[]): HelpIndex {
  const df = new Map<string, number>();
  const vocab = new Set<string>();
  const indexed = docs.map((doc) => {
    const fields = [
      { tokens: tokenize(doc.title), weight: FIELD_WEIGHTS.title },
      { tokens: tokenize((doc.keywords ?? []).join(" ")), weight: FIELD_WEIGHTS.keywords },
      { tokens: tokenize(doc.body ?? ""), weight: FIELD_WEIGHTS.body },
    ];
    const seen = new Set<string>();
    for (const f of fields) for (const t of f.tokens) { vocab.add(t); if (!seen.has(t)) { seen.add(t); df.set(t, (df.get(t) ?? 0) + 1); } }
    return { doc, fields, titleText: ` ${tokenize(doc.title).join(" ")} `, len: fields.reduce((n, f) => n + f.tokens.length * f.weight, 0) };
  });
  // Synonym terms count as known words too, so typos of them get corrected.
  for (const g of groupTerms) for (const t of g) for (const p of t.split(" ")) vocab.add(p);
  return { docs: indexed, df, avgLen: indexed.reduce((n, d) => n + d.len, 0) / Math.max(1, indexed.length), vocab: [...vocab] };
}

/** Damerau–Levenshtein distance, stopping early past `max`. */
export function editDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v; rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length]![b.length]!;
}

/** Replace unknown words by the closest known word (1 edit for short words, 2 for long ones). */
export function correct(term: string, index: HelpIndex): string {
  if (term.length < 4 || index.df.has(term) || /\d/.test(term)) return term;
  const max = term.length >= 7 ? 2 : 1;
  let best = term, bd = max + 1, bdf = -1;
  for (const v of index.vocab) {
    if (Math.abs(v.length - term.length) > max) continue;
    const dist = editDistance(term, v, max);
    const df = index.df.get(v) ?? 0;
    if (dist < bd || (dist === bd && df > bdf)) { best = v; bd = dist; bdf = df; }
  }
  return bd <= max ? best : term;
}

export interface Hit { doc: HelpDoc; score: number }

/** Ranked documents for a free-text query. */
export function search(index: HelpIndex, q: string, limit = 12): Hit[] {
  const typedRaw = tokenize(q);
  if (!typedRaw.length) return [];
  // Correct typos first, then group into concepts (phrases + synonyms).
  const typed = typedRaw.map((t) => correct(t, index));
  const concepts = queryConcepts(typed);
  const N = index.docs.length, k1 = 1.2, b = 0.75;
  const typedText = ` ${typed.join(" ")} `;
  const hits: Hit[] = [];
  for (const d of index.docs) {
    let score = 0, covered = 0;
    for (const c of concepts) {
      let best = 0;
      for (const [term, qw] of c.terms) {
        const df = index.df.get(term);
        if (!df) continue;
        let tf = 0;
        for (const f of d.fields) for (const t of f.tokens) if (t === term) tf += f.weight;
        if (!tf) continue;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        best = Math.max(best, qw * idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * d.len) / index.avgLen))));
      }
      if (best) { score += best; covered++; }
    }
    if (!score) continue;
    // The typed words, in order, inside the title: strong signal.
    if (typed.length > 1 && d.titleText.includes(typedText)) score *= 1.6;
    else if (typed.length === 1 && d.titleText.includes(` ${typed[0]} `)) score *= 1.25;
    // Coverage: answers that address more of the question rank higher.
    score *= 0.5 + 0.5 * (covered / concepts.length);
    hits.push({ doc: d.doc, score });
  }
  return hits.sort((a, b2) => b2.score - a.score).slice(0, limit);
}
