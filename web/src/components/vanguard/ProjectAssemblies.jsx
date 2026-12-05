// Estimate details (was "Project Assemblies") — the detailed side of the
// takeoff, kept off the main screen: this project's own assemblies, and the inputs that drive
// their materials, edited in one table: wall height, how high the drywall goes
// (to deck, ceiling + 1', or a set height — fire-rated walls always to deck),
// sides boarded, layers per side, insulation and its height, waste.
// Changes apply to this project only; the company's pre-made set is untouched.
import { useEffect, useMemo, useState } from "react";
import { ConditionAppearanceEditor } from "../TakeoffsPanel.jsx";
import { CATEGORY_LABELS } from "../../lib/specScan.js";
import { conditionTotals } from "../../lib/totals.js";
import { wallHeights, sidesBase, INSUL_TYPES, LAYER_OPTIONS, STUD_OC_OPTIONS } from "../../lib/assembly.js";
import { categoryOf } from "../../lib/categories.js";
import "../../styles/projectAssemblies.css";

const n1 = (v) => (Math.round(v * 10) / 10).toLocaleString();
const n0 = (v) => Math.round(v).toLocaleString();
const ftIn = (ft) => {
  if (!(ft > 0)) return "—";
  const tot = Math.round(ft * 12);
  const f = Math.floor(tot / 12), i = tot % 12;
  return i ? `${f}'-${i}"` : `${f}'`;
};
const numOrNull = (raw) => (raw === "" || raw == null ? null : Math.max(0, parseFloat(raw) || 0));
// sides boarded: the assembly's own setting, else what its board line was written for
const sidesOf = (c) => c.board_sides ?? (sidesBase((c.materials || []).find((m) => m.scale === "layers")) || 2);
const isWall = (c) => c.measure === "wall" || /wall|partition|shaft|furring/i.test(c.category || "");

