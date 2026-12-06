/**
 * Title templates: ready-made animated text/shape stacks built from ordinary
 * text and solid clips with keyframes, so everything stays editable afterwards.
 */
import type { Clip, Color, Flicks, Keyframe, ParamValue, Animatable, SequenceSettings, TextClip, SolidClip } from "@apex/contract";
import { secondsToFlicks } from "@apex/contract";
import { newId, newTextClip, newSolidClip } from "./factory";

export interface TitleTemplate {
  id: string;
  name: string;
  description: string;
  /** Layers bottom → top; each goes on its own video track. */
  build: (start: Flicks, s: SequenceSettings) => Clip[];
}

const S = secondsToFlicks;
const k = <T extends ParamValue>(t: Flicks, v: T, interp: Keyframe["interp"] = "bezier"): Keyframe<T> => ({ id: newId(), t, v, interp } as Keyframe<T>);
const anim = <T extends ParamValue>(...keys: Keyframe<T>[]): Animatable<T> => ({ value: keys[0]!.v, keyframes: keys });
const ACCENT: Color = [0.05, 0.25, 1, 1]; // linear-light blue

function text(start: Flicks, dur: Flicks, str: string, size: number, opts: Partial<TextClip> = {}): TextClip {
  const c = newTextClip(start, str);
  c.duration = dur;
  c.font = { ...c.font, size: { value: size } };
  return { ...c, ...opts, name: str.split("\n")[0]! };
}
function solid(start: Flicks, dur: Flicks, color: Color, w: number, h: number, s: SequenceSettings): SolidClip {
  const c = newSolidClip(start, color);
  c.duration = dur;
  c.name = "Shape";
  c.transform = { ...c.transform, scale: { value: [w / s.width, h / s.height] } };
  return c;
}
/** Fade in over `inS`, hold, fade out over `outS`. */
const fade = (dur: Flicks, inS = 0.4, outS = 0.4): Animatable<number> => anim(k(0, 0), k(S(inS), 1), k(dur - S(outS), 1), k(dur, 0));

