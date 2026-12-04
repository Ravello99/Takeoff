// How close the finders come to a hand takeoff (Tools → Beta → Score).
// Walls: the share of the traced wall length that Find walls found (within a
// tolerance), and the share of what it found that matches nothing traced.
// Ceilings: the same by area for Ceiling grid's rooms. All in sheet px; the
// caller passes px-per-foot so tolerances are real distances.

// a hash of segments in cells of `cell` px, for nearest-segment queries
function segIndex(segs, cell) {
  const m = new Map();
  for (let i = 0; i < segs.length; i++) {
    const [x1, y1, x2, y2] = segs[i];
    const cx0 = Math.floor(Math.min(x1, x2) / cell), cx1 = Math.floor(Math.max(x1, x2) / cell);
    const cy0 = Math.floor(Math.min(y1, y2) / cell), cy1 = Math.floor(Math.max(y1, y2) / cell);
    for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) {
      const k = cx * 1e6 + cy;
      let l = m.get(k); if (!l) m.set(k, (l = [])); l.push(i);
    }
  }
  return m;
}
const dSeg = (px, py, [x1, y1, x2, y2]) => {
  const dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / L)) : 0;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
};
// length of `a` lying within `tol` of any segment of `b` / total length of `a`
function covered(a, b, tol, step) {
  if (!a.length) return { total: 0, hit: 0 };
  const idx = segIndex(b, Math.max(tol * 2, 1));
  const cell = Math.max(tol * 2, 1);
  let total = 0, hit = 0;
  for (const s of a) {
    const L = Math.hypot(s[2] - s[0], s[3] - s[1]);
    const n = Math.max(1, Math.ceil(L / step));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n, x = s[0] + (s[2] - s[0]) * t, y = s[1] + (s[3] - s[1]) * t;
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
      let ok = false;
      for (let dx = -1; dx <= 1 && !ok; dx++) for (let dy = -1; dy <= 1 && !ok; dy++) {
        for (const j of idx.get((cx + dx) * 1e6 + (cy + dy)) || []) if (dSeg(x, y, b[j]) <= tol) { ok = true; break; }
      }
      total += L / n; if (ok) hit += L / n;
    }
  }
  return { total, hit };
}

/** walls: traced and found as [x1,y1,x2,y2] centreline pieces (px). */
export function scoreWalls(traced, found, pxPerFt, { tolFt = 1.0 } = {}) {
  const tol = tolFt * pxPerFt, step = 0.5 * pxPerFt;
  const r = covered(traced, found, tol, step), p = covered(found, traced, tol, step);
  return {
    tracedFt: r.total / pxPerFt, foundFt: p.total / pxPerFt,
    found: r.total ? r.hit / r.total : null,            // share of the traced length found
    extra: p.total ? 1 - p.hit / p.total : null,         // share of what was found that matches nothing traced
  };
}

const inRing = (ring, x, y) => {
  let ins = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) ins = !ins;
  }
  return ins;
};
const inArea = (a, x, y) => inRing(a.ring, x, y) && !(a.holes || []).some((h) => inRing(h, x, y));
function areaCover(a, b, step) {
  let total = 0, hit = 0;
  for (const s of a) {
    const xs = s.ring.map((p) => p[0]), ys = s.ring.map((p) => p[1]);
    for (let x = Math.min(...xs) + step / 2; x < Math.max(...xs); x += step) for (let y = Math.min(...ys) + step / 2; y < Math.max(...ys); y += step) {
      if (!inArea(s, x, y)) continue;
      total++; if (b.some((o) => inArea(o, x, y))) hit++;
    }
  }
  return { total, hit };
}
/** ceilings: traced and found as [{ ring, holes }] (px). */
export function scoreAreas(traced, found, pxPerFt, { stepFt = 1 } = {}) {
  const step = stepFt * pxPerFt, sf = stepFt * stepFt;
  const r = areaCover(traced, found, step), p = areaCover(found, traced, step);
  return {
    tracedSf: r.total * sf, foundSf: p.total * sf,
    found: r.total ? r.hit / r.total : null,
    extra: p.total ? 1 - p.hit / p.total : null,
  };
}

/** a polyline / polygon's pieces: [[x,y],…] → [[x1,y1,x2,y2],…] */
export function piecesOf(pts, closed = false) {
  const out = [];
  for (let i = 0; i + 1 < pts.length; i++) out.push([pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]]);
  if (closed && pts.length > 2) out.push([pts[pts.length - 1][0], pts[pts.length - 1][1], pts[0][0], pts[0][1]]);
  return out;
}

/** sums sheet scores into one line per finder (length/area weighted). */
export function totalScore(rows, kind) {
  const k = kind === "walls" ? ["tracedFt", "foundFt"] : ["tracedSf", "foundSf"];
  let t = 0, tHit = 0, f = 0, fMiss = 0;
  for (const r of rows) {
    if (!r || r.found == null) continue;
    t += r[k[0]]; tHit += r[k[0]] * r.found;
    f += r[k[1]]; fMiss += r[k[1]] * (r.extra ?? 0);
  }
  return { traced: t, found: t ? tHit / t : null, extra: f ? fMiss / f : null, sheets: rows.filter((r) => r && r.found != null).length };
}
