// Vanguard: "Update from myFBM" — the server signs in to myFBM, reads the
// saved list (Settings → myFBM), and every item comes back here matched to
// the price list for review. Nothing is saved until Apply.
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/vanguardApi.js";
import { money } from "../../lib/materialCatalog.js";
import { matchFbm, applyFbm } from "../../lib/fbmMatch.js";

const HOW = { fbm: "linked before", sku: "same SKU", name: "same name", guess: "best guess — check" };

export default function FbmSyncDialog({ lib, newId, onApply, onClose }) {
  const [job, setJob] = useState(null);
  const [err, setErr] = useState("");
  const [code, setCode] = useState("");
  const [debug, setDebug] = useState(null);
  const [choice, setChoice] = useState({});   // item sku → material id | "new" | "" (skip)
  const timer = useRef(0);

  const poll = () => api("GET", "/api/fbm/sync").then((j) => {
    setJob(j);
    if (j.state === "running" || j.state === "needs_code") timer.current = window.setTimeout(poll, 1500);
  }, (e) => setErr(e.message));
  const start = () => {
    setErr(""); setDebug(null); setChoice({});
    api("POST", "/api/fbm/sync").then((j) => { setJob(j); timer.current = window.setTimeout(poll, 1200); }, (e) => setErr(e.message));
  };
  useEffect(() => {
    // pick up a run already under way (or its result), else start one
    api("GET", "/api/fbm/sync").then((j) => {
      const fresh = j.state === "done" && j.finished && Date.now() / 1000 - j.finished < 600;
      if (j.state === "running" || j.state === "needs_code") { setJob(j); timer.current = window.setTimeout(poll, 1200); }
      else if (fresh) setJob(j);
      else start();
    }, (e) => setErr(e.message));
    return () => window.clearTimeout(timer.current);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => (job?.state === "done" ? matchFbm(lib, job.items || []) : []), [job, lib]);
  const pickOf = (r) => (r.item.sku in choice ? choice[r.item.sku] : r.id || "");
  const decided = rows.map((r) => ({ item: r.item, id: pickOf(r) }));
  const changes = decided.filter((d) => d.id && d.id !== "new" && Number(lib.find((m) => m.id === d.id)?.unit_cost) !== Number(d.item.unit_cost)).length;
  const adds = decided.filter((d) => d.id === "new").length;
  const links = decided.filter((d, i) => d.id && d.id !== "new" && lib.find((m) => m.id === d.id)?.fbm_sku !== rows[i].item.sku).length;

  const sendCode = (e) => {
    e.preventDefault();
    api("POST", "/api/fbm/code", { json: { code } }).then(() => { setCode(""); window.clearTimeout(timer.current); poll(); }, (e2) => setErr(e2.message));
  };
  const showDebug = () => api("GET", "/api/fbm/debug").then(setDebug, (e) => setErr(e.message));
  const sorted = [...rows].sort((a, b) => (a.id ? 1 : 0) - (b.id ? 1 : 0) || (a.how === "guess" ? -1 : 0) - (b.how === "guess" ? -1 : 0));

  return (
    <div className="vp-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="vp-dialog vm-import" role="dialog" aria-label="Update prices from myFBM" style={{ width: "min(980px, 96vw)" }}>
        <header><h2>Update prices from myFBM</h2><button className="vp-x" onClick={onClose} aria-label="Close">×</button></header>
        {err && <p className="vp-error">{err}</p>}

        {(job?.state === "running" || (!job && !err)) && (
          <p className="vp-small"><span className="vm-spin" aria-hidden="true">⏳</span> {job?.step || "Starting"}… <span className="vp-muted">(signing in and reading your list takes up to a minute)</span></p>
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
              <button className="vp-btn vp-primary" onClick={start}>Try again</button>
            </div>
            {debug && (debug.image ? <img src={debug.image} alt="myFBM page when it stopped" style={{ width: "100%", border: "1px solid var(--line, #ddd)", marginTop: 8 }} /> : <p className="vp-small vp-muted">No screenshot was saved.</p>)}
            {debug?.note && <pre className="vp-small" style={{ whiteSpace: "pre-wrap" }}>{debug.note}</pre>}
          </div>
        )}

        {job?.state === "done" && (<>
          <p className="vp-small vp-muted">{rows.length} item{rows.length === 1 ? "" : "s"} on {job.list ? `“${job.list}”` : "your list"}. Items are matched by the FBM number saved the first time you link them, then by SKU or name. Pick a material for anything unmatched — next time it matches by itself.</p>
          <div className="vm-review" style={{ maxHeight: "55vh" }}><table className="vm-table"><thead><tr>
            <th>myFBM item</th><th className="vm-num">FBM price</th><th>Your material</th><th className="vm-num">Now</th>
          </tr></thead><tbody>
            {sorted.map((r) => {
              const pick = pickOf(r);
              const m = pick && pick !== "new" ? lib.find((x) => x.id === pick) : null;
              return (
                <tr key={r.item.sku} className={!pick ? "vp-muted" : ""}>
                  <td><strong>{r.item.name || "(no description)"}</strong><small>FBM #{r.item.sku}{r.item.unit ? ` · per ${r.item.unit}` : ""}</small></td>
                  <td className="vm-num"><strong>{money(r.item.unit_cost)}</strong></td>
                  <td>
                    <select value={pick} onChange={(e) => setChoice((c) => ({ ...c, [r.item.sku]: e.target.value }))} style={{ maxWidth: 330, font: "inherit" }} aria-label={`Material for ${r.item.name}`}>
                      <option value="">— skip —</option>
                      <option value="new">+ Add as a new material</option>
                      {r.id && !r.candidates.some((c) => c.id === r.id) && <option value={r.id}>{lib.find((x) => x.id === r.id)?.name}</option>}
                      {r.candidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      <optgroup label="All materials">{lib.map((x) => <option key={`all-${x.id}`} value={x.id}>{x.name}</option>)}</optgroup>
                    </select>
                    {pick === r.id && r.how && <small>{HOW[r.how]}</small>}
                    {m && r.unitWarn && pick === r.id && <small className="vm-up">FBM prices per {r.item.unit}, yours is per {m.unit} — check before applying</small>}
                  </td>
                  <td className="vm-num vp-muted">{m ? (m.unit_cost == null ? "—" : money(m.unit_cost)) : ""}</td>
                </tr>
              );
            })}
          </tbody></table></div>
          <div className="vp-row">
            <button className="vp-btn vp-ghost" onClick={onClose}>Cancel</button>
            <button className="vp-btn" onClick={start}>Read again</button>
            <button className="vp-btn vp-primary" disabled={!changes && !adds && !links}
              onClick={() => onApply(applyFbm(lib, decided, newId))}>
              Apply {changes} price change{changes === 1 ? "" : "s"}{adds ? ` + ${adds} new` : ""}{links && !changes ? ` (link ${links})` : ""}
            </button>
          </div>
        </>)}
      </div>
    </div>
  );
}
