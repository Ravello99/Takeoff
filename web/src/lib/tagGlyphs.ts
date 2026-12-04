// Vanguard — wall tags on drawings whose lettering is linework (CAD plots
// "printed to PDF" carry no text at all: W3 is a few strokes inside a diamond).
//
//  1. outlineOnly(): the boxed seed tag minus its letters, so the symbol sweep
//     finds every copy of the BUBBLE whatever is written inside it.
//  2. glyphOf(): the strokes inside one copy (its letters), drawn into a small
//     bitmap normalised to the letters' own box.
//  3. clusterGlyphs(): copies whose letters look the same share a group — every
//     W3 together — so the estimator (or the AI) names each group once.
//
// segs is the sheet's flat vector array [x0, y0, x1, y1, …] in panel px.

export type Rect4 = [number, number, number, number];
export interface Glyph { w: number; h: number; bits: Uint8Array; ink: number; aspect: number }

const GW = 36, GH = 20;

/** A grid of segment indices for fast "segments near here" lookups. */
export function segIndex(segs: ArrayLike<number>, cell: number) {
  const map = new Map<string, number[]>();
  const n = segs.length >> 2;
  const c = Math.max(1, cell);
  for (let i = 0; i < n; i++) {
    const mx = (segs[4 * i] + segs[4 * i + 2]) / 2, my = (segs[4 * i + 1] + segs[4 * i + 3]) / 2;
    const k = `${Math.floor(mx / c)},${Math.floor(my / c)}`;
    let a = map.get(k); if (!a) map.set(k, (a = [])); a.push(i);
  }
  return {
    near(x0: number, y0: number, x1: number, y1: number): number[] {
      const out: number[] = [];
      for (let gx = Math.floor(x0 / c) - 1; gx <= Math.floor(x1 / c) + 1; gx++)
        for (let gy = Math.floor(y0 / c) - 1; gy <= Math.floor(y1 / c) + 1; gy++) {
          const a = map.get(`${gx},${gy}`); if (a) for (const i of a) out.push(i);
        }
      return out;
    },
  };
}

const segLen = (s: ArrayLike<number>, i: number) => Math.hypot(s[4 * i + 2] - s[4 * i], s[4 * i + 3] - s[4 * i + 1]);

/** Indices of the seed box's segments that are its outline (the bubble), not its letters. */
export function outlineIdx(segs: ArrayLike<number>, r: Rect4): Set<number> {
  const w = r[2] - r[0], h = r[3] - r[1], pad = Math.max(w, h) * 0.03;
  const inside: number[] = [];
  const n = segs.length >> 2;
  for (let i = 0; i < n; i++) {
    const x0 = segs[4 * i], y0 = segs[4 * i + 1], x1 = segs[4 * i + 2], y1 = segs[4 * i + 3];
    if (Math.min(x0, x1) >= r[0] - pad && Math.max(x0, x1) <= r[2] + pad && Math.min(y0, y1) >= r[1] - pad && Math.max(y0, y1) <= r[3] + pad) inside.push(i);
  }
  // connected pieces (endpoints within a small tolerance)
  const tol = Math.max(0.75, Math.min(w, h) * 0.02);
  const parent = inside.map((_, k) => k);
  const find = (k: number): number => (parent[k] === k ? k : (parent[k] = find(parent[k])));
  const ends = inside.map((i) => [[segs[4 * i], segs[4 * i + 1]], [segs[4 * i + 2], segs[4 * i + 3]]]);
  for (let a = 0; a < inside.length; a++)
    for (let b = a + 1; b < inside.length; b++) {
      let hit = false;
      for (const p of ends[a]) for (const q of ends[b]) if (Math.abs(p[0] - q[0]) <= tol && Math.abs(p[1] - q[1]) <= tol) hit = true;
      if (hit) parent[find(a)] = find(b);
    }
  const box = new Map<number, [number, number, number, number]>();
  inside.forEach((i, k) => {
    const g = find(k);
    const b = box.get(g) || [Infinity, Infinity, -Infinity, -Infinity];
    b[0] = Math.min(b[0], segs[4 * i], segs[4 * i + 2]); b[1] = Math.min(b[1], segs[4 * i + 1], segs[4 * i + 3]);
    b[2] = Math.max(b[2], segs[4 * i], segs[4 * i + 2]); b[3] = Math.max(b[3], segs[4 * i + 1], segs[4 * i + 3]);
    box.set(g, b);
  });
  const keep = new Set<number>();
  inside.forEach((i, k) => {
    const b = box.get(find(k))!;
    if (b[2] - b[0] >= 0.6 * w && b[3] - b[1] >= 0.6 * h) keep.add(i);
  });
  if (!keep.size) for (const i of inside) if (segLen(segs, i) >= 0.3 * Math.min(w, h)) keep.add(i);
  return keep;
}

