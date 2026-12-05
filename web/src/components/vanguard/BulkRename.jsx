// Vanguard: rename sheets one by one (the fallback when the automatic page
// names miss): every sheet in turn, zoomed into its title corner, with the
// number and title to type or fix. Enter saves and moves on.
import { useEffect, useRef, useState } from "react";

const VIEWS = [
  ["corner", "Title corner"],
  ["strip", "Right edge"],
  ["bottom", "Bottom edge"],
  ["sheet", "Whole sheet"],
];

export default function BulkRename({ keys, info, spots, renderCrop, readSpots, onSave, onClose }) {
  const [i, setI] = useState(0);
  const [view, setView] = useState(() => { try { return localStorage.getItem("vt_bulk_view") || "corner"; } catch { return "corner"; } });
  const [num, setNum] = useState("");
  const [title, setTitle] = useState("");
  const [img, setImg] = useState(null);
  const [read, setRead] = useState(null);
  const [done, setDone] = useState(0);
  const numRef = useRef(null);
  const key = keys[i];

  // the part of the sheet shown: around the outlined spots when there are
  // any, else the usual title-block places
  const rectFor = (v) => {
    if (v === "corner" && (spots.number || spots.title)) {
      const bs = [spots.number, spots.title].filter(Boolean);
      const x0 = Math.min(...bs.map((b) => Math.min(b[0], b[2]))), y0 = Math.min(...bs.map((b) => Math.min(b[1], b[3])));
      const x1 = Math.max(...bs.map((b) => Math.max(b[0], b[2]))), y1 = Math.max(...bs.map((b) => Math.max(b[1], b[3])));
      const p = 0.05;
      return [Math.max(0, x0 - p), Math.max(0, y0 - p), Math.min(1, x1 + p), Math.min(1, y1 + p)];
    }
    if (v === "corner") return [0.64, 0.66, 1, 1];
    if (v === "strip") return [0.78, 0, 1, 1];
    if (v === "bottom") return [0, 0.8, 1, 1];
    return [0, 0, 1, 1];
  };

  useEffect(() => {
    if (!key) return;
    let live = true;
    const cur = info(key) || {};
    setNum(cur.number || ""); setTitle(cur.title || ""); setImg(null); setRead(null);
    renderCrop({ key, rect: rectFor(view) }, view === "sheet" ? 1600 : 1400).then((u) => { if (live) setImg(u); }, () => { if (live) setImg("error"); });
    // what the outlined spots read: offered when the sheet has no name yet
    if (readSpots && (spots.number || spots.title)) readSpots(key).then((r) => {
      if (!live || !r) return;
      setRead(r);
      if (!cur.number && r.number) setNum(r.number);
      if (!cur.title && r.title) setTitle(r.title);
    }, () => {});
    // the next sheet's picture, ready when you get there
    if (keys[i + 1]) renderCrop({ key: keys[i + 1], rect: rectFor(view) }, view === "sheet" ? 1600 : 1400).catch(() => {});
    setTimeout(() => numRef.current?.select(), 30);
    return () => { live = false; };
  }, [key, view]);   // eslint-disable-line react-hooks/exhaustive-deps

  const go = (d) => setI((x) => Math.max(0, Math.min(keys.length - 1, x + d)));
  const saveNext = () => {
    const cur = info(key) || {};
    if (num.trim() !== (cur.number || "") || title.trim() !== (cur.title || "")) { onSave(key, { number: num.trim(), title: title.trim() }); setDone((n) => n + 1); }
    if (i < keys.length - 1) go(1); else onClose(done + 1);
  };
  const pickView = (v) => { setView(v); try { localStorage.setItem("vt_bulk_view", v); } catch { /* fine */ } };

  return (
    <div className="br-root" role="dialog" aria-label="Rename sheets one by one"
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.preventDefault(); onClose(done); }
        else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); saveNext(); }
        else if (e.key === "Enter" && e.shiftKey) { e.preventDefault(); go(-1); }
        else if (e.key === "PageDown") { e.preventDefault(); go(1); }
        else if (e.key === "PageUp") { e.preventDefault(); go(-1); }
      }}>
      <header className="br-head">
        <div>
          <h2>Rename sheets one by one</h2>
          <p>Sheet {i + 1} of {keys.length} · {done} renamed · <b>Enter</b> saves and goes to the next · <b>Shift+Enter</b> goes back · <b>Esc</b> finishes</p>
        </div>
        <div className="br-views" role="group" aria-label="What to show">
          {VIEWS.map(([v, l]) => <button key={v} className={view === v ? "is-on" : ""} onClick={() => pickView(v)}>{l}</button>)}
        </div>
        <button className="br-x" onClick={() => onClose(done)} aria-label="Close">×</button>
      </header>
      <div className="br-pic">
        {img === "error" ? <p>Couldn't draw this sheet.</p> : img ? <img src={img} alt="The sheet's title area" /> : <p>Drawing the sheet…</p>}
      </div>
      <footer className="br-form">
        <label>Sheet number<input ref={numRef} value={num} onChange={(e) => setNum(e.target.value)} placeholder="e.g. A2.01" autoFocus /></label>
        <label className="br-title">Sheet title<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Ground Floor Plan" /></label>
        <div className="br-nav">
          <button onClick={() => go(-1)} disabled={i === 0}>← Back</button>
          <button onClick={() => go(1)} disabled={i === keys.length - 1} title="Skip this sheet (keeps its name)">Skip</button>
          <button className="br-primary" onClick={saveNext}>{i < keys.length - 1 ? "Save & next →" : "Save & finish"}</button>
        </div>
        {read && (read.number || read.title) && (read.number !== num || read.title !== title) && (
          <button className="br-hint" onClick={() => { if (read.number) setNum(read.number); if (read.title) setTitle(read.title); }}>
            Use what the outlined spots read: {[read.number, read.title].filter(Boolean).join(" — ")}
          </button>
        )}
      </footer>
    </div>
  );
}
