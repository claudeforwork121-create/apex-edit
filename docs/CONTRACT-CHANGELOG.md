# Contract changelog

## 2026-12-05 — v1 (UI account)
Initial contract: time model (flicks), project model (sequences, tracks, clips, effects, transitions, 3D scenes), Engine API, SceneViewport, ApexBridge, keyframe evaluation.

## 2026-12-05 — UI account
Added `ApexBridge.writeBinaryFile(path, data)` (additive) for exporting still frames.
Added `ApexBridge.askSaveChanges(name)` (additive) for a native Save / Don't Save / Cancel prompt.
Added `ApexBridge.getDefaultExportDir()` (additive).
