import { createWorker, PSM } from "tesseract.js";
import { recognizeWithClaude, describeClaudeError } from "./claude.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const VAR = { n: "Normal", h: "Holo", r: "Reverse Holo", 1: "1. Edition", s: "Promo-Stempel" };
const ASP = 63 / 88;
const LS = "kartenscanner.";

/* ---------------- data ---------------- */
let SETS = [], SET = {}, CARDS = [], CARD = {}, DEX = [], BYNUM = new Map(), PR = {}, CODES = new Set();
const normNo = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^([A-Z]*)0+(\d)/, "$1$2");
function deName(c) {
  if (c.st !== "P" || !c.dex.length) return c.name;
  let n = c.name;
  for (const d of c.dex) { const x = DEX[d]; if (x && x.en && x.de) n = n.replace(x.en, x.de); }
  return n;
}
const price = (id, v) => { const p = PR[id]; if (!p) return 0; if (v === "r" && p[3] > 0) return p[3]; return p[0] || p[1] || p[4] || p[2] || 0; };
const eur = (v) => (v > 0 ? v.toLocaleString("de-DE", { style: "currency", currency: "EUR" }) : "");

async function loadData() {
  const [db, pr] = await Promise.all([fetch("data/db.json").then((r) => r.json()), fetch("data/prices.json").then((r) => r.json()).catch(() => ({}))]);
  SETS = db.sets.map(([id, name, series, pt, total, code, date]) => ({ id, name, series, pt, total, code, date }));
  for (const s of SETS) { SET[s.id] = s; if (s.code && /^[A-Z0-9]{2,4}$/.test(s.code)) CODES.add(s.code); }
  CARDS = db.cards.map(([s, no, name, st, r, dex, hp, ty]) => ({ id: s + "-" + no, s, no, name, st, r, dex, hp, ty }));
  for (const c of CARDS) { CARD[c.id] = c; const k = normNo(c.no); if (!BYNUM.has(k)) BYNUM.set(k, []); BYNUM.get(k).push(c); }
  for (const [d, de, en] of db.dex) DEX[d] = { d, de, en };
  PR = pr;
}

/* ---------------- settings & saved list ---------------- */
const settings = Object.assign({ lang: "de", auto: false, photos: true, key: "" }, readLS("settings", {}));
let items = readLS("items", []);
function readLS(k, d) { try { const v = localStorage.getItem(LS + k); return v ? JSON.parse(v) : d; } catch { return d; } }
function writeLS(k, v) { try { localStorage.setItem(LS + k, JSON.stringify(v)); return true; } catch { return false; } }
function saveItems() {
  if (writeLS("items", items)) return;
  // storage full: keep the cards, drop the oldest photos
  for (const it of items) { if (it.img) { delete it.img; if (writeLS("items", items)) { toast("Speicher voll – ältere Fotos wurden entfernt"); return; } } }
  toast("Speichern im Browser fehlgeschlagen");
}

