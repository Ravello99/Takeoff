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
  const inside = tokens.filter((t) => {
    if (!t.str || !t.str.trim()) return false;
    const cx = (t.x + (t.w || 0) / 2) / width, cy = (t.y - t.h / 2) / height;
    return cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1;
  });
  // rows: tokens whose middles are within half a letter height of each other
  inside.sort((a, b) => (a.y - a.h / 2) - (b.y - b.h / 2) || a.x - b.x);
  const rows: Tok[][] = [];
  for (const t of inside) {
    const row = rows[rows.length - 1];
    if (row && Math.abs((row[0].y - row[0].h / 2) - (t.y - t.h / 2)) < Math.max(row[0].h, t.h) * 0.5) row.push(t);
    else rows.push([t]);
  }
  const out = rows.map((r) => r.sort((a, b) => a.x - b.x).map((t) => t.str.trim()).join(" ").replace(/\s+/g, " ")).filter(Boolean).join(" / ");
  return out.length > budget ? out.slice(0, budget) : out;
}

/** A sheet number out of the text in the number box ("SHEET NO. A2.01" → "A2.01"). */
export function sheetNumberFrom(text: string): string {
  const s = String(text || "").toUpperCase().replace(/SHEET\s*(NO\.?|NUMBER|#)?\s*:?/g, " ");
  const m = s.match(/\b([A-Z]{1,3}[-.\s]?\d{1,3}(?:[.-]\d{1,3})?[A-Z]?)\b/);
  return m ? m[1].replace(/\s+/, "") : "";
}
