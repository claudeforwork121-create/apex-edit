/**
 * Module declarations for bundler (Vite) asset imports used by the renderer part
 * of the engine. Vite resolves these at build time; tsc only needs the shapes.
 */
declare module "*?worker&url" {
  const url: string;
  export default url;
}

declare module "*?url" {
  const url: string;
  export default url;
}

declare module "occt-import-js" {
  const factory: (opts?: object) => Promise<unknown>;
  export default factory;
}