/** The sheet's segment indices with the seed tag's letters taken out — sweep on
 *  these to find every bubble whatever is written inside it. */
export function outlineOnly(segs: ArrayLike<number>, r: Rect4): number[] {
  const keep = outlineIdx(segs, r);
  const w = r[2] - r[0], h = r[3] - r[1], pad = Math.max(w, h) * 0.03;
  const out: number[] = [];
  const n = segs.length >> 2;
  for (let i = 0; i < n; i++) {
    const x0 = segs[4 * i], y0 = segs[4 * i + 1], x1 = segs[4 * i + 2], y1 = segs[4 * i + 3];
    const inBox = Math.min(x0, x1) >= r[0] - pad && Math.max(x0, x1) <= r[2] + pad && Math.min(y0, y1) >= r[1] - pad && Math.max(y0, y1) <= r[3] + pad;
    if (inBox && !keep.has(i)) continue;
    out.push(i);
  }
  return out;
}
/** Pick segments (and their per-segment values, e.g. luminance) by index. */
export function pickSegs<T extends ArrayLike<number>>(segs: ArrayLike<number>, idx: number[], per?: T | null): { segs: Float64Array; per: Uint8Array | null } {
  const out = new Float64Array(idx.length * 4);
  idx.forEach((i, k) => { out[4 * k] = segs[4 * i]; out[4 * k + 1] = segs[4 * i + 1]; out[4 * k + 2] = segs[4 * i + 2]; out[4 * k + 3] = segs[4 * i + 3]; });
  return { segs: out, per: per ? Uint8Array.from(idx.map((i) => per[i])) : null };
}

/** The letters inside one tag copy (centre cx,cy, half-size hx,hy) as a small bitmap, or null when empty. */
export function glyphOf(segs: ArrayLike<number>, idx: ReturnType<typeof segIndex>, cx: number, cy: number, hx: number, hy: number): Glyph | null {
  const minDim = 2 * Math.min(hx, hy);
  const strokes: number[] = [];
  for (const i of idx.near(cx - hx, cy - hy, cx + hx, cy + hy)) {
    const x0 = segs[4 * i], y0 = segs[4 * i + 1], x1 = segs[4 * i + 2], y1 = segs[4 * i + 3];
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const ex = Math.max(Math.abs(x0 - cx) / hx, Math.abs(x1 - cx) / hx), ey = Math.max(Math.abs(y0 - cy) / hy, Math.abs(y1 - cy) / hy);
    if (ex > 0.95 || ey > 0.95) continue;                       // pokes out: outline or leader
    if (Math.hypot(x1 - x0, y1 - y0) > 0.45 * minDim) continue;    // a side of the bubble
    if (Math.hypot((mx - cx) / hx, (my - cy) / hy) > 0.8) continue; // hugs the bubble's edge
    strokes.push(x0, y0, x1, y1);
  }
  if (strokes.length < 8) return null;   // fewer than two strokes: nothing written
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (let k = 0; k < strokes.length; k += 2) { bx0 = Math.min(bx0, strokes[k]); bx1 = Math.max(bx1, strokes[k]); by0 = Math.min(by0, strokes[k + 1]); by1 = Math.max(by1, strokes[k + 1]); }
  const bw = Math.max(1e-6, bx1 - bx0), bh = Math.max(1e-6, by1 - by0);
  // keep the letters' shape: fit the longer side, centre the other
  const s = Math.min((GW - 3) / bw, (GH - 3) / bh);
  const ox = (GW - bw * s) / 2, oy = (GH - bh * s) / 2;
  const bits = new Uint8Array(GW * GH);
  for (let k = 0; k < strokes.length; k += 4) {
    const ax = (strokes[k] - bx0) * s + ox, ay = (strokes[k + 1] - by0) * s + oy, bxx = (strokes[k + 2] - bx0) * s + ox, byy = (strokes[k + 3] - by0) * s + oy;
    const steps = Math.max(1, Math.ceil(Math.hypot(bxx - ax, byy - ay) * 2));
    for (let t = 0; t <= steps; t++) {
      const x = Math.round(ax + ((bxx - ax) * t) / steps), y = Math.round(ay + ((byy - ay) * t) / steps);
      if (x >= 0 && x < GW && y >= 0 && y < GH) bits[y * GW + x] = 1;
    }
  }
  let ink = 0; for (const b of bits) ink += b;
  return { w: GW, h: GH, bits, ink, aspect: bw / bh };
}

