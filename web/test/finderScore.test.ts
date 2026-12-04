import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreWalls, scoreAreas, piecesOf, totalScore } from "../src/lib/finderScore.js";

const ppf = 10;   // 10 px per foot
test("walls: found share and extra share", () => {
  const traced = piecesOf([[0, 0], [200, 0], [200, 100]]);          // 20 ft + 10 ft
  const found = [[0, 3, 200, 3], [300, 300, 400, 300]];            // the 20 ft wall (0.3 ft off) + 10 ft of nothing
  const s = scoreWalls(traced, found, ppf);
  assert.ok(Math.abs(s.tracedFt - 30) < 0.01);
  assert.ok(Math.abs(s.found - 21.5 / 30) < 0.02);   // the 20 ft wall + the first foot of the other within tolerance of the corner
  assert.ok(Math.abs(s.extra - 10 / 30) < 0.02);     // the 10 ft found where nothing was traced
});
test("ceilings: area found and extra", () => {
  const traced = [{ ring: [[0, 0], [100, 0], [100, 100], [0, 100]] }];               // 100 sf
  const found = [{ ring: [[0, 0], [100, 0], [100, 50], [0, 50]] }, { ring: [[200, 0], [250, 0], [250, 100], [200, 100]] }];  // half of it + 50 sf elsewhere
  const s = scoreAreas(traced, found, ppf);
  assert.ok(Math.abs(s.found - 0.5) < 0.03);
  assert.ok(Math.abs(s.extra - 0.5) < 0.03);
  const t = totalScore([s, { ...s, tracedSf: 300, found: 1, foundSf: 300, extra: 0 }], "ceilings");
  assert.ok(Math.abs(t.found - (100 * 0.5 + 300) / 400) < 0.01);
});
