// Vanguard — clean-up before Find walls. Sorts a sheet's linework into what is
// never a wall, so the wall finder only sees the plan itself:
//
//   1 frame     the sheet border, margins and the title block strip
//   2 details   linework clusters apart from the main plan: enlarged plans,
//               details, notes, legends, the north arrow
//   3 grid      column grid lines (dashed centre lines, or long single lines
//               ending in a grid bubble)
//   4 dims      dimension strings: lines carrying tick marks or arrowheads,
//               their ticks, and the witness lines at the ticks
//   0           everything else (kept)
//
// Nothing here changes the drawing: it labels segment indices. The estimator
// sees each group faded on the plan and can tick any back in.
//
// segs: flat [x0, y0, x1, y1, …] in sheet px (render scale 2: 2 px per point).
// meta: oneclick SEG_* bits per segment (1 = from a curve).

export type Rect4 = [number, number, number, number];
export const CLEAN_GROUPS = [
  { id: 1, key: "frame", label: "Border & title block", color: "#94a3b8" },
  { id: 2, key: "details", label: "Details, enlarged plans & notes", color: "#a78bfa" },
  { id: 3, key: "grid", label: "Grid lines", color: "#38bdf8" },
  { id: 4, key: "dims", label: "Dimensions", color: "#f59e0b" },
] as const;
export type CleanKey = (typeof CLEAN_GROUPS)[number]["key"];

export interface CleanupInput {
  segs: ArrayLike<number>;
  meta?: ArrayLike<number> | null;
  w: number;
  h: number;
  pxPerFt: number;
  /** where the estimator boxed the plan, if they did — it wins over the guess */
  planArea?: Rect4 | null;
  /** the sheet's big lettering (drawing titles: "PARTITION PLAN", "POWER AND
   *  COMMUNICATION PLAN"…), so the right plan is picked on a sheet with two */
  titles?: { text: string; rect: Rect4 }[];
}
export interface CleanupResult {
  labels: Uint8Array;
  frame: Rect4 | null;
  titleBlock: Rect4 | null;
  planArea: Rect4 | null;
  counts: Record<CleanKey, number>;
  ms: number;
}

const PX_PER_PT = 2;
const n4 = (s: ArrayLike<number>) => s.length >> 2;

interface Line { pos: number; lo: number; hi: number; ink: number; pieces: number[] }

/** Axis-aligned segments merged into lines: horizontal (keyed by y) or vertical (by x). */
function axisLines(segs: ArrayLike<number>, idx: number[], horizontal: boolean, tol = 1): Line[] {
  const items: { pos: number; lo: number; hi: number; i: number }[] = [];
  for (const i of idx) {
    const x0 = segs[4 * i], y0 = segs[4 * i + 1], x1 = segs[4 * i + 2], y1 = segs[4 * i + 3];
    const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
    if (horizontal ? dy > Math.max(0.6, dx * 0.009) : dx > Math.max(0.6, dy * 0.009)) continue;
    items.push(horizontal ? { pos: (y0 + y1) / 2, lo: Math.min(x0, x1), hi: Math.max(x0, x1), i } : { pos: (x0 + x1) / 2, lo: Math.min(y0, y1), hi: Math.max(y0, y1), i });
  }
  items.sort((a, b) => a.pos - b.pos || a.lo - b.lo);
  const lines: Line[] = [];
  let k = 0;
  while (k < items.length) {
    let j = k;
    while (j + 1 < items.length && items[j + 1].pos - items[k].pos <= tol) j++;
    const grp = items.slice(k, j + 1).sort((a, b) => a.lo - b.lo);
    // split the band into runs (pieces that are part of one drawn line)
    let cur: Line | null = null;
    for (const it of grp) {
      if (!cur) { cur = { pos: it.pos, lo: it.lo, hi: it.hi, ink: it.hi - it.lo, pieces: [it.i] }; continue; }
      cur.hi = Math.max(cur.hi, it.hi);
      cur.ink += Math.max(0, it.hi - Math.max(it.lo, cur.lo));
      cur.pieces.push(it.i);
    }
    if (cur) lines.push(cur);
    k = j + 1;
  }
  return lines;
}