/* ---------------- text matching ---------------- */
const letters = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
function dice(a, b) {
  a = letters(a); b = letters(b);
  if (a.length < 2 || b.length < 2) return 0;
  const grams = new Map();
  for (let i = 0; i < a.length - 1; i++) { const g = a.slice(i, i + 2); grams.set(g, (grams.get(g) || 0) + 1); }
  let hit = 0;
  for (let i = 0; i < b.length - 1; i++) { const g = b.slice(i, i + 2); const n = grams.get(g); if (n) { hit++; grams.set(g, n - 1); } }
  return (2 * hit) / (a.length + b.length - 2);
}
/** Best similarity between the OCR'd name line and a card's English or German name. */
function nameSim(top, c) {
  const words = String(top || "").split(/\s+/).filter((w) => letters(w).length >= 2);
  let best = 0;
  for (const n of [c.name, deName(c)]) {
    const L = letters(n).length;
    for (let i = 0; i < words.length; i++) {
      let acc = "";
      for (let j = i; j < Math.min(words.length, i + 4); j++) { acc += words[j]; if (letters(acc).length > L * 1.6) break; best = Math.max(best, dice(acc, n)); }
    }
  }
  return best;
}
/** Reads collector number, total and set code from the OCR text and ranks the matching cards. */
function ocrMatch(bottom, top) {
  const up = bottom.toUpperCase().replace(/[|\\]/g, "/").replace(/(\d)\s*[IL]\s*(\d)/g, "$1/$2");
  const pools = [];
  for (const m of up.matchAll(/(?:^|[^0-9])(\d{1,3})\s*\/\s*(\d{2,3})(?![0-9])/g)) {
    const no = normNo(m[1]), tot = +m[2];
    const list = (BYNUM.get(no) || []).filter((c) => SET[c.s].pt === tot);
    if (list.length) pools.push(...list);
  }
  for (const m of up.matchAll(/\b(TG|GG|SV|RC|SWSH|SM|XY|BW|HGSS|DP|SVP)\s?0*(\d{1,3})\b/g)) pools.push(...(BYNUM.get(normNo(m[1] + m[2])) || []));
  const codes = [...up.matchAll(/\b[A-Z0-9]{3}\b/g)].map((m) => m[0]).filter((t) => CODES.has(t));
  let pool = [...new Set(pools)];
  const withCode = codes.length ? pool.filter((c) => codes.includes(SET[c.s].code)) : [];
  if (withCode.length) pool = withCode;
  const ranked = pool.map((c) => ({ c, sim: nameSim(top, c) })).sort((a, b) => b.sim - a.sim);
  const best = ranked[0];
  const confident = !!best && ((ranked.length === 1 && (withCode.length > 0 || best.sim >= 0.35)) || (best.sim >= 0.55 && best.sim - (ranked[1]?.sim || 0) >= 0.2));
  // nothing via the number: fall back to name alone (shown for confirmation only)
  if (!ranked.length && letters(top).length >= 4) {
    const r2 = CARDS.map((c) => ({ c, sim: nameSim(top, c) })).filter((x) => x.sim >= 0.6).sort((a, b) => b.sim - a.sim || b.c.s.localeCompare(a.c.s)).slice(0, 6);
    return { cands: r2.map((x) => x.c), confident: false, raw: { bottom, top } };
  }
  return { cands: ranked.slice(0, 6).map((x) => x.c), confident, raw: { bottom, top } };
}
/** Ranks cards against Claude's reading (same scoring as the Kartenordner scanner). */
function claudeMatch(r) {
  const no = normNo(String(r.number || "").split("/")[0]);
  const tot = parseInt(r.total, 10) || 0;
  const code = String(r.set_code || "").toUpperCase().trim();
  const sname = String(r.set_name || "").toLowerCase();
  const nm = r.pokemon_en || r.name || "";
  let pool = no ? BYNUM.get(no) || [] : [];
  if (!pool.length && nm) pool = CARDS.filter((c) => nameSim(nm, c) >= 0.7);
  const scored = pool.map((c) => {
    const s = SET[c.s]; let sc = 0;
    if (no && normNo(c.no) === no) sc += 3;
    if (tot && s.pt === tot) sc += 4;
    if (code && s.code === code) sc += 5;
    if (sname && s.name.toLowerCase() === sname) sc += 4; else if (sname.length > 3 && s.name.toLowerCase().includes(sname)) sc += 2;
    sc += Math.round(Math.max(nameSim(r.name, c), nameSim(r.pokemon_en, c)) * 4);
    if (r.hp && String(r.hp) === c.hp) sc += 1;
    return { c, sc };
  }).sort((a, b) => b.sc - a.sc);
  const t0 = scored[0]?.sc || 0, t1 = scored[1]?.sc || 0;
  return { cands: scored.slice(0, 6).map((x) => x.c), confident: t0 >= 11 && t0 - t1 >= 3 };
}
function search(q, lim = 8) {
  q = q.toLowerCase().trim(); if (!q) return [];
  const t = q.split(/\s+/), out = [];
  for (let i = CARDS.length - 1; i >= 0 && out.length < lim; i--) {
    const c = CARDS[i], s = SET[c.s];
    const h = (deName(c) + " " + c.name + " " + s.name + " " + s.code + " " + c.no + " " + c.no + "/" + s.pt).toLowerCase();
    if (t.every((w) => h.includes(w))) out.push(c);
  }
  return out;
}

