import csv, re, sys
src, out = sys.argv[1], sys.argv[2]
rows = list(csv.DictReader(open(src, encoding="utf-8-sig")))
DATE = "2026-11-30"
MAINNOTE = "main tees @ 4' o.c."
COLS = ["SKU","Category","Product","Size","Gauge","Flange","Length","Manufacturer","Supplier","Name","Unit","Cost","Coverage per","Coverage basis","Labor rate","Labor unit","Note","Price date","Tags"]
FR = {"1/2":"1/2\"","5/8":"5/8\""}
def money(s):
    s = (s or "").strip()
    try: return float(s) if s else None
    except: return None
def bulk(s):
    m = re.search(r"\$([\d,]+(?:\.\d+)?)\s*/\s*(MLF|MSF|SF)", s or "")
    return (float(m.group(1).replace(",", "")), m.group(2)) if m else (None, None)
def frac(s): return s.replace(" in.", "\"").replace("-in.", "\"").replace(" in", "\"")
def tagstr(d): return "; ".join(f"{k}={v}" for k, v in d.items() if v not in (None, "", False))
def avail(r, t):
    a = (r["Availability"] or "").strip()
    if a: t["stock"] = {"In Stock":"in-stock","In Stock / Available":"in-stock","Low Stock":"low","Unavailable":"unavailable"}.get(a, a.lower().replace("est. ","").replace(" ","-"))
out_rows = []
def add(r, **k):
    k.setdefault("Supplier", "Altra Drywall"); k.setdefault("Manufacturer", r["Manufacturer"]); k.setdefault("SKU", r["SKU"] or r["MFG Part #"])
    k.setdefault("Price date", DATE if k.get("Cost") not in (None, "") else "")
    if isinstance(k.get("Cost"), float): k["Cost"] = f"{k['Cost']:.2f}"
    out_rows.append({c: k.get(c, "") if k.get(c) is not None else "" for c in COLS})

