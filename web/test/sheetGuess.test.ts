import { test } from "node:test";
import assert from "node:assert/strict";
import { guessSheetInfo } from "../src/lib/sheetIndex.ts";

test("titles sort into kinds", () => {
  const g = (n: string, t: string) => guessSheetInfo(n, t).kind;
  assert.equal(g("A37", "8TH FLOOR PLAN"), "floor_plan");
  assert.equal(g("A2.01", "LEVEL 2 PLAN"), "floor_plan");
  assert.equal(g("A41", "8TH FLOOR REFLECTED CEILING PLAN"), "reflected_ceiling_plan");
  assert.equal(g("A0.10", "WALL TYPES"), "wall_types");
  assert.equal(g("A5.1", "BUILDING SECTIONS"), "sections");
  assert.equal(g("A4.2", "NORTH ELEVATION"), "elevations");
  assert.equal(g("S2.1", "LEVEL 2 FRAMING PLAN"), "structural");
  assert.equal(g("M3", "LEVEL 3 PLAN"), "mechanical");
  assert.equal(g("A0.0", "COVER SHEET"), "cover");
});
test("partition flags and title case", () => {
  const i = guessSheetInfo("a37", "8TH FLOOR PLAN");
  assert.equal(i.number, "A37");
  assert.equal(i.title, "8th Floor Plan");
  assert.equal(i.interior_partitions, true);
  assert.equal(guessSheetInfo("E1", "LEVEL 1 PLAN").interior_partitions, false);
  assert.equal(guessSheetInfo("A9", "PLAN OF THE LOBBY").title, "Plan of the Lobby");
});

import { cleanBoxText, sheetNumberFrom } from "../src/lib/sheetIndex.ts";
test("field labels are dropped from box text", () => {
  assert.equal(cleanBoxText("Drawing:"), "");
  assert.equal(cleanBoxText("F / Drawing:"), "");
  assert.equal(cleanBoxText("Drawing: / Ground Floor Plan"), "Ground Floor Plan");
  assert.equal(cleanBoxText("DRAWING TITLE: / GROUND FLOOR / PLAN"), "GROUND FLOOR PLAN");
  assert.equal(cleanBoxText("Drawing List"), "Drawing List");
  assert.equal(sheetNumberFrom("Drawing No. / A203"), "A203");
  assert.equal(sheetNumberFrom("SHEET NO. A2.01"), "A2.01");
  assert.equal(sheetNumberFrom("Drawing:"), "");
});