/* ---------------- image helpers ---------------- */
function refine(src, b) {
  // snap each side of the box to the strongest nearby edge (same idea as in the Kartenordner)
  const [x0, y0, x1, y1] = b, bw = x1 - x0, bh = y1 - y0, m = Math.max(bw, bh) * 0.1;
  const R = [Math.max(0, x0 - m), Math.max(0, y0 - m), Math.min(src.width, x1 + m), Math.min(src.height, y1 + m)];
  const rw = R[2] - R[0], rh = R[3] - R[1], k = Math.min(1, 320 / Math.max(rw, rh));
  const w = Math.max(8, Math.round(rw * k)), h = Math.max(8, Math.round(rh * k));
  const cv = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(src, R[0], R[1], rw, rh, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
  const L = (x0 - R[0]) * k, T = (y0 - R[1]) * k, Rr = (x1 - R[0]) * k, B = (y1 - R[1]) * k, mm = m * k;
  const col = new Float32Array(w), row = new Float32Array(h);
  for (let y = Math.round(T + (B - T) * 0.15); y < Math.round(B - (B - T) * 0.15); y++) for (let x = 1; x < w - 1; x++) col[x] += Math.abs(g[y * w + x + 1] - g[y * w + x - 1]);
  for (let x = Math.round(L + (Rr - L) * 0.15); x < Math.round(Rr - (Rr - L) * 0.15); x++) for (let y = 1; y < h - 1; y++) row[y] += Math.abs(g[(y + 1) * w + x] - g[(y - 1) * w + x]);
  const snap = (p, pos) => {
    const a = Math.max(1, Math.round(pos - mm)), z = Math.min(p.length - 2, Math.round(pos + mm));
    let best = -1, bi = pos; const vals = [];
    for (let i = a; i <= z; i++) { const v = p[i - 1] + p[i] * 2 + p[i + 1]; vals.push(v); if (v > best) { best = v; bi = i; } }
    vals.sort((q, r) => q - r);
    return best > (vals[vals.length >> 1] || 0) * 2.2 && best > 0 ? bi : pos;
  };
  const nb = [snap(col, L) / k + R[0], snap(row, T) / k + R[1], snap(col, Rr) / k + R[0], snap(row, B) / k + R[1]];
  const nw = nb[2] - nb[0], nh = nb[3] - nb[1], asp = nw / nh;
  if (nw < bw * 0.7 || nh < bh * 0.7 || asp < ASP * 0.85 || asp > ASP * 1.15) return b;
  return nb;
}
function cropCard(src, box) {
  const [x0, y0, x1, y1] = box;
  const cv = Object.assign(document.createElement("canvas"), { width: 630, height: 880 });
  cv.getContext("2d").drawImage(src, x0, y0, x1 - x0, y1 - y0, 0, 0, 630, 880);
  return cv;
}
/** Cuts a horizontal strip out of the card, upscales it and binarises it with a local
 *  threshold (card frames mix white borders, coloured panels and dark text). */
function strip(card, y0, y1, invert) {
  const sh = (y1 - y0) * card.height, W = 1400, H = Math.round((sh / card.width) * W);
  const cv = Object.assign(document.createElement("canvas"), { width: W, height: H });
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(card, 0, y0 * card.height, card.width, sh, 0, 0, W, H);
  const im = ctx.getImageData(0, 0, W, H), d = im.data, n = W * H;
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
  // integral image for the local mean
  const I = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let row = 0; for (let x = 0; x < W; x++) { row += g[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row; } }
  const r = Math.max(8, Math.round(H * 0.22));
  for (let y = 0; y < H; y++) {
    const ya = Math.max(0, y - r), yb = Math.min(H, y + r + 1);
    for (let x = 0; x < W; x++) {
      const xa = Math.max(0, x - r), xb = Math.min(W, x + r + 1);
      const sum = I[yb * (W + 1) + xb] - I[ya * (W + 1) + xb] - I[yb * (W + 1) + xa] + I[ya * (W + 1) + xa];
      const mean = sum / ((yb - ya) * (xb - xa)), v = g[y * W + x];
      const ink = invert ? v > mean + 28 : v < mean - 28;
      const o = (y * W + x) * 4; d[o] = d[o + 1] = d[o + 2] = ink ? 0 : 255;
    }
  }
  ctx.putImageData(im, 0, 0);
  return cv;
}
const toJpeg = (cv, w, q) => {
  const k = w / cv.width, t = Object.assign(document.createElement("canvas"), { width: w, height: Math.round(cv.height * k) });
  t.getContext("2d").drawImage(cv, 0, 0, t.width, t.height);
  return t.toDataURL("image/jpeg", q);
};

/* ---------------- OCR ---------------- */
let worker = null, workerReady = null;
function ocrInit() {
  if (!workerReady) {
    const base = new URL("tess/", location.href).href;
    workerReady = createWorker("eng", 1, { workerPath: base + "worker.min.js", corePath: base, langPath: base, cacheMethod: "write" })
      .then((w) => (worker = w));
  }
  return workerReady;
}
async function ocr(cv, whitelist, psm) {
  await worker.setParameters({ tessedit_char_whitelist: whitelist, tessedit_pageseg_mode: psm, preserve_interword_spaces: "1" });
  const { data } = await worker.recognize(cv);
  return data.text || "";
}
async function readCard(card, attempt) {
  const inv = attempt % 2 === 1;
  const bottom = await ocr(strip(card, 0.86, 0.995, inv), "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/ ", PSM.SPARSE_TEXT);
  const top = await ocr(strip(card, 0.02, 0.13, inv), "", PSM.SPARSE_TEXT);
  return ocrMatch(bottom, top);
}

/* ---------------- camera & detection loop ---------------- */
const video = $("#video");
let stream = null, track = null, timer = null;
let state = "off"; // off | search | read | result
let prevSig = null, lastSig = null, stable = 0;
let current = null; // {cands, sel, v, l, crop, confident, source}

function guideRect() {
  // guide frame position in element pixels (kept in sync with CSS #guide)
  const g = $("#guide").getBoundingClientRect(), v = video.getBoundingClientRect();
  return { x: g.left - v.left, y: g.top - v.top, w: g.width, h: g.height };
}
function guideInVideo() {
  const vw = video.videoWidth, vh = video.videoHeight, r = video.getBoundingClientRect();
  const s = Math.max(r.width / vw, r.height / vh), ox = (r.width - vw * s) / 2, oy = (r.height - vh * s) / 2;
  const g = guideRect();
  return [(g.x - ox) / s, (g.y - oy) / s, (g.x + g.w - ox) / s, (g.y + g.h - oy) / s];
}
const sigCv = Object.assign(document.createElement("canvas"), { width: 36, height: 50 });
const sigCtx = sigCv.getContext("2d", { willReadFrequently: true });
function signature(box) {
  sigCtx.drawImage(video, box[0], box[1], box[2] - box[0], box[3] - box[1], 0, 0, 36, 50);
  const d = sigCtx.getImageData(0, 0, 36, 50).data, out = new Float32Array(36 * 50);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
  return out;
}
const sigDiff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };

