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

import { boxCandidates, cornerSheetNumber } from "../src/lib/sheetIndex.ts";
test("boxes follow the title block on a bigger sheet", () => {
  const box: [number, number, number, number] = [0.9, 0.9, 0.95, 0.95];
  assert.deepEqual(boxCandidates(box, { w: 2592, h: 1728 }, { w: 2592, h: 1728 }), [box]);
  const c = boxCandidates(box, { w: 2592, h: 1728 }, { w: 3024, h: 2160 });
  assert.equal(c.length, 3);
  // 0.05 of 2592 from the right edge = 129.6 pt → on 3024 wide: 1 - 129.6/3024
  assert.ok(Math.abs(c[1][2] - (1 - 129.6 / 3024)) < 1e-9);
});
test("the corner's big sheet number", () => {
  const toks = [
    { str: "A1", x: 100, y: 100, h: 8, w: 10 },          // a grid bubble up top
    { str: "R1", x: 900, y: 980, h: 20, w: 20 },
    { str: "A002", x: 800, y: 980, h: 30, w: 60 },
    { str: "3051", x: 820, y: 900, h: 10, w: 30 },
  ];
  assert.equal(cornerSheetNumber(toks, 1000, 1000), "A002");
});