/** 1. Border and title block, from the long lines near the sheet's edges. */
function findFrame(segs: ArrayLike<number>, w: number, h: number) {
  const all = Array.from({ length: n4(segs) }, (_, i) => i);
  const H = axisLines(segs, all, true, 1.5).filter((l) => l.ink >= 0.8 * w);
  const V = axisLines(segs, all, false, 1.5).filter((l) => l.ink >= 0.8 * h);
  // a border may be drawn double: the line nearest the edge, then the innermost one just inside it
  const edge = (ls: Line[], near: (p: number) => boolean, outward: number, size: number) => {
    const c = ls.filter((l) => near(l.pos));
    if (!c.length) return undefined;
    const outer = outward < 0 ? Math.min(...c.map((l) => l.pos)) : Math.max(...c.map((l) => l.pos));
    const band = c.filter((l) => Math.abs(l.pos - outer) <= 0.02 * size);
    return band.sort((a, b) => (outward < 0 ? b.pos - a.pos : a.pos - b.pos))[0];
  };
  const top = edge(H, (p) => p < 0.12 * h, -1, h);
  const bot = edge(H, (p) => p > 0.88 * h, 1, h);
  const left = edge(V, (p) => p < 0.12 * w, -1, w);
  const right = edge(V, (p) => p > 0.88 * w, 1, w);
  const frame: Rect4 = [left?.pos ?? 0, top?.pos ?? 0, right?.pos ?? w, bot?.pos ?? h];
  const fw = frame[2] - frame[0], fh = frame[3] - frame[1];
  let title: Rect4 | null = null;
  // a vertical rule near the right that runs (nearly) the frame's full height: the title strip's edge
  const strip = axisLines(segs, all, false, 1.5)
    .filter((l) => l.pos > frame[0] + 0.7 * fw && l.pos < frame[2] - 0.02 * fw && l.ink >= 0.85 * fh)
    .sort((a, b) => a.pos - b.pos)[0];
  if (strip) title = [strip.pos, frame[1], frame[2], frame[3]];
  else {
    const band = axisLines(segs, all, true, 1.5)
      .filter((l) => l.pos > frame[1] + 0.75 * fh && l.pos < frame[3] - 0.02 * fh && l.ink >= 0.85 * fw)
      .sort((a, b) => a.pos - b.pos)[0];
    if (band) title = [frame[0], band.pos, frame[2], frame[3]];
  }
  const found = !!(top || bot || left || right);
  return { frame: found ? frame : null, title };
}

/** 2. Linework clusters: the biggest is the plan; the rest are details, notes, legends. */
// what a drawing title says about the plan above it: the walls are on the
// partition / floor plan, not on the power, ceiling, demolition or furniture plan
const WALL_PLAN = /\b(PARTITION|FLOOR|CONSTRUCTION|WALL|LAYOUT|DIMENSION)\b.*\bPLAN\b|\bPLAN\b.*\b(PARTITION|WALL)/i;
const OTHER_PLAN = /\b(POWER|ELECTRICAL|COMMUNICATIONS?|DATA|REFLECTED|CEILING|RCP|DEMOLITION|DEMO|REMOVALS?|FURNITURE|FINISH(ES)?|EGRESS|LIFE\s*SAFETY|FIRE|KEY\s*PLAN|SITE|ROOF|MECHANICAL|PLUMBING|LIGHTING|SIGNAGE|EXISTING)\b/i;
export function planTitleScore(text: string): number {
  if (OTHER_PLAN.test(text)) return -1;
  return WALL_PLAN.test(text) ? 1 : 0;
}

