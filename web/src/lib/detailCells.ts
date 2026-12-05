// Wall / ceiling types drawn as details on a sheet ("PARTITION TYPE -C-",
// "WALL TYPE -2-", "CEILING TYPE C3") found from the drawing itself, with no
// guessing: the detail titles come from the sheet's text, and each detail's
// cell is the frame of long lines around its title. A small vision model
// can't point at things on a whole sheet reliably; titles and frames are exact.

export type Span = { str: string; x0: number; y0: number; x1: number; y1: number; rot?: number };
export type Rect = [number, number, number, number];
export type DetailType = { tag: string; kind: "wall" | "ceiling"; title: string; rect: Rect; titleRect: Rect };

type Line = { text: string; x0: number; y0: number; x1: number; y1: number; h: number };

const TITLE_RE = /\b(PARTITION|WALL|CEILING|SOFFIT|BULKHEAD|SHAFT\s*WALL|FURRING|CHASE\s*WALL|DEMISING\s*WALL)\s+(?:TYPE|ASSEMBLY)\s*(?:NO\.?\s*(?=\d)|#)?\s*[-–—:]?\s*["'(]?([A-Z]{0,3}[-.]?\d{1,3}[A-Z]?|[A-Z]{1,3})["')]?\s*[-–—]?(?=\s|$|[,.;])/i;
const NOT_TAGS = new Set(["TAG", "TAGS", "NO", "AND", "SEE", "FOR", "THE", "OF", "AT", "TO", "ON", "IN", "BY", "UON", "TYP", "PAT"]);
const NOTES_RE = /\b(?:(?:PARTITION|WALL|CEILING)\s+(?:TYPE\s+)?NOTES|GENERAL\s+(?:PARTITION\s+|WALL\s+|CEILING\s+)?NOTES)\b/i;

/** Spans → text lines, joining runs on one baseline that sit close together
 *  (never across a gap, so two details' titles in one row stay apart). */
export function textLines(spans: Span[]): Line[] {
  const flat = spans.filter((s) => (s.str || "").trim() && !s.rot).sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2 || a.x0 - b.x0);
  const rows: Span[][] = [];
  for (const s of flat) {
    const h = Math.max(2, s.y1 - s.y0), cy = (s.y0 + s.y1) / 2;
    const row = rows.find((r) => { const a = r[0]; return Math.abs((a.y0 + a.y1) / 2 - cy) < 0.5 * Math.max(h, a.y1 - a.y0); });
    if (row) row.push(s); else rows.push([s]);
  }
  const out: Line[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x0 - b.x0);
    let cur: Span[] = [];
    const flush = () => {
      if (!cur.length) return;
      const h = Math.max(...cur.map((s) => s.y1 - s.y0));
      out.push({ text: cur.map((s) => s.str.trim()).join(" ").replace(/\s+/g, " "), x0: Math.min(...cur.map((s) => s.x0)), x1: Math.max(...cur.map((s) => s.x1)),
        y0: Math.min(...cur.map((s) => s.y0)), y1: Math.max(...cur.map((s) => s.y1)), h });
      cur = [];
    };
    for (const s of row) {
      const prev = cur[cur.length - 1];
      const h = Math.max(2, s.y1 - s.y0);
      if (prev && s.x0 - prev.x1 > 2.5 * h) flush();
      cur.push(s);
    }
    flush();
  }
  return out;
}

/** Detail titles naming a wall / ceiling type, largest lettering per tag. */
export function typeTitles(spans: Span[]): { tag: string; kind: "wall" | "ceiling"; title: string; rect: Rect; h: number }[] {
  const lines = textLines(spans);
  if (!lines.length) return [];
  const hs = lines.map((l) => l.h).sort((a, b) => a - b);
  const med = hs[Math.floor(hs.length / 2)] || 1;
  const found: { tag: string; kind: "wall" | "ceiling"; title: string; rect: Rect; h: number }[] = [];
  for (const l of lines) {
    const m = TITLE_RE.exec(l.text);
    if (!m) continue;
    const tag = m[2].toUpperCase().replace(/^[-.]+|[-.]+$/g, "");
    if (!tag || NOT_TAGS.has(tag)) continue;
    const kind = /CEILING|SOFFIT|BULKHEAD/i.test(m[1]) ? "ceiling" : "wall";
    found.push({ tag, kind, title: l.text.slice(0, 80), rect: [l.x0, l.y0, l.x1, l.y1], h: l.h });
  }
  // titles are lettered bigger than the notes; a mention in the notes
  // ("see partition type C") is not a detail
  const big = found.filter((f) => f.h >= 1.25 * med);
  const use = big.length ? big : found;
  const best = new Map<string, (typeof found)[number]>();
  for (const f of use) { const b = best.get(f.tag); if (!b || f.h > b.h) best.set(f.tag, f); }
  return [...best.values()];
}

type HLine = { y: number; x0: number; x1: number };
type VLine = { x: number; y0: number; y1: number };

