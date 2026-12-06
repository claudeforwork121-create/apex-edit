/**
 * Map library in the 3D workspace: maps from the library folder (and any folders the user adds),
 * thumbnails, search and tags, the starter set, and spawn points for placing characters and
 * cameras. Every sub-folder of a library folder is one map; its map.json holds the details.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { MediaAsset, ModelObject } from "@apex/contract";
import { useEditor, editingScene } from "../../state/store";
import { engine } from "../../engine";
import { expandArchives } from "../../commands";
import { Icon } from "../../ui/icons";
import { Modal, formatBytes, showContextMenu } from "../../ui/common";
import { baseName, entryFromScan, filterMaps, joinPath, normalizeTags, placeMapInScene, tagCounts, type MapEntry, type MapManifest } from "../../model/maps";
import { moveSelectionToSpawn, spawnFromObject } from "./ground-snap";

const ROOTS_KEY = "mapLibrary.extraRoots";

/** PNG thumbnail of a model file, rendered by the engine (the model is not added to the project). */
async function renderThumbnail(modelPath: string): Promise<Uint8Array | null> {
  const asset = await engine.importFile(modelPath);
  // A closer three-quarter aerial view with sun and shadows; whole-bounds framing makes big maps look tiny.
  const bmp = engine.renderModelPoster
    ? await engine.renderModelPoster(asset.id, 384, 216, { framing: "map" }).catch(() => engine.getThumbnail(asset.id, 0, 216))
    : await engine.getThumbnail(asset.id, 0, 216);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  c.getContext("2d")!.drawImage(bmp, 0, 0);
  bmp.close();
  return new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
}

/** Write a map.json, keeping the model path relative when the model sits in the map folder. */
async function saveManifest(e: MapEntry, patch: Partial<MapManifest>): Promise<void> {
  const m: MapManifest = { ...e.manifest, ...patch };
  if (!m.model && e.modelPath) m.model = e.modelPath.startsWith(e.dir) ? e.modelPath.slice(e.dir.length + 1) : e.modelPath;
  await window.apex.writeTextFile(joinPath(e.dir, "map.json"), JSON.stringify(m, null, 2));
}

const mapObjectFor = (entry: MapEntry, media: MediaAsset[], objects: ModelObject[]): ModelObject | undefined =>
  objects.find((o) => o.isMap && media.find((m) => m.id === o.mediaId)?.path === entry.modelPath);

