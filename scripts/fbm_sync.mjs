// myFBM price reader — run by the server (backend/server.py → /api/fbm/sync).
//
// Signs in to myfbm.com in a headless Chromium with the account saved in
// Settings, opens the saved list named in Settings ("My Lists"), and prints
// every item on it with the account's price. The browser profile is kept in
// FBM_HOME/profile, so a session survives between runs and a sign-in code is
// needed only when myFBM asks for one again.
//
// Input (environment, never argv, so nothing shows in `ps`):
//   FBM_HOME   folder made by `python3 takeoff.py fbm-setup` (playwright lives here)
//   FBM_USER, FBM_PASS, FBM_LIST (list name; blank = the only list, or the first)
// Output: one JSON object per line on stdout:
//   {"step": "..."}                         progress
//   {"needs_code": true, "prompt": "..."}   waiting for FBM_HOME/code.txt (5 min)
//   {"done": true, "list": "...", "items": [{sku, name, unit, unit_cost}], "lists": [...]}
//   {"error": "...", "step": "...", "lists": [...]}
// On an error a screenshot and the page HTML are saved to FBM_HOME/debug/.
//
// myFBM's pages aren't documented, so this reads them the way a person would:
// by the words on buttons and fields, and by the item data the page itself
// loads (any JSON with product numbers and prices), with the visible rows as
// the fallback.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const HOME = process.env.FBM_HOME;
const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
if (!HOME) { say({ error: "FBM_HOME is not set — run python3 takeoff.py fbm-setup on the server." }); process.exit(1); }
let chromium;
try { ({ chromium } = createRequire(path.join(HOME, "package.json"))("playwright")); }
catch { say({ error: "The browser for myFBM isn't installed on the server. Run: python3 takeoff.py fbm-setup" }); process.exit(1); }

const USER = process.env.FBM_USER || "", PASS = process.env.FBM_PASS || "", LIST = (process.env.FBM_LIST || "").trim();
const START = process.env.FBM_START || "https://www.myfbm.com/";   // FBM_START: tests only
const DEBUG = path.join(HOME, "debug");
const CODE_FILE = path.join(HOME, "code.txt");
let step = "starting";
const progress = (s) => { step = s; say({ step: s }); };

// Google Chrome when fbm-setup found or installed it (FBM_HOME/chrome-path),
// else Playwright's own Chromium
let executablePath;
try { executablePath = fs.readFileSync(path.join(HOME, "chrome-path"), "utf8").trim() || undefined; } catch { /* Playwright's */ }
let ctx;
try {
  ctx = await chromium.launchPersistentContext(path.join(HOME, "profile"), {
  executablePath, args: ["--no-sandbox", "--disable-dev-shm-usage"],
  headless: true, viewport: { width: 1440, height: 1000 },
  userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  });
} catch (e) {
  say({ error: `The browser wouldn't start on the server: ${String(e?.message || e).split("\n")[0]}. Run python3 takeoff.py fbm-setup again.` });
  process.exit(0);
}
const page = ctx.pages()[0] || (await ctx.newPage());
page.setDefaultTimeout(20000);

// every JSON the site loads is kept: list items usually arrive this way
const jsonSeen = [];
page.on("response", async (r) => {
  try {
    if (!/json/i.test(r.headers()["content-type"] || "")) return;
    const body = await r.json();
    jsonSeen.push({ url: r.url(), body });
    if (jsonSeen.length > 400) jsonSeen.shift();
  } catch { /* not JSON after all */ }
});

async function fail(msg, extra = {}) {
  try {
    fs.mkdirSync(DEBUG, { recursive: true });
    await page.screenshot({ path: path.join(DEBUG, "last.png"), fullPage: false });
    fs.writeFileSync(path.join(DEBUG, "last.html"), await page.content());
    fs.writeFileSync(path.join(DEBUG, "last.txt"), `${new Date().toISOString()}\nstep: ${step}\nurl: ${page.url()}\n${msg}\n\nloaded:\n${jsonSummary()}\n`);
  } catch { /* the error still goes out */ }
  say({ error: msg, step, url: page.url(), ...extra });
  await ctx.close().catch(() => {});
  process.exit(0);
}
const settle = () => page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
const visible = async (loc) => { try { return await loc.first().isVisible(); } catch { return false; } };
const firstVisible = async (sels) => { for (const s of sels) { const l = page.locator(s); if (await visible(l)) return l.first(); } return null; };

