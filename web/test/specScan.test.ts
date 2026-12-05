import { test } from "node:test";
import assert from "node:assert/strict";
import { specPageScore, sectionOf, brandsIn, verifyItems, applySpecs, specLabel } from "../src/lib/specScan.js";

const page = `SECTION 09 29 00 GYPSUM BOARD
2.1 MANUFACTURERS
A. Basis-of-Design: CGC Sheetrock Firecode X. Acceptable manufacturers: CertainTeed, Georgia-Pacific. No substitutions.`;
const framing = "SECTION 09 22 16 NON-STRUCTURAL METAL FRAMING 2.1 Acceptable manufacturers: Bailey Metal Products, ClarkDietrich.";

test("spec pages are found and named", () => {
  assert.ok(specPageScore(page) >= 6);
  assert.equal(specPageScore("FLOOR PLAN LEVEL 2 — SEE A501"), 0);
  assert.equal(sectionOf(page).cat, "gypsum_board");
  assert.deepEqual(brandsIn(framing).steel_framing.sort(), ["Bailey", "Bailey Metal Products", "ClarkDietrich"].sort());
});
test("brands the AI names that aren't on the page are dropped", () => {
  const got = verifyItems([
    { category: "gypsum_board", product: "Sheetrock Firecode X", manufacturers: ["CGC", "CertainTeed", "National Gypsum"], basis_of_design: "CGC Sheetrock Firecode X", substitutions: false, section: "09 29 00" },
    { category: "act_tile", product: "Ultima", manufacturers: ["Armstrong"] },   // not on the page
  ], page);
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].manufacturers, ["CGC", "CertainTeed"]);
  assert.equal(got[0].substitutions, "not allowed");
  assert.match(specLabel(got[0]).note, /^Spec 09 29 00: CGC Sheetrock Firecode X \(CertainTeed\) — no substitutions$/);
});
test("specs land on the matching materials", () => {
  const items = verifyItems([{ category: "gypsum_board", manufacturers: ["CGC"], basis_of_design: "CGC Sheetrock Firecode X", section: "09 29 00" },
    { category: "steel_framing", manufacturers: ["Bailey Metal Products"], section: "09 22 16" }], page + framing);
  const conds = [{ id: "w1", materials: [{ name: "Gypsum board 5/8\" Type X, 4×10" }, { name: "Stud 3-5/8\" 20ga (10' pc)" }, { name: "Labour", kind: "labor" }] }];
  const { patches, lines } = applySpecs(conds, items);
  assert.equal(lines, 2);
  assert.equal(patches[0].materials[0].manufacturer, "CGC Sheetrock Firecode X");
  assert.equal(patches[0].materials[1].manufacturer, "Bailey Metal Products");
  assert.equal(patches[0].materials[2].manufacturer, undefined);
});
