import { guessCategory } from "./materialCatalog.js";

// the price list's groups, in this order (Materials-page categories folded in)
export const PRICE_GROUPS = ["Drywall", "Steel Studs", "ACT", "Insulation", "Misc"];
export function priceGroup(m) {
  const n = String(m?.name || "");
  if (/\b(ceiling tile|acoustic(al)? (ceiling )?(tile|panel)|lay.?in|act\b|main (tee|runner)|cross tee|suspension grid|exposed grid|hanger wire)/i.test(n)) return "ACT";
  if (/\b(stud|track|runner|channel|furring|u-?bar|c-?h\b|j-?track|deflection|header|pencil rod|threaded rod|all.?thread|rod clip|suspension clip)/i.test(n)) return "Steel Studs";
  if (/\b(gypsum|drywall|board|shaftliner|sheathing|densglas|cement board|joint tape|tape|compound|mud|corner bead|l-?bead|j-?(bead|trim)|control joint)/i.test(n)) return "Drywall";
  if (/\b(batt|insulation|mineral wool|roxul|safe.?n.?sound|comfortboard)/i.test(n)) return "Insulation";
  const c = guessCategory(m);
  return c === "Board" || c === "Finishing" ? "Drywall" : c === "Steel framing" ? "Steel Studs" : c === "Ceilings" ? "ACT" : c === "Insulation" ? "Insulation" : "Misc";
}
