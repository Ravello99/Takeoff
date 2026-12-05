import test from "node:test";
import assert from "node:assert/strict";
import { cleanupSheet, keptInputs } from "../src/lib/sheetCleanup.ts";

// a 3000×2000 px sheet at 1/8" = 1'-0" (render scale 2 → 2.25 px per foot... use pxPerFt 6)
const W = 3000, H = 2000, PPF = 6;
function sheet() {
  const s: number[] = [];
  const L = (x0: number, y0: number, x1: number, y1: number) => { s.push(x0, y0, x1, y1); return (s.length >> 2) - 1; };
  const ids: Record<string, number[]> = { frame: [], wall: [], grid: [], dims: [], detail: [] };
  // border + title strip on the right
  ids.frame.push(L(40, 40, 2960, 40), L(2960, 40, 2960, 1960), L(2960, 1960, 40, 1960), L(40, 1960, 40, 40), L(2600, 40, 2600, 1960));
  for (let y = 100; y < 1900; y += 30) ids.frame.push(L(2620, y, 2700, y));   // title block text-ish strokes
  // the plan: a 4" (=2 px) wall rectangle grid of rooms, 300..2200 × 300..1500
  const wall = (x0: number, y0: number, x1: number, y1: number) => {
    if (y0 === y1) { ids.wall.push(L(x0, y0 - 1, x1, y0 - 1), L(x0, y0 + 1, x1, y0 + 1)); }
    else { ids.wall.push(L(x0 - 1, y0, x0 - 1, y1), L(x0 + 1, y0, x0 + 1, y1)); }
  };
  for (let y = 300; y <= 1500; y += 200) wall(300, y, 2200, y);
  for (let x = 300; x <= 2200; x += 190) wall(x, 300, x, 1500);
  // dashed grid line across the plan, bubble-less
  for (let x = 250; x < 2250; x += 40) ids.grid.push(L(x, 1000 + 7, x + 25, 1000 + 7));
  // a dimension string below the plan: line with 4 ticks and witness lines
  ids.dims.push(L(300, 1560, 1250, 1560));
  for (const x of [300, 490, 680, 1250]) { ids.dims.push(L(x - 6, 1566, x + 6, 1554)); ids.dims.push(L(x, 1530, x, 1570)); }
  // a detail off to the side (top-left corner of the frame, far from the plan)
  for (let k = 0; k < 12; k++) ids.detail.push(L(80 + k * 10, 80, 80 + k * 10, 200), L(80, 80 + k * 10, 200, 80 + k * 10));
  return { segs: s, ids };
}

test("sorts frame, details, grid and dimensions, keeps the walls", () => {
  const { segs, ids } = sheet();
  const r = cleanupSheet({ segs, w: W, h: H, pxPerFt: PPF });
  if (process.env.DBG) console.log(r.planArea, ids.detail.map((i) => r.labels[i]).join(""), ids.grid.map((i) => r.labels[i]).join(""), ids.dims.map((i) => r.labels[i]).join(""));
  const lab = (i: number) => r.labels[i];
  assert.ok(ids.frame.every((i) => lab(i) === 1), "frame");
  assert.ok(ids.detail.every((i) => lab(i) === 2), "detail");
  assert.ok(ids.grid.every((i) => lab(i) === 3), "grid " + ids.grid.map(lab).join(""));
  assert.ok(ids.dims.every((i) => lab(i) === 4), "dims " + ids.dims.map(lab).join(""));
  const keptWalls = ids.wall.filter((i) => lab(i) === 0).length;
  assert.ok(keptWalls / ids.wall.length > 0.97, `walls kept ${keptWalls}/${ids.wall.length}`);
  assert.ok(r.titleBlock && Math.abs(r.titleBlock[0] - 2600) < 2);
  const k = keptInputs(r.labels, new Set(["frame", "details", "grid", "dims"]), segs);
  assert.equal(k.kept, ids.wall.filter((i) => lab(i) === 0).length);
  const k2 = keptInputs(r.labels, new Set(["frame"]), segs);
  assert.ok(k2.kept > k.kept);
});

