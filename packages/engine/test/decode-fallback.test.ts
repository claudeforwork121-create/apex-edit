import { describe, expect, it } from "vitest";
import { hardwareDecodeBroken, hardwareDecodeFailed } from "../src/media/video-source";

describe("hardware decode fallback", () => {
  it("remembers a failed codec family, not just the exact codec string", () => {
    expect(hardwareDecodeBroken("vp09.00.10.08")).toBe(false);
    hardwareDecodeFailed("vp09.00.10.08");
    expect(hardwareDecodeBroken("vp09.02.10.10")).toBe(true);
    expect(hardwareDecodeBroken("avc1.640028")).toBe(false);
  });
});
