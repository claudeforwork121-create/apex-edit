# The contract between the UI half and the engine half

Two Claude accounts build this app and can't talk to each other directly. This file and `packages/contract/src/` are how they stay in sync. **Treat them as law.**

## 1. Folder ownership

- **UI account** writes in `apps/desktop/**` and `packages/engine-stub/**`.
- **Engine account** writes in `packages/engine/**`.
- Neither account edits the other's folders. If you need something from the other side, write it in `docs/REQUESTS.md` (see section 5).

## 2. Contract change rules (`packages/contract/src/**`)

- Changes must be **additive**: new optional fields, new methods, new union members. Never rename, remove, or change the meaning of something that exists.
- Every change gets a dated entry in `docs/CONTRACT-CHANGELOG.md` saying what changed and why.
- Run `npm run typecheck` at the repo root after any contract change. Both halves must still compile.
- Breaking change truly needed? Put it in `docs/REQUESTS.md` and let Charles relay it. Don't make it yourself.

## 3. Git workflow

- Branches: UI account works on `ui`, engine account works on `engine`. `main` is merge-only. The UI account does the integration and the final check.
- Commit small and often, with clear messages. Push at least at the end of every session.
- Before pushing: `npm run typecheck` and `npm test` must pass for your folders.
- Pull `main` at the start of each session to pick up contract changes.

## 4. How the halves connect

### Packages
`packages/engine/package.json` must be named **`@apex/engine`** and export:

| Entry | Export | Runs in |
|---|---|---|
| `@apex/engine` (`src/index.ts`) | `export default createEngine: CreateEngine` | Renderer process |
| `@apex/engine/main` (`src/main/index.ts`) | `export function registerEngineMain(ctx: { ipcMain: Electron.IpcMain; app: Electron.App; engineResourcesDir: string; isDev: boolean }): void` | Electron main process |
| `@apex/engine/preload` (`src/preload/index.ts`) | `export function exposeEngineBridge(contextBridge: Electron.ContextBridge, ipcRenderer: Electron.IpcRenderer): void` | Preload (put your API on `window.apexEngine`) |

The desktop app picks the real engine automatically when `packages/engine/src/index.ts` exists. Set `APEX_ENGINE=stub` to force the fake one.

### Data flow
1. The UI owns the `Project` (zustand + immer, so every edit produces a **new immutable object** with structural sharing).
2. After every edit the UI calls `engine.setProject(project)`. Compare by reference (`===`) to find what changed. Never mutate the project.
3. The engine emits `time`, `state`, `stats`, `meters`, `job`, `warning`, and `error` events. The UI shows them.
4. **The engine assigns media ids** (`importFile` returns the `MediaAsset`). **The UI assigns ids for everything else** (clips, tracks, keyframes, scene objects), using `nanoid`.
5. Keyframed values are evaluated with `evaluate()` from the contract, so both halves always agree on a value.

### Time
Everything is integer **flicks** (`FLICKS_PER_SECOND = 705_600_000`). Never use float seconds in project data. Frame rates are rationals (`{num: 120000, den: 1001}` = 119.88).

### Resources
Native binaries (ffmpeg.exe, ffprobe.exe, and anything else) go in `packages/engine/resources/`. The installer copies that folder to `<install>/resources/engine/`. In main, that folder is `ctx.engineResourcesDir` (in dev it points to `packages/engine/resources/`). Use `npm run fetch-resources -w @apex/engine` to download them; **don't commit binaries** (they're gitignored).

### Local media in the renderer
The desktop app registers an `apex-media://` protocol that streams any local file with HTTP range support. Call `window.apex.mediaUrl(path)` to get a URL for `fetch`, `<video>`, or a WebCodecs demuxer.

## 5. Requests between halves (`docs/REQUESTS.md`)

Format:
```
## [OPEN] <short title> — from UI|ENGINE — <date>
What you need, and why. Proposed API, if any.
```
The receiving side changes `[OPEN]` to `[DONE]` (or `[DECLINED]` with a reason) once it's handled.

## 6. Quality bar (both halves)

- TypeScript strict, zero `any` except at true boundaries (IPC payloads, third-party types), and those get validated.
- `npm run typecheck` and `npm test` are clean before every push.
- No unhandled promise rejections. Every async error either reaches the UI as an `error`/`warning` event or gets handled.
- Unit tests for core logic (decode scheduling, keyframe math, edit operations, export arg building).
- **Performance targets on the RTX 5070:** smooth real-time playback of 4K 120 fps H.264/HEVC/AV1 on a single track. Multi-track 4K holds real time via auto preview downscaling. Export of 4K120 HEVC NVENC runs at real time or faster.