test("a hatched wall is not a dimension, a corridor wall is not a grid line", () => {
  const s: number[] = [];
  const L = (x0: number, y0: number, x1: number, y1: number) => { s.push(x0, y0, x1, y1); return (s.length >> 2) - 1; };
  const faces = [L(300, 500, 2200, 500), L(300, 504, 2200, 504)];   // an 8" wall at 6 px/ft
  for (let x = 310; x < 2190; x += 8) L(x, 504, x + 4, 500);           // 45° hatch between the faces
  for (let k = 0; k < 40; k++) L(250 + k * 50, 300, 250 + k * 50, 1500); // the rest of a plan
  for (let k = 0; k < 20; k++) { const a = (k / 20) * Math.PI / 2; L(2215 + Math.cos(a) * 15, 500 + Math.sin(a) * 15, 2215 + Math.cos(a + 0.08) * 15, 500 + Math.sin(a + 0.08) * 15); } // a door swing at its end
  const r = cleanupSheet({ segs: s, w: 3000, h: 2000, pxPerFt: 6 });
  assert.deepEqual(faces.map((i) => r.labels[i]), [0, 0]);
});

// I121-style sheet: the partition plan on top, the power & communication plan
// below it (busier: the same walls plus devices) — the old pick took the busier one
function twoPlans(strip = true) {
  const s: number[] = [];
  const L = (x0: number, y0: number, x1: number, y1: number) => { s.push(x0, y0, x1, y1); return (s.length >> 2) - 1; };
  const top: number[] = [], bottom: number[] = [];
  L(40, 40, 2960, 40); L(2960, 40, 2960, 1960); L(2960, 1960, 40, 1960); L(40, 1960, 40, 40); L(2600, 40, 2600, 1960);
  const plan = (y0: number, into: number[], devices: boolean) => {
    for (let y = y0; y <= y0 + 600; y += 150) into.push(L(300, y - 1, 2200, y - 1), L(300, y + 1, 2200, y + 1));
    for (let x = 300; x <= 2200; x += 190) into.push(L(x - 1, y0, x - 1, y0 + 600), L(x + 1, y0, x + 1, y0 + 600));
    if (devices) for (let x = 320; x < 2180; x += 25) for (let y = y0 + 20; y < y0 + 590; y += 75) into.push(L(x, y, x + 6, y + 6));
  };
  plan(150, top, false);
  plan(1150, bottom, true);
  // like I121: the partition plan's title strip and scale bar (lines between the
  // two plans) join the busier plan's cluster, so its box reaches up past the title
  if (strip) {
    for (let x = 1400; x <= 2000; x += 20) bottom.push(L(x, 800, x, 1150));
    for (let y = 800; y <= 1150; y += 20) bottom.push(L(1400, y, 2000, y));
  }
  const titles = [
    { text: "PARTITION PLAN", rect: [1500, 820, 1900, 860] as [number, number, number, number] },
    { text: "POWER AND COMMUNICATION PLAN", rect: [1300, 1820, 1900, 1860] as [number, number, number, number] },
    { text: "PARTITION PLAN AND POWER AND COMMUNICATION PLAN", rect: [2620, 1500, 2700, 1900] as [number, number, number, number] },   // the title block's
  ];
  return { segs: s, top, bottom, titles };
}

test("two plans on a sheet: the partition plan is kept, the power plan left out", () => {
  const { segs, top, bottom, titles } = twoPlans();
  const r = cleanupSheet({ segs, w: W, h: H, pxPerFt: PPF, titles });
  assert.ok(top.every((i) => r.labels[i] === 0), "partition plan kept: " + top.map((i) => r.labels[i]).join(""));
  assert.ok(bottom.filter((i) => r.labels[i] === 2).length > bottom.length * 0.95, "power plan left out");
  assert.ok(r.planArea && r.planArea[1] < 200 && r.planArea[3] < 1000, "plan area is the top plan " + r.planArea);
});

test("two plans and no titles to tell them apart: both are kept", () => {
  const { segs, top, bottom } = twoPlans(false);
  const r = cleanupSheet({ segs, w: W, h: H, pxPerFt: PPF });
  assert.ok(top.every((i) => r.labels[i] === 0) && bottom.filter((i) => r.labels[i] === 0).length > bottom.length * 0.9);
});
