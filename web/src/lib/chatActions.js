// AI chat → proposed changes to the project's assemblies. The chat only
// PROPOSES; each action is summarised in plain words and applied when the
// estimator says so. Pure: conditions in, conditions out.
import { metalStudSize, fixStudText } from "./studSize.js";
import { normalizeWall, wallToAssembly, renameWallMaterials } from "./aiSchedule.js";
import { DRYWALL_DEFAULTS } from "./drywallDefaults.js";

const NUM_FIELDS = ["height_ft", "stud_oc_in", "board_layers", "board_sides", "insul_height_ft", "ceiling_height_ft", "board_above_ceiling_ft", "board_height_ft", "waste_pct"];
const norm = (t) => String(t || "").trim().toUpperCase();
const ftIn = (v) => { const n = Number(v); if (!(n > 0)) return String(v); const i = Math.round(n * 12); return i % 12 ? `${Math.floor(i / 12)}'-${i % 12}"` : `${i / 12}'`; };
const INSUL = { "": "no insulation", batt: "fiberglass batt", mineral_wool: "mineral wool", sound: "sound batt" };

function describeFields(f) {
  const out = [];
  if (f.new_tag) out.push(`rename to ${f.new_tag}`);
  if (f.height_ft != null) out.push(`wall height ${ftIn(f.height_ft)}`);
  if (f.stud_size || f.stud_gauge) out.push(`studs ${[f.stud_size, f.stud_gauge].filter(Boolean).join(" ")}`);
  if (f.stud_oc_in != null) out.push(`@ ${f.stud_oc_in}" o.c.`);
  if (f.board) out.push(`board ${f.board}`);
  if (f.board_layers != null) out.push(`${f.board_layers} layer${Number(f.board_layers) === 1 ? "" : "s"}/side`);
  if (f.board_sides != null) out.push(Number(f.board_sides) === 1 ? "one side" : "both sides");
  if (f.board_to === "ceiling") out.push(`drywall to ceiling${f.ceiling_height_ft ? ` (${ftIn(f.ceiling_height_ft)})` : ""} + ${ftIn(f.board_above_ceiling_ft ?? 1)}`);
  else if (f.board_to === "deck") out.push("drywall to deck");
  else if (f.board_to === "custom") out.push(`drywall ${ftIn(f.board_height_ft)} high`);
  if (f.fire_rated != null) out.push(f.fire_rated ? "fire rated (to deck)" : "not fire rated");
  if (f.insul_type != null) out.push(INSUL[f.insul_type] || f.insul_type);
  if (f.insul_height_ft != null) out.push(`insulation ${ftIn(f.insul_height_ft)} high`);
  if (f.waste_pct != null) out.push(`waste ${f.waste_pct}%`);
  if (f.description) out.push(`“${f.description}”`);
  return out.join(", ");
}

/** One line a person can read before applying. */
export function summarizeAction(a) {
  switch (a.type) {
    case "create_assembly": return `New ${a.measure || "wall"} assembly ${a.tag}${a.base ? ` from ${a.base}` : ""}${describeFields(a) ? ` — ${describeFields(a)}` : ""}`;
    case "update_assembly": return `${a.tag}: ${describeFields(a.set || {})}`;
    case "add_material": return `${a.tag}: add ${a.name}${a.per ? ` (1 ${a.unit || "unit"} per ${a.per} ${a.basis === "linear" ? "LF" : a.basis === "count" ? "EA" : a.basis === "perimeter" ? "LF of edge" : "SF"})` : ""}`;
    case "remove_material": return `${a.tag}: remove “${a.name}”`;
    case "add_variable": return `${a.tag}: condition “${a.label}”${a.where ? ` ${a.where}` : ""}${a.kind === "swap" ? ` — ${a.replaces || "?"} → ${a.with || "?"}` : a.with ? ` — ${a.with}` : ""}${a.share_pct ? ` (${a.share_pct}%)` : ""}`;
    case "delete_assembly": return `Delete ${a.tag} (and its takeoffs)`;
    default: return a.type;
  }
}

function setFields(c, f) {
  const n = { ...c };
  for (const k of NUM_FIELDS) if (f[k] != null && f[k] !== "") { const v = Number(f[k]); if (Number.isFinite(v) && v >= 0) n[k] = v; }
  if (f.board_to && ["deck", "ceiling", "custom"].includes(f.board_to)) n.board_to = f.board_to;
  if (f.fire_rated != null) n.fire_rated = !!f.fire_rated;
  if (f.insul_type != null && f.insul_type in INSUL) n.insul_type = f.insul_type;
  if (f.category) n.category = String(f.category);
  if (f.description) n.spec = { ...(n.spec || {}), description: fixStudText(String(f.description)) };
  const studSize = f.stud_size ? (metalStudSize(f.stud_size) || f.stud_size) : "";
  if (studSize || f.stud_gauge || f.board) n.materials = renameWallMaterials(n.materials, { stud_size: studSize, stud_gauge: f.stud_gauge, board: f.board });
  return n;
}

