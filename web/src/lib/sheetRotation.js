// Vanguard — sheet rotation. A sheet turned in 90° steps is turned where pdf.js
// makes its viewport, so everything that reads the page through a viewport —
// painting, linework for snapping and Find walls, text, AI crops, OCR,
// thumbnails — sees the turned page with no change of its own. Takeoffs and
// notes on that sheet are turned with it (rotateNorm on their 0–1 coordinates).
//
// The rotation map lives in the project (sheet_info[key].rotation); the canvas
// hands it here with setRotations, and every pdf.js document opened through the
// doc cache asks rotationFor(file, page) each time a viewport is made.

const rot = new Map();   // sheet key → 90 | 180 | 270

const norm = (d) => ((Math.round(Number(d) / 90) * 90) % 360 + 360) % 360;
const keyOf = (file, page) => (page > 1 ? `${file}#${page}` : file);

/** Replace the rotation map ({ sheetKey: degrees }). */
export function setRotations(map) {
  rot.clear();
  for (const [k, v] of Object.entries(map || {})) { const d = norm(v); if (d) rot.set(k, d); }
}
export const rotationOf = (key) => rot.get(key) || 0;
export const rotationFor = (file, page) => rot.get(keyOf(file, page)) || (page === 1 ? rot.get(`${file}#1`) || 0 : 0);

/** A pdf.js page whose viewports carry the sheet's extra rotation (idempotent). */
export function rotatePage(page, file, n) {
  if (!page || page.__vgRot) return page;
  const base = page.getViewport.bind(page);
  page.getViewport = (o = {}) => {
    const extra = rotationFor(file, n);
    return base(extra ? { ...o, rotation: norm((o.rotation ?? page.rotate ?? 0) + extra) } : o);
  };
  page.__vgRot = true;
  return page;
}

/** Wrap a pdf.js loading task so every page it hands out is rotation-aware. */
export function rotatingTask(task, file) {
  if (!file || !task?.promise) return task;
  // registered first, so it runs before any other consumer of task.promise
  task.promise.then((doc) => {
    if (!doc || doc.__vgRot) return;
    const getPage = doc.getPage.bind(doc);
    doc.getPage = async (n) => rotatePage(await getPage(n), file, n);
    doc.__vgRot = true;
  }, () => {});
  return task;
}

/** A 0–1 point on a sheet after the sheet turns by `delta` degrees clockwise. */
export function rotateNorm(p, delta) {
  if (!Array.isArray(p)) return p;
  const [x, y] = p;
  switch (norm(delta)) {
    case 90: return [1 - y, x];
    case 180: return [1 - x, 1 - y];
    case 270: return [y, 1 - x];
    default: return [x, y];
  }
}

/** Turn a markup's anchor points (rect corners, at, target, from, to, pts). */
export function rotateMarkup(m, delta) {
  const out = { ...m };
  if (Array.isArray(m.rect)) {
    const r = m.rect.map((q) => rotateNorm(q, delta));
    // keep the rect as [top-left, bottom-right]
    out.rect = r.length === 2 && Array.isArray(r[0]) && Array.isArray(r[1])
      ? [[Math.min(r[0][0], r[1][0]), Math.min(r[0][1], r[1][1])], [Math.max(r[0][0], r[1][0]), Math.max(r[0][1], r[1][1])]]
      : r;
  }
  for (const k of ["at", "target", "from", "to"]) if (Array.isArray(m[k])) out[k] = rotateNorm(m[k], delta);
  if (Array.isArray(m.pts)) out.pts = m.pts.map((q) => rotateNorm(q, delta));
  return out;
}