export const TITLE_TEMPLATES: TitleTemplate[] = [
  {
    id: "lower-third", name: "Lower third", description: "Name and title with a sliding accent bar",
    build: (t, s) => {
      const d = S(5), W = s.width, H = s.height;
      const x = -W * 0.28, y = H * 0.32;
      const bar = solid(t, d, ACCENT, W * 0.012, H * 0.11, s);
      bar.transform.position = anim(k(0, [x - W * 0.12, y]), k(S(0.5), [x - W * 0.1, y]), k(d - S(0.4), [x - W * 0.1, y]), k(d, [x - W * 0.12, y]));
      bar.transform.opacity = fade(d, 0.3, 0.3);
      const name = text(t, d, "Your Name", H * 0.045, { align: "left" });
      name.transform.position = anim(k(0, [x - W * 0.06, y - H * 0.022]), k(S(0.6), [x - W * 0.085, y - H * 0.022]));
      name.transform.opacity = fade(d, 0.5, 0.4);
      const role = text(t, d, "Title or role", H * 0.028, { align: "left", fill: { value: [0.8, 0.8, 0.8, 1] } });
      role.font.weight = 500;
      role.transform.position = anim(k(S(0.15), [x - W * 0.06, y + H * 0.026]), k(S(0.75), [x - W * 0.085, y + H * 0.026]));
      role.transform.opacity = anim(k(0, 0), k(S(0.2), 0), k(S(0.7), 1), k(d - S(0.4), 1), k(d, 0));
      return [bar, name, role];
    },
  },
  {
    id: "center-title", name: "Center title", description: "Big title that fades and scales in",
    build: (t, s) => {
      const d = S(4);
      const c = text(t, d, "TITLE", s.height * 0.12);
      c.font.weight = 800;
      c.transform.opacity = fade(d, 0.6, 0.6);
      c.transform.scale = anim<[number, number]>(k(0, [0.9, 0.9]), k(d, [1.04, 1.04]));
      return [c];
    },
  },
  {
    id: "intro-punch", name: "Intro punch", description: "Fast zoom-in title with a subtitle",
    build: (t, s) => {
      const d = S(3);
      const main = text(t, d, "INTRO", s.height * 0.16);
      main.font.weight = 900;
      main.transform.scale = anim<[number, number]>(k(0, [2.4, 2.4]), k(S(0.35), [1, 1]), k(d, [0.96, 0.96]));
      main.transform.opacity = anim(k(0, 0), k(S(0.2), 1), k(d - S(0.3), 1), k(d, 0));
      const sub = text(t + S(0.4), d - S(0.4), "Subtitle goes here", s.height * 0.035, { fill: { value: [0.85, 0.85, 0.85, 1] } });
      sub.transform.position = { value: [0, s.height * 0.12] };
      sub.transform.opacity = fade(d - S(0.4), 0.3, 0.3);
      return [main, sub];
    },
  },
  {
    id: "slide-up", name: "Slide-up text", description: "Line of text that slides up into place",
    build: (t, s) => {
      const d = S(4);
      const c = text(t, d, "Your text here", s.height * 0.07);
      c.font.weight = 700;
      c.transform.position = anim<[number, number]>(k(0, [0, s.height * 0.06]), k(S(0.5), [0, 0]), k(d - S(0.5), [0, 0]), k(d, [0, -s.height * 0.04]));
      c.transform.opacity = fade(d, 0.5, 0.5);
      return [c];
    },
  },
  {
    id: "caption-box", name: "Caption box", description: "Subtitle-style text on a dark box",
    build: (t, s) => {
      const d = S(3);
      const y = s.height * 0.38;
      const box = solid(t, d, [0, 0, 0, 0.6], s.width * 0.5, s.height * 0.075, s);
      box.transform.position = { value: [0, y] };
      box.transform.opacity = fade(d, 0.15, 0.15);
      const c = text(t, d, "Caption text goes here", s.height * 0.04);
      c.font.weight = 600;
      c.transform.position = { value: [0, y] };
      c.transform.opacity = fade(d, 0.15, 0.15);
      return [box, c];
    },
  },
  {
    id: "corner-bug", name: "Corner watermark", description: "Small text in the top-right corner for the whole clip",
    build: (t, s) => {
      const d = S(10);
      const c = text(t, d, "YOUR BRAND", s.height * 0.03, { align: "right" });
      c.font.weight = 800;
      c.transform.position = { value: [s.width * 0.45, -s.height * 0.43] };
      c.transform.opacity = anim(k(0, 0), k(S(0.5), 0.75), k(d - S(0.5), 0.75), k(d, 0));
      return [c];
    },
  },
  {
    id: "end-card", name: "End card", description: "Closing card: dark background, headline and call to action",
    build: (t, s) => {
      const d = S(6);
      const bg = solid(t, d, [0, 0, 0, 1], s.width, s.height, s);
      bg.transform.opacity = fade(d, 0.8, 0.8);
      const head = text(t, d, "Thanks for watching", s.height * 0.08);
      head.font.weight = 800;
      head.transform.position = anim<[number, number]>(k(0, [0, -s.height * 0.02]), k(S(0.8), [0, -s.height * 0.05]));
      head.transform.opacity = fade(d, 0.8, 0.6);
      const cta = text(t + S(0.6), d - S(0.6), "Subscribe for more", s.height * 0.035, { fill: { value: [0.7, 0.7, 0.7, 1] } });
      cta.transform.position = { value: [0, s.height * 0.06] };
      cta.transform.opacity = fade(d - S(0.6), 0.6, 0.6);
      return [bg, head, cta];
    },
  },
  {
    id: "countdown", name: "Countdown 3-2-1", description: "Three numbers that pop in one after another",
    build: (t, s) => ["3", "2", "1"].map((n, i) => {
      const d = S(1);
      const c = text(t + d * i, d, n, s.height * 0.3);
      c.font.weight = 900;
      c.transform.scale = anim<[number, number]>(k(0, [1.6, 1.6]), k(S(0.25), [1, 1]), k(d, [0.85, 0.85]));
      c.transform.opacity = anim(k(0, 0), k(S(0.15), 1), k(d - S(0.2), 1), k(d, 0));
      return c;
    }),
  },
];

/** Countdown numbers go on one track; other templates use one track per layer. */
export const templateTrackGroups = (tpl: TitleTemplate, clips: Clip[]): Clip[][] =>
  tpl.id === "countdown" ? [clips] : clips.map((c) => [c]);

