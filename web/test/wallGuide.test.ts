import { test } from "node:test";
import assert from "node:assert/strict";
import { guideStops, nextOpenStop } from "../src/lib/wallGuide.ts";

const run = (id: number, x1: number, y1: number, x2: number, y2: number, tag: string) => ({ id, a: [x1, y1] as [number, number], b: [x2, y2] as [number, number], lengthFt: Math.hypot(x2 - x1, y2 - y1) / 10, tag });

test("stops: one per kind per area, visited as a serpentine, bigger kind first", () => {
  const runs = [
    run(1, 10, 10, 200, 10, "W1"), run(2, 10, 50, 100, 50, "W2"), run(3, 20, 80, 290, 80, "W1"),  // area row 0, col 0
    run(4, 400, 20, 500, 20, "W1"),                                                                  // row 0, col 1
    run(5, 400, 350, 550, 350, "W2"),                                                                // row 1, col 1
    run(6, 20, 350, 120, 350, "W1"),                                                                 // row 1, col 0
  ];
  const s = guideStops(runs, 320, (w) => w.tag);
  assert.deepEqual(s.map((x) => [x.key, x.ids]), [["W1", [1, 3]], ["W2", [2]], ["W1", [4]], ["W2", [5]], ["W1", [6]]]);
  assert.deepEqual(s[0].bbox, [10, 10, 290, 80]);
  assert.equal(s[0].lf, 46);
});

test("next open stop wraps round and ends when everything is decided", () => {
  const done = new Set([0, 1, 3]);
  assert.equal(nextOpenStop(5, 1, (k) => done.has(k)), 2);
  assert.equal(nextOpenStop(5, 4, (k) => done.has(k)), 2);
  assert.equal(nextOpenStop(3, 0, () => true), -1);
});
