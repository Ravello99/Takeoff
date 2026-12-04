import { test } from "node:test";
import assert from "node:assert/strict";
import { matchFbm, applyFbm } from "../src/lib/fbmMatch.js";

const lib = [
  { id: "a", name: "5/8\" Type X Drywall 4x8", unit: "sheet", unit_cost: 18, sku: "ALT-58X" },
  { id: "b", name: "3-5/8\" 20ga Steel Stud 10'", unit: "ea", unit_cost: 9.5, fbm_sku: "112233" },
  { id: "c", name: "Joint Compound All Purpose", unit: "pail", unit_cost: 22 },
];

test("matches by saved FBM number, SKU and name", () => {
  const rows = matchFbm(lib, [
    { sku: "112233", name: "STUD 3-5/8 20GA 10FT", unit: "ea", unit_cost: 9.95 },
    { sku: "ALT-58X", name: "whatever", unit: "sht", unit_cost: 19.25 },
    { sku: "999", name: "Joint Compound All Purpose", unit: "box", unit_cost: 23 },
    { sku: "777", name: "Mystery widget", unit: "ea", unit_cost: 1 },
  ]);
  assert.deepEqual(rows.map((r) => [r.id, r.how]), [["b", "fbm"], ["a", "sku"], ["c", "name"], [null, null]]);
  assert.equal(rows[1].unitWarn, false);   // sht = sheet
  assert.equal(rows[2].unitWarn, true);    // box vs pail
});

test("applying saves prices, history and the FBM number", () => {
  const rows = matchFbm(lib, [{ sku: "ALT-58X", name: "x", unit: "sheet", unit_cost: 19.25 }, { sku: "555", name: "Corner Bead 8'", unit: "ea", unit_cost: 2.1 }]);
  rows[1].id = "new";
  let n = 0;
  const out = applyFbm(lib, rows, () => `n${++n}`, "2026-12-03");
  const a = out.find((m) => m.id === "a");
  assert.equal(a.unit_cost, 19.25);
  assert.equal(a.fbm_sku, "ALT-58X");
  assert.equal(a.price_history[0].source, "myFBM");
  const added = out.find((m) => m.id === "n1");
  assert.equal(added.fbm_sku, "555");
  assert.equal(added.supplier, "FBM");
  assert.equal(out.length, 4);
});

import { missingMaterials, searchQuery, rankSearch } from "../src/lib/fbmMatch.js";
test("missing materials and their search words", () => {
  const miss = missingMaterials(lib, new Set(["a"]), new Set(["a", "b", "c"]));
  assert.deepEqual(miss.map((m) => m.id), ["c"]);   // b is linked, a was matched this run
  assert.equal(searchQuery({ name: "5/8\" Type X Drywall 4x8" }), "5/8 Type X Drywall 4x8");
  assert.equal(searchQuery({ product: "Steel Stud", size: "3-5/8\"", gauge: "20ga" }), "3-5/8 20ga Steel Stud");
});
test("search results ranked for the material", () => {
  const r = rankSearch({ id: "s", name: "3-5/8\" 20ga Steel Stud 10'", unit: "ea" }, [
    { sku: "1", name: "Drywall Screw 1-1/4", unit_cost: 30 },
    { sku: "2", name: "Steel Stud 3-5/8 20GA 10FT", unit_cost: 9.95 },
  ]);
  assert.equal(r[0].sku, "2");
});
