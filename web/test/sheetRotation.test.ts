import test from "node:test";
import assert from "node:assert/strict";
import { setRotations, rotationOf, rotationFor, rotatePage, rotatingTask, rotateNorm, rotateMarkup } from "../src/lib/sheetRotation.js";

test("points turn with the sheet and come back after four turns", () => {
  assert.deepEqual(rotateNorm([0.2, 0.1], 90), [0.9, 0.2]);
  assert.deepEqual(rotateNorm([0.2, 0.1], -90), [0.1, 0.8]);
  assert.deepEqual(rotateNorm([0.2, 0.1], 180), [0.8, 0.9]);
  let p = [0.3, 0.7]; for (let i = 0; i < 4; i++) p = rotateNorm(p, 90);
  assert.deepEqual(p.map((v) => +v.toFixed(9)), [0.3, 0.7]);
});
test("markup rect stays top-left / bottom-right", () => {
  const m = rotateMarkup({ type: "cloud", rect: [[0.1, 0.2], [0.3, 0.6]], at: [0.5, 0.5] }, 90);
  assert.deepEqual(m.rect, [[0.4, 0.1], [0.8, 0.3]]);
});
test("viewports carry the sheet's turn, read live", async () => {
  setRotations({ "a.pdf#2": 90, "a.pdf": 270 });
  assert.equal(rotationOf("a.pdf#2"), 90);
  assert.equal(rotationFor("a.pdf", 1), 270);
  const calls = [];
  const page = { rotate: 90, getViewport: (o) => { calls.push(o); return o; } };
  const doc = { getPage: async () => page };
  const task = { promise: Promise.resolve(doc) };
  rotatingTask(task, "a.pdf");
  const d = await task.promise; await null;
  const p = await d.getPage(2);
  p.getViewport({ scale: 2 });
  assert.equal(calls.at(-1).rotation, 180);   // the PDF's own 90 + the app's 90
  setRotations({});
  p.getViewport({ scale: 2 });
  assert.equal(calls.at(-1).rotation, undefined);
  assert.equal(rotatePage(p, "a.pdf", 2), p);
});