function clusters(segs: ArrayLike<number>, live: number[], area: Rect4, pxPerFt: number, titles: { text: string; rect: Rect4 }[] = []) {
  const aw = area[2] - area[0], ah = area[3] - area[1];
  const cell = Math.max(3 * pxPerFt, Math.min(aw, ah) / 160, 6);
  const cols = Math.max(1, Math.ceil(aw / cell)), rows = Math.max(1, Math.ceil(ah / cell));
  // every cell a line passes through is occupied (weighted by ink), so a long
  // wall links the cells along it — not just the one at its middle
  const occ = new Float64Array(cols * rows);
  const cellOf = new Int32Array(live.length);
  const cellAt = (x: number, y: number) => {
    const cx = Math.min(cols - 1, Math.max(0, Math.floor((x - area[0]) / cell))), cy = Math.min(rows - 1, Math.max(0, Math.floor((y - area[1]) / cell)));
    return cy * cols + cx;
  };
  live.forEach((i, k) => {
    const x0 = segs[4 * i], y0 = segs[4 * i + 1], x1 = segs[4 * i + 2], y1 = segs[4 * i + 3];
    const L = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(L / (cell / 2)));
    for (let t = 0; t <= steps; t++) occ[cellAt(x0 + ((x1 - x0) * t) / steps, y0 + ((y1 - y0) * t) / steps)] += Math.max(1, L) / (steps + 1);
    cellOf[k] = cellAt(x0, y0);   // a sampled point, so always an occupied cell (the midpoint may not be)
  });
  // components over occupied cells, bridging one empty cell
  const comp = new Int32Array(cols * rows).fill(-1);
  const sizes: number[] = [];
  const boxes: Rect4[] = [];
  for (let c0 = 0; c0 < occ.length; c0++) {
    if (!occ[c0] || comp[c0] >= 0) continue;
    const id = sizes.length;
    let size = 0, bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    const stack = [c0];
    comp[c0] = id;
    while (stack.length) {
      const c = stack.pop()!;
      size += occ[c];
      const x = c % cols, y = (c / cols) | 0;
      bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y);
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= cols || Y >= rows) continue;
        const n = Y * cols + X;
        if (occ[n] && comp[n] < 0) { comp[n] = id; stack.push(n); }
      }
    }
    sizes.push(size);
    boxes.push([area[0] + bx0 * cell, area[1] + by0 * cell, area[0] + (bx1 + 1) * cell, area[1] + (by1 + 1) * cell]);
  }
  if (!sizes.length) return { main: null as Rect4 | null, inMain: new Uint8Array(live.length).fill(1) };
  // the plan: the cluster with the most linework, weighted toward large extent —
  // but a sheet often holds two plans (partition plan + power plan, floor plan
  // + ceiling plan). Plans of a similar size are told apart by the title under
  // each; with no title to go on, both are kept rather than losing the real one.
  const value = sizes.map((s, k) => { const b = boxes[k]; return s * Math.sqrt((b[2] - b[0]) * (b[3] - b[1])); });
  const top = Math.max(...value);
  // each sizeable cluster belongs to the drawing title just under it (the
  // title nearest its bottom edge, below its middle, across its width)
  const titleOf = (b: Rect4) => {
    const bw = b[2] - b[0], my = (b[1] + b[3]) / 2;
    let best: { text: string } | null = null, bd = Infinity;
    for (const t of titles) {
      const cx = (t.rect[0] + t.rect[2]) / 2, cy = (t.rect[1] + t.rect[3]) / 2;
      if (cx < b[0] - 0.1 * bw || cx > b[2] + 0.1 * bw || cy < my) continue;
      const d = Math.abs(cy - b[3]);
      if (d < bd) { bd = d; best = t; }
    }
    return best ? planTitleScore(best.text) : 0;
  };
  const plans = value.map((v, k) => ({ k, v, t: v >= 0.05 * top ? titleOf(boxes[k]) : 0 })).filter((p) => p.v >= 0.05 * top);
  const chosen = new Set<number>();
  if (plans.some((p) => p.t > 0)) {
    // the partition / floor plan, all of its pieces; the other plans are left out
    for (const p of plans) if (p.t > 0) chosen.add(p.k);
  } else {
    // no title says which: the biggest plan that isn't titled as another kind,
    // and any untitled plan of a similar size (kept rather than lost)
    const rest = plans.filter((p) => p.t === 0).sort((a, b) => b.v - a.v);
    const pool = rest.length ? rest : [...plans].sort((a, b) => b.v - a.v);
    chosen.add(pool[0].k);
    for (const p of rest.slice(1)) if (p.v >= 0.5 * pool[0].v) chosen.add(p.k);
  }
  const main: Rect4 = [...chosen].reduce<Rect4>((m, k) => [Math.min(m[0], boxes[k][0]), Math.min(m[1], boxes[k][1]), Math.max(m[2], boxes[k][2]), Math.max(m[3], boxes[k][3])],
    [Infinity, Infinity, -Infinity, -Infinity]);
  const inMain = new Uint8Array(live.length);
  live.forEach((_, k) => {
    const id = comp[cellOf[k]];
    if (chosen.has(id)) { inMain[k] = 1; return; }
    // a small cluster sitting inside a chosen plan's box (a room label, a stair arrow) is the plan's
    const b = boxes[id];
    if (!b) return;
    for (const c of chosen) { const m = boxes[c]; if (b[0] >= m[0] && b[1] >= m[1] && b[2] <= m[2] && b[3] <= m[3]) { inMain[k] = 1; break; } }
  });
  return { main, inMain };
}

