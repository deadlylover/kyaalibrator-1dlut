// Agent map — Practice TV: a simulated LG OLED for trying the tool without a TV. app.html connects to it instead of a
//   real socket (LGPractice.Socket speaks the same SSAP messages), so every path (backup, upload, live, verify) runs
//   unchanged. Nothing leaves the page. Behaviour follows what a real C4 did (tested 2026-12-06):
//   - each picture mode has its own 1D table; GET reads the mode on screen;
//   - a 1D write outside CAL_START…CAL_END is answered with success but not applied; CAL_END alone changes nothing;
//   - inside calibration mode each write applies at once (shows in reads ~40 ms after its answer), to the CAL_START
//     mode, even after a picture-mode change; calibration mode survives a closed socket;
//   - CAL_START shows a "calibration start" banner for ~5 s and switches Color Gamut to Native.
//   The screen: a test pattern → the row each code reads → the 1D table → a panel model. The input follows the editor's
//   input signal (setInput): full-range RGB (about 0.92 · code) or video range (one whole row per code), as a C4 at
//   Contrast 85 / Black Level 50. Panels: a measured LG C4 (practice-c4.js, if loaded: the real panel with no corrections:
//   blue-white, crushed shadows that go green-yellow) or a generic one with made-up flaws (posterisation, blue cut-off, tint).
//   LG's internal test pattern generator (iTPG): PTN_SINGLE_WINBOX_ATTR / PTN_SINGLE_GRADATION_ATTR define windows and
//   bars, PTN_CTRL shows them instead of the input (or turns them off). Bodies are checked with LGLUT.itpg.check and a
//   refused one is answered with an error. As measured on a C4 (2026-12-11): a pattern shows only at
//   PTN_CTRL (a new window alone changes nothing on screen), code → row as external video range, and the 1D LUT
//   applies to it (itpg1D, on by default; off shows the pattern without the table). Assumed: it stays through a
//   closed socket.
//   State persists through the store app.html passes in (lgweblut.practice.*); the pattern itself does not.
(function () {
'use strict';
const L = globalThis.LGLUT, E = L.edit, N = L.LUT_SIZE, MAXW = 32767;
const K_TABLES = 'lgweblut.practice.tables', K_MODE = 'lgweblut.practice.mode', K_HIDE = 'lgweblut.practice.hideMode', K_PANEL = 'lgweblut.practice.panel';
const K_ITPG1D = 'lgweblut.practice.itpg1d';
const T = L.itpg;
const MODES = ['expert2', 'expert1', 'filmMaker', 'cinema', 'game'];
const BANNER_MS = 5000, APPLY_MS = 40;

let store = null;
const listeners = new Set();
const tv = { mode: 'expert2', tables: {}, cal: false, gamut: 'auto', hideMode: false, bannerUntil: 0, panel: 'generic',
             // iTPG: what has been defined (by id), and what PTN_CTRL put on screen (null: the input shows)
             itpg: { windows: [], bars: [], shown: null }, itpg1D: true };
let labelBits = 8;   // how labels name codes: 8 = 8-bit levels, 10 = 10-bit codes (the editor's 220 / 877 tabs)
function setLabelBits(b) { if (b !== labelBits) { labelBits = b; changed(); } }
const changed = () => { for (const fn of listeners) { try { fn(); } catch {} } };
// An editor can pick levels by clicking the screen (onPick) and outline what it has picked (setMark: level → 0 none,
// 1 touched, 2 picked). Both are optional; the screen redraws when they change.
let pickFn = null, markFn = null, patMark = null;
function onPick(fn) { pickFn = fn || null; changed(); }
function setMark(fn) { markFn = fn || null; changed(); }
// The code a page has picked in the LG test pattern (outlined on screen; not something the TV draws).
function setPatternMark(code) { patMark = Number.isInteger(code) ? code : null; changed(); }
// What the simulated source sends: a row mapping (LGLUT.edit.rowMapping).
let input = E.rowMapping(E.MAPPINGS.full);
function setInput(map) { input = map; changed(); }
// 8-bit black and white of that signal (0…255, or 16…235).
function ends() { let w = 255; while (w > 1 && input.code8(w) > input.whiteCode) w--; return [input.levelRange(8)[0], w]; }

function factoryTable() { return E.wordsToBase64(E.unityWords()); }
function load(s) {
  store = s;
  let t = null;
  try { t = JSON.parse(store.get(K_TABLES) || 'null'); } catch {}
  tv.tables = {};
  for (const m of MODES) {
    let ok = false;
    try { ok = t && typeof t[m] === 'string' && E.wordsFromBase64(t[m]).length === 3 * N; } catch {}
    tv.tables[m] = ok ? t[m] : factoryTable();
  }
  const m = store.get(K_MODE);
  tv.mode = MODES.includes(m) ? m : 'expert2';
  tv.hideMode = store.get(K_HIDE) === '1';
  const pn = store.get(K_PANEL);
  tv.panel = PANELS.some(x => x.id === pn) ? pn : PANELS[0].id;
  tv.itpg1D = store.get(K_ITPG1D) !== '0';
}
function save() {
  if (!store) return;
  store.set(K_TABLES, JSON.stringify(tv.tables));
  store.set(K_MODE, tv.mode);
  store.set(K_HIDE, tv.hideMode ? '1' : '0');
  store.set(K_PANEL, tv.panel);
  store.set(K_ITPG1D, tv.itpg1D ? '1' : '0');
}
function setMode(m) { if (MODES.includes(m) && m !== tv.mode) { tv.mode = m; save(); changed(); } }
function setPanel(id) { if (PANELS.some(x => x.id === id) && id !== tv.panel) { tv.panel = id; save(); changed(); } }
function setHideMode(on) { tv.hideMode = !!on; save(); changed(); }
// Whether the 1D LUT applies to the LG test pattern: unknown on a real TV, so it's the user's pick here.
function setItpg1D(on) { tv.itpg1D = !!on; save(); changed(); }
function reset() {
  for (const m of MODES) tv.tables[m] = factoryTable();
  tv.cal = false; tv.gamut = 'auto'; tv.itpg = { windows: [], bars: [], shown: null };
  save(); changed();
}
// An iTPG command. → null, or the reason it was refused.
function itpgCommand(p) {
  try { T.check(p); } catch (e) { return e.message; }
  const g = tv.itpg;
  if (p.command === T.COMMANDS.window) g.windows[p.winId] = p;
  else if (p.command === T.COMMANDS.bar) g.bars[p.barId] = p;
  else if (p.enable === 'false' || p.enable === false) { g.shown = null; changed(); }
  else {
    const bars = p.ptnType !== T.TYPES.windows, defs = (bars ? g.bars : g.windows).slice(0, p.numOfBox);
    const missing = Array.from({ length: p.numOfBox }, (_, i) => i).filter(i => !defs[i]);
    if (missing.length) return `${bars ? 'bar' : 'window'} ${missing.join(', ')} not defined`;
    g.shown = { type: p.ptnType, items: defs.slice(), at: Date.now() };
    changed();
  }
  return null;
}

// ---- the socket ----
class Socket {
  constructor() {
    this.readyState = 0;
    setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 30);
  }
  reply(obj, delay) { setTimeout(() => { if (this.readyState === 1 && this.onmessage) this.onmessage({ data: JSON.stringify(obj) }); }, delay); }
  send(text) {
    const m = JSON.parse(text), p = m.payload || {}, uri = String(m.uri || '');
    const ok = (payload, delay = 20) => this.reply({ type: 'response', id: m.id, payload: { returnValue: true, ...payload } }, delay);
    const err = text => this.reply({ type: 'error', id: m.id, error: text, payload: { returnValue: false, errorText: text } }, 20);
    if (m.type === 'register') return this.reply({ type: 'registered', id: m.id, payload: { 'client-key': 'practice' } }, 60);
    if (uri.endsWith('getCurrentSWInformation')) return ok({ model_name: 'Practice OLED (simulated)', firmwareVersion: 'simulated' });
    if (uri.endsWith('getSystemSettings')) {
      const keys = p.keys || [];
      if (keys.includes('colorGamut')) return ok({ settings: { colorGamut: tv.gamut } });
      if (keys.includes('pictureMode')) return tv.hideMode ? err('Some keys are not allowed for the request. ( pictureMode )') : ok({ settings: { pictureMode: tv.mode } });
      return ok({ settings: {} });
    }
    if (uri.endsWith('createAlert')) {
      const b = p.buttons && p.buttons[0];
      if (b && /setSystemSettings$/.test(b.onClick) && b.params && b.params.settings && b.params.settings.colorGamut) { tv.gamut = b.params.settings.colorGamut; changed(); }
      return ok({ alertId: 'practice-alert' });
    }
    if (uri.endsWith('closeAlert')) return ok({});
    if (uri.endsWith('getExternalPqData')) {
      if (p.command !== 'GET_1D_DPG_DATA') return err('unsupported in practice');
      const data = tv.tables[tv.mode] || factoryTable();
      return ok({ data, dataCount: 3 * N, dataType: 'unsigned integer16' }, 25);
    }
    if (uri.endsWith('setExternalPqData')) {
      if (Object.values(T.COMMANDS).includes(p.command)) { const why = itpgCommand(p); return why ? err(why) : ok({}); }
      if (p.command === 'CAL_START') {
        const mode = MODES.find(x => L.calPictureMode(x) === p.picMode);
        if (!mode) return err(`practice TV has no ${p.picMode} mode`);
        tv.cal = mode; tv.gamut = 'native'; tv.bannerUntil = Date.now() + BANNER_MS; changed();
        setTimeout(changed, BANNER_MS + 50);
      } else if (p.command === 'CAL_END') { tv.cal = false; changed(); }
      else if (p.command === '1D_DPG_DATA') {
        if (tv.cal && p.dataOpt === 1 && Number(p.dataCount) === 3 * N) {
          let ok1 = false;
          try { ok1 = E.wordsFromBase64(p.data).length === 3 * N; } catch {}
          if (!ok1) return err('bad data');
          const mode = tv.cal, data = p.data;
          setTimeout(() => { tv.tables[mode] = data; save(); changed(); }, 20 + APPLY_MS);
        } else if (tv.cal && p.dataOpt === 2) {
          const mode = tv.cal;
          setTimeout(() => { tv.tables[mode] = factoryTable(); save(); changed(); }, 20 + APPLY_MS);
        }
        // outside calibration mode: success, not applied (as the real TV)
      }
      return ok({});
    }
    return err('not available on the practice TV');
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    setTimeout(() => this.onclose && this.onclose({ code: 1000, reason: '' }), 5);
  }
}

// ---- the panel model ----
// Input: the 1D table's output per channel (0…1, a video signal). Output: what the panel shows, as a signal 0…1.
// Flaws: near black the panel can only make coarse steps (posterisation: below ~6 % it rounds to steps of ~0.45 %),
// blue below ~2.2 % doesn't light at all, green runs ~2 % hot in the mids, red ~2 % low near white.
function panel(v, c) {
  let x = Math.max(0, Math.min(1, v));
  if (c === 2 && x < 0.022) return 0;
  if (x < 0.06) x = Math.round(x / 0.0045) * 0.0045;
  if (c === 1) x *= 1 + 0.02 * Math.sin(Math.PI * Math.min(1, x / 0.8));
  if (c === 0) x *= 1 - 0.02 * Math.max(0, (x - 0.6) / 0.4);
  return Math.max(0, Math.min(1, x));
}

// A measured panel profile (see practice-c4.js): d = table values, r[c] = native channel light at each, M · r = XYZ
// (nits), black = XYZ at black. Shown on the page as sRGB scaled so the panel's own white (identity table) just fits.
const XYZ_SRGB = [[3.2406, -1.5372, -0.4986], [-0.9689, 1.8758, 0.0415], [0.0557, -0.2040, 1.0570]];
function measuredPanel(p) {
  const interp = (ys, x) => {
    const d = p.d, n = d.length;
    if (x <= d[0]) return ys[0];
    if (x >= d[n - 1]) { const s = (ys[n - 1] - ys[n - 2]) / (d[n - 1] - d[n - 2]); return ys[n - 1] + s * (x - d[n - 1]); }
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (d[m] <= x) lo = m; else hi = m; }
    return ys[lo] + (ys[hi] - ys[lo]) * (x - d[lo]) / (d[hi] - d[lo]);
  };
  const lin = v => {
    const r = [0, 1, 2].map(c => (c === 2 && v[2] < p.gateB) ? 0 : interp(p.r[c], Math.max(0, Math.min(1, v[c]))));
    const xyz = [0, 1, 2].map(k => p.black[k] + p.M[k][0] * r[0] + p.M[k][1] * r[1] + p.M[k][2] * r[2]);
    return XYZ_SRGB.map(row => row[0] * xyz[0] + row[1] * xyz[1] + row[2] * xyz[2]);
  };
  const white = 941 / 1023, norm = Math.max(...lin([white, white, white]));
  return { id: p.id, name: p.name, out: v => lin(v).map(x => Math.pow(Math.max(0, Math.min(1, x / norm)), 1 / 2.4)) };
}
const PANELS = [
  ...(globalThis.LGPracticePanels || []).map(measuredPanel),
  { id: 'generic', name: 'Generic (made-up flaws)', out: v => v.map((x, c) => panel(x, c)) },
];
const panelNow = () => PANELS.find(x => x.id === tv.panel) || PANELS[0];

