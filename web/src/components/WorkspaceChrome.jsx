import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../brand/icons.jsx";
import { keyText } from "../lib/keys.ts";
import "./workspaceChrome.css";

// Workspace chrome. All actions are supplied by the existing canvas;
// this component owns only navigation, search and disclosure state.
const AI_TIP = {
  ready: "AI is awake and ready",
  starting: "AI is starting up — the first answer can take a minute",
  asleep: "AI is asleep (no activity for 3 minutes) — it wakes when you're back",
  offline: "Can't reach the AI server — check AI settings on the Team page",
};

export function WorkspaceChrome({ title, onOpen, onNavigate, navigationOpen, onTakeoffs, takeoffsOpen,
  onPremium, onWork, workOpen, workButtonRef, pending, running, onReport, onProposal = null, onFocus, onClassic,
  onControls, controlsOpen, onSearch, pinControl, panelTools, layoutMenu, helpMenu, fileMenu, scaleMenu, conditionControl, aids, history, action, simple = false, onProjects, onAssemblies, moreItems = null, presence = null, onProjectAssemblies, projectAssembliesOpen = false, onAssemblyBuilder = null, assemblyBuilderOpen = false, aiStatus = "off", onAiChat = null, aiChatOpen = false }) {
  // One calm header in every mode: where you are, the three places you go
  // (projects, sheets, takeoffs), search, add plans, Report. Everything else —
  // files, review, markups, layout, help — lives in More, so the row never
  // changes shape and nothing competes with the drawing.
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef(null);
  useEffect(() => {
    if (!moreOpen) return;
    const off = (e) => { if (moreRef.current && !moreRef.current.contains(e.target) && !e.target.closest?.("[role=menu]")) setMoreOpen(false); };
    const esc = (e) => { if (e.key === "Escape") setMoreOpen(false); };
    window.addEventListener("pointerdown", off, true); window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("pointerdown", off, true); window.removeEventListener("keydown", esc); };
  }, [moreOpen]);
  return <>
    <header className="calm-header">
      <strong className="calm-brand vg-brand"><img src="/brand/logo.png" alt="" onError={(e) => { e.currentTarget.style.display = "none"; }} /><span className="vg-brand-name">Vanguard<em>Takeoff</em></span></strong>
      <div className="calm-project" title={title}><span>{title || "Untitled project"}</span><small>Vanguard Drywall &amp; Acoustics</small></div>
      <nav className="calm-header-actions vg-nav" aria-label="Project">
        {onProjects && <button type="button" onClick={onProjects} title="Back to all projects (your work is saved)"><Icon name="chevronLeft" size={14} />Projects</button>}
        <button type="button" aria-pressed={navigationOpen} onClick={onNavigate} title="The sheets in this plan set"><Icon name="sheets" size={16} />Sheets</button>
        <button type="button" aria-pressed={takeoffsOpen} onClick={onTakeoffs} title="Your takeoffs — quantities on the plan"><Icon name="product" size={16} />Takeoffs</button>
        {onAssemblyBuilder && <button type="button" aria-pressed={assemblyBuilderOpen} onClick={onAssemblyBuilder} title="Assemblies — this job's assemblies: drag in materials, prices, formulas and labor"><Icon name="product" size={16} />Assemblies</button>}
        {onProjectAssemblies && <button type="button" aria-pressed={projectAssembliesOpen} onClick={onProjectAssemblies} title="Estimate details — every assembly's settings, conditions and materials, to check before the proposal"><Icon name="sliders" size={16} />Estimate details</button>}
      </nav>
      <div className="calm-header-actions">
        {aiStatus !== "off" && (onAiChat
          ? <button type="button" aria-pressed={aiChatOpen} onClick={onAiChat} className={`vg-ai vg-ai-${aiStatus}`} title={AI_TIP[aiStatus]}><span className="vg-ai-dot" />Ask AI</button>
          : <span className={`vg-ai vg-ai-${aiStatus}`} title={AI_TIP[aiStatus]}><span className="vg-ai-dot" />AI</span>)}
        <button type="button" onClick={onSearch} className="calm-search-trigger" title="Find a tool, sheet or action"><Icon name="search" size={16} /><span>Search</span><kbd>{keyText("⌘K")}</kbd></button>
        <button type="button" onClick={onOpen} title="Add plans — PDF, image, or a .zip plan set (or drop them on the canvas)"><Icon name="plus" size={16} /><span>Add plans</span></button>
        {presence}
        <button type="button" onClick={onReport} className={onProposal ? "" : "calm-report"} data-tour="report"><Icon name="document" size={16} />Report</button>
        {onProposal && <button type="button" onClick={onProposal} className="calm-report" title="Proposal — written from this takeoff, edited, then printed or saved"><Icon name="document" size={16} />Proposal</button>}
        <div className="vg-more" ref={moreRef}>
          <button type="button" aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)} title="Files, review, markups, layout and help">More<span className="vg-more-caret">▾</span>{!simple && (running || pending > 0) ? <span className="calm-badge">{running ? "•" : pending}</span> : null}</button>
          {moreOpen && <div className="vg-more-panel" role="dialog" aria-label="More">
            {moreItems ? <div className="vg-more-list">
              {onAssemblies && <button type="button" onClick={() => { setMoreOpen(false); onAssemblies(); }}><Icon name="product" size={15} />Assembly library</button>}
              {moreItems.map((it, k) => it === "divider" ? <hr key={k} /> : it.section ? <div key={k} className="vg-more-label">{it.section}</div>
                : <button key={it.id || k} type="button" disabled={it.disabled} title={it.title} onClick={() => { setMoreOpen(false); it.onSelect?.(); }}>{it.icon && <Icon name={it.icon} size={15} />}<span>{it.label}</span>{it.shortcut && <kbd>{keyText(it.shortcut)}</kbd>}</button>)}
            </div> : <div className="vg-more-row">{fileMenu}{onAssemblies && <button type="button" onClick={() => { setMoreOpen(false); onAssemblies(); }}><Icon name="product" size={15} />Assemblies</button>}</div>}
            {!simple && <>
              <div className="vg-more-label">Review &amp; markups</div>
              <div className="vg-more-row">
                <button type="button" ref={workButtonRef} aria-expanded={workOpen} onClick={() => { setMoreOpen(false); onWork(); }}>Work &amp; review{running ? <span className="calm-badge">Running</span> : pending > 0 ? <span className="calm-badge">{pending}</span> : null}</button>
                {pinControl}
              </div>
              {panelTools && <div className="vg-more-row">{panelTools}</div>}
              <div className="vg-more-label">Layout</div>
              <div className="vg-more-row">{layoutMenu}<button type="button" onClick={() => { setMoreOpen(false); onControls(); }} aria-expanded={controlsOpen}>{controlsOpen ? "Hide all controls" : "All controls"}</button><button type="button" onClick={() => { setMoreOpen(false); onClassic(); }} className="calm-classic">Classic layout</button></div>
            </>}
            {!moreItems && <><div className="vg-more-label">Help</div>
            <div className="vg-more-row">{helpMenu}</div></>}
          </div>}
        </div>
        {onPremium && <button type="button" className="calm-premium" data-premium-trigger onClick={onPremium}>Request Premium</button>}
      </div>
    </header>
    <div className="calm-context" aria-label="Current drawing settings">
      <div className="calm-context-scroll">{conditionControl}<span className="calm-separator" />{history}<span className="calm-separator" />{aids}</div>
      <div className="calm-context-pinned">{action}{scaleMenu}
        <button type="button" onClick={onFocus} title="Focus — hide everything but the drawing and the tools (F)"><Icon name="focus" size={16} /><span className="calm-focus-label">Focus</span></button>
      </div>
    </div>
  </>;
}

