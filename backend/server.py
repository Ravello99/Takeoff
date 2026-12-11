#!/usr/bin/env python3
"""
Vanguard Takeoff server: serves the built web app AND a small JSON API for
user accounts and server-stored projects. Python standard library only
(sqlite3, hashlib, http.server): nothing to pip install.

    python3 backend/server.py --dist web/dist --data data --port 8090

Data lives under --data:
    takeoff.db         users, sessions, invites, projects, takeoff data
    blobs/ab/abcd…     plan PDFs, stored once by SHA-256 (content-addressed)
Back up the whole data folder; nothing else holds project data.

Accounts: the first visitor creates the admin account (one-time setup).
The admin invites people by email; each invite is a one-time link the
admin sends them. Everyone signed in sees the company's projects; a
project can be deleted by its creator or an admin.
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import io
import json
import mimetypes
import os
import re
import secrets
import shutil
import smtplib
import sqlite3
import ssl
from email.message import EmailMessage
from email.utils import formataddr, parseaddr
import sys
import threading
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SESSION_DAYS = 30
RESET_HOURS = 1
AI_KEYS = ("ai_base_url", "ai_api_key", "ai_model", "ai_thinking")
THINK_EXTRA = 6000        # answer tokens added when the AI may think first
AI_TIMEOUT = 420          # first call after a cold start loads the model; a long schedule is ~8k tokens of answer
# What a commercial drywall & acoustics contractor takes on — given to the AI
# whenever it reads schedules, notes or answers in chat, so it leaves other
# trades' items out. Editable under Team → Our scope of work ("ai_scope"); this
# is the default (Division 09 21 16 / 09 22 16 / 09 29 00 / 09 51 13 work plus
# load-bearing and exterior heavy-gauge cold-formed steel (05 40 00), with
# structural steel, firestopping and finishes by others).
DEFAULT_SCOPE = """IN OUR SCOPE (build these into assemblies):
- Non-load-bearing steel stud framing: studs, track, deflection / slip track, bridging, bracing, header and jamb framing at openings in our walls
- Furring: hat / furring channel, Z-furring, resilient channel, column and wall furring
- Shaft wall and stair wall assemblies (C-H / C-T studs, J-track, shaftliner panel)
- Ceiling and bulkhead framing: carrying channel, furring channel, drywall suspension grid, bulkheads and soffits
- Gypsum board of every type: regular, Type X / Type C, moisture / mould resistant, abuse / impact resistant, sound-attenuating, exterior gypsum soffit board, glass-mat gypsum tile backer
- Taping and finishing (Level 4 unless noted), corner bead, J / L trims, reveals, control joints
- Acoustic and thermal batt insulation inside our walls and ceilings (mineral wool, fibreglass), acoustic sealant at our assemblies
- Fire caulking at the top and bottom of the walls we build where the rated assembly calls for it — fire sealant or smoke sealant at the head-of-wall and base joints, whichever is listed
- Acoustical ceiling tile (ACT) and its suspended grid, drywall ceilings
- Steel backing / strapping in our walls where shown
- Load-bearing cold-formed steel framing (Section 05 40 00) — load-bearing stud walls, joists, box beams and built-up headers, jambs and sills
- Exterior heavy-gauge steel stud wall assemblies (curtain / infill / backup walls, 18ga–12ga) and the exterior gypsum sheathing on them

USUALLY NOT OURS (leave out of assemblies; mention under notes only if it changes the wall):
- Structural (hot-rolled) steel, Unistrut or other sub-structure supports
- Masonry, concrete block, concrete, air / vapour barriers and membranes on exterior walls, cladding, EIFS
- Rigid board and spray foam insulation
- Fire stopping at penetrations through walls and floors (pipes, ducts, conduit, cable trays) and at other trades' joints
- Painting, primer, wall coverings, tile, cement board for tile, flooring, rubber base, millwork, wood blocking
- Doors, frames and hardware (supply), glazing, toilet partitions and accessories, corner guards, miscellaneous metals, specialties
- Mechanical, electrical, plumbing and sprinkler work; demolition, hoarding
- Level 5 finish unless noted; seismic bracing; LEED requirements"""


def scope_text(cfg: dict) -> str:
    return (cfg.get("ai_scope") or "").strip() or DEFAULT_SCOPE


def scope_block(cfg: dict) -> str:
    return ("\n\nOUR COMPANY'S SCOPE OF WORK — use it to decide what belongs in an assembly. Items in the "
            "'not ours' list are by other trades: never build them into an assembly, never list them as conditional "
            "variables, and do not flag them as missing.\n" + scope_text(cfg))


SCHEDULE_PROMPT = """You are reading a PARTITION (WALL TYPE) SCHEDULE or wall-type legend from a commercial construction drawing.
List EVERY wall type shown. Return ONLY a JSON array, no prose, no markdown. Each item:
{"tag": "wall type mark exactly as shown, e.g. 1A, W3, P-2",
 "description": "the schedule's own description in one line",
 "stud_size": "e.g. 3-5/8\" or 6\" or 2-1/2\" C-H, or \"\" if none (wood names for metal studs: 2x4 -> 3-5/8\", 2x6 -> 6\", 2x3 -> 2-1/2\")",
 "stud_gauge": "e.g. 20ga, 25ga, or \"\"",
 "stud_oc": number in inches (12, 16, 19.2, 24) or null,
 "board": "board type, e.g. 5/8\" Type X",
 "layers_per_side": number or null,
 "sides": 1 or 2 (sides that get board),
 "height": "to deck" or "above ceiling" or the text shown,
 "fire_rating": "e.g. 1 HR, 2 HR, or \"\"",
 "insulation": "e.g. 3-1/2\" sound batt, or \"\"",
 "stc": "STC value if shown, else \"\"",
 "shaft_wall": true or false,
 "furring": true or false,
 "notes": "anything else important"}
Use null or "" when the schedule doesn't say. Do not invent wall types."""
BUILD_ASSEMBLY_PROMPT = """You are setting up ONE assembly for a commercial DRYWALL & ACOUSTICS contractor from a schedule:
a partition (wall type) schedule OR a ceiling schedule / reflected ceiling legend.
The estimator boxed one wall or ceiling type (image and its text below), then highlighted the items in the
contractor's scope, and separately the items that are CONDITIONAL. Build the assembly from the highlighted in-scope
items; use the rest of the entry only to understand them (the mark, height, rating). Ignore anything not
highlighted (it is by others).
CONDITIONAL items apply only somewhere or sometimes ("moisture resistant board in washrooms", "abuse resistant
board in corridors", "Type X where rated", "resilient channel at suites", "cement board behind tile", "humidity
resistant tile in washrooms") — do NOT build them into the base assembly; list each one under "variables".
Return ONLY one JSON object, no prose:
{"kind": "wall" or "ceiling",
 "tag": "the type mark exactly as shown",
 "description": "one line in plain words, e.g. 92mm 25ga studs @ 16\" o.c., 1 layer 5/8\" Type X each side, to deck",
 WALLS:
 "stud_size": "e.g. 3-5/8\" or 92mm, or \"\" (metal studs called by wood size: 2x4 -> 3-5/8\", 2x6 -> 6\", 2x3 -> 2-1/2\")", "stud_gauge": "e.g. 25ga or 20ga, or \"\"", "stud_oc": inches (12, 16, 19.2, 24) or null,
 "board": "base board type, e.g. 5/8\" Type X", "layers_per_side": number or null, "sides": 1 or 2,
 "height": "to deck" or "above ceiling" or the text shown, "fire_rating": "", "insulation": "e.g. 3\" mineral wool or \"\"",
 "stc": "", "shaft_wall": false, "furring": false,
 "head_seal": "fire" (fire-rated sealant / firestop caulking at the top and bottom of the wall) | "smoke" (smoke sealant / acoustical-smoke sealant) | "" — as the entry lists it. Schedules often DON'T list it:
   assume "fire" for any fire-rated wall (an hour rating like 45 MIN / 1 HR / 2 HR, a UL / ULC design number such as U419 or W415, "fire separation"),
   and "smoke" for a smoke partition / smoke barrier that isn't fire-rated,
 For "fire_rating", give the rating even when it's only in the type mark or symbol (e.g. a tag "W3-1H" or a rating bubble) or implied by a UL / ULC design number — write it like "1 HR (ULC W415)".
 CEILINGS:
 "ceiling_type": "act" (lay-in acoustic tile) | "drywall_grid" (gypsum board on a drywall suspension grid) | "drywall_channel" (gypsum board on U-bar / carrying channel + furring channel hung on rods — the usual drywall ceiling; use this unless a drywall suspension grid is named) | "other",
 "tile_size": "2x2" or "2x4" or "", "tile_product": "e.g. USG Radar #2120, or \"\"", "grid": "e.g. 15/16\" white exposed tee, or \"\"",
 "ceiling_height": "e.g. 9'-0\" or \"\"",
 BOTH:
 "notes": "anything important not captured above",
 "variables": [{"label": "short name, e.g. Washroom board", "where": "where it applies, e.g. in washrooms",
                "kind": "swap" (a material is replaced there) | "add" (something extra there) | "note",
                "replaces": "the base material it replaces, e.g. 5/8\" Type X", "with": "what goes there instead / extra, e.g. 5/8\" Type X moisture resistant"}]}
Fill only the fields for its kind (walls or ceilings). Use "" or null when not stated. Do not invent items."""
FIND_TYPES_PROMPT = """This image is (part of) a construction drawing sheet. Find every WALL / PARTITION TYPE and every
CEILING TYPE that is DEFINED here, in whatever form the architect drew it: rows of a schedule table, entries of a
legend, or section details titled like "Partition Type C", "Wall Type 2", "Ceiling Type 1", "P3".
Do NOT include details that aren't types: column furring, partition heads, wall bases, bracing, backing, window or
door details, height tables, general notes.
For each type give a box around ALL of it — its title / mark, the drawing and every leader note that belongs to it —
as [x0, y0, x1, y1] in 0–1000 of this image (0,0 = top-left, 1000,1000 = bottom-right).
Return ONLY JSON, no prose:
{"types": [{"tag": "the mark exactly as written, e.g. C, 2, P-3", "kind": "wall" or "ceiling", "title": "the title as written", "box": [x0, y0, x1, y1]}],
 "notes_box": [x0, y0, x1, y1] of general partition / ceiling notes that apply to all types, or null}
If no types are defined in the image, return {"types": [], "notes_box": null}."""


SPEC_PROMPT = """You are reading pages of a construction SPECIFICATION (spec book sections or spec notes on drawings)
for a commercial drywall & acoustics contractor. List every PRODUCT REQUIREMENT that affects what we buy:
a required or basis-of-design brand / product, the acceptable manufacturers, and whether substitutions are allowed.
Only what is written on these pages — never add a manufacturer that isn't named in the text.
Return ONLY JSON, no prose:
{"items": [{"category": "gypsum_board" | "steel_framing" | "act_tile" | "ceiling_grid" | "insulation" | "fire_sealant" | "acoustic_sealant" | "joint_compound" | "other",
            "product": "e.g. 5/8\" Type X gypsum board, or 362S125-33 stud",
            "basis_of_design": "brand + product exactly as written, or \"\"",
            "manufacturers": ["each acceptable manufacturer as written"],
            "substitutions": true (\"or approved equal\" / equivalent allowed) | false (\"no substitutions\" / sole source) | null (not stated),
            "section": "the section number, e.g. 09 29 00", "source": "the page label it came from",
            "quote": "the few words that state it (under 25 words)"}]}
Skip products of other trades (see the scope below). If the pages name no products for our work, return {"items": []}."""


CHAT_PROMPT = """You are the assistant inside Vanguard Takeoff, a drywall & ceilings takeoff app used by estimators at
Vanguard Drywall & Acoustics. You can answer questions about this project's takeoff and PROPOSE changes to its
assemblies. Changes are only proposals: the estimator sees each one and applies it. Be brief and concrete.
Reply with ONLY one JSON object, no prose outside it:
{"reply": "what you say to the estimator (plain text, short)",
 "actions": [ ...zero or more of: ...
   {"type": "create_assembly", "tag": "W9", "measure": "wall"|"area"|"line"|"count", "base": "an existing or pre-made tag to start from, or \"\"",
    "description": "...", "category": "...", ...any fields below},
   {"type": "update_assembly", "tag": "W2", "set": {...fields below, and "new_tag" to rename}},
   {"type": "add_material", "tag": "W2", "name": "Resilient channel 25ga (12' pc)", "per": 7.5, "basis": "area"|"linear"|"count"|"perimeter", "unit": "pc"},
   {"type": "remove_material", "tag": "W2", "name": "part of the material's name"},
   {"type": "add_variable", "tag": "W2", "label": "Washroom board", "where": "in washrooms", "kind": "swap"|"add"|"note", "replaces": "5/8\" Type X", "with": "5/8\" Type X MR", "share_pct": 0},
   {"type": "delete_assembly", "tag": "W9"}]}
Assembly fields: height_ft (framing height), stud_size (e.g. 3-5/8\"; steel sizes, so 2x4 -> 3-5/8\", 2x6 -> 6\"), stud_gauge (e.g. 20ga), stud_oc_in (12|16|19.2|24),
board (e.g. 5/8\" Type X), board_layers (per side, 1-3), board_sides (1|2), insul_type (""|"batt"|"mineral_wool"|"sound"),
insul_height_ft, board_to ("deck"|"ceiling"|"custom"), ceiling_height_ft, board_above_ceiling_ft, board_height_ft,
fire_rated (true|false), waste_pct, description.
"per" means: one unit of the material covers this many SF (area), LF (linear) or EA (count) of the assembly.
Only use tags that exist (listed below) for update/add/remove/delete. Never invent quantities you weren't given.
If the estimator only asks a question, answer it and return "actions": []."""
SCHEDULE_TEXT_NOTE = """
The schedule below was extracted from the drawing's text layer: the table layout is gone, so each
wall type usually appears as its title line, its mark on its own line, then its layers as bullet lines.
Metric sizes are fine (e.g. 92mm studs at 400mm o.c. -> stud_size "92mm", stud_oc 16; 600mm o.c. -> 24).
Include exterior wall types too; skip roof, floor and ceiling assemblies."""
NOTES_PROMPT = """You are helping a commercial DRYWALL contractor decide its scope from construction drawing notes.
The text below is the notes, legends and keynotes from the drawings (table layout is lost).
Answer ONLY with one JSON object, no prose, no markdown:
{"existing_walls_in_scope": "yes" | "no" | "unclear",
 "reason": "one sentence quoting or paraphrasing the note that decides it",
 "existing_style": "how the legend says existing walls are drawn (e.g. 'screened/grey', 'hatched', 'dashed'), or \"\"",
 "wall_types": [
   {"tag": "the wall type mark exactly as shown (e.g. 'WP-1')",
    "typical": true if the schedule or notes make it the default/typical wall ("TYPICAL PARTITION", "UNLESS OTHERWISE NOTED", "ALL PARTITIONS TO BE…"), else false,
    "condition": "none" | "pocket_door" | "plumbing" | "corridor" | "rated" | "exterior" | "furring" | "shaft" | "demising" | "other",
    "condition_text": "where it applies, as written (e.g. 'AT POCKET DOOR LOCATIONS'), or \"\"",
    "stud_in": stud depth in inches as a number (3-5/8" -> 3.625, 92mm -> 3.625, 6" -> 6), or null,
    "board_in": board thickness in inches (1/2" -> 0.5, 5/8" -> 0.625, 16mm -> 0.625), or null,
    "layers_per_side": number of board layers on each finished side, or null,
    "sides": 2 for both sides boarded, 1 for one side (furring/liner), or null,
    "overall_in": the total wall thickness in inches if the schedule states it, else null}],
 "legend": [
   {"label": "the legend entry's text exactly as written (e.g. 'EXISTING WALL TO REMAIN')",
    "meaning": "new_wall" | "existing_wall" | "demo_wall" | "rated_wall" | "wall_tag" | "door_tag" | "keynote" | "room_tag" | "window_tag" | "other",
    "rating": "fire rating for a rated wall style (e.g. '1 HR'), else \"\"",
    "prefix": "for a tag symbol: the letters its marks start with (e.g. 'D' for door tags D1, D2), else \"\""}],
 "notes": [
   {"mark": "keynote number/letter exactly as shown, or \"\" for a general note",
    "text": "the note, shortened to one line",
    "action": "fur_existing" | "patch_repair" | "new_board_on_existing" | "include_existing" | "exclude" | "demo" | "new_work" | "info",
    "applies_to": "what it applies to (e.g. 'existing exterior walls', 'columns')",
    "rooms": ["room names or numbers the note names, exactly as written"],
    "wall_type": "wall type tag the note calls for (e.g. 'F1', 'WP-2'), or \"\""}]}
For "wall_types", list every wall/partition type in the schedule or wall legend with its build-up; mark the one
the drawings treat as typical / default (used where a wall is not tagged).
For "legend", list the symbol / wall legend entries: wall line styles (new, existing, demolished, rated) and
tag symbols (wall type tags, door tags, keynotes, room tags), so the wall finder can tell them apart.
List only notes that change what drywall work is done to WALLS: work on existing walls (furring, patching,
new board, skim), existing walls excluded or by others, demolition, or new walls the plan doesn't tag.
Skip notes about doors, MEP, flooring, millwork and general conditions. Do not invent notes."""
REVIEW_RUNS_PROMPT = """This image is a grid of numbered tiles cut from a commercial construction floor plan.
In each tile, ONE candidate wall run found by software is highlighted with a translucent MAGENTA band.
Judge only the highlighted run in each tile:
- "wall": true if it is a real wall or partition (two parallel lines a wall-thickness apart, often hatched or filled);
  false if it is something else: casework/counter/millwork, door frame or swing, window, column, equipment,
  furniture, plumbing fixture, stair, dimension or annotation line, title block or table border.
- "status": "new", "existing", "demo" or "unknown" — existing walls are usually drawn lighter/screened/greyed
  or with a different hatch than new ones; demolished ones dashed.
- "tag": a wall type tag (e.g. "WP-2", "P1") that clearly points at this run, else "".
- "confidence": 0 to 1.
- "why": a few words.
Answer ONLY with a JSON array, one object per tile, e.g. [{"n": 1, "wall": true, "status": "new", "tag": "", "confidence": 0.8, "why": "double line partition"}]."""
REVIEW_CEILINGS_PROMPT = """This image is a grid of numbered tiles cut from a REFLECTED CEILING PLAN (RCP) of a commercial building.
In each tile ONE room is outlined in TEAL; judge only the ceiling inside that outline:
- "ceiling": "grid" for a suspended lay-in / acoustic tile (ACT) ceiling — a regular grid of squares or rectangles,
  usually with light fixtures and diffusers sitting in grid cells; "gypsum" for a drywall/GWB ceiling or soffit
  (plain, no grid, often with only pot lights); "open" for open to structure / exposed deck; "other" if unsure or not a room.
- "tile": "2x2" or "2x4" for a grid ceiling (2x4 cells are twice as long as they are wide), else "".
- "bulkhead": true if part of the outlined room is a gypsum bulkhead/soffit band (no grid) inside or along the grid.
- "height": the ceiling height written in the room's ceiling tag (e.g. "9'-0\""), else "".
- "confidence": 0 to 1.  "why": a few words.
Answer ONLY with a JSON array, one object per tile, e.g. [{"n": 1, "ceiling": "grid", "tile": "2x2", "bulkhead": false, "height": "9'-0\"", "confidence": 0.85, "why": "2x2 grid with troffers"}]."""
EMAIL_KEYS = ("smtp_host", "smtp_port", "smtp_user", "smtp_password", "smtp_from", "public_url")
FBM_KEYS = ("fbm_username", "fbm_password", "fbm_list", "fbm_daily", "fbm_daily_hour")
BC_KEYS = ("bc_username", "bc_password", "bc_auto", "bc_every")
INVITE_DAYS = 7
MAX_JSON = 64 * 1024 * 1024        # takeoff payload / library JSON
MAX_PDF = 1024 * 1024 * 1024       # 1 GB per plan file
MIN_PASSWORD = 8
COOKIE = "vt_session"
LIBRARY_KINDS = {"templates", "materials", "stamps"}
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