export function MapsPanel({ tabs }: { tabs: ReactNode }) {
  const [libDir, setLibDir] = useState<string | null>(null);
  const [extra, setExtra] = useState<string[]>([]);
  const [entries, setEntries] = useState<MapEntry[]>([]);
  const [query, setQuery] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<MapEntry | null>(null);
  const [thumbStamp, setThumbStamp] = useState(0);
  const scene = useEditor(editingScene);
  const media = useEditor((s) => s.project.media);
  const toast = useEditor((s) => s.toast);

  const rescan = useCallback(async (roots?: string[]) => {
    if (!window.apex.scanMapLibrary || !window.apex.getMapLibraryDir) return;
    const def = libDir ?? await window.apex.getMapLibraryDir();
    if (!libDir) setLibDir(def);
    const all = [def, ...(roots ?? extra)];
    const scans = await window.apex.scanMapLibrary(all);
    setEntries(scans.map(entryFromScan).filter((e) => e.modelPath));
  }, [libDir, extra]);

  useEffect(() => {
    void (async () => {
      const ex = await window.apex.getSetting<string[]>(ROOTS_KEY, []);
      setExtra(ex);
      await rescan(ex);
    })().catch((err) => toast("error", "Couldn't read the map library", String(err)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shown = useMemo(() => filterMaps(entries, query, tags), [entries, query, tags]);
  const allTags = useMemo(() => tagCounts(entries), [entries]);
  const selected = entries.find((e) => e.dir === sel) ?? null;
  const models = (scene?.objects.filter((o): o is ModelObject => o.kind === "model") ?? []);
  const placedMap = selected ? mapObjectFor(selected, media, models) : undefined;

  const installStarters = async (force = false) => {
    if (!libDir) return;
    setBusy("Building starter maps…");
    try {
      const { installStarterMaps } = await import("../../model/starter-maps/install");
      const installed = new Map<string, number>(force ? [] : entries.filter((e) => e.starter).map((e) => [e.starter!, e.manifest.version ?? 0]));
      const done = await installStarterMaps(libDir, installed, {
        thumbnail: renderThumbnail,
        onProgress: (i, n, name) => setBusy(name ? `Building ${name} (${i + 1} of ${n})…` : "Finishing…"),
      });
      await rescan();
      setThumbStamp(Date.now());
      toast("success", done.length ? `Added ${done.length} starter map${done.length > 1 ? "s" : ""}` : "Starter maps are up to date");
    } catch (err) {
      toast("error", "Couldn't build the starter maps", String((err as Error).message ?? err));
    } finally { setBusy(null); }
  };

  const importMap = async () => {
    if (!libDir) return;
    const caps = engine.getCapabilities().importExtensions;
    const chosen = await window.apex.openFileDialog({ title: "Import map", filters: [{ name: "3D maps", extensions: [...caps.model3d, "zip"] }] });
    if (!chosen.length) return;
    const paths = (await expandArchives(chosen)).filter((p) => caps.model3d.includes((/\.([^.]+)$/.exec(p)?.[1] ?? "").toLowerCase()));
    const modelPath = paths[0];
    if (!modelPath) return;
    const pretty = baseName(chosen[0]!).replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || "Map";
    let name = pretty, n = 2;
    while (entries.some((e) => baseName(e.dir).toLowerCase() === name.toLowerCase())) name = `${pretty} ${n++}`;
    const dir = joinPath(libDir, name.replace(/[<>:"/\\|?*]/g, ""));
    setBusy(`Importing ${name}…`);
    try {
      // The model stays where it is; the library folder points at it.
      await window.apex.writeTextFile(joinPath(dir, "map.json"), JSON.stringify({ name, tags: [], model: modelPath } satisfies MapManifest, null, 2));
      try { const png = await renderThumbnail(modelPath); if (png) await window.apex.writeBinaryFile(joinPath(dir, "thumbnail.png"), png); } catch { /* optional */ }
      await rescan();
      setSel(dir); setThumbStamp(Date.now());
    } catch (err) {
      toast("error", `Couldn't import ${name}`, String((err as Error).message ?? err));
    } finally { setBusy(null); }
  };

  const addFolder = async () => {
    const [dir] = await window.apex.openFileDialog({ title: "Add a folder of maps", directory: true });
    if (!dir || dir === libDir || extra.includes(dir)) return;
    const next = [...extra, dir];
    setExtra(next);
    await window.apex.setSetting(ROOTS_KEY, next);
    await rescan(next);
  };

  const useMap = async (e: MapEntry) => {
    const st = useEditor.getState(), sc = editingScene(st);
    if (!sc || !e.modelPath) return;
    setBusy(`Loading ${e.name}…`);
    try {
      const asset = st.project.media.find((m) => m.path === e.modelPath && m.kind === "model3d") ?? await engine.importFile(e.modelPath);
      let mapId = "";
      st.apply(`Add map ${e.name}`, (d) => {
        if (!d.media.some((m) => m.id === asset.id)) d.media.push(asset);
        const s = d.scenes.find((x) => x.id === sc.id);
        if (s) mapId = placeMapInScene(s, asset, e).mapId;
      });
      st.set({ selectedObjects: mapId ? [mapId] : [] });
      setSel(e.dir);
    } catch (err) {
      toast("error", `Couldn't load ${e.name}`, String((err as Error).message ?? err));
    } finally { setBusy(null); }
  };

  const remakeThumbnail = async (e: MapEntry) => {
    if (!e.modelPath) return;
    setBusy(`Rendering ${e.name}…`);
    try {
      const png = await renderThumbnail(e.modelPath);
      if (png) await window.apex.writeBinaryFile(joinPath(e.dir, "thumbnail.png"), png);
      await rescan(); setThumbStamp(Date.now());
    } catch (err) { toast("error", "Couldn't render a thumbnail", String(err)); } finally { setBusy(null); }
  };

  const addSpawnFromSelection = async (e: MapEntry, map: ModelObject) => {
    const st = useEditor.getState(), sc = editingScene(st);
    const obj = sc?.objects.find((o) => st.selectedObjects.includes(o.id) && o.id !== map.id);
    if (!obj) { toast("warning", "Select a character, camera or empty standing where the spawn should be"); return; }
    const spawn = spawnFromObject(map, obj, st.sceneTime, `Spawn ${e.spawns.length + 1}`);
    if (!spawn) return;
    await saveManifest(e, { spawns: [...e.spawns, spawn] });
    await rescan();
    toast("success", `Saved ${spawn.name} in ${e.name}`);
  };

  const card = (e: MapEntry) => (
    <div key={e.dir} data-testid="map-card" className={`bin-item ${sel === e.dir ? "selected" : ""}`} title={e.description || e.name}
      onClick={() => setSel(e.dir)} onDoubleClick={() => void useMap(e)}
      onContextMenu={(ev) => { setSel(e.dir); showContextMenu(ev, [
        { label: "Add to scene", disabled: !scene, onClick: () => void useMap(e) },
        { label: "Edit name and tags…", onClick: () => setEditing(e) },
        { label: "Render new thumbnail", onClick: () => void remakeThumbnail(e) },
        { label: "Show in folder", onClick: () => void window.apex.showItemInFolder(e.modelPath ?? e.dir) },
      ]); }}>
      <div className="bin-thumb">
        {e.thumbnail ? <img src={`${window.apex.mediaUrl(e.thumbnail)}${thumbStamp ? `?v=${thumbStamp}` : ""}`} alt="" draggable={false} /> : <Icon name="map" size={26} />}
        {e.starter && <span className="kind">Starter</span>}
        {e.sizeBytes > 0 && <span className="badge">{formatBytes(e.sizeBytes)}</span>}
      </div>
      <div className="bin-name">{e.name}</div>
      <div className="bin-meta">{e.tags.slice(0, 4).join(", ") || "No tags"}</div>
    </div>
  );

  const starterCount = entries.filter((e) => e.starter).length;
  return (
    <div className="panel">
      <div className="panel-head">
        {tabs}<span className="spacer" />
        <button className="icon-btn small" title="Import a map (any 3D model or .zip)" onClick={() => void importMap()} disabled={!!busy}><Icon name="import" /></button>
        <button className="icon-btn small" title="Add a folder of maps" onClick={() => void addFolder()}><Icon name="folder" /></button>
        <button className="icon-btn small" title="Map options" onClick={(ev) => showContextMenu(ev, [
          { label: starterCount ? "Update starter maps" : "Add starter maps", onClick: () => void installStarters(false) },
          { label: "Rebuild starter maps", disabled: !starterCount, onClick: () => void installStarters(true) },
          { label: "Open map library folder", disabled: !libDir, onClick: () => void window.apex.openFolder(libDir!) },
          ...extra.map((r) => ({ label: `Remove folder ${baseName(r)}`, onClick: () => { const next = extra.filter((x) => x !== r); setExtra(next); void window.apex.setSetting(ROOTS_KEY, next).then(() => rescan(next)); } })),
          { separator: true },
          { label: "Refresh", onClick: () => void rescan() },
        ])}><Icon name="settings" /></button>
      </div>
      <div className="bin-toolbar">
        <input className="input" placeholder="Search maps" value={query} onChange={(e) => setQuery(e.target.value)} data-testid="maps-search" />
      </div>
      {allTags.length > 0 && (
        <div className="sound-cats">
          {allTags.slice(0, 24).map(({ tag }) => (
            <button key={tag} className={`chip ${tags.includes(tag) ? "active" : ""}`} onClick={() => setTags(tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag])}>{tag}</button>
          ))}
        </div>
      )}
      {busy && <div className="maps-busy"><span className="spinner" />{busy}</div>}
      <div className="panel-body">
        {entries.length === 0 && !busy ? (
          <div className="empty-state">
            <strong>No maps yet</strong><br />Import a map you have the rights to, or add the six starter maps (desert compound, urban street, forest, airfield, interior, beach).<br /><br />
            <button className="btn primary" data-testid="maps-install-starters" onClick={() => void installStarters(false)}><Icon name="map" /> Add starter maps</button>
          </div>
        ) : (
          <div className="bin-grid maps-grid">{shown.map(card)}</div>
        )}
        {entries.length > 0 && shown.length === 0 && <div className="empty-state">No maps match.</div>}
      </div>
      {selected && (
        <div className="maps-detail">
          <div className="maps-detail-head">
            <strong>{selected.name}</strong><span className="spacer" />
            <button className="btn primary" data-testid="map-use" disabled={!scene || !!busy} onClick={() => void useMap(selected)}>Add to scene</button>
          </div>
          {selected.description && <div className="muted maps-desc">{selected.description}</div>}
          <div className="maps-spawns">
            <div className="maps-spawns-head">
              <span className="muted">Spawn points</span><span className="spacer" />
              {placedMap && <button className="btn ghost small" title="Save the selected object's spot as a spawn point in this map" onClick={() => void addSpawnFromSelection(selected, placedMap)}><Icon name="plus" /> From selection</button>}
            </div>
            {selected.spawns.length === 0 && <div className="muted maps-hint">None yet. Add the map to the scene, stand a character where you want one, then save it from the selection.</div>}
            {selected.spawns.map((s, i) => (
              <div key={i} className="maps-spawn-row">
                <Icon name="spawn" /><span className="nm">{s.name}</span>
                <button className="btn ghost small" data-testid="map-spawn-move" disabled={!placedMap} title={placedMap ? "Move the selected characters or cameras here, standing on the ground" : "Add the map to the scene first"}
                  onClick={() => placedMap && moveSelectionToSpawn(placedMap, s)}>Move selection here</button>
              </div>
            ))}
          </div>
        </div>
      )}
      {editing && <EditMapDialog entry={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void rescan(); }} />}
    </div>
  );
}

function EditMapDialog({ entry, onClose, onSaved }: { entry: MapEntry; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(entry.name);
  const [tags, setTags] = useState(entry.tags.join(", "));
  const [description, setDescription] = useState(entry.description);
  const save = async () => {
    await saveManifest(entry, { name: name.trim() || entry.name, tags: normalizeTags(tags.split(",")), ...(description.trim() ? { description: description.trim() } : {}) });
    onSaved();
  };
  return (
    <Modal title="Edit map" onClose={onClose} width={420}
      footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => void save()}>Save</button></>}>
      <div className="form-grid">
        <label>Name</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <label>Tags</label><input className="input" value={tags} placeholder="desert, night, buildings" onChange={(e) => setTags(e.target.value)} />
        <label>Description</label><textarea className="input" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
    </Modal>
  );
}