async function startCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
  } catch (e) {
    status(e?.name === "NotAllowedError" ? "Kamerazugriff verweigert – bitte in den Browser-Einstellungen erlauben." : "Kamera konnte nicht gestartet werden.", "err");
    return;
  }
  video.srcObject = stream; await video.play().catch(() => {});
  track = stream.getVideoTracks()[0];
  const caps = track.getCapabilities?.() || {};
  $("#torch").hidden = !caps.torch;
  try { await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }); } catch {}
  $("#start").hidden = true; document.body.classList.add("live");
  status("Lade Texterkennung …");
  try { await ocrInit(); } catch { status("Texterkennung konnte nicht geladen werden.", "err"); return; }
  state = "search"; status("Karte in den Rahmen halten");
  clearInterval(timer); timer = setInterval(tick, 220);
}
function tick() {
  if (state !== "search" || !video.videoWidth) return;
  const box = guideInVideo(), sig = signature(box);
  const motion = prevSig ? sigDiff(sig, prevSig) : 99;
  prevSig = sig;
  stable = motion < 4.5 ? stable + 1 : 0;
  if (stable >= 3 && (!lastSig || sigDiff(sig, lastSig) > 12)) { lastSig = sig; stable = 0; process(box); }
}
async function process(box, attempt = 0) {
  state = "read"; status("Lese Karte …", "busy");
  const frame = Object.assign(document.createElement("canvas"), { width: video.videoWidth, height: video.videoHeight });
  frame.getContext("2d").drawImage(video, 0, 0);
  const card = cropCard(frame, refine(frame, box));
  let res;
  try { res = await readCard(card, attempt); } catch (e) { console.error(e); res = { cands: [], confident: false, raw: { bottom: "", top: "" } }; }
  if (res.confident) return showResult(res, card, "Texterkennung");
  const seen = (res.raw.bottom + res.raw.top).replace(/[^A-Za-z0-9]/g, "").length;
  if (attempt < 2 && seen >= 4) return process(guideInVideo(), attempt + 1);
  if (seen < 4) { state = "search"; status("Karte in den Rahmen halten"); return; }
  if (settings.key) {
    status("Frage Claude …", "busy");
    try {
      const r = await recognizeWithClaude(settings.key, toJpeg(card, 630, 0.85).split(",")[1]);
      const m = claudeMatch(r);
      if (r.language === "en") m.lang = "en"; else if (r.language === "de") m.lang = "de";
      m.v = r.first_edition ? "1" : r.finish === "reverse" ? "r" : r.finish === "holo" ? "h" : "n";
      return showResult(m, card, "Claude");
    } catch (e) { console.error(e); toast(describeClaudeError(e)); }
  }
  showResult(res, card, res.cands.length ? "Texterkennung (unsicher)" : "");
}

