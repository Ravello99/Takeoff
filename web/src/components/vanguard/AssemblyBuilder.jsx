// Assemblies — this job's assemblies and what they cost, built from the takeoff.
//
//   left    the takeoff line items (every assembly with something measured),
//           with their quantities; drop a material on one to add it there
//   middle  the open assembly: its inputs (height, deck, layers, spacing…),
//           its material lines — price, the formula behind each quantity
//           (typed, or described in plain English for the AI to write), qty,
//           cost — and its labor (per SF / LF / EA)
//   right   the price list: drag a material into the assembly
//
// Changes apply to this job only. Quantities come from lib/totals.js, the same
// numbers the Report and the proposal use.
import { useEffect, useMemo, useRef, useState } from "react";
import { conditionTotals } from "../../lib/totals.js";
import { libFields } from "../../lib/materials.js";
import { FORMULA_VARS, evalFormula, guessFormula } from "../../lib/formula.js";
import { lineIsPriced } from "../../lib/catalogMatch.js";
import { api } from "../../lib/vanguardApi.js";
import { categoryOf } from "../../lib/categories.js";
import { PRICE_GROUPS, priceGroup } from "../../lib/priceGroups.js";
import "../../styles/assemblyBuilder.css";

const money = (v) => (Number(v) || 0).toLocaleString(undefined, { style: "currency", currency: "CAD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const n1 = (v) => (Math.round((Number(v) || 0) * 10) / 10).toLocaleString();
const newId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const DRAG_TYPE = "application/x-vanguard-material";
const isWall = (c) => c.measure === "wall" || /wall|partition|shaft|furring|bulkhead/i.test(c.category || "");
const isCeiling = (c) => !isWall(c) && (c.measure === "area" || /ceiling/i.test(c.category || ""));
const kindOf = (c) => (isWall(c) ? "wall" : isCeiling(c) ? "ceiling" : c.measure === "count" ? "count" : c.measure === "line" ? "linear" : "area");
const LABOR_UNITS = [["SF", "per SF"], ["LF", "per LF"], ["EA", "each"]];

const numIn = (v) => (v === "" || v == null ? null : Math.max(0, parseFloat(v) || 0));

export default function AssemblyBuilder({ conditions, shapes, usedCondIds, library = [], onUpdate, onMeasure, onClose, onOpenDetails, aiEnabled = false, focusId = null }) {
  const [showAll, setShowAll] = useState(false);
  const [sel, setSel] = useState(() => focusId || conditions.find((c) => usedCondIds.has(c.id))?.id || conditions[0]?.id || null);
  const [q, setQ] = useState("");
  const [libQ, setLibQ] = useState("");
  const [dropOn, setDropOn] = useState(null);   // condition id the drag is over
  const [editing, setEditing] = useState(null); // line id whose formula is open
  const totals = useMemo(() => new Map(conditionTotals(conditions, shapes).map((t) => [t.id, t])), [conditions, shapes]);
  const list = conditions.filter((c) => (showAll || usedCondIds.has(c.id)) && (!q.trim() || `${c.finish_tag} ${c.spec?.description || ""}`.toLowerCase().includes(q.trim().toLowerCase())));
  const cond = conditions.find((c) => c.id === sel) || null;
  const t = cond ? totals.get(cond.id) : null;

  // every line of the open assembly carries an id, so its row can be edited
  useEffect(() => {
    if (!cond || !(cond.materials || []).some((m) => m && !m.id)) return;
    onUpdate(cond.id, { materials: cond.materials.map((m) => (m && !m.id ? { ...m, id: newId() } : m)) });
  }, [cond?.id]);   // eslint-disable-line react-hooks/exhaustive-deps

  const lines = (cond?.materials || []).filter(Boolean);
  const setLine = (id, patch) => onUpdate(cond.id, { materials: lines.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
  const removeLine = (id) => onUpdate(cond.id, { materials: lines.filter((m) => m.id !== id) });
  const addLine = (condId, line) => {
    const c = conditions.find((x) => x.id === condId);
    if (!c) return;
    onUpdate(condId, { materials: [...(c.materials || []).filter(Boolean), line] });
    setSel(condId);
  };
  const fromLibrary = (item, c) => {
    const base = libFields(item);
    // a catalog entry seldom knows its coverage: start from a formula guessed from its name
    const knowsCoverage = Number(base.per) > 1 && base.basis;
    const g = knowsCoverage ? null : guessFormula(item.name, kindOf(c));
    return { ...base, id: newId(), lib_id: item.id, ...(g ? { formula: g.formula, note: g.says, per: 1 } : {}), ...(lineIsPriced(item) ? { price_src: item.name } : {}) };
  };
  const onDrop = (e, condId) => {
    e.preventDefault();
    setDropOn(null);
    const id = e.dataTransfer.getData(DRAG_TYPE);
    const item = library.find((m) => m.id === id);
    const c = conditions.find((x) => x.id === condId);
    if (item && c) addLine(condId, fromLibrary(item, c));
  };
  const dragOver = (condId) => (e) => { if (e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setDropOn(condId); } };

  const rowsById = new Map((t?.materials || []).filter((m) => m.line_id).map((m) => [m.line_id, m]));
  const matLines = lines.filter((m) => m.kind !== "labor");
  const laborLines = lines.filter((m) => m.kind === "labor");
  const matCost = (t?.materials || []).filter((m) => m.kind !== "labor").reduce((n, m) => n + (m.cost || 0), 0);
  const laborCost = (t?.materials || []).reduce((n, m) => n + (m.labor_cost || 0), 0);
  const per = t ? (isWall(cond) || isCeiling(cond) ? { v: t.total_sf, u: "SF" } : t.lf ? { v: t.lf, u: "LF" } : { v: t.ea, u: "EA" }) : null;

  const [libOpen, setLibOpen] = useState(() => new Set());   // price-list groups opened
  const libGroups = useMemo(() => {
    const s = libQ.trim().toLowerCase();
    const by = new Map(PRICE_GROUPS.map((g) => [g, []]));
    for (const m of library) {
      if (!m?.name || (s && !`${m.name} ${m.sku || ""} ${m.supplier || ""}`.toLowerCase().includes(s))) continue;
      by.get(priceGroup(m)).push(m);
    }
    for (const list of by.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return PRICE_GROUPS.map((g) => ({ g, items: by.get(g) })).filter((x) => x.items.length);
  }, [library, libQ]);
  const searching = !!libQ.trim();
  const toggleGroup = (g) => setLibOpen((o) => { const n = new Set(o); if (n.has(g)) n.delete(g); else n.add(g); return n; });

  return (
    <div className="ab-root" role="dialog" aria-label="Assemblies">
      <header className="ab-head">
        <div><h2>Assemblies</h2><span className="ab-muted">This job's assemblies — drag materials in, set prices, formulas and labor. Same numbers as the Report and the proposal.</span></div>
        <div className="ab-head-actions">
          {onOpenDetails && <button className="ab-btn" onClick={onOpenDetails}>Estimate details</button>}
          <button className="ab-close" onClick={onClose} aria-label="Close">×</button>
        </div>
      </header>
      <div className="ab-body">
        {/* ── takeoff line items ── */}
        <aside className="ab-items">
          <div className="ab-items-bar">
            <input className="ab-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an assembly…" />
            <label className="ab-check"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show ones not taken off</label>
          </div>
          {!list.length && <p className="ab-muted ab-pad">{conditions.length ? "Nothing taken off yet — tick “Show ones not taken off”, or measure on the plans." : "No assemblies yet — read the schedule first."}</p>}
          {list.map((c) => {
            const r = totals.get(c.id);
            const cost = (r?.materials || []).reduce((n, m) => n + (m.kind !== "labor" ? m.cost || 0 : 0) + (m.labor_cost || 0), 0);
            return (
              <button key={c.id} type="button" className={`ab-item${c.id === sel ? " is-on" : ""}${dropOn === c.id ? " is-drop" : ""}`} onClick={() => setSel(c.id)}
                onDragOver={dragOver(c.id)} onDragLeave={() => setDropOn((d) => (d === c.id ? null : d))} onDrop={(e) => onDrop(e, c.id)}>
                <span className="ab-swatch" style={{ background: c.color || "#888" }} />
                <span className="ab-item-main">
                  <b>{c.finish_tag}</b>
                  <small>{c.spec?.description || categoryOf(c)}</small>
                  <span className="ab-qty">
                    {r?.total_sf ? <em>{n1(r.total_sf)} SF</em> : null}{r?.lf ? <em>{n1(r.lf)} LF</em> : null}{r?.ea ? <em>{r.ea} EA</em> : null}
                    {!r?.shape_count && <em className="ab-muted">not taken off</em>}
                  </span>
                </span>
                <span className="ab-item-cost">{cost ? money(cost) : ""}</span>
              </button>
            );
          })}
        </aside>

        {/* ── the open assembly ── */}
        <main className={`ab-main${dropOn === cond?.id ? " is-drop" : ""}`} onDragOver={cond ? dragOver(cond.id) : undefined} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDropOn(null); }} onDrop={cond ? (e) => onDrop(e, cond.id) : undefined}>
          {!cond ? <p className="ab-muted ab-pad">Pick an assembly on the left.</p> : (<>
            <div className="ab-title">
              <span className="ab-swatch ab-swatch-lg" style={{ background: cond.color || "#888" }} />
              <div>
                <h3>{cond.finish_tag}</h3>
                <span className="ab-muted">{cond.spec?.description || categoryOf(cond)}</span>
              </div>
              {onMeasure && <button className="ab-btn ab-push" onClick={() => onMeasure(cond.id)}>Measure on the plan</button>}
            </div>
            <div className="ab-chips" title="What this assembly measures — the names the formulas use">
              {t && <>
                <Chip k="SF" v={t.vars?.SF} u="SF" /><Chip k="BOARD_SF" v={t.vars?.BOARD_SF} u="SF" show={isWall(cond)} />
                <Chip k="LF" v={t.vars?.LF} u="LF" show={t.vars?.LF > 0 || isWall(cond)} /><Chip k="PERIM" v={t.vars?.PERIM} u="LF" show={t.vars?.PERIM > 0} />
                <Chip k="EA" v={t.vars?.EA} u="" show={t.vars?.EA > 0} />
              </>}
            </div>
            <Inputs c={cond} vars={t?.vars} onUpdate={(patch) => onUpdate(cond.id, patch)} />

            <section className="ab-section">
              <div className="ab-section-head"><h4>Materials</h4><span className="ab-muted">Drag from the price list, or <button className="ab-link" onClick={() => addLine(cond.id, { id: newId(), name: "New material", unit: "ea", per: 1, basis: "area", formula: kindOf(cond) === "count" ? "EA" : kindOf(cond) === "linear" ? "LF" : "SF" })}>add a blank line</button></span></div>
              {!matLines.length ? <div className="ab-drop-hint">Drop materials here from the price list →</div> : (
                <table className="ab-table">
                  <thead><tr><th>Material</th><th>How it's figured</th><th className="ab-r">Qty</th><th>Unit</th><th className="ab-r">Price</th><th className="ab-r">Cost</th><th /></tr></thead>
                  <tbody>
                    {matLines.map((m) => {
                      const r = rowsById.get(m.id);
                      return (
                        <MatRow key={m.id} m={m} r={r} vars={t?.vars} open={editing === m.id} onOpen={() => setEditing(editing === m.id ? null : m.id)}
                          onChange={(patch) => setLine(m.id, patch)} onRemove={() => removeLine(m.id)} aiEnabled={aiEnabled} kind={kindOf(cond)} />
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>

            <section className="ab-section">
              <div className="ab-section-head"><h4>Labor</h4><span className="ab-muted">Your install rates — per SF, per LF or each. <button className="ab-link" onClick={() => addLine(cond.id, { id: newId(), kind: "labor", name: isWall(cond) ? "Framing & board" : isCeiling(cond) ? "Ceiling install" : "Install", labor_unit: isWall(cond) || isCeiling(cond) ? "SF" : cond.measure === "count" ? "EA" : "LF", labor_rate: 0, per: 1, basis: "area", formula: isWall(cond) || isCeiling(cond) ? "SF" : cond.measure === "count" ? "EA" : "LF" })}>+ Add labor</button></span></div>
              {laborLines.length > 0 && (
                <table className="ab-table">
                  <thead><tr><th>Labor</th><th>Rate</th><th>Quantity it's on</th><th className="ab-r">Qty</th><th className="ab-r">Cost</th><th /></tr></thead>
                  <tbody>
                    {laborLines.map((m) => <LaborRow key={m.id} m={m} r={rowsById.get(m.id)} vars={t?.vars} open={editing === m.id} onOpen={() => setEditing(editing === m.id ? null : m.id)}
                      onChange={(patch) => setLine(m.id, patch)} onRemove={() => removeLine(m.id)} aiEnabled={aiEnabled} kind={kindOf(cond)} />)}
                  </tbody>
                </table>
              )}
            </section>

            <div className="ab-totals">
              <div><span>Materials</span><b>{money(matCost)}</b></div>
              <div><span>Labor</span><b>{money(laborCost)}</b></div>
              <div className="ab-total"><span>Total</span><b>{money(matCost + laborCost)}</b></div>
              {per?.v > 0 && <div><span>Per {per.u}</span><b>{money((matCost + laborCost) / per.v)}</b></div>}
            </div>
          </>)}
        </main>

        {/* ── price list ── */}
        <aside className="ab-lib">
          <div className="ab-lib-head"><h4>Price list</h4><span className="ab-muted">{library.length ? "Drag into the assembly" : "Empty — import prices on the Materials page"}</span></div>
          <input className="ab-search" value={libQ} onChange={(e) => setLibQ(e.target.value)} placeholder="Search materials…" />
          <div className="ab-lib-list">
            {searching && !libGroups.length && <p className="ab-muted ab-pad">Nothing matches.</p>}
            {libGroups.map(({ g, items }) => {
              const open = searching || libOpen.has(g);
              return (
                <div key={g} className="ab-lib-group">
                  <button type="button" className={`ab-lib-cat${open ? " is-open" : ""}`} onClick={() => toggleGroup(g)} aria-expanded={open} disabled={searching}>
                    <span className="ab-caret" aria-hidden>{open ? "▾" : "▸"}</span>{g}<span className="ab-count">{items.length}</span>
                  </button>
                  {open && items.slice(0, searching ? 80 : 400).map((m) => (
                    <div key={m.id} className="ab-lib-item" draggable onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, m.id); e.dataTransfer.effectAllowed = "copy"; }}
                      title="Drag into the assembly (or click +)">
                      <span className="ab-grip" aria-hidden>⋮⋮</span>
                      <span className="ab-lib-name">{m.name}<small>{[m.supplier, m.sku].filter(Boolean).join(" · ")}</small></span>
                      <span className="ab-lib-price">{lineIsPriced(m) ? `${money(m.unit_cost)}/${m.unit || "ea"}` : <em className="ab-muted">no price</em>}</span>
                      {cond && <button className="ab-plus" onClick={() => addLine(cond.id, fromLibrary(m, cond))} aria-label={`Add ${m.name} to ${cond.finish_tag}`}>+</button>}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </aside>
      </div>
    </div>
  );
}

function Chip({ k, v, u, show = true }) {
  if (!show) return null;
  return <span className="ab-chip"><code>{k}</code>{n1(v)}{u ? ` ${u}` : ""}</span>;
}

/** The assembly's inputs the formulas read. */
function Inputs({ c, vars, onUpdate }) {
  const wall = isWall(c), ceiling = isCeiling(c);
  const hasHanger = (c.materials || []).some((m) => m?.hanger);
  const num = (field, label, title, step = "0.5") => (
    <label className="ab-in" title={title}><span>{label}</span>
      <input type="number" min="0" step={step} value={c[field] ?? ""} onChange={(e) => onUpdate({ [field]: numIn(e.target.value) })} />
    </label>
  );
  return (
    <div className="ab-inputs">
      {num("height_ft", ceiling ? "Ceiling height (ft)" : "Height (ft)", ceiling ? "Finished ceiling height — CEIL" : "Wall height — H (a run's own drawn height wins)")}
      {(ceiling || hasHanger) && num("deck_height_ft", "U/S of deck (ft)", "Underside of deck / structure — DECK; rod length = DECK − ceiling + 1'")}
      {wall && num("ceiling_height_ft", "Ceiling height (ft)", "Ceiling height — CEIL (drywall to 1' above it when set to)")}
      {wall && num("deck_height_ft", "U/S of deck (ft)", "Underside of deck — DECK")}
      {(wall || ceiling) && num("board_layers", "Layers", "Board layers per side — LAYERS", "1")}
      {wall && num("board_sides", "Sides", "Sides boarded — SIDES", "1")}
      {(wall || ceiling) && num("stud_oc_in", ceiling ? "Furring @ (in)" : "Studs @ (in)", "Spacing in inches — OC", "1")}
      {num("waste_pct", "Waste %", "Waste % — WASTE (only in formulas that use it)", "1")}
      {hasHanger && (
        <label className="ab-in" title="Which hanger the ceiling hangs on"><span>Hanger</span>
          <select value={c.hanger || "pencil"} onChange={(e) => onUpdate({ hanger: e.target.value })}>
            <option value="pencil">Pencil rod</option><option value="threaded">Threaded rod + clip</option>
          </select>
        </label>
      )}
      {vars?.PLENUM > 0 && <span className="ab-chip" title="DECK − CEIL"><code>PLENUM</code>{n1(vars.PLENUM)} ft</span>}
    </div>
  );
}

/** The formula editor: the expression, plain English for the AI, a live result. */
function FormulaEditor({ m, r, vars, onChange, aiEnabled, kind, defaultFormula }) {
  const [text, setText] = useState(m.formula || r?.formula || defaultFormula || "");
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const inputRef = useRef(null);
  const test = text.trim() ? evalFormula(text, vars || {}) : null;
  const save = (f) => onChange({ formula: f.trim() || undefined });
  const ask = async () => {
    if (!said.trim()) return;
    setBusy(true); setMsg("");
    try {
      const out = await api("POST", "/api/ai/formula", { json: { text: said, material: m.name, unit: m.unit, kind, current: text, values: vars || {} } });
      if (out.formula) {
        const check = evalFormula(out.formula, vars || {});
        if (!check.ok) setMsg(`The AI wrote “${out.formula}”, but ${check.error.toLowerCase()}. Try saying it another way.`);
        else { setText(out.formula); save(out.formula); setMsg(out.explanation || "Formula written from what you said."); }
      } else setMsg(out.error || "The AI couldn't write that one — try saying it another way.");
    } catch (e) { setMsg(e.message || "The AI isn't reachable right now."); }
    setBusy(false);
  };
  return (
    <div className="ab-fx-edit">
      <div className="ab-fx-row">
        <input ref={inputRef} className="ab-fx-input" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(text); }}
          placeholder="e.g. ceil(SF ÷ 16) × (PLENUM + 1) ÷ 12" spellCheck={false} />
        <button className="ab-btn ab-primary" onClick={() => save(text)} disabled={!!text.trim() && !test?.ok}>Use this formula</button>
        {m.formula && <button className="ab-btn" onClick={() => { onChange({ formula: undefined }); setText(""); }} title="Back to the standard formula from its coverage">Standard</button>}
      </div>
      <div className={`ab-fx-test${test && !test.ok ? " is-bad" : ""}`}>
        {test ? (test.ok ? <>= <b>{n1(test.value)}</b> {m.unit || ""} before rounding{m.round !== false ? `, ${Math.ceil(test.value - 1e-9)} to buy` : ""}</> : test.error) : "Type a formula, or describe it below."}
      </div>
      {aiEnabled && (
        <div className="ab-fx-row">
          <input className="ab-fx-say" value={said} onChange={(e) => setSaid(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") ask(); }}
            placeholder="Say it plainly — e.g. “one every 4'×4', deck to ceiling plus 1'”" />
          <button className="ab-btn" onClick={ask} disabled={busy || !said.trim()}>{busy ? "Writing…" : "✨ Write it"}</button>
        </div>
      )}
      {msg && <div className="ab-fx-msg">{msg}</div>}
      <details className="ab-fx-help"><summary>Names you can use</summary>
        <div className="ab-fx-vars">{FORMULA_VARS.map(([k, d]) => <span key={k}><code>{k}</code> {d}{vars && k in vars ? ` = ${n1(vars[k])}` : ""}</span>)}<span><code>ceil floor round min max</code> functions</span></div>
      </details>
    </div>
  );
}

function MatRow({ m, r, vars, open, onOpen, onChange, onRemove, aiEnabled, kind }) {
  const [price, setPrice] = useState(m.unit_cost ?? "");
  useEffect(() => { setPrice(m.unit_cost ?? ""); }, [m.unit_cost]);
  const commitPrice = () => {
    const v = price === "" ? undefined : Math.round(Math.max(0, parseFloat(price) || 0) * 100) / 100;
    if (v === m.unit_cost) return;
    onChange({ unit_cost: v, price_manual: v != null ? true : undefined, price_src: v != null ? "entered by hand" : undefined });
  };
  return (<>
    <tr className={open ? "is-open" : ""}>
      <td className="ab-mat-name"><input value={m.name} onChange={(e) => onChange({ name: e.target.value })} /><small>{m.note || ""}</small></td>
      <td><button className={`ab-fx${m.formula ? " is-own" : ""}${r?.formula_error || r?.formula_warning ? " is-warn" : ""}`} onClick={onOpen} title="See and edit the formula">
        <code>{r?.formula || m.formula || "—"}</code>{r?.formula_error && <em>{r.formula_error}</em>}{r?.formula_warning && <em>{r.formula_warning}</em>}
      </button></td>
      <td className="ab-r ab-num"><b>{r ? r.qty.toLocaleString() : "—"}</b></td>
      <td><input className="ab-unit" value={m.unit || ""} onChange={(e) => onChange({ unit: e.target.value })} /></td>
      <td className="ab-r"><span className="ab-price">$<input type="number" min="0" step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} onBlur={commitPrice} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} placeholder="0.00" /></span>
        {m.price_manual ? <small className="ab-muted">by hand</small> : m.lib_id && m.unit_cost != null ? <small className="ab-muted">price list</small> : null}</td>
      <td className="ab-r ab-num">{r?.cost != null ? money(r.cost) : <span className="ab-muted">—</span>}</td>
      <td><button className="ab-x" onClick={onRemove} aria-label={`Remove ${m.name}`}>×</button></td>
    </tr>
    {open && <tr className="ab-fx-tr"><td colSpan={7}>
      <FormulaEditor m={m} r={r} vars={vars} onChange={onChange} aiEnabled={aiEnabled} kind={kind} />
      <label className="ab-check"><input type="checkbox" checked={m.round !== false} onChange={(e) => onChange({ round: e.target.checked })} /> Round up to whole {m.unit || "units"}</label>
    </td></tr>}
  </>);
}

function LaborRow({ m, r, vars, open, onOpen, onChange, onRemove, aiEnabled, kind }) {
  const unit = m.labor_unit || "SF";
  const defaultFormula = unit === "EA" ? "EA" : unit === "LF" ? "LF" : "SF";
  return (<>
    <tr className={open ? "is-open" : ""}>
      <td className="ab-mat-name"><input value={m.name} onChange={(e) => onChange({ name: e.target.value })} /></td>
      <td className="ab-nowrap"><span className="ab-price">$<input type="number" min="0" step="0.01" value={m.labor_rate ?? ""} onChange={(e) => onChange({ labor_rate: numIn(e.target.value) ?? 0 })} /></span>
        <select value={unit} onChange={(e) => { const u = e.target.value; const was = m.formula || defaultFormula; onChange({ labor_unit: u, ...(["SF", "LF", "EA"].includes(was) ? { formula: u === "EA" ? "EA" : u === "LF" ? "LF" : "SF" } : {}) }); }}>
          {LABOR_UNITS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select></td>
      <td><button className={`ab-fx${r?.formula_error ? " is-warn" : ""}`} onClick={onOpen} title="Which quantity the rate is on"><code>{m.formula || defaultFormula}</code></button></td>
      <td className="ab-r ab-num">{r?.labor_qty != null ? `${n1(r.labor_qty)} ${unit}` : "—"}</td>
      <td className="ab-r ab-num">{money(r?.labor_cost || 0)}</td>
      <td><button className="ab-x" onClick={onRemove} aria-label={`Remove ${m.name}`}>×</button></td>
    </tr>
    {open && <tr className="ab-fx-tr"><td colSpan={6}><FormulaEditor m={{ ...m, unit, round: false }} r={null} vars={vars} onChange={onChange} aiEnabled={aiEnabled} kind={kind} defaultFormula={defaultFormula} /></td></tr>}
  </>);
}
