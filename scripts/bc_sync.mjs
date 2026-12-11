// BuildingConnected bid board reader — run by the server (backend/server.py
// → bc_start). Uses the same headless Chrome as the myFBM reader (installed by
// `python3 takeoff.py fbm-setup` into FBM_HOME), with its own browser profile
// so the BuildingConnected session survives between runs.
//
// Input (environment, never argv):
//   FBM_HOME   folder made by fbm-setup (playwright, chrome-path)
//   BC_USER, BC_PASS   the company's BuildingConnected (Autodesk) sign-in
//   BC_MODE    "list" (default): every active invite on the bid board
//              "download": the drawings of each invite in BC_IDS (comma-separated) into BC_OUT/<id>/
// Output: one JSON object per line on stdout:
//   {"step": "..."}                         progress
//   {"needs_code": true, "prompt": "..."}   waiting for FBM_HOME/bc-code.txt (5 min)
//   {"invite": {...}}                       (download) one invite's files are in
//   {"done": true, "invites": [...]}        (list) the bid board
//   {"error": "...", "step": "..."}
// On an error a screenshot and the page text go to FBM_HOME/debug/bc-last.*
//
// The bid board's pages load their data from BuildingConnected's own web
// endpoints (/api/opportunities/v2/pipeline, /api/opportunities/<id>/files,
// …/files/<folder>), the same calls the page makes for a signed-in person;
// files download through each item's downloadUrl with the session's cookies.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const HOME = process.env.FBM_HOME;
const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
if (!HOME) { say({ error: "FBM_HOME is not set — run python3 takeoff.py fbm-setup on the server." }); process.exit(1); }
let chromium;
try { ({ chromium } = createRequire(path.join(HOME, "package.json"))("playwright")); }
catch { say({ error: "The server's browser isn't installed. Run: python3 takeoff.py fbm-setup" }); process.exit(1); }

const USER = process.env.BC_USER || "", PASS = process.env.BC_PASS || "";
const MODE = process.env.BC_MODE || "list";
const IDS = (process.env.BC_IDS || "").split(",").map((s) => s.trim()).filter((s) => /^[0-9a-f]{24}$/i.test(s));
const OUT = process.env.BC_OUT || path.join(HOME, "bc-downloads");
const ORIGIN = process.env.BC_ORIGIN || "https://app.buildingconnected.com";   // BC_ORIGIN: tests only
const KEEP = /\.(pdf|zip)$/i;
const MAX_FILE = 1500 * 1024 * 1024;
const DEBUG = path.join(HOME, "debug");
const CODE_FILE = path.join(HOME, "bc-code.txt");
let step = "starting";
const progress = (s) => { step = s; say({ step: s }); };

let executablePath;
try { executablePath = fs.readFileSync(path.join(HOME, "chrome-path"), "utf8").trim() || undefined; } catch { /* Playwright's */ }
let ctx;
try {
  ctx = await chromium.launchPersistentContext(path.join(HOME, "bc-profile"), {
    executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage"],
    headless: true, viewport: { width: 1440, height: 1000 }, acceptDownloads: true,
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  });
} catch (e) {
  say({ error: `The browser wouldn't start on the server: ${String(e?.message || e).split("\n")[0]}. Run python3 takeoff.py fbm-setup again.` });
  process.exit(0);
}
const page = ctx.pages()[0] || (await ctx.newPage());
page.setDefaultTimeout(25000);

async function fail(msg, extra = {}) {
  try {
    fs.mkdirSync(DEBUG, { recursive: true });
    await page.screenshot({ path: path.join(DEBUG, "bc-last.png"), fullPage: false });
    const text = await page.locator("body").innerText().catch(() => "");
    fs.writeFileSync(path.join(DEBUG, "bc-last.txt"), `${new Date().toISOString()}\nstep: ${step}\nurl: ${page.url().split("?")[0]}\n${msg}\n\n${text.slice(0, 4000)}\n`);
  } catch { /* the error still goes out */ }
  say({ error: msg, step, ...extra });
  await ctx.close().catch(() => {});
  process.exit(0);
}
const settle = () => page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
const visible = async (loc) => { try { return await loc.first().isVisible(); } catch { return false; } };
const firstVisible = async (sels) => { for (const s of sels) { const l = page.locator(s); if (await visible(l)) return l.first(); } return null; };
const USER_FIELDS = ['input#userName', 'input[type="email"]', 'input[autocomplete="username"]', 'input[name*="email" i]', 'input[id*="email" i]', 'input[name*="user" i]'];
const PASS_FIELDS = ['input#password', 'input[type="password"]'];
const CODE_FIELDS = ['input[autocomplete="one-time-code"]', 'input[name*="otp" i]', 'input[id*="otp" i]', 'input[name*="code" i]', 'input[id*="code" i]', 'input[name*="verif" i]', 'input[id*="verif" i]'];

