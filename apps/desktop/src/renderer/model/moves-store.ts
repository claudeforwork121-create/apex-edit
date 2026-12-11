/**
 * The My moves library on disk: Documents/Apex Edit/My moves, one file per move plus an index
 * (moves.json) so the list opens without reading every move.
 */
import { useEffect, useState } from "react";
import { entryOf, moveFile, MOVES_DIR, MOVES_INDEX, parseIndex, parseMove, type MoveEntry, type SavedMove } from "./moves";

let dirPromise: Promise<string | null> | null = null;
async function movesDir(): Promise<string | null> {
  dirPromise ??= (async () => {
    const api = window.apex;
    if (!api?.assetLibraryDir) return null;
    const lib = await api.assetLibraryDir();
    return api.pathResolve(lib, "..", MOVES_DIR);
  })().catch(() => null);
  return dirPromise;
}

const listeners = new Set<(l: MoveEntry[]) => void>();
let cache: MoveEntry[] | null = null;

async function readIndex(dir: string): Promise<MoveEntry[]> {
  const p = await window.apex.pathResolve(dir, MOVES_INDEX);
  if (!(await window.apex.fileExists(p))) return [];
  return parseIndex(await window.apex.readTextFile(p).catch(() => null));
}
async function writeIndex(dir: string, list: MoveEntry[]): Promise<void> {
  await window.apex.writeTextFile(await window.apex.pathResolve(dir, MOVES_INDEX), JSON.stringify(list, null, 1));
  cache = list;
  for (const l of listeners) l(list);
}

/** Whether moves can be kept on this computer (the desktop app). */
export async function movesAvailable(): Promise<boolean> { return (await movesDir()) !== null; }

export async function listMoves(): Promise<MoveEntry[]> {
  const dir = await movesDir(); if (!dir) return [];
  cache = await readIndex(dir);
  return cache;
}

export async function loadMove(id: string): Promise<SavedMove | null> {
  const dir = await movesDir(); if (!dir) return null;
  const p = await window.apex.pathResolve(dir, moveFile(id));
  if (!(await window.apex.fileExists(p))) return null;
  return parseMove(await window.apex.readTextFile(p));
}

export async function saveMove(m: SavedMove): Promise<void> {
  const dir = await movesDir(); if (!dir) throw new Error("Moves can only be saved in the desktop app.");
  await window.apex.writeTextFile(await window.apex.pathResolve(dir, moveFile(m.id)), JSON.stringify(m));
  const list = (await readIndex(dir)).filter((e) => e.id !== m.id);
  await writeIndex(dir, [...list, entryOf(m)].sort((a, b) => a.name.localeCompare(b.name)));
}

export async function renameMove(id: string, name: string): Promise<void> {
  const dir = await movesDir(); if (!dir) return;
  const m = await loadMove(id); const nm = name.trim(); if (!m || !nm) return;
  await saveMove({ ...m, name: nm });
}

/** Takes a move out of the library (its file is emptied). */
export async function removeMove(id: string): Promise<void> {
  const dir = await movesDir(); if (!dir) return;
  await writeIndex(dir, (await readIndex(dir)).filter((e) => e.id !== id));
  await window.apex.writeTextFile(await window.apex.pathResolve(dir, moveFile(id)), "").catch(() => undefined);
}

/** The library list, kept up to date as moves are saved, renamed and removed. */
export function useMoves(): { list: MoveEntry[]; loaded: boolean } {
  const [list, setList] = useState<MoveEntry[] | null>(cache);
  useEffect(() => {
    let live = true;
    const l = (x: MoveEntry[]) => { if (live) setList(x); };
    listeners.add(l);
    void listMoves().then((x) => { if (live) setList(x); }).catch(() => { if (live) setList([]); });
    return () => { live = false; listeners.delete(l); };
  }, []);
  return { list: list ?? [], loaded: list !== null };
}
