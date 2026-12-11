// Material-line formulas — how many of a material an assembly orders.
//
// Every material line has a formula. Most use the standard one, built from the
// line's coverage ("one sheet per 21.8 SF of wall"), its basis and the
// assembly's layers / sides / spacing — autoFormula() writes that out as an
// expression so the estimator can see it. A line can carry its own
// (m.formula), typed by hand or written by the AI from plain English
// ("furring channel every 2'"); it then replaces the standard one.
//
// A formula is plain arithmetic: numbers, + − × ÷ ( ), and these names —
//   SF        measured area (walls: one face, at full height)
//   BOARD_SF  area that gets drywall (walls: one face at the drywall height)
//   INSUL_SF  area that gets insulation
//   LF        length (walls: length of wall; linear items: run length)
//   TRACK_LF  wall length including the runs over door openings
//   EA        count
//   PERIM     perimeter of the measured areas (ceilings: wall angle)
//   H         wall height / ceiling height (ft)
//   DECK      underside of deck (ft above floor)
//   CEIL      finished ceiling height (ft)
//   PLENUM    DECK − CEIL (ft, never below 0)
//   LAYERS    board layers per side     SIDES  sides boarded
//   OC        stud / channel spacing (inches)
//   WASTE     waste % on the assembly (10 = 10%)
// and functions ceil, floor, round, min, max, abs.
// The result is the quantity before rounding; the line's "round up" setting
// still turns it into whole units.

export const FORMULA_VARS = [
  ["SF", "measured area (walls: one face, full height)"],
  ["BOARD_SF", "area that gets drywall (walls: one face, drywall height)"],
  ["INSUL_SF", "area that gets insulation"],
  ["LF", "length of wall / run"],
  ["TRACK_LF", "wall length incl. over door openings"],
  ["EA", "count"],
  ["PERIM", "perimeter of the areas"],
  ["H", "wall / ceiling height (ft)"],
  ["DECK", "underside of deck (ft)"],
  ["CEIL", "finished ceiling height (ft)"],
  ["PLENUM", "deck − ceiling (ft)"],
  ["LAYERS", "board layers per side"],
  ["SIDES", "sides boarded"],
  ["OC", "stud / channel spacing (in)"],
  ["WASTE", "waste % on the assembly"],
];
const VAR_NAMES = new Set(FORMULA_VARS.map(([k]) => k));
const FUNCS = { ceil: Math.ceil, floor: Math.floor, round: Math.round, min: Math.min, max: Math.max, abs: Math.abs, roundup: Math.ceil };

// ── parser: tokens → tree; evaluated without eval() ─────────────────────────
function tokenize(src) {
  const s = String(src || "").replace(/[×✕]/g, "*").replace(/÷/g, "/").replace(/[−–]/g, "-");
  const out = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      const m = s.slice(i).match(/^(\d+\.?\d*|\.\d+)/);
      if (!m) throw new Error(`Unreadable number at "${s.slice(i, i + 6)}"`);
      out.push({ t: "num", v: Number(m[1]) }); i += m[1].length; continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = s.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/)[0];
      out.push({ t: "name", v: m }); i += m.length; continue;
    }
    if ("+-*/(),^%".includes(ch)) { out.push({ t: ch }); i++; continue; }
    throw new Error(`"${ch}" can't be used in a formula`);
  }
  return out;
}

export function parseFormula(src) {
  const tk = tokenize(src);
  if (!tk.length) throw new Error("The formula is empty");
  let p = 0;
  const peek = () => tk[p], take = (t) => { if (tk[p]?.t !== t) throw new Error(`Expected "${t}"`); return tk[p++]; };
  const expr = () => {
    let n = term();
    while (peek() && (peek().t === "+" || peek().t === "-")) { const op = tk[p++].t; n = { op, a: n, b: term() }; }
    return n;
  };
  const term = () => {
    let n = power();
    while (peek() && (peek().t === "*" || peek().t === "/" || peek().t === "%")) { const op = tk[p++].t; n = { op, a: n, b: power() }; }
    return n;
  };
  const power = () => {
    const n = unary();
    if (peek()?.t === "^") { p++; return { op: "^", a: n, b: power() }; }
    return n;
  };
  const unary = () => {
    if (peek()?.t === "-") { p++; return { op: "neg", a: unary() }; }
    if (peek()?.t === "+") { p++; return unary(); }
    return atom();
  };
  const atom = () => {
    const t = peek();
    if (!t) throw new Error("The formula ends too early");
    if (t.t === "num") { p++; return { num: t.v }; }
    if (t.t === "(") { p++; const n = expr(); take(")"); return n; }
    if (t.t === "name") {
      p++;
      const up = t.v.toUpperCase(), low = t.v.toLowerCase();
      if (peek()?.t === "(") {
        if (!FUNCS[low]) throw new Error(`"${t.v}" isn't a function you can use (ceil, floor, round, min, max)`);
        p++;
        const args = [];
        if (peek()?.t !== ")") { args.push(expr()); while (peek()?.t === ",") { p++; args.push(expr()); } }
        take(")");
        return { fn: low, args };
      }
      if (!VAR_NAMES.has(up)) throw new Error(`"${t.v}" isn't one of the quantities (SF, LF, EA, PERIM, H, DECK, CEIL, PLENUM, LAYERS, SIDES, OC…)`);
      return { v: up };
    }
    throw new Error(`Unexpected "${t.t}"`);
  };
  const tree = expr();
  if (p < tk.length) throw new Error(`Unexpected "${tk[p].v ?? tk[p].t}"`);
  return tree;
}

