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