/** Long horizontal and vertical lines, with pieces of one line joined. */
export function frameLines(segs: ArrayLike<number>, w: number, h: number): { hs: HLine[]; vs: VLine[] } {
  const minH = 0.03 * w, minV = 0.03 * h, tol = 1.5;
  const hraw: HLine[] = [], vraw: VLine[] = [];
  for (let i = 0; i + 3 < segs.length; i += 4) {
    const x1 = segs[i], y1 = segs[i + 1], x2 = segs[i + 2], y2 = segs[i + 3];
    const dx = Math.abs(x2 - x1), dy = Math.abs(y2 - y1);
    if (dy <= tol && dx >= 0.004 * w) hraw.push({ y: (y1 + y2) / 2, x0: Math.min(x1, x2), x1: Math.max(x1, x2) });
    else if (dx <= tol && dy >= 0.004 * h) vraw.push({ x: (x1 + x2) / 2, y0: Math.min(y1, y2), y1: Math.max(y1, y2) });
  }
  const join = <T,>(list: T[], at: (t: T) => number, lo: (t: T) => number, hi: (t: T) => number, make: (p: number, a: number, b: number) => T, min: number) => {
    list.sort((a, b) => at(a) - at(b) || lo(a) - lo(b));
    const groups: T[][] = [];
    for (const t of list) { const g = groups[groups.length - 1]; if (g && Math.abs(at(g[0]) - at(t)) <= tol) g.push(t); else groups.push([t]); }
    const out: T[] = [];
    for (const g of groups) {
      g.sort((a, b) => lo(a) - lo(b));
      let a = lo(g[0]), b = hi(g[0]);
      const p = at(g[0]);
      for (const t of g.slice(1)) {
        if (lo(t) <= b + 0.004 * Math.max(w, h)) b = Math.max(b, hi(t));
        else { if (b - a >= min) out.push(make(p, a, b)); a = lo(t); b = hi(t); }
      }
      if (b - a >= min) out.push(make(p, a, b));
    }
    return out;
  };
  return {
    hs: join(hraw, (t) => t.y, (t) => t.x0, (t) => t.x1, (y, x0, x1) => ({ y, x0, x1 }), minH),
    vs: join(vraw, (t) => t.x, (t) => t.y0, (t) => t.y1, (x, y0, y1) => ({ x, y0, y1 }), minV),
  };
}

/** The frame around a detail title: the nearest long lines left and right of
 *  it, then the nearest lines above and below that run across that whole width. */
export function cellAround(t: Rect, frame: { hs: HLine[]; vs: VLine[] }, w: number, h: number, within: Rect = [0, 0, w, h]): Rect {
  const th = Math.max(4, t[3] - t[1]), cx = (t[0] + t[2]) / 2, cy = (t[1] + t[3]) / 2;
  const crosses = (v: VLine) => v.y0 <= cy - 2 * th && v.y1 >= cy;
  const left = frame.vs.filter((v) => v.x < t[0] - 1 && v.x >= within[0] - 2 && crosses(v)).reduce((m, v) => Math.max(m, v.x), -Infinity);
  const right = frame.vs.filter((v) => v.x > t[2] + 1 && v.x <= within[2] + 2 && crosses(v)).reduce((m, v) => Math.min(m, v.x), Infinity);
  const L = Number.isFinite(left) ? left : Math.max(within[0], t[0] - 0.4 * (t[2] - t[0]));
  const R = Number.isFinite(right) ? right : Math.min(within[2], t[2] + 0.4 * (t[2] - t[0]));
  const spans = (l: HLine) => l.x0 <= L + 0.06 * (R - L) && l.x1 >= R - 0.06 * (R - L);
  const top = frame.hs.filter((l) => l.y < t[1] - th && l.y >= within[1] - 2 && spans(l)).reduce((m, l) => Math.max(m, l.y), -Infinity);
  const bottom = frame.hs.filter((l) => l.y > t[3] && l.y <= within[3] + 2 && spans(l) && l.y - t[3] > 0.3 * th).reduce((m, l) => Math.min(m, l.y), Infinity);
  const T = Number.isFinite(top) ? top : Math.max(within[1], cy - 1.2 * (R - L));
  // the title's own underline is often the nearest line below; the frame
  // proper sits a little further down — take it when it's close
  let B = Number.isFinite(bottom) ? bottom : Math.min(within[3], t[3] + 3 * th);
  const next = frame.hs.filter((l) => l.y > B + 1 && l.y <= Math.min(within[3] + 2, t[3] + 6 * th) && spans(l)).reduce((m, l) => Math.min(m, l.y), Infinity);
  if (Number.isFinite(next)) B = next;
  void cx;
  return [L, T, R, B];
}

/** Every wall / ceiling type detailed on the sheet (or in the boxed area),
 *  plus the cell holding the general partition notes when there is one. */
export function detailTypes(spans: Span[], segs: ArrayLike<number>, w: number, h: number, within: Rect = [0, 0, w, h]): { types: DetailType[]; notes: Rect | null } {
  const inside = (r: Rect) => { const x = (r[0] + r[2]) / 2, y = (r[1] + r[3]) / 2; return x >= within[0] && x <= within[2] && y >= within[1] && y <= within[3]; };
  const titles = typeTitles(spans).filter((t) => inside(t.rect));
  if (!titles.length) return { types: [], notes: null };
  const frame = frameLines(segs, w, h);
  const types = titles.map((t) => ({ tag: t.tag, kind: t.kind, title: t.title, titleRect: t.rect, rect: cellAround(t.rect, frame, w, h, within) }))
    .sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
  const nl = textLines(spans).find((l) => NOTES_RE.test(l.text) && inside([l.x0, l.y0, l.x1, l.y1]));
  // a notes heading sits at the top of its notes or as the cell's title —
  // either way the frame around it holds them
  const notes = nl ? cellAround([nl.x0, nl.y0, nl.x1, nl.y1], frame, w, h, within) : null;
  return { types, notes };
}