function run(n, vars) {
  if ("num" in n) return n.num;
  if (n.v) return Number(vars[n.v]) || 0;
  if (n.fn) return FUNCS[n.fn](...n.args.map((a) => run(a, vars)));
  const a = run(n.a, vars);
  if (n.op === "neg") return -a;
  const b = run(n.b, vars);
  switch (n.op) {
    case "+": return a + b;
    case "-": return a - b;
    case "*": return a * b;
    case "/": return b === 0 ? 0 : a / b;
    case "%": return b === 0 ? 0 : a % b;
    case "^": return a ** b;
    default: return 0;
  }
}

/** → { ok, value, error } */
export function evalFormula(src, vars) {
  try {
    const v = run(parseFormula(src), vars || {});
    if (!Number.isFinite(v)) return { ok: false, value: 0, error: "The formula doesn't give a number" };
    return { ok: true, value: Math.max(0, v), error: "" };
  } catch (e) {
    return { ok: false, value: 0, error: e.message || String(e) };
  }
}

const r = (n, d = 4) => { const k = 10 ** d; return Math.round(n * k) / k; };
const numOr = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const BASIS_VAR = { linear: "LF", count: "EA", perimeter: "PERIM", seam_lf: "LF" };

/** The quantity name a line is measured against (its basis and height). */
export function basisVar(m, heightKind) {
  if (BASIS_VAR[m?.basis]) return m.basis === "linear" && /track|deflection/i.test(m?.name || "") ? "TRACK_LF" : BASIS_VAR[m.basis];
  return heightKind === "board" ? "BOARD_SF" : heightKind === "insulation" ? "INSUL_SF" : "SF";
}

/** The standard formula of a line (what it computes when it has none of its
 *  own), written with the assembly's quantities — so the estimator sees it and
 *  can start editing from it. Mirrors lib/assembly effectivePer exactly. */
export function autoFormula(m, heightKind, sidesBaseOf) {
  return autoFormulaOf(m, heightKind, sidesBaseOf);
}
function autoFormulaOf(m, heightKind, sidesBaseOf) {
  const per = numOr(m?.per, 0);
  const B = basisVar(m, heightKind);
  if (!per) return `${B} × 0`;
  if (m?.scale === "oc_stud") return `${B} × 12 ÷ OC × 1.1`;
  if (m?.scale === "oc_chan") return `${B} × 1.05 ÷ OC`;
  if (m?.scale === "oc_cross") return `${B} × 12 ÷ (4 × OC)`;
  if (m?.scale === "layers") {
    const base = numOr(m.layers_base, 1), sb = sidesBaseOf ? sidesBaseOf(m) : 0;
    const coverage = r(per * base * (sb || 1), 2);
    // one unit covers `coverage` SF of a single board face
    return `${B} × LAYERS${sb ? " × SIDES" : ""} ÷ ${coverage}`;
  }
  return `${B} ÷ ${r(per, 2)}`;
}

