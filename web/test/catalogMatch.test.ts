import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCsv, matchRows, applyChanges } from "../src/lib/materialCatalog.js";
import { DRYWALL_DEFAULTS } from "../src/lib/drywallDefaults.js";
import { proposeLinks, candidatesFor, linkPatch, repriceLinked } from "../src/lib/catalogMatch.js";

let i = 0;
const rows = parseCsv(readFileSync("test/fixtures/altra_catalog.csv", "utf8"));
const lib = applyChanges([], matchRows([], rows, { addNew: true }), "test", () => "L" + i++);
const best = (line) => candidatesFor(line, lib)[0];

test("board matches thickness, fire rating and sheet", () => {
  const b = best({ name: 'Gypsum board 5/8" Type X moisture-resistant, 4×12', unit: "sheet" });
  assert.match(b.item.name, /5\/8" Type X moisture/);
  assert.match(b.item.name, /4×12/);
  const plain = best({ name: 'Gypsum board 5/8" Type X, 4×12', unit: "sheet" });
  assert.match(plain.item.name, /5\/8" Type X/);
  assert.ok(!/abuse/.test(plain.item.name), plain.item.name);   // never an upgrade nobody asked for when a plainer one exists
});
test("studs by depth and gauge, priced per piece", () => {
  const s = best({ name: 'Stud 3-5/8" 20ga @ 16" o.c.', unit: "stud" });
  assert.match(s.item.name, /^Stud 3-5\/8" 20ga/);
  assert.equal(candidatesFor({ name: 'Stud 4" 25ga', unit: "stud" }, lib).length, 0);
});
test("units convert: batts per SF, screws per box of 1,000", () => {
  const b = best({ name: 'Acoustic batt insulation 3-1/2"', unit: "SF" });
  assert.ok(b.factor < 0.05 && b.factor > 0);
  const p = linkPatch(b.item, b.factor);
  assert.ok(p.unit_cost > 0 && p.unit_cost < 1, String(p.unit_cost));
  const sc = best({ name: 'Screws, 1-1/4" Type S (box of 1,000)', unit: "box" });
  assert.equal(sc.item.size?.includes("1-1/4"), true);
  assert.ok(sc.factor <= 0.2, String(sc.factor));
});
test("track isn't in this catalog → no match, flagged", () => {
  const rowsP = proposeLinks([DRYWALL_DEFAULTS.find((t) => t.finish_tag === "W1")], lib);
  const track = rowsP.find((r) => /^Track/.test(r.line.name));
  assert.equal(track.status, "none");
  const stud = rowsP.find((r) => /^Stud/.test(r.line.name));
  assert.notEqual(stud.status, "none");
});
test("reprice follows catalog changes, with the unit factor", () => {
  const item = lib.find((m) => /R-12/.test(m.name));
  const c = { id: "c", materials: [{ name: "batt", unit: "SF", lib_id: item.id, cost_factor: 0.01, unit_cost: 0 }] };
  const out = repriceLinked([c], lib);
  assert.equal(out[0].materials[0].unit_cost, Math.round(item.unit_cost * 0.01 * 100) / 100);
  assert.equal(repriceLinked(out, lib), out);
});
