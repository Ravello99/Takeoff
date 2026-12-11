import { test } from "node:test";
import assert from "node:assert/strict";
import { evalFormula, parseFormula, autoFormula, guessFormula } from "../src/lib/formula.js";
import { conditionTotals } from "../src/lib/totals.js";
import { DRYWALL_DEFAULTS } from "../src/lib/drywallDefaults.js";

test("arithmetic, names, functions; nothing else", () => {
  assert.equal(evalFormula("ceil(SF ÷ 16) × (PLENUM + 1) ÷ 12", { SF: 1000, PLENUM: 5 }).value, 63 * 6 / 12);
  assert.equal(evalFormula("2 + 3 * 4 - (10 / 5)", {}).value, 12);
  assert.equal(evalFormula("max(LF, 10) − 1", { LF: 4 }).value, 9);
  assert.equal(evalFormula("lf * 2", { LF: 5 }).value, 10);              // names in any case
  for (const bad of ["alert(1)", "SF; 2", "window.x", "SF ** ", "CONSTRUCTOR", ""]) assert.equal(evalFormula(bad, { SF: 1 }).ok, false, bad);
  assert.throws(() => parseFormula("foo(2)"), /isn't a function/);
  assert.equal(evalFormula("SF / 0", { SF: 10 }).value, 0);               // never Infinity
});

// every standard material line computes the same through its written-out formula
test("the standard formula shown matches what the line computes", () => {
  const shapesFor = (c: any) => c.measure === "wall"
    ? [{ id: "s1", condition_id: c.id, measure_role: "surface_area", height_ft: 12, computed: { perimeter_lf: 137, area_sf: 137 * 12 } }]
    : c.measure === "line" ? [{ id: "s1", condition_id: c.id, measure_role: "linear", computed: { perimeter_lf: 137 } }]
    : c.measure === "count" ? [{ id: "s1", condition_id: c.id, measure_role: "count", computed: { count: 7 } }]
    : [{ id: "s1", condition_id: c.id, measure_role: "floor_area", computed: { area_sf: 1370, perimeter_lf: 151 } }];
  for (const t of DRYWALL_DEFAULTS) {
    for (const layers of [undefined, 1, 2]) for (const oc of [undefined, 16, 24]) {
      const c: any = { ...t, id: "c", board_layers: layers ?? t.board_layers, stud_oc_in: oc ?? t.stud_oc_in };
      const row = conditionTotals([c], shapesFor(c))[0];
      for (const m of row.materials) {
        if (!m.formula || m.formula_custom || m.name.includes("cripples")) continue;
        const raw = m.per > 0 ? m.basis_qty / m.per : 0;
        const viaFormula = evalFormula(m.formula, row.vars).value;
        assert.ok(Math.abs(viaFormula - raw) <= Math.max(0.02, raw * 0.01), `${t.finish_tag} ${m.name} (layers ${layers}, oc ${oc}): ${m.formula} = ${viaFormula}, line computes ${raw}`);
      }
    }
  }
});

test("a line's own formula replaces the standard one, and is rounded up", () => {
  const c: any = { id: "c", finish_tag: "C9", measure: "area", height_ft: 9, deck_height_ft: 14, stud_oc_in: 24,
    materials: [{ id: "m1", name: "Pencil rod 1/4\" (12' pc)", unit: "pc", per: 1, basis: "area", formula: "ceil(SF ÷ 16) × (PLENUM + 1) ÷ 12" },
                { id: "m2", name: "Bad", unit: "ea", per: 1, basis: "area", formula: "SF +" }] };
  const row = conditionTotals([c], [{ id: "s", condition_id: "c", measure_role: "floor_area", computed: { area_sf: 1000, perimeter_lf: 130 } }])[0];
  assert.equal(row.vars.PLENUM, 5);
  const rod = row.materials.find((m: any) => m.line_id === "m1");
  assert.equal(rod.qty, Math.ceil(63 * 6 / 12));
  assert.equal(rod.formula_custom, true);
  const bad = row.materials.find((m: any) => m.line_id === "m2");
  assert.equal(bad.qty, 0);
  assert.ok(bad.formula_error);
});

test("a conditional swap splits a formula line by its share", () => {
  const c: any = { id: "c", finish_tag: "W1", measure: "wall", height_ft: 10,
    materials: [{ id: "b", name: "Gypsum board 5/8\" Type X, 4×12", unit: "sheet", per: 20, basis: "area", formula: "BOARD_SF × 2 ÷ 48" }],
    variables: [{ kind: "swap", replaces: "Type X", with: "Type X MR", share_pct: 25 }] };
  const row = conditionTotals([c], [{ id: "s", condition_id: "c", measure_role: "surface_area", height_ft: 10, computed: { perimeter_lf: 120, area_sf: 1200 } }])[0];
  assert.deepEqual(row.materials.map((m: any) => m.qty), [Math.ceil(50 * 0.75), Math.ceil(50 * 0.25)]);
});

test("a dropped-in price-list item gets a sensible formula", () => {
  assert.match(guessFormula("Pencil rod 1/4\" x 12'", "ceiling").formula, /PLENUM \+ 1/);
  assert.match(guessFormula("Threaded rod 3/8\" 10'", "ceiling").formula, /\(PLENUM \+ 1\) ÷ 10/);
  assert.match(guessFormula("Rod hanger clip", "ceiling").formula, /SF ÷ 16/);
  assert.match(guessFormula("CGC 1-1/2\" cold rolled channel 16'", "ceiling").formula, /SF ÷ 4 ÷ 16/);
  assert.match(guessFormula("Gypsum board 5/8\" Type X 4x10").formula, /÷ 40/);
  assert.match(guessFormula("3-5/8\" 20ga stud 12'").formula, /OC/);
  for (const n of ["Pencil rod 1/4\" x 12'", "Gypsum board 5/8\" Type X 4x10", "screws", "mystery thing"]) assert.equal(evalFormula(guessFormula(n, "ceiling").formula, { SF: 100, BOARD_SF: 100, LAYERS: 1, SIDES: 2, PLENUM: 4, OC: 24 }).ok, true, n);
});

test("drywall ceiling: U-bar every 4', furring every 2', a rod every 4'x4' deck to ceiling + 1'", () => {
  const t = DRYWALL_DEFAULTS.find((x) => x.finish_tag === "C4")!;
  const shapes = [{ id: "s", condition_id: "c", measure_role: "floor_area", computed: { area_sf: 1000, perimeter_lf: 130 } }];
  const KEYS: [string, RegExp][] = [["U-bar", /^U-bar/], ["Furring", /^Furring/], ["Pencil rod", /^Pencil rod/], ["Threaded rod", /^Threaded rod 3/], ["Clip", /clip/], ["Anchor", /anchor/i]];
  const qty = (c: any) => { const ms = conditionTotals([c], shapes)[0].materials; return Object.fromEntries(KEYS.map(([k, re]) => [k, ms.find((m: any) => re.test(m.name))?.qty])); };
  const pencil = qty({ ...t, id: "c", height_ft: 9, deck_height_ft: 14 });
  assert.equal(pencil["U-bar"], Math.ceil(1000 / 4 / 16 * 1.05));          // 250 LF of U-bar → 17 × 16'
  assert.equal(pencil["Furring"], Math.ceil(1000 / 2 / 12 * 1.05));   // every 2' → 500 LF → 44 × 12'
  assert.equal(pencil["Pencil rod"], Math.ceil(63 * 6 / 12));               // 63 rods × (5' + 1') ÷ 12'
  assert.equal(pencil["Anchor"], 63);
  assert.equal(pencil["Threaded rod"], undefined);
  const threaded = qty({ ...t, id: "c", height_ft: 9, deck_height_ft: 14, hanger: "threaded" });
  assert.equal(threaded["Threaded rod"], Math.ceil(63 * 6 / 10));
  assert.equal(threaded["Clip"], 63);
  assert.equal(threaded["Pencil rod"], undefined);
  // no deck height yet: flagged
  const row = conditionTotals([{ ...t, id: "c", height_ft: 9 }], shapes)[0];
  assert.ok(row.materials.find((m: any) => /Pencil rod/.test(m.name)).formula_warning);
});

test("labor per SF / LF / EA, with its own quantity formula", () => {
  const c: any = { id: "c", finish_tag: "W1", measure: "wall", height_ft: 10, board_layers: 1, board_sides: 2, materials: [
    { id: "l1", kind: "labor", name: "Framing", labor_unit: "LF", labor_rate: 6, per: 1, basis: "linear" },
    { id: "l2", kind: "labor", name: "Hang & tape", labor_unit: "SF", labor_rate: 1.25, per: 1, basis: "area", formula: "BOARD_SF × SIDES × LAYERS" },
    { id: "l3", kind: "labor", name: "Frames", labor_unit: "EA", labor_rate: 85, per: 1, basis: "count" },
  ] };
  const row = conditionTotals([c], [{ id: "s", condition_id: "c", measure_role: "surface_area", height_ft: 10, computed: { perimeter_lf: 100, area_sf: 1000 } }])[0];
  const by = Object.fromEntries(row.materials.map((m: any) => [m.line_id, m]));
  assert.equal(by.l1.labor_cost, 600);
  assert.equal(by.l2.labor_qty, 2000);
  assert.equal(by.l2.labor_cost, 2500);
  assert.equal(by.l3.labor_cost, 0);   // no counts on this assembly
});

test("an assembly measured by length gets an area of length × height for board and SF labor", () => {
  const c: any = { id: "c", finish_tag: "W9", measure: "line", height_ft: 10, materials: [
    { id: "b", name: "Gypsum board 5/8\" MR, 4×12", unit: "sheet", per: 48, basis: "area", unit_cost: 42, labor_unit: "SF", labor_rate: 0.5 }] };
  const row = conditionTotals([c], [{ id: "s", condition_id: "c", measure_role: "linear", computed: { perimeter_lf: 51 } }])[0];
  assert.equal(row.total_sf, 0);                 // the report's measured SF is unchanged
  assert.equal(row.vars.SF, 510);
  const b = row.materials[0];
  assert.equal(b.qty, Math.ceil(510 / 48));
  assert.equal(b.cost, Math.ceil(510 / 48) * 42);
  assert.equal(b.labor_cost, 255);
  // no height: nothing to compute an area from
  const none = conditionTotals([{ ...c, height_ft: undefined }], [{ id: "s", condition_id: "c", measure_role: "linear", computed: { perimeter_lf: 51 } }])[0];
  assert.equal(none.materials[0].qty, 0);
});
