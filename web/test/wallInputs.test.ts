// Wall inputs: drywall height (to deck / ceiling + 1' / custom, fire-rated to deck),
// sides boarded, insulation type and height — and the materials that follow them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wallHeights, lineHeight, effectivePer } from "../src/lib/assembly.js";
import { conditionTotals } from "../src/lib/totals.js";

const wallShape = (lf: number, h: number) => ({ condition_id: "w", measure_role: "surface_area", height_ft: h, computed: { perimeter_lf: lf, area_sf: lf * h } });
const W = (extra = {}) => ({
  id: "w", finish_tag: "W1", measure: "wall", height_ft: 14, board_layers: 1,
  materials: [
    { name: "Stud 3-5/8\" 25ga @ 16\" o.c.", per: 1, basis: "linear", unit: "pc" },
    { name: "Gypsum board 5/8\" Type X, 4×12", per: 21.82, basis: "area", unit: "sheet", scale: "layers", layers_base: 1, note: "1 layer each side" },
    { name: "Joint compound (box)", per: 245, basis: "area", unit: "box" },
  ],
  ...extra,
});

test("drywall height: to deck, ceiling + 1', custom; fire-rated always to deck", () => {
  assert.deepEqual(wallHeights({ height_ft: 14 }, 14), { framing: 14, board: 14, insul: 0 });
  assert.equal(wallHeights({ height_ft: 14, board_to: "ceiling", ceiling_height_ft: 9 }, 14).board, 10);
  assert.equal(wallHeights({ height_ft: 14, board_to: "ceiling", ceiling_height_ft: 9, board_above_ceiling_ft: 0 }, 14).board, 9);
  assert.equal(wallHeights({ height_ft: 14, board_to: "ceiling", ceiling_height_ft: 9, fire_rated: true }, 14).board, 14);
  assert.equal(wallHeights({ height_ft: 14, board_to: "custom", board_height_ft: 8 }, 14).board, 8);
  assert.equal(wallHeights({ height_ft: 8, board_to: "ceiling", ceiling_height_ft: 9 }, 8).board, 8);   // never above the wall
  assert.deepEqual(wallHeights({ height_ft: 14, board_to: "ceiling", ceiling_height_ft: 9, insul_type: "batt" }, 14), { framing: 14, board: 10, insul: 10 });
  assert.equal(wallHeights({ height_ft: 14, insul_type: "sound", insul_height_ft: 9 }, 14).insul, 9);
});

test("lines follow their own height", () => {
  assert.equal(lineHeight({ name: "Gypsum board 5/8\"" }), "board");
  assert.equal(lineHeight({ name: "Joint tape, paper" }), "board");
  assert.equal(lineHeight({ name: "Mineral wool insulation" }), "insulation");
  assert.equal(lineHeight({ name: "Track 3-5/8\" 25ga" }), "framing");
  assert.equal(lineHeight({ name: "Anything", height: "board" }), "board");
});

test("100 LF of 14' wall, drywall to ceiling (9') + 1': board and mud on 1,000 SF, studs on the full wall", () => {
  const [t] = conditionTotals([W({ board_to: "ceiling", ceiling_height_ft: 9 })], [wallShape(100, 14)]);
  assert.equal(t.wall_sf, 1400);
  const q = Object.fromEntries(t.materials.map((m) => [m.name.split(" ")[0], m.qty]));
  assert.equal(q.Gypsum, Math.ceil(1000 / 21.82));
  assert.equal(q.Joint, Math.ceil(1000 / 245));
  assert.equal(q.Stud, 100);
  const [full] = conditionTotals([W()], [wallShape(100, 14)]);
  assert.equal(full.materials.find((m) => m.name.startsWith("Gypsum"))!.qty, Math.ceil(1400 / 21.82));
});

test("one side boarded halves the board; two layers doubles it; insulation adds its line", () => {
  const c = W({ board_sides: 1 });
  assert.equal(effectivePer(c.materials[1], c), 43.64);
  assert.equal(effectivePer(c.materials[1], W({ board_layers: 2 })), 10.91);
  const [t] = conditionTotals([W({ insul_type: "mineral_wool", insul_height_ft: 10 })], [wallShape(100, 14)]);
  const ins = t.materials.find((m) => /insulation/i.test(m.name))!;
  assert.equal(ins.qty, Math.ceil(1000 / 59.7));
});

test("door openings: wall carries over (header SF, track), studs come out, cripples are pre-cut and nested", () => {
  const door = (w: number) => ({ condition_id: "w", measure_role: "surface_area", height_ft: 10, opening: { kind: "door", tag: "D-01", height_ft: 8 }, computed: { perimeter_lf: w, area_sf: w * 2 } });
  const c = W({ height_ft: 10, stud_oc_in: 16, materials: [
    { name: "Stud 3-5/8\" 25ga @ 16\" o.c.", per: 1, basis: "linear", unit: "pc" },
    { name: "Track 3-5/8\" 25ga", per: 4.75, basis: "linear", unit: "pc" },
    { name: "Gypsum board 5/8\" Type X, 4×12", per: 21.82, basis: "area", unit: "sheet" },
  ] });
  const [t] = conditionTotals([c], [wallShape(100, 10), door(3), door(3), door(3)]);
  assert.equal(t.lf, 100);                       // the openings aren't wall LF
  assert.equal(t.wall_sf, 1000 + 18);            // + the three headers (3' × 2')
  const q = Object.fromEntries(t.materials.map((m) => [m.name, m.qty]));
  assert.equal(q["Stud 3-5/8\" 25ga @ 16\" o.c."], 100);
  assert.equal(q["Track 3-5/8\" 25ga"], Math.ceil(109 / 4.75));
  assert.equal(q["Gypsum board 5/8\" Type X, 4×12"], Math.ceil(1018 / 21.82));
  const crip = t.materials.find((m) => /cripples/.test(m.name))!;
  assert.match(crip.name, /pre-cut 2'-0"/);
  assert.equal(crip.basis_qty, 9);               // 3 per 3' door at 16" o.c.
  assert.equal(crip.qty, 2);                     // five 2' pieces per 10' stud
});

test("conditional variable: 30% of the board is moisture resistant (washrooms)", () => {
  const c = W({ variables: [{ id: "v1", label: "Washroom board", where: "in washrooms", kind: "swap", replaces: "5/8\" Type X", with: "5/8\" Type X MR", share_pct: 30 }] });
  const [t] = conditionTotals([c], [wallShape(100, 10)]);
  const reg = t.materials.find((m) => m.name === "Gypsum board 5/8\" Type X, 4×12")!;
  const mr = t.materials.find((m) => m.name === "Gypsum board 5/8\" Type X MR, 4×12")!;
  assert.equal(reg.qty, Math.ceil((1000 * 0.7) / 21.82));
  assert.equal(mr.qty, Math.ceil((1000 * 0.3) / 21.82));
  assert.match(mr.note, /Washroom board \(in washrooms\) — 30%/);
  const [none] = conditionTotals([W({ variables: [{ ...c.variables[0], share_pct: 0 }] })], [wallShape(100, 10)]);
  assert.equal(none.materials.filter((m) => /Gypsum/.test(m.name)).length, 1);
});
