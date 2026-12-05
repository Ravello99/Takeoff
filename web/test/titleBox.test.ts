import test from "node:test";
import assert from "node:assert/strict";
import { boxText, sheetNumberFrom } from "../src/lib/sheetIndex.ts";

const W = 1000, H = 700;
const tok = (str: string, x: number, y: number, h = 10, w = 40) => ({ str, x, y, h, w });
test("reads only what's inside the outlined spot, in rows", () => {
  const toks = [tok("SHEET NO.", 900, 640), tok("A2.01", 905, 665, 18), tok("FLOOR", 700, 600), tok("PLAN", 745, 600), tok("A5.1", 300, 300)];
  assert.equal(boxText(toks, W, H, [0.88, 0.9, 0.99, 0.97]), "SHEET NO. / A2.01");
  assert.equal(boxText(toks, W, H, [0.68, 0.83, 0.8, 0.87]), "FLOOR PLAN");
  assert.equal(boxText(toks, W, H, null), "");
});
test("sheet number out of the box text", () => {
  assert.equal(sheetNumberFrom("SHEET NO. / A2.01"), "A2.01");
  assert.equal(sheetNumberFrom("Sheet Number: ID-101"), "ID-101");
  assert.equal(sheetNumberFrom("A 201"), "A201");
  assert.equal(sheetNumberFrom("DRAWN BY"), "");
});

test("sideways titles are read in place and in order", async () => {
  const { boxText } = await import("../src/lib/sheetIndex.ts");
  // a 1000×800 sheet; a title written bottom-to-top (270°) in a tall box at x 900–940, y 300–700
  const toks = [
    { str: "GENERAL", x: 915, y: 600, h: 14, w: 80, ang: 270 },   // baseline start at the bottom, running up
    { str: "NOTES", x: 915, y: 510, h: 14, w: 60, ang: 270 },
    { str: "SECOND LINE", x: 935, y: 650, h: 10, w: 100, ang: 270 },
    // the copyright strip just left of the box, also sideways — its words start inside x but sit outside
    { str: "THESE DRAWINGS SHALL NOT BE USED", x: 880, y: 760, h: 6, w: 300, ang: 270 },
    // a horizontal word whose baseline start is inside but which runs out of the box
    { str: "SPECIFICATIONS", x: 905, y: 690, h: 8, w: 400, ang: 0 },
  ];
  const t = boxText(toks as never, 1000, 800, [0.9, 0.375, 0.94, 0.875]);
  assert.equal(t, "GENERAL NOTES / SECOND LINE");
  // horizontal titles still read as before
  assert.equal(boxText([{ str: "I011", x: 100, y: 100, h: 20, w: 60 }] as never, 1000, 800, [0.09, 0.09, 0.18, 0.14]), "I011");
});
