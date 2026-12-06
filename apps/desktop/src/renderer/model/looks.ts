/**
 * One-click looks from the reference videos (night vision, thermal, red alarm,
 * sodium night, military daylight). Each look is a stack of ordinary effects
 * that stays editable after it is added.
 */
import type { Animatable, EffectInstance } from "@apex/contract";
import { hexToColor } from "../ui/common";
import { newId } from "./factory";
import { maskPreset } from "../panels/MaskOverlay";

const z = <T,>(v: T) => ({ value: v }) as Animatable;
const fx = (type: string, params: Record<string, unknown>): EffectInstance => ({ id: newId(), type, enabled: true, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, z(v)])) });

export interface Look { id: string; label: string; build: (aspect: number) => EffectInstance[] }

export const LOOKS: Look[] = [
  {
    id: "nvg-white", label: "Night vision (white phosphor, binocular)",
    build: (aspect) => [
      fx("color.basic", { exposure: 0.5, contrast: 30, shadows: 10 }),
      fx("color.gradient-map", { shadows: hexToColor("#020405"), midtones: hexToColor("#3e5f68"), highlights: hexToColor("#eaf7ff"), gain: 115, gamma: 1.15 }),
      fx("stylize.glow", { threshold: 75, radius: 18, intensity: 90, tint: hexToColor("#cfefff") }),
      fx("stylize.film-grain", { amount: 35, size: 1.2 }),
      { id: newId(), type: "utility.mask", enabled: true, params: maskPreset("nvg-dual", aspect) },
    ],
  },
  {
    id: "nvg-quad", label: "Night vision (white phosphor, quad tube)",
    build: (aspect) => [
      fx("color.basic", { exposure: 0.5, contrast: 30, shadows: 10 }),
      fx("color.gradient-map", { shadows: hexToColor("#020405"), midtones: hexToColor("#3e5f68"), highlights: hexToColor("#eaf7ff"), gain: 115, gamma: 1.15 }),
      fx("stylize.glow", { threshold: 75, radius: 18, intensity: 90, tint: hexToColor("#cfefff") }),
      fx("stylize.film-grain", { amount: 35, size: 1.2 }),
      { id: newId(), type: "utility.mask", enabled: true, params: maskPreset("nvg-quad", aspect) },
    ],
  },
  {
    id: "nvg-green", label: "Night vision (green phosphor)",
    build: (aspect) => [
      fx("color.basic", { exposure: 0.5, contrast: 25, shadows: 12 }),
      fx("color.gradient-map", { shadows: hexToColor("#010502"), midtones: hexToColor("#1f6a2a"), highlights: hexToColor("#d8ffc8"), gain: 120, gamma: 1.15 }),
      fx("stylize.glow", { threshold: 72, radius: 16, intensity: 80, tint: hexToColor("#c8ffb8") }),
      fx("stylize.film-grain", { amount: 40, size: 1.3 }),
      { id: newId(), type: "utility.mask", enabled: true, params: maskPreset("nvg-dual", aspect) },
    ],
  },
  {
    id: "thermal-white", label: "Thermal (white hot)",
    build: () => [
      fx("color.gradient-map", { shadows: hexToColor("#0a0a0a"), midtones: hexToColor("#6e6e6e"), highlights: hexToColor("#ffffff"), gain: 130, gamma: 1.4 }),
      fx("blur.sharpen", {}),
      fx("stylize.scanlines", { intensity: 18, spacing: 3, roll: 0.6, flicker: 4 }),
      fx("stylize.film-grain", { amount: 22, size: 1 }),
      fx("stylize.vignette", { amount: 35, feather: 60 }),
    ],
  },
  {
    id: "thermal-black", label: "Thermal (black hot)",
    build: () => [
      fx("color.gradient-map", { shadows: hexToColor("#0a0a0a"), midtones: hexToColor("#6e6e6e"), highlights: hexToColor("#f2f2f2"), gain: 130, gamma: 1.4, invert: true }),
      fx("blur.sharpen", {}),
      fx("stylize.scanlines", { intensity: 18, spacing: 3, roll: 0.6, flicker: 4 }),
      fx("stylize.film-grain", { amount: 22, size: 1 }),
    ],
  },
  {
    id: "red-alarm", label: "Red alarm",
    build: () => [
      fx("color.basic", { contrast: 35, shadows: -30 }),
      fx("color.gradient-map", { amount: 85, shadows: hexToColor("#050000"), midtones: hexToColor("#9a0f12"), highlights: hexToColor("#ff7a72") }),
      fx("stylize.glow", { threshold: 65, radius: 30, intensity: 110, tint: hexToColor("#ff4040") }),
      fx("stylize.vignette", { amount: 55, feather: 55 }),
    ],
  },
  {
    id: "sodium-night", label: "Sodium-light night",
    build: () => [
      fx("color.basic", { exposure: -0.3, contrast: 20, temperature: -15, saturation: 85 }),
      fx("color.lift-gamma-gain", { lift: [-0.01, 0.004, 0.012, 1], gamma: [0, 0, 0.01, 1], gain: [0.06, 0.02, -0.04, 1] }),
      fx("stylize.glow", { threshold: 70, radius: 40, intensity: 120, tint: hexToColor("#ffb060") }),
      fx("stylize.vignette", { amount: 40, feather: 60 }),
      fx("stylize.film-grain", { amount: 12, size: 1 }),
    ],
  },
  {
    id: "military-day", label: "Military daylight",
    build: () => [
      fx("color.basic", { contrast: 12, highlights: -15, temperature: 12, saturation: 82 }),
      fx("color.lift-gamma-gain", { lift: [0.005, 0.006, 0, 1], gamma: [0.01, 0.012, -0.01, 1], gain: [0.02, 0.01, -0.03, 1] }),
      fx("stylize.vignette", { amount: 20, feather: 70 }),
    ],
  },
];
