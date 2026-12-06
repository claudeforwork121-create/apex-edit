/** Hardware decode probing via WebCodecs (what this machine can play smoothly). */
import type { EngineCapabilities } from "@apex/contract";

type HwDecode = EngineCapabilities["hardwareDecode"][number];

interface CodecProbe {
  codec: string;
  /** Codec strings for 1080p, 4K and 8K (level rises with size). */
  sizes: { w: number; h: number; s: string }[];
  tenBit: string;
}

const PROBES: CodecProbe[] = [
  { codec: "h264", sizes: [{ w: 1920, h: 1080, s: "avc1.640028" }, { w: 3840, h: 2160, s: "avc1.640033" }, { w: 7680, h: 4320, s: "avc1.64003E" }], tenBit: "avc1.6E0033" },
  { codec: "hevc", sizes: [{ w: 1920, h: 1080, s: "hvc1.1.6.L120.B0" }, { w: 3840, h: 2160, s: "hvc1.1.6.L153.B0" }, { w: 7680, h: 4320, s: "hvc1.1.6.L183.B0" }], tenBit: "hvc1.2.4.L153.B0" },
  { codec: "av1", sizes: [{ w: 1920, h: 1080, s: "av01.0.08M.08" }, { w: 3840, h: 2160, s: "av01.0.12M.08" }, { w: 7680, h: 4320, s: "av01.0.16M.08" }], tenBit: "av01.0.12M.10" },
  { codec: "vp9", sizes: [{ w: 1920, h: 1080, s: "vp09.00.40.08" }, { w: 3840, h: 2160, s: "vp09.00.51.08" }, { w: 7680, h: 4320, s: "vp09.00.61.08" }], tenBit: "vp09.02.51.10" },
];

async function hw(codec: string, w: number, h: number): Promise<boolean> {
  try {
    const r = await VideoDecoder.isConfigSupported({ codec, codedWidth: w, codedHeight: h, hardwareAcceleration: "prefer-hardware" });
    return !!r.supported;
  } catch {
    return false;
  }
}

/** Largest hardware-decodable size per codec (codecs with no hardware path are omitted). */
export async function probeHardwareDecode(): Promise<HwDecode[]> {
  if (typeof VideoDecoder === "undefined") return [];
  const out: HwDecode[] = [];
  await Promise.all(PROBES.map(async (p) => {
    let best: { w: number; h: number } | null = null;
    for (const s of p.sizes) {
      if (await hw(s.s, s.w, s.h)) best = { w: s.w, h: s.h };
      else break;
    }
    if (!best) return;
    const tenBit = await hw(p.tenBit, 3840, 2160);
    // WebCodecs can't report throughput; current NVDEC/VideoToolbox/VA-API parts sustain 4K120.
    const maxFps = best.w >= 3840 ? 120 : 60;
    out.push({ codec: p.codec, maxWidth: best.w, maxHeight: best.h, maxFps, tenBit });
  }));
  const order = PROBES.map((p) => p.codec);
  return out.sort((a, b) => order.indexOf(a.codec) - order.indexOf(b.codec));
}
