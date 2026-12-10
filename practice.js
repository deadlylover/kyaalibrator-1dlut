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
//   State persists through the store app.html passes in (lgweblut.practice.*).
(function () {
'use strict';
const L = globalThis.LGLUT, E = L.edit, N = L.LUT_SIZE, MAXW = 32767;
const K_TABLES = 'lgweblut.practice.tables', K_MODE = 'lgweblut.practice.mode', K_HIDE = 'lgweblut.practice.hideMode', K_PANEL = 'lgweblut.practice.panel';
const MODES = ['expert2', 'expert1', 'filmMaker', 'cinema', 'game'];
const BANNER_MS = 5000, APPLY_MS = 40;

let store = null;
const listeners = new Set();
const tv = { mode: 'expert2', tables: {}, cal: false, gamut: 'auto', hideMode: false, bannerUntil: 0, panel: 'generic' };
const changed = () => { for (const fn of listeners) { try { fn(); } catch {} } };
// An editor can pick levels by clicking the screen (onPick) and outline what it has picked (setMark: level → 0 none,
// 1 touched, 2 picked). Both are optional; the screen redraws when they change.
let pickFn = null, markFn = null;
function onPick(fn) { pickFn = fn || null; changed(); }
function setMark(fn) { markFn = fn || null; changed(); }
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
}
function save() {
  if (!store) return;
  store.set(K_TABLES, JSON.stringify(tv.tables));
  store.set(K_MODE, tv.mode);
  store.set(K_HIDE, tv.hideMode ? '1' : '0');
  store.set(K_PANEL, tv.panel);
}
function setMode(m) { if (MODES.includes(m) && m !== tv.mode) { tv.mode = m; save(); changed(); } }
function setPanel(id) { if (PANELS.some(x => x.id === id) && id !== tv.panel) { tv.panel = id; save(); changed(); } }
function setHideMode(on) { tv.hideMode = !!on; save(); changed(); }
function reset() { for (const m of MODES) tv.tables[m] = factoryTable(); tv.cal = false; tv.gamut = 'auto'; save(); changed(); }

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
  const v = [0, 0, 0];
  for (const { row, weight } of input.rowsForCode(code)) for (let c = 0; c < 3; c++) v[c] += words[c * N + row] * weight / MAXW;
  return pan.out(v);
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
      <b title="Simulated: test pattern → the 1D LUT of the mode on screen → the panel">Practice TV</b>
      <label>Pattern <select id="pr-pat">${PATTERNS.map(p => `<option value="${p.id}">${p.name(...ends())}</option>`).join('')}</select></label>
      <label title="Brightens the preview so you can see shadow steps on a normal monitor. It isn't on the &quot;TV&quot;">Boost <select id="pr-boost">${[1, 4, 16, 64].map(b => `<option value="${b}">${b}×</option>`).join('')}</select></label>
      <label title="Like pressing the remote's picture-mode button">Mode <select id="pr-mode">${MODES.map(m => `<option value="${m}">${L.pictureModeName(m)}</option>`).join('')}</select></label>
      <details class="menu" id="pr-more"><summary title="Panel, picture-mode reporting, reset">⚙ TV ▾</summary><div class="menu-body">
        <label title="The measured C4 is a real panel with no corrections: a blue-white and crushed, green-yellow shadows">Panel <select id="pr-panel">${PANELS.map(p => `<option value="${p.id}">${p.name}</option>`).join('')}</select></label>
        <label title="2024 and later TVs refuse to tell apps the picture mode; then you pick it yourself"><input type="checkbox" id="pr-hide"> TV hides its picture mode (like 2024+ TVs)</label>
        <button id="pr-reset" class="small" title="Every mode back to the factory (identity) table">Reset practice TV…</button>
      </div></details>
      <span id="pr-state" class="muted small"></span>
    </div>
    <canvas id="pr-screen" width="1600" height="420"></canvas>`;
  const $ = id => el.querySelector('#' + id), cv = $('pr-screen');
  cv.style.height = '210px'; cv.style.background = '#000';
  $('pr-pat').onchange = () => { const p = PATTERNS.find(x => x.id === $('pr-pat').value); $('pr-boost').value = p.boost; draw(); };
  $('pr-boost').onchange = draw;
  $('pr-mode').onchange = () => setMode($('pr-mode').value);
  $('pr-panel').onchange = () => setPanel($('pr-panel').value);
  $('pr-hide').onchange = () => setHideMode($('pr-hide').checked);
  $('pr-reset').onclick = async () => {
    $('pr-more').open = false;
    const ask = globalThis.LGApp && globalThis.LGApp.ask;
    const yes = ask ? await ask({ title: 'Reset the practice TV?', text: 'Every picture mode goes back to the factory (identity) table.', ok: 'Reset', danger: true })
      : confirm('Reset every picture mode of the practice TV to the factory (identity) table?');
    if (yes) reset();
  };
  document.addEventListener('click', e => { if ($('pr-more') && !$('pr-more').contains(e.target)) $('pr-more').open = false; });
  $('pr-boost').value = 16;
  const pattern = () => PATTERNS.find(x => x.id === $('pr-pat').value);
  const levelAt = e => {   // the 8-bit level under the pointer
    const r = cv.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, p = pattern();
    if (p.bars) { const lv = p.bars(...ends()); return lv[Math.max(0, Math.min(lv.length - 1, Math.floor(x * lv.length)))]; }
    const [a, b] = p.ramp(...ends());
    return Math.round(a + (b - a) * Math.max(0, Math.min(1, x)));
  };
  cv.addEventListener('click', e => { if (pickFn) pickFn(levelAt(e)); });
  cv.addEventListener('pointermove', e => {
    cv.style.cursor = pickFn ? 'pointer' : '';
    const l = levelAt(e);
    cv.title = pickFn ? `${pattern().id === 'grey' ? `${pct(l)} % · ` : ''}8-bit ${l}: click to pick it in the editor` : '';
  });
  const pct = l => { const [a, b] = ends(); return Math.round((l - a) / (b - a) * 100); };
  const toSig = (y, boost) => Math.min(1, Math.pow(Math.pow(y, 2.4) * boost, 1 / 2.4));
  function draw() {
    const g = cv.getContext('2d'), W = cv.width, H = cv.height, p = PATTERNS.find(x => x.id === $('pr-pat').value), boost = +$('pr-boost').value;
    const words = E.wordsFromBase64(tv.tables[tv.mode]);
    const col = rgb => `rgb(${rgb.map(y => Math.round(255 * toSig(y, boost))).join(',')})`;
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    if (p.bars) {
      const levels = p.bars(...ends()), bw = W / levels.length;
      levels.forEach((l, i) => {
        const mk = markFn ? markFn(l) : 0;
        g.fillStyle = col(shade(words, l)); g.fillRect(Math.floor(i * bw), 0, Math.ceil(bw), H - 34);
        if (mk) {   // the editor's selection: solid for the picked level, dashed for levels on the picked rows
          const lw = mk === 2 ? 7 : 4;
          g.strokeStyle = '#4ea1ff'; g.lineWidth = lw; g.setLineDash(mk === 2 ? [] : [14, 10]);
          g.strokeRect(Math.floor(i * bw) + lw / 2 + 1, lw / 2 + 1, Math.ceil(bw) - lw - 2, H - 36 - lw); g.setLineDash([]);
        }
        g.fillStyle = mk === 2 ? '#4ea1ff' : '#888'; g.font = `${mk === 2 ? 'bold ' : ''}20px -apple-system, sans-serif`; g.textAlign = 'center';
        g.fillText(p.id === 'grey' ? `${pct(l)}` : String(l), i * bw + bw / 2, H - 10);
      });
    } else {
      const [a, b] = p.ramp(...ends()), ca = input.code8(a), cb = input.code8(b);
      for (let x = 0; x < W; x++) { g.fillStyle = col(shadeCode(words, Math.round(ca + (cb - ca) * x / (W - 1)))); g.fillRect(x, 0, 1, H - 34); }
      g.fillStyle = '#888'; g.font = '20px -apple-system, sans-serif'; g.textAlign = 'left'; g.fillText(`${pct(a)} %`, 6, H - 10);
      g.textAlign = 'right'; g.fillText(`${pct(b)} %`, W - 6, H - 10);
      for (let l = Math.ceil(a); markFn && l <= b; l++) {   // the picked level: a marker under the ramp
        if (markFn(l) !== 2) continue;
        const x = (l - a) / (b - a) * (W - 1);
        g.fillStyle = '#4ea1ff'; g.beginPath(); g.moveTo(x, H - 32); g.lineTo(x - 12, H - 6); g.lineTo(x + 12, H - 6); g.fill();
        g.fillRect(x - 1.5, 0, 3, 14);
      }
    }
    if (Date.now() < tv.bannerUntil) {   // the real banner is big and bright: that's the point of live mode
      g.fillStyle = 'rgba(235,235,235,0.96)'; g.fillRect(W * 0.3, H * 0.25, W * 0.4, H * 0.32);
      g.fillStyle = '#111'; g.font = 'bold 34px -apple-system, sans-serif'; g.textAlign = 'center';
      g.fillText('Calibration start', W / 2, H * 0.43);
      g.font = '22px -apple-system, sans-serif'; g.fillText(L.pictureModeName(tv.cal || tv.mode), W / 2, H * 0.51);
    }
    for (const o of $('pr-pat').options) { const t = PATTERNS.find(x => x.id === o.value).name(...ends()); if (o.textContent !== t) o.textContent = t; }
    $('pr-mode').value = tv.mode; $('pr-hide').checked = tv.hideMode; $('pr-panel').value = panelNow().id;
    $('pr-state').textContent = `calibration mode ${tv.cal ? `ON (${L.pictureModeName(tv.cal)})` : 'off'} · gamut ${tv.gamut === 'native' ? 'Native' : 'Auto'}`
      + (tv.cal && tv.cal !== tv.mode ? ` · ⚠ writes go to ${L.pictureModeName(tv.cal)}, which isn't on screen` : '');
    $('pr-state').className = tv.cal && tv.cal !== tv.mode ? 'bad small' : 'muted small';
    $('pr-state').hidden = !tv.cal && tv.gamut !== 'native';   // nothing to say while it is in its normal state
  }
  listeners.add(draw);
  draw();
  return () => listeners.delete(draw);
}

globalThis.LGPractice = { load, Socket, mount, reset, setMode, setPanel, onPick, setMark, setInput, get state() { return tv; }, MODES, PANELS, panel, shade, shadeCode };
})();
