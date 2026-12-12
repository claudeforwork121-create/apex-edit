# Motion capture stage 0: interface between the engine and UI accounts

Engine account owns: `apps/desktop/src/renderer/model/{mannequin,retarget,moves}.ts`, `packages/engine/**`, `packages/contract/**`.
UI account builds the panels on top of these signatures. Stubs are committed now (they return `{ error }`); real code replaces them without changing signatures.

## Contract (packages/contract/src/project.ts)
- `ModelObject.follow?: FollowLink` — live link: `{ sourceId, map?, range?, parts?, offset?, inPlace?, proportion? }`. The scene graph retargets every frame while set. "Bake and unlink" = `bakeFollow(...)`.
- `ModelObject.boneMap?: BoneMap` — saved per model (target bone → source bone, `null` = leave alone). Save edits from the mapping table here; pass it as `opts.map`.
- `ModelObject.mannequin?: { height, build }` — set on mannequin objects (height in m 1.5–2.1, build 0 slim … 1 broad). Editing these reshapes it live.
- `Project.moves?: Move[]` — My moves. `Move = { id, name, duration (flicks), poses, root?, face?, loop?, createdAt }`.
- `RetargetOptions` / `RetargetParts { body, hands, face }`.

## Functions
`model/mannequin.ts`
- `addMannequin(sceneId, { height?, build?, at? }) → Promise<objectId | { error }>` — adds the asset (once) and the object, selected.

`model/retarget.ts`
- `autoMap(targetBones, sourceBones) → { map, missing }` — `missing` = target core bones with no partner (show highlighted).
- `retarget(src, srcBones, dst, dstBones, opts) → { keys } | { error }` — mutates `dst`; call inside `apply(label, d => …)` on the draft objects.
- `bakeFollow(dst, dstBones, src, srcBones) → { keys } | { error }` — bakes and removes `dst.follow`.

`model/moves.ts`
- `captureMove(obj, bones, [t0, t1], name) → Move | { error }` — push the result to `project.moves`.
- `applyMove(move, obj, bones, t, { speed?, exaggeration?, repeat?, inPlace? }) → keys | { error }` — inside one `apply`.
- `moveSeconds(move, opts) → seconds`.

Bones come from `asset.model.bones` (as the Actions section used). Errors are plain sentences for a toast.
