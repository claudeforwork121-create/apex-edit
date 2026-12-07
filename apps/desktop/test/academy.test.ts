import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { LESSONS, TRACKS } from "../src/renderer/model/academy/lessons";
import { ARTICLES } from "../src/renderer/model/help/articles";
import { musicWav } from "../src/renderer/model/academy/practice";

/** The written handbook is generated from the lessons so the two never drift apart. */
export function handbook(): string {
  const out: string[] = ["# Apex Academy handbook", "", "The same course as **Learn** in the app (Apex Academy), written out. Each lesson lists its steps; in the app a coach card checks each one as you do it.", ""];
  for (const t of TRACKS) {
    const ls = LESSONS.filter((l) => l.track === t.id); if (!ls.length) continue;
    out.push(`## ${t.title} (${t.level})`, "");
    for (const l of ls) {
      out.push(`### ${l.title} · ${l.minutes} min`, "", `*${l.goal}*`, "", l.intro, "");
      l.steps.forEach((s, i) => out.push(`${i + 1}. ${s.text}${s.optional ? " *(optional)*" : ""}${s.hint ? `  \n   Tip: ${s.hint}` : ""}`));
      out.push("", l.outro, "");
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

describe("Apex Academy", () => {
  it("has a well-formed curriculum, basic to pro", () => {
    const ids = LESSONS.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(LESSONS.length).toBeGreaterThanOrEqual(20);
    for (const l of LESSONS) {
      expect(TRACKS.some((t) => t.id === l.track)).toBe(true);
      expect(l.steps.length).toBeGreaterThan(0);
      for (const a of l.articles ?? []) expect(ARTICLES.some((x) => x.id === a), `${l.id} → article ${a}`).toBe(true);
    }
    // Track order runs basic → pro and every track has lessons.
    const levels = TRACKS.map((t) => t.level);
    expect(levels[0]).toBe("Basic"); expect(levels[levels.length - 1]).toBe("Pro");
    for (const t of TRACKS) expect(LESSONS.some((l) => l.track === t.id), t.id).toBe(true);
  });

  it("practice music is a valid 16 s stereo WAV", () => {
    const w = musicWav(16); const dv = new DataView(w.buffer);
    expect(String.fromCharCode(...w.slice(0, 4))).toBe("RIFF");
    expect(dv.getUint32(24, true)).toBe(48000); expect(dv.getUint16(22, true)).toBe(2);
    expect(dv.getUint32(40, true)).toBe(16 * 48000 * 4);
  });

  it("docs/HANDBOOK.md matches the lessons (UPDATE_HANDBOOK=1 regenerates it)", () => {
    const file = path.resolve(__dirname, "../../../docs/HANDBOOK.md");
    const md = handbook();
    if (process.env.UPDATE_HANDBOOK) fs.writeFileSync(file, md);
    // Git may check the file out with CRLF line endings on Windows.
    expect(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")).toBe(md);
  });
});