export function WorkspaceNavigator({ open, items, current, onSelect, onClose, onGallery, dockSide, width, dockHandle }) {
  const [query, setQuery] = useState("");
  const matches = useMemo(() => items.filter((s) => `${s.label} ${s.file}`.toLowerCase().includes(query.trim().toLowerCase())), [items, query]);
  return <aside className="calm-navigator" data-dock-side={dockSide} style={{ width, order: dockSide === "right" ? 20 : -20 }} hidden={!open} aria-label="Sheet navigator" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
    <header>{dockHandle}<strong>Sheets <small>{items.length}</small></strong><button type="button" aria-label="Close sheet navigator" onClick={onClose}>×</button></header>
    <label><Icon name="search" size={15} /><input name="workspace-sheet-search" aria-label="Find a sheet" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a sheet…" /></label>
    <div className="calm-sheet-list">{matches.map((s) => <button type="button" key={s.key} aria-current={s.key === current ? "page" : undefined} onClick={() => onSelect(s.key)} title={`${s.label} · ${s.file}`}>
      <Icon name="document" size={19} /><span><strong>{s.label}</strong><small>{s.file}</small></span>{s.count > 0 && <em>{s.count}</em>}
    </button>)}{!matches.length && <p>{items.length ? "No sheets match your search." : "Open a plan to see its sheets here."}</p>}</div>
    <footer><button type="button" onClick={onGallery}><Icon name="sheets" size={16} />Open visual gallery</button></footer>
  </aside>;
}

export function WorkspaceCommandMenu({ open, onClose, actions, onOpenChange }) {
  const dialogRef = useRef(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const rows = actions.filter((a) => `${a.label} ${a.group || ""} ${a.shortcut || ""}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 50);
  useEffect(() => {
    if (!open) return;
    setQuery(""); setIndex(0);
    const dialog = dialogRef.current;
    dialog?.showModal();
    onOpenChange(true);
    return () => { dialog?.close(); onOpenChange(false); };
  }, [open, onOpenChange]);
  useEffect(() => { dialogRef.current?.querySelector(".is-highlighted")?.scrollIntoView({ block: "nearest" }); }, [index]);
  const run = (row) => { if (row && !row.disabled) { onClose(); row.run(); } };
  return <dialog ref={dialogRef} className="calm-command-menu" onKeyDown={(e) => e.stopPropagation()} aria-label="Find an action" onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === e.currentTarget) { const r = e.currentTarget.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose(); } }}>
    <header><Icon name="search" size={18} /><input name="workspace-action-search" role="combobox" aria-autocomplete="list" aria-expanded={true} aria-controls="workspace-action-results" aria-activedescendant={rows[index] ? `workspace-action-${rows[index].id}` : undefined} aria-label="Search actions" autoFocus value={query} placeholder="Find a tool, sheet, or action…" onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
      onKeyDown={(e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))); } else if (e.key === "Enter") { e.preventDefault(); run(rows[index]); } }} /><button type="button" aria-label="Close action search" onClick={onClose}>Esc</button></header>
    <div className="calm-command-results" id="workspace-action-results" role="listbox" aria-label="Actions">{rows.map((row, i) => <button type="button" role="option" tabIndex={-1} aria-selected={i === index} id={`workspace-action-${row.id}`} key={row.id} className={i === index ? "is-highlighted" : ""} disabled={row.disabled} onMouseEnter={() => setIndex(i)} onClick={() => run(row)}><span>{row.label}<small>{row.group}</small></span>{row.shortcut && <kbd>{keyText(row.shortcut)}</kbd>}</button>)}{!rows.length && <p>No matching action. Try “scale”, “import”, or a tool name.</p>}</div>
    <footer>↑ ↓ to choose · Enter to run · Esc to close</footer>
  </dialog>;
}