/* ---------------- result sheet ---------------- */
function showResult(res, card, source) {
  state = "result";
  navigator.vibrate?.(30);
  current = { cands: res.cands, sel: res.cands[0]?.id || null, v: res.v || "n", l: res.lang || settings.lang, crop: card, confident: res.confident, source };
  status(res.confident ? "Erkannt" : res.cands.length ? "Bitte bestätigen" : "Nicht erkannt – bitte suchen", res.confident ? "ok" : "warn");
  drawSheet();
  if (res.confident && settings.auto && current.sel) autoSave();
}
let autoT = null;
function autoSave() {
  const bar = $("#autobar"); bar.hidden = false; bar.firstElementChild.style.animation = "none"; void bar.offsetWidth; bar.firstElementChild.style.animation = "";
  clearTimeout(autoT); autoT = setTimeout(() => saveCurrent(), 1600);
}
function cancelAuto() { clearTimeout(autoT); autoT = null; $("#autobar").hidden = true; }
function candHTML(c, on) {
  const s = SET[c.s], p = price(c.id);
  return `<button class="cand ${on ? "on" : ""}" data-pick="${esc(c.id)}"><span class="ci"><b>${esc(deName(c))}</b><small>${esc(s.name)} · ${esc(c.no)}/${s.pt}${c.r ? " · " + esc(c.r) : ""}</small></span>${p ? `<span class="pr">${esc(eur(p))}</span>` : ""}<span class="code">${esc(s.code || s.id.toUpperCase())}</span></button>`;
}
const chips = (k, map, cur) => Object.entries(map).map(([v, t]) => `<button class="chip ${cur === v ? "on" : ""}" data-${k}="${v}">${t}</button>`).join("");
function drawSheet() {
  const c = current, sel = CARD[c.sel], sheet = $("#sheet");
  sheet.hidden = false;
  sheet.innerHTML = `<div class="grab"></div>
  <div class="res"><img alt="" src="${c.crop.toDataURL("image/jpeg", 0.8)}"><div class="rinfo">
    ${sel ? `<small class="src">${esc(c.source)}</small><h2>${esc(deName(sel))}</h2><div class="muted">${esc(SET[sel.s].name)} · ${esc(sel.no)}/${SET[sel.s].pt}</div>${price(sel.id, c.v) ? `<div class="big">${esc(eur(price(sel.id, c.v)))}</div>` : ""}` : `<h2>Karte nicht erkannt</h2><div class="muted">Unten suchen${settings.key ? "" : " – oder in den Einstellungen einen Claude-Schlüssel hinterlegen"}.</div>`}
  </div></div>
  <div class="autobar" id="autobar" hidden><i></i></div>
  <div class="row">${chips("v", VAR, c.v)}</div>
  <div class="row">${chips("l", { de: "Deutsch", en: "Englisch" }, c.l)}</div>
  <div class="row act"><button class="btn red" id="save" ${sel ? "" : "disabled"}>Speichern</button><button class="btn ghost" id="skip">Verwerfen</button></div>
  <details ${sel && c.confident ? "" : "open"}><summary>${c.cands.length > 1 ? "Andere Karte wählen" : "Karte suchen"}</summary>
    <div class="cands" id="cands">${c.cands.map((x) => candHTML(x, x.id === c.sel)).join("")}</div>
    <input type="search" id="q" placeholder="Name, Nummer oder Set, z. B. Glurak 151" aria-label="Karte suchen"></details>`;
  const bind = () => sheet.querySelectorAll("[data-pick]").forEach((b) => (b.onclick = () => { cancelAuto(); c.sel = b.dataset.pick; if (!c.cands.some((x) => x.id === c.sel)) c.cands.unshift(CARD[c.sel]); drawSheet(); }));
  bind();
  sheet.querySelectorAll("[data-v]").forEach((b) => (b.onclick = () => { cancelAuto(); c.v = b.dataset.v; drawSheet(); }));
  sheet.querySelectorAll("[data-l]").forEach((b) => (b.onclick = () => { cancelAuto(); c.l = b.dataset.l; drawSheet(); }));
  $("#save").onclick = saveCurrent;
  $("#skip").onclick = () => { cancelAuto(); closeSheet("Verworfen – nächste Karte"); };
  const q = $("#q"); let tm;
  q.onfocus = cancelAuto;
  q.oninput = () => { clearTimeout(tm); tm = setTimeout(() => { $("#cands").innerHTML = search(q.value).map((x) => candHTML(x, x.id === c.sel)).join("") || '<span class="muted">Nichts gefunden.</span>'; bind(); }, 200); };
}
function saveCurrent() {
  cancelAuto();
  const c = current; if (!c?.sel) return;
  items.unshift({ id: Math.random().toString(36).slice(2), c: c.sel, v: c.v, l: c.l, t: Date.now(), img: settings.photos ? toJpeg(c.crop, 240, 0.72) : undefined });
  saveItems(); renderCount();
  const card = CARD[c.sel];
  closeSheet(`✓ ${deName(card)} gespeichert – nächste Karte`);
}
function closeSheet(msg) {
  $("#sheet").hidden = true; current = null; state = "search"; stable = 0;
  status(msg || "Karte in den Rahmen halten", "ok");
  setTimeout(() => { if (state === "search") status("Karte weglegen, nächste in den Rahmen halten"); }, 1800);
}

