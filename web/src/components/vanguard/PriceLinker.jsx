// Vanguard — "Link prices": every material line of the given assemblies,
// matched to a priced item in the material catalog (lib/catalogMatch). The
// estimator reviews the list — swap the item, or type a price by hand for
// lines the catalog doesn't carry — and Apply writes it. Lines are grouped by
// name, so the same stud in seven assemblies is one decision.
import React, { useMemo, useState } from "react";
import { proposeLinks, linkPatch, lineIsPriced } from "../../lib/catalogMatch.js";
import "../../styles/priceLinker.css";

const money = (n) => (n == null || !Number.isFinite(Number(n)) ? "—" : `$${Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const STATUS = {
  none: ["Needs a price", "pl-none"],
  check: ["Check", "pl-check"],
  match: ["Matched", "pl-match"],
  linked: ["Linked", "pl-linked"],
  manual: ["Priced by hand", "pl-linked"],
};

export default function PriceLinker({ assemblies, library, onApply, onClose, title = "Link prices" }) {
  const groups = useMemo(() => {
    const by = new Map();
    for (const r of proposeLinks(assemblies, library)) {
      const k = `${r.line.name}|${r.line.unit || ""}`;
      let g = by.get(k);
      if (!g) by.set(k, (g = { key: k, line: r.line, rows: [], cands: r.cands, status: r.status, pick: r.pick }));
      g.rows.push(r);
      // a group is only "linked" if every copy is
      if (r.status !== "linked" && g.status === "linked") { g.status = r.status; g.pick = r.pick; g.cands = r.cands; }
    }
    for (const g of by.values()) {
      if (g.status !== "linked" && g.rows.every((r) => r.line.price_manual && lineIsPriced(r.line))) g.status = "manual";
      g.tags = [...new Set(g.rows.map((r) => r.tag).filter(Boolean))];
    }
    const order = { none: 0, check: 1, match: 2, manual: 3, linked: 4 };
    return [...by.values()].sort((a, b) => order[a.status] - order[b.status] || a.line.name.localeCompare(b.line.name));
  }, [assemblies, library]);

  const [pick, setPick] = useState(() => Object.fromEntries(groups.map((g) => [g.key, g.pick || ""])));
  const [manual, setManual] = useState(() => Object.fromEntries(groups.map((g) => [g.key, g.status === "manual" ? String(g.line.unit_cost) : ""])));
  const [include, setInclude] = useState(() => Object.fromEntries(groups.map((g) => [g.key, g.status === "match" || g.status === "check"])));
  const [filter, setFilter] = useState("all");

  const libById = useMemo(() => new Map((library || []).map((m) => [m.id, m])), [library]);
  const candFor = (g, id) => g.cands.find((c) => c.item.id === id) || (libById.get(id) ? { item: libById.get(id), score: 0, factor: 1, why: ["picked by hand"] } : null);
  const priceOf = (g) => {
    const c = pick[g.key] && candFor(g, pick[g.key]);
    if (c && lineIsPriced(c.item)) return Math.round(Number(c.item.unit_cost) * c.factor * 100) / 100;
    const m = Number(manual[g.key]);
    return manual[g.key] !== "" && Number.isFinite(m) ? m : null;
  };
  const counts = groups.reduce((o, g) => ({ ...o, [g.status]: (o[g.status] || 0) + 1 }), {});
  const stillUnpriced = groups.filter((g) => priceOf(g) == null).length;
  const shown = groups.filter((g) => filter === "all" || (filter === "needs" ? priceOf(g) == null || g.status === "check" : g.status === filter));
  const nChecked = groups.filter((g) => include[g.key]).length;

  // every catalog item of the same kind, for a hand pick when the match is wrong
  const sameKind = (g) => {
    const ids = new Set(g.cands.map((c) => c.item.id));
    const want = (g.cands[0]?.item?.category) || "";
    return (library || []).filter((m) => !ids.has(m.id) && (!want || m.category === want)).slice(0, 80);
  };

  function apply() {
    const out = new Map();   // condId → [{ mi, patch }]
    for (const g of groups) {
      if (!include[g.key]) continue;
      const c = pick[g.key] && candFor(g, pick[g.key]);
      let patch = null;
      if (c) patch = linkPatch(c.item, c.factor);
      else if (manual[g.key] !== "" && Number.isFinite(Number(manual[g.key]))) patch = { unit_cost: Math.round(Number(manual[g.key]) * 100) / 100, price_manual: true, lib_id: undefined, cost_factor: undefined, price_src: "entered by hand" };
      if (!patch) continue;
      for (const r of g.rows) { const l = out.get(r.condId) || []; l.push({ mi: r.mi, patch }); out.set(r.condId, l); }
    }
    onApply(out);
  }

  return (
    <div className="pl-root" role="dialog" aria-label={title}>
      <div className="pl-card">
        <div className="pl-head">
          <div>
            <h2>{title}</h2>
            <p className="pl-muted">Each material line matched to an item in the price list by what it is — thickness, fire rating, stud size and gauge, screw length, package size. Nothing changes until you press Apply.</p>
          </div>
          <button type="button" className="pl-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="pl-bar">
          <div className="pl-seg">
            {[["all", "All", groups.length], ["needs", "Needs attention", groups.filter((g) => priceOf(g) == null || g.status === "check").length], ["match", "Matched", counts.match || 0], ["linked", "Already linked", counts.linked || 0]].map(([id, label, n]) => (
              <button key={id} type="button" className={filter === id ? "is-on" : ""} onClick={() => setFilter(id)}>{label} <span>{n}</span></button>
            ))}
          </div>
          {stillUnpriced > 0 && <span className="pl-warn">{stillUnpriced} line{stillUnpriced === 1 ? "" : "s"} still without a price — pick an item or type the price</span>}
        </div>
        <div className="pl-body">
          {!library?.length && <p className="pl-empty">The price list is empty — import one under Pre-Made Assemblies → Materials first.</p>}
          <table className="pl-table">
            <thead><tr><th /><th>Status</th><th>Material line</th><th>Price list item</th><th className="pl-r">Price</th></tr></thead>
            <tbody>
              {shown.map((g) => {
                const [label, cls] = STATUS[g.status];
                const c = pick[g.key] && candFor(g, pick[g.key]);
                const price = priceOf(g);
                const needs = price == null;
                return (
                  <tr key={g.key} className={needs ? "pl-row-needs" : ""}>
                    <td><input type="checkbox" checked={!!include[g.key]} onChange={(e) => setInclude((x) => ({ ...x, [g.key]: e.target.checked }))} aria-label={`Apply ${g.line.name}`} /></td>
                    <td><span className={`pl-badge ${needs ? "pl-none" : cls}`}>{needs ? "Needs a price" : label}</span>{c && c.score > 0 && g.status !== "linked" && <small className="pl-score">{c.score}%</small>}</td>
                    <td className="pl-line"><b>{g.line.name}</b><small>per {g.line.unit || "unit"} · {g.tags.length > 4 ? `${g.tags.slice(0, 4).join(", ")} +${g.tags.length - 4}` : g.tags.join(", ")}</small></td>
                    <td className="pl-pick">
                      <select value={pick[g.key] || ""} onChange={(e) => { const v = e.target.value; setPick((x) => ({ ...x, [g.key]: v })); setInclude((x) => ({ ...x, [g.key]: true })); }}>
                        <option value="">{g.cands.length ? "— none, price it by hand —" : "No match in the price list — price it by hand"}</option>
                        {g.cands.length > 0 && <optgroup label="Best matches">{g.cands.map((x) => <option key={x.item.id} value={x.item.id}>{x.item.name}{lineIsPriced(x.item) ? ` — ${money(x.item.unit_cost)}/${x.item.unit || "unit"}` : " — no price"}</option>)}</optgroup>}
                        <optgroup label="Other items">{sameKind(g).map((m) => <option key={m.id} value={m.id}>{m.name}{lineIsPriced(m) ? ` — ${money(m.unit_cost)}/${m.unit || "unit"}` : ""}</option>)}</optgroup>
                      </select>
                      {c?.why?.length > 0 && <small className="pl-why">{c.why.join(" · ")}</small>}
                    </td>
                    <td className="pl-r pl-price">
                      {c && lineIsPriced(c.item) ? <><b>{money(price)}</b><small>/{g.line.unit || "unit"}</small></>
                        : <span className="pl-manual">$<input type="number" min="0" step="0.01" placeholder="price" value={manual[g.key]} onChange={(e) => { const v = e.target.value; setManual((x) => ({ ...x, [g.key]: v })); setInclude((x) => ({ ...x, [g.key]: v !== "" })); }} aria-label={`Price for ${g.line.name}`} /><small>/{g.line.unit || "unit"}</small></span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="pl-foot">
          <span className="pl-muted">Prices are converted to each line's unit (a bag of batts → per SF, a box of 8,000 screws → per box of 1,000). Linked lines follow price-list updates.</span>
          <button type="button" className="pl-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="pl-btn pl-primary" disabled={!nChecked} onClick={apply}>Apply {nChecked} line{nChecked === 1 ? "" : "s"}</button>
        </div>
      </div>
    </div>
  );
}