// ── a sensible starting formula for a material dropped in from the price list
// (its catalog entry usually carries no coverage) ───────────────────────────
export function guessFormula(name, kind = "wall") {
  const n = String(name || "").toLowerCase();
  const L = Number((n.match(/(\d+)\s*(?:'|’|ft\b|foot|feet)/) || [])[1]) || 0;   // stock length ("12' pc")
  const sheet = n.match(/4\s*[x×]\s*(8|9|10|12)\b/);
  const sheetSf = sheet ? 4 * Number(sheet[1]) : 0;
  const isCeil = kind === "ceiling";
  if (/u[- ]?bar|carrying channel|cold.?rolled|1-1\/2"\s*channel|1\.5"\s*channel/.test(n)) return { formula: `SF ÷ 4 ÷ ${L || 12} × 1.05`, says: `U-bar every 4', ${L || 12}' lengths, +5%` };
  if (/furring|hat channel|resilient|rc-?1|z-?bar/.test(n)) return isCeil
    ? { formula: `SF × 12 ÷ OC ÷ ${L || 12} × 1.05`, says: `furring channel at the spacing (OC), ${L || 12}' lengths, +5%` }
    : { formula: `SF × 1.05 ÷ OC`, says: "furring rows at the spacing, 12' lengths, +5%" };
  if (/threaded rod|all.?thread/.test(n)) return { formula: `ceil(SF ÷ 16) × (PLENUM + 1) ÷ ${L || 10}`, says: `one rod every 4'×4', deck to ceiling + 1', ${L || 10}' lengths` };
  if (/pencil rod|hanger rod|rod hanger/.test(n)) return { formula: `ceil(SF ÷ 16) × (PLENUM + 1) ÷ ${L || 12}`, says: `one rod every 4'×4', deck to ceiling + 1', ${L || 12}' lengths` };
  if (/clip|rod coupler|beam clamp/.test(n)) return { formula: `ceil(SF ÷ 16)`, says: "one per hanger (every 4'×4')" };
  if (/hanger wire|tie wire.*hang|wire hanger/.test(n)) return { formula: `SF ÷ 16`, says: "one every 4'×4'" };
  if (/tie wire/.test(n)) return { formula: `SF ÷ 1000`, says: "one roll per 1,000 SF" };
  if (/anchor|drop.?in|tapcon|concrete screw|powder|pin/.test(n)) return { formula: isCeil ? `ceil(SF ÷ 16)` : `LF ÷ 2`, says: isCeil ? "one per hanger" : "one every 2' of track" };
  if (/deflection|slotted|top track|head track/.test(n)) return { formula: `TRACK_LF ÷ ${L || 10} × 1.05`, says: `top of wall, ${L || 10}' lengths, +5%` };
  if (/\btrack\b|runner|j-?track/.test(n)) return isCeil
    ? { formula: `PERIM ÷ ${L || 10} × 1.05`, says: `around the perimeter, ${L || 10}' lengths, +5%` }
    : { formula: `TRACK_LF × 2 ÷ ${L || 10} × 1.05`, says: `top and bottom, ${L || 10}' lengths, +5%` };
  if (/\bstud|c-?h stud/.test(n)) return { formula: `LF × 12 ÷ OC × 1.1`, says: "one at the spacing (OC) + 10% for corners and openings" };
  if (/wall angle|perimeter|edge trim|l-?bead|j-?bead|j-?trim|casing/.test(n)) return { formula: `${isCeil ? "PERIM" : "LF"} ÷ ${L || 10}`, says: `${L || 10}' lengths` };
  if (/corner bead|control joint/.test(n)) return { formula: `LF ÷ ${L || 10}`, says: `${L || 10}' lengths` };
  if (/gypsum|drywall|\bboard\b|sheathing|densglas|cement board|shaftliner/.test(n)) {
    const sf = sheetSf || (/shaftliner/.test(n) ? 20 : 48);
    return { formula: isCeil ? `BOARD_SF × LAYERS ÷ ${sf} × 1.1` : `BOARD_SF × LAYERS × SIDES ÷ ${sf} × 1.1`, says: `${sf} SF sheets, every layer${isCeil ? "" : " and side"}, +10%` };
  }
  if (/screw/.test(n)) return { formula: isCeil ? `BOARD_SF × LAYERS × 1.3 ÷ 1000` : `BOARD_SF × LAYERS × SIDES ÷ 1000`, says: "about 1 screw per SF of board, boxes of 1,000" };
  if (/tape/.test(n)) return { formula: isCeil ? `BOARD_SF × 0.37 ÷ 500` : `BOARD_SF × SIDES × 0.37 ÷ 500`, says: "0.37 LF per SF of finished face, 500' rolls" };
  if (/compound|mud|joint cement|sheetrock.*(all|lite)/.test(n)) return { formula: isCeil ? `BOARD_SF ÷ 490` : `BOARD_SF × SIDES ÷ 490`, says: "one box per 490 SF of finished face (Level 4)" };
  if (/batt|insulation|mineral wool|roxul|safe.?n.?sound/.test(n)) return { formula: `INSUL_SF ÷ 59.7`, says: "one bag per 59.7 SF — check the bag's coverage" };
  if (/sealant|caulk|firestop|fire stop/.test(n)) return { formula: `LF ÷ 7.5`, says: "top and bottom, both sides, ~30' of bead per tube" };
  if (/tile|act\b|ceiling panel/.test(n)) return { formula: /2\s*[x×]\s*4|24\s*[x×]\s*48/.test(n) ? `SF ÷ 8 × 1.05` : `SF ÷ 4 × 1.05`, says: "one per tile + 5% cuts" };
  if (/main tee|main runner/.test(n)) return { formula: `SF ÷ 48`, says: "12' mains at 4' o.c." };
  if (/cross tee/.test(n)) return { formula: `SF ÷ 8`, says: "cross tees at 2' o.c." };
  return { formula: kind === "count" ? `EA` : kind === "linear" ? `LF` : `SF`, says: "one per unit measured — set the real coverage" };
}
