// Vanguard — specified products from the project's specifications.
// The spec book (or spec sheets in the drawing set) names the products our
// assemblies must use: a gypsum board brand, a steel framing supplier, the
// ceiling tile. This finds the pages that matter (by section number and
// "manufacturers" wording), lets the AI list what each section calls for,
// keeps only brands that are really on those pages, and maps them onto the
// matching materials of the project's assemblies.

// the sections our scope lives in → what they specify
export const SPEC_SECTIONS = [
  { re: /\b0?9\s?21\s?16(\.23)?\b/, cat: "gypsum_board", label: "Gypsum board assemblies" },
  { re: /\b0?9\s?29\s?00\b/, cat: "gypsum_board", label: "Gypsum board" },
  { re: /\b0?9\s?22\s?16\b/, cat: "steel_framing", label: "Non-structural metal framing" },
  { re: /\b0?9\s?22\s?(00|26|36)\b/, cat: "steel_framing", label: "Supports / suspension" },
  { re: /\b0?5\s?40\s?00\b/, cat: "steel_framing", label: "Cold-formed metal framing" },
  { re: /\b0?9\s?51\s?(00|13|23)\b/, cat: "act_tile", label: "Acoustical ceilings" },
  { re: /\b0?9\s?53\s?00\b/, cat: "ceiling_grid", label: "Ceiling suspension" },
  { re: /\b0?7\s?21\s?(00|13|16|19)\b/, cat: "insulation", label: "Thermal / acoustic insulation" },
  { re: /\b0?7\s?84\s?(00|13|43|46)\b/, cat: "fire_sealant", label: "Firestopping / joint systems" },
  { re: /\b0?7\s?92\s?(00|19)\b/, cat: "acoustic_sealant", label: "Joint / acoustical sealants" },
];
// brands a drywall & acoustics estimator meets — the ones a spec may require
export const BRANDS = {
  gypsum_board: ["CGC", "USG", "Sheetrock", "CertainTeed", "Saint-Gobain", "Georgia-Pacific", "GP", "DensGlass", "DensArmor", "DensShield", "National Gypsum", "Gold Bond", "PABCO", "American Gypsum", "Continental Building Products", "Lafarge", "Siniat"],
  steel_framing: ["Bailey", "Bailey Metal Products", "ClarkDietrich", "Clark Dietrich", "MarinoWARE", "Marino", "SCAFCO", "CEMCO", "Telling", "Super Stud", "Steeler", "Phillips Manufacturing", "Jaimes", "Steel Construction Systems", "Frameworks", "Unimast"],
  act_tile: ["Armstrong", "CGC", "USG", "CertainTeed", "Rockfon", "Hunter Douglas", "Ecophon", "Radar", "Mars", "Cirrus", "Dune", "Ultima", "Optima", "Fine Fissured"],
  ceiling_grid: ["Armstrong", "Prelude", "Silhouette", "Interlude", "CGC", "USG", "Donn", "DX", "Centricitee", "CertainTeed", "Chicago Metallic", "Rockfon"],
  insulation: ["Rockwool", "ROXUL", "Owens Corning", "Johns Manville", "JM", "Knauf", "CertainTeed", "Thermafiber", "Safe'n'Sound", "AFB"],
  fire_sealant: ["Hilti", "3M", "STI", "Specified Technologies", "Tremco", "A/D Fire Protection", "Nelson", "Rectorseal", "Metacaulk", "FireMaster", "Grabber", "Firestop"],
  acoustic_sealant: ["Tremco", "OSI", "Titebond", "Sika", "Grabber", "CGC", "Sheetrock", "Hilti", "3M", "DAP"],
  joint_compound: ["CGC", "Sheetrock", "Synko", "Hamilton", "Easy Sand", "Durabond", "ProForm", "National Gypsum", "Certainteed"],
};
export const CATEGORY_LABELS = {
  gypsum_board: "Gypsum board", steel_framing: "Steel studs & track", act_tile: "Ceiling tile", ceiling_grid: "Ceiling grid",
  insulation: "Insulation", fire_sealant: "Fire / smoke sealant", acoustic_sealant: "Acoustic sealant", joint_compound: "Joint compound", other: "Other",
};
// which material lines a category covers
export const CATEGORY_MATERIALS = {
  gypsum_board: /\b(gypsum board|drywall|shaftliner|shaft liner|liner panel|sheathing|tile backer|glass[- ]mat)\b/i,
  steel_framing: /\b(stud|track|furring|channel|hat channel|z[- ]furring|bridging|deflection|header|joist|c-h|c-t|j-track|grid,? drywall|drywall suspension)\b/i,
  act_tile: /\b(ceiling tile|act\b|acoustical tile|lay-in)/i,
  ceiling_grid: /\b(main tee|cross tee|wall angle|wall mould|grid\b|hanger wire)/i,
  insulation: /\b(insulation|batt|mineral wool|fibreglass|fiberglass|safe ?'?n'? ?sound)\b/i,
  fire_sealant: /\b(fire[- ]rated sealant|firestop|fire caulk|smoke sealant)\b/i,
  acoustic_sealant: /\bacoustic(al)? sealant\b/i,
  joint_compound: /\b(joint compound|mud|tape)\b/i,
};

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const brandRe = (b) => new RegExp(`(^|[^A-Za-z])${esc(b).replace(/\\ /g, "\\s*").replace(/-/g, "[-\\s]?")}([^A-Za-z]|$)`, "i");

