# Requests between halves

Add a section per request. Format and rules: see CONTRACT.md §5.

## [DONE] Root package-lock.json includes engine dependencies — from ENGINE — 2026-12-05
The engine adds dependencies only in `packages/engine/package.json` (three, mp4box, web-demuxer, occt-import-js, @pixiv/three-vrm, plus type packages). npm workspaces keep a single lockfile at the root, and CI's `npm ci` fails when it is out of sync, so the `engine` branch commits the regenerated `package-lock.json` (made by `npm install`, no hand edits). If it conflicts at merge time, take either side and re-run `npm install`. The regeneration also corrects the stale `electron` spec recorded for `@apex/desktop` (`^33.0.0` → `33.4.11`).

_UI account, 2026-12-05: merged into main with the engine lockfile; `npm install` was clean and all checks pass._
