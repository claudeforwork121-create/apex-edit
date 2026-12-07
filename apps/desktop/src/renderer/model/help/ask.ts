/**
 * Ask Apex: turns a question into answers (articles), things to do right now (commands, effects,
 * looks, asset categories) and, for problems, which project checks to run.
 */
import type { EffectDescriptor } from "@apex/contract";
import { ARTICLES, type Article, type HelpAction } from "./articles";
import { buildIndex, isTroubleshooting, search, type HelpDoc, type HelpIndex } from "./search";

export interface CommandInfo { id: string; label: string; shortcut?: string }
export interface LookInfo { id: string; label: string }
export interface AssetCategoryInfo { id: string; label: string; group: string }

export interface AskSources {
  commands: CommandInfo[];
  effects: Pick<EffectDescriptor, "type" | "label" | "category" | "description">[];
  looks: LookInfo[];
  assetCategories: AssetCategoryInfo[];
}

export interface DoItem { key: string; label: string; detail?: string; shortcut?: string; action: HelpAction; score: number }

export interface AskResult {
  troubleshooting: boolean;
  articles: Article[];
  doItems: DoItem[];
  checks: string[];
}

/** Extra words for commands people describe differently. */
const COMMAND_WORDS: Record<string, string> = {
  "clip.split": "cut razor blade chop", "edit.rippleDelete": "remove gap close", "clip.speed": "slow motion fast speed duration reverse",
  "clip.addText": "title words lower third", "clip.addTransition": "crossfade dissolve", "file.export": "render youtube mp4 save video",
  "file.import": "add footage media files", "edit.undo": "mistake go back", "view.scene": "3d sfm", "view.color": "grade colour scopes",
  "scene.new": "3d animation sfm", "clip.nest": "compound group", "clip.multicam": "angles sync cameras", "view.stats": "fps performance dropped frames lag",
  "sequence.settings": "resolution frame rate 4k fps colour space hdr", "edit.preferences": "settings options", "file.exportFrame": "screenshot still image png thumbnail",
};

export class AskApex {
  private readonly index: HelpIndex;
  private readonly docs = new Map<string, { article?: Article; item?: Omit<DoItem, "score"> }>();

  constructor(src: AskSources) {
    const docs: HelpDoc[] = [];
    for (const a of ARTICLES) { const id = `a:${a.id}`; docs.push({ id, title: a.title, keywords: a.keywords, body: a.steps.join(" ") }); this.docs.set(id, { article: a }); }
    for (const c of src.commands) {
      const id = `c:${c.id}`;
      docs.push({ id, title: c.label, keywords: [c.id.replace(/[.]/g, " "), COMMAND_WORDS[c.id] ?? ""] });
      this.docs.set(id, { item: { key: id, label: c.label, shortcut: c.shortcut, action: { kind: "command", id: c.id } } });
    }
    for (const e of src.effects) {
      const id = `e:${e.type}`;
      docs.push({ id, title: `${e.label} effect`, keywords: [e.category, e.type.replace(/[.-]/g, " "), "effect add"], body: e.description });
      this.docs.set(id, { item: { key: id, label: `Add ${e.label}`, detail: `${e.category} effect, on the selected clip`, action: { kind: "effect", type: e.type, label: e.label } } });
    }
    for (const l of src.looks) {
      const id = `l:${l.id}`;
      docs.push({ id, title: `${l.label} look`, keywords: ["look preset", l.id.replace(/-/g, " ")] });
      this.docs.set(id, { item: { key: id, label: `Apply look: ${l.label}`, detail: "On the selected clip", action: { kind: "look", id: l.id, label: l.label } } });
    }
    for (const c of src.assetCategories) {
      const id = `s:${c.id}`;
      docs.push({ id, title: `${c.label} 3D models`, keywords: [c.group, "asset download sketchfab model"] });
      this.docs.set(id, { item: { key: id, label: `Find ${c.label.toLowerCase()} models`, detail: `${c.group} · Assets tab`, action: { kind: "tab", panel: "scene", tab: `assets:${c.id}`, label: `Find ${c.label}` } } });
    }
    this.index = buildIndex(docs);
  }

  ask(q: string): AskResult {
    const troubleshooting = isTroubleshooting(q);
    const hits = search(this.index, q, 40);
    const articles: { a: Article; score: number }[] = [];
    const doItems: DoItem[] = [];
    for (const h of hits) {
      const d = this.docs.get(h.doc.id);
      if (d?.article) articles.push({ a: d.article, score: h.score * (troubleshooting && d.article.problem ? 1.8 : troubleshooting ? 1 : d.article.problem ? 0.6 : 1) });
      else if (d?.item) doItems.push({ ...d.item, score: h.score });
    }
    articles.sort((x, y) => y.score - x.score);
    // Only show "do it" items that are about as relevant as the best answer.
    const top = Math.max(articles[0]?.score ?? 0, doItems[0]?.score ?? 0);
    const items = doItems.filter((i) => i.score >= top * 0.35).slice(0, 6);
    const arts = articles.filter((x) => x.score >= (articles[0]?.score ?? 0) * 0.45).slice(0, 5).map((x) => x.a);
    // Checks: from the problem articles that came up, or everything when the question is clearly a problem but nothing matched.
    const checks = troubleshooting ? [...new Set(arts.filter((a) => a.problem).flatMap((a) => a.checks ?? []))] : [];
    return { troubleshooting, articles: arts, doItems: items, checks };
  }
}

/** Questions shown before anything is typed. */
export const SUGGESTIONS = [
  "How do I add captions?",
  "Make a camera stick to the gun",
  "Speed ramp into slow motion",
  "Night vision look",
  "Why is there no sound?",
  "Playback is laggy",
  "Download a realistic rifle",
  "Export for YouTube",
];
