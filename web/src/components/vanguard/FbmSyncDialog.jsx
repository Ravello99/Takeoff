// Vanguard: "Update from myFBM" — the server signs in to myFBM, reads the
// saved list (Settings → myFBM), and every item comes back here matched to
// the price list for review. Materials the list doesn't have can then be
// searched on myFBM one by one; the matches come back as suggestions.
// Nothing is saved until Apply.
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/vanguardApi.js";
import { money } from "../../lib/materialCatalog.js";
import { matchFbm, applyFbm, missingMaterials, searchQuery, rankSearch } from "../../lib/fbmMatch.js";

const HOW = { fbm: "linked before", sku: "same SKU", name: "same name", guess: "best guess — check" };
const MAX_SEARCH = 60;

export default function FbmSyncDialog({ lib, newId, usedIds = null, onApply, onClose }) {
  const [job, setJob] = useState(null);          // the server's current run
  const [listJob, setListJob] = useState(null);  // the list read, kept while a search runs
  const [err, setErr] = useState("");
  const [code, setCode] = useState("");
  const [debug, setDebug] = useState(null);
  const [choice, setChoice] = useState({});      // FBM sku → material id | "new" | "" (skip)
  const [searchSel, setSearchSel] = useState(null);   // material ids to search for
  const [pick, setPick] = useState({});          // material id → FBM sku | "" (none)
  const timer = useRef(0);

  const poll = () => api("GET", "/api/fbm/sync").then((j) => {
    setJob(j);
    if (j.state === "done" && j.mode !== "search") setListJob(j);
    if (j.state === "running" || j.state === "needs_code") timer.current = window.setTimeout(poll, 1500);
  }, (e) => setErr(e.message));
  const startList = () => {
    setErr(""); setDebug(null); setChoice({}); setListJob(null);
    api("POST", "/api/fbm/sync").then((j) => { setJob(j); timer.current = window.setTimeout(poll, 1200); }, (e) => setErr(e.message));
  };
  const startSearch = (ids) => {
    setErr(""); setDebug(null); setPick({});
    const byId = new Map(lib.map((m) => [m.id, m]));
    const queries = ids.slice(0, MAX_SEARCH).map((id) => ({ id, q: searchQuery(byId.get(id)) })).filter((q) => q.q);
    api("POST", "/api/fbm/search", { json: { queries } }).then((j) => { setJob(j); timer.current = window.setTimeout(poll, 1200); }, (e) => setErr(e.message));
  };
  useEffect(() => {
    // pick up a run already under way (or a recent result), else read the list
    api("GET", "/api/fbm/sync").then((j) => {
      const recent = j.state === "done" && j.finished && Date.now() / 1000 - j.finished < 600;
      if (j.state === "running" || j.state === "needs_code") { setJob(j); timer.current = window.setTimeout(poll, 1200); }
      else if (recent) { setJob(j); if (j.mode !== "search") setListJob(j); }
      else startList();
    }, (e) => setErr(e.message));
    return () => window.clearTimeout(timer.current);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  // ── the list read ──
  const rows = useMemo(() => (listJob ? matchFbm(lib, listJob.items || []) : []), [listJob, lib]);
  const pickOf = (r) => (r.item.sku in choice ? choice[r.item.sku] : r.id || "");
  const decided = rows.map((r) => ({ item: r.item, id: pickOf(r) }));
  const takenIds = new Set(decided.map((d) => d.id).filter((id) => id && id !== "new"));
  const missing = useMemo(() => missingMaterials(lib, takenIds, usedIds && usedIds.size ? usedIds : null),
    [lib, usedIds, decided.map((d) => d.id).join("|")]);   // eslint-disable-line react-hooks/exhaustive-deps
  const sel = searchSel || new Set(missing.slice(0, MAX_SEARCH).map((m) => m.id));

  // ── the search ──
  const searching = job?.mode === "search";
  const found = searching ? job.results || {} : {};
  const ranked = useMemo(() => {
    const out = {};
    for (const [id, items] of Object.entries(found)) { const m = lib.find((x) => x.id === id); if (m) out[id] = rankSearch(m, items); }
    return out;
  }, [found, lib]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pickFor = (id) => (id in pick ? pick[id] : ranked[id]?.[0] && ranked[id][0].score >= 60 ? ranked[id][0].sku : "");
  const searchDecided = Object.keys(ranked).map((id) => {
    const sku = pickFor(id);
    const item = sku && ranked[id].find((x) => x.sku === sku);
    return item ? { item, id } : null;
  }).filter(Boolean);

  // ── apply both ──
  const all = [...decided, ...searchDecided];
  const priceChanges = all.filter((d) => d.id && d.id !== "new" && Number(lib.find((m) => m.id === d.id)?.unit_cost) !== Number(d.item.unit_cost)).length;
  const adds = all.filter((d) => d.id === "new").length;
  const links = all.filter((d) => d.id && d.id !== "new" && lib.find((m) => m.id === d.id)?.fbm_sku !== d.item.sku).length;

  const sendCode = (e) => {
    e.preventDefault();
    api("POST", "/api/fbm/code", { json: { code } }).then(() => { setCode(""); window.clearTimeout(timer.current); poll(); }, (e2) => setErr(e2.message));
  };
  const showDebug = () => api("GET", "/api/fbm/debug").then(setDebug, (e) => setErr(e.message));
  const sorted = [...rows].sort((a, b) => (a.id ? 1 : 0) - (b.id ? 1 : 0) || (a.how === "guess" ? -1 : 0) - (b.how === "guess" ? -1 : 0));
  const toggle = (id) => setSearchSel(() => { const n = new Set(sel); n.has(id) ? n.delete(id) : n.add(id); return n; });

  return (
    <div className="vp-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="vp-dialog vm-import" role="dialog" aria-label="Update prices from myFBM" style={{ width: "min(980px, 96vw)" }}>
        <header><h2>Update prices from myFBM</h2><button className="vp-x" onClick={onClose} aria-label="Close">×</button></header>
        {err && <p className="vp-error">{err}</p>}

        {(job?.state === "running" || (!job && !err)) && (
          <p className="vp-small">⏳ {job?.step || "Starting"}… <span className="vp-muted">{searching ? `(${Object.keys(found).length} of ${job.total || "?"} searched)` : "(signing in and reading your list takes up to a minute)"}</span></p>
        )}

        {job?.state === "needs_code" && (
          <form onSubmit={sendCode} className="vp-form">
            <p className="vp-small">{job.prompt || "myFBM sent a sign-in code."} Enter it here — it's only asked for when myFBM wants it again.</p>
            <div className="vp-row">
              <input autoFocus inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code" style={{ maxWidth: 160 }} aria-label="Sign-in code" />
              <button className="vp-btn vp-primary" disabled={!code.trim()}>Send code</button>
            </div>
          </form>
        )}

        {job?.state === "error" && (
          <div>
            <p className="vp-error">{job.error}</p>
            {job.lists?.length > 0 && <p className="vp-small vp-muted">Lists seen on the page: {job.lists.join(" · ")}. Put the exact list name under Settings → myFBM.</p>}
            <div className="vp-row">
              <button className="vp-btn" onClick={showDebug}>Show what the page looked like</button>
              {!searching && missing.length > 0 && <button className="vp-btn" onClick={() => startSearch([...sel])}>Search myFBM for {Math.min(sel.size, MAX_SEARCH)} materials instead</button>}
              <button className="vp-btn vp-primary" onClick={searching ? () => startSearch([...sel]) : startList}>Try again</button>
            </div>
            {debug && (debug.image ? <img src={debug.image} alt="myFBM page when it stopped" style={{ width: "100%", border: "1px solid var(--line, #ddd)", marginTop: 8 }} /> : <p className="vp-small vp-muted">No screenshot was saved.</p>)}
            {debug?.note && <pre className="vp-small" style={{ whiteSpace: "pre-wrap" }}>{debug.note}</pre>}
          </div>
        )}

        <div className="vm-review" style={{ maxHeight: "60vh" }}>
          {listJob && rows.length > 0 && (<>
            <h3 style={{ margin: "6px 0" }}>On your list{listJob.list ? ` “${listJob.list}”` : ""} ({rows.length})</h3>
            <p className="vp-small vp-muted">Matched by the FBM number saved the first time you link an item, then by SKU or name. Pick a material for anything unmatched — next time it matches by itself.</p>
            <table className="vm-table"><thead><tr>
              <th>myFBM item</th><th className="vm-num">FBM price</th><th>Your material</th><th className="vm-num">Now</th>
            </tr></thead><tbody>
              {sorted.map((r) => {
                const p = pickOf(r);
                const m = p && p !== "new" ? lib.find((x) => x.id === p) : null;
                return (
                  <tr key={r.item.sku} className={!p ? "vp-muted" : ""}>
                    <td><strong>{r.item.name || "(no description)"}</strong><small>FBM #{r.item.sku}{r.item.unit ? ` · per ${r.item.unit}` : ""}</small></td>
                    <td className="vm-num"><strong>{money(r.item.unit_cost)}</strong></td>
                    <td>
                      <select value={p} onChange={(e) => setChoice((c) => ({ ...c, [r.item.sku]: e.target.value }))} style={{ maxWidth: 330, font: "inherit" }} aria-label={`Material for ${r.item.name}`}>
                        <option value="">— skip —</option>
                        <option value="new">+ Add as a new material</option>
                        {r.id && !r.candidates.some((c) => c.id === r.id) && <option value={r.id}>{lib.find((x) => x.id === r.id)?.name}</option>}
                        {r.candidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                        <optgroup label="All materials">{lib.map((x) => <option key={`all-${x.id}`} value={x.id}>{x.name}</option>)}</optgroup>
                      </select>
                      {p === r.id && r.how && <small>{HOW[r.how]}</small>}
                      {m && r.unitWarn && p === r.id && <small className="vm-up">FBM prices per {r.item.unit}, yours is per {m.unit} — check before applying</small>}
                    </td>
                    <td className="vm-num vp-muted">{m ? (m.unit_cost == null ? "—" : money(m.unit_cost)) : ""}</td>
                  </tr>
                );
              })}
            </tbody></table>
          </>)}

          {/* materials the list doesn't have */}
          {!searching && job?.state !== "running" && job?.state !== "needs_code" && missing.length > 0 && (listJob || job?.state === "error") && (
            <div style={{ marginTop: 12 }}>
              <h3 style={{ margin: "6px 0" }}>Not on your myFBM list ({missing.length})</h3>
              <p className="vp-small vp-muted">The server can search myFBM for each of these (one search at a time, about 5 seconds each) and suggest the closest products with your price. {missing.length > MAX_SEARCH ? `Up to ${MAX_SEARCH} per run.` : ""}</p>
              <div style={{ columns: 2, fontSize: 13 }}>
                {missing.map((m) => (
                  <label key={m.id} className="vp-check" style={{ display: "block", breakInside: "avoid" }}>
                    <input type="checkbox" checked={sel.has(m.id)} onChange={() => toggle(m.id)} /> {m.name}{m.unit_cost == null ? <span className="vm-up"> · no price</span> : null}
                  </label>
                ))}
              </div>
              <div className="vp-row"><button className="vp-btn" disabled={!sel.size} onClick={() => startSearch([...sel])}>Search myFBM for {Math.min(sel.size, MAX_SEARCH)} material{sel.size === 1 ? "" : "s"}</button></div>
            </div>
          )}

          {searching && Object.keys(ranked).length > 0 && (
            <div style={{ marginTop: 12 }}>
              <h3 style={{ margin: "6px 0" }}>Found on myFBM</h3>
              <p className="vp-small vp-muted">The closest products for each material. Check sizes and units — then add the ones you buy to your myFBM list, so the list read keeps them current.</p>
              <table className="vm-table"><thead><tr><th>Your material</th><th className="vm-num">Now</th><th>myFBM suggestion</th></tr></thead><tbody>
                {Object.keys(ranked).map((id) => {
                  const m = lib.find((x) => x.id === id);
                  const opts = ranked[id];
                  return (
                    <tr key={id} className={!pickFor(id) ? "vp-muted" : ""}>
                      <td><strong>{m?.name}</strong><small>searched “{searchQuery(m || {})}”</small></td>
                      <td className="vm-num vp-muted">{m?.unit_cost == null ? "—" : money(m.unit_cost)}</td>
                      <td>{opts.length ? (
                        <select value={pickFor(id)} onChange={(e) => setPick((p) => ({ ...p, [id]: e.target.value }))} style={{ maxWidth: 420, font: "inherit" }} aria-label={`myFBM product for ${m?.name}`}>
                          <option value="">— none of these —</option>
                          {opts.map((o) => <option key={o.sku} value={o.sku}>{money(o.unit_cost)}{o.unit ? `/${o.unit}` : ""} · {o.name || "(no description)"} · #{o.sku}</option>)}
                        </select>
                      ) : <span className="vp-muted vp-small">Nothing found</span>}</td>
                    </tr>
                  );
                })}
              </tbody></table>
            </div>
          )}
        </div>

        {(listJob || (searching && job?.state === "done")) && (
          <div className="vp-row">
            <button className="vp-btn vp-ghost" onClick={onClose}>Cancel</button>
            {!searching && <button className="vp-btn" onClick={startList}>Read the list again</button>}
            <button className="vp-btn vp-primary" disabled={!priceChanges && !adds && !links}
              onClick={() => onApply(applyFbm(lib, all, newId))}>
              Apply {priceChanges} price change{priceChanges === 1 ? "" : "s"}{adds ? ` + ${adds} new` : ""}{links && !priceChanges ? ` (link ${links})` : ""}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
