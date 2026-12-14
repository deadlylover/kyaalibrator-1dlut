// Agent map — Practice TV: a simulated LG OLED for trying the tool without a TV. app.html connects to it instead of a
//   real socket (LGPractice.Socket speaks the same SSAP messages), so every path (backup, upload, live, verify) runs
//   unchanged. Nothing leaves the page. Behaviour follows what a real C4 did (tested 2026-12-06):
//   - each picture mode has its own 1D table; GET reads the mode on screen;
//   - a 1D write outside CAL_START…CAL_END is answered with success but not applied; CAL_END alone changes nothing;
//   - inside calibration mode each write applies at once (shows in reads ~40 ms after its answer), to the CAL_START
//     mode, even after a picture-mode change; calibration mode survives a closed socket;
//   - CAL_START shows a "calibration start" banner for ~5 s and switches Color Gamut to Native.
//   The screen (screen(code), drawn by the page's pattern strip): a pattern code → the row it reads → the 1D table →
//   a panel model. There is no simulated input: the strip shows the Bars around the pick, as for a real TV. Panels: a measured LG C4 (practice-c4.js, if loaded: the real panel with no corrections:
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
const changed = () => { for (const fn of listeners) { try { fn(); } catch {} } };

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

// What the simulated TV shows for a 10-bit pattern code: [r, g, b] signal (0…1) out of the panel. Code → row as a C4
// reads LG's pattern (video range) → the table of the mode on screen (identity when the 1D is set not to apply).
function screen(code) {
  const words = E.wordsFromBase64(tv.tables[tv.mode]), r = T.map.rowOfCode(code);
  return panelNow().out([0, 1, 2].map(c => (tv.itpg1D ? words[c * N + r] : E.identityWord(r)) / MAXW));
}
const bannerOn = () => Date.now() < tv.bannerUntil;
const listen = fn => { listeners.add(fn); return () => listeners.delete(fn); };

// Mount the Practice TV's controls into el. Its picture is the page's pattern strip (app.html draws it through
// screen()): one strip for real and practice TVs (roon, 2026-12-14). There is no simulated input any more.
function mount(el) {
  el.innerHTML = `
    <div class="row pr-ctl">
      <details class="menu" id="pr-more"><summary title="Picture mode, panel, reset">Practice TV ▾</summary><div class="menu-body">
        <label title="Like pressing the remote's picture-mode button">Picture mode <select id="pr-mode">${MODES.map(m => `<option value="${m}">${L.pictureModeName(m)}</option>`).join('')}</select></label>
        <label title="Measured from a real C4 with nothing corrected: bluish white, crushed green-yellow shadows">Panel <select id="pr-panel">${PANELS.map(p => `<option value="${p.id}">${p.name}</option>`).join('')}</select></label>
        <label title="Then you pick the mode yourself"><input type="checkbox" id="pr-hide"> TV hides its picture mode (like 2024+ TVs)</label>
        <label title="Untick to see the bars without your table"><input type="checkbox" id="pr-itpg1d-menu"> Simulation only: draw the bars through the 1D LUT (a real TV always does)</label>
        <button id="pr-reset" class="small" title="Every mode back to the factory (identity) table">Reset practice TV…</button>
      </div></details>
      <span id="pr-itpg1d-off" class="warn small" hidden>Bars drawn without the 1D LUT (simulation only, see Practice TV ▾)</span>
      <span id="pr-state" class="bad small" hidden></span>
    </div>`;
  const $ = id => el.querySelector('#' + id);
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
  const outside = e => { if ($('pr-more') && !$('pr-more').contains(e.target)) $('pr-more').open = false; };
  document.addEventListener('click', outside);
  function draw() {
    $('pr-mode').value = tv.mode; $('pr-hide').checked = tv.hideMode; $('pr-panel').value = panelNow().id;
    $('pr-itpg1d-menu').checked = tv.itpg1D; $('pr-itpg1d-off').hidden = tv.itpg1D;
    // Only the one thing worth a warning: calibration mode on for a mode that isn't on screen. Calibration on / off
    // shows at the top of the page, Color Gamut in TV settings ▾.
    const off = tv.cal && tv.cal !== tv.mode;
    $('pr-state').textContent = off ? `⚠ Writes go to ${L.pictureModeName(tv.cal)}, which isn't on screen` : '';
    $('pr-state').hidden = !off;
  }
  listeners.add(draw);
  draw();
  return () => { listeners.delete(draw); document.removeEventListener('click', outside); };
}

const redraw = changed;   // e.g. after the app's Brighten changed
globalThis.LGPractice = { load, redraw, Socket, mount, reset, setMode, setPanel, setItpg1D, screen, bannerOn, listen, get state() { return tv; }, MODES, PANELS, panel };
})();