/** how likely a page of text is a spec page we care about (0 = not) */
export function specPageScore(text) {
  const t = String(text || "");
  let s = 0;
  for (const sec of SPEC_SECTIONS) if (sec.re.test(t)) s += 3;
  if (/\b(manufacturers?|basis[- ]of[- ]design|acceptable products|approved (manufacturers|products)|products? of|or approved equal|no substitutions)\b/i.test(t)) s += 2;
  if (/\bsection\s+0?[579]\s?\d\d\s?\d\d\b/i.test(t)) s += 1;
  let brands = 0;
  for (const list of Object.values(BRANDS)) for (const b of list) if (b.length > 3 && brandRe(b).test(t)) brands++;
  s += Math.min(3, brands);
  return s;
}

/** the spec section a page belongs to ("09 29 00 Gypsum board"), if it says */
export function sectionOf(text) {
  for (const sec of SPEC_SECTIONS) { const m = String(text || "").match(sec.re); if (m) return { code: m[0].replace(/\s+/g, " "), cat: sec.cat, label: sec.label }; }
  return null;
}

/** brands named in a text, by category */
export function brandsIn(text) {
  const out = {};
  for (const [cat, list] of Object.entries(BRANDS)) {
    const got = list.filter((b) => brandRe(b).test(text));
    if (got.length) out[cat] = [...new Set(got)];
  }
  return out;
}

/** the AI's items, kept only where their brands are on the source pages
 *  (anything it "remembered" rather than read is dropped) */
export function verifyItems(items, sourceText) {
  const src = String(sourceText || "");
  const seen = new Set();
  const out = [];
  for (const it of items || []) {
    if (!it || typeof it !== "object") continue;
    const cat = CATEGORY_LABELS[it.category] ? it.category : "other";
    const makers = (Array.isArray(it.manufacturers) ? it.manufacturers : [it.manufacturers]).map((m) => String(m || "").trim()).filter((m) => m && brandRe(m).test(src));
    const bod = String(it.basis_of_design || "").trim();
    const bodOk = bod && (brandRe(bod.split(/[\s,]+/).slice(0, 2).join(" ")).test(src) || brandRe(bod).test(src));
    const product = String(it.product || "").trim();
    if (!makers.length && !bodOk) continue;   // no brand actually on the page → not a requirement we can show
    const key = `${cat}|${makers.join(",")}|${product}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      category: cat, product, manufacturers: makers, basis_of_design: bodOk ? bod : "",
      substitutions: it.substitutions === true ? "allowed" : it.substitutions === false ? "not allowed" : String(it.substitutions || ""),
      section: String(it.section || "").trim(), source: String(it.source || "").trim(), quote: String(it.quote || "").slice(0, 240),
    });
  }
  return out;
}

/** what a spec item writes onto a material: maker (basis of design first) and a note */
export function specLabel(item) {
  const maker = item.basis_of_design || item.manufacturers[0] || "";
  const alts = item.manufacturers.filter((m) => !item.basis_of_design || !brandRe(m).test(item.basis_of_design));
  return {
    manufacturer: maker,
    note: `Spec${item.section ? ` ${item.section}` : ""}: ${[item.basis_of_design || item.product, alts.length ? `(${alts.join(", ")}${item.substitutions === "allowed" ? ", or approved equal" : ""})` : ""].filter(Boolean).join(" ")}${item.substitutions === "not allowed" ? " — no substitutions" : ""}`.trim(),
  };
}

/** Apply spec items to the assemblies: each material line whose name fits an
 *  item's category gets its manufacturer and a spec note. Returns the patches
 *  [{ condId, materials }] and how many lines changed. */
export function applySpecs(conditions, items) {
  const byCat = new Map();
  for (const it of items || []) if (CATEGORY_MATERIALS[it.category] && !byCat.has(it.category)) byCat.set(it.category, it);
  const patches = [];
  let lines = 0;
  for (const c of conditions || []) {
    let touched = false;
    const mats = (c.materials || []).map((m) => {
      if (m.kind === "labor") return m;
      // most specific first: "drywall suspension grid" is framing, not board
      for (const cat of ["fire_sealant", "acoustic_sealant", "joint_compound", "ceiling_grid", "act_tile", "insulation", "steel_framing", "gypsum_board"]) {
        const it = byCat.get(cat);
        if (!it || !CATEGORY_MATERIALS[cat].test(m.name || "")) continue;
        const { manufacturer, note } = specLabel(it);
        if (m.manufacturer === manufacturer && m.spec_note === note) return m;
        touched = true; lines++;
        return { ...m, manufacturer, spec_note: note };
      }
      return m;
    });
    if (touched) patches.push({ condId: c.id, materials: mats });
  }
  return { patches, lines };
}