for r in rows:
    cat, name, price = r["Category"], r["Product Name"], money(r["Unit Price (CAD)"])
    b, bu = bulk(r["Bulk Price"])
    t = {}
    if cat == "Drywall Board":
        m = re.match(r"(\d/\d)[- ]in\.? x (\d) ft\. x (\d+) ft\.", name)
        th, w, l = m.group(1), int(m.group(2)), int(m.group(3))
        n = name.lower()
        kind = "Gypsum board"
        if "tile backer" in n: kind = "Tile backer board"
        if "cement" in n: kind = "Cement board"
        fire = "Type C" if re.search(r"type[- ]c\b|fireguard c", n) else "Type X" if re.search(r"type[- ]x\b|fireguard", n) else ""
        mr = any(x in n for x in ["moisture", "m2tech", "densarmor", "densshield", "mold"])
        abuse = "abuse" in n; sound = "sound" in n or "silentfx" in n; ceil = "ceiling" in n or "sag" in n
        line = re.sub(r"®|™", "", re.sub(r"^.*?ft\. x \d+ ft\.\s*", "", name))
        line = re.sub(r"\b(Interior|Gypsum|Drywall|Board|Panel|Ceiling|Lightweight|Fire-Rated|Fire Rated|Type[- ][XC]|Moisture & Mold Resistant|Sag-Resistant)\b", "", line, flags=re.I)
        line = re.sub(r"\s{2,}", " ", line).strip(" -")
        bits = [x for x in [fire, "moisture/mold-resistant" if mr and kind == "Gypsum board" else "", "abuse-resistant" if abuse else "", "sound" if sound else "", "ceiling (sag-resistant)" if ceil else ""] if x]
        nm = f"{kind} {th}\" {' '.join(bits)}, {w}×{l}".replace("  ", " ").replace(" ,", ",")
        t = {"thickness": th + "\"", "fire": fire.lower().replace(" ", "-") or "none", "moisture": "yes" if mr else "", "abuse": "yes" if abuse else "", "sound": "yes" if sound else "", "ceiling": "yes" if ceil else "", "sheet": f"{w}x{l}", "line": line}
        avail(r, t)
        add(r, Category="Board", Product=kind, Size=th + "\"", Length=f"{w}×{l}", Name=(f"{nm} — {r['Manufacturer']} {line}").strip(), Unit="sheet", Cost=price, **{"Coverage per": w * l, "Coverage basis": "area"},
            Note=f"{w * l} SF per sheet" + (f"; bulk ${b:,.0f}/{bu}" if b else ""), Tags=tagstr(t))
    elif cat == "Steel Framing":
        m = re.match(r"(\d+)ga \((\d+)mil\) ([\d\-/]+) in\. (?:x xx ft\. )?(Drywall|Structural) Stud with ([\d\-/]+) in\. Flange", name)
        ga, mil, size, kind, fl = m.groups()
        per10 = b / 1000 * 10 if b else None
        prod = "Steel stud" if kind == "Drywall" else "Structural stud"
        t = {"depth": size + "\"", "gauge": ga + "ga", "mil": mil, "flange": fl + "\"", "kind": kind.lower(), "load": "non-structural" if kind == "Drywall" else "structural"}
        add(r, Category="Steel framing", Product=prod, Size=size + "\"", Gauge=ga + "ga", Flange=fl + "\"", Length="10'", Manufacturer="",
            Name=f"{'Stud' if kind == 'Drywall' else 'Structural stud'} {size}\" {ga}ga ({mil} mil), {fl}\" flange, 10' pc", Unit="pc", Cost=per10,
            **{"Coverage per": 10, "Coverage basis": "linear"}, Note=f"priced from ${b:,.0f}/MLF at 10' pieces — change Length/Cost for other lengths", Tags=tagstr(t))
    elif cat == "Insulation":
        m = re.match(r"(R-[\d.]+) .*?Batts ([\d\-/]+) in\. x ([\d\-/]+) in\. x (\d+) in\. \(([\d.]+) sq\. ft\.\)", name)
        rv, thk, wid, ln, sf = m.groups()
        oc = {"15": "16\" o.c. wood", "14-3/4": "16\" o.c. wood", "16": "16\" o.c. steel", "16-1/4": "16\" o.c. steel", "23": "24\" o.c. wood", "24": "24\" o.c. steel"}.get(wid, "")
        t = {"r_value": rv.replace("R-", ""), "thickness": thk + "\"", "width": wid + "\"", "fits": oc, "type": "fiberglass batt", "faced": "no"}
        avail(r, t)
        add(r, Category="Insulation", Product="Batt insulation", Size=f"{thk}\" × {wid}\"", Length=f"{ln}\"", Name=f"Batt insulation {rv}, {thk}\" × {wid}\" ({sf} SF bag) — Owens Corning Pink Next Gen",
            Unit="bag", Cost=price, **{"Coverage per": float(sf), "Coverage basis": "area"}, Note=f"{sf} SF per bag; fits {oc}" if oc else f"{sf} SF per bag", Tags=tagstr(t))
    elif cat == "Ceiling Grid":
        n = name
        main = "Main Tee" in n
        ln = re.match(r"(\d+) ft\.", n).group(1)
        model = re.search(r"\b(DX/DXL\d+|DXL?F?\d+)\b", n).group(1)
        rated = "Non Fire-Rated" not in n and ("Fire-Rated" in n or "DXL" in model)
        color = "black" if "Black" in n else "white"
        duty = "heavy" if "Heavy Duty" in n else "intermediate" if "Intermediate" in n else ""
        fine = "Fineline" in n
        pack = re.search(r"\((\d+) Pieces Per Pack\)", n)
        prod = "Main tee" if main else "Cross tee"
        per = 48 if main else 8
        t = {"length": ln + "'", "rated": "yes" if rated else "no", "color": color, "duty": duty, "profile": "fineline 9/16\"" if fine else "15/16\" exposed", "model": model, "pack": pack.group(1) if pack else ""}
        avail(r, t)
        add(r, Category="Ceilings", Product=prod, Length=ln + "'", Name=f"{prod} {ln}' Donn {model}{' Fineline' if fine else ''}, {color}{', fire-rated' if rated else ''}{', ' + duty + ' duty' if duty else ''}",
            Unit="pc", Cost=price, **{"Coverage per": per, "Coverage basis": "area"}, Note=(MAINNOTE if main else "cross tees, 2×4/2×2 layout") + (f"; sold {pack.group(1)}/pack" if pack else ""), Tags=tagstr(t))
    elif cat == "Fasteners & Screws":
        n = name
        g = re.match(r"#?([\d/]+)(?: in\.)?\s*x\s*([\d\-/]+) in\.", n)
        gauge, ln = g.groups()
        head = next((h for h in ["Double Bugle", "Bugle", "Scavenger", "Pan", "Wafer", "Modified Truss", "Modified-Truss", "Hex Washer", "Hex-Head", "Truss"] if h.lower() in n.lower()), "")
        head = {"Modified-Truss": "Modified Truss", "Hex-Head": "Hex Washer"}.get(head, head)
        thread = "fine" if "fine" in n.lower() else "coarse" if "coarse" in n.lower() else "hi-lo" if "hi-lo" in n.lower() else ""
        point = "drill" if "drill" in n.lower() or "tek" in n.lower() else "sharp"
        use = "concrete" if "drillcrete" in n.lower() else "laminating" if "laminator" in n.lower() else "framing" if any(x in n.lower() for x in ["framing", "metal screws", "tek", "self drilling zinc"]) or head in ("Pan", "Wafer", "Modified Truss", "Hex Washer") else "drywall"
        cnt = re.search(r"\(([\d,]+) Pack\)", n); lb = re.search(r"\((\d+) lb\. [Pp]ack\)", n)
        pkg = f"box of {cnt.group(1)}" if cnt else f"{lb.group(1)} lb box" if lb else ""
        finish = "zinc" if "zinc" in n.lower() else "phosphate" if "phosphate" in n.lower() else ""
        count = int(cnt.group(1).replace(",", "")) if cnt else None
        sz = f"{gauge}\"" if "/" in gauge else "#" + gauge
        t = {"gauge": sz, "length": ln + "\"", "head": head.lower(), "thread": thread, "point": point, "use": use, "finish": finish, "package": pkg}
        avail(r, t)
        drywall = use in ("drywall", "laminating")
        add(r, Category="Fasteners", Product="Screws", Size=f"{sz} × {ln}\"", Name=f"Screws {sz} × {ln}\" {head.lower()} head, {thread + ' thread, ' if thread else ''}{point} point{', ' + finish if finish else ''} ({pkg}) — {use}".replace(" ,", ","),
            Unit="box", Cost=price, **({"Coverage per": count, "Coverage basis": "area"} if drywall and count else {}),
            Note=("≈1 screw per SF of board" if drywall and count else ""), Tags=tagstr(t))
    elif cat == "Joint Compound":
        kind = "lightweight machine" if "Machine" in name else "extra-light" if "X-tra" in name else "all-purpose"
        vol = re.match(r"(\d+) L", name).group(1)
        t = {"type": kind, "volume": vol + " L", "setting": "no (ready-mixed)"}
        avail(r, t)
        add(r, Category="Finishing", Product="Joint compound", Size=vol + " L", Name=f"Joint compound, {kind} ready-mix ({vol} L box) — Sheetrock", Unit="box", Cost=price,
            **{"Coverage per": 490, "Coverage basis": "area"}, Note="≈490 SF of finished face per box, level 4", Tags=tagstr(t))
    elif cat == "Joint Tape":
        kind = "mesh (self-adhesive)" if "Mesh" in name else "paperless (FibaFuse)" if "FibaFuse" in name else "paper"
        t = {"type": kind.split(" ")[0], "length": "500'", "width": "2\"" if "2 in." in name else "2-1/16\""}
        avail(r, t)
        carton = " (10 rolls/carton)" if "Carton" in name else ""
        add(r, Category="Finishing", Product="Joint tape", Size="500'", Name=f"Joint tape, {kind} 500' roll — {r['Manufacturer']}{carton}", Unit="roll", Cost=price,
            **{"Coverage per": 1350, "Coverage basis": "area"}, Note="≈1,350 SF of finished face per roll", Tags=tagstr(t))
    else:  # tools
        t = {"kind": "tool"}
        avail(r, t)
        add(r, Category="Accessories & trims" if "Miter Marker" in name else "Labor & misc", Product="Tool", Name=re.sub(r"®|™", "", name), Unit=(r["Unit"] or "ea").lower(), Cost=price,
            Note="tool / consumable — not used in assemblies", Tags=tagstr(t))

with open(out, "w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=COLS); w.writeheader(); w.writerows(out_rows)
print(len(rows), "in,", len(out_rows), "out")