/* ---------------- list, export, settings ---------------- */
function renderCount() {
  const n = items.length; $("#count").textContent = n;
  $("#value").textContent = eur(items.reduce((a, it) => a + price(it.c, it.v), 0)) || "";
}
function exportData() {
  const map = new Map();
  for (const it of [...items].reverse()) {
    const k = it.c + "~" + it.v + "~" + it.l, e = map.get(k);
    if (e) { e.n++; if (!e.img && it.img) e.img = it.img; } else map.set(k, { c: it.c, v: it.v, l: it.l, n: 1, ...(settings.photos && it.img ? { img: it.img } : {}) });
  }
  return JSON.stringify({ kartenordner: 1, exported: new Date().toISOString(), items: [...map.values()] });
}
function panel(html) { const p = $("#panel"); p.innerHTML = `<div class="pin"><button class="x" id="px" aria-label="Schließen">×</button>${html}</div>`; p.hidden = false; $("#px").onclick = () => (p.hidden = true); }
function openList() {
  const total = items.reduce((a, it) => a + price(it.c, it.v), 0);
  panel(`<h2>Gescannt (${items.length})</h2><p class="muted">${total ? "Wert ca. " + esc(eur(total)) + " · " : ""}In den Kartenordner übernehmen: Export herunterladen oder kopieren, dann im Kartenordner unter „Scannen → Aus dem Live-Scanner importieren“ einfügen.</p>
  <div class="row"><button class="btn red" id="dl" ${items.length ? "" : "disabled"}>Export herunterladen</button><button class="btn ghost" id="cp" ${items.length ? "" : "disabled"}>Export kopieren</button><button class="btn ghost" id="clr" ${items.length ? "" : "disabled"}>Liste leeren</button></div>
  <div class="list">${items.map((it, i) => { const c = CARD[it.c]; if (!c) return ""; const s = SET[c.s];
    return `<div class="li">${it.img ? `<img alt="" src="${esc(it.img)}">` : '<span class="ph"></span>'}<span class="ci"><b>${esc(deName(c))}</b><small>${esc(s.name)} · ${esc(c.no)}/${s.pt} · ${VAR[it.v]} · ${it.l.toUpperCase()}</small></span>${price(c.id, it.v) ? `<span class="pr">${esc(eur(price(c.id, it.v)))}</span>` : ""}<button class="del" data-del="${i}" aria-label="Entfernen">×</button></div>`; }).join("") || '<p class="muted">Noch nichts gescannt.</p>'}</div>`);
  $("#dl").onclick = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([exportData()], { type: "application/json" })); a.download = `kartenscanner-${new Date().toLocaleDateString("sv")}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };
  $("#cp").onclick = async () => { try { await navigator.clipboard.writeText(exportData()); toast("Export kopiert"); } catch { toast("Kopieren nicht möglich – bitte herunterladen"); } };
  $("#clr").onclick = () => { if ($("#clr").dataset.sure) { items = []; saveItems(); renderCount(); openList(); toast("Liste geleert"); } else { $("#clr").dataset.sure = "1"; $("#clr").textContent = "Wirklich leeren?"; } };
  document.querySelectorAll("[data-del]").forEach((b) => (b.onclick = () => { items.splice(+b.dataset.del, 1); saveItems(); renderCount(); openList(); }));
}
function openSettings() {
  panel(`<h2>Einstellungen</h2>
  <h3>Standard-Sprache</h3><div class="row">${chips("sl", { de: "Deutsch", en: "Englisch" }, settings.lang)}</div>
  <label class="tg"><input type="checkbox" id="sa" ${settings.auto ? "checked" : ""}> <span><b>Sichere Treffer automatisch speichern</b><small>Nach 1,5 Sekunden, solange du nichts antippst.</small></span></label>
  <label class="tg"><input type="checkbox" id="sp" ${settings.photos ? "checked" : ""}> <span><b>Fotos mitnehmen</b><small>Zugeschnittene Kartenfotos landen mit im Export und im Kartenordner.</small></span></label>
  <h3>Claude als Rückfall</h3><p class="muted">Wenn die Texterkennung eine Karte nicht sicher lesen kann, fragt die App Claude – mit deinem eigenen API-Schlüssel von platform.claude.com. Kosten: etwa 1–2 Cent pro solcher Karte. Der Schlüssel bleibt nur in diesem Browser gespeichert und geht nur an api.anthropic.com.</p>
  <input type="password" id="key" placeholder="sk-ant-…" value="${esc(settings.key)}" autocomplete="off" aria-label="Claude-API-Schlüssel">
  <div class="row"><button class="btn red" id="ks">Speichern</button><button class="btn ghost" id="kd" ${settings.key ? "" : "disabled"}>Schlüssel löschen</button></div>`);
  document.querySelectorAll("[data-sl]").forEach((b) => (b.onclick = () => { settings.lang = b.dataset.sl; writeLS("settings", settings); openSettings(); }));
  $("#sa").onchange = (e) => { settings.auto = e.target.checked; writeLS("settings", settings); };
  $("#sp").onchange = (e) => { settings.photos = e.target.checked; writeLS("settings", settings); };
  $("#ks").onclick = () => { settings.key = $("#key").value.trim(); writeLS("settings", settings); toast(settings.key ? "Schlüssel gespeichert" : "Kein Schlüssel – nur Texterkennung"); openSettings(); };
  $("#kd").onclick = () => { settings.key = ""; writeLS("settings", settings); toast("Schlüssel gelöscht"); openSettings(); };
}

/* ---------------- ui bits ---------------- */
function status(t, kind) { const s = $("#status"); s.textContent = t; s.className = "status " + (kind || ""); }
function toast(t) { const e = $("#toast"); e.textContent = t; e.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove("show"), 2600); }

$("#start").onclick = startCamera;
$("#list").onclick = openList;
$("#gear").onclick = openSettings;
$("#torch").onclick = async () => { const on = !$("#torch").classList.contains("on"); try { await track.applyConstraints({ advanced: [{ torch: on }] }); $("#torch").classList.toggle("on", on); } catch {} };
$("#again").onclick = () => { if (state === "search") { lastSig = null; stable = 3; } };
document.addEventListener("visibilitychange", () => { if (document.hidden && stream) { /* keep stream; browsers pause video themselves */ } });

loadData().then(() => { renderCount(); $("#start").disabled = false; $("#start").textContent = "Kamera starten"; status("Bereit"); })
  .catch(() => status("Kartendaten konnten nicht geladen werden.", "err"));
ocrInit().catch(() => {});

// test hook: run the recognition on a still image (used by the automated test only)
window.__scanImage = async (img, box) => {
  await ocrInit();
  const cv = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
  cv.getContext("2d").drawImage(img, 0, 0);
  const card = cropCard(cv, refine(cv, box || [0, 0, img.width, img.height]));
  const r = await readCard(card, 0);
  return { confident: r.confident, cands: r.cands.map((c) => c.id), raw: r.raw };
};
