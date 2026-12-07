/// <reference lib="webworker" />
/** OpenCascade runs here so rebuilds and exports never block the UI. */
import opencascade from "replicad-opencascadejs";
import wasmUrl from "replicad-opencascadejs/wasm?url";
import { exportAssembly, exportPart, initKernel, measureStep, rebuild } from "./kernel";
import type { CadRequest } from "./protocol";

let init: Promise<void> | null = null;
function ready(): Promise<void> {
  init ??= (async () => {
    // Worker-relative URLs don't resolve against the page; make it absolute.
    const url = new URL(wasmUrl, self.location.href).href;
    const oc = await (opencascade as unknown as (o: object) => Promise<unknown>)({ locateFile: () => url, print: () => undefined, printErr: () => undefined });
    initKernel(oc);
  })();
  return init;
}

self.onmessage = async (e: MessageEvent<CadRequest>) => {
  const req = e.data;
  const reply = (r: { ok: true; result: unknown } | { ok: false; error: string }, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage({ id: req.id, ...r }, transfer);
  try {
    await ready();
    if (req.kind === "rebuild") {
      const res = rebuild(req.part);
      const transfer = res.bodies.flatMap((b) => [b.positions.buffer, b.normals.buffer, b.indices.buffer, b.edgeLines.buffer]);
      reply({ ok: true, result: res }, transfer);
    } else if (req.kind === "export") {
      const bytes = await exportPart(req.part, req.format, req.opts);
      reply({ ok: true, result: bytes }, [bytes.buffer]);
    } else if (req.kind === "exportAssembly") {
      const bytes = await exportAssembly(req.items, req.format, req.opts);
      reply({ ok: true, result: bytes }, [bytes.buffer]);
    } else {
      reply({ ok: true, result: await measureStep(req.data) });
    }
  } catch (err) {
    reply({ ok: false, error: err instanceof Error ? err.message : typeof err === "number" ? `OpenCascade error ${err}` : String(err) });
  }
};
