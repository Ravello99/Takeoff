// Ask AI — the project chat. The estimator asks in plain words ("make a W9
// like W2 but two layers and 12' high", "put MR board in the washrooms on W2",
// "how much P2 is there?"); the AI answers and proposes changes, each shown as
// one plain line with Apply. Nothing changes until the estimator applies it.
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/vanguardApi.js";
import { summarizeAction } from "../../lib/chatActions.js";
import "../../styles/aiChat.css";

const SUGGESTIONS = [
  "Make a new wall type like W2 but with 2 layers each side",
  "Put moisture resistant board in the washrooms on every wall type",
  "Drywall goes 1' above a 9' ceiling except fire rated walls",
  "How many LF of each wall type do we have?",
];

export default function AiChat({ storeKey, context, status, onApply, onClose }) {
  const [msgs, setMsgs] = useState(() => { try { return JSON.parse(localStorage.getItem(storeKey) || "[]"); } catch { return []; } });
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [secs, setSecs] = useState(0);
  const listRef = useRef(null);
  useEffect(() => { try { localStorage.setItem(storeKey, JSON.stringify(msgs.slice(-40))); } catch { /* full */ } }, [msgs, storeKey]);
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" }); }, [msgs, busy]);
  useEffect(() => { if (!busy) return; setSecs(0); const t = setInterval(() => setSecs((s) => s + 1), 1000); return () => clearInterval(t); }, [busy]);

  const send = async (text) => {
    const q = (text ?? draft).trim();
    if (!q || busy) return;
    const next = [...msgs, { role: "user", content: q }];
    setMsgs(next); setDraft(""); setBusy(true);
    try {
      const r = await api("POST", "/api/ai/chat", { json: { messages: next.map(({ role, content }) => ({ role, content })), context: context() } });
      setMsgs((m) => [...m, { role: "assistant", content: r.reply || (r.actions?.length ? "Here's what I'd change:" : "…"), actions: (r.actions || []).map((a) => ({ ...a, state: "open" })) }]);
    } catch (e) {
      setMsgs((m) => [...m, { role: "assistant", content: `Couldn't reach the AI: ${e.message || e}`, error: true }]);
    } finally { setBusy(false); }
  };
  const act = (mi, ai, how) => {
    setMsgs((ms) => ms.map((m, i) => {
      if (i !== mi) return m;
      const actions = m.actions.map((a, j) => {
        if (j !== ai || a.state !== "open") return a;
        if (how === "skip") return { ...a, state: "skipped" };
        const res = onApply(a);
        return res?.error ? { ...a, state: "failed", error: res.error } : { ...a, state: "applied" };
      });
      return { ...m, actions };
    }));
  };
  const applyAll = (mi) => msgs[mi].actions.forEach((a, j) => a.state === "open" && act(mi, j, "apply"));

  return (
    <aside className="ac-root" aria-label="Ask AI">
      <header className="ac-head">
        <b>Ask AI</b>
        <span className={`ac-status ac-${status}`} title={status}>{status === "ready" ? "ready" : status === "starting" ? "starting…" : status === "asleep" ? "asleep — wakes when you ask" : status === "offline" ? "offline" : ""}</span>
        <span style={{ marginLeft: "auto", display: "inline-flex", gap: 6 }}>
          {msgs.length > 0 && <button className="ac-link" onClick={() => setMsgs([])}>Clear</button>}
          <button className="ac-x" onClick={onClose} aria-label="Close">×</button>
        </span>
      </header>
      <div className="ac-list" ref={listRef}>
        {!msgs.length && (
          <div className="ac-empty">
            <p>Ask for new assemblies, changes to them, or anything about this takeoff. You'll see every change before it's made.</p>
            {SUGGESTIONS.map((s) => <button key={s} className="ac-suggest" onClick={() => send(s)}>{s}</button>)}
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`ac-msg ac-${m.role}${m.error ? " ac-err" : ""}`}>
            <div className="ac-bubble">{m.content}</div>
            {m.actions?.length > 0 && (
              <div className="ac-actions">
                {m.actions.map((a, j) => (
                  <div key={j} className={`ac-action is-${a.state}`}>
                    <span className="ac-what">{summarizeAction(a)}</span>
                    {a.state === "open" ? <span className="ac-btns"><button className="ac-apply" onClick={() => act(i, j, "apply")}>Apply</button><button className="ac-link" onClick={() => act(i, j, "skip")}>Skip</button></span>
                      : <span className="ac-done">{a.state === "applied" ? "✓ applied" : a.state === "skipped" ? "skipped" : `✕ ${a.error}`}</span>}
                  </div>
                ))}
                {m.actions.filter((a) => a.state === "open").length > 1 && <button className="ac-apply ac-all" onClick={() => applyAll(i)}>Apply all</button>}
              </div>
            )}
          </div>
        ))}
        {busy && <div className="ac-msg ac-assistant"><div className="ac-bubble ac-typing">Thinking… {secs > 8 ? `${secs}s${secs > 20 && status !== "ready" ? " (the AI is waking up)" : ""}` : ""}</div></div>}
      </div>
      <form className="ac-input" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="e.g. make W5 two layers each side and fire rated" rows={2}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <button className="ac-send" disabled={busy || !draft.trim()}>Send</button>
      </form>
    </aside>
  );
}
