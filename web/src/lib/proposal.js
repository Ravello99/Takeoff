// Vanguard — the proposal generator (components/vanguard/ProposalPage.jsx).
// A proposal is built from the project's takeoff, laid out like the company's
// own quotes: To / Date / Project, a one-line intro, the work scope grouped by
// system (interior partitions, ceilings, bulkheads, other items), the total
// with tax, the standard notes and exclusions, and the signer with their
// position. Everything is editable before it goes out; it's saved per project.
import { categoryOf } from "./categories.js";

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const fmtQty = (n) => Math.round(Number(n) || 0).toLocaleString("en-CA");
export const money = (n) => `$${(Number(n) || 0).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const DEFAULT_NOTES = [
  "Our hourly rate for additional work: {rate}/HR",
  "Our quotation is open for acceptance for {days} days from date of closing",
  "Our quotation is based upon regular shift hours",
  "Our quotation only includes for items as listed above & any other item not listed is specifically excluded from our price",
  "Our quotation is based upon 1 visit to site per phase & per sequence of work (Framing-Drywall-Finishing-ACT) – We reserve the right to charge for additional visits",
  "Our quotation includes for all known material price increases at the time of tender. We reserve the right to adjust our quotation as & when supplier increases are enforced upon us",
  "Our quotation is based upon a CCDC-2 form of contract",
];
export const DEFAULT_EXCLUSIONS = [
  "Demolitions & Removals", "Patching or making good existing walls", "Hoarding", "Rigid or Spray Foam Insulation",
  "Fire Stopping", "Structural Steel", "Corner Guards & Miscellaneous Metals", "Supply of Access Panels & Doors & Frames",
  "Wood of any type unless stated above", "Garbage Bins", "Level 5 Finish Unless Noted Above", "Seismic Conditions",
  "LEED requirements", "Sub-structure supports including Unistrut",
];
export const DEFAULT_INTRO = "We have pleasure in submitting our quotation for the above project as per latest plans and addendum.";
export const DEFAULT_CLOSING = "We trust you will find this offer of interest & look forward to hearing from you in the near future.";

const lines = (text) => String(text || "").split(/\r?\n/).map((l) => l.replace(/^[\s•\-–*]+/, "").trim()).filter(Boolean);
const fill = (s, company) => s.replace("{rate}", company.company_rate ? money(company.company_rate).replace(/\.00$/, ".00") : "$85.00")
  .replace("{days}", String(company.company_valid_days || 15));

/** Which proposal section an assembly belongs to. */
export function sectionOf(c) {
  const cat = (categoryOf(c) || "").toLowerCase();
  if (/bulkhead|soffit/.test(cat)) return "bulkheads";
  if (/ceiling/.test(cat)) return "ceilings";
  if (c.measure === "wall" || /wall|partition|shaft|furring/.test(cat)) return "partitions";
  return "other";
}
export const SECTION_TITLES = {
  partitions: "Supply/Install Interior Partitions",
  ceilings: "Supply/Install ACT and Drywall Ceilings",
  bulkheads: "Supply/Install Drywall Bulkheads",
  other: "Additional Items",
};

/** The work scope from the takeoff: one section per system, one line per
 *  assembly (its description, and its quantity when asked), then its
 *  conditional items. rows = conditionTotals() rows. */
export function scopeFromTakeoff(conditions, rows, { quantities = false } = {}) {
  const byId = new Map((rows || []).map((r) => [r.id, r]));
  const out = { partitions: [], ceilings: [], bulkheads: [], other: [] };
  for (const c of conditions || []) {
    const r = byId.get(c.id);
    if (!r || !(r.shape_count > 0)) continue;
    const sec = sectionOf(c);
    const desc = (c.spec?.description || "").trim();
    const qty = sec === "partitions" || sec === "bulkheads"
      ? (r.total_sf ? `${fmtQty(r.total_sf)} SF` : r.lf ? `${fmtQty(r.lf)} LF` : "")
      : sec === "ceilings" ? (r.total_sf ? `${fmtQty(r.total_sf)} SF` : "")
        : (r.ea ? `${fmtQty(r.ea)} EA` : r.lf ? `${fmtQty(r.lf)} LF` : r.total_sf ? `${fmtQty(r.total_sf)} SF` : "");
    const verb = sec === "partitions" ? `Installation of ${c.finish_tag}` : `S/I – ${c.finish_tag}`;
    out[sec].push(`${verb}${desc ? ` – ${desc}` : ""}${quantities && qty ? ` (approx. ${qty})` : ""}`);
    for (const v of c.variables || []) {
      if (!v || !(v.label || v.with)) continue;
      out[sec].push(`${c.finish_tag}: ${v.with || v.label}${v.where ? ` ${v.where}` : ""}`);
    }
  }
  return Object.entries(out).filter(([, l]) => l.length).map(([id, l]) => ({ id, title: SECTION_TITLES[id], text: l.join("\n") }));
}

/** Material + labour from the report rows (what the report prices). */
export function costFromTakeoff(rows) {
  let material = 0, labor = 0, unpriced = 0;
  for (const r of rows || []) for (const m of r.materials || []) {
    if (m.kind !== "labor") { if (m.unit_cost != null) material += Number(m.cost) || 0; else unpriced++; }
    if (m.labor_unit && m.labor_rate > 0) labor += Number(m.labor_cost) || 0;
  }
  return { material: r2(material), labor: r2(labor), unpriced };
}

/** A new proposal for a project. */
export function newProposal({ projectName = "", clientInfo = {}, conditions, rows, company = {}, me = {} }) {
  const cost = costFromTakeoff(rows);
  const markup = Number(company.company_markup) || 0;
  return {
    to: clientInfo.client_name || "",
    to_address: clientInfo.client_address || "",
    date: new Date().toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric" }),
    project: projectName,
    reference: clientInfo.reference || "",
    intro: company.company_intro || DEFAULT_INTRO,
    sections: scopeFromTakeoff(conditions, rows),
    markup_pct: markup,
    total_override: null,
    tax_label: company.company_tax_label || "HST",
    notes: (company.company_notes ? lines(company.company_notes) : DEFAULT_NOTES).map((n) => fill(n, company)).join("\n"),
    exclusions: (company.company_exclusions ? lines(company.company_exclusions) : DEFAULT_EXCLUSIONS).join("\n"),
    closing: company.company_closing || DEFAULT_CLOSING,
    signer: me.name || "",
    signer_position: me.position || "",
    cost_at: { ...cost, at: Date.now() },
  };
}

/** The total the proposal states: the override when typed, else
 *  (material + labour) × (1 + markup). */
export function proposalTotal(p, cost) {
  if (p.total_override != null && p.total_override !== "" && Number.isFinite(Number(p.total_override))) return r2(p.total_override);
  const base = (cost?.material || 0) + (cost?.labor || 0);
  return r2(base * (1 + (Number(p.markup_pct) || 0) / 100));
}

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
const bullets = (text) => lines(text).map((l) => `<li>${esc(l)}</li>`).join("");

/** The printable proposal page (Letter), as one HTML document. */
export function proposalHtml(p, total, company = {}) {
  const name = company.company_name || "Vanguard Drywall & Acoustics";
  const contact = [company.company_address, company.company_phone, company.company_email, company.company_web].filter(Boolean).map(esc).join(" · ");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(p.project || "Proposal")} — ${esc(name)}</title>
<style>
@page { size: Letter; margin: 0.75in; }
body { font: 11pt/1.45 "Segoe UI", Arial, sans-serif; color: #111; margin: 0; }
.head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0B2556; padding-bottom: 10px; margin-bottom: 18px; }
.head img { max-height: 64px; max-width: 220px; }
.co { text-align: right; font-size: 9.5pt; color: #444; }
.co b { display: block; font-size: 13pt; color: #0B2556; }
table.meta td { padding: 1px 12px 1px 0; vertical-align: top; }
table.meta td:first-child { font-weight: 700; white-space: nowrap; }
h3 { font-size: 11pt; margin: 14px 0 4px; }
ul { margin: 4px 0 8px 18px; padding: 0; } li { margin: 2px 0; }
.total { margin: 16px 0; font-size: 12.5pt; font-weight: 700; }
.sign { margin-top: 26px; } .sign b { display: block; }
.small { font-size: 9pt; color: #555; }
</style></head><body>
<div class="head">${company.company_logo ? `<img src="${esc(company.company_logo)}" alt="">` : `<div style="font:700 18pt/1 Arial;color:#0B2556">${esc(name)}</div>`}
<div class="co">${company.company_logo ? `<b>${esc(name)}</b>` : ""}${contact}</div></div>
<table class="meta"><tr><td>TO:</td><td>${esc(p.to)}${p.to_address ? `<br>${esc(p.to_address).replace(/\n/g, "<br>")}` : ""}</td></tr>
<tr><td>DATE:</td><td>${esc(p.date)}</td></tr>
<tr><td>PROJECT:</td><td>${esc(p.project)}</td></tr>${p.reference ? `<tr><td>REF:</td><td>${esc(p.reference)}</td></tr>` : ""}</table>
<p>${esc(p.intro)}</p>
<h3>Work Scope:</h3>
${(p.sections || []).map((s) => `<h3>• ${esc(s.title)}:</h3><ul>${bullets(s.text)}</ul>`).join("")}
<p class="total">For the Total Sum of ${money(total)} + ${esc(p.tax_label || "HST")}</p>
<h3>Please Note:</h3><ul>${bullets(p.notes)}</ul>
<h3>Exclusions</h3><ul>${bullets(p.exclusions)}</ul>
<p>${esc(p.closing)}</p>
<div class="sign">Yours Faithfully<br><br><b>${esc(p.signer)}</b>${p.signer_position ? `${esc(p.signer_position)}, ` : ""}${esc(name)}</div>
</body></html>`;
}

/** The same proposal as plain text (to paste into an email). */
export function proposalText(p, total, company = {}) {
  const name = company.company_name || "Vanguard Drywall & Acoustics";
  const b = (t) => lines(t).map((l) => `  • ${l}`).join("\n");
  return [`TO: ${p.to}`, `DATE: ${p.date}`, `PROJECT: ${p.project}`, "", p.intro, "", "Work Scope:",
    ...(p.sections || []).flatMap((s) => [`${s.title}:`, b(s.text), ""]),
    `For the Total Sum of ${money(total)} + ${p.tax_label || "HST"}`, "", "Please Note:", b(p.notes), "", "Exclusions", b(p.exclusions), "",
    p.closing, "", "Yours Faithfully", p.signer, `${p.signer_position ? `${p.signer_position}, ` : ""}${name}`].join("\n");
}
