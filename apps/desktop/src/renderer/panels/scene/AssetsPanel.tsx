/**
 * Assets tab in the 3D workspace: free-licence (CC0 / CC-BY) military models from Sketchfab,
 * downloaded with the user's own API token into the asset library, plus the library itself and
 * a credits list for video descriptions. Age-restricted models and game rips are filtered out.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useEditor, editingScene } from "../../state/store";
import { engine } from "../../engine";
import { addModelToScene } from "../../commands";
import { BUILTIN_PROPS, BUILTIN_PROPS_VERSION, applyPropPhysics, type PropSpec } from "../../model/builtin-props";
import { exportGlb } from "../../model/starter-maps/install";
import { Icon } from "../../ui/icons";
import { showContextMenu } from "../../ui/common";
import { BADGER_REFERENCE, namesItem, type ReferenceItem } from "../../model/badger-reference";
import {
  ALLOWED_LICENSES, ASSET_CATEGORIES, assetFolderName, minFacesFor, creditsText, filterAssets, manifestFor, mergeResults, parseSketchfabModel,
  type AssetEntry, type AssetManifest, type SketchfabResult,
} from "../../model/assets";

const toast = (...a: Parameters<ReturnType<typeof useEditor.getState>["toast"]>) => useEditor.getState().toast(...a);
const groups = [...new Set(ASSET_CATEGORIES.map((c) => c.group))];
const kFaces = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

export function AssetsPanel({ tabs }: { tabs: ReactNode }) {
  const [mode, setMode] = useState<"props" | "library" | "find" | "reference">(() => { const m = localStorage.getItem("assetsMode"); return m === "find" || m === "reference" || m === "library" ? m : "props"; });
  const [refItem, setRefItem] = useState<ReferenceItem | null>(null);
  useEffect(() => { try { localStorage.setItem("assetsMode", mode); } catch { /* storage off */ } }, [mode]);
  const [library, setLibrary] = useState<AssetEntry[]>([]);
  // Ask Apex "Find helicopters" etc.: jump to the Find view on that category.
  const [findKey, setFindKey] = useState(0);
  useEffect(() => {
    const on = (e: Event) => { const d = (e as CustomEvent<{ panel: string; tab: string; sub?: string }>).detail; if (d.panel === "scene" && d.tab === "assets" && d.sub) { setMode("find"); setFindKey((k) => k + 1); } };
    window.addEventListener("apex:open-tab", on);
    return () => window.removeEventListener("apex:open-tab", on);
  }, []);
  const [libDir, setLibDir] = useState<string | null>(null);

  const rescan = useCallback(async () => {
    if (!window.apex.scanAssets) return;
    const list = await window.apex.scanAssets();
    setLibrary(list.flatMap((x) => { try { return [{ ...(JSON.parse(x.manifest) as AssetManifest), dir: x.dir, modelPath: x.modelPath, thumbnail: x.thumbnail }]; } catch { return []; } }));
  }, []);
  useEffect(() => { void rescan(); void window.apex.assetLibraryDir?.().then(setLibDir); }, [rescan]);

  const scene = useEditor((s) => editingScene(s));
  const media = useEditor((s) => s.project.media);
  const used = useMemo(() => library.filter((a) => a.modelPath && media.some((m) => m.path === a.modelPath)), [library, media]);

  const addToScene = async (a: AssetEntry) => {
    if (!a.modelPath) { toast("error", `No model file in ${a.name}`); return; }
    const st = useEditor.getState();
    if (!editingScene(st)) { toast("warning", "Open a 3D scene first"); return; }
    try {
      const asset = st.project.media.find((m) => m.path === a.modelPath && m.kind === "model3d") ?? await engine.importFile(a.modelPath);
      if (!st.project.media.some((m) => m.id === asset.id)) st.apply(`Import ${a.name}`, (d) => { d.media.push(asset); });
      addModelToScene(asset);
    } catch (err) { toast("error", `Couldn't load ${a.name}`, String((err as Error).message ?? err)); }
  };

  const copyCredits = async (list: AssetManifest[], what: string) => {
    if (!list.length) { toast("info", `No ${what} to credit yet`); return; }
    await navigator.clipboard.writeText(creditsText(list));
    toast("success", "Credits copied", `${list.length} model${list.length === 1 ? "" : "s"}. Paste them into your video description; CC-BY models require it.`);
  };

  return (
    <div className="panel assets-panel">
      <div className="panel-head">
        {tabs}<span className="spacer" />
        <button className="icon-btn small" title="Credits and library" onClick={(ev) => showContextMenu(ev, [
          { label: `Copy credits for this project (${used.length})`, onClick: () => void copyCredits(used, "assets in this project") },
          { label: `Copy credits for the whole library (${library.length})`, onClick: () => void copyCredits(library, "assets in the library") },
          { separator: true },
          { label: "Open asset library folder", disabled: !libDir, onClick: () => void window.apex.openFolder(libDir!) },
          { label: "Sketchfab API token…", onClick: () => setMode("find") },
          { label: "Refresh", onClick: () => void rescan() },
        ])}><Icon name="settings" /></button>
      </div>
      <div className="assets-modes">
        <button className={`chip ${mode === "props" ? "active" : ""}`} data-testid="assets-mode-props" onClick={() => setMode("props")} title="Ready-made props, no download or account needed">Built-in props</button>
        <button className={`chip ${mode === "library" ? "active" : ""}`} data-testid="assets-mode-library" onClick={() => setMode("library")}>My assets ({library.length})</button>
        <button className={`chip ${mode === "find" ? "active" : ""}`} data-testid="assets-mode-find" onClick={() => { setRefItem(null); setMode("find"); }}>Find on Sketchfab</button>
        <button className={`chip ${mode === "reference" ? "active" : ""}`} data-testid="assets-mode-reference" onClick={() => setMode("reference")} title="Recognisable military items seen in TheRussianBadger's most-viewed videos">Reference list</button>
      </div>
      {mode === "reference"
        ? <ReferenceView onPick={(it) => { setRefItem(it); setFindKey((k) => k + 1); setMode("find"); }} />
        : mode === "props"
        ? <BuiltinPropsView canAdd={!!scene} />
        : mode === "library"
        ? <LibraryView library={library} canAdd={!!scene} onAdd={addToScene} onFind={() => setMode("find")} />
        : <FindView key={findKey} reference={refItem} library={library} onDownloaded={async (dir) => { await rescan(); const fresh = (await window.apex.scanAssets?.())?.find((x) => x.dir === dir); if (fresh?.modelPath && scene) { try { await addToScene({ ...(JSON.parse(fresh.manifest) as AssetManifest), dir, modelPath: fresh.modelPath, thumbnail: fresh.thumbnail }); } catch { /* reported */ } } }} />}
    </div>
  );
}

