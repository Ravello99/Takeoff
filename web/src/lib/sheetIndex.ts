// The AI sheet index — what to send the AI about each sheet so it can name and
// classify it, and how a classified sheet is shown. Pure module.
import type { Tok } from "./scheduleFinder.ts";

/** Title-block and headline text of a page: the right and bottom strips (where
 *  title blocks live) plus the largest lettering anywhere (drawing titles). */
export function titleBlockText(tokens: Tok[], width: number, height: number, budget = 900): string {
  const flat = tokens.filter((t) => t.str && t.str.trim());
  const inBlock = flat.filter((t) => t.x > width * 0.72 || t.y > height * 0.86);
  const big = [...flat].sort((a, b) => b.h - a.h).slice(0, 12);
  const seen = new Set<string>();
  const out: string[] = [];
  let n = 0;
  // biggest first (titles), then the title block, top to bottom
  for (const t of [...big, ...inBlock.sort((a, b) => a.y - b.y || a.x - b.x)]) {
    const s = t.str.trim().replace(/\s+/g, " ");
    if (s.length < 2 || seen.has(s)) continue;
    seen.add(s);
    if (n + s.length + 1 > budget) break;
    out.push(s); n += s.length + 1;
  }
  return out.join(" | ");
}

export interface SheetInfo { number?: string; title?: string; kind?: string; interior_partitions?: boolean; exterior?: boolean; ceilings?: boolean; why?: string; renamed?: boolean }

/** "A2.0 Proposed Floor Plan" — the sheet's display name from the index, or null. */
export function sheetDisplayName(info: SheetInfo | undefined | null): string | null {
  if (!info) return null;
  const num = (info.number || "").trim(), title = (info.title || "").trim();
  if (!num && !title) return null;
  return num && title ? `${num} ${title}` : num || title;
}

/** Does this sheet matter to an interior/exterior partitions contractor? */
export function isOurSheet(info: SheetInfo | undefined | null): boolean {
  return !!info && !!(info.interior_partitions || info.exterior || info.kind === "wall_types");
}

export const KIND_LABELS: Record<string, string> = {
  floor_plan: "Floor plan", reflected_ceiling_plan: "Ceiling plan", wall_types: "Wall types", demolition_plan: "Demolition",
  details: "Details", sections: "Sections", elevations: "Elevations", door_schedule: "Door schedule", finish_plan: "Finishes",
  roof_plan: "Roof", cover: "Cover", site: "Site", structural: "Structural", mechanical: "Mechanical", electrical: "Electrical",
  plumbing: "Plumbing", fire_protection: "Fire protection", specifications: "Specs", other: "Other",
};

// ── estimator-outlined title block (project.title_box) ──
// The estimator boxes where the sheet number (and, optionally, the title) sit
// on one drawing; every sheet is then read in the same spot. Boxes are 0–1 of
// the page as shown (after any rotation in the app): [x0, y0, x1, y1].
export type NormBox = [number, number, number, number];
export interface TitleBox { number?: NormBox | null; title?: NormBox | null; sample?: string }

/** The text inside a 0–1 box of a page, in reading order (rows top to bottom). */
export function boxText(tokens: Tok[], width: number, height: number, box: NormBox | null | undefined, budget = 300): string {
  if (!box || !width || !height) return "";
  const pad = 0.004;
  const [x0, y0, x1, y1] = [Math.min(box[0], box[2]) - pad, Math.min(box[1], box[3]) - pad, Math.max(box[0], box[2]) + pad, Math.max(box[1], box[3]) + pad];
  // each run's true middle, along its own direction: sideways lettering (a
  // title written up the title block) runs vertically from its baseline
  // start, so x + w/2 would put it far outside the spot it really sits in
  type Placed = { t: Tok; cx: number; cy: number; along: number; up: number; h: number; ang: number };
  const placed: Placed[] = [];
  for (const t of tokens) {
    if (!t.str || !t.str.trim()) continue;
    const ang = ((((t as Tok & { ang?: number }).ang ?? 0) % 360) + 360) % 360;
    const rad = (ang * Math.PI) / 180, dx = Math.cos(rad), dy = Math.sin(rad);
    const len = t.w && t.w > 0 ? t.w : t.str.length * 0.6 * t.h;
    const cx = t.x + (dx * len) / 2 + (dy * t.h) / 2, cy = t.y + (dy * len) / 2 - (dx * t.h) / 2;
    if (cx / width < x0 || cx / width > x1 || cy / height < y0 || cy / height > y1) continue;
    // "up" = toward the glyph tops; the first line of text is furthest up
    placed.push({ t, cx, cy, along: cx * dx + cy * dy, up: cx * dy - cy * dx, h: t.h, ang });
  }
  if (!placed.length) return "";
  // read in the box's main direction (runs at other angles are a stamp or a
  // note crossing the box: left out when they're the minority)
  const bucket = (a: number) => Math.round(a / 90) % 4;
  const counts = [0, 0, 0, 0];
  for (const p of placed) counts[bucket(p.ang)] += p.t.str.length;
  const main = counts.indexOf(Math.max(...counts));
  const inside = placed.filter((p) => bucket(p.ang) === main);
  inside.sort((a, b) => b.up - a.up || a.along - b.along);
  const rows: Placed[][] = [];
  for (const p of inside) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0].up - p.up) < Math.max(row[0].h, p.h) * 0.5) row.push(p);
    else rows.push([p]);
  }
  const out = rows.map((r) => r.sort((a, b) => a.along - b.along).map((p) => p.t.str.trim()).join(" ").replace(/\s+/g, " ")).filter(Boolean).join(" / ");
  return out.length > budget ? out.slice(0, budget) : out;
}

