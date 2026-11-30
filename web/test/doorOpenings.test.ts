import { test } from "node:test";
import assert from "node:assert/strict";
import { findOpenings, crippleOrder } from "../src/lib/doorOpenings.ts";

test("a door tag finds the gap between two in-line walls and takes their type", () => {
  const ppf = 10;
  const walls = [
    { id: "w1", condId: "P2", a: [0, 0] as [number, number], b: [100, 0] as [number, number], heightFt: 10 },
    { id: "w2", condId: "P2", a: [136, 0] as [number, number], b: [300, 0] as [number, number], heightFt: 10 },   // 3'-7" gap
    { id: "w3", condId: "P4", a: [300, 0] as [number, number], b: [300, 200] as [number, number], heightFt: 12 },  // the corner, not a gap
    { id: "w4", condId: "P3", a: [0, 80] as [number, number], b: [300, 80] as [number, number], heightFt: 10 },    // another wall, no gap
  ];
  const o = findOpenings([{ tag: "D-01", x: 118, y: 20 }, { tag: "D-09", x: 900, y: 900 }], walls, ppf);
  assert.equal(o.length, 1);
  assert.equal(o[0].tag, "D-01");
  assert.equal(o[0].condId, "P2");
  assert.equal(o[0].widthFt, 3.6);
});

test("header cripples: pieces at the stud spacing, cut from as few studs as possible", () => {
  // three 3' doors in a 10' wall with 8' doors → 2' cripples, 3 per door (16" o.c.) = 9 pieces;
  // a 10' stud gives five 2' pieces → 2 studs instead of 9
  const r = crippleOrder([1, 2, 3].map(() => ({ widthFt: 3, wallHeightFt: 10, doorHeightFt: 8 })), 16, 10);
  assert.deepEqual(r, [{ lenIn: 24, pieces: 9, openings: 3, stockFt: 10, perStud: 5, studs: 2 }]);
  // door to the deck: nothing
  assert.deepEqual(crippleOrder([{ widthFt: 3, wallHeightFt: 8, doorHeightFt: 8 }]), []);
});