function LibraryView({ library, canAdd, onAdd, onFind }: { library: AssetEntry[]; canAdd: boolean; onAdd: (a: AssetEntry) => Promise<void>; onFind: () => void }) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const cats = useMemo(() => [...new Set(library.map((a) => a.category))].sort(), [library]);
  const shown = filterAssets(library, q, cat);
  const selected = library.find((a) => a.dir === sel) ?? null;
  return (
    <>
      <div className="bin-toolbar"><input className="input" placeholder="Search my assets" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} /></div>
      {cats.length > 1 && (
        <div className="sound-cats">
          {cats.map((c) => <button key={c} className={`chip ${cat === c ? "active" : ""}`} onClick={() => setCat(cat === c ? null : c)}>{c}</button>)}
        </div>
      )}
      <div className="panel-body">
        {library.length === 0 ? (
          <div className="empty-state">
            <strong>No assets yet</strong><br />Find free weapons, vehicles, aircraft, gear and props on Sketchfab and they'll land here, ready to drop into scenes.<br /><br />
            <button className="btn primary" onClick={onFind}><Icon name="cube" /> Find assets</button>
          </div>
        ) : (
          <div className="bin-grid maps-grid">
            {shown.map((a) => (
              <div key={a.dir} data-testid="asset-card" className={`bin-item ${sel === a.dir ? "selected" : ""}`} title={`${a.name} by ${a.author}`}
                onClick={() => setSel(a.dir)} onDoubleClick={() => void onAdd(a)}
                onContextMenu={(ev) => { setSel(a.dir); showContextMenu(ev, [
                  { label: "Add to scene", disabled: !canAdd, onClick: () => void onAdd(a) },
                  { label: "Open on Sketchfab", onClick: () => void window.apex.openExternal?.(a.url) },
                  { label: "Copy credit", onClick: () => void navigator.clipboard.writeText(creditsText([a])) },
                  { label: "Show in folder", onClick: () => void window.apex.showItemInFolder(a.modelPath ?? a.dir) },
                ]); }}>
                <div className="bin-thumb">
                  {a.thumbnail ? <img src={window.apex.mediaUrl(a.thumbnail)} alt="" draggable={false} /> : <Icon name="cube" size={26} />}
                  <span className="kind">{a.license === "cc0" ? "CC0" : "CC-BY"}</span>
                </div>
                <div className="bin-name">{a.name}</div>
                <div className="bin-meta">{a.author}</div>
              </div>
            ))}
          </div>
        )}
        {library.length > 0 && shown.length === 0 && <div className="empty-state">No assets match.</div>}
      </div>
      {selected && (
        <div className="maps-detail">
          <div className="maps-detail-head">
            <strong>{selected.name}</strong><span className="spacer" />
            <button className="btn primary" data-testid="asset-use" disabled={!canAdd} onClick={() => void onAdd(selected)}>Add to scene</button>
          </div>
          <div className="muted maps-desc">
            By {selected.author} · {selected.licenseLabel}{ALLOWED_LICENSES[selected.license]?.credit ? " (credit required)" : ""}{selected.faces ? ` · ${kFaces(selected.faces)} triangles` : ""}
          </div>
        </div>
      )}
    </>
  );
}

