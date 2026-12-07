import type { CadExportFormat, CadExportOptions, PartDoc } from "@apex/contract";

export type CadRequest =
  | { id: number; kind: "rebuild"; part: PartDoc }
  | { id: number; kind: "export"; part: PartDoc; format: CadExportFormat; opts?: CadExportOptions }
  | { id: number; kind: "measure"; data: Uint8Array };

export type CadReply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };
