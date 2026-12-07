import type { CadAssemblyItem, CadExportFormat, CadExportOptions, PartDoc } from "@apex/contract";

export type CadRequest =
  | { id: number; kind: "rebuild"; part: PartDoc }
  | { id: number; kind: "export"; part: PartDoc; format: CadExportFormat; opts?: CadExportOptions }
  | { id: number; kind: "measure"; data: Uint8Array }
  | { id: number; kind: "exportAssembly"; items: CadAssemblyItem[]; format: CadExportFormat; opts?: CadExportOptions };

export type CadReply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };
