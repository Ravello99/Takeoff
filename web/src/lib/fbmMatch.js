// myFBM list items → the price list (Materials).
// An item is matched by the FBM item number saved on a material the first
// time it's linked (fbm_sku), then by the material's own SKU, then by exact
// name; otherwise the price matcher's best guesses are offered and the
// estimator picks. Linking saves fbm_sku, so the next sync matches by itself.
import { withPrice, guessCategory } from "./materialCatalog.js";
import { candidatesFor } from "./catalogMatch.js";

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const normUnit = (u) => {
  const s = norm(u).replace(/\s+/g, "");
  if (/^(ea|each|pc|pcs|piece|pieces|unit)$/.test(s)) return "ea";
  if (/^(bx|box|boxes)$/.test(s)) return "box";
  if (/^(sht|sheet|sheets|sh)$/.test(s)) return "sheet";
  if (/^(lf|lnft|linft|ft|foot|feet)$/.test(s)) return "lf";
  if (/^(bdl|bundle|bundles|bd)$/.test(s)) return "bundle";
  if (/^(pail|pl|bucket)$/.test(s)) return "pail";
  if (/^(roll|rl|rolls)$/.test(s)) return "roll";
  if (/^(bag|bg|bags)$/.test(s)) return "bag";
  if (/^(ctn|carton|case|cs)$/.test(s)) return "case";
  return s;
};

/** One row per FBM item: { item, id, how, candidates, old, unitWarn } —
 *  how: "fbm" | "sku" | "name" | "guess" | null (no match). */
export function matchFbm(library, items) {
  const lib = library || [];
  const byFbm = new Map(), bySku = new Map(), byName = new Map();
  for (const m of lib) {
    if (m.fbm_sku) byFbm.set(norm(m.fbm_sku), m);
    if (m.sku) bySku.set(norm(m.sku), m);
    byName.set(norm(m.name), m);
  }
  const taken = new Set();
  return (items || []).map((item) => {
    const k = norm(item.sku);
    let m = byFbm.get(k), how = m ? "fbm" : null;
    if (!m && (m = bySku.get(k))) how = "sku";
    if (!m && (m = byName.get(norm(item.name)))) how = "name";
    const candidates = candidatesFor({ name: item.name, product: item.name }, lib, 4)
      .map((c) => ({ id: c.item.id, name: c.item.name, score: c.score }));
    if (!m && candidates[0] && candidates[0].score >= 80 && !taken.has(candidates[0].id)) { m = lib.find((x) => x.id === candidates[0].id); how = "guess"; }
    if (m && taken.has(m.id) && how !== "fbm") { m = null; how = null; }
    if (m) taken.add(m.id);
    const unitWarn = !!(m && item.unit && m.unit && normUnit(item.unit) !== normUnit(m.unit));
    return { item, id: m ? m.id : null, how, candidates, old: m ? m.unit_cost ?? null : null, unitWarn };
  });
}

/** Apply the estimator's choices: rows [{ item, id }] (id null = skip,
 *  "new" = add it as a material). Returns the new library. */
export function applyFbm(library, rows, newId, date) {
  const byId = new Map((library || []).map((m) => [m.id, m]));
  const added = [];
  for (const r of rows) {
    if (!r.id) continue;
    if (r.id === "new") {
      const base = { id: newId(), name: r.item.name || `FBM ${r.item.sku}`, unit: normUnit(r.item.unit) || "ea", per: 1, basis: "area", round: true,
        note: "", supplier: "FBM", fbm_sku: r.item.sku, name_auto: false };
      base.category = guessCategory(base);
      added.push(withPrice(base, r.item.unit_cost, "myFBM", date));
      continue;
    }
    const m = byId.get(r.id);
    if (!m) continue;
    byId.set(m.id, { ...withPrice(m, r.item.unit_cost, "myFBM", date), fbm_sku: r.item.sku, supplier: m.supplier || "FBM" });
  }
  return [...(library || []).map((m) => byId.get(m.id) || m), ...added];
}
