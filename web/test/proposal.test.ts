import { test } from "node:test";
import assert from "node:assert/strict";
import { scopeFromTakeoff, costFromTakeoff, newProposal, proposalTotal, proposalHtml, sectionOf } from "../src/lib/proposal.js";

const conditions = [
  { id: "w1", finish_tag: "WP-1", measure: "wall", category: "Walls", spec: { description: "3-5/8\" 20ga @ 16\", 5/8\" Type X each side, R12 batt" },
    variables: [{ label: "Washroom board", with: "5/8\" MR board", where: "in washrooms" }] },
  { id: "c1", finish_tag: "C-1", measure: "area", category: "Ceilings", spec: { description: "2x2 USG Radar #2120 on 15/16\" white grid" } },
  { id: "b1", finish_tag: "BH1", measure: "wall", category: "Bulkheads & soffits" },
  { id: "x", finish_tag: "UNUSED", measure: "wall", category: "Walls" },
];
const rows = [
  { id: "w1", shape_count: 3, total_sf: 4200.4, materials: [{ name: "Stud", unit_cost: 9, cost: 900 }, { name: "Labour", kind: "labor", labor_unit: "SF", labor_rate: 2, labor_cost: 8400 }] },
  { id: "c1", shape_count: 2, total_sf: 1800, materials: [{ name: "Tile", cost: null }] },
  { id: "b1", shape_count: 1, lf: 60, materials: [] },
];

test("scope sections from the takeoff", () => {
  const s = scopeFromTakeoff(conditions, rows, { quantities: true });
  assert.deepEqual(s.map((x) => x.id), ["partitions", "ceilings", "bulkheads"]);
  assert.match(s[0].text, /^Installation of WP-1 – 3-5\/8" 20ga.*\(approx\. 4,200 SF\)/);
  assert.match(s[0].text, /WP-1: 5\/8" MR board in washrooms/);
  assert.match(s[1].text, /S\/I – C-1 – 2x2 USG Radar/);
  assert.equal(sectionOf(conditions[2]), "bulkheads");
});
test("total from material + labour with markup, or the override", () => {
  const cost = costFromTakeoff(rows);
  assert.deepEqual(cost, { material: 900, labor: 8400, unpriced: 1 });
  const p = newProposal({ projectName: "WELL Health", clientInfo: { client_name: "TurnKey Construct" }, conditions, rows, me: { name: "Nicholas Ravello", position: "Owner" } });
  p.markup_pct = 10; p.rate = 95; p.valid_days = 30;
  assert.equal(proposalTotal(p, cost), 10230);
  assert.match(proposalHtml(p, 10230), /\$95\.00\/HR/);
  assert.match(proposalHtml(p, 10230), /open for acceptance for 30 days/);
  assert.equal(proposalTotal({ ...p, total_override: "103978.56" }, cost), 103978.56);
  const html = proposalHtml(p, 10230, { company_name: "Vanguard Drywall & Acoustics" });
  assert.match(html, /For the Total Sum of \$10,230\.00 \+ HST/);
  assert.match(html, /Owner, Vanguard Drywall &amp; Acoustics/);
  assert.match(html, /TurnKey Construct/);
});
