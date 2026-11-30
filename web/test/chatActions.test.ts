import { test } from "node:test";
import assert from "node:assert/strict";
import { applyChatAction, summarizeAction, chatContext } from "../src/lib/chatActions.js";

const base = [{ id: "c1", finish_tag: "W2", measure: "wall", height_ft: 10, board_layers: 1, materials: [
  { name: "Stud 3-5/8\" 25ga @ 16\" o.c.", per: 1, basis: "linear", unit: "pc" },
  { name: "Gypsum board 5/8\" Type X, 4×12", per: 21.82, basis: "area", unit: "sheet", scale: "layers" },
] }];

test("create from a base, update, rename, add/remove materials, add a condition", () => {
  let r = applyChatAction(base, { type: "create_assembly", tag: "W9", measure: "wall", base: "W2", height_ft: 12, board_layers: 2, stud_gauge: "20ga" });
  assert.equal(r.error, undefined);
  const w9 = r.conditions.find((c) => c.finish_tag === "W9");
  assert.equal(w9.height_ft, 12); assert.equal(w9.board_layers, 2);
  assert.match(w9.materials[0].name, /20ga/);
  assert.notEqual(w9.id, "c1");
  assert.equal(applyChatAction(r.conditions, { type: "create_assembly", tag: "w9" }).error, "w9 already exists — ask to change it instead.");
  r = applyChatAction(r.conditions, { type: "update_assembly", tag: "W2", set: { board: "5/8\" Type X MR", board_to: "ceiling", ceiling_height_ft: 9, new_tag: "W2A" } });
  const w2 = r.conditions.find((c) => c.id === "c1");
  assert.equal(w2.finish_tag, "W2A"); assert.equal(w2.board_to, "ceiling");
  assert.match(w2.materials[1].name, /Type X MR/);
  r = applyChatAction(r.conditions, { type: "add_material", tag: "W2A", name: "Resilient channel", per: 7.5, basis: "area", unit: "pc" });
  r = applyChatAction(r.conditions, { type: "remove_material", tag: "W2A", name: "stud" });
  assert.deepEqual(r.conditions.find((c) => c.id === "c1").materials.map((m) => m.name.split(" ")[0]), ["Gypsum", "Resilient"]);
  r = applyChatAction(r.conditions, { type: "add_variable", tag: "W2A", label: "Washroom board", where: "in washrooms", kind: "swap", replaces: "Type X", with: "Type X MR", share_pct: 140 });
  assert.equal(r.conditions.find((c) => c.id === "c1").variables[0].share_pct, 100);
  assert.equal(applyChatAction(r.conditions, { type: "update_assembly", tag: "NOPE", set: { height_ft: 9 } }).error, "There's no NOPE in this project.");
});

test("summaries read plainly; the context carries quantities", () => {
  assert.equal(summarizeAction({ type: "update_assembly", tag: "W2", set: { height_ft: 9.5, board_layers: 2, fire_rated: true } }), "W2: wall height 9'-6\", 2 layers/side, fire rated (to deck)");
  const ctx = chatContext({ projectName: "P", conditions: base, totals: [{ id: "c1", lf: 100, wall_sf: 1000 }], usedIds: new Set(["c1"]), templates: [{ finish_tag: "C1" }] });
  assert.deepEqual(ctx.assemblies[0].qty, { lf: 100, wall_sf: 1000, area_sf: 0, ea: 0 });
  assert.deepEqual(ctx.premade, ["C1"]);
});
