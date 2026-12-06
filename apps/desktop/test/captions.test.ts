import { describe, expect, it } from "vitest";
import { groupWords, parseSRT, toSRT, cuesToWords, captionClips, placeCaptions, CAPTION_STYLES, SPEAKER_COLORS } from "../src/renderer/model/captions";
import { newSequence } from "../src/renderer/model/factory";
import { secondsToFlicks } from "@apex/contract";

const w = (text: string, start: number, end: number, speaker?: number) => ({ text, start, end, speaker });
const punch = CAPTION_STYLES.find((s) => s.id === "punch")!;

describe("caption grouping", () => {
  it("makes short punchy groups and breaks on punctuation, pauses and speakers", () => {
    const words = [w("I'm", 0, 0.2), w("pretty", 0.2, 0.5), w("sure", 0.5, 0.7), w("we're", 0.7, 0.9), w("being", 0.9, 1.1), w("bombed.", 1.1, 1.5),
      w("Oh", 2.4, 2.6), w("my", 2.6, 2.7), w("god.", 2.7, 3.0, 1)];
    const cues = groupWords(words, punch);
    expect(cues.map((c) => c.text)).toEqual(["I'm pretty sure", "we're being", "bombed.", "Oh my", "god."]);
    expect(cues[4]!.speaker).toBe(1);
  });
  it("one word at a time", () => {
    expect(groupWords([w("a", 0, 1), w("b", 1, 2)], { maxWords: 1, maxChars: 14 }).map((c) => c.text)).toEqual(["a", "b"]);
  });
});

describe("SRT", () => {
  const srt = "1\n00:00:01,000 --> 00:00:02,500\nHello there\n\n2\n00:00:03,000 --> 00:00:04,000\n<i>General</i> Kenobi\n";
  it("parses and strips tags", () => {
    expect(parseSRT(srt)).toEqual([{ start: 1, end: 2.5, text: "Hello there" }, { start: 3, end: 4, text: "General Kenobi" }]);
  });
  it("round-trips through text clips", () => {
    const seq = newSequence();
    const clips = captionClips(parseSRT(srt), 0, CAPTION_STYLES.find((s) => s.id === "subtitle")!, seq);
    expect(toSRT(clips)).toBe("1\n00:00:01,000 --> 00:00:02,500\nHello there\n\n2\n00:00:03,000 --> 00:00:04,000\nGeneral Kenobi\n");
  });
  it("spreads cue words by length for regrouping", () => {
    const ws = cuesToWords([{ start: 0, end: 2, text: "ab cd" }]);
    expect(ws.map((x) => [x.text, +x.start.toFixed(2), +x.end.toFixed(2)])).toEqual([["ab", 0, 1], ["cd", 1, 2]]);
  });
});

describe("caption clips", () => {
  it("styles, colours by speaker and places on a non-overlapping Captions track", () => {
    const seq = newSequence();
    const clips = captionClips([{ start: 0, end: 1.2, text: "go go", speaker: 2 }, { start: 1, end: 2, text: "now" }], secondsToFlicks(10), punch, seq);
    expect(clips[0]!.fill.value).toEqual(SPEAKER_COLORS[2]);
    expect(clips[0]!.stroke).toBeTruthy();
    expect(clips[0]!.start).toBe(secondsToFlicks(10));
    const id = placeCaptions(seq, clips);
    const tr = seq.videoTracks.find((t) => t.id === id)!;
    expect(tr.name).toBe("Captions");
    expect(tr.clips[0]!.start + tr.clips[0]!.duration).toBeLessThanOrEqual(tr.clips[1]!.start);
  });
});