/** A small grid index over chosen segments. */
function gridIndex(segs: ArrayLike<number>, idx: number[], cell: number) {
  const map = new Map<number, number[]>();
  const key = (x: number, y: number) => Math.floor(x / cell) * 100003 + Math.floor(y / cell);
  for (const i of idx) {
    const k = key((segs[4 * i] + segs[4 * i + 2]) / 2, (segs[4 * i + 1] + segs[4 * i + 3]) / 2);
    let a = map.get(k); if (!a) map.set(k, (a = [])); a.push(i);
  }
  return (x0: number, y0: number, x1: number, y1: number) => {
    const out: number[] = [];
    for (let gx = Math.floor(x0 / cell) - 1; gx <= Math.floor(x1 / cell) + 1; gx++)
      for (let gy = Math.floor(y0 / cell) - 1; gy <= Math.floor(y1 / cell) + 1; gy++) { const a = map.get(gx * 100003 + gy); if (a) for (const i of a) out.push(i); }
    return out;
  };
}

export function cleanupSheet(inp: CleanupInput): CleanupResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const { segs, meta, w, h, pxPerFt } = inp;
  const N = n4(segs);
  const labels = new Uint8Array(N);
  const len = (i: number) => Math.hypot(segs[4 * i + 2] - segs[4 * i], segs[4 * i + 3] - segs[4 * i + 1]);
  const inside = (i: number, r: Rect4, pad = 0) => {
    const x0 = Math.min(segs[4 * i], segs[4 * i + 2]), x1 = Math.max(segs[4 * i], segs[4 * i + 2]);
    const y0 = Math.min(segs[4 * i + 1], segs[4 * i + 3]), y1 = Math.max(segs[4 * i + 1], segs[4 * i + 3]);
    return x0 >= r[0] - pad && x1 <= r[2] + pad && y0 >= r[1] - pad && y1 <= r[3] + pad;
  };

  // 1 — frame and title block
  const { frame, title } = findFrame(segs, w, h);
  const work: Rect4 = frame ? [frame[0], frame[1], title && title[1] === frame[1] ? title[0] : frame[2], title && title[1] !== frame[1] ? title[1] : frame[3]] : [0, 0, w, h];
  for (let i = 0; i < N; i++) {
    if (!inside(i, work, -1.5)) labels[i] = 1;     // on the border lines, outside them, or in the title strip
  }

  // 2 — details, notes and legends apart from the plan
  let live = [] as number[];
  for (let i = 0; i < N; i++) if (!labels[i]) live.push(i);
  let planArea: Rect4 | null = inp.planArea || null;
  if (planArea) {
    for (const i of live) if (!inside(i, planArea, 2)) labels[i] = 2;
  } else if (live.length > 50) {
    const { main, inMain } = clusters(segs, live, work, pxPerFt, (inp.titles || []).filter((t) => {
      const cx = (t.rect[0] + t.rect[2]) / 2, cy = (t.rect[1] + t.rect[3]) / 2;
      return cx >= work[0] && cx <= work[2] && cy >= work[1] && cy <= work[3];   // not the title block's
    }));
    planArea = main;
    live.forEach((i, k) => { if (!inMain[k]) labels[i] = 2; });
  }
  live = live.filter((i) => !labels[i]);
  const ext = planArea || work;
  const extW = ext[2] - ext[0], extH = ext[3] - ext[1];

  // 3 — grid lines: long axis lines that are dashed, or that end in a bubble
  const shortIdx = live.filter((i) => len(i) < 2.5 * pxPerFt);
  const nearShort = gridIndex(segs, shortIdx, Math.max(8, 2 * pxPerFt));
  const bubbleAt = (x: number, y: number) => {
    const r = 3.5 * pxPerFt;
    let curves = 0, shorts = 0;
    for (const i of nearShort(x - r, y - r, x + r, y + r)) {
      const mx = (segs[4 * i] + segs[4 * i + 2]) / 2, my = (segs[4 * i + 1] + segs[4 * i + 3]) / 2;
      if (Math.hypot(mx - x, my - y) > r) continue;
      shorts++;
      if (meta && (meta[i] & 1)) curves++;
    }
    return curves >= 6 || shorts >= 14;
  };
  const wMin = (2.25 / 12) * pxPerFt, wMax = (16 / 12) * pxPerFt;
  for (const horizontal of [true, false]) {
    const lines = axisLines(segs, live, horizontal, 0.8);
    // a face with a parallel partner at wall spacing is a wall, whatever it ends near
    const partnered = (l: Line) => lines.some((o) => o !== l && Math.abs(o.pos - l.pos) >= wMin && Math.abs(o.pos - l.pos) <= wMax
      && Math.min(o.hi, l.hi) - Math.max(o.lo, l.lo) >= 0.5 * (l.hi - l.lo));
    for (const l of lines) {
      const span = l.hi - l.lo, full = horizontal ? extW : extH;
      if (span < 0.35 * full) continue;
      const fill = l.ink / Math.max(1, span);
      const dashed = l.pieces.length >= 6 && fill > 0.25 && fill < 0.92;
      let bubble = false;
      if (!dashed && fill >= 0.92 && l.pieces.length <= 4 && !partnered(l)) {
        const reach = 2.5 * pxPerFt;
        bubble = horizontal
          ? bubbleAt(l.lo - reach, l.pos) || bubbleAt(l.hi + reach, l.pos)
          : bubbleAt(l.pos, l.lo - reach) || bubbleAt(l.pos, l.hi + reach);
      }
      if (dashed || bubble) for (const i of l.pieces) labels[i] = 3;
    }
  }
  live = live.filter((i) => !labels[i]);

  // 4 — dimension strings: a line crossed by tick marks (45° slashes) or ending in arrowheads
  const tickMin = 3 * PX_PER_PT, tickMax = 16 * PX_PER_PT;
  const ticks = live.filter((i) => {
    const L = len(i);
    if (L < tickMin || L > tickMax) return false;
    const a = Math.abs((Math.atan2(segs[4 * i + 3] - segs[4 * i + 1], segs[4 * i + 2] - segs[4 * i]) * 180) / Math.PI) % 180;
    return (a > 33 && a < 57) || (a > 123 && a < 147);
  });
  const nearTick = gridIndex(segs, ticks, tickMax);
  const arrowsIdx = live.filter((i) => { const L = len(i); return L >= 2 * PX_PER_PT && L <= 10 * PX_PER_PT; });
  const nearArrow = gridIndex(segs, arrowsIdx, 10 * PX_PER_PT);
  const perpIdx = live;
  const nearAny = gridIndex(segs, perpIdx, Math.max(16, 2 * pxPerFt));
  for (const horizontal of [true, false]) {
    const lines = axisLines(segs, live, horizontal, 0.6);
    const partnered = (l: Line) => lines.some((o) => o !== l && Math.abs(o.pos - l.pos) >= wMin && Math.abs(o.pos - l.pos) <= wMax
      && Math.min(o.hi, l.hi) - Math.max(o.lo, l.lo) >= 0.5 * (l.hi - l.lo));
    for (const l of lines) {
      if (l.hi - l.lo < 0.75 * pxPerFt) continue;
      if (partnered(l)) continue;   // a wall face (its hatching touches it at 45° too)
      const box: Rect4 = horizontal ? [l.lo - 6, l.pos - 6, l.hi + 6, l.pos + 6] : [l.pos - 6, l.lo - 6, l.pos + 6, l.hi + 6];
      const hits: number[] = [], at: number[] = [];
      for (const i of nearTick(box[0], box[1], box[2], box[3])) {
        const mx = (segs[4 * i] + segs[4 * i + 2]) / 2, my = (segs[4 * i + 1] + segs[4 * i + 3]) / 2;
        const off = horizontal ? Math.abs(my - l.pos) : Math.abs(mx - l.pos);
        const along = horizontal ? mx : my;
        // a tick CROSSES the line (hatching only touches a face from one side)
        const s0 = horizontal ? segs[4 * i + 1] - l.pos : segs[4 * i] - l.pos, s1 = horizontal ? segs[4 * i + 3] - l.pos : segs[4 * i + 2] - l.pos;
        const crosses = s0 * s1 < 0 && Math.min(Math.abs(s0), Math.abs(s1)) >= 1.5;
        if (crosses && off <= 3 * PX_PER_PT && along >= l.lo - 4 && along <= l.hi + 4) { hits.push(i); at.push(along); }
      }
      let arrows = 0;
      const arrowSegs: number[] = [];
      if (hits.length < 2) {
        for (const end of [l.lo, l.hi]) {
          const ex = horizontal ? end : l.pos, ey = horizontal ? l.pos : end;
          const v = nearArrow(ex - 12, ey - 12, ex + 12, ey + 12).filter((i) => {
            const d0 = Math.hypot(segs[4 * i] - ex, segs[4 * i + 1] - ey), d1 = Math.hypot(segs[4 * i + 2] - ex, segs[4 * i + 3] - ey);
            if (Math.min(d0, d1) > 1.5) return false;
            const a = Math.abs((Math.atan2(segs[4 * i + 3] - segs[4 * i + 1], segs[4 * i + 2] - segs[4 * i]) * 180) / Math.PI) % 180;
            const rel = horizontal ? Math.min(a, 180 - a) : Math.abs(90 - a);
            return rel > 8 && rel < 35;
          });
          if (v.length >= 2) { arrows++; arrowSegs.push(...v); }
        }
      }
      if (hits.length < 2 && arrows < 2) continue;
      for (const i of l.pieces) labels[i] = 4;
      for (const i of [...hits, ...arrowSegs]) labels[i] = 4;
      // witness lines: short perpendicular lines through the tick points
      const pts = at.length ? at : [l.lo, l.hi];
      for (const p of pts) {
        const ex = horizontal ? p : l.pos, ey = horizontal ? l.pos : p;
        for (const i of nearAny(ex - 8, ey - 8, ex + 8, ey + 8)) {
          if (labels[i]) continue;
          const x0 = segs[4 * i], y0 = segs[4 * i + 1], x1 = segs[4 * i + 2], y1 = segs[4 * i + 3];
          const perp = horizontal ? Math.abs(x1 - x0) <= 1 : Math.abs(y1 - y0) <= 1;
          if (!perp) continue;
          const c = horizontal ? (x0 + x1) / 2 : (y0 + y1) / 2;
          if (Math.abs(c - p) > 2) continue;
          const lo = horizontal ? Math.min(y0, y1) : Math.min(x0, x1), hi = horizontal ? Math.max(y0, y1) : Math.max(x0, x1);
          const lp = l.pos;
          if (lo - 8 <= lp && hi + 8 >= lp && hi - lo < 0.15 * (horizontal ? extH : extW)) labels[i] = 4;
        }
      }
    }
  }

  const counts = { frame: 0, details: 0, grid: 0, dims: 0 } as Record<CleanKey, number>;
  for (let i = 0; i < N; i++) { const g = CLEAN_GROUPS.find((x) => x.id === labels[i]); if (g) counts[g.key]++; }
  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  return { labels, frame, titleBlock: title, planArea, counts, ms: Math.round(t1 - t0) };
}

/** The segments (and their per-segment arrays) the wall finder should see. */
export function keptInputs(
  labels: Uint8Array, off: ReadonlySet<CleanKey>,
  segs: ArrayLike<number>, meta?: ArrayLike<number> | null, width?: ArrayLike<number> | null, lum?: ArrayLike<number> | null,
) {
  const dropIds = new Set(CLEAN_GROUPS.filter((g) => off.has(g.key)).map((g) => g.id));
  const keep: number[] = [];
  for (let i = 0; i < labels.length; i++) if (!dropIds.has(labels[i])) keep.push(i);
  const S = new Float64Array(keep.length * 4);
  keep.forEach((i, k) => { S[4 * k] = segs[4 * i]; S[4 * k + 1] = segs[4 * i + 1]; S[4 * k + 2] = segs[4 * i + 2]; S[4 * k + 3] = segs[4 * i + 3]; });
  const pick = (a?: ArrayLike<number> | null) => (a ? Float64Array.from(keep, (i) => a[i]) : null);
  return { segs: S, meta: pick(meta), width: pick(width), lum: pick(lum), kept: keep.length };
}