const USER_FIELDS = ['input[type="email"]', 'input[autocomplete="username"]', 'input[name*="user" i]', 'input[id*="user" i]', 'input[name*="email" i]', 'input[id*="email" i]', 'input[name*="login" i]'];
const PASS_FIELDS = ['input[type="password"]'];
const CODE_FIELDS = ['input[autocomplete="one-time-code"]', 'input[name*="otp" i]', 'input[id*="otp" i]', 'input[name*="code" i]', 'input[id*="code" i]', 'input[name*="verif" i]', 'input[id*="verif" i]', 'input[name*="passcode" i]'];

// Prompts that sit on top of the page: myFBM's "Switching to Canada" (the
// account is with FBM Canada: switch), and cookie banners (decline what isn't
// needed). Called after every page change.
async function clearPrompts() {
  for (let i = 0; i < 3; i++) {
    const sw = page.getByRole("button", { name: /^switch to (canada|the us|us|united states)/i });
    if (await visible(sw)) { progress("Switching to FBM Canada"); await sw.first().click().catch(() => {}); await settle(); await page.waitForTimeout(1000); continue; }
    const cookie = page.getByRole("button", { name: /^(reject all|decline|reject|necessary only|only necessary)/i });
    if (await visible(cookie)) { await cookie.first().click().catch(() => {}); await page.waitForTimeout(400); continue; }
    break;
  }
}
// where myFBM ended up (the Canadian site after a switch)
// (myfbm.com/ca/… keeps its /ca/)
const here = () => {
  try { const u = new URL(page.url()); const seg = u.pathname.split("/")[1] || ""; return u.origin + "/" + (/^[a-z]{2}$/i.test(seg) ? seg + "/" : ""); }
  catch { return START; }
};

async function signedIn() {
  if (await visible(page.getByRole("button", { name: /sign out|log ?out/i }))) return true;
  if (await visible(page.getByRole("link", { name: /sign out|log ?out|my account|my lists/i }))) return true;
  // the new MyFBM: "My Tools" menu and the "Ordering For" job picker only show signed in
  if (await visible(page.getByText(/^(my tools|ordering for)$/i))) return true;
  return false;
}
async function clickSubmit() {
  const b = await firstVisible(['button[type="submit"]', 'input[type="submit"]']);
  if (b) return b.click();
  const named = page.getByRole("button", { name: /^(sign in|log ?in|next|continue|submit|verify)$/i });
  if (await visible(named)) return named.first().click();
  await page.keyboard.press("Enter");
}

