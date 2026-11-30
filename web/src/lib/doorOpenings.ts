// Door openings — a door tag (D-01, D-02…) marks a gap in a wall. The opening
// is the gap between the two wall takeoffs on either side of it, in line with
// each other; it takes their wall type, so the wall carries on over the door
// (header, board above the door) while the studs below the header come out.
//
// Pure module: wall runs and tag positions in sheet px.
export type Pt = [number, number];
export interface WallRun { id: string; condId: string; a: Pt; b: Pt; heightFt: number; thickIn?: number }
export interface DoorMark { tag: string; x: number; y: number }
export interface Opening { tag: string; condId: string; a: Pt; b: Pt; widthFt: number; heightFt: number; thickIn?: number; runs: [string, string]; at: Pt }

/** Each door tag → the wall gap it labels (nearest in-line gap 1'-6" to 9' wide, within `reachFt` of the tag). */
export function findOpenings(marks: DoorMark[], walls: WallRun[], pxPerFt: number, reachFt = 8): Opening[] {
  const ends: { w: WallRun; p: Pt; q: Pt; u: Pt }[] = [];
  for (const w of walls) {
    const dx = w.b[0] - w.a[0], dy = w.b[1] - w.a[1], L = Math.hypot(dx, dy);
    if (L < 0.5 * pxPerFt) continue;
    const u: Pt = [dx / L, dy / L];
    ends.push({ w, p: w.b, q: w.a, u });                     // leaves from b, pointing on along +u
    ends.push({ w, p: w.a, q: w.b, u: [-u[0], -u[1]] });    // leaves from a, pointing along −u
  }
  const gaps: Opening[] = [];
  const seen = new Set<string>();
  for (const e of ends) for (const f of ends) {
    if (e.w === f.w) continue;
    const key = [e.w.id, f.w.id].sort().join("|");
    if (seen.has(key)) continue;
    // f must start ahead of e, facing back at it, on the same line
    if (e.u[0] * f.u[0] + e.u[1] * f.u[1] > -0.995) continue;
    const vx = f.p[0] - e.p[0], vy = f.p[1] - e.p[1];
    const along = vx * e.u[0] + vy * e.u[1];
    const off = Math.abs(vx * -e.u[1] + vy * e.u[0]);
    if (off > 0.5 * pxPerFt) continue;
    const wFt = along / pxPerFt;
    if (wFt < 1.5 || wFt > 9) continue;
    seen.add(key);
    gaps.push({ tag: "", condId: e.w.condId, a: e.p, b: f.p, widthFt: +wFt.toFixed(2), heightFt: Math.max(e.w.heightFt, f.w.heightFt), thickIn: Math.max(e.w.thickIn || 0, f.w.thickIn || 0) || undefined, runs: [e.w.id, f.w.id], at: [(e.p[0] + f.p[0]) / 2, (e.p[1] + f.p[1]) / 2] });
  }
  const out: Opening[] = [];
  const used = new Set<number>();
  for (const m of marks) {
    let bi = -1, bd = reachFt * pxPerFt;
    gaps.forEach((g, i) => {
      if (used.has(i)) return;
      const d = Math.hypot(g.at[0] - m.x, g.at[1] - m.y);
      if (d < bd) { bd = d; bi = i; }
    });
    if (bi < 0) continue;
    used.add(bi);
    out.push({ ...gaps[bi], tag: m.tag });
  }
  return out;
}

/** Pre-cut header cripples: how many pieces, how long, and how few studs they cut from.
 *  Openings of one length share studs — an 8' stud gives four 2' cripples. */
export function crippleOrder(openings: { widthFt: number; wallHeightFt: number; doorHeightFt: number }[], ocIn = 16, stockFt?: number) {
  const byLen = new Map<number, { pieces: number; openings: number }>();
  for (const o of openings) {
    const lenIn = Math.ceil(Math.max(0, o.wallHeightFt - o.doorHeightFt) * 12);
    if (lenIn < 3) continue;                                  // door to the deck: no cripples
    const n = Math.floor((o.widthFt * 12) / ocIn) + 1;      // at the stud spacing, both ends of the header
    const g = byLen.get(lenIn) || { pieces: 0, openings: 0 };
    g.pieces += n; g.openings += 1;
    byLen.set(lenIn, g);
  }
  return [...byLen.entries()].sort((a, b) => b[0] - a[0]).map(([lenIn, g]) => {
    const stock = stockFt && stockFt > 0 ? stockFt : Math.max(8, Math.ceil(lenIn / 12));
    const per = Math.max(1, Math.floor((stock * 12) / lenIn));
    return { lenIn, pieces: g.pieces, openings: g.openings, stockFt: stock, perStud: per, studs: Math.ceil(g.pieces / per) };
  });
}
