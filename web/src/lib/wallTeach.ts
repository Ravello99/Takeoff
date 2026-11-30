// Teaching Find walls — what the estimator shows the wall finder in a minute
// of setup, and how it is used:
//   · the plan area: runs outside it (title block, schedules, details) are dropped
//   · one wall tag symbol: every copy of that symbol on the sheet is a wall tag,
//     its text the type (marks fed to findWalls in place of guessing from text)
//   · one example wall per type: untagged runs take the type of the closest
//     example by thickness, pen and hatch
//   · one existing wall: every run in that pen and shade is left out
//   · the architect: what was taught is remembered under the firm's name
// Pure module — no DOM, no pdf.js.
import type { FoundWall, TextSpan } from "./findWalls.ts";

export type Rect = [number, number, number, number];   // x0, y0, x1, y1 (panel px)

export interface WallExample { tag: string; thickIn: number; penWidth: number; penLum: number; hatch: number; existing: boolean }
export interface PenSample { width: number; lum: number }
export interface TagMark { tag: string; x: number; y: number; h: number }

export const normRect = (r: Rect): Rect => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
export const inRect = (x: number, y: number, r: Rect) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3];
const mid = (w: FoundWall): [number, number] => [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];

/** Runs whose middle lies in the plan area. */
export function inPlanArea<W extends FoundWall>(walls: W[], area: Rect | null): W[] {
  if (!area) return walls;
  const r = normRect(area);
  return walls.filter((w) => { const [x, y] = mid(w); return inRect(x, y, r); });
}

export function exampleOf(w: FoundWall, tag: string): WallExample {
  return { tag, thickIn: w.thickIn, penWidth: w.penWidth ?? 0, penLum: w.penLum ?? 0, hatch: w.hatchPerFt ?? 0, existing: !!w.existing };
}

/** How unlike an example a run is (0 = the same; < 1 = close enough to share its type). */
export function exampleDistance(w: FoundWall, e: WallExample): number {
  let d = Math.abs(w.thickIn - e.thickIn) / 0.75;                         // ¾" of thickness = one unit
  const pw = w.penWidth ?? 0;
  if (pw && e.penWidth) d += Math.min(1.5, Math.abs(pw - e.penWidth) / Math.max(pw, e.penWidth) / 0.35);
  if (w.penLum != null && e.penLum) d += Math.min(1.5, Math.abs((w.penLum ?? 0) - e.penLum) / 60);
  const hw = (w.hatchPerFt ?? 0) > 0.5, he = e.hatch > 0.5;
  if (hw !== he) d += 0.8;                                                 // hatched vs plain: a different wall
  else if (hw && he) d += Math.min(0.6, Math.abs((w.hatchPerFt ?? 0) - e.hatch) / Math.max(1, e.hatch));
  return d;
}

/** The closest example for a run, when it is close enough (and clearly closer than the runner-up of another type). */
export function matchExample(w: FoundWall, examples: WallExample[]): { tag: string; d: number } | null {
  let best: { tag: string; d: number } | null = null, second = Infinity;
  for (const e of examples) {
    const d = exampleDistance(w, e);
    if (!best || d < best.d) { if (best && best.tag !== e.tag) second = Math.min(second, best.d); best = { tag: e.tag, d }; }
    else if (e.tag !== best.tag) second = Math.min(second, d);
  }
  if (!best || best.d >= 1) return null;
  if (second < Infinity && second - best.d < 0.15) return null;            // two types look alike here: ask
  return best;
}

/** Runs drawn in the existing-wall pen the estimator pointed at. */
export function isExistingPen(w: FoundWall, pen: PenSample | null): boolean {
  if (!pen) return false;
  const pw = w.penWidth ?? 0, lum = w.penLum ?? 0;
  const widthOk = !pen.width || !pw || Math.abs(pw - pen.width) / Math.max(pw, pen.width) < 0.25;
  return widthOk && Math.abs(lum - pen.lum) < 25;
}

// a wall type tag: letters then a number (P2, B10, WP-1, P3A, F1.2) — not a room number, not a word
export const TAG_LIKE = /^[A-Z]{1,4}[-.]?\d{1,3}(\.\d)?[A-Z]?$/;

