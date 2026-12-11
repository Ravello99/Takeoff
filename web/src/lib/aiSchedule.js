// Vanguard — turn wall and ceiling types read by the AI from a schedule into
// assemblies. Ceilings: lay-in ACT (2×2 / 2×4), board on drywall grid, or
// board on channel (ceilingToAssembly). Walls: Each wall type starts from the closest Vanguard default
// (shaft wall, furring, 2-layer rated, acoustic, to-deck, standard) and is
// then adjusted: tag, description, stud size/gauge/spacing, board layers,
// height, insulation. Estimators review every row before it's created.
import { DRYWALL_DEFAULTS } from "./drywallDefaults.js";
import { metalStudSize, fixStudText } from "./studSize.js";

const byTag = (tag) => DRYWALL_DEFAULTS.find((t) => t.finish_tag === tag);
const clone = (v) => JSON.parse(JSON.stringify(v));
const str = (v) => (v == null ? "" : String(v).trim());
const num = (v) => {
  const n = Number(String(v ?? "").replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** Clean one AI row into the fields the review table edits. */
export function normalizeWall(w) {
  const height = str(w?.height).toLowerCase();
  const layers = num(w?.layers_per_side);
  const sides = num(w?.sides);
  const ceilingType = str(w?.ceiling_type).toLowerCase();
  const isCeiling = str(w?.kind).toLowerCase() === "ceiling" || ["act", "drywall_grid", "drywall_channel"].includes(ceilingType);
  return {
    kind: isCeiling ? "ceiling" : "wall",
    // drywall ceilings are U-bar + furring channel on rods unless the schedule says grid
    ceiling_type: ["act", "drywall_grid", "drywall_channel"].includes(ceilingType) ? ceilingType
      : (isCeiling ? (/tile|act\b|lay.?in/i.test(`${w?.description}`) ? "act" : /suspension (grid|system)|drywall grid|\btee\b|armstrong|dgs/i.test(`${w?.description} ${w?.grid}`) ? "drywall_grid" : "drywall_channel") : ""),
    tile_size: /2\s*[x×]\s*4|24\s*[x×]\s*48|600\s*[x×]\s*1200/i.test(`${w?.tile_size} ${w?.description}`) ? "2x4" : /2\s*[x×]\s*2|24\s*[x×]\s*24|600\s*[x×]\s*600/i.test(`${w?.tile_size} ${w?.description}`) ? "2x2" : "",
    tile_product: str(w?.tile_product),
    grid: str(w?.grid),
    ceiling_height: str(w?.ceiling_height),
    tag: str(w?.tag) || "?",
    description: fixStudText(str(w?.description)),
    stud_size: metalStudSize(str(w?.stud_size)) || str(w?.stud_size),   // "2x4" / "92mm" → 3-5/8" (or the closest stocked size)
    stud_gauge: str(w?.stud_gauge).replace(/\s*(gauge|ga\.?)$/i, "ga"),
    stud_oc: [12, 16, 19.2, 24].includes(num(w?.stud_oc)) ? num(w?.stud_oc) : (num(w?.stud_oc) || 16),
    board: str(w?.board),
    layers_per_side: layers && layers <= 4 ? layers : null,   // null = keep the base assembly's layers
    sides: sides === 1 ? 1 : 2,
    to_deck: /deck|structure|u\/s|underside|full height/.test(height) || (w?.shaft_wall === true && !height),
    height_text: str(w?.height),
    fire_rating: str(w?.fire_rating),
    // the sealant at the head and base of the wall: fire or smoke, as listed;
    // a rated wall with none named gets fire sealant
    // the sealant at the head and base of the wall. Schedules often don't
    // list it: it's assumed from the rating — any hour rating, UL/ULC design
    // or "fire separation" → fire sealant; a smoke partition → smoke sealant
    head_seal: sealFor(w),
    rating_hours: ratingHours(w),
    insulation: str(w?.insulation),
    stc: str(w?.stc),
    shaft_wall: w?.shaft_wall === true || /shaft/i.test(`${w?.description} ${w?.notes}`),
    furring: w?.furring === true || /furr/i.test(`${w?.description} ${w?.stud_size}`),
    notes: str(w?.notes),
    variables: Array.isArray(w?.variables) ? w.variables.filter((v) => v && (v.label || v.with)).map((v) => ({
      label: str(v.label) || str(v.with), where: str(v.where), kind: ["swap", "add", "note"].includes(v.kind) ? v.kind : "note", replaces: str(v.replaces), with: str(v.with),
    })) : [],
  };
}

/** Which Vanguard default this wall type is closest to. */
export function baseFor(w) {
  if (w.shaft_wall) return "SW1";
  if (w.furring || w.sides === 1) return "F1";
  if ((w.layers_per_side || 1) >= 2) return "W5";
  if (w.insulation && w.to_deck) return "W4";
  if (w.insulation) return "W2";
  if (w.to_deck) return "W3";
  return "W1";
}

const describe = (w) => {
  if (w.description) return w.description;
  const parts = [
    w.stud_size && `${w.stud_size}${w.stud_gauge ? ` ${w.stud_gauge}` : ""} studs @ ${w.stud_oc}" o.c.`,
    w.board && `${w.layers_per_side || 1} layer${(w.layers_per_side || 1) > 1 ? "s" : ""} ${w.board} ${w.sides === 2 ? "each side" : "one side"}`,
    w.insulation, w.to_deck ? "to deck" : w.height_text, w.fire_rating,
  ].filter(Boolean);
  return parts.join(", ");
};

/** Stud / track / board material names that follow a stud size, gauge and board type. */
export function renameWallMaterials(materials, { stud_size: size, stud_gauge: gauge, board } = {}) {
  return (materials || []).map((m) => {
    let name = m.name;
    if (size && /^(Stud|Track|Deflection track|C-H stud|J-track)\b/.test(name)) {
      name = name.replace(/(\d+(-\d+\/\d+)?"|\d+-\d+\/\d+"|\d+\s?mm)/, size.replace(/\s*C-H$/i, ""));
      if (gauge) name = name.replace(/\b\d{2}\s?ga\b/, gauge);
    } else if (gauge && /^(Stud|Track|Deflection track|C-H stud|J-track)\b/.test(name)) name = name.replace(/\b\d{2}\s?ga\b/, gauge);
    if (board && /^Gypsum board/.test(name)) name = `Gypsum board ${board}, 4×12`;
    return name === m.name ? m : { ...m, name, lib_id: undefined };
  });
}

/** One reviewed ceiling type → an assembly: ACT (by tile size), board on
 *  drywall grid, or board on carrying/furring channel. */
export function ceilingToAssembly(w) {
  const base = w.ceiling_type === "act" ? (w.tile_size === "2x4" ? "C2" : "C1") : w.ceiling_type === "drywall_channel" ? "C4" : "C3";
  const t = clone(byTag(base));
  t.finish_tag = w.tag;
  t.category = "Ceilings";
  t.measure = "area";
  const ftIn = String(w.ceiling_height || "").match(/(\d+)\s*'\s*-?\s*(\d+)?/);
  if (ftIn) t.height_ft = Number(ftIn[1]) + (Number(ftIn[2]) || 0) / 12;
  const desc = w.description || [w.ceiling_type === "act" ? `ACT ${w.tile_size || "2×2"}${w.tile_product ? ` ${w.tile_product}` : ""}` : `Gypsum board ceiling${w.board ? `, ${w.board}` : ""}`,
    w.grid, w.ceiling_height && `at ${w.ceiling_height}`].filter(Boolean).join(", ");
  t.spec = { ...(t.spec || {}), description: desc,
    remarks: `Read by AI from the ceiling schedule${w.fire_rating ? ` · ${w.fire_rating}` : ""}${w.notes ? ` · ${w.notes}` : ""}` };
  t.materials = (t.materials || []).map((m) => {
    if (w.ceiling_type === "act" && w.tile_product && /^Ceiling tile/.test(m.name)) return { ...m, name: `Ceiling tile ${w.tile_size === "2x4" ? "2×4" : "2×2"} ${w.tile_product}` };
    if (w.board && /^Gypsum board/.test(m.name)) return { ...m, name: `Gypsum board ${w.board} ceiling, 4×12` };
    return m;
  });
  if (w.layers_per_side) t.board_layers = w.layers_per_side;
  if (t.hanger && /threaded|all.?thread/i.test(`${w.description} ${w.grid} ${w.notes}`)) t.hanger = "threaded";
  if (w.variables?.length) t.variables = w.variables.map((v, i) => ({ id: `v${Date.now().toString(36)}${i}`, ...v, share_pct: 0 }));
  return t;
}

// fire / smoke caulking at the top and bottom of a rated wall: 4 beads per LF
// of wall (head and base, both sides) at ~30 LF of bead per tube
function withHeadSeal(t, seal, hours) {
  if (!seal) return t;
  const hr = hours ? `${hours} HR ` : "";
  const name = seal === "smoke" ? "Smoke sealant (tube), top & bottom of wall" : `Fire-rated sealant (tube), top & bottom of ${hr}wall`;
  const note = seal === "smoke" ? "head-of-wall and base joints, both sides — smoke partition"
    : `head-of-wall and base joints, both sides — ${hr ? `${hr}rated assembly` : "rated assembly (hours not stated)"}; assumed from the rating where the schedule doesn't list it`;
  const mats = t.materials || [];
  const ac = mats.findIndex((m) => /^Acoustic sealant/i.test(m.name));
  // smoke sealant usually is the acoustical sealant line, named as listed
  if (seal === "smoke" && ac >= 0) { mats[ac] = { ...mats[ac], name, note }; return t; }
  t.materials = [...mats, { name, per: 7.5, basis: "linear", unit: "tube", note }];
  return t;
}

const NOT_RATED = /^(n\/?a|none|non[- ]?(fire[- ]?)?rated|0\s*(h|hr|hrs|hour|hours)?|-|—)$/i;
const allText = (w) => [w?.fire_rating, w?.description, w?.notes, w?.tag, w?.stc && "", ...(Array.isArray(w?.variables) ? w.variables.map((v) => `${v.label} ${v.with}`) : [])].filter(Boolean).join(" ");
/** the hour rating a wall type carries (0 = not rated, null = rated, hours unknown) */
export function ratingHours(w) {
  const fr = str(w?.fire_rating);
  if (fr && NOT_RATED.test(fr)) return 0;
  const t = allText(w);
  const m = t.match(/(\d+\s*[- ]\s*\d\s*\/\s*\d|\d\s*\/\s*\d|\d+(?:\.\d+)?)\s*-?\s*(h|hr|hrs|hour|hours)\b/i) || t.match(/\b(45|60|90|120|180)\s*-?\s*min/i);
  if (m) {
    if (/min/i.test(m[0])) return Number(m[1]) / 60;
    const mixed = m[1].match(/^(\d+)\s*[- ]\s*(\d)\s*\/\s*(\d)$/), frac = m[1].match(/^(\d)\s*\/\s*(\d)$/);
    if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
    if (frac) return Number(frac[1]) / Number(frac[2]);
    return Number(m[1]) || null;
  }
  if (/\b(UL|ULC|cUL)\b|\b(U|V|W)\s?-?\s?\d{3}\b|fire\s*(separation|rated|resistance|wall|barrier|partition)/i.test(t) && !/non[- ]?rated/i.test(t)) return null;
  return 0;
}
/** "fire" | "smoke" | "" — the sealant at the head and base of the wall */
export function sealFor(w) {
  const v = str(w?.head_seal).toLowerCase();
  if (v === "fire" || v === "smoke") return v;
  const h = ratingHours(w);
  if (h !== 0) return "fire";   // rated (hours known or not): fire sealant, which is smoke-rated too
  return /smoke\s*(partition|barrier|separation|seal|tight|compartment)/i.test(allText(w)) ? "smoke" : "";
}

/** One reviewed wall (or ceiling) type → an assembly (template) ready for the library or a project. */
export function wallToAssembly(w) {
  if (w.kind === "ceiling") return ceilingToAssembly(w);
  return withHeadSeal(wallToAssemblyBase(w), w.head_seal ?? sealFor(w), w.rating_hours ?? ratingHours(w));
}
function wallToAssemblyBase(w) {
  const t = clone(byTag(baseFor(w)) || byTag("W1"));
  t.finish_tag = w.tag;
  t.category = w.shaft_wall ? "Shaft walls" : w.furring || w.sides === 1 ? "Furring" : "Walls";
  t.measure = "wall";
  t.stud_oc_in = w.stud_oc;
  if (w.layers_per_side) t.board_layers = w.layers_per_side;
  t.height_ft = w.to_deck ? 14 : 10;
  t.spec = { ...(t.spec || {}), description: describe(w),
    remarks: `Read by AI from the partition schedule${w.fire_rating ? ` · ${w.fire_rating}` : ""}${w.stc ? ` · STC ${w.stc}` : ""}${w.notes ? ` · ${w.notes}` : ""}` };
  // stud / track / board names follow the schedule
  t.materials = renameWallMaterials(t.materials, w);
  // insulation the schedule calls for but the base doesn't have (and vice versa)
  const hasBatt = t.materials.some((m) => /batt|insulation/i.test(m.name));
  if (w.insulation && !hasBatt) t.materials.push({ name: `Acoustic batt insulation ${w.insulation}`, per: 1, basis: "area", unit: "SF", note: "fills one face of wall", labor_unit: "SF", labor_sides: 1 });
  if (!w.insulation && hasBatt) t.materials = t.materials.filter((m) => !/batt|insulation|acoustic sealant/i.test(m.name));
  // conditional items → variables the estimator sets on the project Assemblies page
  if (w.variables?.length) t.variables = w.variables.map((v, i) => ({ id: `v${Date.now().toString(36)}${i}`, ...v, share_pct: 0 }));
  return t;
}

/** Make tags unique against what already exists ("1A" → "1A (2)"). */
export function uniqueTags(assemblies, existing) {
  const taken = new Set(existing.map((t) => t.finish_tag));
  return assemblies.map((a) => {
    let tag = a.finish_tag, n = 2;
    while (taken.has(tag)) tag = `${a.finish_tag} (${n++})`;
    taken.add(tag);
    return tag === a.finish_tag ? a : { ...a, finish_tag: tag };
  });
}