function FindView({ library, onDownloaded, reference }: { library: AssetEntry[]; onDownloaded: (dir: string) => Promise<void>; reference?: ReferenceItem | null }) {
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [tokenDraft, setTokenDraft] = useState("");
  const [cat, setCat] = useState(() => reference?.category || localStorage.getItem("assetsCategory") || "rifles");
  const [q, setQ] = useState(reference?.q ?? "");
  const [sort, setSort] = useState<"likes" | "staff" | "newest">("likes");
  const [licences, setLicences] = useState<("by" | "cc0")[]>(["by", "cc0"]);
  // Realistic only (default on): hides stylised, low-poly, toy and sci-fi/fantasy models and anything too crude for its category.
  const [realistic, setRealistic] = useState(() => localStorage.getItem("assetsRealistic") !== "off");
  useEffect(() => { try { localStorage.setItem("assetsRealistic", realistic ? "on" : "off"); } catch { /* storage off */ } }, [realistic]);
  const [results, setResults] = useState<SketchfabResult[]>([]);
  const [cursors, setCursors] = useState<Record<string, string | null>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(0);
  const [progress, setProgress] = useState<Record<string, { stage: string; fraction: number }>>({});
  const [sel, setSel] = useState<string | null>(null);
  const reqId = useRef(0);
  const have = useMemo(() => new Set(library.map((a) => a.uid)), [library]);
  const category = ASSET_CATEGORIES.find((c) => c.id === cat) ?? ASSET_CATEGORIES[0]!;

  useEffect(() => { void window.apex.hasSketchfabToken?.().then(setHasToken); }, []);
  useEffect(() => { try { localStorage.setItem("assetsCategory", cat); } catch { /* storage off */ } }, [cat]);
  useEffect(() => window.apex.onAssetProgress?.((p) => setProgress((x) => ({ ...x, [p.uid]: p }))), []);

  const run = useCallback(async (more: boolean) => {
    if (!window.apex.sketchfabSearch) { setError("The asset browser isn't available in this build."); return; }
    const id = ++reqId.current;
    setLoading(true); setError(null);
    try {
      const query = q.trim() ? q.trim() : category.q;
      const pages = await Promise.all(licences.filter((l) => !more || cursors[l]).map(async (license) => {
        const minFaces = realistic ? (reference && q.trim() === reference.q ? reference.minFaces : minFacesFor(category)) : undefined;
        const r = await window.apex.sketchfabSearch!({ q: query, category: q.trim() ? undefined : category.sketchfabCategory, license, sort, cursor: more ? cursors[license] : null, minFaces });
        const parsed = r.results.map((x) => parseSketchfabModel(x, license, minFaces ? { minFaces } : undefined));
        // A reference item must actually be named (a "T-90" search shouldn't show a T-72).
        const named = parsed.map((x) => (x && reference && q.trim() === reference.q && !namesItem(x.text ?? x.name, reference.q) ? null : x));
        return { license, next: r.next, list: named.filter((x): x is SketchfabResult => !!x), dropped: named.filter((x) => !x).length };
      }));
      if (id !== reqId.current) return;
      const merged = mergeResults(pages.map((p) => p.list), sort);
      setResults((prev) => (more ? mergeResults([prev, merged], sort === "newest" ? "newest" : sort) : merged));
      setCursors((c) => ({ ...(more ? c : {}), ...Object.fromEntries(pages.map((p) => [p.license, p.next])) }));
      setHidden((h) => (more ? h : 0) + pages.reduce((n, p) => n + p.dropped, 0));
    } catch (e) {
      if (id === reqId.current) setError(`Couldn't reach Sketchfab: ${(e as Error).message ?? e}`);
    } finally { if (id === reqId.current) setLoading(false); }
  }, [q, category, sort, licences, cursors, realistic]);

  // New search when the category, sort or licences change.
  useEffect(() => { setResults([]); setCursors({}); void run(false); }, [cat, sort, licences.join(), realistic]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveToken = async () => {
    const ok = await window.apex.setSketchfabToken?.(tokenDraft.trim() || null);
    setHasToken(!!ok); setTokenDraft("");
    toast(ok ? "success" : "info", ok ? "Sketchfab token saved" : "Sketchfab token removed", ok ? "It's stored encrypted on this computer." : undefined);
  };

  const download = async (r: SketchfabResult) => {
    if (!hasToken) { toast("warning", "Add your Sketchfab API token first", "Sketchfab → Settings → Password & API, then paste it above."); return; }
    setProgress((x) => ({ ...x, [r.uid]: { stage: "Starting", fraction: 0 } }));
    try {
      const res = await window.apex.sketchfabDownload!({
        uid: r.uid, folder: assetFolderName(r.name, r.uid), category: category.label,
        manifest: JSON.stringify(manifestFor(r, category.label)), thumbnail: r.thumbnail,
      });
      toast("success", `${r.name} downloaded`, ALLOWED_LICENSES[r.license]?.credit ? `CC-BY: credit ${r.author}. Use "Copy credits" in the Assets menu.` : "Public domain (CC0).");
      await onDownloaded(res.dir);
    } catch (e) {
      toast("error", `Couldn't download ${r.name}`, String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    } finally { setProgress((x) => { const n = { ...x }; delete n[r.uid]; return n; }); }
  };

  const selected = results.find((r) => r.uid === sel) ?? null;
  return (
    <>
      {hasToken === false && (
        <div className="assets-token">
          <div className="muted">Downloads use your free Sketchfab API token (Sketchfab → Settings → <a href="#" onClick={(e) => { e.preventDefault(); void window.apex.openExternal?.("https://sketchfab.com/settings/password"); }}>Password &amp; API</a>). Searching works without it.</div>
          <div className="assets-token-row">
            <input className="input" type="password" placeholder="Paste API token" value={tokenDraft} onChange={(e) => setTokenDraft(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") void saveToken(); }} data-testid="sketchfab-token" />
            <button className="btn small primary" disabled={!tokenDraft.trim()} onClick={() => void saveToken()}>Save</button>
          </div>
        </div>
      )}
      <div className="bin-toolbar assets-search">
        <select className="input" value={cat} onChange={(e) => { setQ(""); setCat(e.target.value); }} data-testid="asset-category">
          {groups.map((g) => <optgroup key={g} label={g}>{ASSET_CATEGORIES.filter((c) => c.group === g).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</optgroup>)}
        </select>
        <input className="input" placeholder={`Search, e.g. ${category.q}`} value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") { setResults([]); void run(false); } }} />
      </div>
      <div className="assets-filters">
        <select className="input" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} title="Order">
          <option value="likes">Most liked</option><option value="staff">Staff picks</option><option value="newest">Newest</option>
        </select>
        <label className="assets-lic" title="Hide stylised, low-poly, toy and sci-fi/fantasy models, and models with too little detail to look real" data-testid="assets-realistic">
          <input type="checkbox" checked={realistic} onChange={(e) => setRealistic(e.target.checked)} />Realistic
        </label>
        {(["by", "cc0"] as const).map((l) => (
          <label key={l} className="assets-lic" title={ALLOWED_LICENSES[l]!.credit ? "Free to use with a credit to the author" : "Public domain, no credit needed"}>
            <input type="checkbox" checked={licences.includes(l)} onChange={(e) => setLicences(e.target.checked ? [...licences, l] : licences.filter((x) => x !== l).length ? licences.filter((x) => x !== l) : licences)} />
            {l === "by" ? "CC-BY" : "CC0"}
          </label>
        ))}
      </div>
      <div className="panel-body">
        {error && <div className="empty-state">{error}</div>}
        {!error && results.length === 0 && !loading && <div className="empty-state">Nothing found. Try another search.</div>}
        <div className="bin-grid maps-grid">
          {results.map((r) => {
            const p = progress[r.uid];
            return (
              <div key={r.uid} data-testid="sketchfab-card" className={`bin-item ${sel === r.uid ? "selected" : ""}`} title={`${r.name} by ${r.author}`}
                onClick={() => setSel(r.uid)} onDoubleClick={() => { if (!have.has(r.uid)) void download(r); }}>
                <div className="bin-thumb">
                  {r.thumbnail ? <img src={r.thumbnail} alt="" draggable={false} referrerPolicy="no-referrer" /> : <Icon name="cube" size={26} />}
                  <span className="kind">{r.license === "cc0" ? "CC0" : "CC-BY"}</span>
                  {r.faces > 0 && <span className="badge">{kFaces(r.faces)}</span>}
                  {p && <div className="asset-progress"><div style={{ width: `${Math.round(p.fraction * 100)}%` }} /></div>}
                </div>
                <div className="bin-name">{r.staffPick ? "★ " : ""}{r.name}</div>
                <div className="bin-meta">{have.has(r.uid) ? "In your library" : r.author}</div>
              </div>
            );
          })}
        </div>
        {loading && <div className="maps-busy"><span className="spinner" />Searching Sketchfab…</div>}
        {!loading && results.length > 0 && Object.values(cursors).some(Boolean) && (
          <button className="btn" style={{ width: "100%", marginTop: 6 }} onClick={() => void run(true)}>Load more</button>
        )}
        {hidden > 0 && <div className="muted assets-note">{hidden} hidden: age-restricted, not CC0/CC-BY, likely taken from a commercial game{realistic ? ", or not realistic (stylised, low-poly, toy, sci-fi or too little detail)" : ""}.</div>}
      </div>
      {selected && (
        <div className="maps-detail">
          <div className="maps-detail-head">
            <strong>{selected.name}</strong><span className="spacer" />
            {have.has(selected.uid)
              ? <button className="btn" disabled>In your library</button>
              : <button className="btn primary" data-testid="asset-download" disabled={!!progress[selected.uid]} onClick={() => void download(selected)}>{progress[selected.uid] ? `${progress[selected.uid]!.stage}…` : "Download"}</button>}
          </div>
          <div className="muted maps-desc">
            By {selected.author} · {ALLOWED_LICENSES[selected.license]!.label}{ALLOWED_LICENSES[selected.license]!.credit ? " (credit required)" : ""}
            {selected.faces ? ` · ${kFaces(selected.faces)} triangles` : ""}{selected.rigged ? " · rigged" : ""}{selected.animated ? " · animated" : ""}
            {" · "}<a href="#" onClick={(e) => { e.preventDefault(); void window.apex.openExternal?.(selected.url); }}>View on Sketchfab</a>
          </div>
        </div>
      )}
    </>
  );
}

function ReferenceView({ onPick }: { onPick: (it: ReferenceItem) => void }) {
  const [q, setQ] = useState("");
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = BADGER_REFERENCE.filter((it) => words.every((w) => `${it.name} ${it.q}`.toLowerCase().includes(w)));
  const groupOf = (it: ReferenceItem) => ASSET_CATEGORIES.find((c) => c.id === it.category)?.label ?? it.category;
  const groupsShown = [...new Set(shown.map(groupOf))];
  return (
    <>
      <div className="bin-toolbar"><input className="input" placeholder="Search the reference list" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} /></div>
      <div className="muted assets-note" style={{ padding: "0 8px 6px" }}>{BADGER_REFERENCE.length} recognisable vehicles, aircraft, weapons, gear and props from TheRussianBadger's most-viewed videos. Click one to find realistic free models of it.</div>
      <div className="panel-body">
        {groupsShown.map((g) => (
          <div key={g} className="ref-group">
            <div className="ref-head">{g}</div>
            {shown.filter((it) => groupOf(it) === g).map((it) => (
              <button key={it.name} className="ref-item" data-testid="reference-item" onClick={() => onPick(it)}
                title={it.verified ? `Realistic free models found (checked Dec 7, 2026)` : "No realistic free model found yet; search anyway"}>
                <span className="nm">{it.name}</span><span className="spacer" />
                <span className={`ref-badge ${it.verified ? "ok" : "none"}`}>{it.verified ? "Models found" : "None yet"}</span>
              </button>
            ))}
          </div>
        ))}
        {!shown.length && <div className="empty-state">Nothing matches.</div>}
      </div>
    </>
  );
}


/** Built-in props: written to the asset library once, then imported and dropped into the scene. */
function BuiltinPropsView({ canAdd }: { canAdd: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const add = async (spec: PropSpec) => {
    const st = useEditor.getState(); const sc = editingScene(st);
    if (!sc) { toast("warning", "Open a 3D scene first"); return; }
    setBusy(spec.id);
    try {
      const dir = await window.apex.assetLibraryDir?.(); if (!dir) throw new Error("No asset library folder");
      const file = await window.apex.pathResolve(dir, "Built-in props", `${spec.id}-v${BUILTIN_PROPS_VERSION}.glb`);
      if (!(await window.apex.fileExists(file))) { const bytes = await exportGlb(spec.build()); await window.apex.writeBinaryFile(file, bytes); }
      const asset = st.project.media.find((m) => m.path === file && m.kind === "model3d") ?? await engine.importFile(file);
      if (!st.project.media.some((m) => m.id === asset.id)) st.apply(`Import ${spec.label}`, (d) => { d.media.push(asset); });
      addModelToScene(asset);
      const id = useEditor.getState().selectedObjects[0];
      if (id && spec.physics) useEditor.getState().apply(`${spec.label} physics`, (d) => { const o = d.scenes.find((x) => x.id === sc.id)?.objects.find((x) => x.id === id); if (o?.kind === "model") { o.name = spec.label; applyPropPhysics(o, spec); } });
    } catch (err) { toast("error", `Couldn't add ${spec.label}`, String((err as Error).message ?? err)); }
    finally { setBusy(null); }
  };
  const byGroup = [...new Set(BUILTIN_PROPS.map((p) => p.group))];
  return (
    <div style={{ padding: 8, overflow: "auto" }}>
      <div className="muted" style={{ fontSize: 11, marginBottom: 6 }}>Made in the app: no download or account. Each comes with physics set up (throw it, knock it over, squash the soft ones). Sizes are real-world.</div>
      {byGroup.map((g) => (
        <div key={g} style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 600, margin: "4px 0" }}>{g}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
            {BUILTIN_PROPS.filter((p) => p.group === g).map((p) => (
              <button key={p.id} className="btn" data-testid={`prop-${p.id}`} disabled={!canAdd || busy !== null} title={p.physics?.soft ? "Soft body" : p.physics?.rigid ? (p.physics.rigid.type === "kinematic" ? "Moves with keyframes, pushes things" : "Rigid body") : "Static (walls, cover)"} onClick={() => void add(p)}>{busy === p.id ? "Adding…" : p.label}</button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
