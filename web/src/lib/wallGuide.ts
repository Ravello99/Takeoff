// Guided wall review — the found wall runs, cut into "stops" the estimator is
// walked through one at a time: the camera frames a stop, its runs light up,
// and the estimator picks the wall type (or "not a wall"). Nothing is added
// until they say so.
//
// A stop = the runs of one kind (plan tag, or thickness class when untagged)
// inside one area of the sheet. Areas are a square grid visited row by row,
// alternating direction (a serpentine), so the camera moves to the next area
// over instead of jumping across the sheet.

export interface GuideRun { id: number; a: [number, number]; b: [number, number]; lengthFt: number }
export interface GuideStop { key: string; ids: number[]; bbox: [number, number, number, number]; lf: number }

export function guideStops<W extends GuideRun>(runs: W[], cellPx: number, keyOf: (w: W) => string): GuideStop[] {
  const cells = new Map<string, { r: number; c: number; byKey: Map<string, W[]> }>();
  for (const w of runs) {
    const mx = (w.a[0] + w.b[0]) / 2, my = (w.a[1] + w.b[1]) / 2;
    const r = Math.floor(my / cellPx), c = Math.floor(mx / cellPx), ck = `${r}:${c}`;
    let cell = cells.get(ck);
    if (!cell) cells.set(ck, (cell = { r, c, byKey: new Map() }));
    const k = keyOf(w);
    let l = cell.byKey.get(k); if (!l) cell.byKey.set(k, (l = []));
    l.push(w);
  }
  const order = [...cells.values()].sort((p, q) => p.r - q.r || (p.r % 2 ? q.c - p.c : p.c - q.c));
  const out: GuideStop[] = [];
  for (const cell of order) {
    const groups = [...cell.byKey.entries()].map(([key, ws]) => ({ key, ws, lf: ws.reduce((n, w) => n + w.lengthFt, 0) }))
      .sort((p, q) => q.lf - p.lf);
    for (const g of groups) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const w of g.ws) for (const p of [w.a, w.b]) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
      out.push({ key: g.key, ids: g.ws.map((w) => w.id), bbox: [x0, y0, x1, y1], lf: +g.lf.toFixed(1) });
    }
  }
  return out;
}

/** The next stop to visit after `i` that has no decision yet (wrapping round), or -1 when all are decided. */
export function nextOpenStop(n: number, i: number, decided: (k: number) => boolean): number {
  for (let s = 1; s <= n; s++) { const k = (i + s) % n; if (!decided(k)) return k; }
  return -1;
}