// 10-bit input code (or 8-bit level) → panel output [r, g, b] (0…1 signal) through the table on screen.
function shadeCode(words, code, pan = panelNow()) {
  const row = input.rowOfCode(code);
  return pan.out([0, 1, 2].map(c => words[c * N + row] / MAXW));
}
const shade = (words, level, pan) => shadeCode(words, input.code8(Math.round(level)), pan);

// bars: 8-bit levels from black (a) to white (b); ramp: from / to, as 8-bit levels, drawn in 10-bit codes.
const PATTERNS = [
  { id: 'black', name: a => `Near-black steps (8-bit ${a}–${a + 24})`, boost: 16, bars: a => Array.from({ length: 25 }, (_, i) => a + i) },
  { id: 'grey', name: () => 'Greyscale 0–100 % (5 % steps)', boost: 1, bars: (a, b) => Array.from({ length: 21 }, (_, i) => Math.round(a + (b - a) * i / 20)) },
  { id: 'ramp', name: () => 'Smooth ramp 0–100 %', boost: 1, ramp: (a, b) => [a, b] },
  { id: 'lowramp', name: () => 'Shadow ramp 0–12 %', boost: 16, ramp: (a, b) => [a, a + Math.round((b - a) * 0.12)] },
];

// Mount the screen + controls into el. Redraws on every TV change.
function mount(el) {
  el.innerHTML = `
    <div class="row pr-ctl">
      <details class="menu" id="pr-more"><summary title="Simulated: test pattern → the 1D LUT of the mode on screen → the panel. Picture mode, panel, reset">Practice TV ▾</summary><div class="menu-body">
        <label title="Like pressing the remote's picture-mode button">Picture mode <select id="pr-mode">${MODES.map(m => `<option value="${m}">${L.pictureModeName(m)}</option>`).join('')}</select></label>
        <label title="The measured C4 is a real panel with no corrections: a blue-white and crushed, green-yellow shadows">Panel <select id="pr-panel">${PANELS.map(p => `<option value="${p.id}">${p.name}</option>`).join('')}</select></label>
        <label title="2024 and later TVs refuse to tell apps the picture mode; then you pick it yourself"><input type="checkbox" id="pr-hide"> TV hides its picture mode (like 2024+ TVs)</label>
        <label title="Only changes how this simulated screen draws LG's test pattern. On a real TV the pattern always goes through the 1D LUT (measured on a C4); untick to see what the table is doing"><input type="checkbox" id="pr-itpg1d-menu"> Simulation only: draw LG's test pattern through the 1D LUT (a real TV always does)</label>
        <button id="pr-reset" class="small" title="Every mode back to the factory (identity) table">Reset practice TV…</button>
      </div></details>
      <label>Pattern <select id="pr-pat">${PATTERNS.map(p => `<option value="${p.id}">${p.name(...ends())}</option>`).join('')}</select></label>
      <label title="Brightens only this simulated screen (light × this), so near-black steps show on your monitor. Same setting as ⚙ Chart → Brighten. Nothing is sent to the TV">Brighten <select id="pr-boost">${[1, 4, 16, 64].map(b => `<option value="${b}">${b === 1 ? 'off (1×)' : `${b}×`}</option>`).join('')}</select></label>
      <span id="pr-itpg" class="small" hidden title="LG's own test pattern, simulated: it hides the input. Numbers are 8-bit levels"><b>LG test pattern on</b><span id="pr-itpg1d-off" class="warn" hidden> · drawn without the 1D LUT (simulation only, see Practice TV ▾)</span></span>
      <span id="pr-state" class="bad small" hidden></span>
    </div>
    <canvas id="pr-screen" width="1600" height="420"></canvas>`;
  const $ = id => el.querySelector('#' + id), cv = $('pr-screen');
  cv.style.height = '210px'; cv.style.background = '#000';
  $('pr-pat').onchange = draw;
  // One Brighten for this screen and the editor's pattern strip (⚙ Chart), stored by the app when it is there.
  const app = () => (globalThis.LGApp && LGApp.pattern && 'boost' in LGApp.pattern ? LGApp.pattern : null);
  const boostNow = () => (app() ? app().boost : +$('pr-boost').value);
  $('pr-boost').onchange = () => { if (app()) app().boost = +$('pr-boost').value; draw(); };
  $('pr-mode').onchange = () => setMode($('pr-mode').value);
  $('pr-panel').onchange = () => setPanel($('pr-panel').value);
  $('pr-hide').onchange = () => setHideMode($('pr-hide').checked);
  $('pr-itpg1d-menu').onchange = () => setItpg1D($('pr-itpg1d-menu').checked);
  $('pr-reset').onclick = async () => {
    $('pr-more').open = false;
    const ask = globalThis.LGApp && globalThis.LGApp.ask;
    const yes = ask ? await ask({ title: 'Reset the practice TV?', text: 'Every picture mode goes back to the factory (identity) table.', ok: 'Reset', danger: true })
      : confirm('Reset every picture mode of the practice TV to the factory (identity) table?');
    if (yes) reset();
  };
  document.addEventListener('click', e => { if ($('pr-more') && !$('pr-more').contains(e.target)) $('pr-more').open = false; });
  $('pr-boost').value = String(boostNow());
  const pattern = () => PATTERNS.find(x => x.id === $('pr-pat').value);
  // LG test pattern: the panel stretched over the whole strip above the labels, as the editor's view of a real TV's
  // pattern draws it (wide bars are easier to judge than a small 16:9 picture). → { x, y, w, h } in canvas units.
  // The canvas is kept at the box's own device pixels (it used to be a fixed 1600 × 420 squeezed into the box, which
  // squashed the labels). u = canvas pixels per CSS pixel; band = the label strip under the picture.
  const u = () => (cv.clientHeight ? cv.height / cv.clientHeight : 2), band = () => Math.round(28 * u());
  const fit = () => {
    const d = devicePixelRatio || 1, w = Math.round(cv.clientWidth * d), h = Math.round(cv.clientHeight * d);
    if (w > 0 && h > 0 && (cv.width !== w || cv.height !== h)) { cv.width = w; cv.height = h; }
  };
  const font = (px, bold) => `${bold ? 'bold ' : ''}${Math.round(px * u())}px -apple-system, sans-serif`;
  if (globalThis.ResizeObserver) new ResizeObserver(() => draw()).observe(cv);
  const frame = () => ({ x: 0, y: 0, w: cv.width, h: cv.height - band() });
  // Labels under the picture: [x, text, picked]. The picked one first, then the rest left to right, skipping any that
  // would touch one already drawn (25 near-black steps don't fit on a phone).
  function drawLabels(g, labels, y) {
    const U = u(), gap = 6 * U, boxes = [];
    g.textAlign = 'center';
    const order = labels.filter(l => l[0] !== null).sort((a, b) => (b[2] - a[2]) || (a[0] - b[0]));
    for (const [x, t, picked] of order) {
      g.font = font(15, picked);
      const w = g.measureText(t).width, a = Math.max(x - w / 2, 0), b = Math.min(x + w / 2, cv.width);
      if (boxes.some(([p, q]) => a < q + gap && b > p - gap)) continue;
      boxes.push([a, b]);
      g.fillStyle = picked ? '#4ea1ff' : '#aaa'; g.fillText(t, Math.min(Math.max(x, w / 2), cv.width - w / 2), y);
    }
  }
  // What the pattern shows at a panel pixel: [r, g, b] codes, or null outside it.
  const itpgAt = (px, py) => {
    const s = tv.itpg.shown;
    if (!s || px < 0 || py < 0 || px >= T.LIMITS.PANEL_W || py >= T.LIMITS.PANEL_H) return null;
    if (s.type === T.TYPES.windows) {
      for (let i = s.items.length - 1; i >= 0; i--) {
        const b = s.items[i];
        if (px >= b.startX && px < b.startX + b.width && py >= b.startY && py < b.startY + b.height) return [b.fillR, b.fillG, b.fillB];
      }
      return null;   // nothing defined there: the TV's own background (taken as black)
    }
    // Bars: vertical stripes stepping left to right (ptnType 1) or horizontal ones stepping down (2). Several bars
    // share the screen in equal bands: a guess, nothing says how a TV lays them out.
    const vert = s.type === T.TYPES.vertical, n = s.items.length;
    const b = s.items[Math.min(n - 1, Math.floor((vert ? py / T.LIMITS.PANEL_H : px / T.LIMITS.PANEL_W) * n))];
    const i = Math.floor((vert ? px : py) / b.strideSize);
    return [[b.startR, b.stepR], [b.startG, b.stepG], [b.startB, b.stepB]].map(([a, d]) => Math.min(T.LIMITS.MAX_CODE, a + i * d));
  };
  const panelXY = e => {
    const r = cv.getBoundingClientRect(), f = frame();
    const cx = (e.clientX - r.left) / r.width * cv.width, cy = (e.clientY - r.top) / r.height * cv.height;
    return [(cx - f.x) / f.w * T.LIMITS.PANEL_W, (cy - f.y) / f.h * T.LIMITS.PANEL_H];
  };
  // The input's 8-bit level that reads the same row as a pattern code (what the editor picks).
  const levelOfCode = code => {
    const row = T.map.rowOfCode(code), [a, b] = input.levelRange(8);
    let best = a, bd = Infinity;
    for (let l = a; l <= b; l++) { const d = Math.abs(input.rowOfCode(input.code8(l)) - row); if (d < bd) { bd = d; best = l; } }
    return best;
  };
  const levelAt = e => {   // the 8-bit level under the pointer (null: none)
    if (tv.itpg.shown) { const c = itpgAt(...panelXY(e)); return c ? levelOfCode(c[1]) : null; }
    const r = cv.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, p = pattern();
    if (p.bars) { const lv = p.bars(...ends()); return lv[Math.max(0, Math.min(lv.length - 1, Math.floor(x * lv.length)))]; }
    const [a, b] = p.ramp(...ends());
    return Math.round(a + (b - a) * Math.max(0, Math.min(1, x)));
  };
  cv.addEventListener('click', e => { const l = levelAt(e); if (pickFn && l !== null) pickFn(l); });
  cv.addEventListener('pointermove', e => {
    if (tv.itpg.shown) {
      const c = itpgAt(...panelXY(e));
      cv.style.cursor = pickFn && c ? 'pointer' : '';
      cv.title = c ? `LG test pattern: code ${c[0] === c[1] && c[1] === c[2] ? c[1] : c.join(' / ')}, row ${T.map.rowOfCode(c[1])} if it reads like video range${pickFn ? ': click to pick it in the editor' : ''}` : '';
      return;
    }
    cv.style.cursor = pickFn ? 'pointer' : '';
    const l = levelAt(e);
    cv.title = pickFn ? `${pattern().id === 'grey' ? `${pct(l)} % · ` : ''}8-bit ${l}: click to pick it in the editor` : '';
  });
  const pct = l => { const [a, b] = ends(); return Math.round((l - a) / (b - a) * 100); };
  const toSig = (y, boost) => Math.min(1, Math.pow(Math.pow(y, 2.4) * boost, 1 / 2.4));
  function draw() {
    fit();
    const g = cv.getContext('2d'), W = cv.width, H = cv.height, p = PATTERNS.find(x => x.id === $('pr-pat').value), boost = boostNow(), U = u(), B = band();
    $('pr-boost').value = String(boost);
    const words = E.wordsFromBase64(tv.tables[tv.mode]);
    const col = rgb => `rgb(${rgb.map(y => Math.round(255 * toSig(y, boost))).join(',')})`;
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    if (tv.itpg.shown) drawItpg(g, words, col);
    else if (p.bars) {
      const levels = p.bars(...ends()), bw = W / levels.length, labels = [];
      levels.forEach((l, i) => {
        const mk = markFn ? markFn(l) : 0;
        g.fillStyle = col(shade(words, l)); g.fillRect(Math.floor(i * bw), 0, Math.ceil(bw), H - B);
        if (mk) {   // the editor's selection, under the bar so the bars stay clean: the picked level, then levels on the picked rows
          const w = Math.min(bw * 0.6, 28 * U);
          g.fillStyle = mk === 2 ? '#4ea1ff' : 'rgba(78,161,255,0.35)'; g.fillRect(i * bw + (bw - w) / 2, H - B + U, w, (mk === 2 ? 3 : 1.5) * U);
        }
        labels.push([i * bw + bw / 2, p.id === 'grey' ? `${pct(l)}` : String(l), mk === 2]);
      });
      drawLabels(g, labels, H - 6 * U);
    } else {
      const [a, b] = p.ramp(...ends()), ca = input.code8(a), cb = input.code8(b);
      for (let x = 0; x < W; x++) { g.fillStyle = col(shadeCode(words, Math.round(ca + (cb - ca) * x / (W - 1)))); g.fillRect(x, 0, 1, H - B); }
      g.fillStyle = '#aaa'; g.font = font(15); g.textAlign = 'left'; g.fillText(`${pct(a)} %`, 4 * U, H - 6 * U);
      g.textAlign = 'right'; g.fillText(`${pct(b)} %`, W - 4 * U, H - 6 * U);
      for (let l = Math.ceil(a); markFn && l <= b; l++) {   // the picked level: a marker under the ramp
        if (markFn(l) !== 2) continue;
        const x = (l - a) / (b - a) * (W - 1);
        g.fillStyle = '#4ea1ff'; g.beginPath(); g.moveTo(x, H - B + U); g.lineTo(x - 8 * U, H - 3 * U); g.lineTo(x + 8 * U, H - 3 * U); g.fill();
        g.fillRect(x - U, 0, 2 * U, 8 * U);
      }
    }
    if (Date.now() < tv.bannerUntil) {   // the real banner is big and bright: that's the point of live mode
      g.fillStyle = 'rgba(235,235,235,0.96)'; g.fillRect(W * 0.3, H * 0.25, W * 0.4, H * 0.32);
      g.fillStyle = '#111'; g.font = font(20, true); g.textAlign = 'center';
      g.fillText('Calibration start', W / 2, H * 0.43);
      g.font = font(13); g.fillText(L.pictureModeName(tv.cal || tv.mode), W / 2, H * 0.51);
    }
    for (const o of $('pr-pat').options) { const t = PATTERNS.find(x => x.id === o.value).name(...ends()); if (o.textContent !== t) o.textContent = t; }
    $('pr-mode').value = tv.mode; $('pr-hide').checked = tv.hideMode; $('pr-panel').value = panelNow().id;
    $('pr-itpg').hidden = !tv.itpg.shown; $('pr-itpg1d-menu').checked = tv.itpg1D; $('pr-itpg1d-off').hidden = tv.itpg1D;
    // Only the one thing worth a warning: calibration mode on for a mode that isn't on screen. Calibration on / off
    // shows at the top of the page, Color Gamut in TV settings ▾.
    const off = tv.cal && tv.cal !== tv.mode;
    $('pr-state').textContent = off ? `⚠ Writes go to ${L.pictureModeName(tv.cal)}, which isn't on screen` : '';
    $('pr-state').hidden = !off;
  }
  // The LG test pattern instead of the input: each code → the row it's assumed to read (video range) → the table on
  // screen, or straight to the panel as if the table were identity when the 1D isn't set to apply.
  function drawItpg(g, words, col) {
    const W = cv.width, H = cv.height, f = frame(), s = tv.itpg.shown, pan = panelNow(), U = u(), B = band();
    const shadeRGB = rgb => pan.out(rgb.map((code, c) => { const r = T.map.rowOfCode(code); return (tv.itpg1D ? words[c * N + r] : E.identityWord(r)) / MAXW; }));
    const X = px => f.x + px / T.LIMITS.PANEL_W * f.w, Y = py => f.y + py / T.LIMITS.PANEL_H * f.h;
    g.fillStyle = '#000'; g.fillRect(f.x, f.y, f.w, f.h);   // nothing defined: taken as black
    const labels = [];   // [x, text, picked]
    if (s.type === T.TYPES.windows) {
      s.items.forEach((b, i) => {
        const x0 = X(b.startX), y0 = Y(b.startY), x1 = X(b.startX + b.width), y1 = Y(b.startY + b.height), grey = b.fillR === b.fillG && b.fillG === b.fillB;
        g.fillStyle = col(shadeRGB([b.fillR, b.fillG, b.fillB])); g.fillRect(x0, y0, x1 - x0, y1 - y0);
        const full = b.width === T.LIMITS.PANEL_W && b.height === T.LIMITS.PANEL_H, picked = grey && b.fillG === patMark && (!full || s.items.length === 1);
        if (picked) { const w = Math.min(x1 - x0, 28 * U); g.fillStyle = '#4ea1ff'; g.fillRect((x0 + x1 - w) / 2, H - B + U, w, 3 * U); }
        if ((!full || s.items.length === 1) && (x1 - x0 >= 8 * U || picked)) labels.push([(x0 + x1) / 2, grey ? codeName(b.fillG) : `${b.fillR}/${b.fillG}/${b.fillB}`, picked]);
        else if (i === 0) labels.push([null, `on ${grey ? b.fillG : `${b.fillR}/${b.fillG}/${b.fillB}`}`, false]);
      });
    } else {
      const vert = s.type === T.TYPES.vertical, n = s.items.length;
      s.items.forEach((b, k) => {
        const steps = Math.ceil((vert ? T.LIMITS.PANEL_W : T.LIMITS.PANEL_H) / b.strideSize);
        for (let i = 0; i < steps; i++) {
          const rgb = [[b.startR, b.stepR], [b.startG, b.stepG], [b.startB, b.stepB]].map(([a, d]) => Math.min(T.LIMITS.MAX_CODE, a + i * d));
          const a0 = i * b.strideSize, a1 = Math.min((i + 1) * b.strideSize, vert ? T.LIMITS.PANEL_W : T.LIMITS.PANEL_H);
          const lastStep = i === steps - 1, end = vert ? T.LIMITS.PANEL_W : T.LIMITS.PANEL_H;
          const [bx0, bx1, by0, by1] = vert ? [a0, lastStep ? end : a1, k * T.LIMITS.PANEL_H / n, (k + 1) * T.LIMITS.PANEL_H / n] : [k * T.LIMITS.PANEL_W / n, (k + 1) * T.LIMITS.PANEL_W / n, a0, lastStep ? end : a1];
          g.fillStyle = col(shadeRGB(rgb)); g.fillRect(X(bx0), Y(by0), X(bx1) - X(bx0) + 0.5, Y(by1) - Y(by0) + 0.5);
          if (k === 0 && vert && (i === 0 || i === steps - 1 || rgb[1] === patMark)) labels.push([X((bx0 + bx1) / 2), codeName(rgb[1]), rgb[1] === patMark]);
          if (k === 0 && vert && rgb[1] === patMark) {
            const x = X((bx0 + bx1) / 2);
            g.fillStyle = '#4ea1ff'; g.beginPath(); g.moveTo(x, H - B); g.lineTo(x - 6 * U, H - B + 6 * U); g.lineTo(x + 6 * U, H - B + 6 * U); g.fill();
          }
        }
      });
    }
    drawLabels(g, labels, H - 4 * U);
  }
  // A pattern code as the labels under the screen name it ("16 (black)", 8-bit levels or 10-bit codes).
  const codeName = c => T.codeLabel(c, labelBits);
  listeners.add(draw);
  draw();
  return () => listeners.delete(draw);
}

const redraw = changed;   // e.g. after the app's Brighten changed
globalThis.LGPractice = { load, redraw, Socket, mount, reset, setMode, setPanel, onPick, setMark, setInput, setLabelBits, setPatternMark, setItpg1D, get state() { return tv; }, MODES, PANELS, panel, shade, shadeCode };
})();