async function signIn() {
  progress("Opening myFBM");
  await page.goto(START, { waitUntil: "domcontentloaded" }).catch((e) => fail(`Couldn't open myfbm.com (${String(e.message).split("\n")[0].replace(/^page\.goto:\s*/, "")}).`));
  await settle();
  await clearPrompts();
  if (await signedIn()) return;
  if (!USER || !PASS) await fail("Add your myFBM username and password in Settings → myFBM first.");
  progress("Signing in");
  if (!(await firstVisible(PASS_FIELDS)) && !(await firstVisible(USER_FIELDS))) {
    const link = page.getByRole("link", { name: /sign ?in|log ?in/i }).or(page.getByRole("button", { name: /sign ?in|log ?in/i }));
    if (await visible(link)) { await link.first().click(); await settle(); }
  }
  const u = await firstVisible(USER_FIELDS);
  if (!u && !(await firstVisible(PASS_FIELDS))) await fail("Couldn't find myFBM's sign-in form.");
  if (u) { await u.fill(USER); }
  let p = await firstVisible(PASS_FIELDS);
  if (!p) {   // username first, password on the next page
    await clickSubmit(); await settle();
    p = await firstVisible(PASS_FIELDS);
    if (!p) await fail("myFBM didn't ask for a password after the username — check the username in Settings.");
  }
  await p.fill(PASS);
  await clickSubmit();
  await settle();
  await page.waitForTimeout(1500);
  await clearPrompts();
  // the switch to FBM Canada can land on that site's own sign-in: once more
  if ((await firstVisible(PASS_FIELDS)) && !(await signedIn())) {
    progress("Signing in to FBM Canada");
    const u2 = await firstVisible(USER_FIELDS);
    if (u2) await u2.fill(USER);
    const p2 = await firstVisible(PASS_FIELDS);
    if (p2) { await p2.fill(PASS); await clickSubmit(); await settle(); await page.waitForTimeout(1500); await clearPrompts(); }
  }
  // a sign-in code (text or email)
  const codeBox = await firstVisible(CODE_FIELDS);
  if (codeBox && !(await signedIn())) {
    try { fs.unlinkSync(CODE_FILE); } catch { /* none */ }
    const prompt = (await page.locator("body").innerText().catch(() => "")).split("\n").map((l) => l.trim()).find((l) => /code/i.test(l) && l.length < 160) || "myFBM sent a sign-in code.";
    say({ needs_code: true, prompt });
    progress("Waiting for the sign-in code");
    const until = Date.now() + 5 * 60 * 1000;
    let code = "";
    while (Date.now() < until && !code) {
      await page.waitForTimeout(1500);
      try { code = fs.readFileSync(CODE_FILE, "utf8").trim(); } catch { /* not yet */ }
    }
    try { fs.unlinkSync(CODE_FILE); } catch { /* gone */ }
    if (!code) await fail("No sign-in code was entered within 5 minutes.");
    progress("Checking the code");
    await codeBox.fill(code);
    await clickSubmit();
    await settle();
    await page.waitForTimeout(1500);
    await clearPrompts();
  }
  if ((await firstVisible(PASS_FIELDS)) && !(await signedIn())) {
    const err = (await page.locator("body").innerText().catch(() => "")).split("\n").find((l) => /incorrect|invalid|wrong|locked|try again/i.test(l));
    await fail(err ? `myFBM said: ${err.trim()}` : "Still on the sign-in page — check the username and password in Settings.");
  }
  // a robot check that's actually on screen (sites load invisible reCAPTCHA
  // on every page, so the page's code alone says nothing)
  const challenge = page.locator('iframe[src*="recaptcha/api2/bframe"], iframe[src*="hcaptcha.com"][src*="challenge"], iframe[title*="challenge" i]')
    .or(page.getByText(/i'?m not a robot|verify (that )?you are (a )?human|are you a robot/i));
  if (await visible(challenge) && !(await signedIn())) await fail("myFBM asked to prove it's not a robot. Sign in once yourself in a normal browser, then try again later.");
}

// ── the list ──
const priceOf = (v) => {
  if (typeof v === "number" && isFinite(v)) return v;
  const m = String(v ?? "").replace(/,/g, "").match(/\$?\s*(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
};
const KEY = {
  sku: /^(sku|item(no|number|id|code)?|product(no|number|code|id)|part(no|number)|itemnumber|productnumber|materialnumber|catalognumber)$/i,
  name: /^(name|description|desc|productname|itemdescription|shortdescription|title|displayname)$/i,
  price: /^(price|unitprice|yourprice|netprice|customerprice|sellprice|listprice|amount|pricevalue|contractprice)$/i,
  unit: /^(uom|unit|unitofmeasure|priceuom|sellinguom|salesuom|um)$/i,
};
const flatKeys = (o) => Object.keys(o || {}).map((k) => [k, k.replace(/[^a-z]/gi, "")]);
function pick(o, re) {
  for (const [k, kk] of flatKeys(o)) if (re.test(kk) && o[k] != null && typeof o[k] !== "object") return o[k];
  // a bare "code"/"id" is a product number when the object is a product
  // ({code, name}) or sits under a product/item key ({product: {code}})
  if (re === KEY.sku) {
    const hasName = flatKeys(o).some(([, kk]) => KEY.name.test(kk));
    for (const [k, kk] of flatKeys(o)) if (hasName && /^(code|sku|number)$/i.test(kk) && o[k] != null && typeof o[k] !== "object") return o[k];
    for (const [k] of flatKeys(o)) if (/^(product|item|material)$/i.test(k) && o[k] && typeof o[k] === "object" && !Array.isArray(o[k])) {
      for (const [k2, kk2] of flatKeys(o[k])) if ((re.test(kk2) || /^(code|id|sku|number)$/i.test(kk2)) && o[k][k2] != null && typeof o[k][k2] !== "object") return o[k][k2];
    }
  }
  for (const [k] of flatKeys(o)) if (o[k] && typeof o[k] === "object" && !Array.isArray(o[k])) {   // price: {value, uom}
    for (const [k2, kk2] of flatKeys(o[k])) if (re.test(kk2) && o[k][k2] != null && typeof o[k][k2] !== "object") return o[k][k2];
    if (re === KEY.price && /price/i.test(k)) { const v = o[k].value ?? o[k].amount; if (v != null) return v; }
  }
  return null;
}
function itemsFromJson(body) {
  const found = [];
  const walk = (x, depth) => {
    if (!x || depth > 8) return;
    if (Array.isArray(x)) {
      const rows = x.filter((o) => o && typeof o === "object" && !Array.isArray(o))
        .map((o) => ({ sku: pick(o, KEY.sku), name: pick(o, KEY.name), unit_cost: priceOf(pick(o, KEY.price)), unit: pick(o, KEY.unit) }))
        .filter((r) => r.sku != null && r.unit_cost != null);
      if (rows.length >= Math.max(1, x.length * 0.5)) found.push(rows);
      for (const o of x) walk(o, depth + 1);
    } else if (typeof x === "object") for (const v of Object.values(x)) walk(v, depth + 1);
  };
  walk(body, 0);
  return found;
}
// Prices often load after the items (a second call per page of items): every
// object with a product number anywhere in what the page loaded adds what it
// has — name, unit, price — and the largest group of product numbers that
// arrived together is taken as the list.
function mergedFromJson() {
  const info = new Map();   // sku → { name, unit, unit_cost }
  let groups = [];
  const walk = (x, depth) => {
    if (!x || depth > 9) return;
    if (Array.isArray(x)) {
      const skus = [];
      for (const o of x) {
        if (!o || typeof o !== "object" || Array.isArray(o)) continue;
        const sku = pick(o, KEY.sku);
        if (sku == null || sku === "") continue;
        const k = String(sku).trim();
        skus.push(k);
        const cur = info.get(k) || {};
        const name = pick(o, KEY.name), unit = pick(o, KEY.unit), price = priceOf(pick(o, KEY.price));
        info.set(k, { name: cur.name || (name != null ? String(name) : ""), unit: cur.unit || (unit != null ? String(unit) : ""), unit_cost: cur.unit_cost ?? price });
      }
      if (skus.length) groups.push(skus);
      for (const o of x) walk(o, depth + 1);
    } else if (typeof x === "object") for (const v of Object.values(x)) walk(v, depth + 1);
  };
  for (const j of jsonSeen) walk(j.body, 0);
  groups = groups.sort((a, b) => b.length - a.length);
  const list = groups[0] || [];
  return list.map((sku) => ({ sku, ...info.get(sku) })).filter((r) => r.unit_cost != null);
}
// for the debug note: what JSON the page loaded, and the keys of its objects
function jsonSummary() {
  return jsonSeen.slice(-40).map((j) => {
    const keys = new Set();
    const walk = (x, d) => { if (!x || d > 5 || keys.size > 40) return; if (Array.isArray(x)) { if (x[0]) walk(x[0], d + 1); } else if (typeof x === "object") for (const [k, v] of Object.entries(x)) { keys.add(k); walk(v, d + 1); } };
    walk(j.body, 0);
    return `${j.url.replace(/\?.*/, "")}  [${[...keys].slice(0, 40).join(", ")}]`;
  }).join("\n");
}
// wait for the list to finish loading: items read the same way twice in a row
async function readItemsWhenLoaded(maxMs = 45000) {
  const until = Date.now() + maxMs;
  let last = -1, best = [];
  while (Date.now() < until) {
    let rows = mergedFromJson();
    for (const j of jsonSeen) for (const r of itemsFromJson(j.body)) if (r.length > rows.length) rows = r;
    const fromPage = await itemsFromPage().catch(() => []);
    if (fromPage.length > rows.length) rows = fromPage;
    if (rows.length > best.length) best = rows;
    if (best.length && best.length === last) break;
    last = best.length;
    await page.waitForTimeout(best.length ? 2000 : 1500);
    if (!best.length) await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {});
  }
  return best;
}

async function itemsFromPage() {
  // visible rows: product number + a $ price in the same row
  return page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('tr, [role="row"], li, [class*="item" i], [class*="product" i], [class*="line" i]'));
    const out = [];
    const seen = new Set();
    for (const r of rows) {
      const t = (r.innerText || "").trim();
      if (!t || t.length > 600 || !/\$\s*\d/.test(t)) continue;
      const sku = (t.match(/(?:item|sku|product|part)\s*(?:#|no\.?|number)?\s*:?\s*([A-Z0-9][A-Z0-9-]{2,})/i) || [])[1];
      if (!sku || seen.has(sku)) continue;
      // the innermost row holding this sku wins (outer containers repeat it)
      if (Array.from(r.querySelectorAll("*")).some((c) => c !== r && rows.includes(c) && (c.innerText || "").includes(sku) && /\$\s*\d/.test(c.innerText || ""))) continue;
      seen.add(sku);
      const price = Number((t.match(/\$\s*([\d,]+(?:\.\d+)?)/) || [])[1]?.replace(/,/g, ""));
      const unit = (t.match(/\$\s*[\d,.]+\s*(?:\/|per)\s*([A-Za-z]{1,6})/) || [])[1] || "";
      const lines = t.split(/[\n\t]+/).map((l) => l.trim()).filter((l) => l && !/\$/.test(l) && !l.includes(sku) && l.length > 6);
      const name = lines.sort((a, b) => b.length - a.length)[0] || "";
      out.push({ sku, name, unit_cost: price, unit });
    }
    return out;
  });
}
async function scrollAll() {
  let last = 0;
  for (let i = 0; i < 30; i++) {
    const h = await page.evaluate(() => { window.scrollTo(0, document.body.scrollHeight); return document.body.scrollHeight; });
    await page.waitForTimeout(700);
    const more = page.getByRole("button", { name: /load more|show more|view more/i });
    if (await visible(more)) { await more.first().click().catch(() => {}); await settle(); continue; }
    if (h === last) break;
    last = h;
  }
}

async function openList() {
  progress("Opening your lists");
  let link = page.getByRole("link", { name: /my lists|^lists$|saved lists/i });
  if (!(await visible(link))) {
    // the new MyFBM keeps lists under the "My Tools" menu
    const tools = page.getByRole("button", { name: /my tools/i }).or(page.getByText(/^my tools$/i));
    if (await visible(tools)) { await tools.first().click().catch(() => {}); await page.waitForTimeout(800); }
    link = page.getByRole("link", { name: /my lists|^lists$|saved lists/i }).or(page.getByRole("menuitem", { name: /my lists|lists/i })).or(page.getByText(/^my lists$/i));
  }
  if (await visible(link)) { await link.first().click(); await settle(); await clearPrompts(); }
  else {
    for (const u of ["my-lists", "lists", "account/lists", "account/my-lists", "mylists"]) {
      const r = await page.goto(new URL(u, here()).href, { waitUntil: "domcontentloaded" }).catch(() => null);
      await settle();
      await clearPrompts();
      if (r && r.ok() && /list/i.test(await page.title() + (await page.locator("h1, h2").first().innerText().catch(() => "")))) break;
    }
  }
  // the list names on the page (links / cards whose text is short)
  const names = (await page.locator('a, button, [role="link"]').evaluateAll((els) => els.map((e) => (e.innerText || "").trim()).filter((t) => t && t.length < 60 && !/\n/.test(t)))).filter((t, i, a) => a.indexOf(t) === i);
  const listy = names.filter((t) => !/^(my lists|lists|home|cart|orders|jobs|account|sign out|log ?out|products|shop|deals|help|contact|menu|search)$/i.test(t));
  if (LIST) {
    const target = page.getByText(LIST, { exact: true }).or(page.getByRole("link", { name: new RegExp(LIST.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") }));
    if (!(await visible(target))) await fail(`Couldn't find a list named “${LIST}” on myFBM.`, { lists: listy.slice(0, 40) });
    await target.first().click();
    await settle();
  }
  return listy;
}

// ── search mode: one myFBM product search per material the list doesn't have ──
const SEARCH_BOX = ['input[type="search"]', 'input[name*="search" i]', 'input[id*="search" i]', 'input[placeholder*="search" i]', 'input[aria-label*="search" i]', 'input[name="q"]'];
async function searchOne(q) {
  let box = await firstVisible(SEARCH_BOX);
  if (!box) { await page.goto(here(), { waitUntil: "domcontentloaded" }); await settle(); await clearPrompts(); box = await firstVisible(SEARCH_BOX); }
  if (!box) throw new Error("Couldn't find myFBM's search box.");
  await box.fill("");
  await box.fill(q);
  jsonSeen.length = 0;   // only what the results page loads
  await box.press("Enter");
  await settle();
  const best = await readItemsWhenLoaded(20000);
  return best.slice(0, 6).map((r) => ({ sku: String(r.sku).trim(), name: String(r.name || "").trim(), unit: String(r.unit || "").trim().toLowerCase(), unit_cost: r.unit_cost }));
}

if (process.env.FBM_MODE === "search") {
  try {
    let queries = [];
    try { queries = JSON.parse(fs.readFileSync(process.env.FBM_QUERIES_FILE || path.join(HOME, "queries.json"), "utf8")); } catch { /* none */ }
    if (!queries.length) await fail("Nothing to search for.");
    await signIn();
    const results = {};
    for (let i = 0; i < queries.length; i++) {
      const { id, q } = queries[i];
      progress(`Searching myFBM ${i + 1} of ${queries.length}: ${q}`);
      try { results[id] = await searchOne(q); } catch (e) { results[id] = []; if (i === 0) await fail(String(e?.message || e).split("\n")[0]); }
      say({ found: { id, items: results[id] } });
      await page.waitForTimeout(1200);   // one search at a time, at a person's pace
    }
    say({ done: true, results });
    await ctx.close();
  } catch (e) {
    await fail(`Stopped: ${String(e?.message || e).split("\n")[0]}`);
  }
  process.exit(0);
}

try {
  await signIn();
  const lists = await openList();
  progress("Reading the list");
  let best = await readItemsWhenLoaded();
  if (best.length) { await scrollAll(); const more = await readItemsWhenLoaded(10000); if (more.length > best.length) best = more; }
  if (!best.length) await fail("Signed in, but couldn't read any items with prices on that list.", { lists: lists.slice(0, 40) });
  const items = best.map((r) => ({ sku: String(r.sku).trim(), name: String(r.name || "").trim(), unit: String(r.unit || "").trim().toLowerCase(), unit_cost: r.unit_cost }))
    .filter((r, i, a) => a.findIndex((x) => x.sku === r.sku) === i);
  say({ done: true, list: LIST || (await page.locator("h1").first().innerText().catch(() => "")) || "", items, lists: lists.slice(0, 40) });
  await ctx.close();
} catch (e) {
  await fail(`Stopped: ${String(e?.message || e).split("\n")[0]}`);
}
