import { test } from "node:test";
import assert from "node:assert/strict";
import { typeTitles, detailTypes, textLines } from "../src/lib/detailCells.ts";

// A detail sheet like I510: a 4 × 2 grid of 250 × 200 cells, each titled at
// the bottom over an underline, with small notes text inside.
const W = 1000, H = 400;
const span = (str: string, x: number, y: number, h = 6, w = str.length * h * 0.6) => ({ str, x0: x, y0: y - h, x1: x + w, y1: y });
function sheet() {
  const segs: number[] = [];
  const line = (a: number, b: number, c: number, d: number) => segs.push(a, b, c, d);
  // grid drawn in pieces, like CAD output
  for (const y of [0, 200, 400]) for (let x = 0; x < W; x += 125) line(x, y, x + 125, y);
  for (const x of [0, 250, 500, 750, 1000]) { line(x, 0, x, 120); line(x, 120, x, 400); }
  // each title's underline, short of the cell's right edge
  for (const cx of [0, 250, 500, 750]) for (const cy of [0, 200]) line(cx + 10, cy + 185, cx + 200, cy + 185);
  // some detail linework inside a cell (a slab line across part of it)
  line(260, 40, 420, 40);
  const spans = [
    span("PARTITION TYPE -C-", 520, 182, 12), span("PARTITION TYPE -B-", 770, 182, 12),
    span("PARTITION TYPE -F-", 520, 382, 12), span("WALL TYPE -2-", 770, 382, 12),
    span("CEILING TYPE C3", 270, 382, 12),
    span("NON-RATED PARTITION HEAD", 20, 182, 12), span("PARTITION TYPE NOTES", 20, 382, 12),
    span("1. ALL PARTITIONS TO U/S OF DECK UON", 20, 230), span("2. SEE PARTITION TYPE C FOR PLUMBING WALLS", 20, 240),
    span("PARTITION TYPE PATTERN", 530, 60), span("PARTITION TAG MODIFIERS:", 530, 70), span("B3 = 92mm METAL STUDS", 530, 80),
    span("13mm MOISTURE RESISTANT BOARD", 800, 50), span("DECK LINE", 560, 30),
    { str: "AVIVA TENANT IMPROVEMENT", x0: 980, y0: 10, x1: 995, y1: 300, rot: 270 },
  ];
  return { spans, segs };
}

test("titles: types only, from the big lettering — not notes, patterns or other details", () => {
  const { spans } = sheet();
  const t = typeTitles(spans);
  assert.deepEqual(t.map((x) => x.tag).sort(), ["2", "B", "C", "C3", "F"]);
  assert.equal(t.find((x) => x.tag === "C3")?.kind, "ceiling");
  assert.equal(t.find((x) => x.tag === "2")?.kind, "wall");
});

test("titles in one row stay apart", () => {
  const lines = textLines([span("PARTITION TYPE -F-", 520, 382, 12), span("WALL TYPE -2-", 770, 382, 12)]);
  assert.equal(lines.length, 2);
});

test("each type's box is its detail cell", () => {
  const { spans, segs } = sheet();
  const { types, notes } = detailTypes(spans, segs, W, H);
  const box = (tag: string) => types.find((t) => t.tag === tag)!.rect.map(Math.round);
  assert.deepEqual(box("C"), [500, 0, 750, 200]);
  assert.deepEqual(box("B"), [750, 0, 1000, 200]);
  assert.deepEqual(box("F"), [500, 200, 750, 400]);
  assert.deepEqual(box("2"), [750, 200, 1000, 400]);
  assert.deepEqual(box("C3"), [250, 200, 500, 400]);
  assert.deepEqual(notes?.map(Math.round), [0, 200, 250, 400]);
});

test("a boxed area keeps just the types inside it", () => {
  const { spans, segs } = sheet();
  const { types } = detailTypes(spans, segs, W, H, [740, 0, 1000, 400]);
  assert.deepEqual(types.map((t) => t.tag), ["B", "2"]);
});

test("no titles → nothing (the AI is asked instead)", () => {
  assert.deepEqual(detailTypes([span("FLOOR PLAN", 10, 10, 12)], [], W, H), { types: [], notes: null });
});

test("a missed frame line can't stretch a box over the detail above it", () => {
  // the I510 case: the line between B (above) and 2 (below) isn't picked up,
  // and B's drawing has a long line across its cell — 2's box used to start there
  const { spans, segs } = sheet();
  const kept: number[] = [];
  for (let i = 0; i < segs.length; i += 4) {
    const [x1, y1, x2, y2] = segs.slice(i, i + 4);
    if (y1 === 200 && y2 === 200 && x1 >= 750) continue;     // drop that border
    kept.push(x1, y1, x2, y2);
  }
  kept.push(750, 100, 1000, 100);                            // a long line inside B's detail
  const { types } = detailTypes(spans, kept, W, H);
  const two = types.find((t) => t.tag === "2")!.rect, b = types.find((t) => t.tag === "B")!.rect;
  assert.ok(two[1] >= 182 && two[1] <= 222, `2's top ${two[1]}`);   // below B's title and scale line, not at 100
  assert.ok(b[3] <= 222, `B's bottom ${b[3]}`);                      // and B doesn't run down into 2
  assert.ok(two[1] >= b[3] - 1, "the two don't overlap");
});

test("no two type boxes overlap on the sheet", () => {
  const { spans, segs } = sheet();
  const { types } = detailTypes(spans, segs, W, H);
  for (const a of types) for (const b of types) {
    if (a === b) continue;
    const ox = Math.min(a.rect[2], b.rect[2]) - Math.max(a.rect[0], b.rect[0]);
    const oy = Math.min(a.rect[3], b.rect[3]) - Math.max(a.rect[1], b.rect[1]);
    assert.ok(ox <= 1 || oy <= 1, `${a.tag} and ${b.tag} overlap`);
  }
});
