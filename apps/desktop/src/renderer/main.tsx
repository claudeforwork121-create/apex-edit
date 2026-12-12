import { engine } from "./engine";
import { useLayout } from "./state/layout";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { useEditor } from "./state/store";
import { run, importPaths, addAssetToTimeline } from "./commands";
import "./styles.css";
import { installErrorLog } from "./model/help/error-log";
installErrorLog();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Debug/automation handle (used by the smoke test and handy in DevTools).
(window as unknown as { __apex: unknown }).__apex = { store: useEditor, layout: useLayout, run, engine, importPaths, addAssetToTimeline, kit: () => import("./model/smoke-kit") };
