import test from "node:test";
import assert from "node:assert/strict";
import { outlineIdx, outlineOnly, segIndex, glyphOf, clusterGlyphs, glyphSimilarity, glyphToString, glyphFromString } from "../src/lib/tagGlyphs.ts";

// stroke "font" in a 1×1.4 cell
const FONT: Record<string, number[][]> = {
  W: [[0, 0, 0.25, 1.4], [0.25, 1.4, 0.5, 0.6], [0.5, 0.6, 0.75, 1.4], [0.75, 1.4, 1, 0]],
  "3": [[0, 0, 1, 0], [1, 0, 0.4, 0.7], [0.4, 0.7, 1, 1.0], [1, 1.0, 0.5, 1.4], [0.5, 1.4, 0, 1.2]],
  "5": [[1, 0, 0, 0], [0, 0, 0, 0.6], [0, 0.6, 1, 0.7], [1, 0.7, 1, 1.3], [1, 1.3, 0, 1.4]],
  "1": [[0.5, 0, 0.5, 1.4], [0.2, 0.3, 0.5, 0]],
};
function tag(segs: number[], cx: number, cy: number, text: string, size = 40) {
  const h = size / 2;
  segs.push(cx, cy - h, cx + h, cy, cx + h, cy, cx, cy + h, cx, cy + h, cx - h, cy, cx - h, cy, cx, cy - h); // diamond
  const ch = size * 0.22, cw = ch / 1.4, gap = cw * 0.4, total = text.length * cw + (text.length - 1) * gap;
  let x = cx - total / 2;
  for (const c of text) {
    for (const [a, b, d, e] of FONT[c]) segs.push(x + a * cw, cy - ch / 2 + b * cw, x + d * cw, cy - ch / 2 + e * cw);
    x += cw + gap;
  }
}

test("the seed's letters are not part of its outline", () => {
  const segs: number[] = [];
  tag(segs, 100, 100, "W3");
  const keep = outlineIdx(segs, [80, 80, 120, 120]);
  assert.equal(keep.size, 4);
  const out = outlineOnly(segs, [80, 80, 120, 120]);
  assert.equal(out.length, 4);
});

test("copies with the same letters group together, different letters apart", () => {
  const segs: number[] = [];
  const at: [number, number, string][] = [[100, 100, "W3"], [300, 100, "W5"], [500, 120, "W3"], [100, 400, "W5"], [700, 700, "W13"], [900, 300, "W3"]];
  for (const [x, y, t] of at) tag(segs, x, y, t);
  segs.push(0, 120, 1000, 120);   // a wall line running through one tag's bottom corner
  const idx = segIndex(segs, 40);
  const gl = at.map(([x, y]) => glyphOf(segs, idx, x, y, 20, 20));
  assert.ok(gl.every(Boolean));
  const ids = clusterGlyphs(gl);
  assert.equal(ids[0], ids[2]); assert.equal(ids[0], ids[5]);
  assert.equal(ids[1], ids[3]);
  assert.notEqual(ids[0], ids[1]);
  assert.notEqual(ids[4], ids[0]); assert.notEqual(ids[4], ids[1]);
  assert.ok(glyphSimilarity(gl[0]!, gl[2]!) > 0.95);
  const back = glyphFromString(glyphToString(gl[0]!))!;
  assert.ok(glyphSimilarity(back, gl[5]!) > 0.95);
});

test("an empty bubble reads as nothing", () => {
  const segs: number[] = [];
  tag(segs, 100, 100, "");
  assert.equal(glyphOf(segs, segIndex(segs, 40), 100, 100, 20, 20), null);
});
