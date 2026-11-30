// Vanguard — stud sizes as we buy them. Schedules often call metal studs by
// wood names ("2x4 metal studs") or in mm ("92mm"); we order 3-5/8". This turns
// any of those into a real steel stud depth, then onto the closest size that is
// in the company material library (when the library has studs in it).

const METAL = [[1.625, '1-5/8"'], [2.5, '2-1/2"'], [3.625, '3-5/8"'], [4, '4"'], [6, '6"'], [8, '8"'], [10, '10"']];
// nominal (wood) depth → steel stud depth
const NOMINAL = { 2: 1.625, 3: 2.5, 4: 3.625, 6: 6, 8: 8, 10: 10 };
// metric steel studs
const MM = [[41, 1.625], [64, 2.5], [92, 3.625], [102, 4], [152, 6], [203, 8], [254, 10]];

const labelFor = (d) => (METAL.find(([v]) => Math.abs(v - d) < 0.01) || [d, `${d}"`])[1];

let stock = [];   // stud depths (in) in the company material library
/** Tell the converter which stud depths the material library carries. */
export function setStockStuds(materials) {
  const ds = new Set();
  for (const m of materials || []) {
    const text = `${m?.product || ""} ${m?.name || ""}`;
    if (!/stud/i.test(text) || /track|channel|furring|wood/i.test(m?.product || "") || /structural/i.test(text)) continue;   // partitions snap to drywall studs
    const d = studDepthIn(String(m?.size || "")) || studDepthIn(text);
    if (d) ds.add(d);
  }
  stock = [...ds].sort((a, b) => a - b);
  return stock;
}

/** Depth in inches from "2x4", 2" x 4", "92mm", "3 5/8", "3-5/8"", "3.625", "6"" — or null. */
export function studDepthIn(text) {
  const t = String(text || "").replace(/[″”]/g, '"').replace(/⅝/g, "-5/8").replace(/½/g, "-1/2");
  let m = t.match(/\b2\s*"?\s*[x×]\s*(\d{1,2})\s*"?/i);
  if (m && NOMINAL[+m[1]]) return NOMINAL[+m[1]];
  m = t.match(/\b(\d{2,3})\s*mm\b/i);
  if (m) { const mm = +m[1]; const hit = MM.find(([v]) => Math.abs(v - mm) <= 3); return hit ? hit[1] : null; }
  m = t.match(/\b(\d{1,2})\s*[- ]\s*(\d)\/(\d)\s*"?/);
  if (m) return +m[1] + +m[2] / +m[3];
  m = t.match(/\b(\d{1,2}(?:\.\d+)?)\s*(?:"|in\b|inch)/i);
  if (m) { const d = +m[1]; return d >= 1.5 && d <= 12 ? d : null; }
  return null;
}

/** The stud size we'd order for any way a schedule writes it ("2x4" → 3-5/8"),
 *  snapped to a size in the material library when it has studs. "" if unreadable. */
export function metalStudSize(text, stockDepths = stock) {
  const d = studDepthIn(text);
  if (!d) return "";
  let best = d;
  if (stockDepths.length && !stockDepths.some((s) => Math.abs(s - d) < 0.01)) {
    // nearest stocked size; on a tie the deeper one (never under-frame a wall)
    best = stockDepths.reduce((a, s) => (Math.abs(s - d) < Math.abs(a - d) - 1e-6 || (Math.abs(Math.abs(s - d) - Math.abs(a - d)) < 1e-6 && s > a) ? s : a), stockDepths[0]);
  } else {
    const near = METAL.find(([v]) => Math.abs(v - d) < 0.13);
    if (near) best = near[0];
  }
  return labelFor(best);
}

/** Rewrite wood-style or metric stud sizes in a line of text ("2" x 4" metal studs" →
 *  "3-5/8" metal studs"). Wood framing is left alone. */
export function fixStudText(text, stockDepths = stock) {
  const s = String(text || "");
  if (!s || /\bwood\b|\blumber\b|\bSPF\b/i.test(s)) return s;
  return s.replace(/\b2\s*"?\s*[x×]\s*(\d{1,2})(?:\s*")?(?=[^,;.()]*\b(?:metal|steel|stud|studs|ms|lgs|framing)\b)/gi, (all, n) => {
    if (!NOMINAL[+n]) return all;
    return metalStudSize(`2x${n}`, stockDepths) || all;
  }).replace(/\b(\d{2,3})\s*mm(?=\s*(?:metal|steel)?\s*(?:stud|studs|track)\b)/gi, (all) => metalStudSize(all, stockDepths) || all);
}

/** A framing material's name with its size fixed ("Stud 2" x 4" 25ga" → "Stud 3-5/8" 25ga"). */
export function fixStudName(name, stockDepths = stock) {
  const s = String(name || "");
  if (!/^(Stud|Track|Deflection track|C-H stud|J-track|Steel stud|Steel track)\b/i.test(s)) return s;
  return s.replace(/\b2\s*"?\s*[x×]\s*(\d{1,2})(?:\s*")?|\b\d{2,3}\s*mm\b/i, (all) => metalStudSize(all, stockDepths) || all);
}

/** One assembly with every wood-style / metric stud size fixed. Same object when nothing changed. */
export function fixAssemblyStuds(c, stockDepths = stock) {
  if (!c) return c;
  let changed = false;
  const desc = c.spec?.description;
  const nd = desc ? fixStudText(desc, stockDepths) : desc;
  if (nd !== desc) changed = true;
  const mats = (c.materials || []).map((m) => { const n = fixStudName(m.name, stockDepths); if (n === m.name) return m; changed = true; return { ...m, name: n, lib_id: undefined }; });
  return changed ? { ...c, spec: { ...(c.spec || {}), description: nd }, materials: mats } : c;
}
