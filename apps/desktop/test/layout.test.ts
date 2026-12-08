import { describe, expect, it } from "vitest";

// Plain in-memory stand-ins (no DOM in these tests).
const mem = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, String(v)), removeItem: (k: string) => void mem.delete(k), key: (i: number) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };
const props = new Map<string, string>();
const document = { documentElement: { dataset: {} as Record<string, string>, style: { setProperty: (k: string, v: string) => void props.set(k, v), removeProperty: (k: string) => void props.delete(k), getPropertyValue: (k: string) => props.get(k) ?? "", colorScheme: "", zoom: "" } } } as unknown as Document;
const { applyLook, BUILTIN_LAYOUTS, DEFAULT_UI, useLayout } = await import("../src/renderer/state/layout");

describe("layout and customization", () => {
  it("sections change mode and persist", () => {
    useLayout.getState().setMode("inspector", "minimized");
    expect(useLayout.getState().sections.inspector.mode).toBe("minimized");
    expect(JSON.parse(localStorage.getItem("apex:layout")!).sections.inspector.mode).toBe("minimized");
    useLayout.getState().setMode("inspector", "docked");
  });
  it("saves and applies layouts with splitter sizes", () => {
    localStorage.setItem("split:inspector", "412");
    useLayout.getState().setMode("timeline", "closed");
    useLayout.getState().saveLayout("Mine", "edit");
    const mine = useLayout.getState().saved.find((l) => l.name === "Mine")!;
    expect(mine.splits.inspector).toBe(412);
    useLayout.getState().applyLayout(BUILTIN_LAYOUTS[0]!);
    expect(useLayout.getState().sections.timeline.mode).toBe("docked");
    expect(localStorage.getItem("split:inspector")).toBe("330");
    const rev = useLayout.getState().rev;
    useLayout.getState().applyLayout(mine);
    expect(useLayout.getState().sections.timeline.mode).toBe("closed");
    expect(useLayout.getState().rev).toBe(rev + 1);
    useLayout.getState().deleteLayout("Mine");
    expect(useLayout.getState().saved.some((l) => l.name === "Mine")).toBe(false);
  });
  it("applies theme, accent, size and spacing to a document", () => {
    applyLook(document, { ...DEFAULT_UI, theme: "light", accent: "#ff8800", scale: 1.2, density: "roomy" });
    const st = document.documentElement.style;
    expect(st.getPropertyValue("--bg-1")).toBe("#f3f3f3");
    expect(st.getPropertyValue("--accent")).toBe("#ff8800");
    expect(document.documentElement.dataset.density).toBe("roomy");
    applyLook(document, DEFAULT_UI);
    expect(st.getPropertyValue("--bg-1")).toBe("");
  });
});