// the session works when the bid board's own data answers
async function signedIn() {
  if (!page.url().startsWith(ORIGIN)) return false;
  return page.evaluate(async () => { try { return (await fetch("/api/opportunities/v2/counts", { credentials: "include" })).ok; } catch { return false; } }).catch(() => false);
}
async function clickOn(re) {
  const b = page.getByRole("button", { name: re });
  if (await visible(b)) { await b.first().click().catch(() => {}); return true; }
  return false;
}
async function submit() {
  if (await clickOn(/^(next|continue|sign in|log ?in|submit|verify)$/i)) return;
  const b = await firstVisible(['button[type="submit"]', 'input[type="submit"]', '#verify_user_btn', '#btnSubmit']);
  if (b) return b.click().catch(() => {});
  await page.keyboard.press("Enter");
}
async function prompts() {
  // "Stay signed in?" / cookie banners
  for (let i = 0; i < 3; i++) {
    if (await clickOn(/^(yes|stay signed in|keep me signed in)$/i)) { await settle(); continue; }
    if (await clickOn(/^(reject all|decline|necessary only|only necessary|reject)$/i)) { await page.waitForTimeout(400); continue; }
    break;
  }
}

async function signIn() {
  progress("Opening BuildingConnected");
  await page.goto(`${ORIGIN}/opportunities/pipeline`, { waitUntil: "domcontentloaded" }).catch((e) => fail(`Couldn't open BuildingConnected (${String(e.message).split("\n")[0]}).`));
  await settle();
  await page.waitForTimeout(1500);
  if (await signedIn()) return;
  if (!USER || !PASS) await fail("Add the BuildingConnected email and password in Settings → BuildingConnected first.");
  progress("Signing in");
  for (let round = 0; round < 6 && !(await signedIn()); round++) {
    await prompts();
    const code = await firstVisible(CODE_FIELDS);
    const pass = await firstVisible(PASS_FIELDS);
    const user = await firstVisible(USER_FIELDS);
    if (code && !pass) {
      try { fs.unlinkSync(CODE_FILE); } catch { /* none */ }
      const prompt = (await page.locator("body").innerText().catch(() => "")).split("\n").map((l) => l.trim()).find((l) => /code/i.test(l) && l.length < 160) || "Autodesk sent a sign-in code by email.";
      say({ needs_code: true, prompt });
      progress("Waiting for the sign-in code");
      const until = Date.now() + 5 * 60 * 1000;
      let typed = "";
      while (Date.now() < until && !typed) {
        await page.waitForTimeout(1500);
        try { typed = fs.readFileSync(CODE_FILE, "utf8").trim(); } catch { /* not yet */ }
      }
      try { fs.unlinkSync(CODE_FILE); } catch { /* gone */ }
      if (!typed) await fail("No sign-in code was entered within 5 minutes.");
      progress("Checking the code");
      await code.fill(typed);
      await submit();
    } else if (pass) {
      if (user && !(await user.inputValue().catch(() => ""))) await user.fill(USER);
      await pass.fill(PASS);
      await submit();
    } else if (user) {
      await user.fill(USER);
      await submit();
    } else {
      // BuildingConnected's own front page: its sign-in link
      const link = page.getByRole("link", { name: /sign ?in|log ?in/i }).or(page.getByRole("button", { name: /sign ?in|log ?in|autodesk/i }));
      if (await visible(link)) await link.first().click().catch(() => {});
      else break;
    }
    await settle();
    await page.waitForTimeout(2000);
  }
  await prompts();
  if (!page.url().startsWith(ORIGIN)) { await page.goto(`${ORIGIN}/opportunities/pipeline`, { waitUntil: "domcontentloaded" }).catch(() => {}); await settle(); }
  if (!(await signedIn())) {
    const err = (await page.locator("body").innerText().catch(() => "")).split("\n").find((l) => /incorrect|invalid|wrong|locked|try again|doesn't match|not recognized/i.test(l));
    await fail(err ? `Autodesk said: ${err.trim()}` : "Couldn't sign in to BuildingConnected — check the email and password in Settings.");
  }
}

const api = (url) => page.evaluate(async (u) => {
  const r = await fetch(u, { credentials: "include", headers: { Accept: "application/json" } });
  return { status: r.status, body: r.ok ? await r.json().catch(() => null) : null };
}, url);

function inviteOf(o) {
  const loc = o.location || {};
  return {
    id: o._id, name: String(o.name || "").trim(), trade: o.tradeName || "", client: o.client?.company?.name || "",
    city: loc.city || "", state: loc.state || "", due: o.dateDue || null, invited: o.dateInvited || o.dateCreated || null,
    workflow: o.workflowState || "", nda: !!o.isNdaRequired,
  };
}

async function listInvites() {
  progress("Reading the bid board");
  const out = new Map();
  // new invites land in Undecided; accepted ones are kept up to date too
  for (const wf of ["UNDECIDED", "ACCEPTED"]) {
    for (const who of ["ALL", "IM_FOLLOWING"]) {
      let start = 0, total = Infinity, ok = false;
      while (start < total && start < 2000) {
        const q = `/api/opportunities/v2/pipeline?startIndex=${start}&count=100&order=desc&userFilter=${who}&workflowStates[]=${wf}&sortKey=DATE_INVITED&archiveFilter=ACTIVE_ONLY`;
        const r = await api(q);
        if (r.status !== 200 || !r.body) break;
        ok = true;
        total = r.body.total ?? 0;
        for (const o of r.body.results || []) out.set(o._id, inviteOf(o));
        if (!(r.body.results || []).length) break;
        start += 100;
      }
      if (ok) break;   // "everyone's" worked — no need for "I'm following"
    }
  }
  return [...out.values()];
}

const safe = (s) => String(s || "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 120) || "file";

async function downloadInvite(id) {
  const info = await api(`/api/opportunities/${id}`);
  if (info.status !== 200 || !info.body) return { id, error: `BuildingConnected answered ${info.status} for this invite.` };
  const inv = inviteOf(info.body);
  const dir = path.join(OUT, id);
  fs.mkdirSync(dir, { recursive: true });
  const files = [], skipped = [];
  const walk = async (url, rel, depth) => {
    const r = await api(url);
    if (r.status !== 200 || !r.body) { skipped.push({ name: rel || "(files)", why: `answered ${r.status}` }); return; }
    for (const it of r.body.items || []) {
      const name = safe(it.name);
      if (it.type === "FOLDER") { if (depth < 6) await walk(`/api/opportunities/${id}/files/${it._id}`, rel ? `${rel}/${name}` : name, depth + 1); continue; }
      if (!KEEP.test(name)) { skipped.push({ name: rel ? `${rel}/${name}` : name, why: "not a PDF or zip" }); continue; }
      if ((it.size || 0) > MAX_FILE) { skipped.push({ name, why: "too large" }); continue; }
      if (it.isCorrupted || it.status && it.status !== "ACTIVE") { skipped.push({ name, why: "not available" }); continue; }
      const target = path.join(dir, ...(rel ? rel.split("/") : []), name);
      progress(`Downloading ${inv.name.slice(0, 50)}: ${name.slice(0, 60)}`);
      try {
        const res = await page.request.get(new URL(it.downloadUrl, ORIGIN).toString(), { timeout: 15 * 60 * 1000 });
        if (!res.ok()) { skipped.push({ name, why: `download answered ${res.status()}` }); continue; }
        const buf = await res.body();
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, buf);
        files.push({ path: path.relative(dir, target), size: buf.length });
      } catch (e) { skipped.push({ name, why: String(e?.message || e).split("\n")[0].slice(0, 120) }); }
    }
  };
  await walk(`/api/opportunities/${id}/files`, "", 0);
  return { ...inv, dir, files, skipped, description: String(info.body.description || "").slice(0, 4000) };
}

await signIn();
if (MODE === "download") {
  for (const id of IDS) {
    try { say({ invite: await downloadInvite(id) }); }
    catch (e) { say({ invite: { id, error: String(e?.message || e).split("\n")[0].slice(0, 200) } }); }
  }
  say({ done: true });
} else {
  const invites = await listInvites();
  if (!invites.length) await fail("Signed in, but the bid board came back empty — BuildingConnected may have changed its pages.");
  say({ done: true, invites });
}
await ctx.close().catch(() => {});
