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

const modules: EngineModules = {
  exporter: createExporter,
  audio: (ctx) => AudioEngine.create({ ...(ctx.audioContext ? { audioContext: ctx.audioContext } : {}), media: ctx.media, emit: ctx.emit }),
};

const createEngine: CreateEngine = (): Engine => new RealEngine(modules);

export default createEngine;
export { createEngine, RealEngine };
export type { EngineModules };
