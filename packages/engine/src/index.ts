/**
 * @apex/engine — renderer entry point. The desktop app imports the default
 * export as `apex-engine`:
 *
 *   import createEngine from "apex-engine";
 *   const engine = createEngine();
 *   await engine.init({ programCanvas });
 */
import type { CreateEngine, Engine } from "@apex/contract";
import { RealEngine, type EngineModules } from "./engine/real-engine";

const modules: EngineModules = {};

const createEngine: CreateEngine = (): Engine => new RealEngine(modules);

export default createEngine;
export { createEngine, RealEngine };
export type { EngineModules };