/** Apply one action. → { conditions, error? }. `uid` mints ids; `templates` = the pre-made set. */
export function applyChatAction(conditions, a, { templates = [], uid = () => Math.random().toString(36).slice(2), now = () => new Date().toISOString(), instantiate = null } = {}) {
  // the canvas passes instantiateTemplate (lib/canvasUtil — pdf.js-bound); tests get a plain copy
  const inst = instantiate || ((t) => ({ ...JSON.parse(JSON.stringify(t)), id: uid("cnd"), created_at: now() }));
  const find = (tag) => conditions.find((c) => norm(c.finish_tag) === norm(tag));
  if (a.type === "create_assembly") {
    if (find(a.tag)) return { conditions, error: `${a.tag} already exists — ask to change it instead.` };
    const base = a.base && (find(a.base) || templates.find((t) => norm(t.finish_tag) === norm(a.base)) || DRYWALL_DEFAULTS.find((t) => norm(t.finish_tag) === norm(a.base)));
    let tpl;
    if (base) tpl = JSON.parse(JSON.stringify(base));
    else if ((a.measure || "wall") === "wall") tpl = wallToAssembly(normalizeWall({ tag: a.tag, description: a.description, stud_size: a.stud_size, stud_gauge: a.stud_gauge, stud_oc: a.stud_oc_in, board: a.board, layers_per_side: a.board_layers, sides: a.board_sides, height: a.board_to === "deck" ? "to deck" : "" }));
    else tpl = { measure: a.measure, category: a.category || (a.measure === "area" ? "Ceilings" : a.measure === "count" ? "Doors & panels" : "Trims & bulkheads"), materials: [], spec: { description: a.description || "" } };
    tpl.finish_tag = a.tag;
    if (a.measure) tpl.measure = a.measure;
    const c = setFields({ ...inst(tpl), spec: { ...(tpl.spec || {}), remarks: "Made by the AI chat" } }, a);
    return { conditions: [...conditions, c], created: c };
  }
  const c = find(a.tag);
  if (!c) return { conditions, error: `There's no ${a.tag} in this project.` };
  let next = null;
  if (a.type === "update_assembly") {
    const f = a.set || {};
    if (f.new_tag && norm(f.new_tag) !== norm(c.finish_tag) && find(f.new_tag)) return { conditions, error: `${f.new_tag} already exists.` };
    next = setFields(c, f);
    if (f.new_tag) next.finish_tag = String(f.new_tag).trim();
  } else if (a.type === "add_material") {
    const per = Number(a.per);
    next = { ...c, materials: [...(c.materials || []), { id: uid("mat"), name: a.name, per: per > 0 ? per : 1, basis: a.basis || "area", unit: a.unit || "", round: true, note: "added by the AI chat" }] };
  } else if (a.type === "remove_material") {
    const q = String(a.name || "").toLowerCase();
    const kept = (c.materials || []).filter((m) => !(q && (m.name || "").toLowerCase().includes(q)));
    if (kept.length === (c.materials || []).length) return { conditions, error: `${a.tag} has no material like “${a.name}”.` };
    next = { ...c, materials: kept };
  } else if (a.type === "add_variable") {
    next = { ...c, variables: [...(c.variables || []), { id: uid("var"), label: a.label || a.with || "Condition", where: a.where || "", kind: a.kind || "note", replaces: a.replaces || "", with: a.with || "", share_pct: Math.min(100, Math.max(0, Number(a.share_pct) || 0)) }] };
  } else return { conditions, error: "That change has to be done by hand." };
  next.updated_at = now();
  return { conditions: conditions.map((x) => (x.id === c.id ? next : x)) };
}

/** What the chat is told about the project: compact, with quantities. */
export function chatContext({ projectName, sheet, conditions, totals, usedIds, templates }) {
  const tot = new Map((totals || []).map((t) => [t.id, t]));
  return {
    project: projectName || "", sheet: sheet || "",
    assemblies: conditions.map((c) => {
      const t = tot.get(c.id);
      return {
        tag: c.finish_tag, measure: c.measure || "", category: c.category || "", description: c.spec?.description || "",
        taken_off: usedIds?.has(c.id) || false,
        ...(t ? { qty: { lf: t.lf || 0, wall_sf: t.wall_sf || 0, area_sf: t.floor_sf || 0, ea: t.ea || 0 } } : {}),
        ...Object.fromEntries(["height_ft", "board_layers", "board_sides", "stud_oc_in", "insul_type", "insul_height_ft", "board_to", "ceiling_height_ft", "board_above_ceiling_ft", "board_height_ft", "fire_rated", "waste_pct"].filter((k) => c[k] != null && c[k] !== "").map((k) => [k, c[k]])),
        materials: (c.materials || []).slice(0, 12).map((m) => `${m.name} — 1 ${m.unit || ""} per ${m.per} ${m.basis || "area"}`),
        ...(c.variables?.length ? { conditions: c.variables.map((v) => `${v.label}${v.where ? ` (${v.where})` : ""}: ${v.share_pct || 0}%`) } : {}),
      };
    }),
    premade: (templates || []).slice(0, 60).map((t) => t.finish_tag),
  };
}
