/**
 * @apex/engine — renderer entry point. The desktop app imports the default
 * export as `apex-engine`:
 *
 *   import createEngine from "apex-engine";
 *   const engine = createEngine();
 *   await engine.init({ programCanvas });
 */
import type { CreateEngine, Engine } from "@apex/contract";
import { AudioEngine } from "./audio/audio-engine";
import { RealEngine, type EngineModules } from "./engine/real-engine";
import { createExporter } from "./export/exporter";
import { setOcctWasmUrl } from "./scene/model-loader";
import occtWasm from "occt-import-js/dist/occt-import-js.wasm?url";

const modules: EngineModules = {
  exporter: createExporter,
  scenes: async (ctx) => {
    setOcctWasmUrl(occtWasm);
    const { createSceneModule } = await import("./scene/scene-module");
    return createSceneModule(ctx);
  },
  audio: (ctx) => AudioEngine.create({ ...(ctx.audioContext ? { audioContext: ctx.audioContext } : {}), media: ctx.media, emit: ctx.emit }),
};

const createEngine: CreateEngine = (): Engine => new RealEngine(modules);

export default createEngine;
export { createEngine, RealEngine };
export type { EngineModules };
