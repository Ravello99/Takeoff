// Vanguard — drywall assembly parameters on a condition.
//
//   board_layers : layers of board PER SIDE (1, 2, 3)
//   stud_oc_in   : stud / channel spacing in inches (12, 16, 19.2, 24)
//
// Material lines opt in with `scale`:
//   "layers"   — board and screws: the line's `per` was written for
//                `layers_base` layers per side; more layers → proportionally
//                more material.
//   "oc_stud"  — studs per LF of wall: 12/oc studs per foot + 10% for
//                corners/openings.
//   "oc_chan"  — 12' channel pieces per SF (furring/hat channel @ oc) + 5%.
//   "oc_cross" — 4' cross tees per SF (drywall grid crosses @ oc).
// A line without `scale`, or a condition without the field, keeps its
// written `per` — so every older condition and template computes exactly as
// before.

export const STUD_OC_OPTIONS = [12, 16, 19.2, 24];
export const LAYER_OPTIONS = [1, 2, 3];

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const r2 = (n) => Math.round(n * 100) / 100;

/** The `per` (basis units per 1 unit of material) after applying the
 *  condition's layers / O.C. to a scaled material line. */
export function effectivePer(m, c) {
  const per = num(m?.per);
  if (!per || !m?.scale) return per;
  if (m.scale === "layers") {
    // board faces = layers per side × sides boarded; the line was written for its base
    const layers = num(c?.board_layers), base = num(m.layers_base) || 1;
    const sides = num(c?.board_sides), sBase = sidesBase(m);
    const f = (layers ? base / layers : 1) * (sides && sBase ? sBase / sides : 1);
    return f === 1 ? per : r2(per * f);
  }
  const oc = num(c?.stud_oc_in);
  if (!oc) return per;
  if (m.scale === "oc_stud") return r2(oc / 13.2);          // 1 / ((12/oc) × 1.10)
  if (m.scale === "oc_chan") return r2(oc / 1.05);          // 12' pc covers oc SF at oc spacing, +5%
  if (m.scale === "oc_cross") return r2((4 * oc) / 12);     // 4' tee covers 4 × oc/12 SF
  return per;
}

const fmtOc = (oc) => `${String(oc).replace(/\.0+$/, "")}"`;

/** Name/note with the spacing and layer count the line is actually priced at. */
export function scaledText(m, c) {
  let name = m?.name || "";
  let note = m?.note || "";
  const oc = num(c?.stud_oc_in);
  if (oc && String(m?.scale || "").startsWith("oc_")) {
    name = name.replace(/@ ?[\d.]+" ?o\.c\./, `@ ${fmtOc(oc)} o.c.`);
    note = note.replace(/@ ?[\d.]+" ?o\.c\./, `@ ${fmtOc(oc)} o.c.`);
  }
  const layers = num(c?.board_layers);
  if (layers && m?.scale === "layers") {
    note = note.replace(/\b\d+ layers?\b/, `${layers} layer${layers === 1 ? "" : "s"}`);
  }
  return { name, note };
}

// ── wall inputs (project-level, per assembly) ────────────────────────────────
//   height_ft            framing height (studs/track) — floor to deck
//   board_to             "deck" (default) | "ceiling" | "custom" — how high the drywall goes
//   ceiling_height_ft    with board_to "ceiling": the ceiling height…
//   board_above_ceiling_ft  …plus this much (default 1')
//   board_height_ft      with board_to "custom": the drywall height
//   fire_rated           true → drywall always goes full height (to deck)
//   board_sides          1 or 2 sides boarded (board lines scale from their written sides)
//   insul_type           "" | "batt" | "mineral_wool" | "sound"
//   insul_height_ft      insulation height (blank → the drywall height)
// Material lines are measured against the height they belong to: board, screws,
// tape and mud against the drywall height; insulation against the insulation
// height; framing against the full wall height (lineHeight below).
export const INSUL_TYPES = [
  ["", "None"],
  ["batt", "Fiberglass batt"],
  ["mineral_wool", "Mineral wool"],
  ["sound", "Sound batt"],
];
export const INSUL_PRODUCTS = {
  batt: { name: 'Fiberglass batt insulation, 3-1/2" R12, 15" (bag)', per: 88 },
  mineral_wool: { name: 'Mineral wool insulation, 3-1/2", 15" (bag)', per: 59.7 },
  sound: { name: 'Sound batt (mineral wool) 3", 15" (bag)', per: 59.7 },
};

/** The heights one wall run is built to, given its drawn height. */
export function wallHeights(c, shapeH) {
  const H = num(shapeH) || num(c?.height_ft);
  let board = H;
  if (!c?.fire_rated) {
    if (c?.board_to === "ceiling" && num(c?.ceiling_height_ft)) {
      const above = c.board_above_ceiling_ft == null || c.board_above_ceiling_ft === "" ? 1 : Math.max(0, Number(c.board_above_ceiling_ft) || 0);
      board = Math.min(H || Infinity, num(c.ceiling_height_ft) + above);
    } else if (c?.board_to === "custom" && num(c?.board_height_ft)) {
      board = Math.min(H || Infinity, num(c.board_height_ft));
    }
  }
  if (!Number.isFinite(board)) board = 0;
  const insul = c?.insul_type ? Math.min(H || Infinity, num(c.insul_height_ft) || board) : 0;
  return { framing: H, board, insul: Number.isFinite(insul) ? insul : 0 };
}

/** Which height a material line is measured against: "board" | "insulation" | "framing". */
export function lineHeight(m) {
  if (m?.height === "board" || m?.height === "insulation" || m?.height === "framing") return m.height;
  const n = `${m?.name || ""} ${m?.note || ""}`;
  if (/insul|batt|mineral wool|safe.?n.?sound|roxul|acoustic blanket/i.test(n)) return "insulation";
  if (m?.scale === "layers" || /gypsum|drywall|\bboard\b|joint tape|\btape\b|compound|\bmud\b|screw|corner bead|level \d/i.test(n)) return "board";
  return "framing";
}

/** The number of sides a board line was written for (its `sides_base`, else read from its note). */
export function sidesBase(m) {
  const b = num(m?.sides_base);
  if (b) return b;
  const n = `${m?.note || ""} ${m?.name || ""}`;
  if (/each side|both sides|2 sides/i.test(n)) return 2;
  if (/one side|1 side|single side/i.test(n)) return 1;
  return 0;
}