// Title blocks print field labels ("DRAWING:", "SHEET NO.", "TITLE:") beside
// the values; an outlined box usually takes the label in too.
const LABEL = String.raw`(?:DRAWING|DWG|SHEET|PAGE)\s*(?:NO\.?|NUMBER|NUM|#|TITLE|NAME)?|TITLE|PROJECT(?:\s*(?:NO\.?|NUMBER|NAME))?|SCALE|DATE|DRAWN\s*BY|CHECKED\s*BY|REVISION|REV\.?|JOB\s*(?:NO\.?|NUMBER)`;
const LABEL_ROW = new RegExp(`^\\s*(?:${LABEL})\\s*[:.]?\\s*$`, "i");
const LABEL_COLON = new RegExp(`\\b(?:${LABEL})\\s*:`, "gi");
const LABEL_NO = /\b(?:DRAWING|DWG|SHEET|PAGE)\s*(?:NO\.?|NUMBER|NUM|#)(?=\s|$)/gi;

/** Box text (rows joined by " / ") without the field labels, rows run
 * together, and stray single letters dropped: "Drawing: / Ground Floor / Plan"
 * → "Ground Floor Plan". "" when nothing but labels was read. */
export function cleanBoxText(text: string): string {
  const rows = String(text || "").split(/\s+\/\s+/)
    .filter((r) => !LABEL_ROW.test(r))
    .map((r) => r.replace(LABEL_COLON, " ").replace(LABEL_NO, " ").replace(/\s+/g, " ").trim())
    .filter((r) => (r.match(/[A-Za-z0-9]/g) || []).length >= 2);
  return rows.join(" ").replace(/\s+/g, " ").trim();
}

/** A sheet number out of the text in the number box ("SHEET NO. A2.01" → "A2.01"). */
export function sheetNumberFrom(text: string): string {
  const s = cleanBoxText(String(text || "").toUpperCase()).toUpperCase() || "";
  const m = s.match(/\b([A-Z]{1,3}[-.\s]?\d{1,3}(?:[.-]\d{1,3})?[A-Z]?)\b/);
  return m ? m[1].replace(/\s+/, "") : "";
}

// ── naming without the AI ──
// With the AI off, a sheet read from the outlined boxes is sorted by the words
// in its title and the discipline letter of its number. Rough, but it puts
// floor plans, ceilings and wall types where the rest of the app expects them.
const KIND_WORDS: [RegExp, string][] = [
  [/REFLECTED|\bRCP\b|CEILING\s+PLAN/, "reflected_ceiling_plan"],
  [/DEMO(LITION)?\b/, "demolition_plan"],
  [/(WALL|PARTITION|ASSEMBL(Y|IES))\s+(TYPES?|SCHEDULES?|LEGEND)/, "wall_types"],
  [/DOOR\s+(SCHEDULE|TYPES?)/, "door_schedule"],
  [/FINISH/, "finish_plan"],
  [/ROOF\s+PLAN/, "roof_plan"],
  [/SITE\s+PLAN|\bSITE\b/, "site"],
  [/ELEVATION/, "elevations"],
  [/SECTION/, "sections"],
  [/DETAIL/, "details"],
  [/SPECIFICATION/, "specifications"],
  [/COVER|TITLE\s+SHEET|DRAWING\s+(LIST|INDEX)/, "cover"],
  [/(FLOOR|LEVEL|UNIT|PARKING|GROUND|MEZZANINE|BASEMENT|P\d)\b.*PLAN|PLAN\b.*(LEVEL|FLOOR)|FLOOR\s+PLAN/, "floor_plan"],
];
const DISCIPLINE: Record<string, string> = { S: "structural", M: "mechanical", E: "electrical", P: "plumbing", F: "fire_protection", C: "site", L: "site" };

/** A best guess at a sheet's index entry from its number and title alone. */
export function guessSheetInfo(number: string, title: string): SheetInfo {
  const t = String(title || "").toUpperCase(), n = String(number || "").toUpperCase().trim();
  const letter = (n.match(/^([A-Z]{1,2})/) || [])[1] || "";
  let kind = KIND_WORDS.find(([re]) => re.test(t))?.[1] || "other";
  const disc = DISCIPLINE[letter[0]] || "";
  if (disc && !["cover", "specifications"].includes(kind)) kind = disc;
  const ours = !disc;
  return {
    number: n, title: titleCase(title), kind,
    interior_partitions: ours && ["floor_plan", "wall_types", "demolition_plan"].includes(kind),
    exterior: ours && ["sections", "elevations", "details"].includes(kind),
    ceilings: ours && kind === "reflected_ceiling_plan",
    why: "read from the outlined boxes (no AI)",
  } as SheetInfo;
}
function titleCase(s: string): string {
  return String(s || "").replace(/\s+/g, " ").trim().toLowerCase()
    .replace(/\b([a-z])/g, (c) => c.toUpperCase())
    .replace(/\b(Rcp|Id|Hvac|Mep|Ul|Stc)\b/g, (w) => w.toUpperCase())
    .replace(/\b(And|Of|The|To|At|In|On|For)\b/g, (w, _a, i) => (i ? w.toLowerCase() : w));
}

// ── one outline, sheets of other sizes ──
// The boxes are 0–1 of the sheet they were drawn on. A sheet of another size
// (or margins) puts its title block elsewhere in those terms; title blocks sit
// a fixed distance from the right and bottom edges, so the other guesses keep
// that distance — in points, or scaled when the whole sheet was plotted
// smaller or larger. The first guess whose number box reads a sheet number wins.
export interface PageSize { w: number; h: number }
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
export function boxCandidates(box: NormBox, sample: PageSize | null | undefined, page: PageSize): NormBox[] {
  const out: NormBox[] = [box];
  if (!sample || !sample.w || !sample.h || !page.w || !page.h) return out;
  if (Math.abs(sample.w - page.w) < 2 && Math.abs(sample.h - page.h) < 2) return out;
  const fromEdge = (k: number): NormBox => {
    const fx = (v: number) => clamp01(1 - (1 - v) * sample.w * k / page.w);
    const fy = (v: number) => clamp01(1 - (1 - v) * sample.h * k / page.h);
    return [fx(box[0]), fy(box[1]), fx(box[2]), fy(box[3])];
  };
  out.push(fromEdge(1));
  const k = Math.min(page.w / sample.w, page.h / sample.h);
  if (Math.abs(k - 1) > 0.02) out.push(fromEdge(k));
  return out.filter((b, i) => out.findIndex((o) => o.every((v, j) => Math.abs(v - b[j]) < 0.003)) === i);
}

const SHEET_NO = /^[A-Z]{1,3}[-.]?\d{1,3}(?:[.-]\d{1,3})?[A-Z]?$/;
/** The sheet number as the title block prints it: the largest lettering in
 * the sheet's bottom-right corner that looks like one ("A002"). */
export function cornerSheetNumber(tokens: Tok[], width: number, height: number): string {
  let best: Tok | null = null;
  for (const t of tokens) {
    const s = String(t.str || "").trim().toUpperCase().replace(/\s+/g, "");
    if (!SHEET_NO.test(s) || !/\d/.test(s)) continue;
    const cx = (t.x + (t.w || 0) / 2) / width, cy = (t.y - t.h / 2) / height;
    if (cx < 0.6 || cy < 0.6) continue;
    if (!best || t.h > best.h) best = t;
  }
  return best ? String(best.str).trim().toUpperCase().replace(/\s+/g, "") : "";
}
