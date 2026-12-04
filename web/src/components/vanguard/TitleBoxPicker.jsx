// Vanguard — "Outline the title block": the estimator boxes where this drawing
// set prints the sheet number (and, optionally, the title) on one sheet; every
// sheet is then read in that same spot when pages are named.
import React, { useEffect, useRef, useState } from "react";

const clamp = (v) => Math.max(0, Math.min(1, v));
const norm = (b) => [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
const STEPS = [
  { id: "number", label: "Sheet number", hint: "Drag a box around the sheet number (e.g. A2.01) in the title block.", color: "#1f5cff" },
  { id: "title", label: "Sheet title", hint: "Now drag a box around the sheet title (e.g. Second Floor Plan). Optional — skip if the number is enough.", color: "#c2410c" },
];

/** props: sheets [{ key, label }], initial { number, title, sample }, renderPage(key, maxW) → { url, w, h },
 *  readBox(key, box) → text (or "" on a scan), onSave(box, { rename }), onClose */
export default function TitleBoxPicker({ sheets, initial, renderPage, readBox, onSave, onClose }) {
  const [sample, setSample] = useState(initial?.sample && sheets.some((s) => s.key === initial.sample) ? initial.sample : sheets[0]?.key);
  const [img, setImg] = useState(null);
  const [boxes, setBoxes] = useState({ number: initial?.number || null, title: initial?.title || null });
  const [step, setStep] = useState(initial?.number ? 2 : 0);   // 0 number, 1 title, 2 done
  const [drag, setDrag] = useState(null);
  const [reads, setReads] = useState({});
  const [zoom, setZoom] = useState(false);   // zoomed to the bottom-right quarter, where most title blocks sit
  const wrapRef = useRef(null);

  useEffect(() => {
    let live = true;
    setImg(null);
    renderPage(sample, 1600).then((r) => { if (live) setImg(r); }, () => { if (live) setImg({ error: true }); });
    return () => { live = false; };
  }, [sample]);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let live = true;
    (async () => {
      const out = {};
      for (const k of ["number", "title"]) if (boxes[k]) { try { out[k] = await readBox(sample, boxes[k]); } catch { out[k] = ""; } }
      if (live) setReads(out);
    })();
    return () => { live = false; };
  }, [boxes, sample]);   // eslint-disable-line react-hooks/exhaustive-deps

  // view window (0–1 of the page) — whole page, or the bottom-right quarter zoomed
  const view = zoom ? [0.5, 0.5, 1, 1] : [0, 0, 1, 1];
  const toPage = (e) => {
    const r = wrapRef.current.getBoundingClientRect();
    const fx = clamp((e.clientX - r.left) / r.width), fy = clamp((e.clientY - r.top) / r.height);
    return [view[0] + fx * (view[2] - view[0]), view[1] + fy * (view[3] - view[1])];
  };
  const toView = (b) => {
    const vw = view[2] - view[0], vh = view[3] - view[1];
    return { left: `${((b[0] - view[0]) / vw) * 100}%`, top: `${((b[1] - view[1]) / vh) * 100}%`, width: `${((b[2] - b[0]) / vw) * 100}%`, height: `${((b[3] - b[1]) / vh) * 100}%` };
  };
  const cur = STEPS[Math.min(step, 1)];

  const down = (e) => {
    if (step > 1) return;
    e.preventDefault();
    const p = toPage(e);
    setDrag([p[0], p[1], p[0], p[1]]);
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e) => { if (drag) { const p = toPage(e); setDrag([drag[0], drag[1], p[0], p[1]]); } };
  const up = () => {
    if (!drag) return;
    const b = norm(drag);
    setDrag(null);
    if (b[2] - b[0] < 0.004 || b[3] - b[1] < 0.003) return;
    setBoxes((x) => ({ ...x, [cur.id]: b }));
    setStep((s) => s + 1);
  };

  const save = (rename) => onSave({ number: boxes.number, title: boxes.title, sample }, { rename });

  return (
    <div role="dialog" aria-label="Outline the title block" style={{ position: "fixed", inset: 0, zIndex: 1300, background: "rgba(15,20,30,.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ width: "min(1200px, 100%)", maxHeight: "100%", display: "flex", flexDirection: "column", background: "var(--paper-bright)", color: "var(--ink)", border: "1px solid var(--ink-faint)", boxShadow: "0 18px 50px rgba(0,0,0,.25)", fontFamily: "var(--f-body)", fontSize: 13 }}>
        <div style={{ display: "flex", gap: 14, alignItems: "flex-start", padding: "14px 18px 8px" }}>
          <div style={{ flex: 1 }}>
            <h2 style={{ margin: "0 0 3px", fontSize: 18 }}>Show where the sheet number and title are</h2>
            <p style={{ margin: 0, color: "var(--ink-muted)" }}>Outline them once on any drawing — every sheet in the set is read in the same spot.</p>
          </div>
          <label style={{ fontSize: 12, color: "var(--ink-muted)" }}>Drawing&nbsp;
            <select value={sample} onChange={(e) => setSample(e.target.value)} style={{ maxWidth: 260, font: "inherit", padding: "4px 6px" }}>
              {sheets.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </label>
          <button type="button" onClick={onClose} aria-label="Close" style={{ border: "none", background: "transparent", fontSize: 24, lineHeight: 1, cursor: "pointer", color: "var(--ink)" }}>×</button>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", padding: "4px 18px 10px", borderBottom: "1px solid var(--ink-faint)", flexWrap: "wrap" }}>
          {STEPS.map((s, i) => (
            <button key={s.id} type="button" onClick={() => setStep(i)}
              style={{ display: "flex", alignItems: "center", gap: 6, padding: "5px 10px", border: `1.5px solid ${step === i ? s.color : "var(--ink-faint)"}`, background: step === i ? `${s.color}12` : "transparent", cursor: "pointer", font: "inherit", fontWeight: 600, color: "var(--ink)" }}>
              <span style={{ width: 10, height: 10, background: boxes[s.id] ? s.color : "transparent", border: `2px solid ${s.color}` }} />
              {i + 1}. {s.label}{boxes[s.id] ? " ✓" : ""}
            </button>
          ))}
          <span style={{ color: "var(--ink-muted)", flex: 1 }}>{step <= 1 ? cur.hint : "Both spots set — check what it reads below, then rename."}</span>
          <button type="button" onClick={() => setZoom((z) => !z)} style={{ padding: "5px 10px", border: "1px solid var(--ink-faint)", background: zoom ? "var(--cobalt)" : "transparent", color: zoom ? "#fff" : "var(--ink)", cursor: "pointer", font: "inherit" }}>{zoom ? "Whole sheet" : "Zoom to title block corner"}</button>
        </div>
        <div style={{ flex: 1, overflow: "auto", padding: 14, background: "var(--paper-shadow, #eef0f3)", display: "flex", justifyContent: "center" }}>
          {!img ? <p style={{ color: "var(--ink-muted)" }}>Loading the drawing…</p>
            : img.error ? <p style={{ color: "var(--c-danger)" }}>Couldn't show this drawing — pick another.</p>
            : (
              <div ref={wrapRef} onPointerDown={down} onPointerMove={move} onPointerUp={up}
                style={{ position: "relative", cursor: step <= 1 ? "crosshair" : "default", width: "100%", maxWidth: zoom ? 1100 : Math.min(1100, 760 * (img.w / img.h)), aspectRatio: `${img.w * (view[2] - view[0])} / ${img.h * (view[3] - view[1])}`, overflow: "hidden", background: "#fff", boxShadow: "0 2px 10px rgba(0,0,0,.12)", userSelect: "none", touchAction: "none" }}>
                <img src={img.url} alt="" draggable={false} style={{ position: "absolute", left: `${-view[0] / (view[2] - view[0]) * 100}%`, top: `${-view[1] / (view[3] - view[1]) * 100}%`, width: `${100 / (view[2] - view[0])}%`, height: `${100 / (view[3] - view[1])}%`, pointerEvents: "none" }} />
                {STEPS.map((s) => boxes[s.id] && <div key={s.id} style={{ position: "absolute", ...toView(boxes[s.id]), border: `2px solid ${s.color}`, background: `${s.color}18`, pointerEvents: "none" }}><span style={{ position: "absolute", left: 0, top: -18, fontSize: 11, fontWeight: 700, color: "#fff", background: s.color, padding: "1px 5px", whiteSpace: "nowrap" }}>{s.label}</span></div>)}
                {drag && <div style={{ position: "absolute", ...toView(norm(drag)), border: `2px dashed ${cur.color}`, background: `${cur.color}14`, pointerEvents: "none" }} />}
              </div>
            )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 18px", borderTop: "1px solid var(--ink-faint)", flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            {boxes.number || boxes.title ? (
              <span>Reads on this drawing: <b>{reads.number || (boxes.number ? "—" : "")}</b>{boxes.title ? <> · <b>{reads.title || "—"}</b></> : null}
                {(boxes.number && !reads.number) || (boxes.title && !reads.title) ? <span style={{ color: "var(--ink-muted)" }}> (couldn't read text here — the text reader or AI will try the image when renaming)</span> : null}</span>
            ) : <span style={{ color: "var(--ink-muted)" }}>Nothing outlined yet.</span>}
          </div>
          {(boxes.number || boxes.title) && <button type="button" onClick={() => { setBoxes({ number: null, title: null }); setStep(0); }} style={{ padding: "7px 12px", border: "1px solid var(--ink-faint)", background: "transparent", cursor: "pointer", font: "inherit" }}>Start over</button>}
          {step === 1 && <button type="button" onClick={() => setStep(2)} style={{ padding: "7px 12px", border: "1px solid var(--ink-faint)", background: "transparent", cursor: "pointer", font: "inherit" }}>Skip the title</button>}
          <button type="button" disabled={!boxes.number && !boxes.title} onClick={() => save(false)} style={{ padding: "7px 12px", border: "1px solid var(--ink-faint)", background: "transparent", cursor: "pointer", font: "inherit", fontWeight: 600 }}>Save</button>
          <button type="button" disabled={!boxes.number && !boxes.title} onClick={() => save(true)} style={{ padding: "7px 14px", border: "1px solid var(--cobalt)", background: "var(--cobalt)", color: "#fff", cursor: "pointer", font: "inherit", fontWeight: 700, opacity: !boxes.number && !boxes.title ? 0.5 : 1 }}>Save &amp; rename all sheets</button>
        </div>
      </div>
    </div>
  );
}
