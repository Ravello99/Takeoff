// Vanguard — link assembly material lines to priced items in the material
// catalog. Each line name and each catalog item (name + tags) is read into the
// same handful of properties (what it is, thickness, fire rating, stud depth,
// gauge, screw length, package size…); a line is matched only to items of the
// same kind whose must-match properties agree, then scored on the rest.
// Prices are converted when the units differ (a batt line in SF against a bag,
// a box of 1,000 screws against a box of 8,000, a 4×12 sheet against a 4×8).
// Nothing is applied here — the canvas shows the list for review first.
import { studDepthIn } from "./studSize.js";

const lc = (s) => String(s || "").toLowerCase();
const r2 = (n) => Math.round(n * 100) / 100;
const r4 = (n) => Math.round(n * 10000) / 10000;

function tagsOf(s) {
  const o = {};
  for (const part of String(s || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) o[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
  }
  return o;
}

function kindOf(t) {
  if (/deflection|slotted track|slip track/.test(t)) return "deflection";
  if (/\btrack\b|j-track|runner/.test(t)) return "track";
  if (/structural stud/.test(t)) return "structural";
  if (/c-h stud|ch stud|shaft ?wall stud|e-stud|i-stud/.test(t)) return "chstud";
  if (/\bstud/.test(t)) return "stud";
  if (/channel|\bhat\b|furring|rc-1|resilient/.test(t)) return "channel";
  if (/screw/.test(t)) return "screw";
  if (/tile backer|densshield/.test(t)) return "tilebacker";
  if (/cement (backer )?board|permabase|durock/.test(t)) return "cementboard";
  if (/shaftliner|shaft liner/.test(t)) return "shaftliner";
  if (/gypsum|drywall (board|panel)|\bboard\b/.test(t)) return "board";
  if (/batt|insulation|mineral wool/.test(t)) return "batt";
  if (/compound|\bmud\b/.test(t)) return "compound";
  if (/\btape\b/.test(t) && !/mounting/.test(t)) return "tape";
  if (/main tee|main runner/.test(t)) return "maintee";
  if (/cross tee/.test(t)) return "crosstee";
  if (/ceiling tile|acoustic tile|\btile\b/.test(t)) return "tile";
  if (/wall angle|wall moulding|wall molding/.test(t)) return "angle";
  if (/hanger wire|tie wire/.test(t)) return "wire";
  if (/corner bead|\bbead\b/.test(t)) return "bead";
  if (/sealant|caulk/.test(t)) return "sealant";
  return "other";
}

/** The properties of a material line or catalog item. */
export function propsOf(item) {
  const tg = tagsOf(item?.tags);
  const t = lc(`${item?.product || ""} ${item?.name || ""}`);
  const p = { kind: tg.kind === "tool" ? "tool" : kindOf(t) };
  if (["board", "tilebacker", "cementboard", "shaftliner"].includes(p.kind)) {
    const th = tg.thickness || (t.match(/\b(1\/2|5\/8|3\/4|1\/4|3\/8)\s*(?:"|in\b|-in)/) || [])[1];
    p.thickness = th ? th.replace(/"/g, "") : "";
    p.fire = tg.fire ? tg.fire.replace("none", "") : /type[- ]?c\b|fireguard c/.test(t) ? "type-c" : /type[- ]?x\b|fireguard|firecode/.test(t) ? "type-x" : "";
    p.moisture = tg.moisture === "yes" || /moisture|\bmr\b|mold|m2tech|densarmor|water[- ]?resistant/.test(t);
    p.abuse = tg.abuse === "yes" || /abuse|impact/.test(t);
    p.sound = tg.sound === "yes" || /sound|silentfx|quietrock/.test(t);
    p.ceiling = tg.ceiling === "yes" || /sag[- ]resistant|ceiling board/.test(t);
    const sh = (tg.sheet || (t.match(/\b(\d)\s*[x×]\s*(\d{1,2})\b/) || []).slice(1, 3).join("x")).replace("×", "x");
    p.sheet = /^\dx\d{1,2}$/.test(sh) ? sh : "";
  }
  if (["stud", "structural", "chstud", "track", "deflection"].includes(p.kind)) {
    p.depth = studDepthIn(tg.depth || t) || null;
    const ga = tg.gauge || (t.match(/\b(\d{2})\s*ga\b/) || [])[1];
    p.gauge = ga ? String(ga).replace(/ga$/, "") : "";
  }
  if (p.kind === "screw") {
    const m = t.match(/(?:#?\d+|\d\/\d")\s*[x×]\s*([\d\-/]+)\s*(?:"|in\b)/);
    p.length = (tg.length || (m && m[1]) || (t.match(/\b(\d+(?:-\d\/\d+)?|\d\/\d+)\s*"/) || [])[1] || "").replace(/"/g, "");
    p.use = tg.use || (/framing|pan|wafer|truss|hex|tek|metal screw/.test(t) ? "framing" : /laminat/.test(t) ? "laminating" : /concrete|drillcrete/.test(t) ? "concrete" : "drywall");
    const cnt = (tg.package || t).match(/(?:box of|\()\s*([\d,]+)\s*(?:pack|\)|$)/) || (tg.package || t).match(/box of ([\d,]+)/);
    p.count = cnt ? Number(cnt[1].replace(/,/g, "")) : null;
    p.typeS = /type s\b|fine/.test(t);
  }
  if (p.kind === "batt") {
    const th = tg.thickness || (t.match(/\b(\d+(?:-\d\/\d)?)\s*"/) || [])[1];
    p.thickness = th ? studDepthIn(`${String(th).replace(/"/g, "")}"`) : null;
    p.width = tg.width ? studDepthIn(tg.width) : null;
    p.acoustic = /acoustic|sound|safe'n'sound|mineral wool/.test(t);
  }
  if (p.kind === "maintee" || p.kind === "crosstee") {
    const m = tg.length || (t.match(/\b(\d{1,2})\s*(?:'|ft)/) || [])[1];
    p.len = m ? Number(String(m).replace(/'/g, "")) : null;
  }
  if (p.kind === "compound") p.ctype = tg.type || (/lightweight|lite|light/.test(t) ? "lightweight" : /setting|durabond|easy sand/.test(t) ? "setting" : "all-purpose");
  if (p.kind === "tape") p.ttype = tg.type || (/mesh|fiberglass/.test(t) ? "mesh" : /paperless|fibafuse/.test(t) ? "paperless" : "paper");
  return p;
}

const sheetSf = (s) => { const m = /^(\d)x(\d{1,2})$/.exec(s || ""); return m ? +m[1] * +m[2] : 0; };

/** Score one catalog item for one line → { score, factor, why[] } or null (not a candidate). */
export function scoreMatch(line, item, lp = propsOf(line), ip = propsOf(item)) {
  if (lp.kind === "other" || lp.kind !== ip.kind) return null;
  let s = 60, factor = 1;
  const why = [];
  const unitL = lc(line.unit), unitI = lc(item.unit);
  switch (lp.kind) {
    case "board": case "tilebacker": case "cementboard": case "shaftliner": {
      if (lp.thickness && ip.thickness && lp.thickness !== ip.thickness) return null;
      if (lp.fire && ip.fire !== lp.fire) return null;
      if (lp.moisture && !ip.moisture) return null;
      if (!lp.fire && ip.fire) { s -= 8; why.push(`${ip.fire.replace("-", " ")} (not asked for)`); }
      if (!lp.moisture && ip.moisture) { s -= 12; why.push("moisture-resistant (not asked for)"); }
      for (const k of ["abuse", "sound", "ceiling"]) {
        if (lp[k] && !ip[k]) return null;
        if (!lp[k] && ip[k]) { s -= 15; why.push(`${k === "ceiling" ? "ceiling board" : k + "-resistant"} (not asked for)`); }
      }
      if (lp.sheet && ip.sheet) {
        if (lp.sheet === ip.sheet) s += 15;
        else { factor = sheetSf(lp.sheet) / (sheetSf(ip.sheet) || sheetSf(lp.sheet)); s -= 6; why.push(`priced from a ${ip.sheet.replace("x", "×")} sheet`); }
      }
      break;
    }
    case "stud": case "structural": case "chstud": case "track": case "deflection": {
      if (lp.depth && ip.depth && Math.abs(lp.depth - ip.depth) > 0.01) return null;
      if (lp.gauge && ip.gauge && lp.gauge !== ip.gauge) return null;
      if (lp.depth && ip.depth) s += 15;
      if (lp.gauge && ip.gauge) s += 10;
      if (/1-1\/4"? flange/.test(lc(item.name)) || lc(item.flange).startsWith("1-1/4")) s += 3;
      if (unitI === "pc" && /10'/.test(item.length || item.name)) why.push("priced as a 10' piece");
      break;
    }
    case "screw": {
      if (lp.use !== ip.use) return null;
      if (lp.length && ip.length) { if (lp.length !== ip.length) return null; s += 15; }
      if (lp.count && ip.count) { factor = lp.count / ip.count; s += 8; if (factor !== 1) why.push(`box of ${ip.count.toLocaleString()} → per ${lp.count.toLocaleString()}`); }
      else if (lp.count && !ip.count) { s -= 15; why.push("sold by weight — check the count per box"); }
      if (lp.typeS && /fine/.test(lc(item.name))) s += 4;
      break;
    }
    case "batt": {
      if (lp.thickness && ip.thickness && Math.abs(lp.thickness - ip.thickness) > 0.3) return null;
      if (lp.thickness && ip.thickness) s += 10;
      if (ip.width && Math.abs(ip.width - 16) < 0.5) s += 6;   // fits 16" o.c. steel
      else if (ip.width && Math.abs(ip.width - 15) < 0.5) s += 3;
      if (lp.acoustic && !ip.acoustic) { s -= 10; why.push("thermal batt for an acoustic line"); }
      if (unitL === "sf" && Number(item.per) > 0 && unitI !== "sf") { factor = 1 / Number(item.per); why.push(`${item.unit || "bag"} of ${item.per} SF → per SF`); }
      break;
    }
    case "maintee": case "crosstee":
      if (lp.len && ip.len && lp.len !== ip.len) return null;
      if (lp.len && ip.len) s += 15;
      break;
    case "compound":
      if (lp.ctype === ip.ctype) s += 15; else s -= 10;
      break;
    case "tape":
      if (lp.ttype === ip.ttype) s += 15; else return null;
      break;
    default: break;
  }
  if (item.unit_cost == null || item.unit_cost === "") { s -= 25; why.push("no price in the catalog"); }
  if (/unavailable/.test(lc(item.tags))) { s -= 10; why.push("listed unavailable"); }
  return { score: Math.max(0, Math.min(100, s)), factor: r4(factor), why };
}

/** The best catalog items for a line, best first. */
export function candidatesFor(line, library, n = 4) {
  const lp = propsOf(line);
  const out = [];
  for (const item of library || []) {
    const r = scoreMatch(line, item, lp, propsOf(item));
    if (r) out.push({ item, ...r });
  }
  return out.sort((a, b) => b.score - a.score || (Number(a.item.unit_cost) || 1e9) - (Number(b.item.unit_cost) || 1e9)).slice(0, n);
}

export const lineIsPriced = (m) => m && m.unit_cost != null && m.unit_cost !== "" && Number.isFinite(Number(m.unit_cost));
const isMaterial = (m) => m && m.name && m.kind !== "labor";

/** Every material line of the given assemblies, with its best match.
 *  status: "linked" (already linked to a priced catalog item) | "match" (≥ 75) | "check" (50–74) | "none". */
export function proposeLinks(assemblies, library) {
  const byId = new Map((library || []).map((m) => [m.id, m]));
  const rows = [];
  for (const c of assemblies || []) (c.materials || []).forEach((m, mi) => {
    if (!isMaterial(m)) return;
    const linked = m.lib_id && byId.get(m.lib_id);
    if (linked && lineIsPriced(linked)) { rows.push({ condId: c.id, tag: c.finish_tag, mi, line: m, status: "linked", pick: linked.id, cands: [{ item: linked, score: 100, factor: Number(m.cost_factor) || 1, why: [] }] }); return; }
    const cands = candidatesFor(m, library);
    const best = cands[0];
    const status = !best || best.score < 50 ? "none" : best.score >= 75 && lineIsPriced(best.item) ? "match" : "check";
    rows.push({ condId: c.id, tag: c.finish_tag, mi, line: m, status, pick: status === "none" ? "" : best.item.id, cands });
  });
  return rows;
}

/** The patch that links a line to a catalog item (price converted to the line's unit). */
export function linkPatch(item, factor = 1) {
  const cost = lineIsPriced(item) ? r2(Number(item.unit_cost) * factor) : undefined;
  return {
    lib_id: item.id, unit_cost: cost, ...(factor !== 1 ? { cost_factor: factor } : { cost_factor: undefined }),
    price_src: item.name, price_manual: undefined,
    ...(item.sku ? { sku: item.sku } : {}), ...(item.manufacturer ? { manufacturer: item.manufacturer } : {}), ...(item.supplier ? { supplier: item.supplier } : {}),
  };
}

/** Linked lines whose catalog price changed → the same lines repriced. Same array when nothing changed. */
export function repriceLinked(assemblies, library) {
  const byId = new Map((library || []).map((m) => [m.id, m]));
  let any = false;
  const next = (assemblies || []).map((c) => {
    let touched = false;
    const materials = (c.materials || []).map((m) => {
      const it = m.lib_id && byId.get(m.lib_id);
      if (!it || !lineIsPriced(it) || m.price_manual) return m;
      const cost = r2(Number(it.unit_cost) * (Number(m.cost_factor) || 1));
      if (Number(m.unit_cost) === cost) return m;
      touched = true;
      return { ...m, unit_cost: cost };
    });
    if (!touched) return c;
    any = true;
    return { ...c, materials };
  });
  return any ? next : assemblies;
}
