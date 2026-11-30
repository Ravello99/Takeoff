import { test } from "node:test";
import assert from "node:assert/strict";
import { inPlanArea, exampleOf, matchExample, isExistingPen, tagMarksAt, firmName, fillChain } from "../src/lib/wallTeach.ts";

const W = (id: number, x1: number, y1: number, x2: number, y2: number, o: any = {}) => ({ id, a: [x1, y1], b: [x2, y2], thickPx: 6, thickIn: 4.9, lengthFt: Math.hypot(x2 - x1, y2 - y1) / 18, tag: null, tagSource: null, confidence: 1, features: [], existing: false, penWidth: 1.7, penLum: 0, hatchPerFt: 0, ...o }) as any;

test("plan area keeps runs whose middle is inside", () => {
  const ws = [W(1, 0, 0, 100, 0), W(2, 900, 900, 1000, 900)];
  assert.deepEqual(inPlanArea(ws, [500, 500, -10, -10]).map((w) => w.id), [1]);
  assert.equal(inPlanArea(ws, null).length, 2);
});

test("examples: thickness, pen and hatch pick the type; look-alikes are left to the estimator", () => {
  const p2 = exampleOf(W(0, 0, 0, 1, 0, { thickIn: 4.9 }), "P2");
  const p4 = exampleOf(W(0, 0, 0, 1, 0, { thickIn: 6.0 }), "P4");
  const b10 = exampleOf(W(0, 0, 0, 1, 0, { thickIn: 7.5, hatchPerFt: 6 }), "B10");
  assert.equal(matchExample(W(1, 0, 0, 9, 0, { thickIn: 5.0 }), [p2, p4, b10])?.tag, "P2");
  assert.equal(matchExample(W(1, 0, 0, 9, 0, { thickIn: 7.4, hatchPerFt: 5 }), [p2, p4, b10])?.tag, "B10");
  assert.equal(matchExample(W(1, 0, 0, 9, 0, { thickIn: 12 }), [p2, p4, b10]), null);
  assert.equal(matchExample(W(1, 0, 0, 9, 0, { thickIn: 5.45 }), [p2, p4]), null);          // halfway between: ask
});

test("existing pen", () => {
  assert.equal(isExistingPen(W(1, 0, 0, 1, 0, { penLum: 128 }), { width: 1.7, lum: 120 }), true);
  assert.equal(isExistingPen(W(1, 0, 0, 1, 0, { penLum: 0 }), { width: 1.7, lum: 120 }), false);
});

test("tag marks read the text inside each found symbol", () => {
  const spans = [{ str: "P2", x0: 98, y0: 96, x1: 106, y1: 104 }, { str: "ROOM 101", x0: 300, y0: 300, x1: 340, y1: 308 }, { str: "P4", x0: 196, y0: 46, x1: 204, y1: 54 }] as any;
  assert.deepEqual(tagMarksAt([[102, 100], [200, 50], [500, 500]], [10, 10], spans).map((m) => m.tag), ["P2", "P4"]);
});

test("firm name from the title block", () => {
  const spans = [{ str: "DTAH Architects Limited", x0: 900, y0: 700, x1: 990, y1: 708 }, { str: "Ontario Association of Architects", x0: 900, y0: 720, x1: 990, y1: 728 }, { str: "CORRIDOR", x0: 100, y0: 100, x1: 140, y1: 108 }] as any;
  assert.equal(firmName(spans, 1000, 800), "DTAH Architects Limited");
});

test("click-to-fill follows the wall in line, across a door, and stops at a turn", () => {
  const ws = [W(1, 0, 0, 100, 0), W(2, 130, 0, 300, 0), W(3, 300, 0, 300, 200), W(4, 600, 0, 700, 0), W(5, 0, 50, 100, 50)];
  assert.deepEqual(fillChain(ws, ws[0], 54).map((w) => w.id).sort(), [1, 2]);
});

test("tags without a bubble: same lettering, wall-tag families only", async () => {
  const { tagMarksByStyle } = await import("../src/lib/wallTeach.ts");
  const sp = (str: string, x: number, h = 18) => ({ str, x0: x, y0: 0, x1: x + 18, y1: h });
  const spans = [sp("P2", 0), sp("P4", 100), sp("B10", 200), sp("D101", 300), sp("A601", 400), sp("P3", 500, 30), sp("CORRIDOR", 600)];
  const marks = tagMarksByStyle(spans as any, spans[0] as any, ["B10", "E1"]);
  assert.deepEqual(marks.map((m) => m.tag), ["P2", "P4", "B10"]);
});

test("a whole schedule splits into one box per wall type (rows, and a grid of cards)", async () => {
  const { splitSchedule } = await import("../src/lib/wallTeach.ts");
  const sp = (str: string, x: number, y: number) => ({ str, x0: x, y0: y, x1: x + 20, y1: y + 10 });
  // rows: tags down the left, descriptions beside them
  const rows = [sp("W1", 10, 10), sp("92mm studs", 60, 10), sp("5/8 Type X", 60, 25), sp("W2", 10, 60), sp("152mm studs", 60, 60), sp("W3", 10, 110), sp("see W2", 60, 110)];
  const a = splitSchedule(rows as any, [0, 0, 300, 160]);
  assert.deepEqual(a.map((e) => e.tag), ["W1", "W2", "W3"]);
  assert.deepEqual(a[0].rect, [0, 0, 300, 54]);
  // grid: two columns of cards
  const grid = [sp("P1", 10, 10), sp("P2", 160, 10), sp("P3", 10, 110), sp("P4", 160, 110)];
  const b = splitSchedule(grid as any, [0, 0, 320, 220]);
  assert.deepEqual(b.map((e) => e.tag).sort(), ["P1", "P2", "P3", "P4"]);
  const p4 = b.find((e) => e.tag === "P4")!.rect;
  assert.ok(p4[0] >= 150 && p4[1] >= 100);
});