SCHEMA = """
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL COLLATE NOCASE, name TEXT NOT NULL,
  pw TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user', active INTEGER NOT NULL DEFAULT 1,
  created_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS invites (
  token_hash TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE, role TEXT NOT NULL,
  created_by INTEGER NOT NULL, created_at REAL NOT NULL, expires_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, created_by INTEGER NOT NULL,
  created_at REAL NOT NULL, updated_at REAL NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS project_data (
  project_id TEXT PRIMARY KEY, version INTEGER NOT NULL, json TEXT NOT NULL,
  updated_at REAL NOT NULL, updated_by INTEGER);
CREATE TABLE IF NOT EXISTS pdfs (
  project_id TEXT NOT NULL, name TEXT NOT NULL, hash TEXT NOT NULL, rev INTEGER NOT NULL,
  size INTEGER NOT NULL, ts REAL NOT NULL, PRIMARY KEY (project_id, name));
CREATE TABLE IF NOT EXISTS pdf_revs (
  project_id TEXT NOT NULL, name TEXT NOT NULL, rev INTEGER NOT NULL, hash TEXT NOT NULL,
  ts REAL NOT NULL, PRIMARY KEY (project_id, name, rev));
CREATE TABLE IF NOT EXISTS library (kind TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_log (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, user_id INTEGER, image_hash TEXT, model TEXT,
  raw TEXT, result TEXT, final TEXT, ms INTEGER, created_at REAL NOT NULL, reviewed_at REAL);
CREATE TABLE IF NOT EXISTS wall_decisions (
  id INTEGER PRIMARY KEY, user_id INTEGER, project TEXT, sheet TEXT, feature_version INTEGER NOT NULL,
  f TEXT NOT NULL, y INTEGER NOT NULL, p REAL, tag TEXT, created_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS resets (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS project_specs (
  project_id TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS bc_invites (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, trade TEXT, client TEXT, city TEXT, due TEXT, invited TEXT,
  state TEXT NOT NULL, project_id TEXT, files INTEGER NOT NULL DEFAULT 0, note TEXT,
  seen_at REAL NOT NULL, imported_at REAL);
CREATE TABLE IF NOT EXISTS project_prep (
  project_id TEXT PRIMARY KEY, state TEXT NOT NULL, source TEXT, summary TEXT, updated_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS proposals (
  project_id TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at REAL NOT NULL, updated_by INTEGER);
"""
INDUSTRIES = ("multi_family", "commercial", "industrial", "institutional")
POSITIONS_MAX = 60
# the proposal letterhead; the terms (rate, validity, markup, tax, notes,
# exclusions) are set on each proposal
COMPANY_KEYS = ("company_name", "company_address", "company_phone", "company_email", "company_web", "company_logo")