function dilate(g: Glyph): Uint8Array {
  const out = new Uint8Array(g.bits.length);
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
    if (!g.bits[y * g.w + x]) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const X = x + dx, Y = y + dy;
      if (X >= 0 && X < g.w && Y >= 0 && Y < g.h) out[Y * g.w + X] = 1;
    }
  }
  return out;
}

/** How alike two letter bitmaps are, 0..1. Compared band by band across the
 *  letters, and the worst band counts — "W3" and "W5" share the W, so overall
 *  they'd look alike; the last band, where they differ, keeps them apart. */
export function glyphSimilarity(a: Glyph, b: Glyph, bands = 4): number {
  if (Math.abs(Math.log(a.aspect / b.aspect)) > 0.35) return 0;   // "W3" vs "W13": different widths
  const da = dilate(a), db = dilate(b);
  let worst = 1;
  for (let k = 0; k < bands; k++) {
    const x0 = Math.floor((k * a.w) / bands), x1 = Math.floor(((k + 1) * a.w) / bands);
    let ia = 0, ib = 0, ab = 0, ba = 0;
    for (let y = 0; y < a.h; y++) for (let x = x0; x < x1; x++) {
      const i = y * a.w + x;
      if (a.bits[i]) { ia++; if (db[i]) ab++; }
      if (b.bits[i]) { ib++; if (da[i]) ba++; }
    }
    if (ia < 3 && ib < 3) continue;                 // both nearly blank here
    const v = Math.min(ia ? ab / ia : 0, ib ? ba / ib : 0);
    if (v < worst) worst = v;
  }
  return worst;
}

/** Group copies whose letters look the same. Returns a group id per glyph (-1 for none). */
export function clusterGlyphs(glyphs: (Glyph | null)[], threshold = 0.82): number[] {
  const reps: Glyph[] = [];
  const out = glyphs.map(() => -1);
  glyphs.forEach((g, i) => {
    if (!g) return;
    let best = -1, bv = threshold;
    reps.forEach((r, k) => { const v = glyphSimilarity(g, r); if (v >= bv) { bv = v; best = k; } });
    if (best < 0) { reps.push(g); best = reps.length - 1; }
    out[i] = best;
  });
  return out;
}

/** A glyph as a short string for remembering (per architect) and back. */
export const glyphToString = (g: Glyph) => `${g.w}x${g.h}:${g.aspect.toFixed(3)}:${Array.from(g.bits).join("")}`;
export function glyphFromString(s: string): Glyph | null {
  const m = /^(\d+)x(\d+):([\d.]+):([01]+)$/.exec(s || "");
  if (!m) return null;
  const bits = Uint8Array.from(m[4].split("").map(Number));
  let ink = 0; for (const b of bits) ink += b;
  return { w: +m[1], h: +m[2], aspect: +m[3], bits, ink };
}
