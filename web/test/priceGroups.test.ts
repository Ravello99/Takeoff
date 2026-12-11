import { test } from "node:test";
import assert from "node:assert/strict";
import { priceGroup } from "../src/lib/priceGroups.js";

test("price list groups: Drywall, Steel Studs, ACT, Insulation, Misc", () => {
  const g = (name: string, category?: string) => priceGroup({ name, category });
  assert.equal(g("Gypsum board 5/8\" Type X 4x12"), "Drywall");
  assert.equal(g("Joint compound, all-purpose (4.5 gal box)"), "Drywall");
  assert.equal(g("Structural stud 6\" 18ga (43 mil), 1-5/8\" flange, 10' pc"), "Steel Studs");
  assert.equal(g("Track 3-5/8\" 25ga (10' pc)"), "Steel Studs");
  assert.equal(g("U-bar (carrying channel) 1-1/2\" 16ga (16' pc)"), "Steel Studs");
  assert.equal(g("Pencil rod 1/4\" (12' pc)"), "Steel Studs");
  assert.equal(g("Ceiling tile 2x2 Armstrong Dune"), "ACT");
  assert.equal(g("Main tee 12'"), "ACT");
  assert.equal(g("Batt insulation R-12, 3-1/2\" x 15\" — Owens Corning Pink Next Gen"), "Insulation");
  assert.equal(g("Firestop sealant (tube)"), "Misc");
  assert.equal(g("Hollow metal frame"), "Misc");
  assert.equal(g("Something", "Board"), "Drywall");
});