# ── passwords & tokens ──────────────────────────────────────────────────────
def hash_password(pw: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(pw.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${dk.hex()}"


def check_password(pw: str, stored: str) -> bool:
    try:
        _, salt, dk = stored.split("$")
        got = hashlib.scrypt(pw.encode(), salt=bytes.fromhex(salt), n=2 ** 14, r=8, p=1, dklen=32)
        return hmac.compare_digest(got.hex(), dk)
    except (ValueError, TypeError):
        return False


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class LoginLimiter:
    """5 failed logins per email+IP → locked for 15 minutes."""
    def __init__(self):
        self.lock = threading.Lock()
        self.fails: dict[str, list[float]] = {}

    def blocked(self, key: str) -> bool:
        with self.lock:
            now = time.time()
            recent = [t for t in self.fails.get(key, []) if now - t < 900]
            self.fails[key] = recent
            return len(recent) >= 5

    def fail(self, key: str):
        with self.lock:
            self.fails.setdefault(key, []).append(time.time())

    def clear(self, key: str):
        with self.lock:
            self.fails.pop(key, None)


# ── email ───────────────────────────────────────────────────────────────────
def get_settings(c) -> dict:
    return {r["key"]: r["value"] for r in c.execute("SELECT key, value FROM settings")}


def email_ready(cfg: dict) -> bool:
    return bool(cfg.get("smtp_host") and cfg.get("smtp_user") and cfg.get("smtp_password"))


def send_mail(cfg: dict, to: str, subject: str, text: str, html: str | None = None) -> None:
    """Send one message through the configured SMTP mailbox. Raises on failure."""
    host = cfg["smtp_host"]
    port = int(cfg.get("smtp_port") or 465)
    user, password = cfg["smtp_user"], cfg["smtp_password"]
    name, addr = parseaddr(cfg.get("smtp_from") or user)
    msg = EmailMessage()
    msg["From"] = formataddr((name or "Vanguard Takeoff", addr or user))
    msg["To"] = to
    msg["Subject"] = subject
    msg.set_content(text)
    if html:
        msg.add_alternative(html, subtype="html")
    ctx = ssl.create_default_context()
    if port == 465:
        with smtplib.SMTP_SSL(host, port, context=ctx, timeout=20) as s:
            s.login(user, password)
            s.send_message(msg)
    else:
        with smtplib.SMTP(host, port, timeout=20) as s:
            s.starttls(context=ctx)
            s.login(user, password)
            s.send_message(msg)


# ── AI (any OpenAI-compatible endpoint: vLLM on a RunPod Pod or Serverless) ──
def ai_ready(cfg: dict) -> bool:
    return bool(cfg.get("ai_base_url"))


WALL_AUTO_TRAIN = 300          # retrain on its own after this many new reviews
WALL_TRAINING = threading.Event()


def wall_model_status(c) -> dict:
    cfg = get_settings(c)
    model = None
    if cfg.get("wall_model"):
        try:
            model = json.loads(cfg["wall_model"])
        except ValueError:
            model = None
    total = c.execute("SELECT COUNT(*) FROM wall_decisions").fetchone()[0]
    since = c.execute("SELECT COUNT(*) FROM wall_decisions WHERE id > ?", (int(cfg.get("wall_model_last_id") or 0),)).fetchone()[0]
    return {"model": model, "decisions": total, "since_train": since, "training": WALL_TRAINING.is_set()}


def train_wall_model(c) -> dict:
    import wallmodel
    last = c.execute("SELECT MAX(id) FROM wall_decisions").fetchone()[0] or 0
    rows = [{"f": json.loads(r["f"]), "y": r["y"], "sheet": f'{r["project"]}|{r["sheet"]}'}
            for r in c.execute("SELECT f, y, project, sheet FROM wall_decisions WHERE feature_version=? ORDER BY id DESC LIMIT ?",
                               (wallmodel.FEATURE_VERSION, wallmodel.MAX_ROWS))][::-1]
    model = wallmodel.train(rows, wallmodel.FEATURE_NAMES)
    for k, v in (("wall_model", json.dumps(model, separators=(",", ":"))), ("wall_model_last_id", str(last))):
        c.execute("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v))
    return model


def normalize_ai_url(url: str) -> str:
    """Forgive the usual paste slips: trailing slashes, a pasted /models or
    /chat/completions, and a missing /v1 on a bare vLLM host (RunPod Pod links
    come without it). Serverless addresses already end in /openai/v1."""
    from urllib.parse import urlsplit, urlunsplit
    u = url.strip().rstrip("/")
    for tail in ("/chat/completions", "/completions", "/models"):
        if u.endswith(tail):
            u = u[: -len(tail)].rstrip("/")
    parts = urlsplit(u)
    if parts.path in ("", "/"):
        u = urlunsplit((parts.scheme, parts.netloc, "/v1", "", ""))
    return u


def runpod_job_base(cfg: dict) -> str | None:
    """https://api.runpod.ai/v2/<endpoint> for a RunPod Serverless address
    (…/v2/<endpoint>/openai/v1), else None."""
    m = re.match(r"^(https?://[^/]+/v2/[A-Za-z0-9_-]+)/openai/v1/?$", normalize_ai_url(cfg.get("ai_base_url") or ""))
    return m.group(1) if m else None


def is_serverless(cfg: dict) -> bool:
    """RunPod Serverless: workers start on demand, so a request may wait out a cold
    start (minutes on a new endpoint, while it downloads the model)."""
    return runpod_job_base(cfg) is not None


def runpod_job(cfg: dict, path: str, body: dict | None, timeout: int) -> dict:
    """An OpenAI-style call as a RunPod job: POST /run with the route and body, then
    poll /status until it finishes. A cold start can take minutes; holding one HTTP
    request open that long through RunPod's /openai proxy gets cut by Cloudflare
    (502/524), a job never does."""
    import urllib.request
    import urllib.error
    base = runpod_job_base(cfg)
    headers = {"Content-Type": "application/json", "Accept": "application/json",
               "User-Agent": "VanguardTakeoff/1.0 (+https://takeoff.vanguarddrywall.ca)",
               **({"Authorization": f"Bearer {cfg['ai_api_key']}"} if cfg.get("ai_api_key") else {})}

    def call(url, data=None):
        req = urllib.request.Request(url, data=json.dumps(data).encode() if data is not None else None,
                                     method="POST" if data is not None else "GET", headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                return json.loads(res.read() or b"{}")
        except urllib.error.HTTPError as e:
            detail = e.read()[:300].decode("utf-8", "replace")
            if e.code in (401, 403):
                raise ApiError(502, "RunPod refused the API key. Use a RunPod API key (Settings → API Keys) in Team → AI settings.")
            if e.code == 404:
                raise ApiError(502, "RunPod doesn't know that endpoint ID. Check the address: https://api.runpod.ai/v2/ENDPOINT-ID/openai/v1")
            raise ApiError(502, f"RunPod answered {e.code}: {detail or e.reason}")
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise ApiError(502, f"Couldn't reach RunPod ({getattr(e, 'reason', e)}).")

    job = call(f"{base}/run", {"input": {"openai_route": "/v1" + path, "openai_input": body or {}}})
    jid = job.get("id")
    if not jid:
        raise ApiError(502, f"RunPod didn't accept the job: {str(job)[:200]}")
    deadline = time.time() + timeout
    delay = 1.0
    while True:
        st = call(f"{base}/status/{jid}")
        status = st.get("status")
        if status == "COMPLETED":
            out = st.get("output")
            # the worker yields its answer: usually [ {…completion…} ], sometimes the dict or a JSON string
            if isinstance(out, list):
                out = next((o for o in out if isinstance(o, dict)), out[0] if out else {})
            if isinstance(out, str):
                try:
                    out = json.loads(out)
                except ValueError:
                    out = {"choices": [{"message": {"content": out}}]}
            if isinstance(out, dict) and out.get("error"):
                raise ApiError(400, f"The AI server answered: {str(out['error'])[:300]}")
            return out if isinstance(out, dict) else {}
        if status in ("FAILED", "CANCELLED", "TIMED_OUT"):
            err = str(st.get("error") or status)
            if "not a multimodal model" in err:
                raise ApiError(400, "The model on your AI server reads text only, not pictures.")
            raise ApiError(502, f"The AI job {status.lower().replace('_', ' ')}: {err[:300]}")
        if time.time() > deadline:
            try:
                call(f"{base}/cancel/{jid}", {})
            except ApiError:
                pass
            raise ApiError(504, "The AI is still starting up — a new or long-idle RunPod Serverless endpoint loads the model first "
                                "(the very first start downloads it, up to ~10 minutes). Watch the endpoint's logs and try again once it's ready.")
        time.sleep(delay)
        delay = min(3.0, delay * 1.3)


AI_TIMEOUT_SERVERLESS = 900   # a brand-new endpoint downloads ~17 GB before its first answer


def read_sse_chat(res) -> dict:
    """An OpenAI-style streamed chat answer (server-sent events) → the same shape
    as a plain answer: {"choices": [{"message": {"content": ...}, "finish_reason": ...}], "usage": ...}."""
    parts, finish, usage, model = [], None, None, None
    for raw in res:
        line = raw.decode("utf-8", "replace").strip()
        if not line.startswith("data:"):
            continue
        chunk = line[5:].strip()
        if chunk == "[DONE]":
            break
        try:
            ev = json.loads(chunk)
        except ValueError:
            continue
        if ev.get("error"):
            raise ApiError(502, f"The AI server stopped with an error: {str(ev['error'])[:200]}")
        model = ev.get("model") or model
        usage = ev.get("usage") or usage
        for ch in ev.get("choices") or []:
            delta = ch.get("delta") or {}
            if delta.get("content"):
                parts.append(delta["content"])
            finish = ch.get("finish_reason") or finish
    return {"model": model, "choices": [{"index": 0, "message": {"role": "assistant", "content": "".join(parts)}, "finish_reason": finish}],
            **({"usage": usage} if usage else {})}


def ai_thinking(cfg: dict) -> bool:
    """Let thinking models (Qwen 3.5, Gemma 4…) reason before answering — on unless turned off."""
    return str(cfg.get("ai_thinking", "1")).strip().lower() not in ("0", "false", "off", "no")


def answer_of(out: dict) -> tuple[str, str | None]:
    ch = (out.get("choices") or [{}])[0]
    content = (ch.get("message") or {}).get("content") or ""
    if isinstance(content, list):
        content = "".join(part.get("text", "") for part in content if isinstance(part, dict))
    return content, ch.get("finish_reason")


def ai_request(cfg: dict, path: str, body: dict | None = None, timeout: int = AI_TIMEOUT) -> dict:
    """Every AI job asks with thinking off (chat_template_kwargs). With the
    thinking setting on, it's turned back on here with room added for the
    reasoning; if the reasoning still runs out of room (no answer left) or the
    server refuses the bigger request, the job is asked again straight."""
    quick = body is not None and (body.get("chat_template_kwargs") or {}).get("enable_thinking") is False
    if not (quick and ai_thinking(cfg)) or is_serverless(cfg):
        return ai_send(cfg, path, body, timeout)
    think = {**body, "chat_template_kwargs": {**body["chat_template_kwargs"], "enable_thinking": True}}
    if think.get("max_tokens"):
        think["max_tokens"] = int(think["max_tokens"]) + THINK_EXTRA
    try:
        out = ai_send(cfg, path, think, timeout)
    except ApiError as e:
        # refused (e.g. the bigger answer doesn't fit the context window) → ask straight;
        # an unreachable server is reported as is, not waited on twice
        if not (e.status == 400 or re.match(r"The AI server answered 4\d\d", e.message)):
            raise
        return ai_send(cfg, path, body, timeout)
    content, finish = answer_of(out)
    if content.strip() or finish != "length":
        return out
    return ai_send(cfg, path, body, timeout)


def ai_send(cfg: dict, path: str, body: dict | None = None, timeout: int = AI_TIMEOUT) -> dict:
    out = ai_send_raw(cfg, path, body, timeout)
    # reasoning that came back inside the answer (servers without a reasoning
    # parser) is dropped here, so every job sees just the answer
    for ch in (out.get("choices") or []) if isinstance(out, dict) else []:
        msg = ch.get("message") or {}
        t = msg.get("content")
        if isinstance(t, str) and ("<think>" in t or "</think>" in t):
            t = re.sub(r"<think>.*?</think>", "", t, flags=re.S)
            t = re.sub(r"^.*?</think>", "", t, flags=re.S)       # opening tag in the template
            t = re.sub(r"<think>.*$", "", t, flags=re.S)         # cut off mid-thought
            msg["content"] = t.strip()
    return out


def ai_send_raw(cfg: dict, path: str, body: dict | None = None, timeout: int = AI_TIMEOUT) -> dict:
    ind = ctx_industry()
    if ind and body and isinstance(body.get("messages"), list) and body["messages"]:
        note = (f"Context: this drawing set is a {INDUSTRY_LABELS.get(ind, ind).lower()} project "
                "(typical assemblies, ceilings and finishes for that kind of building apply).")
        body = {**body, "messages": [{"role": "system", "content": note}] + list(body["messages"])}
    """GET/POST JSON to the configured endpoint, e.g. https://<pod>-8000.proxy.runpod.net/v1"""
    import urllib.request
    import urllib.error
    serverless = is_serverless(cfg)
    if serverless:
        # RunPod Serverless: go through its job queue, never one long-held request
        return runpod_job(cfg, path, body, max(timeout, AI_TIMEOUT_SERVERLESS if body is not None else 300))
    url = normalize_ai_url(cfg["ai_base_url"]) + path
    # Thinking off: llama.cpp / vLLM read chat_template_kwargs, but Ollama's
    # /v1 ignores that and only honours the standard reasoning_effort "none" —
    # without it a thinking model (Qwen 3.5, Gemma 4…) spends the whole answer
    # budget thinking and comes back empty. A server that refuses the field
    # gets the request again without it.
    added_effort = False
    if (body is not None and (body.get("chat_template_kwargs") or {}).get("enable_thinking") is False
            and "reasoning_effort" not in body and "googleapis.com" not in url):
        body = {**body, "reasoning_effort": "none"}
        added_effort = True
    # Hosted APIs (Gemini, OpenAI, OpenRouter…) refuse llama.cpp / vLLM-only
    # fields; Gemini also always "thinks", which counts against max_tokens —
    # keep it brief and leave room for the answer itself.
    if body is not None and not re.search(r"localhost|127\.0\.0\.1|runpod|vanguardai|:11434|:8000", url, re.I):
        body = {k: v for k, v in body.items() if k != "chat_template_kwargs"}
        if "generativelanguage.googleapis.com" in url or "aiplatform.googleapis.com" in url:
            body.setdefault("reasoning_effort", "low")
            if body.get("max_tokens"):
                body["max_tokens"] = int(body["max_tokens"]) + 2048
    # Chat answers are streamed and put back together here: a server behind a
    # Cloudflare tunnel (or any proxy) drops a request that sends nothing for
    # ~100 s, and a long schedule read on a small GPU takes longer than that.
    stream = body is not None and path == "/chat/completions" and not body.get("stream")
    if stream:
        body = {**body, "stream": True}
    def send(b):
        data = json.dumps(b).encode() if b is not None else None
        req = urllib.request.Request(url, data=data, method="POST" if b is not None else "GET",
                                     # RunPod's proxy sits behind Cloudflare, which refuses Python's default
                                     # "Python-urllib" signature with Error 1010 — name ourselves instead.
                                     headers={"Content-Type": "application/json", "Accept": "application/json",
                                              "User-Agent": "VanguardTakeoff/1.0 (+https://takeoff.vanguarddrywall.ca)",
                                              **({"Authorization": f"Bearer {cfg['ai_api_key']}"} if cfg.get("ai_api_key") else {})})
        with urllib.request.urlopen(req, timeout=timeout) as res:
            if stream and "text/event-stream" in (res.headers.get("Content-Type") or ""):
                return read_sse_chat(res)
            return json.loads(res.read() or b"{}")
    try:
        try:
            return send(body)
        except urllib.error.HTTPError as e:
            if not (added_effort and e.code in (400, 422)):
                raise
            detail = e.read()[:300].decode("utf-8", "replace")
            if "reasoning" not in detail.lower():
                raise urllib.error.HTTPError(e.url, e.code, e.reason, e.headers, io.BytesIO(detail.encode())) from None
            return send({k: v for k, v in body.items() if k != "reasoning_effort"})
    except urllib.error.HTTPError as e:
        detail = e.read()[:300].decode("utf-8", "replace")
        if e.code == 404 and "Jupyter" in detail:
            raise ApiError(502, "That address is the Pod's Jupyter notebook (port 8888). Use the port 8000 link: https://POD-ID-8000.proxy.runpod.net/v1")
        if e.code == 400 and "not a multimodal model" in detail:
            raise ApiError(400, "The model on your AI server reads text only, not pictures. Send the schedule's text instead, or switch the Pod to a vision model (e.g. Qwen/Qwen3-VL-8B-Instruct).")
        if e.code == 404 and path == "/models":
            raise ApiError(502, f"The AI server has nothing at {url}. Check the address ends in /v1 and that vLLM is running on port 8000.")
        raise ApiError(502, f"The AI server answered {e.code}: {detail or e.reason}")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        reason = getattr(e, "reason", e)
        if serverless and "timed out" in str(reason).lower():
            raise ApiError(504, "The AI is still starting up — a new or long-idle RunPod Serverless endpoint loads the model first "
                                "(the very first start downloads it, up to ~10 minutes). Watch the endpoint's logs and try again once it's ready.")
        raise ApiError(502, f"Couldn't reach the AI server ({reason}). " + ("Check the endpoint ID and your RunPod API key." if serverless else "Is the Pod running?"))


# Keep-warm: the app pings while someone is working so a RunPod Serverless
# worker stays up (with the endpoint's Idle Timeout ≥ the ping interval). One
# ping at a time for everyone; a ping that is still waiting out a cold start
# reports "starting".
AI_WARM = {"state": "unknown", "at": 0.0, "busy": False, "error": "", "ms": 0}
# ── myFBM price sync ─────────────────────────────────────────────────────
# scripts/fbm_sync.mjs signs in to myfbm.com in a headless Chromium (installed
# by `python3 takeoff.py fbm-setup` into ./fbm) and prints the saved list's
# items. One run at a time; its progress lines feed FBM_JOB, which the app
# polls. A sign-in code typed in the app is handed over through fbm/code.txt.
FBM_HOME = Path(__file__).resolve().parent.parent / "fbm"
FBM_SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "fbm_sync.mjs"
FBM_LOCK = threading.Lock()
FBM_JOB: dict = {"state": "idle"}


def fbm_ready() -> str:
    """Empty when the browser is installed, else what to run."""
    if not (FBM_HOME / "node_modules" / "playwright").exists():
        return "The myFBM browser isn't installed on the server yet. Run: python3 takeoff.py fbm-setup"
    return ""


def fbm_node() -> str:
    try:
        n = (FBM_HOME / "node-path").read_text().strip()
        if n and Path(n).exists():
            return n
    except OSError:
        pass
    return shutil.which("node") or "node"


def fbm_start(cfg: dict, mode: str = "list", queries: list | None = None, on_done=None, auto: bool = False) -> dict:
    """mode "list": read the saved list; "search": one product search per
    {id, q} in queries (materials the list doesn't have)."""
    import subprocess
    with FBM_LOCK:
        if FBM_JOB.get("state") in ("running", "needs_code"):
            return dict(FBM_JOB)
        FBM_JOB.clear()
        FBM_JOB.update({"state": "running", "step": "Starting", "started": time.time(), "mode": mode, "auto": auto,
                        **({"results": {}, "total": len(queries or [])} if mode == "search" else {})})
    env = {**os.environ, "FBM_HOME": str(FBM_HOME), "FBM_USER": cfg.get("fbm_username", ""),
           "FBM_PASS": cfg.get("fbm_password", ""), "FBM_LIST": cfg.get("fbm_list", "")}
    if mode == "search":
        qf = FBM_HOME / "queries.json"
        qf.write_text(json.dumps(queries or []))
        env.update({"FBM_MODE": "search", "FBM_QUERIES_FILE": str(qf)})

    def run():
        try:
            import tempfile
            errf = tempfile.TemporaryFile(mode="w+")   # not a pipe: Chrome's chatter could fill it and stall the reader
            proc = subprocess.Popen([fbm_node(), str(FBM_SCRIPT)], env=env, cwd=str(FBM_HOME),
                                    stdout=subprocess.PIPE, stderr=errf, text=True)
            deadline = time.time() + (600 + 15 * len(queries or []))
            for line in proc.stdout:
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                with FBM_LOCK:
                    if "step" in msg and len(msg) == 1:
                        FBM_JOB["step"] = msg["step"]
                    if msg.get("needs_code"):
                        FBM_JOB.update({"state": "needs_code", "prompt": msg.get("prompt", "")})
                    if msg.get("found"):
                        FBM_JOB.setdefault("results", {})[str(msg["found"].get("id"))] = msg["found"].get("items", [])
                    if msg.get("done"):
                        FBM_JOB.update({"state": "done", "finished": time.time(),
                                        **({"results": msg.get("results", {})} if mode == "search" else
                                           {"items": msg.get("items", []), "list": msg.get("list", ""), "lists": msg.get("lists", [])})})
                    if msg.get("error"):
                        FBM_JOB.update({"state": "error", "error": msg["error"], "lists": msg.get("lists", []),
                                        "failed_at": msg.get("step", ""), "finished": time.time()})
                if time.time() > deadline:
                    proc.kill()
                    break
            proc.wait(timeout=30)
            errf.seek(0)
            err = (errf.read() or "").strip()
            errf.close()
            with FBM_LOCK:
                if FBM_JOB.get("state") in ("running", "needs_code"):
                    FBM_JOB.update({"state": "error", "error": f"The myFBM reader stopped unexpectedly. {err[-400:]}".strip(),
                                    "finished": time.time()})
                final = dict(FBM_JOB)
            if on_done:
                on_done(final)
        except Exception as e:   # noqa: BLE001 — reported to the app
            with FBM_LOCK:
                FBM_JOB.update({"state": "error", "error": f"Couldn't start the myFBM reader ({type(e).__name__}: {e}).",
                                "finished": time.time()})

    threading.Thread(target=run, daemon=True).start()
    return dict(FBM_JOB)


def fbm_sync_templates(templates: list, by_id: dict) -> tuple[list, bool]:
    """Catalog prices into linked assembly lines (materialCatalog.js syncAssemblies)."""
    changed = False
    out = []
    for t in templates or []:
        lines, touched = [], False
        for line in (t.get("materials") or []):
            lm = by_id.get(line.get("lib_id")) if isinstance(line, dict) else None
            if not lm:
                lines.append(line)
                continue
            patch = {}
            for k in ("unit_cost", "sku", "manufacturer", "supplier"):
                if k not in lm or lm[k] is None:
                    continue
                if k == "unit_cost" and line.get("price_manual"):
                    continue
                v = lm[k]
                try:
                    if k == "unit_cost" and float(line.get("cost_factor") or 0) > 0:
                        v = round(float(lm["unit_cost"]) * float(line["cost_factor"]), 2)
                except (TypeError, ValueError):
                    pass
                if line.get(k) != v:
                    patch[k] = v
            if patch:
                touched = True
                line = {**line, **patch}
            lines.append(line)
        if touched:
            changed = True
            t = {**t, "materials": lines}
        out.append(t)
    return out, changed


# ── material-line formulas (web/src/lib/formula.js) ────────────────────────
FORMULA_VARS = ("SF", "BOARD_SF", "INSUL_SF", "LF", "TRACK_LF", "EA", "PERIM", "H", "DECK", "CEIL", "PLENUM", "LAYERS", "SIDES", "OC", "WASTE")
FORMULA_FUNCS = ("ceil", "floor", "round", "min", "max", "abs")
FORMULA_PROMPT = """You turn an estimator's plain-English description of how a construction material is figured into ONE formula for a commercial drywall takeoff app. The formula gives the number of units to buy (the app rounds up to whole units afterwards).

Use ONLY: numbers, + - * / ( ), the functions ceil floor round min max, and these quantities (all measured on the assembly):
  SF       measured area in square feet (walls: one face of wall, full height; ceilings: ceiling area)
  BOARD_SF area that gets drywall (walls: one face at the drywall height)
  INSUL_SF area that gets insulation
  LF       length in feet (walls: length of wall; linear items: run length)
  TRACK_LF wall length including over door openings (for track)
  EA       count of items
  PERIM    perimeter in feet of the measured ceiling/floor areas
  H        wall height or ceiling height in feet
  DECK     underside of deck/structure height in feet
  CEIL     finished ceiling height in feet
  PLENUM   DECK - CEIL in feet
  LAYERS   board layers per side
  SIDES    sides of the wall that get board
  OC       stud or channel spacing in INCHES
  WASTE    the assembly's waste percent (10 means 10%)

How to think about it:
- "every 2'" for a channel on a ceiling: rows at 2' spacing → SF / 2 feet of channel; divide by the stock length (from the material name, e.g. 12' pc → / 12).
- "every 4' x 4'" (hangers, rods, anchors): one per 16 SF → ceil(SF / 16).
- A rod or wire that runs from the deck down to the ceiling "with 1' extra": length each = PLENUM + 1; total pieces = hangers * (PLENUM + 1) / stock length.
- "one clip per rod": the same count as the rods (ceil(SF / 16)), not pieces of rod.
- Studs at spacing on walls: LF * 12 / OC (+10% if they say so). Track top and bottom: TRACK_LF * 2 / stock length.
- Board sheets: BOARD_SF * LAYERS * SIDES / sheet area (4x8 = 32, 4x10 = 40, 4x12 = 48) for walls; ceilings have one side.
- Add a percentage the estimator mentions (5% laps → * 1.05). Don't add waste they didn't mention.
- Write spacing in feet as feet and OC (inches) as inches: OC / 12 is feet.

Answer ONLY with JSON: {"formula": "...", "explanation": "one short plain sentence of what it computes"}"""


def formula_problem(f: str) -> str:
    """'' when the formula uses only what the app's evaluator accepts."""
    if not f:
        return "no formula"
    if not re.fullmatch(r"[0-9A-Za-z_+\-*/().,\s×÷−^%]+", f):
        return "it uses characters the app can't evaluate"
    for name in re.findall(r"[A-Za-z_][A-Za-z0-9_]*", f):
        if name.upper() not in FORMULA_VARS and name.lower() not in FORMULA_FUNCS:
            return f"'{name}' isn't one of the quantities"
    if f.count("(") != f.count(")"):
        return "its brackets don't match"
    return ""


# ── BuildingConnected bid board import ──────────────────────────────────
# scripts/bc_sync.mjs signs in to BuildingConnected in the same headless
# Chrome as the myFBM reader (its own profile), lists the bid board and
# downloads invites' drawings. Every invite seen is kept in bc_invites: the
# ones already there on the very first check are the "baseline" (imported only
# when someone asks); every invite after that is new and is imported on its
# own — a project with its PDFs (zips unpacked), queued for background prep.
BC_SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "bc_sync.mjs"
BC_LOCK = threading.Lock()
BC_JOB: dict = {"state": "idle"}
BC_PER_RUN = 6            # invites downloaded per check (the rest wait for the next)


def bc_set(app, **kv):
    c = app.db()
    try:
        for k, v in kv.items():
            c.execute("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, str(v)))
        c.commit()
    finally:
        c.close()


def bc_run(cfg: dict, mode: str, ids: list | None = None, out: Path | None = None):
    """Run the reader; yields its messages (progress kept in BC_JOB)."""
    import subprocess
    env = {**os.environ, "FBM_HOME": str(FBM_HOME), "BC_USER": cfg.get("bc_username", ""), "BC_PASS": cfg.get("bc_password", ""),
           "BC_MODE": mode, "BC_IDS": ",".join(ids or []), "BC_OUT": str(out or (FBM_HOME / "bc-downloads"))}
    import tempfile
    errf = tempfile.TemporaryFile(mode="w+")   # never a pipe: the browser's chatter would fill it and stall the reader
    proc = subprocess.Popen([fbm_node(), str(BC_SCRIPT)], env=env, cwd=str(FBM_HOME),
                            stdout=subprocess.PIPE, stderr=errf, text=True)
    deadline = time.time() + 600 + 1800 * len(ids or [])
    got_end = False
    for line in proc.stdout:
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        with BC_LOCK:
            if "step" in msg and len(msg) == 1:
                BC_JOB["step"] = msg["step"]
            if msg.get("needs_code"):
                BC_JOB.update({"state": "needs_code", "prompt": msg.get("prompt", "")})
            elif BC_JOB.get("state") == "needs_code" and "step" in msg:
                BC_JOB["state"] = "running"
        if msg.get("done") or msg.get("error"):
            got_end = True
        yield msg
        if time.time() > deadline:
            proc.kill()
            break
    proc.wait(timeout=30)
    errf.seek(0)
    err = (errf.read() or "").strip()
    errf.close()
    if not got_end:
        yield {"error": f"The BuildingConnected reader stopped unexpectedly. {err[-400:]}".strip()}


def bc_add_pdf(app, c, pid: str, name: str, src: Path, used: set) -> bool:
    """One PDF into the project (blob store + pdfs row), under a unique name."""
    size = src.stat().st_size
    if size <= 0 or size > MAX_PDF:
        return False
    h = hashlib.sha256()
    with open(src, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    digest = h.hexdigest()
    dest = app.blob_path(digest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not dest.exists():
        shutil.copyfile(src, dest)
    base = re.sub(r"\s+", " ", name).strip()[:180] or "drawings.pdf"
    if not base.lower().endswith(".pdf"):
        base += ".pdf"
    final, n = base, 2
    while final.lower() in used:
        final = f"{base[:-4]} ({n}).pdf"
        n += 1
    used.add(final.lower())
    c.execute("INSERT INTO pdfs VALUES (?,?,?,?,?,?)", (pid, final, digest, 1, size, time.time()))
    return True


def bc_import(app, inv: dict, owner: int) -> tuple[str, int, str]:
    """A downloaded invite → a new project with its PDFs. (project id, PDFs, note)"""
    import tempfile
    import zipfile
    folder = Path(inv.get("dir") or "")
    name = re.sub(r"\s+", " ", inv.get("name") or "BuildingConnected invite").strip()
    if inv.get("client"):
        name = f"{name} ({inv['client']})"
    c = app.db()
    try:
        pid = secrets.token_hex(8)
        now = time.time()
        c.execute("INSERT INTO projects (id, name, created_by, created_at, updated_at, deleted, industry) VALUES (?,?,?,?,?,0,?)",
                  (pid, name[:120], owner, now, now, ""))
        used: set = set()
        added, skipped = 0, list(inv.get("skipped") or [])
        for f in inv.get("files") or []:
            src = folder / f["path"]
            try:
                src.resolve().relative_to(folder.resolve())
            except ValueError:
                continue
            if not src.exists():
                continue
            label = f["path"].replace("\\", "/").replace("/", " - ")
            if src.suffix.lower() == ".zip":
                try:
                    with zipfile.ZipFile(src) as z:
                        total = 0
                        for zi in z.infolist():
                            if zi.is_dir() or not zi.filename.lower().endswith(".pdf") or "__MACOSX" in zi.filename:
                                continue
                            total += zi.file_size
                            if zi.file_size > MAX_PDF or total > 4 * MAX_PDF:
                                skipped.append({"name": zi.filename, "why": "too large"})
                                continue
                            with tempfile.NamedTemporaryFile(dir=str(folder), suffix=".pdf", delete=False) as tmp:
                                with z.open(zi) as zf:
                                    shutil.copyfileobj(zf, tmp, 1024 * 1024)
                            try:
                                inner = " - ".join(x for x in zi.filename.replace("\\", "/").split("/") if x not in ("", ".", ".."))
                                added += bc_add_pdf(app, c, pid, inner, Path(tmp.name), used)
                            finally:
                                os.unlink(tmp.name)
                except zipfile.BadZipFile:
                    skipped.append({"name": f["path"], "why": "damaged zip"})
            elif src.suffix.lower() == ".pdf":
                added += bc_add_pdf(app, c, pid, label, src, used)
        c.execute("INSERT INTO project_prep VALUES (?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET state=excluded.state, updated_at=excluded.updated_at",
                  (pid, "queued" if added else "nothing", "buildingconnected", json.dumps({"skipped": skipped[:40]}), now))
        c.commit()
    finally:
        c.close()
    shutil.rmtree(folder, ignore_errors=True)
    note = f"{added} PDF{'s' if added != 1 else ''}" + (f", {len(skipped)} other file{'s' if len(skipped) != 1 else ''} left out" if skipped else "")
    return pid, added, note


def bc_owner(app, cfg: dict) -> int:
    c = app.db()
    try:
        oid = int(cfg.get("bc_owner") or 0)
        if oid and c.execute("SELECT 1 FROM users WHERE id=?", (oid,)).fetchone():
            return oid
        r = c.execute("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1").fetchone()
        return r["id"] if r else 1
    finally:
        c.close()


def bc_start(app, only: list | None = None, auto: bool = False) -> dict:
    """Check the bid board (unless only: just import those invites), download
    the new invites' drawings and make them projects. One run at a time."""
    with BC_LOCK:
        if BC_JOB.get("state") in ("running", "needs_code"):
            return dict(BC_JOB)
        BC_JOB.clear()
        BC_JOB.update({"state": "running", "step": "Starting", "started": time.time(), "auto": auto, "imported": [], "new": 0})
    c = app.db()
    try:
        cfg = get_settings(c)
    finally:
        c.close()

    def finish(**kv):
        with BC_LOCK:
            BC_JOB.update({"finished": time.time(), **kv})
        bc_set(app, bc_last_run=time.time(), bc_last_error=kv.get("error", ""))

    def run():
        try:
            if not only:
                invites = None
                for msg in bc_run(cfg, "list"):
                    if msg.get("error"):
                        return finish(state="error", error=msg["error"])
                    if msg.get("done"):
                        invites = msg.get("invites") or []
                c = app.db()
                try:
                    first = not c.execute("SELECT 1 FROM bc_invites LIMIT 1").fetchone()
                    now, fresh = time.time(), 0
                    for iv in invites or []:
                        if not re.fullmatch(r"[0-9a-f]{24}", str(iv.get("id") or "")):
                            continue
                        known = c.execute("SELECT state FROM bc_invites WHERE id=?", (iv["id"],)).fetchone()
                        vals = (str(iv.get("name") or "")[:200], str(iv.get("trade") or "")[:120], str(iv.get("client") or "")[:160],
                                str(iv.get("city") or "")[:80], iv.get("due") or None, iv.get("invited") or None)
                        if known:
                            c.execute("UPDATE bc_invites SET name=?, trade=?, client=?, city=?, due=?, invited=? WHERE id=?", (*vals, iv["id"]))
                        else:
                            fresh += 0 if first else 1
                            c.execute("INSERT INTO bc_invites (id, name, trade, client, city, due, invited, state, seen_at) VALUES (?,?,?,?,?,?,?,?,?)",
                                      (iv["id"], *vals, "baseline" if first else "new", now))
                    c.commit()
                    queue = [r["id"] for r in c.execute("SELECT id FROM bc_invites WHERE state IN ('new','queued') ORDER BY seen_at LIMIT ?", (BC_PER_RUN,))]
                finally:
                    c.close()
                with BC_LOCK:
                    BC_JOB["new"] = fresh
                    BC_JOB["baseline"] = first
            else:
                queue = only[:BC_PER_RUN]
            if not queue:
                return finish(state="done")
            owner = bc_owner(app, cfg)
            for msg in bc_run(cfg, "download", queue):
                if msg.get("error"):
                    return finish(state="error", error=msg["error"])
                iv = msg.get("invite")
                if not iv:
                    continue
                c = app.db()
                try:
                    if iv.get("error"):
                        c.execute("UPDATE bc_invites SET state='failed', note=? WHERE id=?", (iv["error"][:300], iv["id"]))
                        c.commit()
                        continue
                finally:
                    c.close()
                pid, added, note = bc_import(app, iv, owner)
                c = app.db()
                try:
                    c.execute("UPDATE bc_invites SET state='imported', project_id=?, files=?, note=?, imported_at=? WHERE id=?",
                              (pid, added, note, time.time(), iv["id"]))
                    c.commit()
                finally:
                    c.close()
                with BC_LOCK:
                    BC_JOB["imported"].append({"id": iv["id"], "project_id": pid, "name": iv.get("name", ""), "pdfs": added})
                print(f"[takeoff] BuildingConnected: imported {iv.get('name', '')!r} — {note}", flush=True)
            finish(state="done")
        except Exception as e:   # noqa: BLE001 — reported to the app
            finish(state="error", error=f"The bid import failed ({type(e).__name__}: {e}).")

    threading.Thread(target=run, daemon=True).start()
    return dict(BC_JOB)


def bc_loop(app):
    """Checks the bid board on its own every bc_every minutes (Settings → BuildingConnected)."""
    time.sleep(90)
    while True:
        try:
            c = app.db()
            try:
                cfg = get_settings(c)
            finally:
                c.close()
            every = max(15, int(cfg.get("bc_every") or 60)) * 60
            due = (cfg.get("bc_auto") == "1" and cfg.get("bc_username") and cfg.get("bc_password") and not fbm_ready()
                   and time.time() - float(cfg.get("bc_last_run") or 0) >= every
                   and BC_JOB.get("state") not in ("running", "needs_code"))
            if due:
                bc_start(app, auto=True)
        except Exception as e:   # noqa: BLE001 — never stop the loop
            print(f"[takeoff] BuildingConnected check failed: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
        time.sleep(300)


def fbm_auto_apply(app, job: dict) -> dict:
    """A daily run's prices onto materials already linked to the same FBM item
    (fbm_sku, or the material's own SKU). Nothing new is linked or added:
    unmatched items are counted for the estimator to review."""
    today = time.strftime("%Y-%m-%d")
    report = {"at": time.time(), "updated": [], "unchanged": 0, "review": 0, "error": ""}
    if job.get("state") != "done":
        report["error"] = job.get("error") or "The daily myFBM read didn't finish."
        if job.get("state") == "needs_code" or "code" in report["error"].lower():
            report["error"] = "myFBM asked for a sign-in code. Run Update from myFBM once yourself (Materials) to enter it."
        return report
    c = app.db()
    try:
        row = c.execute("SELECT json FROM library WHERE kind='materials'").fetchone()
        lib = json.loads(row["json"]) if row else []
        if not isinstance(lib, list):
            lib = []
        norm = lambda v: re.sub(r"[^a-z0-9]+", " ", str(v or "").lower()).strip()
        by_fbm = {norm(m.get("fbm_sku")): i for i, m in enumerate(lib) if isinstance(m, dict) and m.get("fbm_sku")}
        by_sku = {norm(m.get("sku")): i for i, m in enumerate(lib) if isinstance(m, dict) and m.get("sku")}
        changed = False
        for it in job.get("items") or []:
            k = norm(it.get("sku"))
            i = by_fbm.get(k, by_sku.get(k))
            try:
                cost = round(float(it.get("unit_cost")), 2)
            except (TypeError, ValueError):
                continue
            if i is None:
                report["review"] += 1
                continue
            m = dict(lib[i])
            if not m.get("fbm_sku"):
                m["fbm_sku"] = str(it.get("sku"))
                changed = True
            try:
                old = float(m.get("unit_cost")) if m.get("unit_cost") not in (None, "") else None
            except (TypeError, ValueError):
                old = None
            if old is not None and abs(old - cost) < 0.005:
                report["unchanged"] += 1
                lib[i] = m
                continue
            m["unit_cost"] = cost
            m["cost_updated"] = today
            m["price_history"] = ([{"date": today, "cost": cost, "source": "myFBM (daily)"}] + list(m.get("price_history") or []))[:24]
            lib[i] = m
            changed = True
            report["updated"].append({"name": m.get("name", ""), "old": old, "new": cost})
        if changed:
            now = time.time()
            c.execute("INSERT INTO library VALUES ('materials',?,?) ON CONFLICT(kind) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at",
                      (json.dumps(lib), now))
            trow = c.execute("SELECT json FROM library WHERE kind='templates'").fetchone()
            if trow:
                tpl, tchanged = fbm_sync_templates(json.loads(trow["json"]) or [], {m.get("id"): m for m in lib if isinstance(m, dict)})
                if tchanged:
                    c.execute("UPDATE library SET json=?, updated_at=? WHERE kind='templates'", (json.dumps(tpl), now))
            c.commit()
    finally:
        c.close()
    return report


def fbm_daily_loop(app):
    """Once a day after the chosen hour (server time): read the list and
    apply prices to linked materials. Checked every 10 minutes."""
    while True:
        try:
            c = app.db()
            try:
                cfg = get_settings(c)
            finally:
                c.close()
            hour = int(cfg.get("fbm_daily_hour") or 5)
            today = time.strftime("%Y-%m-%d")
            due = (cfg.get("fbm_daily") == "1" and cfg.get("fbm_username") and cfg.get("fbm_password") and not fbm_ready()
                   and time.localtime().tm_hour >= hour and cfg.get("fbm_last_auto_day") != today
                   and FBM_JOB.get("state") not in ("running", "needs_code"))
            if due:
                def done(job, today=today):
                    rep_ = fbm_auto_apply(app, job)
                    c2 = app.db()
                    try:
                        for k, v in (("fbm_last_auto_day", today), ("fbm_last_report", json.dumps(rep_))):
                            c2.execute("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v))
                        c2.commit()
                    finally:
                        c2.close()
                    print(f"[takeoff] myFBM daily: {len(rep_['updated'])} prices updated, {rep_['review']} to review"
                          f"{' — ' + rep_['error'] if rep_['error'] else ''}", flush=True)
                fbm_start(cfg, "list", on_done=done, auto=True)
        except Exception as e:   # noqa: BLE001 — never stop the loop
            print(f"[takeoff] myFBM daily check failed: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
        time.sleep(600)


# The project a request was made from (X-Vanguard-Project): its industry goes
# into AI prompts as context and onto every ai_log / wall_decisions row, so the
# training data can be split by job type.
REQ_CTX = threading.local()
INDUSTRY_LABELS = {"multi_family": "Multi-family residential", "commercial": "Commercial",
                   "industrial": "Industrial", "institutional": "Institutional"}


def ctx_industry() -> str:
    return getattr(REQ_CTX, "industry", "") or ""


AI_WARM_LOCK = threading.Lock()
AI_WARM_FRESH = 40   # seconds: a ready ping this recent answers for everyone


def ai_warm(cfg: dict) -> dict:
    with AI_WARM_LOCK:
        now = time.time()
        if AI_WARM["busy"] or (AI_WARM["state"] == "ready" and now - AI_WARM["at"] < AI_WARM_FRESH):
            return {k: AI_WARM[k] for k in ("state", "at", "error", "ms")} | {"starting": AI_WARM["busy"]}
        AI_WARM["busy"] = True
        if AI_WARM["state"] != "ready":
            AI_WARM["state"] = "starting"

    def run():
        t0 = time.time()
        try:
            if is_serverless(cfg):
                model = cfg.get("ai_model") or ai_model(cfg)
                ai_request(cfg, "/chat/completions", {"model": model, "max_tokens": 1, "temperature": 0,
                                                      "chat_template_kwargs": {"enable_thinking": False},
                                                      "messages": [{"role": "user", "content": "ok"}]}, timeout=900)
            else:
                ai_request(cfg, "/models", timeout=30)
            state, err = "ready", ""
        except Exception as e:  # noqa: BLE001 — report, never raise from the pinger
            state, err = "offline", str(getattr(e, "message", e))[:200]
        with AI_WARM_LOCK:
            AI_WARM.update(state=state, at=time.time(), busy=False, error=err, ms=int((time.time() - t0) * 1000))

    threading.Thread(target=run, daemon=True).start()
    return {k: AI_WARM[k] for k in ("state", "at", "error", "ms")} | {"starting": True}


def ai_model(cfg: dict) -> str:
    if cfg.get("ai_model"):
        return cfg["ai_model"]
    models = ai_request(cfg, "/models", timeout=30).get("data") or []
    if not models:
        raise ApiError(502, "The AI server didn't list any models.")
    return models[0]["id"]


def ai_context_len(cfg: dict, model: str) -> int | None:
    """The served model's context window (vLLM lists max_model_len on /models);
    None when the server doesn't say. Serverless: not asked — /models would wait
    out a cold start just to report a number (set Max Model Length 16384)."""
    if is_serverless(cfg):
        return None
    try:
        for m_ in ai_request(cfg, "/models", timeout=30).get("data") or []:
            if m_.get("id") == model and m_.get("max_model_len"):
                return int(m_["max_model_len"])
    except ApiError:
        pass
    return None


def answer_budget(ctx: int | None, prompt_chars: int, has_image: bool, want: int = 8192) -> int:
    """Answer tokens that fit beside the prompt: ~3.2 characters a token for
    drawing text, ~1,500 tokens for a picture, and a margin for the chat template."""
    if not ctx:
        return want
    prompt = prompt_chars // 3 + (1500 if has_image else 0) + 300
    return max(512, min(want, ctx - prompt))


def extract_json_array(text: str):
    """Pull the JSON array out of a model reply (tolerates ```json fences and chatter)."""
    t = (text or "").strip()
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", t, flags=re.S)
    start, end = t.find("["), t.rfind("]")
    if start < 0 or end <= start:
        return None
    try:
        v = json.loads(t[start:end + 1])
    except json.JSONDecodeError:
        return None
    return v if isinstance(v, list) else None


def clean_wall_type(t: dict) -> dict:
    def num(v):
        try:
            f = float(v)
            return f if 0 < f < 40 else None
        except (TypeError, ValueError):
            return None
    stud, board, layers, sides, overall = num(t.get("stud_in")), num(t.get("board_in")), num(t.get("layers_per_side")), num(t.get("sides")), num(t.get("overall_in"))
    if overall is None and stud:
        # the finished thickness from the build-up: studs plus every layer of board
        overall = stud + (board or 0.625) * (layers or 1) * (sides or 2)
    return {"tag": str(t.get("tag") or "")[:20].strip().upper(), "typical": t.get("typical") is True,
            "condition": str(t.get("condition") or "none")[:20], "condition_text": str(t.get("condition_text") or "")[:160],
            "stud_in": stud, "board_in": board, "layers_per_side": layers, "sides": sides,
            "overall_in": round(overall, 3) if overall else None}


def extract_json_object(text: str):
    """Pull the JSON object out of a model reply (tolerates fences and chatter)."""
    t = re.sub(r"<think>.*?</think>", "", text or "", flags=re.S).strip()
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", t, flags=re.S)
    start, end = t.find("{"), t.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        v = json.loads(t[start:end + 1])
    except json.JSONDecodeError:
        return None
    return v if isinstance(v, dict) else None


def mail_html(heading: str, body: str, button: str, url: str) -> str:
    esc = lambda t: (t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"))
    return f"""<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#1C2430">
<p style="font-size:18px;font-weight:bold;color:#0B2556;margin:0 0 4px">Vanguard Takeoff</p>
<p style="font-size:12px;color:#5E6878;margin:0 0 24px">Vanguard Drywall &amp; Acoustics</p>
<h2 style="font-size:20px;margin:0 0 12px">{esc(heading)}</h2>
<p style="font-size:15px;line-height:1.5">{esc(body)}</p>
<p style="margin:28px 0"><a href="{esc(url)}" style="background:#0B2556;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:bold;display:inline-block">{esc(button)}</a></p>
<p style="font-size:12px;color:#5E6878;line-height:1.5">If the button doesn't work, paste this link into your browser:<br>{esc(url)}</p>
</div>"""


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


# ── application state ───────────────────────────────────────────────────────
class App:
    def __init__(self, data_dir: Path, dist_dir: Path | None):
        self.data = data_dir
        self.dist = dist_dir
        self.blobs = data_dir / "blobs"
        self.blobs.mkdir(parents=True, exist_ok=True)
        self.db_path = data_dir / "takeoff.db"
        self.limiter = LoginLimiter()
        self.write_lock = threading.Lock()   # serialises version checks + blob refcounts
        c = self.db()
        try:
            c.executescript(SCHEMA)
            self.migrate(c)
        finally:
            c.close()

    def migrate(self, c):
        """Columns added after the first release, and one-time data changes."""
        cols = lambda t: {r["name"] for r in c.execute(f"PRAGMA table_info({t})")}
        if "industry" not in cols("projects"):
            c.execute("ALTER TABLE projects ADD COLUMN industry TEXT NOT NULL DEFAULT ''")
        if "position" not in cols("users"):
            c.execute("ALTER TABLE users ADD COLUMN position TEXT NOT NULL DEFAULT ''")
        for t in ("ai_log", "wall_decisions"):
            if "industry" not in cols(t):
                c.execute(f"ALTER TABLE {t} ADD COLUMN industry TEXT NOT NULL DEFAULT ''")
            c.execute(f"CREATE TRIGGER IF NOT EXISTS {t}_industry AFTER INSERT ON {t} WHEN ctx_industry() != '' "
                      f"BEGIN UPDATE {t} SET industry=ctx_industry() WHERE id=NEW.id; END")
        # Dec 2026: assemblies come from the wall/ceiling schedule reader now —
        # the company library of premade assemblies is cleared once (a copy is
        # kept in data/backups/), and the app no longer seeds starters.
        done = c.execute("SELECT value FROM settings WHERE key='migr_clear_templates'").fetchone()
        if not done:
            row = c.execute("SELECT json FROM library WHERE kind='templates'").fetchone()
            if row and row["json"] not in ("null", "[]"):
                bk = self.data / "backups"
                bk.mkdir(parents=True, exist_ok=True)
                (bk / f"assemblies-before-clear-{time.strftime('%Y%m%d-%H%M%S')}.json").write_text(row["json"])
                c.execute("UPDATE library SET json='[]', updated_at=? WHERE kind='templates'", (time.time(),))
            c.execute("INSERT INTO settings VALUES ('migr_clear_templates', ?)", (str(time.time()),))
        c.commit()

    def db(self) -> sqlite3.Connection:
        c = sqlite3.connect(self.db_path, timeout=30)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys=ON")
        c.create_function("ctx_industry", 0, ctx_industry)   # the triggers below stamp it on AI rows
        return c

    # blobs
    def blob_path(self, h: str) -> Path:
        return self.blobs / h[:2] / h

    def gc_blob(self, c: sqlite3.Connection, h: str):
        n = c.execute("SELECT (SELECT COUNT(*) FROM pdfs WHERE hash=?) + (SELECT COUNT(*) FROM pdf_revs WHERE hash=?)", (h, h)).fetchone()[0]
        if n == 0:
            try:
                self.blob_path(h).unlink()
            except FileNotFoundError:
                pass


def user_json(u) -> dict:
    return {"id": u["id"], "email": u["email"], "name": u["name"], "role": u["role"], "active": bool(u["active"]),
            "position": (u["position"] if "position" in u.keys() else "") or ""}


# ── HTTP handler ────────────────────────────────────────────────────────────
class Handler(BaseHTTPRequestHandler):
    app: App = None  # set at startup
    server_version = "VanguardTakeoff/1"

    def log_message(self, fmt, *args):  # quieter log: method, path, status
        sys.stderr.write("[takeoff] %s - %s\n" % (self.address_string(), fmt % args))

    # helpers
    def client_ip(self) -> str:
        """The visitor's address; behind the local Caddy proxy, the one it forwards."""
        ip = self.client_address[0]
        if ip in ("127.0.0.1", "::1"):
            fwd = (self.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
            if fwd:
                return fwd
        return ip

    def public_url(self, cfg: dict) -> str:
        if cfg.get("public_url"):
            return cfg["public_url"].rstrip("/")
        proto = "https" if self.secure() else "http"
        return f"{proto}://{self.headers.get('Host', 'localhost')}"

    def secure(self) -> bool:
        return self.headers.get("X-Forwarded-Proto", "").lower() == "https"

    def send_json(self, status: int, obj, extra_headers: dict | None = None):
        body = json.dumps(obj).encode()
        if getattr(self, "_defer", False):
            # inside a DB transaction: hold the response until after commit
            self._pending = (status, body, extra_headers)
            return
        self._write_json(status, body, extra_headers)

    def _write_json(self, status: int, body: bytes, extra_headers: dict | None = None):
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def read_body(self, limit: int) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise ApiError(413, "That file is too large.")
        return self.rfile.read(n) if n else b""

    def read_json(self) -> dict:
        raw = self.read_body(MAX_JSON)
        try:
            v = json.loads(raw or b"{}")
        except json.JSONDecodeError:
            raise ApiError(400, "Invalid request.")
        if not isinstance(v, dict):
            raise ApiError(400, "Invalid request.")
        return v

    def session_cookie(self, token: str | None) -> str:
        if token is None:
            return f"{COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"
        sec = "; Secure" if self.secure() else ""
        return f"{COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_DAYS * 86400}{sec}"

    def current_user(self, c):
        raw = self.headers.get("Cookie") or ""
        token = None
        for part in raw.split(";"):
            k, _, v = part.strip().partition("=")
            if k == COOKIE:
                token = v
        if not token:
            return None
        row = c.execute(
            "SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.active=1",
            (token_hash(token), time.time())).fetchone()
        return row

    def require_user(self, c):
        u = self.current_user(c)
        if not u:
            raise ApiError(401, "Please sign in.")
        return u

    def require_admin(self, c):
        u = self.require_user(c)
        if u["role"] != "admin":
            raise ApiError(403, "Only an admin can do that.")
        return u

    def new_session(self, c, user_id: int) -> str:
        token = secrets.token_urlsafe(32)
        c.execute("INSERT INTO sessions VALUES (?,?,?)", (token_hash(token), user_id, time.time() + SESSION_DAYS * 86400))
        c.execute("DELETE FROM sessions WHERE expires_at<?", (time.time(),))
        return token

    def project_or_404(self, c, pid: str):
        p = c.execute("SELECT * FROM projects WHERE id=? AND deleted=0", (pid,)).fetchone()
        if not p:
            raise ApiError(404, "That project doesn't exist or was deleted.")
        return p

    def touch(self, c, pid: str):
        c.execute("UPDATE projects SET updated_at=? WHERE id=?", (time.time(), pid))

    # dispatch
    def do_GET(self): self.dispatch("GET")
    def do_HEAD(self): self.dispatch("GET")
    def do_POST(self): self.dispatch("POST")
    def do_PUT(self): self.dispatch("PUT")
    def do_PATCH(self): self.dispatch("PATCH")
    def do_DELETE(self): self.dispatch("DELETE")

    def dispatch(self, method: str):
        path = urllib.parse.urlsplit(self.path).path
        if not path.startswith("/api/"):
            if method != "GET":
                return self.send_json(405, {"error": "Method not allowed"})
            return self.serve_static(path)
        # CSRF guard: browsers can't add a custom header cross-site without CORS.
        if method != "GET" and self.headers.get("X-Vanguard") != "1":
            return self.send_json(403, {"error": "Request blocked."})
        parts = [urllib.parse.unquote(p) for p in path[len("/api/"):].split("/") if p != ""]
        self._pending = None
        c = self.app.db()
        REQ_CTX.industry = ""
        try:
            proj = re.sub(r"[^a-f0-9]", "", self.headers.get("X-Vanguard-Project") or "")[:32]
            if proj:
                row = c.execute("SELECT industry FROM projects WHERE id=?", (proj,)).fetchone()
                REQ_CTX.industry = (row["industry"] if row else "") or ""
        except sqlite3.Error:
            pass
        try:
            self._defer = True
            try:
                with c:                      # commits on success, rolls back on error
                    self.route(c, method, parts)
            finally:
                self._defer = False
            if self._pending:
                self._write_json(*self._pending)
        except ApiError as e:
            self.send_json(e.status, {"error": e.message})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:  # never leak a traceback to the browser
            sys.stderr.write(f"[takeoff] error on {method} {path}: {e!r}\n")
            self.send_json(500, {"error": "Something went wrong on the server."})
        finally:
            c.close()

    # ── routes ────────────────────────────────────────────────────────────
    def route(self, c, m: str, p: list[str]):
        a = self.app
        if p == ["status"] and m == "GET":
            n = c.execute("SELECT COUNT(*) FROM users").fetchone()[0]
            u = self.current_user(c)
            return self.send_json(200, {"server": True, "setup_needed": n == 0, "user": user_json(u) if u else None,
                                        "email_enabled": email_ready(get_settings(c)), "ai_enabled": ai_ready(get_settings(c))})

        if p == ["setup"] and m == "POST":
            body = self.read_json()
            with a.write_lock:
                if c.execute("SELECT COUNT(*) FROM users").fetchone()[0]:
                    raise ApiError(409, "Setup is already done — sign in instead.")
                name, email, pw = self.validate_account(body, need_email=True)
                cur = c.execute("INSERT INTO users (email,name,pw,role,active,created_at) VALUES (?,?,?,?,1,?)",
                                (email, name, hash_password(pw), "admin", time.time()))
                token = self.new_session(c, cur.lastrowid)
                u = c.execute("SELECT * FROM users WHERE id=?", (cur.lastrowid,)).fetchone()
            return self.send_json(200, {"user": user_json(u)}, {"Set-Cookie": self.session_cookie(token)})

        if p == ["login"] and m == "POST":
            body = self.read_json()
            email = str(body.get("email", "")).strip()
            key = f"{email.lower()}|{self.client_ip()}"
            if a.limiter.blocked(key):
                raise ApiError(429, "Too many attempts. Wait 15 minutes and try again.")
            u = c.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
            if not u or not check_password(str(body.get("password", "")), u["pw"]):
                a.limiter.fail(key)
                raise ApiError(401, "That email and password don't match.")
            if not u["active"]:
                raise ApiError(403, "This account has been turned off. Ask your admin.")
            a.limiter.clear(key)
            token = self.new_session(c, u["id"])
            return self.send_json(200, {"user": user_json(u)}, {"Set-Cookie": self.session_cookie(token)})

        if p == ["logout"] and m == "POST":
            raw = self.headers.get("Cookie") or ""
            for part in raw.split(";"):
                k, _, v = part.strip().partition("=")
                if k == COOKIE:
                    c.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash(v),))
            return self.send_json(200, {"ok": True}, {"Set-Cookie": self.session_cookie(None)})

        # invite acceptance (public)
        if len(p) >= 2 and p[0] == "invites" and m in ("GET", "POST") and (len(p) == 2 and m == "GET" or p[2:] == ["accept"]):
            inv = c.execute("SELECT * FROM invites WHERE token_hash=? AND expires_at>?", (token_hash(p[1]), time.time())).fetchone()
            if not inv:
                raise ApiError(404, "This invite link has expired or was already used. Ask your admin for a new one.")
            if m == "GET":
                return self.send_json(200, {"email": inv["email"], "role": inv["role"]})
            body = self.read_json()
            with a.write_lock:
                if c.execute("SELECT 1 FROM users WHERE email=?", (inv["email"],)).fetchone():
                    raise ApiError(409, "An account with this email already exists — sign in instead.")
                name, _, pw = self.validate_account(body, need_email=False)
                cur = c.execute("INSERT INTO users (email,name,pw,role,active,created_at) VALUES (?,?,?,?,1,?)",
                                (inv["email"], name, hash_password(pw), inv["role"], time.time()))
                c.execute("DELETE FROM invites WHERE token_hash=?", (inv["token_hash"],))
                token = self.new_session(c, cur.lastrowid)
                u = c.execute("SELECT * FROM users WHERE id=?", (cur.lastrowid,)).fetchone()
            return self.send_json(200, {"user": user_json(u)}, {"Set-Cookie": self.session_cookie(token)})

        # ── password reset (public) ────────────────────────────────────────
        if p == ["password", "forgot"] and m == "POST":
            body = self.read_json()
            email = str(body.get("email", "")).strip()
            key = f"forgot|{email.lower()}|{self.client_ip()}"
            if a.limiter.blocked(key):
                raise ApiError(429, "Too many requests. Wait 15 minutes and try again.")
            a.limiter.fail(key)   # counts every request: max 5 per 15 min
            cfg = get_settings(c)
            u = c.execute("SELECT * FROM users WHERE email=? AND active=1", (email,)).fetchone()
            if u and email_ready(cfg):
                url = self.create_reset(c, u["id"], cfg)
                self.mail_async(cfg, u["email"], "Reset your Vanguard Takeoff password",
                                f"Hi {u['name']},\n\nSomeone (hopefully you) asked to reset your Vanguard Takeoff password. "
                                f"Open this link within {RESET_HOURS} hour to choose a new one:\n\n{url}\n\n"
                                "If you didn't ask for this, ignore this email; your password stays the same.",
                                mail_html("Reset your password", f"Hi {u['name']}, open the link below within {RESET_HOURS} hour to choose a new password. If you didn't ask for this, ignore this email.", "Choose a new password", url))
            # same answer whether or not the account exists
            return self.send_json(200, {"ok": True, "email_enabled": email_ready(cfg)})
        if len(p) == 3 and p[:2] == ["password", "reset"] and m in ("GET", "POST"):
            row = c.execute("SELECT r.*, u.email, u.name FROM resets r JOIN users u ON u.id=r.user_id WHERE r.token_hash=? AND r.expires_at>? AND u.active=1",
                            (token_hash(p[2]), time.time())).fetchone()
            if not row:
                raise ApiError(404, "This reset link has expired or was already used. Ask for a new one.")
            if m == "GET":
                return self.send_json(200, {"email": row["email"]})
            pw = str(self.read_json().get("password", ""))
            if len(pw) < MIN_PASSWORD:
                raise ApiError(400, f"Use a password with at least {MIN_PASSWORD} characters.")
            c.execute("UPDATE users SET pw=? WHERE id=?", (hash_password(pw), row["user_id"]))
            c.execute("DELETE FROM resets WHERE user_id=?", (row["user_id"],))
            c.execute("DELETE FROM sessions WHERE user_id=?", (row["user_id"],))   # sign out everywhere else
            token = self.new_session(c, row["user_id"])
            u = c.execute("SELECT * FROM users WHERE id=?", (row["user_id"],)).fetchone()
            return self.send_json(200, {"user": user_json(u)}, {"Set-Cookie": self.session_cookie(token)})

        me = self.require_user(c)

        if p == ["me"] and m == "GET":
            return self.send_json(200, {"user": user_json(me)})
        if p == ["account", "password"] and m == "POST":
            body = self.read_json()
            if not check_password(str(body.get("current", "")), me["pw"]):
                raise ApiError(400, "Your current password isn't right.")
            new = str(body.get("new", ""))
            if len(new) < MIN_PASSWORD:
                raise ApiError(400, f"Use at least {MIN_PASSWORD} characters.")
            c.execute("UPDATE users SET pw=? WHERE id=?", (hash_password(new), me["id"]))
            return self.send_json(200, {"ok": True})

        # ── admin: users & invites ─────────────────────────────────────────
        if p == ["users"] and m == "GET":
            self.require_admin(c)
            rows = c.execute("SELECT * FROM users ORDER BY created_at").fetchall()
            return self.send_json(200, {"users": [user_json(u) for u in rows]})
        if len(p) == 2 and p[0] == "users" and m == "PATCH":
            self.require_admin(c)
            body = self.read_json()
            uid = int(p[1]) if p[1].isdigit() else -1
            target = c.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
            if not target:
                raise ApiError(404, "No such user.")
            role = body.get("role", target["role"])
            active = int(bool(body.get("active", target["active"])))
            if role not in ("admin", "user"):
                raise ApiError(400, "Role must be admin or user.")
            if target["role"] == "admin" and (role != "admin" or not active):
                admins = c.execute("SELECT COUNT(*) FROM users WHERE role='admin' AND active=1").fetchone()[0]
                if admins <= 1:
                    raise ApiError(400, "You can't remove the last admin.")
            position = str(body.get("position", target["position"] if "position" in target.keys() else "") or "").strip()[:POSITIONS_MAX]
            c.execute("UPDATE users SET role=?, active=?, position=? WHERE id=?", (role, active, position, uid))
            if not active:
                c.execute("DELETE FROM sessions WHERE user_id=?", (uid,))
            return self.send_json(200, {"user": user_json(c.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone())})
        if len(p) == 3 and p[0] == "users" and p[2] == "reset" and m == "POST":
            self.require_admin(c)
            target = c.execute("SELECT * FROM users WHERE id=? AND active=1", (int(p[1]) if p[1].isdigit() else -1,)).fetchone()
            if not target:
                raise ApiError(404, "No such active user.")
            cfg = get_settings(c)
            url = self.create_reset(c, target["id"], cfg)
            out = {"url": url, "emailed": False}
            if email_ready(cfg):
                try:
                    send_mail(cfg, target["email"], "Reset your Vanguard Takeoff password",
                              f"Hi {target['name']},\n\nYour admin sent you a link to set a new Vanguard Takeoff password. "
                              f"It works once, within {RESET_HOURS} hour:\n\n{url}\n",
                              mail_html("Set a new password", f"Hi {target['name']}, your admin sent you this link to set a new password. It works once, within {RESET_HOURS} hour.", "Choose a new password", url))
                    out["emailed"] = True
                except Exception as e:
                    out["email_error"] = f"Couldn't send the email ({type(e).__name__}: {e}). Copy the link instead."
            return self.send_json(200, out)
        if p == ["settings", "email"] and m == "GET":
            self.require_admin(c)
            cfg = get_settings(c)
            return self.send_json(200, {"smtp_host": cfg.get("smtp_host", ""), "smtp_port": cfg.get("smtp_port", "465"),
                                        "smtp_user": cfg.get("smtp_user", ""), "smtp_from": cfg.get("smtp_from", ""),
                                        "public_url": cfg.get("public_url", ""), "has_password": bool(cfg.get("smtp_password")),
                                        "configured": email_ready(cfg), "suggested_url": self.public_url({})})
        if p == ["settings", "email"] and m == "PUT":
            self.require_admin(c)
            body = self.read_json()
            for k in EMAIL_KEYS:
                if k not in body:
                    continue
                v = str(body[k] or "").strip()
                if k == "smtp_password" and not v:
                    continue   # blank = keep the saved password
                if k == "smtp_port" and v and not v.isdigit():
                    raise ApiError(400, "Port must be a number (465 or 587).")
                c.execute("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v))
            return self.send_json(200, {"ok": True, "configured": email_ready(get_settings(c))})
        if p == ["settings", "email", "test"] and m == "POST":
            admin = self.require_admin(c)
            cfg = get_settings(c)
            if not email_ready(cfg):
                raise ApiError(400, "Fill in the mail server, username and password first.")
            try:
                send_mail(cfg, admin["email"], "Vanguard Takeoff test email",
                          "This is a test from Vanguard Takeoff. Email is working: invites and password resets will be sent automatically.")
            except Exception as e:
                raise ApiError(400, f"The mail server refused it: {type(e).__name__}: {e}")
            return self.send_json(200, {"ok": True, "to": admin["email"]})
        if p == ["settings", "scope"] and m == "GET":
            cfg = get_settings(c)
            return self.send_json(200, {"scope": scope_text(cfg), "custom": bool((cfg.get("ai_scope") or "").strip()), "default": DEFAULT_SCOPE})
        if p == ["settings", "scope"] and m == "PUT":
            self.require_admin(c)
            v = str(self.read_json().get("scope") or "").strip()[:12000]
            if v == DEFAULT_SCOPE.strip():
                v = ""   # back to the standard list (and its future updates)
            c.execute("INSERT INTO settings VALUES ('ai_scope',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (v,))
            return self.send_json(200, {"ok": True, "custom": bool(v)})
        if p == ["settings", "ai"] and m == "GET":
            self.require_admin(c)
            cfg = get_settings(c)
            return self.send_json(200, {"ai_base_url": cfg.get("ai_base_url", ""), "ai_model": cfg.get("ai_model", ""),
                                        "ai_thinking": ai_thinking(cfg),
                                        "has_key": bool(cfg.get("ai_api_key")), "configured": ai_ready(cfg)})
        if p == ["settings", "ai"] and m == "PUT":
            self.require_admin(c)
            body = self.read_json()
            for k in AI_KEYS:
                if k not in body:
                    continue
                v = str(body[k] or "").strip()
                if k == "ai_thinking":
                    v = "1" if body[k] in (True, 1, "1", "true", "on") else "0"
                if k == "ai_api_key" and not v:
                    continue   # blank = keep the saved key
                if k == "ai_base_url" and v and not re.match(r"^https?://", v):
                    raise ApiError(400, "The address must start with https:// (e.g. https://abc123-8000.proxy.runpod.net/v1).")
                if k == "ai_base_url" and v:
                    v = normalize_ai_url(v)
                c.execute("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v))
            return self.send_json(200, {"ok": True, "configured": ai_ready(get_settings(c))})
        if p == ["training", "summary"] and m == "GET":
            self.require_admin(c)
            root = self.app.data / "training"
            projects, sheets, by_ind = 0, 0, {}
            if root.exists():
                for d in root.iterdir():
                    if not d.is_dir():
                        continue
                    n = len(list(d.glob("*.json.gz")))
                    if not n:
                        continue
                    projects += 1
                    sheets += n
                    row = c.execute("SELECT industry FROM projects WHERE id=?", (d.name,)).fetchone()
                    ind = (row["industry"] if row else "") or "unsorted"
                    by_ind[ind] = by_ind.get(ind, 0) + 1
            return self.send_json(200, {"projects": projects, "sheets": sheets, "by_industry": by_ind})
        if p == ["settings", "company"] and m == "GET":
            cfg = get_settings(c)   # anyone signed in: proposals use it
            return self.send_json(200, {k: cfg.get(k, "") for k in COMPANY_KEYS})
        if p == ["settings", "company"] and m == "PUT":
            self.require_admin(c)
            body = self.read_json()
            for k in COMPANY_KEYS:
                if k in body:
                    v = str(body[k] or "")
                    v = v[:400000] if k == "company_logo" else v[:8000]
                    if k == "company_logo" and v and not v.startswith("data:image/"):
                        raise ApiError(400, "The logo must be an image.")
                    c.execute("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v))
            return self.send_json(200, {"ok": True})
        if p == ["settings", "fbm"] and m == "GET":
            self.require_admin(c)
            cfg = get_settings(c)
            try:
                report = json.loads(cfg.get("fbm_last_report") or "null")
            except ValueError:
                report = None
            return self.send_json(200, {"fbm_username": cfg.get("fbm_username", ""), "fbm_list": cfg.get("fbm_list", ""),
                                        "has_password": bool(cfg.get("fbm_password")), "installed": not fbm_ready(),
                                        "install_hint": fbm_ready(), "fbm_daily": cfg.get("fbm_daily") == "1",
                                        "fbm_daily_hour": int(cfg.get("fbm_daily_hour") or 5), "last_report": report,
                                        "server_time": time.strftime("%H:%M"), "server_zone": time.strftime("%Z")})
        if p == ["settings", "fbm"] and m == "PUT":
            self.require_admin(c)
            body = self.read_json()
            for k in FBM_KEYS:
                if k not in body:
                    continue
                v = str(body[k] or "").strip()
                if k == "fbm_password" and not v:
                    continue   # blank = keep the saved password
                if k == "fbm_daily":
                    v = "1" if body[k] in (True, "1", "true", 1) else "0"
                if k == "fbm_daily_hour":
                    v = str(max(0, min(23, int(v or 5)))) if v.isdigit() else "5"
                c.execute("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v))
            return self.send_json(200, {"ok": True})
        if p == ["fbm", "sync"] and m == "POST":
            self.require_admin(c)
            hint = fbm_ready()
            if hint:
                raise ApiError(400, hint)
            cfg = get_settings(c)
            if not (cfg.get("fbm_username") and cfg.get("fbm_password")):
                raise ApiError(400, "Add your myFBM username and password under Settings → myFBM first.")
            return self.send_json(200, fbm_start(cfg))
        if p == ["fbm", "search"] and m == "POST":
            self.require_admin(c)
            hint = fbm_ready()
            if hint:
                raise ApiError(400, hint)
            cfg = get_settings(c)
            if not (cfg.get("fbm_username") and cfg.get("fbm_password")):
                raise ApiError(400, "Add your myFBM username and password under Settings → myFBM first.")
            qs = []
            for q in (self.read_json().get("queries") or [])[:60]:
                text = re.sub(r"\s+", " ", str((q or {}).get("q") or "")).strip()[:80]
                if text and (q or {}).get("id"):
                    qs.append({"id": str(q["id"])[:80], "q": text})
            if not qs:
                raise ApiError(400, "Pick at least one material to search for.")
            return self.send_json(200, fbm_start(cfg, "search", qs))
        if p == ["fbm", "sync"] and m == "GET":
            self.require_admin(c)
            with FBM_LOCK:
                return self.send_json(200, dict(FBM_JOB))
        if p == ["fbm", "code"] and m == "POST":
            self.require_admin(c)
            code = re.sub(r"\s+", "", str(self.read_json().get("code") or ""))
            if not re.fullmatch(r"[A-Za-z0-9-]{3,12}", code):
                raise ApiError(400, "That doesn't look like a sign-in code.")
            with FBM_LOCK:
                if FBM_JOB.get("state") != "needs_code":
                    raise ApiError(400, "myFBM isn't waiting for a code right now.")
                FBM_JOB.update({"state": "running", "step": "Checking the code"})
            (FBM_HOME / "code.txt").write_text(code)
            return self.send_json(200, {"ok": True})
        if p == ["settings", "bc"] and m == "GET":
            self.require_admin(c)
            cfg = get_settings(c)
            return self.send_json(200, {"bc_username": cfg.get("bc_username", ""), "has_password": bool(cfg.get("bc_password")),
                                        "bc_auto": cfg.get("bc_auto") == "1", "bc_every": int(cfg.get("bc_every") or 60),
                                        "installed": not fbm_ready(), "install_hint": fbm_ready(),
                                        "last_run": float(cfg.get("bc_last_run") or 0), "last_error": cfg.get("bc_last_error", "")})
        if p == ["settings", "bc"] and m == "PUT":
            me_ = self.require_admin(c)
            body = self.read_json()
            for k in BC_KEYS:
                if k not in body:
                    continue
                v = str(body[k] or "").strip()
                if k == "bc_password" and not v:
                    continue   # blank = keep the saved password
                if k == "bc_auto":
                    v = "1" if body[k] in (True, "1", "true", 1) else "0"
                if k == "bc_every":
                    v = str(max(15, min(1440, int(v)))) if v.isdigit() else "60"
                c.execute("INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (k, v[:300]))
            # imported projects are created as the admin who set this up
            c.execute("INSERT INTO settings VALUES ('bc_owner',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (str(me_["id"]),))
            return self.send_json(200, {"ok": True})
        if p == ["bc", "sync"] and m == "POST":
            self.require_admin(c)
            hint = fbm_ready()
            if hint:
                raise ApiError(400, hint)
            cfg = get_settings(c)
            if not (cfg.get("bc_username") and cfg.get("bc_password")):
                raise ApiError(400, "Add the BuildingConnected email and password under Settings → BuildingConnected first.")
            c.commit()
            return self.send_json(200, bc_start(self.app))
        if p == ["bc", "sync"] and m == "GET":
            self.require_admin(c)
            with BC_LOCK:
                return self.send_json(200, dict(BC_JOB))
        if p == ["bc", "code"] and m == "POST":
            self.require_admin(c)
            code = re.sub(r"\s+", "", str(self.read_json().get("code") or ""))
            if not re.fullmatch(r"[A-Za-z0-9-]{3,12}", code):
                raise ApiError(400, "That doesn't look like a sign-in code.")
            with BC_LOCK:
                if BC_JOB.get("state") != "needs_code":
                    raise ApiError(400, "BuildingConnected isn't waiting for a code right now.")
                BC_JOB.update({"state": "running", "step": "Checking the code"})
            (FBM_HOME / "bc-code.txt").write_text(code)
            return self.send_json(200, {"ok": True})
        if p == ["bc", "invites"] and m == "GET":
            self.require_admin(c)
            rows = c.execute("""SELECT b.*, pr.name AS project_name, pr.deleted AS project_deleted, pp.state AS prep
                                FROM bc_invites b LEFT JOIN projects pr ON pr.id=b.project_id LEFT JOIN project_prep pp ON pp.project_id=b.project_id
                                ORDER BY COALESCE(b.invited, '') DESC, b.seen_at DESC LIMIT 300""").fetchall()
            return self.send_json(200, {"invites": [{**{k: r[k] for k in ("id", "name", "trade", "client", "city", "due", "invited", "state",
                                                                         "project_id", "files", "note", "imported_at", "prep")},
                                                     "project_deleted": bool(r["project_deleted"])} for r in rows]})
        if len(p) == 4 and p[:2] == ["bc", "invites"] and p[3] == "import" and m == "POST":
            self.require_admin(c)
            row = c.execute("SELECT id, state FROM bc_invites WHERE id=?", (p[2],)).fetchone()
            if not row:
                raise ApiError(404, "That invite isn't on the list.")
            hint = fbm_ready()
            if hint:
                raise ApiError(400, hint)
            if BC_JOB.get("state") in ("running", "needs_code"):
                raise ApiError(409, "A BuildingConnected check is running — try again when it finishes.")
            c.execute("UPDATE bc_invites SET state='queued', note=NULL WHERE id=?", (row["id"],))
            c.commit()
            return self.send_json(200, bc_start(self.app, only=[row["id"]]))
        if p == ["bc", "debug"] and m == "GET":
            self.require_admin(c)
            import base64
            shot, note = FBM_HOME / "debug" / "bc-last.png", FBM_HOME / "debug" / "bc-last.txt"
            return self.send_json(200, {"image": ("data:image/png;base64," + base64.b64encode(shot.read_bytes()).decode()) if shot.exists() else "",
                                        "note": note.read_text()[:6000] if note.exists() else ""})
        if p == ["fbm", "debug"] and m == "GET":
            self.require_admin(c)
            import base64
            shot, note = FBM_HOME / "debug" / "last.png", FBM_HOME / "debug" / "last.txt"
            return self.send_json(200, {"image": ("data:image/png;base64," + base64.b64encode(shot.read_bytes()).decode()) if shot.exists() else "",
                                        "note": note.read_text()[:6000] if note.exists() else ""})
        if p == ["settings", "ai", "test"] and m == "POST":
            self.require_admin(c)
            cfg = get_settings(c)
            if not ai_ready(cfg):
                raise ApiError(400, "Enter the AI server address first.")
            models = ai_request(cfg, "/models", timeout=60).get("data") or []
            return self.send_json(200, {"ok": True, "models": [m_["id"] for m_ in models]})
        if p == ["ai", "read-schedule"] and m == "POST":
            return self.ai_read_schedule(c, me)
        if p == ["ai", "warm"] and m in ("POST", "GET"):
            cfg = get_settings(c)
            if not ai_ready(cfg):
                return self.send_json(200, {"state": "off"})
            try:
                if m == "GET":
                    return self.send_json(200, {**{k: AI_WARM.get(k) for k in ("state", "at", "error", "ms")}, "starting": AI_WARM.get("busy", False)})
                return self.send_json(200, ai_warm(cfg))
            except Exception as e:  # noqa: BLE001 — the status light must never break the page
                sys.stderr.write(f"[takeoff] ai warm: {e!r}\n")
                return self.send_json(200, {"state": "offline", "error": str(e)[:200], "starting": False})
        if p == ["ai", "chat"] and m == "POST":
            return self.ai_chat(c, me)
        if p == ["ai", "find-types"] and m == "POST":
            return self.ai_find_types(c, me)
        if p == ["ai", "read-specs"] and m == "POST":
            return self.ai_read_specs(c, me)
        if p == ["ai", "build-assembly"] and m == "POST":
            return self.ai_build_assembly(c, me)
        if p == ["ai", "read-crop-text"] and m == "POST":
            return self.ai_read_crop_text(c, me)
        if p == ["ai", "review-runs"] and m == "POST":
            return self.ai_review_runs(c, me)
        if p == ["ai", "review-ceilings"] and m == "POST":
            return self.ai_review_ceilings(c, me)
        if p == ["ai", "read-notes"] and m == "POST":
            return self.ai_read_notes(c, me)
        if p == ["ai", "formula"] and m == "POST":
            return self.ai_formula(c, me)
        if p == ["ai", "feedback"] and m == "POST":
            body = self.read_json()
            log_id = int(body.get("log_id") or 0)
            final = body.get("final")
            if not c.execute("SELECT 1 FROM ai_log WHERE id=?", (log_id,)).fetchone():
                raise ApiError(404, "No such AI result.")
            c.execute("UPDATE ai_log SET final=?, reviewed_at=? WHERE id=?", (json.dumps(final), time.time(), log_id))
            return self.send_json(200, {"ok": True})
        if p == ["ai", "walls", "decisions"] and m == "POST":
            return self.wall_decisions(c, me)
        if p == ["ai", "walls", "model"] and m == "GET":
            return self.send_json(200, wall_model_status(c))
        if p == ["ai", "walls", "train"] and m == "POST":
            self.require_admin(c)
            try:
                model = train_wall_model(c)
            except ValueError as e:
                raise ApiError(400, str(e))
            return self.send_json(200, {"ok": True, "metrics": model["metrics"], "seconds": model.get("seconds")})
        if p == ["ai", "log"] and m == "GET":
            self.require_admin(c)
            rows = c.execute("SELECT id, kind, model, ms, created_at, reviewed_at, (final IS NOT NULL) AS corrected FROM ai_log ORDER BY id DESC LIMIT 200").fetchall()
            total = c.execute("SELECT COUNT(*), SUM(final IS NOT NULL) FROM ai_log").fetchone()
            return self.send_json(200, {"items": [dict(r_) for r_ in rows], "total": total[0], "reviewed": total[1] or 0})
        if p == ["invites"] and m == "GET":
            self.require_admin(c)
            rows = c.execute("SELECT email, role, created_at, expires_at, token_hash FROM invites WHERE expires_at>? ORDER BY created_at DESC", (time.time(),)).fetchall()
            return self.send_json(200, {"invites": [{"id": r["token_hash"][:16], "email": r["email"], "role": r["role"], "expires_at": r["expires_at"]} for r in rows]})
        if p == ["invites"] and m == "POST":
            admin = self.require_admin(c)
            body = self.read_json()
            email = str(body.get("email", "")).strip()
            role = body.get("role", "user")
            if not EMAIL_RE.match(email):
                raise ApiError(400, "Enter a valid email address.")
            if role not in ("admin", "user"):
                raise ApiError(400, "Role must be admin or user.")
            if c.execute("SELECT 1 FROM users WHERE email=?", (email,)).fetchone():
                raise ApiError(409, "That person already has an account.")
            c.execute("DELETE FROM invites WHERE email=?", (email,))   # newest link wins
            token = secrets.token_urlsafe(24)
            c.execute("INSERT INTO invites VALUES (?,?,?,?,?,?)",
                      (token_hash(token), email, role, admin["id"], time.time(), time.time() + INVITE_DAYS * 86400))
            out = {"email": email, "role": role, "path": f"/invite?token={token}", "expires_days": INVITE_DAYS, "emailed": False}
            cfg = get_settings(c)
            if body.get("send_email", True) and email_ready(cfg):
                url = self.public_url(cfg) + out["path"]
                try:
                    send_mail(cfg, email, "You're invited to Vanguard Takeoff",
                              f"Hi,\n\n{admin['name']} invited you to Vanguard Takeoff, Vanguard Drywall's takeoff and estimating app.\n\n"
                              f"Open this link to set up your account (it works once and expires in {INVITE_DAYS} days):\n\n{url}\n",
                              mail_html("You're invited", f"{admin['name']} invited you to Vanguard Takeoff, Vanguard Drywall's takeoff and estimating app. The link works once and expires in {INVITE_DAYS} days.", "Set up my account", url))
                    out["emailed"] = True
                except Exception as e:  # report it; the admin can still copy the link
                    out["email_error"] = f"Couldn't send the email ({type(e).__name__}: {e}). Copy the link instead."
            return self.send_json(200, out)
        if len(p) == 2 and p[0] == "invites" and m == "DELETE":
            self.require_admin(c)
            c.execute("DELETE FROM invites WHERE substr(token_hash,1,16)=?", (p[1],))
            return self.send_json(200, {"ok": True})

        # ── projects ────────────────────────────────────────────────────────
        if p == ["projects"] and m == "GET":
            rows = c.execute("""
              SELECT pr.*, u.name AS creator, (SELECT COUNT(*) FROM pdfs WHERE project_id=pr.id) AS plans
              FROM projects pr LEFT JOIN users u ON u.id=pr.created_by WHERE pr.deleted=0 ORDER BY pr.updated_at DESC""").fetchall()
            bc = {r_["project_id"]: r_ for r_ in c.execute("SELECT project_id, client, trade, due FROM bc_invites WHERE project_id IS NOT NULL")}
            prep = {r_["project_id"]: r_ for r_ in c.execute("SELECT project_id, state, summary FROM project_prep")}

            def prep_of(pid_):
                r_ = prep.get(pid_)
                if not r_:
                    return None
                try:
                    summ = json.loads(r_["summary"] or "{}")
                except ValueError:
                    summ = {}
                return {"state": r_["state"], "summary": summ}
            return self.send_json(200, {"projects": [{
                "id": r["id"], "name": r["name"], "creator": r["creator"] or "", "created_by": r["created_by"],
                "created_at": r["created_at"], "updated_at": r["updated_at"], "plans": r["plans"], "industry": r["industry"] or "",
                "bc": ({"client": bc[r["id"]]["client"] or "", "trade": bc[r["id"]]["trade"] or "", "due": bc[r["id"]]["due"]} if r["id"] in bc else None),
                "prep": prep_of(r["id"]),
                "can_delete": me["role"] == "admin" or r["created_by"] == me["id"]} for r in rows]})
        if p == ["projects"] and m == "POST":
            body = self.read_json()
            name = str(body.get("name", "")).strip()[:120]
            if not name:
                raise ApiError(400, "Give the project a name.")
            industry = str(body.get("industry") or "")
            if industry and industry not in INDUSTRIES:
                raise ApiError(400, "Unknown industry.")
            pid = secrets.token_hex(8)
            now = time.time()
            c.execute("INSERT INTO projects (id, name, created_by, created_at, updated_at, deleted, industry) VALUES (?,?,?,?,?,0,?)",
                      (pid, name, me["id"], now, now, industry))
            return self.send_json(200, {"id": pid, "name": name, "industry": industry})

        if len(p) >= 2 and p[0] == "projects":
            pr = self.project_or_404(c, p[1])
            pid = pr["id"]
            rest = p[2:]
            if not rest and m == "GET":
                return self.send_json(200, {"id": pid, "name": pr["name"], "industry": pr["industry"] or ""})
            if not rest and m == "PATCH":
                body = self.read_json()
                name = str(body.get("name", pr["name"])).strip()[:120]
                if not name:
                    raise ApiError(400, "Give the project a name.")
                industry = str(body.get("industry", pr["industry"]) or "")
                if industry and industry not in INDUSTRIES:
                    raise ApiError(400, "Unknown industry.")
                c.execute("UPDATE projects SET name=?, industry=?, updated_at=? WHERE id=?", (name, industry, time.time(), pid))
                return self.send_json(200, {"id": pid, "name": name, "industry": industry})
            # training data: one sheet of hand takeoffs with the drawing's lines,
            # saved when a proposal goes out (or on demand) — data/training/<project>/
            if rest == ["training", "sheet"] and m == "POST":
                import gzip
                body = self.read_json()
                key = str(body.get("key") or "")
                if not key or not isinstance(body.get("shapes"), list) or not isinstance(body.get("segs"), str):
                    raise ApiError(400, "Invalid training sheet.")
                folder = self.app.data / "training" / pid
                folder.mkdir(parents=True, exist_ok=True)
                safe = re.sub(r"[^A-Za-z0-9._-]+", "_", key)[:120] or "sheet"
                rec = {**body, "project_id": pid, "project": pr["name"], "industry": pr["industry"] or "",
                       "saved_at": time.time(), "saved_by": me["id"]}
                with gzip.open(folder / f"{safe}.json.gz", "wt", encoding="utf-8") as fh:
                    json.dump(rec, fh)
                return self.send_json(200, {"ok": True})
            # specified products read from the specifications (lib/specScan.js)
            if rest == ["specs"] and m == "GET":
                row = c.execute("SELECT json, updated_at FROM project_specs WHERE project_id=?", (pid,)).fetchone()
                return self.send_json(200, {"specs": json.loads(row["json"]) if row else None, "updated_at": row["updated_at"] if row else None})
            if rest == ["specs"] and m == "PUT":
                body = self.read_json()
                if not isinstance(body.get("specs"), dict):
                    raise ApiError(400, "Invalid specs.")
                c.execute("INSERT INTO project_specs VALUES (?,?,?) ON CONFLICT(project_id) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at",
                          (pid, json.dumps(body["specs"]), time.time()))
                return self.send_json(200, {"ok": True})
            if rest == ["proposal"] and m == "GET":
                row = c.execute("SELECT json, updated_at FROM proposals WHERE project_id=?", (pid,)).fetchone()
                return self.send_json(200, {"proposal": json.loads(row["json"]) if row else None,
                                            "updated_at": row["updated_at"] if row else None})
            if rest == ["proposal"] and m == "PUT":
                body = self.read_json()
                if not isinstance(body.get("proposal"), dict):
                    raise ApiError(400, "Invalid proposal.")
                c.execute("INSERT INTO proposals VALUES (?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at, updated_by=excluded.updated_by",
                          (pid, json.dumps(body["proposal"]), time.time(), me["id"]))
                return self.send_json(200, {"ok": True})
            if not rest and m == "DELETE":
                if me["role"] != "admin" and pr["created_by"] != me["id"]:
                    raise ApiError(403, "Only the person who created this project or an admin can delete it.")
                # soft delete: data is kept and can be restored from the database
                c.execute("UPDATE projects SET deleted=1, updated_at=? WHERE id=?", (time.time(), pid))
                return self.send_json(200, {"ok": True})

            if rest == ["annotations"] and m == "GET":
                row = c.execute("SELECT version, json FROM project_data WHERE project_id=?", (pid,)).fetchone()
                payload = json.loads(row["json"]) if row else None
                return self.send_json(200, {"version": row["version"] if row else 0, "payload": payload, "name": pr["name"]})
            if rest == ["annotations"] and m == "PUT":
                body = self.read_json()
                payload = body.get("payload")
                if not isinstance(payload, dict):
                    raise ApiError(400, "Invalid takeoff data.")
                base = body.get("version")
                with a.write_lock:
                    row = c.execute("SELECT version FROM project_data WHERE project_id=?", (pid,)).fetchone()
                    cur = row["version"] if row else 0
                    if base is not None and int(base) != cur:
                        raise ApiError(409, "Someone else saved this project since you opened it — reload to get their changes.")
                    nv = cur + 1
                    c.execute("INSERT INTO project_data VALUES (?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET version=excluded.version, json=excluded.json, updated_at=excluded.updated_at, updated_by=excluded.updated_by",
                              (pid, nv, json.dumps(payload), time.time(), me["id"]))
                    self.touch(c, pid)
                return self.send_json(200, {"version": nv})

            if rest == ["pdfs"] and m == "GET":
                rows = c.execute("SELECT name, hash, rev, size, ts FROM pdfs WHERE project_id=? ORDER BY name", (pid,)).fetchall()
                return self.send_json(200, {"pdfs": [dict(r) for r in rows]})
            if len(rest) >= 2 and rest[0] == "pdfs":
                name = rest[1]
                if not name or len(name) > 400 or "\x00" in name:
                    raise ApiError(400, "Invalid file name.")
                if len(rest) == 2 and m == "GET":
                    row = c.execute("SELECT hash FROM pdfs WHERE project_id=? AND name=?", (pid, name)).fetchone()
                    if not row:
                        raise ApiError(404, "That plan isn't in this project.")
                    return self.send_blob(row["hash"])
                if len(rest) == 2 and m == "PUT":
                    return self.put_pdf(c, pid, name)
                if len(rest) == 2 and m == "DELETE":
                    with a.write_lock:
                        hashes = [r["hash"] for r in c.execute(
                            "SELECT hash FROM pdfs WHERE project_id=? AND name=? UNION SELECT hash FROM pdf_revs WHERE project_id=? AND name=?",
                            (pid, name, pid, name)).fetchall()]
                        c.execute("DELETE FROM pdfs WHERE project_id=? AND name=?", (pid, name))
                        c.execute("DELETE FROM pdf_revs WHERE project_id=? AND name=?", (pid, name))
                        for h in hashes:
                            a.gc_blob(c, h)
                        self.touch(c, pid)
                    return self.send_json(200, {"ok": True})
                if rest[2:] == ["revs"] and m == "GET":
                    rows = c.execute("SELECT rev, hash, ts FROM pdf_revs WHERE project_id=? AND name=? ORDER BY rev", (pid, name)).fetchall()
                    return self.send_json(200, {"revs": [dict(r) for r in rows]})
                if len(rest) == 4 and rest[2] == "revs" and m == "GET":
                    row = c.execute("SELECT hash FROM pdf_revs WHERE project_id=? AND name=? AND rev=?", (pid, name, int(rest[3]) if rest[3].isdigit() else -1)).fetchone()
                    if not row:
                        raise ApiError(404, "No such revision.")
                    return self.send_blob(row["hash"])

        # ── company-wide libraries ──────────────────────────────────────────
        if len(p) == 2 and p[0] == "library" and p[1] in LIBRARY_KINDS:
            if m == "GET":
                row = c.execute("SELECT json FROM library WHERE kind=?", (p[1],)).fetchone()
                return self.send_json(200, {"value": json.loads(row["json"]) if row else None})
            if m == "PUT":
                body = self.read_json()
                c.execute("INSERT INTO library VALUES (?,?,?) ON CONFLICT(kind) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at",
                          (p[1], json.dumps(body.get("value")), time.time()))
                return self.send_json(200, {"ok": True})

        raise ApiError(404, "Not found.")

    def ai_read_schedule(self, c, me):
        """Image of a wall-type schedule → wall types as JSON, via the configured model.
        The image, the model's answer and (later) the estimator's corrections are kept
        in ai_log: that is the training data for fine-tuning a Vanguard model."""
        import base64
        cfg = get_settings(c)
        if not ai_ready(cfg):
            raise ApiError(400, "AI isn't connected yet. An admin can add it on the Team page.")
        body = self.read_json()
        img = str(body.get("image") or "")
        sched_text = str(body.get("text") or "").strip()
        source = str(body.get("source") or "").strip()[:200]   # e.g. "A002 · bay.pdf p3"
        if sched_text:
            # the schedule as read from the drawing's own text layer (Takeoff
            # finds it in the project) — works with text-only models
            sched_text = sched_text[:20000]
            raw_bytes = sched_text.encode("utf-8")
        else:
            m_ = re.match(r"^data:(image/(?:png|jpeg|webp));base64,(.+)$", img, re.S)
            if not m_:
                raise ApiError(400, "Send the schedule text or a PNG/JPEG image.")
            raw_bytes = base64.b64decode(m_.group(2))
            if len(raw_bytes) > 25 * 1024 * 1024:
                raise ApiError(413, "That image is too large (25 MB max).")
        digest = hashlib.sha256(raw_bytes).hexdigest()
        dest = self.app.blob_path(digest)
        if not dest.exists():
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(raw_bytes)
        model = ai_model(cfg)
        hint = str(body.get("hint") or "").strip()[:500]
        t0 = time.time()
        ctx = ai_context_len(cfg, model)
        budget = answer_budget(ctx, len(SCHEDULE_PROMPT) + len(SCHEDULE_TEXT_NOTE) + len(sched_text) + len(hint), not sched_text)
        if ctx and budget < 1500:
            raise ApiError(400, f"The AI's context window ({ctx} tokens) is too small for this schedule. Raise --max-model-len on the Pod (e.g. 16384 with --quantization fp8).")
        out = ai_request(cfg, "/chat/completions", {
            "model": model, "temperature": 0, "max_tokens": budget,
            # Qwen3-family models reason out loud before answering unless told not
            # to: on a 30-type schedule the reasoning alone used up the answer
            # budget and cut the list off. Reading a schedule needs no reasoning.
            "chat_template_kwargs": {"enable_thinking": False},
            "messages": [{"role": "user", "content": (
                SCHEDULE_PROMPT + scope_block(cfg) + SCHEDULE_TEXT_NOTE + (f"\nExtra note from the estimator: {hint}" if hint else "")
                + f"\n\nSCHEDULE TEXT{f' (from {source})' if source else ''}:\n{sched_text}"
            ) if sched_text else [
                {"type": "image_url", "image_url": {"url": img}},
                {"type": "text", "text": SCHEDULE_PROMPT + scope_block(cfg) + (f"\nExtra note from the estimator: {hint}" if hint else "")}]}],
        })
        ms = int((time.time() - t0) * 1000)
        text = ((out.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        if isinstance(text, list):   # some servers return content parts
            text = "".join(part.get("text", "") for part in text if isinstance(part, dict))
        text = re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()
        walls = extract_json_array(text)
        cur = c.execute("INSERT INTO ai_log (kind, user_id, image_hash, model, raw, result, ms, created_at) VALUES (?,?,?,?,?,?,?,?)",
                        ("schedule", me["id"], digest, model, text, json.dumps(walls) if walls is not None else None, ms, time.time()))
        if walls is None:   # still logged: bad answers are training data too
            return self.send_json(200, {"log_id": cur.lastrowid, "model": model, "ms": ms, "walls": [], "raw": text[:2000],
                                        "error": "The AI answered, but not with a list of wall types. Try a tighter crop of just the schedule."})
        return self.send_json(200, {"log_id": cur.lastrowid, "model": model, "ms": ms, "walls": walls})

    CHAT_ACTIONS = {"create_assembly", "update_assembly", "add_material", "remove_material", "add_variable", "delete_assembly"}
    CHAT_FIELDS = {"height_ft", "stud_size", "stud_gauge", "stud_oc_in", "board", "board_layers", "board_sides", "insul_type", "insul_height_ft",
                   "board_to", "ceiling_height_ft", "board_above_ceiling_ft", "board_height_ft", "fire_rated", "waste_pct", "description", "category", "new_tag"}

    def ai_chat(self, c, me):
        """The project chat: the conversation + a compact view of the project's
        assemblies → a reply and proposed changes (applied only by the estimator)."""
        cfg = get_settings(c)
        if not ai_ready(cfg):
            raise ApiError(400, "AI isn't connected yet. An admin can add it on the Team page.")
        body = self.read_json()
        msgs = [m for m in (body.get("messages") or []) if isinstance(m, dict) and m.get("role") in ("user", "assistant") and str(m.get("content") or "").strip()][-12:]
        if not msgs or msgs[-1]["role"] != "user":
            raise ApiError(400, "Ask something first.")
        ctx = body.get("context") or {}
        ctx_text = json.dumps(ctx, separators=(",", ":"))[:24000]
        system = CHAT_PROMPT + scope_block(cfg) + "\n\nTHIS PROJECT (JSON):\n" + ctx_text
        convo = [{"role": "system", "content": system}] + [{"role": m["role"], "content": str(m["content"])[:4000]} for m in msgs]
        model = ai_model(cfg)
        t0 = time.time()
        out = ai_request(cfg, "/chat/completions", {"model": model, "temperature": 0.2, "max_tokens": 1800,
                                                   "chat_template_kwargs": {"enable_thinking": False}, "messages": convo})
        ms = int((time.time() - t0) * 1000)
        reply = ((out.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        if isinstance(reply, list):
            reply = "".join(part.get("text", "") for part in reply if isinstance(part, dict))
        reply = re.sub(r"<think>.*?</think>", "", reply, flags=re.S).strip()
        obj = extract_json_object(reply)
        if not isinstance(obj, dict):
            obj = {"reply": reply[:3000] or "I couldn't put that together — try asking another way.", "actions": []}
        actions = []
        for a in (obj.get("actions") or [])[:20]:
            if not isinstance(a, dict) or a.get("type") not in self.CHAT_ACTIONS or not str(a.get("tag") or "").strip():
                continue
            clean = {"type": a["type"], "tag": str(a["tag"]).strip()[:40]}
            if a["type"] == "create_assembly":
                clean["measure"] = a.get("measure") if a.get("measure") in ("wall", "area", "line", "count") else "wall"
                clean["base"] = str(a.get("base") or "")[:40]
                for k in self.CHAT_FIELDS:
                    if k in a and k != "new_tag":
                        clean[k] = a[k]
            elif a["type"] == "update_assembly":
                st = a.get("set") if isinstance(a.get("set"), dict) else {}
                clean["set"] = {k: v for k, v in st.items() if k in self.CHAT_FIELDS}
                if not clean["set"]:
                    continue
            elif a["type"] == "add_material":
                clean.update(name=str(a.get("name") or "")[:120], per=a.get("per"), basis=a.get("basis") if a.get("basis") in ("area", "linear", "count", "perimeter") else "area", unit=str(a.get("unit") or "")[:12])
                if not clean["name"]:
                    continue
            elif a["type"] == "remove_material":
                clean["name"] = str(a.get("name") or "")[:120]
            elif a["type"] == "add_variable":
                clean.update({k: str(a.get(k) or "")[:120] for k in ("label", "where", "replaces", "with")}, kind=a.get("kind") if a.get("kind") in ("swap", "add", "note") else "note",
                             share_pct=a.get("share_pct") if isinstance(a.get("share_pct"), (int, float)) else 0)
            actions.append(clean)
        text = str(obj.get("reply") or "").strip()[:4000]
        cur = c.execute("INSERT INTO ai_log (kind, user_id, image_hash, model, raw, result, ms, created_at) VALUES (?,?,?,?,?,?,?,?)",
                        ("chat", me["id"], None, model, reply, json.dumps({"ask": msgs[-1]["content"][:2000], "actions": actions}), ms, time.time()))
        return self.send_json(200, {"log_id": cur.lastrowid, "ms": ms, "reply": text, "actions": actions})

    def ai_find_types(self, c, me):
        """A sheet (or boxed area) → where each wall / ceiling type is defined on it."""
        cfg = get_settings(c)
        if not ai_ready(cfg):
            raise ApiError(400, "The AI isn't set up yet — an admin can add it under Team → AI settings.")
        body = self.read_json()
        img = str(body.get("image") or "")
        if not re.match(r"^data:image/(png|jpeg|webp);base64,", img) or len(img) > 12_000_000:
            raise ApiError(400, "Send the sheet as a PNG or JPEG picture.")
        text = str(body.get("text") or "")[:6000]
        prompt = FIND_TYPES_PROMPT + (f"\n\nTEXT ON THE IMAGE (from the PDF, may be partial):\n{text}" if text else "")
        model = ai_model(cfg)
        t0 = time.time()
        out = ai_request(cfg, "/chat/completions", {"model": model, "temperature": 0, "max_tokens": 2000,
                                                    "chat_template_kwargs": {"enable_thinking": False},
                                                    "messages": [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": img}},
                                                                                              {"type": "text", "text": prompt}]}]})
        raw = ((out.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        if isinstance(raw, list):
            raw = "".join(part.get("text", "") for part in raw if isinstance(part, dict))
        raw = re.sub(r"<think>.*?</think>", "", raw, flags=re.S).strip()
        data = extract_json_object(raw) or {}

        def box01(b):
            try:
                x0, y0, x1, y1 = (max(0.0, min(1000.0, float(v))) / 1000 for v in b[:4])
            except (TypeError, ValueError, IndexError):
                return None
            x0, x1 = sorted((x0, x1)); y0, y1 = sorted((y0, y1))
            return [x0, y0, x1, y1] if (x1 - x0) > 0.01 and (y1 - y0) > 0.01 else None
        types = []
        for t in (data.get("types") or []) if isinstance(data, dict) else []:
            if not isinstance(t, dict):
                continue
            b = box01(t.get("box") or [])
            if not b:
                continue
            types.append({"tag": str(t.get("tag") or "").strip()[:20], "kind": "ceiling" if str(t.get("kind")).lower() == "ceiling" else "wall",
                          "title": str(t.get("title") or "").strip()[:80], "box": b})
        notes = box01(data.get("notes_box") or []) if isinstance(data, dict) and data.get("notes_box") else None
        c.execute("INSERT INTO ai_log (kind, user_id, image_hash, model, raw, result, ms, created_at) VALUES (?,?,?,?,?,?,?,?)",
                  ("find_types", me["id"], hashlib.sha256(img.encode()).hexdigest()[:16], model, raw[:20000],
                   json.dumps({"types": types, "notes_box": notes}), int((time.time() - t0) * 1000), time.time()))
        # nothing found: say what came back, so a blank or cut-off answer
        # (too small a context window, thinking that ran out of room) shows up
        said = {} if types else {"said": raw[:400], "finish": answer_of(out)[1] or ""}
        return self.send_json(200, {"types": types[:40], "notes_box": notes, **said})

    def ai_read_specs(self, c, me):
        """Pages of the specifications (text) → the product requirements on them."""
        cfg = get_settings(c)
        if not ai_ready(cfg):
            raise ApiError(400, "The AI isn't set up yet — an admin can add it under Team → AI settings.")
        body = self.read_json()
        pages = [p_ for p_ in (body.get("pages") or []) if isinstance(p_, dict) and str(p_.get("text") or "").strip()][:20]
        if not pages:
            raise ApiError(400, "No specification text to read.")
        text = "\n\n".join(f"=== PAGE: {str(p_.get('label') or '')[:80]} ===\n{str(p_['text'])[:9000]}" for p_ in pages)[:30000]
        prompt = SPEC_PROMPT + scope_block(cfg) + "\n\nTHE PAGES:\n" + text
        t0 = time.time()
        model = ai_model(cfg)
        out = ai_request(cfg, "/chat/completions", {"model": model, "temperature": 0, "max_tokens": 2500,
                                                    "chat_template_kwargs": {"enable_thinking": False},
                                                    "messages": [{"role": "user", "content": prompt}]})
        raw = ((out.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        if isinstance(raw, list):
            raw = "".join(part.get("text", "") for part in raw if isinstance(part, dict))
        raw = re.sub(r"<think>.*?</think>", "", raw, flags=re.S).strip()
        data = extract_json_object(raw) or {}
        items = data.get("items") if isinstance(data, dict) else None
        items = [i for i in items if isinstance(i, dict)][:80] if isinstance(items, list) else []
        cur = c.execute("INSERT INTO ai_log (kind, user_id, image_hash, model, raw, result, ms, created_at) VALUES (?,?,?,?,?,?,?,?)",
                        ("read_specs", me["id"], "", model, raw[:20000], json.dumps(items)[:20000], int((time.time() - t0) * 1000), time.time()))
        return self.send_json(200, {"items": items, "log_id": cur.lastrowid})

    def ai_build_assembly(self, c, me):
        """One schedule entry (picture + its text) and the items the estimator
        highlighted as in scope → one assembly, with conditional items as variables."""
        import base64
        cfg = get_settings(c)
        if not ai_ready(cfg):
            raise ApiError(400, "AI isn't connected yet. An admin can add it on the Team page.")
        body = self.read_json()
        entry = str(body.get("entry_text") or "").strip()[:4000]
        items = [x for x in (body.get("items") or []) if isinstance(x, dict) and str(x.get("text") or "").strip()][:40]
        if not items and not entry and not body.get("image"):
            raise ApiError(400, "Highlight the wall or ceiling type and its items first.")
        img = str(body.get("image") or "")
        m_ = re.match(r"^data:(image/(?:png|jpeg|webp));base64,(.+)$", img, re.S) if img else None
        raw = base64.b64decode(m_.group(2)) if m_ else (entry + json.dumps(items)).encode("utf-8")
        if len(raw) > 15 * 1024 * 1024:
            raise ApiError(413, "That image is too large.")
        digest = hashlib.sha256(raw).hexdigest()
        if m_:
            dest = self.app.blob_path(digest)
            if not dest.exists():
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(raw)
        lines = [BUILD_ASSEMBLY_PROMPT + scope_block(cfg), "", "THE WHOLE ENTRY (text layer):", entry or "(not readable — see the picture)", "", "HIGHLIGHTED ITEMS — IN SCOPE:"]
        base_items = [it for it in items if not it.get("conditional")]
        cond_items = [it for it in items if it.get("conditional")]
        for i, it in enumerate(base_items, 1):
            lines.append(f"{i}. {str(it['text']).strip()[:400]}")
        if not base_items and not cond_items:
            lines.append("(nothing highlighted — read the whole entry yourself: build the assembly from the items in our scope "
                         "(see OUR COMPANY'S SCOPE OF WORK), leave other trades' items out, and put every item that applies only "
                         "somewhere or sometimes under variables)")
        elif not base_items:
            lines.append("(none boxed — use the whole entry)")
        lines += ["", "HIGHLIGHTED ITEMS — CONDITIONAL (list each under variables, not in the base assembly):"]
        for i, it in enumerate(cond_items, 1):
            lines.append(f"{i}. {str(it['text']).strip()[:400]}")
        if not cond_items:
            lines.append("(none)")
        if str(body.get("kind_hint") or "") in ("wall", "ceiling"):
            lines += ["", f"The estimator says this is a {body['kind_hint']} type."]
        hint = str(body.get("hint") or "").strip()[:600]
        if hint:
            lines += ["", f"Note from the estimator: {hint}"]
        text = "\n".join(lines)
        model = ai_model(cfg)
        content = [{"type": "image_url", "image_url": {"url": img}}, {"type": "text", "text": text}] if m_ else text
        t0 = time.time()
        try:
            out = ai_request(cfg, "/chat/completions", {"model": model, "temperature": 0, "max_tokens": 1500,
                                                       "chat_template_kwargs": {"enable_thinking": False},
                                                       "messages": [{"role": "user", "content": content}]})
        except ApiError as e:
            if m_ and re.search(r"text only|multimodal|image", str(e.message if hasattr(e, "message") else e), re.I):
                out = ai_request(cfg, "/chat/completions", {"model": model, "temperature": 0, "max_tokens": 1500,
                                                           "chat_template_kwargs": {"enable_thinking": False},
                                                           "messages": [{"role": "user", "content": text}]})
            else:
                raise
        ms = int((time.time() - t0) * 1000)
        reply = ((out.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        if isinstance(reply, list):
            reply = "".join(part.get("text", "") for part in reply if isinstance(part, dict))
        reply = re.sub(r"<think>.*?</think>", "", reply, flags=re.S).strip()
        wall = extract_json_object(reply)
        cur = c.execute("INSERT INTO ai_log (kind, user_id, image_hash, model, raw, result, ms, created_at) VALUES (?,?,?,?,?,?,?,?)",
                        ("build_assembly", me["id"], digest, model, reply, json.dumps({"input": {"entry": entry, "items": items}, "wall": wall}), ms, time.time()))
        if not isinstance(wall, dict):
            return self.send_json(200, {"log_id": cur.lastrowid, "ms": ms, "wall": None, "error": "The AI didn't answer with an assembly — try highlighting the items again."})
        vars_ = [v for v in (wall.get("variables") or []) if isinstance(v, dict) and str(v.get("label") or v.get("with") or "").strip()][:12]
        wall["variables"] = [{"label": str(v.get("label") or v.get("with") or "")[:60], "where": str(v.get("where") or "")[:80],
                              "kind": str(v.get("kind") or "swap").lower() if str(v.get("kind") or "swap").lower() in ("swap", "add", "note") else "note",
                              "replaces": str(v.get("replaces") or "")[:80], "with": str(v.get("with") or "")[:120]} for v in vars_]
        return self.send_json(200, {"log_id": cur.lastrowid, "ms": ms, "wall": wall})

    def ai_read_crop_text(self, c, me):
        """One crop of a drawing with no text layer (a scan, or lettering drawn as
        linework) → its text, line by line. Logged for training."""
        cfg = get_settings(c)
        if not ai_ready(cfg):
            raise ApiError(400, "AI isn't connected yet.")
        body = self.read_json()
        img = str(body.get("image") or "")
        if not re.match(r"^data:image/(png|jpeg|webp);base64,", img) or len(img) > 8 * 1024 * 1024:
            raise ApiError(400, "Send the crop as a PNG or JPEG image.")
        kind = body.get("kind") if body.get("kind") in ("item", "tag") else "entry"
        prompt = ("This is a crop of a construction drawing's wall/partition schedule. Transcribe ALL the text in it exactly, "
                  "one line per printed line, top to bottom — keep sizes, fractions, gauges, spacings, ratings and abbreviations "
                  "as written (e.g. 5/8\" GYPSUM BOARD, 6\" 18 GA. STEEL STUDS @ 16\" o.c.). Include the wall type mark "
                  "(e.g. W6) and the wall name if shown. Leading dashes can be dropped. Output only the text, nothing else.")
        if kind == "item":
            prompt = ("This is a crop of a construction drawing's wall schedule listing materials. Transcribe the text exactly, one "
                      "line per printed line, keeping sizes, fractions, gauges, spacings and abbreviations. Leading dashes can be "
                      "dropped. Output only the text, nothing else.")
        if kind == "tag":
            prompt = ("This is a crop of ONE wall-type or door tag symbol from a construction floor plan (a diamond, hexagon, "
                      "circle or box with a short code inside, e.g. W3, W12A, P2, D-01). Reply with ONLY the code written inside "
                      "the symbol, exactly as printed, nothing else. If nothing is readable, reply with a single dash.")
        model = ai_model(cfg)
        t0 = time.time()
        out = ai_request(cfg, "/chat/completions", {
            "model": model, "temperature": 0, "max_tokens": 600 if kind != "tag" else 12,
            "chat_template_kwargs": {"enable_thinking": False},
            "messages": [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": img}}, {"type": "text", "text": prompt}]}],
        })
        ms = int((time.time() - t0) * 1000)
        reply = ((out.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        if isinstance(reply, list):
            reply = "".join(part.get("text", "") for part in reply if isinstance(part, dict))
        reply = re.sub(r"<think>.*?</think>", "", reply, flags=re.S).strip()
        reply = re.sub(r"^```[a-z]*\n?|```$", "", reply).strip()
        lines = [re.sub(r"^\s*[-–•]\s*", "", ln).strip() for ln in reply.splitlines()]
        text = "\n".join(ln for ln in lines if ln)[:2000]
        if kind == "tag":
            text = "" if text.strip() in ("-", "—") else re.sub(r"\s+", "", text.splitlines()[0] if text else "")[:12]
        c.execute("INSERT INTO ai_log (kind, user_id, image_hash, model, raw, result, ms, created_at) VALUES (?,?,?,?,?,?,?,?)",
                  ("read_crop_text", me["id"], None, model, reply, json.dumps({"text": text, "kind": kind}), ms, time.time()))
        return self.send_json(200, {"text": text, "ms": ms})

    def ai_review_runs(self, c, me):
        """A grid of numbered plan tiles, each with one highlighted candidate run →
        the vision model's verdict per tile. Image and answer are logged: training
        data for fine-tuning a vision model on Vanguard's own drawings."""
        import base64
        cfg = get_settings(c)
        if not ai_ready(cfg):
            raise ApiError(400, "AI isn't connected yet.")
        body = self.read_json()
        img = str(body.get("image") or "")
        m_ = re.match(r"^data:(image/(?:png|jpeg|webp));base64,(.+)$", img, re.S)
        if not m_:
            raise ApiError(400, "Send the tiles as a PNG or JPEG image.")
        raw_bytes = base64.b64decode(m_.group(2))
        if len(raw_bytes) > 15 * 1024 * 1024:
            raise ApiError(413, "That image is too large.")
        digest = hashlib.sha256(raw_bytes).hexdigest()
        dest = self.app.blob_path(digest)
        if not dest.exists():
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(raw_bytes)
        n = max(1, min(40, int(body.get("count") or 1)))
        hint = str(body.get("legend") or "").strip()[:800]
        model = ai_model(cfg)
        ctx = ai_context_len(cfg, model)
        budget = answer_budget(ctx, len(REVIEW_RUNS_PROMPT) + len(hint), True, want=min(4000, 120 * n + 200))
        t0 = time.time()
        out = ai_request(cfg, "/chat/completions", {
            "model": model, "temperature": 0, "max_tokens": budget,
            "chat_template_kwargs": {"enable_thinking": False},
            "messages": [{"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": img}},
                {"type": "text", "text": REVIEW_RUNS_PROMPT + f"\nThere are {n} tiles." + (f"\nThe drawing's legend says: {hint}" if hint else "")}]}],
        })
        ms = int((time.time() - t0) * 1000)
        reply = ((out.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        if isinstance(reply, list):
            reply = "".join(part.get("text", "") for part in reply if isinstance(part, dict))
        reply = re.sub(r"<think>.*?</think>", "", reply, flags=re.S)
        verdicts = extract_json_array(reply) or []
        clean = []
        for v in verdicts:
            if not isinstance(v, dict):
                continue
            try:
                k = int(v.get("n"))
            except (TypeError, ValueError):
                continue
            if 1 <= k <= n:
                conf = v.get("confidence")
                clean.append({"n": k, "wall": v.get("wall") is not False, "status": str(v.get("status") or "unknown").lower()[:10],
                              "tag": str(v.get("tag") or "")[:12], "confidence": float(conf) if isinstance(conf, (int, float)) else 0.5,
                              "why": str(v.get("why") or "")[:80]})
        c.execute("INSERT INTO ai_log (kind, user_id, image_hash, model, raw, result, ms, created_at) VALUES (?,?,?,?,?,?,?,?)",
                  ("vision_runs", me["id"], digest, model, reply, json.dumps(clean), ms, time.time()))
        return self.send_json(200, {"verdicts": clean, "ms": ms, "model": model})

    def ai_review_ceilings(self, c, me):
        """Numbered RCP tiles, one outlined room each → the vision model's read of
        each ceiling (grid / gypsum / open, tile size, bulkhead, height). Logged
        as training data like the wall tiles."""
        import base64
        cfg = get_settings(c)
        if not ai_ready(cfg):
            raise ApiError(400, "AI isn't connected yet.")
        body = self.read_json()
        img = str(body.get("image") or "")
        m_ = re.match(r"^data:(image/(?:png|jpeg|webp));base64,(.+)$", img, re.S)
        if not m_:
            raise ApiError(400, "Send the tiles as a PNG or JPEG image.")
        raw_bytes = base64.b64decode(m_.group(2))
        if len(raw_bytes) > 15 * 1024 * 1024:
            raise ApiError(413, "That image is too large.")
        digest = hashlib.sha256(raw_bytes).hexdigest()
        dest = self.app.blob_path(digest)
        if not dest.exists():
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(raw_bytes)
        n = max(1, min(40, int(body.get("count") or 1)))
        tags = [str(t or "")[:60] for t in (body.get("tags") or [])][:n]
        hint = "\n".join(f"Tile {i + 1}: the ceiling tag text read inside it is \"{t}\"" for i, t in enumerate(tags) if t)
        legend = str(body.get("legend") or "").strip()[:800]
        text = REVIEW_CEILINGS_PROMPT + f"\nThere are {n} tiles." + (f"\n{hint}" if hint else "") + (f"\nThe drawing's ceiling legend says: {legend}" if legend else "")
        model = ai_model(cfg)
        ctx = ai_context_len(cfg, model)
        budget = answer_budget(ctx, len(text), True, want=min(4000, 120 * n + 200))
        t0 = time.time()
        out = ai_request(cfg, "/chat/completions", {
            "model": model, "temperature": 0, "max_tokens": budget,
            "chat_template_kwargs": {"enable_thinking": False},
            "messages": [{"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": img}},
                {"type": "text", "text": text}]}],
        })
        ms = int((time.time() - t0) * 1000)
        reply = ((out.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        if isinstance(reply, list):
            reply = "".join(part.get("text", "") for part in reply if isinstance(part, dict))
        reply = re.sub(r"<think>.*?</think>", "", reply, flags=re.S)
        clean = []
        for v in extract_json_array(reply) or []:
            if not isinstance(v, dict):
                continue
            try:
                k = int(v.get("n"))
            except (TypeError, ValueError):
                continue
            if not 1 <= k <= n:
                continue
            kind = str(v.get("ceiling") or "other").lower().strip()
            kind = kind if kind in ("grid", "gypsum", "open", "other") else "other"
            tile = re.sub(r"\s|'|\"", "", str(v.get("tile") or "").lower()).replace("×", "x")
            tile = "2x4" if tile in ("2x4", "4x2", "24x48", "48x24") else "2x2" if tile in ("2x2", "24x24") else ""
            conf = v.get("confidence")
            clean.append({"n": k, "ceiling": kind, "tile": tile, "bulkhead": v.get("bulkhead") is True,
                          "height": str(v.get("height") or "")[:12], "confidence": float(conf) if isinstance(conf, (int, float)) else 0.5,
                          "why": str(v.get("why") or "")[:80]})
        c.execute("INSERT INTO ai_log (kind, user_id, image_hash, model, raw, result, ms, created_at) VALUES (?,?,?,?,?,?,?,?)",
                  ("vision_ceilings", me["id"], digest, model, reply, json.dumps(clean), ms, time.time()))
        return self.send_json(200, {"verdicts": clean, "ms": ms, "model": model})

    def ai_formula(self, c, me):
        """Plain English ("furring channel every 2'") → a material-line formula
        the assembly builder evaluates (web/src/lib/formula.js). Only the listed
        quantities, numbers, + - * / ( ) and ceil/floor/round/min/max pass."""
        cfg = get_settings(c)
        if not ai_ready(cfg):
            raise ApiError(400, "AI isn't connected yet. An admin can add it on the Team page.")
        body = self.read_json()
        said = str(body.get("text") or "").strip()[:600]
        if len(said) < 3:
            raise ApiError(400, "Describe how this material is figured.")
        material = str(body.get("material") or "").strip()[:200]
        unit = str(body.get("unit") or "").strip()[:30]
        kind = str(body.get("kind") or "").strip()[:20]
        current = str(body.get("current") or "").strip()[:300]
        vals = body.get("values") if isinstance(body.get("values"), dict) else {}
        values = ", ".join(f"{k}={round(float(v), 2)}" for k, v in vals.items() if k in FORMULA_VARS and isinstance(v, (int, float)))[:600]
        prompt = (FORMULA_PROMPT + f"\n\nMATERIAL: {material or '(not named)'}" + (f"\nBOUGHT BY THE: {unit}" if unit else "")
                  + (f"\nASSEMBLY KIND: {kind}" if kind else "") + (f"\nCURRENT FORMULA: {current}" if current else "")
                  + (f"\nTHIS ASSEMBLY'S VALUES NOW: {values}" if values else "") + f"\n\nTHE ESTIMATOR SAYS: {said}")
        model = ai_model(cfg)
        t0 = time.time()
        out = ai_request(cfg, "/chat/completions", {
            "model": model, "temperature": 0, "max_tokens": 600,
            "chat_template_kwargs": {"enable_thinking": False},
            "messages": [{"role": "user", "content": prompt}],
        })
        ms = int((time.time() - t0) * 1000)
        reply = ((out.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        if isinstance(reply, list):
            reply = "".join(part.get("text", "") for part in reply if isinstance(part, dict))
        result = extract_json_object(reply) or {}
        formula = str(result.get("formula") or "").strip()[:300]
        problem = formula_problem(formula)
        c.execute("INSERT INTO ai_log (kind, user_id, image_hash, model, raw, result, ms, created_at) VALUES (?,?,?,?,?,?,?,?)",
                  ("formula", me["id"], None, model, reply, json.dumps(result) if result else None, ms, time.time()))
        if problem:
            return self.send_json(200, {"formula": "", "error": f"The AI's formula couldn't be used ({problem}). Try saying it another way.", "ms": ms})
        return self.send_json(200, {"formula": formula, "explanation": str(result.get("explanation") or "")[:400], "ms": ms})

    def ai_read_notes(self, c, me):
        """Drawing notes/legends/keynotes (text) → which walls are in scope, as JSON.
        Logged in ai_log (kind "notes") like schedule reads: training data."""
        cfg = get_settings(c)
        if not ai_ready(cfg):
            raise ApiError(400, "AI isn't connected yet. An admin can add it on the Team page.")
        body = self.read_json()
        text = str(body.get("text") or "").strip()[:24000]
        if len(text) < 20:
            raise ApiError(400, "No notes text to read.")
        source = str(body.get("source") or "").strip()[:300]
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        dest = self.app.blob_path(digest)
        if not dest.exists():
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(text.encode("utf-8"))
        model = ai_model(cfg)
        ctx = ai_context_len(cfg, model)
        budget = answer_budget(ctx, len(NOTES_PROMPT) + len(text), False, want=3000)
        if ctx and budget < 800:
            raise ApiError(400, f"The AI's context window ({ctx} tokens) is too small for these notes. Raise --max-model-len on the Pod.")
        t0 = time.time()
        out = ai_request(cfg, "/chat/completions", {
            "model": model, "temperature": 0, "max_tokens": budget,
            "chat_template_kwargs": {"enable_thinking": False},
            "messages": [{"role": "user", "content": NOTES_PROMPT + scope_block(cfg) + f"\n\nNOTES TEXT{f' (from {source})' if source else ''}:\n{text}"}],
        })
        ms = int((time.time() - t0) * 1000)
        reply = ((out.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        if isinstance(reply, list):
            reply = "".join(part.get("text", "") for part in reply if isinstance(part, dict))
        result = extract_json_object(reply)
        cur = c.execute("INSERT INTO ai_log (kind, user_id, image_hash, model, raw, result, ms, created_at) VALUES (?,?,?,?,?,?,?,?)",
                        ("notes", me["id"], digest, model, reply, json.dumps(result) if result is not None else None, ms, time.time()))
        if result is None:
            return self.send_json(200, {"log_id": cur.lastrowid, "model": model, "ms": ms, "result": None,
                                        "error": "The AI answered, but not in the expected form. Try again."})
        notes = [n for n in (result.get("notes") or []) if isinstance(n, dict)][:60]
        clean = {
            "existing_walls_in_scope": str(result.get("existing_walls_in_scope") or "unclear").lower(),
            "reason": str(result.get("reason") or "")[:400],
            "existing_style": str(result.get("existing_style") or "")[:120],
            "notes": [{"mark": str(n.get("mark") or "")[:8], "text": str(n.get("text") or "")[:300], "action": str(n.get("action") or "info"),
                       "applies_to": str(n.get("applies_to") or "")[:160], "rooms": [str(r)[:60] for r in (n.get("rooms") or []) if r][:12],
                       "wall_type": str(n.get("wall_type") or "")[:20]} for n in notes],
            "wall_types": [clean_wall_type(t) for t in (result.get("wall_types") or []) if isinstance(t, dict) and t.get("tag")][:30],
            "legend": [{"label": str(e.get("label") or "")[:120], "meaning": str(e.get("meaning") or "other"), "rating": str(e.get("rating") or "")[:20],
                        "prefix": str(e.get("prefix") or "")[:6]} for e in (result.get("legend") or []) if isinstance(e, dict) and e.get("label")][:40],
        }
        return self.send_json(200, {"log_id": cur.lastrowid, "model": model, "ms": ms, "result": clean})

    def wall_decisions(self, c, me):
        """Find walls reviews → training rows: every run the estimator kept (y=1)
        or dropped (y=0), with the features Find walls measured. Runs whose tag was
        simply skipped (not in scope) are not sent: they say nothing about wall-ness."""
        body = self.read_json()
        rows = body.get("rows") or []
        if not isinstance(rows, list) or len(rows) > 5000:
            raise ApiError(400, "Send up to 5000 reviewed runs at a time.")
        fv = int(body.get("feature_version") or 0)
        project = str(body.get("project") or "")[:120]
        sheet = str(body.get("sheet") or "")[:300]
        now = time.time()
        n = 0
        for r in rows:
            f, y = r.get("f"), r.get("y")
            if y not in (0, 1) or not isinstance(f, list) or len(f) > 200 or not all(isinstance(v, (int, float)) for v in f):
                continue
            pr = r.get("p")
            c.execute("INSERT INTO wall_decisions (user_id, project, sheet, feature_version, f, y, p, tag, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
                      (me["id"], project, sheet, fv, json.dumps(f), y, float(pr) if isinstance(pr, (int, float)) else None, str(r.get("tag") or "")[:40] or None, now))
            n += 1
        status = wall_model_status(c)
        if status["since_train"] >= WALL_AUTO_TRAIN and not WALL_TRAINING.is_set():
            app = self.app
            upto = c.execute("SELECT MAX(id) FROM wall_decisions").fetchone()[0] or 0
            WALL_TRAINING.set()
            def bg():
                c2 = app.db()
                try:
                    # this request's rows commit as it returns: wait until they're visible
                    for _ in range(100):
                        if (c2.execute("SELECT MAX(id) FROM wall_decisions").fetchone()[0] or 0) >= upto:
                            break
                        time.sleep(0.05)
                    with c2:
                        train_wall_model(c2)
                except Exception:
                    pass                      # too few rows or one class only — the next batch tries again
                finally:
                    c2.close()
                    WALL_TRAINING.clear()
            threading.Thread(target=bg, daemon=True).start()
        return self.send_json(200, {"ok": True, "saved": n, **{k: status[k] for k in ("decisions", "since_train")}})

    def create_reset(self, c, user_id: int, cfg: dict) -> str:
        token = secrets.token_urlsafe(24)
        c.execute("DELETE FROM resets WHERE user_id=? OR expires_at<?", (user_id, time.time()))
        c.execute("INSERT INTO resets VALUES (?,?,?)", (token_hash(token), user_id, time.time() + RESET_HOURS * 3600))
        return f"{self.public_url(cfg)}/reset?token={token}"

    def mail_async(self, cfg: dict, to: str, subject: str, text: str, html: str):
        """Send after the response, so timing never reveals whether an account exists."""
        def go():
            try:
                send_mail(cfg, to, subject, text, html)
            except Exception as e:
                sys.stderr.write(f"[takeoff] couldn't email {to}: {e!r}\n")
        threading.Timer(0.2, go).start()

    def validate_account(self, body: dict, need_email: bool):
        name = str(body.get("name", "")).strip()[:80]
        email = str(body.get("email", "")).strip()
        pw = str(body.get("password", ""))
        if not name:
            raise ApiError(400, "Enter your name.")
        if need_email and not EMAIL_RE.match(email):
            raise ApiError(400, "Enter a valid email address.")
        if len(pw) < MIN_PASSWORD:
            raise ApiError(400, f"Use a password with at least {MIN_PASSWORD} characters.")
        return name, email, pw

    def put_pdf(self, c, pid: str, name: str):
        a = self.app
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            raise ApiError(400, "The file is empty.")
        if n > MAX_PDF:
            raise ApiError(413, "That file is too large.")
        tmp = a.blobs / f".upload-{secrets.token_hex(8)}"
        h = hashlib.sha256()
        try:
            with open(tmp, "wb") as f:
                left = n
                while left > 0:
                    chunk = self.rfile.read(min(1024 * 1024, left))
                    if not chunk:
                        raise ApiError(400, "The upload was cut off — try again.")
                    f.write(chunk)
                    h.update(chunk)
                    left -= len(chunk)
            digest = h.hexdigest()
            dest = a.blob_path(digest)
            dest.parent.mkdir(parents=True, exist_ok=True)
            with a.write_lock:
                if not dest.exists():
                    os.replace(tmp, dest)
                existing = c.execute("SELECT * FROM pdfs WHERE project_id=? AND name=?", (pid, name)).fetchone()
                now = time.time()
                if not existing:
                    c.execute("INSERT INTO pdfs VALUES (?,?,?,?,?,?)", (pid, name, digest, 1, n, now))
                    out = {"name": name, "rev": 1, "hash": digest}
                elif existing["hash"] == digest:
                    out = {"name": name, "rev": existing["rev"], "unchanged": True, "hash": digest}
                else:
                    prev = existing["rev"]
                    c.execute("INSERT OR REPLACE INTO pdf_revs VALUES (?,?,?,?,?)", (pid, name, prev, existing["hash"], existing["ts"]))
                    c.execute("UPDATE pdfs SET hash=?, rev=?, size=?, ts=? WHERE project_id=? AND name=?", (digest, prev + 1, n, now, pid, name))
                    out = {"name": name, "rev": prev + 1, "prev_rev": prev, "revised": True, "hash": digest}
                self.touch(c, pid)
            return self.send_json(200, out)
        finally:
            if tmp.exists():
                tmp.unlink()

    def send_blob(self, digest: str):
        self._defer = False   # streaming read: nothing to commit, send now
        path = self.app.blob_path(digest)
        if not path.exists():
            raise ApiError(404, "The plan file is missing on the server.")
        etag = f'"{digest}"'
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.end_headers()
            return
        size = path.stat().st_size
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(size))
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "private, max-age=0, must-revalidate")
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(path, "rb") as f:
            shutil.copyfileobj(f, self.wfile, 1024 * 1024)

    # ── static web app ────────────────────────────────────────────────────
    def serve_static(self, path: str):
        dist = self.app.dist
        if not dist:
            return self.send_json(404, {"error": "Not found"})
        rel = urllib.parse.unquote(path).lstrip("/")
        target = (dist / rel).resolve() if rel else dist / "index.html"
        if not str(target).startswith(str(dist.resolve())):
            return self.send_json(404, {"error": "Not found"})
        if target.is_dir():
            target = target / "index.html"
        if not target.is_file():
            # client-side routes fall back to the app; missing assets stay 404
            if "." in Path(rel).name:
                return self.send_json(404, {"error": "Not found"})
            target = dist / "index.html"
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if target.suffix in (".js", ".mjs"):
            ctype = "application/javascript"
        elif target.suffix == ".wasm":
            ctype = "application/wasm"
        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        # hashed build assets can be cached; the HTML shell must always revalidate
        self.send_header("Cache-Control", "public, max-age=31536000, immutable" if "/assets/" in path else "no-cache")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Vanguard Takeoff server")
    ap.add_argument("--dist", default="web/dist", help="built web app folder")
    ap.add_argument("--data", default="data", help="folder for the database and plan files")
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8090)
    args = ap.parse_args(argv)
    data = Path(args.data).resolve()
    dist = Path(args.dist).resolve() if args.dist else None
    data.mkdir(parents=True, exist_ok=True)
    Handler.app = App(data, dist)
    threading.Thread(target=fbm_daily_loop, args=(Handler.app,), daemon=True).start()
    threading.Thread(target=bc_loop, args=(Handler.app,), daemon=True).start()
    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    httpd.daemon_threads = True
    print(f"[takeoff] Vanguard Takeoff on http://{args.host}:{args.port}  (data: {data})", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("[takeoff] stopped", flush=True)


if __name__ == "__main__":
    main()
