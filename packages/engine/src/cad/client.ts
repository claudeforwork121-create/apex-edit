/** Engine.cad: talks to the OpenCascade worker. Rebuilds of the same part coalesce (latest wins). */
import type { CadAssemblyItem, CadBuildResult, CadExportFormat, CadExportOptions, CadService, PartDoc, Vec3 } from "@apex/contract";
import type { CadReply, CadRequest } from "./protocol";
import cadWorkerUrl from "./cad.worker.ts?worker&url";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

export function createCadService(): CadService {
  let worker: Worker | null = null;
  let next = 1;
  const pending = new Map<number, Pending>();
  const latest = new Map<string, number>();

  const ensure = (): Worker => {
    if (worker) return worker;
    worker = new Worker(cadWorkerUrl, { type: "module", name: "apex-cad" });
    worker.onmessage = (e: MessageEvent<CadReply>) => {
      const p = pending.get(e.data.id); if (!p) return; pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.result); else p.reject(new Error(e.data.error));
    };
    worker.onerror = (e) => {
      const err = new Error(`CAD kernel stopped: ${e.message || "worker error"}`);
      for (const p of pending.values()) p.reject(err); pending.clear(); worker = null;
    };
    return worker;
  };
  const call = <T,>(msg: DistributiveOmit<CadRequest, "id">, transfer: Transferable[] = []): Promise<T> => {
    const id = next++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      ensure().postMessage({ ...msg, id }, transfer);
    });
  };

  return {
    async rebuild(part: PartDoc): Promise<CadBuildResult> {
      const id = next; latest.set(part.id, id);
      const r = await call<CadBuildResult>({ kind: "rebuild", part });
      if (latest.get(part.id) !== id) throw new Error("superseded");
      return r;
    },
    exportPart: (part: PartDoc, format: CadExportFormat, opts?: CadExportOptions) => call<Uint8Array>({ kind: "export", part, format, ...(opts ? { opts } : {}) }),
    exportAssembly: (items: CadAssemblyItem[], format: CadExportFormat, opts?: CadExportOptions) => call<Uint8Array>({ kind: "exportAssembly", items, format, ...(opts ? { opts } : {}) }),
    measureStep: (data: Uint8Array) => call<{ volume: number; bbox: { min: Vec3; max: Vec3 }; solids: number }>({ kind: "measure", data }),
  };
}
