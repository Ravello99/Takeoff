// Vanguard: the proposal generator — opened from the project's top bar.
// Left: everything on the proposal, editable (scope by system, total, notes,
// exclusions, signer). Right: the page as it will print. Saved to the server
// per project as you type; Print / Save as PDF, Word, or copy as text.
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/vanguardApi.js";
import { conditionTotals } from "../../lib/totals.js";
import { newProposal, proposalTotal, proposalHtml, proposalText, costFromTakeoff, scopeFromTakeoff, money, SECTION_TITLES } from "../../lib/proposal.js";
import "../../styles/proposal.css";

export default function ProposalPage({ projectId, projectName, clientInfo = {}, conditions, shapes, onClose, onExport = null }) {
  const [p, setP] = useState(null);
  const [company, setCompany] = useState({});
  const [status, setStatus] = useState("");
  const [err, setErr] = useState("");
  const [withQty, setWithQty] = useState(false);
  const timer = useRef(0);
  const frame = useRef(null);
  const rows = useMemo(() => conditionTotals(conditions, shapes).filter((r) => r.shape_count > 0), [conditions, shapes]);
  const cost = useMemo(() => costFromTakeoff(rows), [rows]);

  useEffect(() => {
    let live = true;
    Promise.all([
      api("GET", "/api/settings/company").catch(() => ({})),
      api("GET", "/api/me").catch(() => ({})),
      api("GET", `/api/projects/${encodeURIComponent(projectId)}/proposal`).catch(() => ({})),
    ]).then(([co, me, saved]) => {
      if (!live) return;
      setCompany(co || {});
      const user = me?.user || me || {};
      setP(saved?.proposal || newProposal({ projectName, clientInfo, conditions, rows, me: user }));
    }, (e) => setErr(e.message));
    return () => { live = false; window.clearTimeout(timer.current); };
  }, [projectId]);   // eslint-disable-line react-hooks/exhaustive-deps

  const save = (next) => {
    setP(next);
    setStatus("Saving…");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      api("PUT", `/api/projects/${encodeURIComponent(projectId)}/proposal`, { json: { proposal: next } })
        .then(() => setStatus("Saved"), (e) => { setStatus(""); setErr(e.message); });
    }, 600);
  };
  const set = (k) => (e) => save({ ...p, [k]: e.target.value });
  const setSection = (i, patch) => save({ ...p, sections: p.sections.map((s, k) => (k === i ? { ...s, ...patch } : s)) });

  if (!p) return <div className="pp-root"><div className="pp-loading">{err || "Preparing the proposal…"}</div></div>;
  const total = proposalTotal(p, cost);
  const html = proposalHtml(p, total, company);

  const rebuild = () => {
    if (!window.confirm("Replace the work scope with a fresh one from the takeoff? Your edits to the scope are lost.")) return;
    save({ ...p, sections: scopeFromTakeoff(conditions, rows, { quantities: withQty }) });
  };
  // a proposal going out = a finished takeoff: its sheets are saved as training data
  const exported = () => { try { onExport?.(); } catch { /* never blocks the export */ } };
  const print = () => {
    const w = frame.current?.contentWindow;
    if (w) { w.focus(); w.print(); exported(); }
  };
  const download = (name, text, type) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    exported();
  };
  const base = (p.project || projectName || "proposal").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_") || "proposal";

  return (
    <div className="pp-root" role="dialog" aria-label="Proposal">
      <header className="pp-head">
        <div>
          <h2>Proposal</h2>
          <p className="pp-muted">Built from this takeoff — edit anything, then print or save it. {status && <span className="pp-status">{status}</span>}</p>
        </div>
        <div className="pp-actions">
          <button className="pp-btn" onClick={() => navigator.clipboard?.writeText(proposalText(p, total, company)).then(() => { setStatus("Copied as text"); exported(); })}>Copy text</button>
          <button className="pp-btn" onClick={() => download(`${base}_proposal.doc`, html, "application/msword")} title="Opens in Microsoft Word">Word</button>
          <button className="pp-btn pp-primary" onClick={print}>Print / Save as PDF</button>
          <button className="pp-x" onClick={onClose} aria-label="Close proposal">×</button>
        </div>
      </header>
      {err && <p className="pp-error">{err}</p>}
      <div className="pp-body">
        <form className="pp-edit" onSubmit={(e) => e.preventDefault()}>
          <section>
            <h3>To</h3>
            <label>Company / client<input value={p.to} onChange={set("to")} placeholder="e.g. TurnKey Construct" /></label>
            <label>Address<textarea rows={2} value={p.to_address} onChange={set("to_address")} /></label>
            <div className="pp-two">
              <label>Date<input value={p.date} onChange={set("date")} /></label>
              <label>Reference<input value={p.reference} onChange={set("reference")} placeholder="optional" /></label>
            </div>
            <label>Project<input value={p.project} onChange={set("project")} placeholder="e.g. WELL Health – 1280 Steeles Ave, Milton Ontario" /></label>
            <label>Opening line<textarea rows={2} value={p.intro} onChange={set("intro")} /></label>
          </section>

          <section>
            <div className="pp-row"><h3>Work scope</h3>
              <label className="pp-check"><input type="checkbox" checked={withQty} onChange={(e) => setWithQty(e.target.checked)} />with quantities</label>
              <button type="button" className="pp-link" onClick={rebuild}>Rebuild from takeoff</button>
            </div>
            <p className="pp-muted pp-small">One line per bullet. Edit the wording the way you'd write it — e.g. add "all walls to be constructed with 20 gauge material".</p>
            {p.sections.map((s, i) => (
              <div className="pp-section" key={i}>
                <div className="pp-row">
                  <input className="pp-title" value={s.title} onChange={(e) => setSection(i, { title: e.target.value })} />
                  <button type="button" className="pp-link pp-danger" onClick={() => save({ ...p, sections: p.sections.filter((_, k) => k !== i) })}>Remove</button>
                </div>
                <textarea rows={Math.max(3, s.text.split("\n").length + 1)} value={s.text} onChange={(e) => setSection(i, { text: e.target.value })} />
              </div>
            ))}
            {p.sections.length === 0 && <p className="pp-muted">Nothing taken off yet — measure the project, then Rebuild from takeoff, or add a section.</p>}
            <button type="button" className="pp-link" onClick={() => save({ ...p, sections: [...p.sections, { id: `s${Date.now()}`, title: SECTION_TITLES.other, text: "" }] })}>+ Add a section</button>
          </section>

          <section>
            <h3>Price</h3>
            <div className="pp-price">
              <span>Material</span><b>{money(cost.material)}</b>
              <span>Labour</span><b>{money(cost.labor)}</b>
              <span>Markup</span><span><input type="number" min="0" step="0.5" value={p.markup_pct} onChange={(e) => save({ ...p, markup_pct: e.target.value })} style={{ width: 70 }} /> %</span>
              <span>Total</span><b>{money(proposalTotal({ ...p, total_override: null }, cost))}</b>
            </div>
            {cost.unpriced > 0 && <p className="pp-warn">{cost.unpriced} material line{cost.unpriced === 1 ? "" : "s"} have no price yet — the total is missing them (Estimate details → Link prices).</p>}
            <div className="pp-two">
              <label>Total on the proposal<input type="number" step="0.01" value={p.total_override ?? ""} placeholder={total.toFixed(2)} onChange={(e) => save({ ...p, total_override: e.target.value === "" ? null : e.target.value })} /></label>
              <label>Tax<input value={p.tax_label} onChange={set("tax_label")} /></label>
            </div>
            <p className="pp-muted pp-small">Leave “Total on the proposal” blank to use the takeoff's price with markup.</p>
          </section>

          <section>
            <h3>Terms</h3>
            <div className="pp-two">
              <label>Hourly rate for extra work ($)<input type="number" min="0" step="1" value={p.rate ?? ""} onChange={(e) => save({ ...p, rate: e.target.value === "" ? null : Number(e.target.value) })} /></label>
              <label>Quote valid for (days)<input type="number" min="1" step="1" value={p.valid_days ?? ""} onChange={(e) => save({ ...p, valid_days: e.target.value === "" ? null : Number(e.target.value) })} /></label>
            </div>
            <h3>Please note</h3>
            <p className="pp-muted pp-small">One per line. {"{rate}"} and {"{days}"} fill in from the terms above.</p>
            <textarea rows={8} value={p.notes} onChange={set("notes")} />
            <h3>Exclusions</h3>
            <textarea rows={10} value={p.exclusions} onChange={set("exclusions")} />
            <label>Closing line<textarea rows={2} value={p.closing} onChange={set("closing")} /></label>
          </section>

          <section>
            <h3>Signed by</h3>
            <div className="pp-two">
              <label>Name<input value={p.signer} onChange={set("signer")} /></label>
              <label>Position<input value={p.signer_position} onChange={set("signer_position")} placeholder="e.g. Estimator" /></label>
            </div>
            <p className="pp-muted pp-small">The letterhead (company name, address, phone, email, website, logo) is set once under Team → Company profile.</p>
          </section>
        </form>
        <div className="pp-preview">
          <iframe ref={frame} title="Proposal preview" srcDoc={html} />
        </div>
      </div>
    </div>
  );
}