export default function ProjectAssemblies({ conditions, shapes, usedCondIds, templates = [], onUpdate, onSetParam, onSetWallHeight, onApplyTemplate, onMeasure, onClose, onLinkPrices, unpricedCount = 0,
  focusId = null, units = "imperial", conditionColumns = [], renderSource = null, onShowSource = null,
  specs = undefined, specBusy = "", onScanSpecs = null, onApplySpecs = null, onOpenSpecPage = null }) {
  const [specsOpen, setSpecsOpen] = useState(true);
  const [zoom, setZoom] = useState(null);   // { ref, tag } — the schedule picture shown large
  const [scope, setScope] = useState(() => (focusId && !usedCondIds.has(focusId) ? "all" : "used"));   // "used" | "all"
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(() => new Set(focusId ? [focusId] : []));   // rows showing their details
  // opened from a takeoff card: that assembly, expanded and in view
  useEffect(() => {
    if (!focusId) return;
    const t = setTimeout(() => document.querySelector(`[data-pa-row="${CSS.escape(focusId)}"]`)?.scrollIntoView({ block: "center" }), 50);
    return () => clearTimeout(t);
  }, [focusId]);
  const [adding, setAdding] = useState(false);
  const totals = useMemo(() => new Map(conditionTotals(conditions, shapes).map((t) => [t.id, t])), [conditions, shapes]);
  const usedCount = conditions.filter((c) => usedCondIds.has(c.id)).length;
  const q = query.trim().toLowerCase();
  const list = conditions.filter((c) => (scope === "all" || usedCondIds.has(c.id)) && (!q || `${c.finish_tag} ${c.spec?.description || ""}`.toLowerCase().includes(q)));
  const walls = list.filter(isWall);
  const others = list.filter((c) => !isWall(c));
  const byCat = new Map();
  for (const c of others) { const k = categoryOf(c); if (!byCat.has(k)) byCat.set(k, []); byCat.get(k).push(c); }

  // each run's drywall and insulation SF at their own heights (what the materials use)
  const faces = (c) => {
    let board = 0, insul = 0;
    for (const s of shapes) {
      if (s.condition_id !== c.id || s.measure_role !== "surface_area") continue;
      const lf = s.computed?.perimeter_lf || 0, h = wallHeights(c, s.height_ft);
      board += lf * h.board; insul += lf * h.insul;
    }
    const m = c.multiplier || 1;
    return { board: board * m, insul: insul * m };
  };
  const toggle = (id) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const head = (c, t) => (
    <td className="pa-name">
      <button className="pa-expand" onClick={() => toggle(c.id)} aria-expanded={open.has(c.id)} title="Show all its settings and the materials it orders">{open.has(c.id) ? "▾" : "▸"}</button>
      <span className="pa-swatch" style={{ background: c.color || "#888" }} />
      <span className="pa-tag">
        <b>{c.finish_tag}</b>
        <small title={c.spec?.description || ""}>{c.spec?.description || (t?.shape_count ? "" : "not taken off yet")}</small>
      </span>
      {renderSource && c.source_ref?.key && <SourceThumb refInfo={c.source_ref} render={renderSource} tag={c.finish_tag} onOpen={() => setZoom({ ref: c.source_ref, tag: c.finish_tag })} />}
    </td>
  );
  // conditional items (MR board in washrooms…) — each its own variable: how much of this wall it covers
  const setVar = (c, i, patch) => onUpdate(c.id, { variables: (c.variables || []).map((v, k) => (k === i ? { ...v, ...patch } : v)) });
  const addVar = (c) => onUpdate(c.id, { variables: [...(c.variables || []), { id: `v${Date.now().toString(36)}`, label: "", where: "", kind: "swap", replaces: "", with: "", share_pct: 0 }] });
  const varsRow = (c, span) => ((c.variables || []).length > 0 || open.has(c.id)) && (
    <tr className="pa-vars" key={c.id + "-v"}><td colSpan={span}>
      <div className="pa-vars-head">Conditions <span className="pa-muted">— parts of this assembly that apply only somewhere; set how much of it they cover</span></div>
      {(c.variables || []).map((v, i) => (
        <div className="pa-var" key={v.id || i}>
          <input className="pa-in pa-vlabel" value={v.label} placeholder="e.g. Washroom board" onChange={(e) => setVar(c, i, { label: e.target.value })} />
          <input className="pa-in pa-vwhere" value={v.where} placeholder="where (e.g. in washrooms)" onChange={(e) => setVar(c, i, { where: e.target.value })} />
          <select value={v.kind || "swap"} onChange={(e) => setVar(c, i, { kind: e.target.value })}>
            <option value="swap">replaces</option><option value="add">adds</option><option value="note">note only</option>
          </select>
          {v.kind !== "note" && <>
            {v.kind === "swap" && <input className="pa-in pa-vmat" value={v.replaces} placeholder={'5/8" Type X'} onChange={(e) => setVar(c, i, { replaces: e.target.value })} title="The base material it replaces" />}
            {v.kind === "swap" && <span className="pa-unit">with</span>}
            <input className="pa-in pa-vmat" value={v.with} placeholder={'5/8" Type X MR'} onChange={(e) => setVar(c, i, { with: e.target.value })} />
            <input className="pa-in pa-sm" type="number" min="0" max="100" step="5" value={v.share_pct ?? 0} onChange={(e) => setVar(c, i, { share_pct: Math.min(100, Math.max(0, parseFloat(e.target.value) || 0)) })} title="How much of this assembly it covers" /><span className="pa-unit">% of it</span>
            {v.kind === "swap" && !(Number(v.share_pct) > 0) && <span className="pa-warn">set the % to price it</span>}
            {v.kind === "add" && <span className="pa-muted">(add the material in the Takeoffs panel)</span>}
          </>}
          <button className="pa-x" onClick={() => onUpdate(c.id, { variables: c.variables.filter((_, k) => k !== i) })} aria-label="Remove condition">×</button>
        </div>
      ))}
      <button className="pa-link" onClick={() => addVar(c)}>+ Add a condition</button>
    </td></tr>
  );
  const materialsRow = (c, t, span) => open.has(c.id) && (
    <tr className="pa-mats" key={c.id + "-m"}><td colSpan={span}>
      {onSetParam && (
        <div className="pa-props">
          <div className="pa-vars-head">Assembly settings <span className="pa-muted">— name, colour and line style, layers, stud spacing, thickness, rise/drop, roll goods and product spec</span></div>
          <ConditionAppearanceEditor cond={c} onUpdateCond={(patch) => onUpdate(c.id, patch)} onSetCondParam={(f, v) => onSetParam(c.id, f, v)}
            onAssignAttr={(colId, v) => { const attrs = { ...c.attrs }; if (v) attrs[colId] = v; else delete attrs[colId]; onUpdate(c.id, { attrs }); }}
            conditionColumns={conditionColumns} layout="row" units={units} />
        </div>
      )}
      <div className="pa-vars-head">Materials</div>
      {!t?.materials?.length ? <span className="pa-muted">No materials on this assembly — add them in the Takeoffs panel (Materials).</span> : (
        <table><tbody>
          {t.materials.filter((m) => m.kind !== "labor").map((m, k) => (
            <tr key={k}><td className="pa-q">{m.qty.toLocaleString()}</td><td>{m.unit}</td><td>{m.name}</td><td className="pa-muted">{m.note}</td></tr>
          ))}
        </tbody></table>
      )}
      {onMeasure && <button className="pa-link" onClick={() => onMeasure(c.id)}>Measure with {c.finish_tag} →</button>}
    </td></tr>
  );

  return (
    <div className="pa-root" role="dialog" aria-label="Estimate details">
      <header className="pa-head">
        <div>
          <h2>Estimate details <span className="pa-muted">· this project</span></h2>
          <p className="pa-muted">Everything behind the takeoff, to check before the proposal: how each assembly is built (heights, layers, sides, insulation, studs, waste), its conditions, style and spec, and the materials it orders. Open a row (▸) for all of it.</p>
        </div>
        <button className="pa-close" onClick={onClose} aria-label="Close estimate details">×</button>
      </header>
      {onScanSpecs && (
        <section className="pa-specs" aria-label="Specified products">
          <div className="pa-specs-head">
            <button className="pa-expand" onClick={() => setSpecsOpen((v) => !v)} aria-expanded={specsOpen}>{specsOpen ? "▾" : "▸"}</button>
            <b>Specified products</b>
            <span className="pa-muted">
              {specBusy || (specs === undefined ? "loading…" : specs === null ? "the specifications haven't been scanned yet"
                : `${specs.items.length} requirement${specs.items.length === 1 ? "" : "s"} from ${specs.pages.length} spec page${specs.pages.length === 1 ? "" : "s"}${specs.by_ai ? "" : " (brands only — AI was off)"}`)}
            </span>
            <span style={{ flex: 1 }} />
            {specs?.items?.length > 0 && onApplySpecs && <button className="pa-btn pa-primary" onClick={onApplySpecs} title="Write the specified brand onto every matching material line of this project's assemblies">Apply to materials</button>}
            <button className="pa-btn" onClick={onScanSpecs} disabled={!!specBusy}>{specs ? "Scan again" : "Scan the specifications"}</button>
          </div>
          {specsOpen && specs?.items?.length > 0 && (
            <table className="pa-spec-table"><thead><tr><th>For</th><th>Required</th><th>Substitutes</th><th>Where</th></tr></thead>
              <tbody>{specs.items.map((it, k) => {
                const page = specs.pages.find((pg) => pg.label === it.source);
                return (
                  <tr key={k}>
                    <td>{CATEGORY_LABELS[it.category] || it.category}{it.product && <small>{it.product}</small>}</td>
                    <td><b>{it.basis_of_design || it.manufacturers[0]}</b>{(it.basis_of_design ? it.manufacturers : it.manufacturers.slice(1)).length > 0 && <small>also: {(it.basis_of_design ? it.manufacturers : it.manufacturers.slice(1)).join(", ")}</small>}</td>
                    <td className={it.substitutions === "not allowed" ? "pa-warn-text" : ""}>{it.substitutions === "not allowed" ? "No substitutions" : it.substitutions === "allowed" ? "Or approved equal" : "—"}</td>
                    <td>{it.section && <span>{it.section} </span>}{page && onOpenSpecPage ? <button className="pa-link" onClick={() => onOpenSpecPage(page.key)}>{it.source}</button> : <span className="pa-muted">{it.source}</span>}
                      {it.quote && <small title={it.quote}>“{it.quote.slice(0, 80)}{it.quote.length > 80 ? "…" : ""}”</small>}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          )}
          {specsOpen && specs && !specs.items.length && !specBusy && <p className="pa-muted" style={{ margin: "4px 0 0 28px" }}>{specs.pages.length ? "The spec pages found don't name brands for our work." : "No specification pages for our work in this project's PDFs. Add the spec book to the project and scan again."}</p>}
        </section>
      )}
      <div className="pa-bar">
        <div className="pa-seg" role="tablist">
          <button role="tab" aria-selected={scope === "used"} className={scope === "used" ? "is-on" : ""} onClick={() => setScope("used")}>On this takeoff <span>{usedCount}</span></button>
          <button role="tab" aria-selected={scope === "all"} className={scope === "all" ? "is-on" : ""} onClick={() => setScope("all")}>All in project <span>{conditions.length}</span></button>
        </div>
        <input className="pa-search" placeholder="Find an assembly…" value={query} onChange={(e) => setQuery(e.target.value)} />
        {onLinkPrices && <button className="pa-btn" onClick={onLinkPrices} title="Match every material line to the price list">Link prices{unpricedCount > 0 && <span style={{ marginLeft: 6, color: "#a3401f" }}>· {unpricedCount} unpriced</span>}</button>}
        <div className="pa-add">
          <button className="pa-btn" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>+ Add from library</button>
          {adding && (
            <div className="pa-add-menu">
              {templates.length === 0 && <p className="pa-muted">The company library is empty — assemblies come from Read schedule.</p>}
              {templates.map((t, i) => (
                <button key={i} onClick={() => { onApplyTemplate(t); setAdding(false); setScope("all"); }}>
                  <span className="pa-swatch" style={{ background: t.color || "#888" }} /><b>{t.finish_tag}</b><small>{t.spec?.description || ""}</small>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="pa-body">
        {!list.length && (
          <p className="pa-empty">{scope === "used" ? "Nothing taken off yet — switch to “All in project” to set up assemblies before you measure." : "No assemblies match."}</p>
        )}

        {walls.length > 0 && (
          <section>
            <h3>Walls</h3>
            <div className="pa-scroll">
              <table className="pa-table">
                <thead><tr>
                  <th>Assembly</th><th className="pa-r">Measured</th><th>Wall height</th><th>Drywall goes to</th><th>Sides</th><th>Layers / side</th><th>Stud O.C.</th><th>Insulation</th><th>Insul. height</th><th className="pa-r">Drywall SF</th><th>Waste</th>
                </tr></thead>
                <tbody>
                  {walls.map((c) => {
                    const t = totals.get(c.id);
                    const f = faces(c);
                    const hh = wallHeights(c, c.height_ft);
                    const to = c.fire_rated ? "deck" : (c.board_to || "deck");
                    return [
                      <tr key={c.id} data-pa-row={c.id}>
                        {head(c, t)}
                        <td className="pa-r pa-num">{t?.lf ? `${n1(t.lf)} LF` : "—"}<small>{t?.wall_sf ? `${n0(t.wall_sf)} SF` : ""}</small></td>
                        <td><input className="pa-in" type="number" min="0" step="0.5" value={c.height_ft ?? ""} onChange={(e) => onSetWallHeight(c.id, numOrNull(e.target.value))} title="Framing height, floor to deck — every wall on this assembly changes" /><span className="pa-unit">ft</span></td>
                        <td className="pa-boardto">
                          <select value={to} disabled={!!c.fire_rated} onChange={(e) => onUpdate(c.id, { board_to: e.target.value, ...(e.target.value === "ceiling" && c.board_above_ceiling_ft == null ? { board_above_ceiling_ft: 1 } : {}) })}>
                            <option value="deck">Deck (full height)</option>
                            <option value="ceiling">Ceiling +</option>
                            <option value="custom">Set height</option>
                          </select>
                          {to === "ceiling" && <>
                            <input className="pa-in pa-sm" type="number" min="0" step="0.5" value={c.board_above_ceiling_ft ?? 1} onChange={(e) => onUpdate(c.id, { board_above_ceiling_ft: numOrNull(e.target.value) ?? 0 })} title="How far above the ceiling the drywall goes" /><span className="pa-unit">ft above a</span>
                            <input className="pa-in pa-sm" type="number" min="0" step="0.5" value={c.ceiling_height_ft ?? ""} placeholder="?" onChange={(e) => onUpdate(c.id, { ceiling_height_ft: numOrNull(e.target.value) })} title="Ceiling height" /><span className="pa-unit">ft ceiling</span>
                          </>}
                          {to === "custom" && <><input className="pa-in pa-sm" type="number" min="0" step="0.5" value={c.board_height_ft ?? ""} onChange={(e) => onUpdate(c.id, { board_height_ft: numOrNull(e.target.value) })} /><span className="pa-unit">ft</span></>}
                          <label className="pa-check" title="Fire-rated walls get drywall full height, to the deck"><input type="checkbox" checked={!!c.fire_rated} onChange={(e) => onUpdate(c.id, { fire_rated: e.target.checked })} />Fire rated</label>
                          {to !== "deck" && hh.framing > 0 && <small className="pa-muted">= {ftIn(hh.board)} of {ftIn(hh.framing)}</small>}
                        </td>
                        <td><select value={sidesOf(c)} onChange={(e) => onUpdate(c.id, { board_sides: Number(e.target.value) })}><option value={2}>Both</option><option value={1}>One</option></select></td>
                        <td><select value={c.board_layers ?? 1} onChange={(e) => onUpdate(c.id, { board_layers: Number(e.target.value) })}>{LAYER_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}</select></td>
                        <td><select value={c.stud_oc_in ?? 16} onChange={(e) => onUpdate(c.id, { stud_oc_in: Number(e.target.value) })}>{STUD_OC_OPTIONS.map((n) => <option key={n} value={n}>{n}"</option>)}</select></td>
                        <td><select value={c.insul_type || ""} onChange={(e) => onUpdate(c.id, { insul_type: e.target.value })}>{INSUL_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
                        <td>{c.insul_type ? <><input className="pa-in" type="number" min="0" step="0.5" value={c.insul_height_ft ?? ""} placeholder={String(hh.board || "")} onChange={(e) => onUpdate(c.id, { insul_height_ft: numOrNull(e.target.value) })} title="Blank = the drywall height" /><span className="pa-unit">ft</span></> : <span className="pa-muted">—</span>}</td>
                        <td className="pa-r pa-num">{f.board ? n0(f.board * sidesOf(c) * (c.board_layers || 1)) : "—"}<small>{f.insul ? `insul. ${n0(f.insul)} SF` : ""}</small></td>
                        <td><input className="pa-in pa-sm" type="number" min="0" step="1" value={c.waste_pct ?? 0} onChange={(e) => onUpdate(c.id, { waste_pct: numOrNull(e.target.value) ?? 0 })} /><span className="pa-unit">%</span></td>
                      </tr>,
                      varsRow(c, 11),
                      materialsRow(c, t, 11),
                    ];
                  })}
                </tbody>
              </table>
            </div>
            <p className="pa-foot pa-muted">Drywall SF counts every face: length × drywall height × sides × layers. Changing a wall height changes every wall already taken off on that assembly.</p>
          </section>
        )}

        {[...byCat.entries()].map(([cat, items]) => (
          <section key={cat}>
            <h3>{cat}</h3>
            <div className="pa-scroll">
              <table className="pa-table">
                <thead><tr><th>Assembly</th><th className="pa-r">Measured</th><th>Height / drop</th><th>Layers</th><th>Waste</th></tr></thead>
                <tbody>
                  {items.map((c) => {
                    const t = totals.get(c.id);
                    const qty = t ? (t.total_sf ? `${n0(t.total_sf)} SF` : t.lf ? `${n1(t.lf)} LF` : t.ea ? `${t.ea} EA` : "—") : "—";
                    return [
                      <tr key={c.id} data-pa-row={c.id}>
                        {head(c, t)}
                        <td className="pa-r pa-num">{qty}{t?.lf && t?.total_sf ? <small>{n1(t.lf)} LF</small> : null}</td>
                        <td>{c.measure === "area" || c.measure === "line"
                          ? <><input className="pa-in" type="number" min="0" step="0.5" value={c.height_ft ?? ""} placeholder="—" onChange={(e) => onUpdate(c.id, { height_ft: numOrNull(e.target.value) })} title={c.measure === "line" ? "Bulkhead / drop height" : "Ceiling height"} /><span className="pa-unit">ft</span></>
                          : <span className="pa-muted">—</span>}</td>
                        <td>{c.materials?.some((m) => m.scale === "layers") ? <select value={c.board_layers ?? 1} onChange={(e) => onUpdate(c.id, { board_layers: Number(e.target.value) })}>{LAYER_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}</select> : <span className="pa-muted">—</span>}</td>
                        <td><input className="pa-in pa-sm" type="number" min="0" step="1" value={c.waste_pct ?? 0} onChange={(e) => onUpdate(c.id, { waste_pct: numOrNull(e.target.value) ?? 0 })} /><span className="pa-unit">%</span></td>
                      </tr>,
                      varsRow(c, 5),
                      materialsRow(c, t, 5),
                    ];
                  })}
                </tbody>
              </table>
            </div>
          </section>
        ))}
      </div>
      {zoom && (
        <div className="pa-zoom" role="dialog" aria-label={`${zoom.tag} on the schedule`} onMouseDown={(e) => { if (e.target === e.currentTarget) setZoom(null); }}>
          <div className="pa-zoom-card">
            <div className="pa-zoom-head">
              <b>{zoom.tag}</b><span className="pa-muted"> · as drawn on {zoom.ref.sheet || "the schedule"}</span>
              <span style={{ flex: 1 }} />
              {onShowSource && <button className="pa-btn" onClick={() => { const r = zoom.ref; setZoom(null); onShowSource(r); }}>Open the sheet</button>}
              <button className="pa-close" onClick={() => setZoom(null)} aria-label="Close">×</button>
            </div>
            <SourceThumb refInfo={zoom.ref} render={renderSource} tag={zoom.tag} big />
          </div>
        </div>
      )}
    </div>
  );
}

// the schedule box an assembly was read from, as a picture (small in the row,
// large in the lightbox) — drawn from the PDF on demand
function SourceThumb({ refInfo, render, tag, onOpen = null, big = false }) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setUrl(null); setFailed(false);
    render(refInfo, big ? 1800 : 520).then((u) => { if (live) setUrl(u); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [refInfo, render, big]);
  if (failed) return big ? <p className="pa-muted">Couldn't draw the schedule picture (is the sheet still in the project?).</p> : null;
  if (big) return url ? <img className="pa-zoom-img" src={url} alt={`${tag} as drawn on the schedule`} /> : <p className="pa-muted">Drawing the schedule…</p>;
  return (
    <button type="button" className="pa-thumb" onClick={onOpen} title={`${tag} as drawn on ${refInfo.sheet || "the schedule"} — click to enlarge`}>
      {url ? <img src={url} alt={`${tag} on the schedule`} /> : <span className="pa-thumb-wait" />}
    </button>
  );
}