/** Tags with no drawn bubble (text and a leader only): every tag-shaped text in
 *  the same lettering size as the one the estimator boxed is a wall tag. */
export function tagMarksByStyle(spans: TextSpan[], sample: TextSpan, knownTags: string[] = []): TagMark[] {
  // only the families that are wall tags: the boxed tag's letters, and the
  // letters of the project's own wall assemblies (P, B, E…) — door marks (D101),
  // detail callouts (A601) and equipment tags in the same lettering stay out
  const pre = (t: string) => (t.match(/^[A-Z]+/) || [""])[0];
  const fams = new Set([pre((sample.str || "").trim().toUpperCase()), ...knownTags.map((t) => pre(t.trim().toUpperCase()))].filter(Boolean));
  const h0 = Math.min(sample.x1 - sample.x0, sample.y1 - sample.y0);
  const hOf = (s: TextSpan) => (s.rot ? Math.min(s.x1 - s.x0, s.y1 - s.y0) : s.y1 - s.y0);
  const H = hOf(sample) || h0;
  const out: TagMark[] = [];
  for (const s of spans) {
    const t = (s.str || "").trim().toUpperCase();
    if (!TAG_LIKE.test(t) || !fams.has(pre(t))) continue;
    if (Math.abs(hOf(s) - H) / H > 0.12) continue;
    out.push({ tag: t, x: (s.x0 + s.x1) / 2, y: (s.y0 + s.y1) / 2, h: Math.max(2, Math.min(s.x1 - s.x0, s.y1 - s.y0)) });
  }
  return out;
}

/** Tag marks from the places a tag symbol was found: the text inside each copy is its type. */
export function tagMarksAt(centers: [number, number][], half: [number, number], spans: TextSpan[]): TagMark[] {
  const out: TagMark[] = [];
  for (const [cx, cy] of centers) {
    const inside = spans.filter((s) => {
      const x = (s.x0 + s.x1) / 2, y = (s.y0 + s.y1) / 2;
      return Math.abs(x - cx) <= half[0] && Math.abs(y - cy) <= half[1] && (s.str || "").trim();
    }).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
    if (!inside.length) continue;
    const tag = inside.map((s) => s.str.trim()).join(" ").toUpperCase().replace(/\s+/g, " ").trim();
    if (!tag || !TAG_LIKE.test(tag.replace(/\s+/g, ""))) continue;
    const h = Math.max(2, Math.min(...inside.map((s) => Math.min(s.x1 - s.x0, s.y1 - s.y0))));
    out.push({ tag, x: cx, y: cy, h });
  }
  return out;
}

/** The architect's firm, read off the title block (for remembering what was taught). */
export function firmName(spans: TextSpan[], width: number, height: number): string {
  const block = spans.filter((s) => ((s.x0 + s.x1) / 2 > width * 0.7 || (s.y0 + s.y1) / 2 > height * 0.82) && (s.str || "").trim().length >= 4);
  const cnt = new Map<string, number>();
  for (const s of block) {
    const t = s.str.trim().replace(/\s+/g, " ");
    if (/\b(architect(s|ure)?|architecture|design|associates|studio|partners)\b/i.test(t) && !/\b(seal|stamp|association|ontario association|registered)\b/i.test(t) && t.length <= 48) cnt.set(t, (cnt.get(t) || 0) + 1);
  }
  let best = "", bv = 0;
  for (const [t, n] of cnt) if (n > bv || (n === bv && t.length < best.length)) { bv = n; best = t; }
  return best.replace(/[^\w &.'-]/g, "").trim();
}

/** Run chain for click-to-fill: the run under the click plus every run carrying
 *  on in line with it (same direction and line, similar thickness) across gaps
 *  of up to `gapPx` — stopping where the wall turns or changes. */
export function fillChain<W extends FoundWall>(walls: W[], start: W, gapPx: number): W[] {
  const dir = (w: FoundWall) => { const dx = w.b[0] - w.a[0], dy = w.b[1] - w.a[1], L = Math.hypot(dx, dy) || 1; return [dx / L, dy / L]; };
  const [ux, uy] = dir(start);
  const off = (p: [number, number]) => (p[0] - start.a[0]) * -uy + (p[1] - start.a[1]) * ux;
  const along = (p: [number, number]) => (p[0] - start.a[0]) * ux + (p[1] - start.a[1]) * uy;
  const tol = Math.max(start.thickPx * 0.6, 2);
  const cand = walls.filter((w) => {
    const [vx, vy] = dir(w);
    if (Math.abs(vx * uy - vy * ux) > 0.03) return false;                 // not parallel
    if (Math.abs(off(w.a)) > tol || Math.abs(off(w.b)) > tol) return false; // not on the line
    return Math.abs(w.thickIn - start.thickIn) <= 1.25;
  }).map((w) => { const p = along(w.a), q = along(w.b); return { w, lo: Math.min(p, q), hi: Math.max(p, q) }; })
    .sort((a, b) => a.lo - b.lo);
  const si = cand.findIndex((c) => c.w === start);
  if (si < 0) return [start];
  let lo = si, hi = si, reachHi = cand[si].hi, reachLo = cand[si].lo;
  while (hi + 1 < cand.length && cand[hi + 1].lo - reachHi <= gapPx) { hi++; reachHi = Math.max(reachHi, cand[hi].hi); }
  while (lo - 1 >= 0 && reachLo - cand[lo - 1].hi <= gapPx) { lo--; reachLo = Math.min(reachLo, cand[lo].lo); }
  return cand.slice(lo, hi + 1).map((c) => c.w);
}

/** A whole wall schedule boxed at once → one box per wall type. The wall-type
 *  marks (tag-shaped text, or the project's own tags) are found inside; marks
 *  that line up in a column split it into rows, marks side by side split it
 *  into columns (cards in a grid get both). Each box runs from its mark to the
 *  next mark down (or across), so the type's lines fall inside it. */
export function splitSchedule(spans: TextSpan[], r: Rect, knownTags: string[] = []): { tag: string; rect: Rect }[] {
  const known = new Set(knownTags.map((t) => t.trim().toUpperCase()));
  const marks = spans.filter((s) => {
    const x = (s.x0 + s.x1) / 2, y = (s.y0 + s.y1) / 2, t = (s.str || "").trim().toUpperCase();
    return x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3] && (known.has(t) || TAG_LIKE.test(t));
  });
  if (!marks.length) return [];
  // a mark repeated inside one entry ("see W2") is a mention: keep each tag's first, top-left
  const firstOf = new Map<string, TextSpan>();
  for (const m of [...marks].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)) { const t = m.str.trim().toUpperCase(); if (!firstOf.has(t)) firstOf.set(t, m); }
  const tags = [...firstOf.values()];
  const h = Math.max(4, ...tags.map((t) => t.y1 - t.y0));
  // columns of marks
  const cols: TextSpan[][] = [];
  for (const t of [...tags].sort((a, b) => a.x0 - b.x0)) {
    const c = cols.find((col) => Math.abs(col[0].x0 - t.x0) < 3 * h);
    if (c) c.push(t); else cols.push([t]);
  }
  cols.sort((a, b) => a[0].x0 - b[0].x0);
  const out: { tag: string; rect: Rect }[] = [];
  cols.forEach((col, ci) => {
    col.sort((a, b) => a.y0 - b.y0);
    const x0 = ci === 0 ? r[0] : Math.max(r[0], col[0].x0 - h);
    const x1 = ci + 1 < cols.length ? Math.max(x0 + h, cols[ci + 1][0].x0 - h) : r[2];
    col.forEach((t, k) => {
      const y0 = k === 0 && cols.every((c) => c[0].y0 >= t.y0 - 2 * h) ? r[1] : Math.max(r[1], t.y0 - 0.6 * h);
      const y1 = k + 1 < col.length ? col[k + 1].y0 - 0.6 * h : r[3];
      out.push({ tag: t.str.trim().toUpperCase(), rect: [x0, y0, x1, Math.max(y0 + h, y1)] });
    });
  });
  return out;
}
