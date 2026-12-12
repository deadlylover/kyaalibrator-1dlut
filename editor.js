// Agent map — the 1D LUT row editor: section 4 of app.html, always loaded. Without ?write=1 (App.canWrite false on a
// real TV) everything works except writes to the TV: Upload, Continuous upload and A/B flip are disabled.
//   State: an LGLUT.History of tables in the TV's own words (Uint16Array 3072, channel-major); the head is what
//     uploads. Loads are roots (TV read, file, backup, unity), edits are children, and nothing is lost: an edit after
//     an undo starts a branch. Save states are named history states; the timeline is the history's event list.
//   Edits: LGLUT.edit nudge / paint / line / revert, then local monotone repair; locked rows never move. A run of
//     nudges on the same rows and settings is one step, recomputed from where the run started, so it never drifts.
//   Guide: input code → row mapping, measured on one C4 at Contrast 85 / Black Level 50 (LGLUT.edit.MAPPINGS). Video
//     range is exact and the default. Every mapping gives one whole row per code, as the TV reads them; full-range RGB
//     is about 0.92 · code and shown with ≈, because it was not read code by code. The strip under the chart shows each 8-bit level (or 10-bit code) at the row it reads and its
//     output step: ≤ 0 means two levels merged (posterisation). Picking a level edits the row it reads.
//   White balance: a layer over the table (LGLUT.wb), copying LG's 2-point / 22-point menu with finer steps and movable
//     points, plus 220-point (one point per 8-bit video level) and 877-point (one per 10-bit video code), with ranges
//     and a spread; a point never pushes another one. All four add up. A state with a layer holds { base, wb }; row
//     edits go to the base (under / over), sliders never do.
//     Reset ▾ can turn the layer off (a history step), Apply merges the layer into a plain state.
//   TV: uploads only through LGApp.uploadRows (backup first, CAL_END always, read-back verify). Continuous upload (internally "live") is a calibration
//     session (LGApp.startCalSession / calWrite / endCalSession): backup, one CAL_START (the TV's banner shows once),
//     then each change is written ~0.15 s after the last one with no banner; every write first checks the screen
//     still shows what live last wrote (a picture-mode change would send writes to the hidden CAL_START mode). It
//     ends (CAL_END) on Stop, the idle limit, a disconnect, another LUT loaded, or a failed check. Session autosaves to the parent's localStorage (lgweblut.editor.*) and exports to .json.
//   Pattern on the TV (LG's test pattern, iTPG): app.html owns it (LGApp.pattern); this file only gives it a slot under
//     the Practice TV and the picked row (syncPattern).
(function () {
'use strict';
const L = globalThis.LGLUT, E = L && L.edit, W = L && L.wb, App = globalThis.LGApp, host = document.getElementById('editor');
if (!host) return;
if (!E || !W || !L.History || !App) {
  host.innerHTML = '<h2>Edit &amp; upload</h2><p class="bad">The editor needs a newer lut.js and app.html. Reload the page.</p>';
  return;
}

// ---------------------------------------------------------------- constants

const N = L.LUT_SIZE, MAXW = 32767, CW = E.CODE_WORDS;
const CH = ['R', 'G', 'B'], CH_COL = ['#e0443e', '#2fa84f', '#3b7dd8'];
const KEY_SESSION = 'lgweblut.editor.session', KEY_PREFS = 'lgweblut.editor.prefs';
const ROW_H = 20, PAD = { l: 62, r: 12, t: 12, b: 22 };
const STEPS = [
  { id: 'w1', mode: 'words', amount: 1, label: '1 word' },
  { id: 'w2', mode: 'words', amount: 2, label: '2 words' },
  { id: 'w4', mode: 'words', amount: 4, label: '4 words' },
  { id: 'w8', mode: 'words', amount: 8, label: '8 words' },
  { id: 'w16', mode: 'words', amount: 16, label: '16 words' },
  { id: 'w32', mode: 'words', amount: 32, label: '1 code (32 words)' },
  { id: 'w64', mode: 'words', amount: 64, label: '2 codes (64 words)' },
  { id: 'w128', mode: 'words', amount: 128, label: '4 codes (128 words)' },
  { id: 'p0.1', mode: 'percent', amount: 0.1, label: '0.1 %' },
  { id: 'p0.25', mode: 'percent', amount: 0.25, label: '0.25 %' },
  { id: 'p0.5', mode: 'percent', amount: 0.5, label: '0.5 %' },
  { id: 'p1', mode: 'percent', amount: 1, label: '1 %' },
  { id: 'p2', mode: 'percent', amount: 2, label: '2 %' },
  { id: 'p5', mode: 'percent', amount: 5, label: '5 %' },
];
const VIEWS = [
  { label: 'Black', x0: -0.5, x1: 48, key: '1' },
  { label: 'Shadows', x0: -0.5, x1: 160, key: '2' },
  { label: 'Low', x0: -0.5, x1: 400, key: '3' },
  { label: 'All', x0: -0.5, x1: N - 0.5, key: '4' },
  { label: 'Top', x0: 860, x1: N - 0.5, key: '5' },
];
// label: the chart's axis title; name + desc: the ⚙ Chart menu.
const MODES = [
  { id: 'delta', label: 'Δ identity', name: 'Change from identity', desc: 'Each channel minus a table that changes nothing. Your edits show as bumps; 0 is the straight line.' },
  { id: 'value', label: 'Value', name: 'Output value', desc: 'The table itself: what goes to the panel at each row. The dashed grey line is identity.' },
  { id: 'step', label: 'Step', name: 'Step from the row below', desc: 'How much each row rises over the one below; the dashed line is the step of an untouched table. Uneven steps are often on purpose: they even out the panel.' },
  { id: 'ref', label: 'Δ compare', name: 'Change from compare', desc: 'Each channel minus the compare state: exactly what differs from it.' },
  { id: 'wb', label: 'WB change', name: 'White balance change', desc: 'What the white balance sliders add to or take from each row.' },
];
// Inline icons (16 × 16, currentColor).
const svg = (body, fill = false) => `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" ${fill ? 'fill="currentColor" stroke="none"' : 'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"'}>${body}</svg>`;
const ICON = {
  select: svg('<path d="M3.5 2v10.6l2.9-2.7 1.9 4.2 2-.9-1.9-4.1h4z"/>', true),
  adjust: svg('<path d="M8 2v12M4.8 5.2 8 2l3.2 3.2M4.8 10.8 8 14l3.2-3.2"/>'),
  pencil: svg('<path d="M10.8 2.6l2.6 2.6-7.9 7.9-3.3.7.7-3.3z"/><path d="M9.3 4.1l2.6 2.6"/>'),
  eraser: svg('<path d="M6.2 13.5h7.3"/><path d="M2.9 9.6 8.8 3.7a1.4 1.4 0 0 1 2 0l2.5 2.5a1.4 1.4 0 0 1 0 2l-5.3 5.3H6.2L2.9 10.7a.8.8 0 0 1 0-1.1z"/><path d="M5.8 6.7l4.5 4.5"/>'),
  gear: (() => {   // eight square teeth around a hole
    let d = '';
    for (let j = 0; j < 32; j++) {
      const r = j % 4 === 1 || j % 4 === 2 ? 7.4 : 5.5, a = j / 32 * 2 * Math.PI, b = (j + 1) / 32 * 2 * Math.PI;
      d += `${j ? 'L' : 'M'}${(8 + r * Math.cos(a)).toFixed(2)} ${(8 + r * Math.sin(a)).toFixed(2)}L${(8 + r * Math.cos(b)).toFixed(2)} ${(8 + r * Math.sin(b)).toFixed(2)}`;
    }
    return svg(`<path fill-rule="evenodd" d="${d}ZM10.3 8a2.3 2.3 0 1 0-4.6 0a2.3 2.3 0 1 0 4.6 0Z"/>`, true);
  })(),
  session: svg('<path d="M8 1.8 14.2 5 8 8.2 1.8 5z"/><path d="M1.8 8 8 11.2 14.2 8"/><path d="M1.8 11 8 14.2 14.2 11"/>'),
  file: svg('<path d="M2 4.2a1.2 1.2 0 0 1 1.2-1.2h3.1l1.5 1.6h5a1.2 1.2 0 0 1 1.2 1.2v6a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8z"/>'),
};
const TOOLS = [
  { id: 'select', label: 'Select', key: 'V', title: 'Pick rows: click the chart, or drag across it. ⇧-click extends (V)' },
  { id: 'adjust', label: 'Raise / lower', key: 'D', title: 'Drag up or down on the chart to raise or lower the picked rows, ⇧ for fine (D)' },
  { id: 'pencil', label: 'Draw', key: 'P', title: 'Drag across the chart to draw a new curve (P)' },
  { id: 'eraser', label: 'Restore', key: 'E', title: 'Brush across the chart to put rows back as they are in the compare state (E)' },
];
const UNITS = {
  words: { label: 'words', k: 1, dp: 0 },
  code: { label: '10-bit', k: 1023 / MAXW, dp: 2 },
  pct: { label: '%', k: 100 / MAXW, dp: 3 },
};
const MAPS = {
  video: { label: 'Video range (exact)', short: 'video range', ...E.MAPPINGS.video },
  full: { label: 'Full-range RGB (approximate)', short: 'full-range RGB', ...E.MAPPINGS.full },
  direct: { label: 'Full-range RGB at Contrast 100', short: 'row = code', ...E.MAPPINGS.direct },
  custom: { label: 'Custom…', short: 'custom' },
};
const WB_STEPS = [
  { id: 'click', label: '1 click', name: '1 click, as on the TV', title: 'One click of the TV\'s own menu: about 37 words at the point' },
  { id: 'tenth', label: '0.1 click', name: '0.1 click', title: 'A tenth of a click: about 4 words at the point' },
  { id: 'word', label: '1 word', name: '1 word', title: 'The smallest change the table can hold' },
];
// 220-point / 877-point: the grid each tab edits, and the points on each side that may follow (a level is 4 codes).
const WB_GRID_TAB = { 220: 'fine', 877: 'codes' };
const WB_SPREADS = { fine: [0, 1, 2, 4, 8, 16], codes: [0, 4, 8, 16, 32, 64] }, WB_SPREAD_PREF = { fine: 'wbSpread', codes: 'wbSpreadCodes' };
const WB_ORDER = [3, 0, 1, 2];   // Luminance first: it is the slider used most, so it sits right under ‹ level ›
const WB_FINE_MAX = 12 * W.UNIT, WB_NAMES = ['Red', 'Green', 'Blue', 'Luminance'], WB_DARK = W.levelRow(10);   // points up to here have their own, finer step
const GAMMAS = { high2: 'BT.1886', high1: '2.4', medium: '2.2', low: '1.9' };
const tempName = k => (k ? `${k < 0 ? 'Warm' : 'Cool'} ${Math.abs(k)}` : '0');
const WB_PUSH = ['again', 'always', 'stop'];
const DEFAULT_PREFS = {
  mode: 'delta', units: 'words', step: 'w32', feather: 8, channels: [1, 1, 1], show: [1, 1, 1], tool: 'select',
  view: { x0: -0.5, x1: 160 }, mapping: 'video', custom: { blackCode: 0, whiteCode: 1023, whiteRow: 941 }, bits: 8, tab: 'rows',
  tview: 'rows', tdelta: 'id',     // Table tab: one line per row or per input level; Δ columns from identity or compare
  panel: 'wb', wbTab: '220', wbStep: 'click', wbStepDark: 'tenth', wbStepFine: 'tenth', wbSpread: 0, wbSpreadCodes: 0, wbShape: 'lg',
  rowsPanel: 0,   // row editing (tools on the chart, the Rows panel, extra zoom controls): ⚙ Chart → Advanced
  wbRanges: 0, wbLG: 0,   // ⚙ Chart → Advanced: level ranges + Spread; LG's 2-point and 22-point tabs
  wbPush: 'again',        // a 220/877 point that reaches its neighbour: 'again' stops, the next step pushes; 'always'; 'stop'
  calIdle: 5, v: 4,
};
const CAL_IDLE = [2, 5, 10, 20, 30];   // minutes without activity before live ends calibration mode

// ---------------------------------------------------------------- small helpers

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clone = o => JSON.parse(JSON.stringify(o));
const clampRow = r => Math.max(0, Math.min(N - 1, Math.round(r)));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const round6 = x => Math.round(x * 1e6) / 1e6;
const signed = (v, dp = 0) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(dp);
const trimZeros = s => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);
const unitK = () => UNITS[S.prefs.units].k, unitDp = () => UNITS[S.prefs.units].dp;
const fmtW = (w, extra = 0) => (w * unitK()).toFixed(unitDp() + extra);
const fmtD = (d, extra = 0) => (Math.abs(d) < 1e-9 ? '0' : signed(d * unitK(), unitDp() + extra));
const chName = ch => (ch.every(Boolean) ? 'W' : CH.filter((_, c) => ch[c]).join(''));
const amountText = (mode, total) => (mode === 'percent' ? `${trimZeros(signed(total, 3))} %` : `${signed(total)} word${Math.abs(total) === 1 ? '' : 's'}`);
const rowsText = (lo, hi) => (lo === hi ? `row ${lo}` : `rows ${lo}–${hi}`);
function when(at) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString() : d.toLocaleString();
}
function where(sel) {
  if (!sel) return '';
  if (!sel.code) return rowsText(sel.lo, sel.hi);
  const c = sel.code;
  return `${c.bits === 8 ? `8-bit ${c.level} (code ${c.code})` : `code ${c.code}`} → row ${rowText(c.x)}`;
}
// The row a level reads. ≈: the mapping wasn't read code by code, so it could be one row off.
const rowText = row => (S.map.approx && row ? `≈ ${row}` : String(row));
const listRange = a => (a.length > 1 ? `${a[0]}–${a[a.length - 1]}` : `${a[0]}`);
const NOT_READ = 'no video code reads it at these settings';
function peakText(d) {
  const p = d.peak.map((x, c) => (x ? `${CH[c]} ${fmtD(x.delta)} at row ${x.row}` : null)).filter(Boolean);
  return p.length ? `; largest: ${p.join(', ')}` : '';
}

// ---------------------------------------------------------------- state

const S = {
  hist: new L.History(),
  nav: { hover: null, drag: null, w: 0, top: 0, bot: 0 },
  locks: new Uint8Array(N), lockVer: 0,
  sel: null,                 // { lo, hi, anchor, code: null | { code, bits, level, x } }
  cmp: 'start',              // compare with: 'start' (Before: where this LUT's edits began) | 'tv' | a history id
  before: null,              // Before (X) is showing: { id: the state shown, head, headWords: the edits it stands in for }
  tv: null,                  // { words, at, mode, unverified } — what the editor last saw on the TV
  run: null,                 // a run of nudges: { key, base, baseNode, total, node }
  stroke: null,              // a pointer gesture in progress
  // White balance panel: 22-point index (50 %), slider, 2-point group, the 220-point levels and 877-point codes picked
  // (at: the one the sliders show; black: level 16 / code 64 may move, until the page is reloaded).
  wb: { i: 11, k: 3, part: 'high', hover: null, picks: { fine: { lo: 126, hi: 126, at: 126, anchor: 126 }, codes: { lo: 504, hi: 504, at: 504, anchor: 504 } }, black: false },
  hover: null, space: false,
  prefs: clone(DEFAULT_PREFS), map: null,
  live: { on: false, busy: false, again: false, timer: 0, mode: null, backup: null, used: false },
  flip: null,                // { a, b, showing }
  uploading: null,
  ver: 0, an: null, anVer: -1,
  saved: { at: null, size: 0, error: null, timer: 0, prefsTimer: 0 },
  tl: { off: 0, follow: true, layout: [] },
  geo: { w: 1, h: 1, y0: 0, y1: 1 },
  sideKey: '', cmpKey: '', theadKey: '', tbarKey: '', hintKey: '', prKey: '',
  lv: null, tScroll: false,   // Table tab: level cache; scroll to the selection on the next render
  ready: false, pendingRead: null,   // the autosaved session is restored once the parent's storage arrives
};
globalThis.LGEditor = { get state() { return S; } };   // for poking at it from the console

const cur = () => S.hist.words();
function an() {
  const v = `${S.ver}|${showingBefore()}`;
  if (S.anVer !== v || !S.an) { S.an = E.analyze(shown(), { lastRow: S.map.lastRow }); S.anVer = v; }
  return S.an;
}
function rootOf(id) { let n = S.hist.get(id); while (n && n.parent !== null) n = S.hist.get(n.parent); return n; }
const modeOf = id => { const r = rootOf(id); return (r && r.meta && r.meta.mode) || null; };
// The compare state: { words, label, id } (id may be null for a TV state not in the history).
function cmpInfo() {
  if (S.cmp === 'tv' && S.tv) return { words: S.tv.words, label: `TV${S.tv.mode ? ` (${S.tv.mode})` : ''}`, id: S.hist.find(S.tv.words) };
  if (typeof S.cmp === 'number' && S.hist.get(S.cmp)) { const n = S.hist.get(S.cmp); return { words: n.words, label: n.name || n.label, id: n.id }; }
  const b = beforeInfo();
  return b ? { words: b.words, label: `Before (${b.label})`, id: b.id } : null;
}

// Before / After (X). Before is where the current state's edits began: the root of its history branch, which in the
// usual workflow is the first TV read. It needs no picture mode: the edits were made on that table, so it is the
// same mode's by construction (a read of another mode starts its own branch). Showing it is a view, not a history
// step: nothing is added, and any edit, undo or jump goes back to After.
function beforeInfo(id = S.hist.current) {
  const r = rootOf(id);
  if (!r) return null;
  const m = r.meta || {};
  const what = m.unity ? 'unity, not a TV read' : m.lgTable ? "LG's own table, not a TV read" : m.file ? 'a file, not a TV read' : null;
  return { id: r.id, words: r.words, label: r.name || r.label, what, mode: m.mode || null };
}
const showingBefore = () => !!S.before && S.before.head === S.hist.current && S.before.headWords === S.hist.words();
const shown = () => (showingBefore() ? S.hist.words(S.before.id) : cur());   // what the chart, table and TV show
// Every state of a branch: the TV holding one of them means it is on this branch's picture mode.
function onBranch(words, rootId) {
  for (const n of S.hist.nodes.values()) if (E.wordsEqual(n.words, words) && rootOf(n.id)?.id === rootId) return true;
  return false;
}
async function setBefore(want) {
  if (!S.hist.size || S.stroke) return;
  if (!want) {
    if (!S.before) return;
    S.before = null;
    note('');
    scheduleLive(30); renderSoon(); return;
  }
  if (showingBefore()) return;
  const b = beforeInfo();
  if (E.wordsEqual(b.words, cur())) { note(`Nothing to compare yet: no changes since ${b.label}.`); S.before = null; renderSoon(); return; }
  if (S.live.on) {
    // Continuous upload writes Before to the CAL_START mode: only when that is the mode this branch came from.
    if (S.live.mode && b.mode && S.live.mode !== b.mode) { note(`Before is a table from ${L.pictureModeName(b.mode)}, but continuous upload writes to ${L.pictureModeName(S.live.mode)}: not sent. Stop continuous upload to look at it on the chart.`, 'bad'); return; }
    const bk = S.live.backup !== null && S.hist.get(S.live.backup);
    if (!S.live.beforeOk && !(bk && onBranch(bk.words, b.id))) {
      const ok = await askText(`Show Before on the TV?\nBefore is ${b.label}${b.what ? ` (${b.what})` : ''}.\n\nWhen continuous upload started, the TV held a table that isn't from these edits. If the TV is on another picture mode than the one Before was read from, this writes that mode's table into it. Check the TV's picture mode first.`, { ok: 'Show Before on the TV' });
      if (!ok) return;
      S.live.beforeOk = true;
    }
  }
  S.run = null;
  S.before = { id: b.id, head: S.hist.current, headWords: cur() };
  note('');
  scheduleLive(30); renderSoon();
}
const toggleBefore = () => setBefore(!showingBefore());

// ---------------------------------------------------------------- markup + style

const CSS = `
#editor [hidden] { display: none !important; }
#editor .small { font-size: 12px; }
#editor .grow { flex: 1 1 auto; }
#editor:not(.ed-loaded) .ed-has { display: none !important; }
#editor .ed-bar, #editor .ed-tv, #editor .ed-views { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 6px 0; }
#editor .ed-tv { background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; }
#editor .ed-tv.live { border-color: var(--bad); box-shadow: inset 0 0 0 1px var(--bad); }
#editor .sep { width: 1px; align-self: stretch; background: var(--line); margin: 2px; }
#editor .seg { display: inline-flex; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; vertical-align: middle; }
#editor .seg > button { border: 0; border-radius: 0; border-right: 1px solid var(--line); padding: 4px 9px; }
#editor .seg > button:last-child { border-right: 0; }
#editor .seg > button.on { background: var(--accent); color: #fff; }
#editor button.small { padding: 2px 8px; font-size: 12px; }
#editor button.live-on { background: var(--bad); border-color: var(--bad); color: #fff; }
#editor select, #editor input[type=number], #editor input[type=text] { font: inherit; font-size: 12px; padding: 3px 6px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--fg); }
#editor input[type=number] { width: 64px; }
#editor #ed-cmp { max-width: 100%; }
#editor details.menu { position: relative; display: inline-block; }
#editor details.menu > summary { list-style: none; cursor: pointer; padding: 5px 12px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); user-select: none; }
#editor details.menu > summary::-webkit-details-marker { display: none; }
#editor details.menu[open] > summary { border-color: var(--accent); }
#editor .menu-body { position: absolute; z-index: 30; top: calc(100% + 4px); left: 0; min-width: 300px; max-height: min(76vh, 620px); overflow-y: auto; background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 6px; box-shadow: 0 8px 28px rgba(0,0,0,.22); display: flex; flex-direction: column; gap: 4px; }
#editor .menu-body button { text-align: left; }
#editor .menu-body.rich { width: 360px; gap: 6px; }
#editor .menu-body.rich > button, #editor .menu-body.rich .opts > button { display: flex; flex-direction: column; gap: 2px; padding: 7px 10px; width: 100%; }
#editor .menu-body.rich .d { font-size: 11.5px; color: var(--muted); line-height: 1.35; white-space: normal; font-weight: 400; }
#editor .menu-body.rich p { margin: 0 4px; }
#editor .menu-body.wide { width: 660px; max-width: calc(100vw - 40px); flex-direction: row; gap: 14px; }
#editor .menu-body.wide > .col { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
#editor .menu-body .foot { padding: 2px 4px 0; }
#editor .menu-body .opts { display: flex; flex-direction: column; gap: 4px; }
#editor .menu-body .opts > button.on { border-color: var(--accent); box-shadow: inset 3px 0 0 var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--bg)); }
#editor .menu-body .line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 0 4px; }
#editor .menu-body.right { left: auto; right: 0; }
#editor .menu-body label { margin: 0; }
#editor .menu-body .hd { font-size: 11px; color: var(--muted); padding: 6px 4px 0; text-transform: uppercase; letter-spacing: .04em; }
#editor .menu-body .hd:first-child { padding-top: 2px; }
#editor .menu-body button.danger b { color: var(--bad); }
#editor #ed-filemenu > summary { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; background: color-mix(in srgb, var(--accent) 10%, var(--bg)); border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
#editor #ed-filemenu > summary:hover, #editor #ed-filemenu[open] > summary { background: color-mix(in srgb, var(--accent) 16%, var(--bg)); border-color: var(--accent); }
#editor #ed-filemenu .fi { display: inline-flex; color: var(--accent); }
#editor #ed-filemenu .ss { font-size: 12px; font-weight: 400; color: var(--muted); }
#editor #ed-filemenu > summary.bad { border-color: var(--bad); } #editor #ed-filemenu > summary.bad .ss, #editor #ed-filemenu > summary.bad .fi { color: var(--bad); }
#editor #ed-filemenu .menu-body { width: 340px; }
#editor #ed-filemenu .menu-body .sub { display: flex; flex-direction: column; gap: 4px; }
#editor .ed-fmtop { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding-bottom: 6px; border-bottom: 1px solid var(--line); }
#editor .ed-fmtop > button { text-align: center; font-weight: 600; padding: 7px 8px; }
#editor .ed-fmfoot { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-top: 4px; padding: 6px 4px 0; border-top: 1px solid var(--line); color: var(--muted); }
#editor .ed-fmfoot #ed-src { flex-basis: 100%; margin: 0; }
#editor .ed-fmfoot #ed-sessinfo { flex: 1 1 auto; }
#editor .ed-fmfoot #ed-compact { padding: 2px 8px; }
#editor .ed-fmbk > summary { cursor: pointer; padding: 5px 8px; border-radius: 6px; list-style: none; }
#editor .ed-fmbk > summary::-webkit-details-marker { display: none; }
#editor .ed-fmbk > summary::before { content: '▸ '; color: var(--muted); }
#editor .ed-fmbk[open] > summary::before { content: '▾ '; }
#editor .ed-fmbk > summary:hover { background: var(--bg); }
#editor .ed-fmbk > div { display: flex; flex-direction: column; gap: 4px; padding: 2px 0 2px 12px; }
#editor .ed-charthead { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 6px 0 6px; }
#editor #ed-chartmenu { margin-left: auto; }
#editor.show-rows .ed-toolhint { order: 5; flex-basis: 100%; padding: 5px 10px; border-radius: 6px; border-left: 3px solid var(--accent); background: color-mix(in srgb, var(--accent) 8%, transparent); color: var(--fg); }
#editor .seg.tools > button { display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; }
#editor .seg.tools > button svg { flex: none; }
#editor #ed-chartmenu > summary { display: inline-flex; align-items: center; gap: 6px; }
#editor .ed-toolhint { flex: 1 1 260px; font-size: 12.5px; line-height: 1.4; margin: 0; color: var(--muted); }
#editor .ed-toolhint:empty { display: none; }
#editor .ed-toolhint b.cW { color: var(--fg); }
/* Single-row workspace bar: File + Undo/Redo on the left, TV status + primary Continuous upload on the right. */
#editor #ed-tvbar { gap: 6px 10px; justify-content: space-between; margin: 0 0 10px; padding-bottom: 10px; border-bottom: 1px solid var(--line); }
#editor .ed-grp { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 5px; }
#editor #ed-tvbar .ed-grp > button:not(.primary):not(.go-live):not(.live-on),
#editor #ed-tvbar .ed-grp > details > summary { padding: 4px 10px; border-radius: 6px; font-size: 13px; }
#editor #ed-undo, #editor #ed-redo, #editor #ed-helpbtn { background: transparent; border-color: transparent; }
#editor #ed-undo:hover:not(:disabled), #editor #ed-redo:hover:not(:disabled), #editor #ed-helpbtn:hover { background: var(--bg); border-color: var(--line); }
#editor #ed-undo, #editor #ed-redo { min-width: 28px; padding: 3px 6px; font-size: 16px; line-height: 1.2; }
#editor #ed-helpbtn { min-width: 26px; padding: 4px 7px; color: var(--muted); font-weight: 600; }
#editor .ed-tvgrp { margin-left: auto; border-radius: 8px; padding: 2px; transition: background .15s, border-color .15s; border: 1px solid transparent; }
#editor .ed-tvgrp.live { background: color-mix(in srgb, var(--bad) 10%, transparent); border-color: var(--bad); padding: 3px 4px 3px 10px; }
#editor .ed-sync { font-size: 12px; color: var(--muted); white-space: nowrap; margin-right: 4px; }
#editor .ed-sync.ok { color: var(--ok); }
#editor .ed-sync.bad { color: var(--bad); }
#editor #ed-src { color: var(--muted); margin: 0 0 4px; overflow-wrap: anywhere; }
#editor button.go-live { background: var(--try); border-color: var(--try); color: #fff; font-weight: 600; padding: 4px 11px; font-size: 13px; animation: ed-pulse 2.2s ease-in-out 3; }
#editor button.go-live:hover:not(:disabled) { filter: brightness(1.08); }
#editor #ed-live.primary { font-weight: 600; padding: 4px 11px; font-size: 13px; }
#editor #ed-live.live-on { font-weight: 600; padding: 4px 11px; font-size: 13px; }
@keyframes ed-pulse { 0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--try) 60%, transparent); } 50% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--try) 0%, transparent); } }
#editor .ed-ba > button { min-width: 62px; }
#editor .ed-ba > button[data-ba="1"].on { background: var(--accent); }
/* Floats at the bottom, so switching Before / After never moves the controls (X can be pressed again in place). */
#editor .ed-beforebar { position: fixed; left: 12px; right: 12px; bottom: 12px; max-width: 640px; margin: 0 auto; z-index: 40; box-shadow: 0 8px 28px rgba(0,0,0,.3); padding: 6px 10px; border-radius: 8px; border: 1px solid var(--accent); background: color-mix(in srgb, var(--accent) 12%, var(--bg)); font-size: 12.5px; }
#editor.before .ed-right { opacity: .55; }
#editor .ed-resume { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 2px 0 6px; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--card); font-size: 12.5px; }
#editor .ed-resume[hidden] { display: none; }
#editor .ed-resume > span { flex: 1 1 auto; }
#editor .ed-msg { min-height: 17px; margin: 0 0 6px; font-size: 12px; color: var(--muted); }   /* keeps its line when empty: a note never moves the controls */
#editor .ed-msg.ok { color: var(--ok); }
#editor .ed-msg.bad { color: var(--bad); }
#editor .ed-chartwrap { position: relative; }
#editor canvas { box-sizing: border-box; }
#editor #ed-chart { height: 380px; border-radius: 6px 6px 0 0; cursor: crosshair; touch-action: none; }
#editor #ed-chart.t-adjust { cursor: ns-resize; }
#editor #ed-chart.t-pencil, #editor #ed-chart.t-eraser { cursor: cell; }
#editor #ed-chart.panning { cursor: grab; }
#editor #ed-strip { height: 30px; border-top: 0; border-radius: 0; cursor: pointer; }
#editor #ed-nav { height: 56px; border-top: 0; border-radius: 0 0 6px 6px; cursor: crosshair; touch-action: none; }
#editor #ed-nbbtns > button { min-width: 64px; font-variant-numeric: tabular-nums; }
#editor .ed-views .zoomlvl { min-width: 54px; font-variant-numeric: tabular-nums; }
#editor .ed-views .seg > button.ic { min-width: 28px; }
#editor #ed-prslot #practice { margin: 6px 0 8px; }
#editor #ed-prslot #pr-screen { height: 150px !important; }   /* shorter here, so the chart fits under it */
#editor .ed-prnote { margin: -4px 0 6px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }   /* one line: hint and warning swap without moving anything */
#editor .ed-prnote.warn { color: var(--try); }
#editor .ed-tl { position: relative; margin-top: 8px; }
#editor #ed-timeline { height: 44px; cursor: pointer; }
#editor .tip { position: absolute; pointer-events: none; z-index: 20; background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 5px 8px; font: 11.5px/1.45 ui-monospace, Menlo, monospace; white-space: pre; box-shadow: 0 4px 16px rgba(0,0,0,.18); }
#editor .ed-work { display: grid; grid-template-columns: minmax(0, 1fr) 584px; gap: 12px; align-items: start; margin-top: 4px; }
#editor .ed-left { min-width: 0; }
#editor .ed-right { position: sticky; top: 8px; display: flex; flex-direction: column; gap: 10px; max-height: calc(100vh - 16px); overflow: auto; min-width: 0; }
#editor .ed-right > * { flex-shrink: 0; }   /* the column scrolls; without this the Rows | White balance switch shrinks to nothing */
#editor .ed-side .ed-tablewrap { margin-top: 6px; }
@media (max-width: 1180px) { #editor .ed-work { grid-template-columns: 1fr; } #editor .ed-right { position: static; max-height: none; } }
#editor .ed-panel { background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 10px; min-width: 0; }
#editor .ed-panel h3 { font-size: 13px; margin: 0 0 2px; }
#editor .ed-panel .row { margin: 6px 0; }
#editor table.ed-vals { width: 100%; margin: 6px 0; font-size: 12px; table-layout: fixed; }
#editor table.ed-vals tr > :first-child { width: 82px; }
#editor table.ed-vals td { overflow: hidden; text-overflow: ellipsis; }
#editor table.ed-vals th { font-weight: 500; color: var(--muted); text-align: left; padding: 1px 6px 1px 0; white-space: nowrap; }
#editor table.ed-vals thead th { text-align: right; }
#editor table.ed-vals td { text-align: right; padding: 1px 4px; font-variant-numeric: tabular-nums; white-space: nowrap; }
#editor table.ed-vals input { width: 100%; min-width: 0; box-sizing: border-box; text-align: right; font-variant-numeric: tabular-nums; }
#editor .cR { color: #e0443e; } #editor .cG { color: #2fa84f; } #editor .cB { color: #3b7dd8; }
#editor .ed-titlerow { display: flex; align-items: center; gap: 10px; }
/* Compare view: the reference fills the screen, controls in a strip at the bottom (tap the picture to hide them). */
#ed-cmpview { position: fixed; inset: 0; z-index: 50; background: #000; touch-action: none; -webkit-user-select: none; user-select: none; }
#ed-cmpview[hidden] { display: none; }
#ed-cmpcv { position: absolute; left: 0; top: 0; image-rendering: pixelated; }
#ed-cmpbar { position: absolute; left: 0; right: 0; bottom: 0; background: rgba(14,14,14,.94); border-top: 1px solid #2a2a2a; color: #bbb; font-size: 14px; padding: 0 8px 8px; transition: opacity .25s; }
#ed-cmpview.bare #ed-cmpbar { opacity: 0; pointer-events: none; }
#ed-cmplabels { position: relative; height: 22px; }
#ed-cmplabels span { position: absolute; top: 3px; transform: translateX(-50%); color: #666; font-size: 12px; white-space: nowrap; }
#ed-cmplabels span.pick { color: #4ea1ff; font-weight: 700; }
#ed-cmprow { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
#ed-cmpbar button { background: #222; color: #ddd; border: 1px solid #444; border-radius: 8px; padding: 8px 12px; font: inherit; min-width: 40px; touch-action: manipulation; }
#ed-cmpbar button:disabled { opacity: .4; }
#ed-cmpbar button.on { border-color: #4ea1ff; color: #4ea1ff; font-weight: 600; }
#ed-cmpbar .grp { display: inline-flex; align-items: center; gap: 4px; }
#ed-cmpbar .seg button { border-radius: 0; margin-left: -1px; } #ed-cmpbar .seg button:first-child { border-radius: 8px 0 0 8px; margin-left: 0; } #ed-cmpbar .seg button:last-child { border-radius: 0 8px 8px 0; }
#ed-cmplv { min-width: 5.5em; text-align: center; color: #eee; font-weight: 600; font-variant-numeric: tabular-nums; }
#ed-cmpval { min-width: 3.5em; text-align: center; color: #eee; font-variant-numeric: tabular-nums; }
#ed-cmplive.liveon { background: #7a2a10; border-color: #e8590c; color: #fff; }
#ed-cmpmsg { margin-top: 6px; font-size: 12.5px; color: #888; min-height: 1em; }
#ed-cmpmsg.bad { color: #ff6b5e; }
html.cmp-open, html.cmp-open body { overflow: hidden; background: #000; }
/* Phones: the white balance panel right under the pattern; the chart after it. */
@media (max-width: 760px) {
  #editor .ed-work { display: flex; flex-direction: column; align-items: stretch; }
  #editor .ed-work > *, #editor .ed-left > * { min-width: 0; }
  #editor #ed-wb .wbs { grid-template-columns: 70px 40px minmax(40px, 1fr) 40px 54px; gap: 4px; padding: 3px 2px; }
  #editor #ed-wb .wbs button { min-height: 36px; }
  #editor #ed-wb .ed-titlerow { flex-wrap: wrap; row-gap: 6px; }
  #editor #ed-wb .ed-titlerow h3 { flex: 0 1 auto; }
  /* Menus open as a sheet across the screen instead of hanging off its edge. */
  #editor .menu-body, #editor .menu-body.rich, #editor .menu-body.wide, #editor #ed-filemenu .menu-body {
    position: fixed; left: 8px; right: 8px; top: 12vh; width: auto; min-width: 0; max-width: none; max-height: 76vh; overflow: auto; flex-direction: column; }
  #editor .ed-left, #editor .ed-right { display: contents; }
  #editor #ed-prslot, #editor #ed-prnote, #editor #ed-patslot { order: 1; }
  #editor #ed-panels, #editor #ed-wb, #editor #ed-insp { order: 2; }
  #editor .ed-charthead, #editor .ed-chartwrap, #editor .ed-views, #editor .ed-tl { order: 3; }
  #editor .ed-side { order: 4; }
  /* The everyday loop on a phone: tap a bar, ‹ level ›, Luminance − +. Those get thumb-sized; the rest folds away. */
  /* Level ‹ ›: wide and tall, across the panel (the button pressed most after the − +). */
  #editor #ed-wb .ed-titlerow h3 { flex: 1 1 100%; display: flex; align-items: center; gap: 10px; }
  #editor #ed-wb .ed-wbnum { flex: 1; gap: 8px; }
  #editor #ed-wb .ed-wbnum button { flex: 1; width: auto; height: 60px; font-size: 40px; border: 1px solid var(--line); border-radius: 12px; background: var(--card); }
  #editor #ed-wb .ed-wbnum button:active:not(:disabled) { background: color-mix(in srgb, var(--accent) 25%, var(--card)); }
  #editor #ed-wb .ed-wbnum input { height: 58px; width: 3ch; font-size: 28px; }
  /* Each colour on two lines: name and value, then − slider + across the whole width. */
  #editor #ed-wb .wbs { grid-template-columns: 48px 1fr 48px; grid-template-areas: "n n v" "dn r up"; gap: 0 10px; padding: 4px 10px 6px; margin-bottom: 2px; }
  #editor #ed-wb .wbs.on { background: color-mix(in srgb, var(--c) 9%, transparent); }
  #editor #ed-wb .wbs .wbn { grid-area: n; font-size: 15px; align-self: end; }
  #editor #ed-wb .wbs button[data-d="-1"] { grid-area: dn; } #editor #ed-wb .wbs button[data-d="1"] { grid-area: up; }
  #editor #ed-wb .wbs button { height: 44px; min-height: 44px; font-size: 24px; border-radius: 10px; }
  #editor #ed-wb .wbs input[type=text] { grid-area: v; justify-self: end; width: 72px; font-size: 16px; font-weight: 600; border: 0; background: none; padding: 2px 0; }
  #editor #ed-wb .wbs input[type=range] { grid-area: r; height: 44px;
    background: linear-gradient(var(--muted), var(--muted)) center / 2px 16px no-repeat, linear-gradient(var(--line), var(--line)) center / 100% 6px no-repeat; }
  #editor #ed-wb .wbs input[type=range]::-webkit-slider-runnable-track { height: 44px; }
  #editor #ed-wb .wbs input[type=range]::-moz-range-track { height: 44px; }
  #editor #ed-wb .wbs input[type=range]::-webkit-slider-thumb { width: 26px; height: 26px; margin-top: 9px; border-width: 3px; }
  #editor #ed-wb .wbs input[type=range]::-moz-range-thumb { width: 26px; height: 26px; border-width: 3px; }
  #editor .ed-cmpsub, #editor #ed-wbvals, #editor #ed-tvbar .sep { display: none; }
  /* Phones: 3 clean rows at any width (320px–760px): File+Undo/Redo+More+?, Read|Upload, Continuous upload. */
  #editor #ed-tvbar { gap: 6px; flex-wrap: wrap; align-items: center; justify-content: flex-start; padding-bottom: 8px; margin-bottom: 8px; }
  #editor .ed-grp { display: contents; }
  #editor #ed-tvbar .ed-grp > button:not(.primary):not(.go-live):not(.live-on),
  #editor #ed-tvbar .ed-grp > details > summary { min-height: 36px; box-sizing: border-box; padding: 0 8px; border-color: var(--line); background: var(--bg); display: inline-flex; align-items: center; justify-content: center; font-size: 13px; }
  #editor #ed-filemenu { flex: 1 1 74px; order: 1; }
  #editor #ed-filemenu > summary { width: 100%; box-sizing: border-box; background: color-mix(in srgb, var(--accent) 10%, var(--bg)); border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
  #editor #ed-undo { order: 2; font-size: 18px; min-width: 36px; }
  #editor #ed-redo { order: 3; font-size: 18px; min-width: 36px; }
  #editor #ed-tvmenu { flex: 1 1 64px; order: 4; }
  #editor #ed-tvmenu > summary { width: 100%; box-sizing: border-box; }
  #editor #ed-helpbtn { order: 5; min-width: 34px; }
  #editor .ed-sync { flex: 1 1 100%; order: 6; margin: 2px 0 0; }
  #editor #ed-read { order: 7; flex: 1 1 44%; }
  #editor #ed-upload { order: 8; flex: 1 1 44%; }
  #editor #ed-live { flex: 1 1 100%; order: 9; min-height: 44px; font-size: 14px; }
}
#editor .ed-titlerow h3 { flex: 1; min-width: 0; }
#editor .ed-movebtns { display: inline-flex; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; flex: none; }
#editor .ed-movebtns button { border: 0; border-radius: 0; width: 44px; height: 34px; padding: 0 0 3px; font-size: 24px; line-height: 1; }
#editor .ed-movebtns button + button { border-left: 1px solid var(--line); }
#editor .ed-movebtns button:hover:not(:disabled) { background: var(--card); }
#editor .ed-panel h3.ed-seltitle { font-size: 24px; font-weight: 700; line-height: 1.15; margin: 0 0 4px; font-variant-numeric: tabular-nums; letter-spacing: -.01em; }
#editor .ed-seltitle .n { font-size: 14px; font-weight: 500; color: var(--muted); margin-left: 6px; letter-spacing: 0; }
#editor .ed-seltitle .none { font-size: 16px; font-weight: 500; color: var(--muted); }
#editor #ed-selreads { font-size: 13px; }
#editor .ed-pad { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 10px 0 4px; }
#editor .ed-col { display: flex; flex-direction: column; gap: 4px; padding: 4px; border-radius: 9px; border: 1px solid transparent; --c: var(--fg); --t: rgba(128,128,128,.10); }
#editor .ed-col.cR { --c: #e0443e; --t: rgba(224,68,62,.12); }
#editor .ed-col.cG { --c: #2fa84f; --t: rgba(47,168,79,.12); }
#editor .ed-col.cB { --c: #3b7dd8; --t: rgba(59,125,216,.13); }
#editor .ed-col.on { border-color: var(--c); }
#editor .ed-colh { font-size: 12px; font-weight: 600; color: var(--c); text-align: center; }
#editor .ed-col.on .ed-colh::after { content: ' ●'; font-size: 9px; vertical-align: 2px; }
#editor .ed-col button { height: 38px; padding: 0; font-size: 22px; font-weight: 500; line-height: 1; color: var(--c); background: var(--t); border-color: transparent; border-radius: 7px; }
#editor .ed-col button:hover:not(:disabled) { border-color: var(--c); }
#editor .ed-col button:active:not(:disabled) { filter: brightness(1.25); }
#editor .ed-knobs { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 10px 0 6px; }
#editor .ed-knob { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
#editor .ed-knob > label { font-size: 12px; font-weight: 600; margin: 0; }
#editor .ed-knob > small { color: var(--muted); font-size: 11px; }
#editor .ed-knob select { font: inherit; font-size: 14px; height: 34px; padding: 0 8px; border: 1px solid var(--line); border-radius: 7px; background: var(--bg); color: var(--fg); width: 100%; }
#editor .ed-stepper { display: flex; align-items: center; height: 34px; border: 1px solid var(--line); border-radius: 7px; background: var(--bg); overflow: hidden; }
#editor .ed-stepper button { border: 0; border-radius: 0; width: 36px; height: 100%; padding: 0; font-size: 18px; background: transparent; }
#editor .ed-stepper button:hover { background: var(--card); }
#editor .ed-stepper input { flex: 1; min-width: 0; width: 40px; border: 0; background: transparent; color: var(--fg); font: inherit; font-size: 14px; text-align: right; padding: 0 4px 0 0; -moz-appearance: textfield; }
#editor .ed-stepper input::-webkit-inner-spin-button, #editor .ed-stepper input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
#editor .ed-stepper .u { flex: 1; color: var(--muted); font-size: 12px; }
#editor .ed-foot { align-items: center; margin-top: 8px !important; }
#editor .ed-foot #ed-hint { text-align: right; }
/* Table tab: a virtual list. Every row: lock, row, codes, 8-bit, R G B, ΔR ΔG ΔB, step. By level: level, %, row, R G B, Δ, step. */
#editor .vt-grp, #editor .vt-head, #editor .vt-row { display: grid; grid-template-columns: 18px 34px 66px 34px repeat(3, 50px) repeat(3, 46px) 44px; column-gap: 3px; align-items: center; font: 11.5px ui-monospace, Menlo, monospace; font-variant-numeric: tabular-nums; }
#editor .lv .vt-grp, #editor .lv .vt-head, #editor .lv .vt-row { grid-template-columns: 40px 46px 52px repeat(3, 50px) repeat(3, 46px) 48px; }
#editor .vt-grp { color: var(--muted); padding: 4px 6px 0 4px; font: 11px -apple-system, BlinkMacSystemFont, sans-serif; }
#editor .vt-grp span { text-align: center; border-bottom: 1px solid var(--line); margin: 0 2px; padding-bottom: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#editor .vt-grp span:empty { border: 0; }
#editor .vt-head { color: var(--muted); padding: 2px 6px 3px 4px; border-bottom: 1px solid var(--line); }
#editor .vt-head span, #editor .vt-row span { text-align: right; overflow: hidden; white-space: nowrap; }
#editor .vt-head span[title] { cursor: help; }
#editor .ed-tablewrap { overflow-x: auto; }
#editor .ed-tablewrap > div { min-width: 520px; }
#editor .vt { height: 400px; overflow-y: auto; position: relative; }
#editor .vt-spacer { position: relative; }
#editor .vt-row { position: absolute; left: 0; right: 0; height: 20px; padding: 0 4px; border-radius: 4px; cursor: pointer; }
#editor .vt-row:hover { background: var(--card); }
#editor .vt-row span.lk { text-align: center; color: #c77700; }
#editor.show-rows .vt-row:hover span.lk:empty::after { content: '🔒'; opacity: .3; }
#editor .vt-row.touch { background: color-mix(in srgb, var(--accent) 9%, transparent); }
#editor .vt-row.sel { background: color-mix(in srgb, var(--accent) 22%, transparent); box-shadow: inset 3px 0 0 var(--accent); }
#editor .vt-row.hr { color: var(--muted); }
#editor .vt-row .m { color: var(--muted); }
#editor .vt-row .v { cursor: text; border-radius: 3px; }
#editor .vt-row .v:hover { box-shadow: inset 0 0 0 1px var(--line); }
#editor .f1 { color: var(--muted); } #editor .f2 { color: #4a8fd8; } #editor .f3 { color: #a06cc8; }
#editor #ed-cellinput { position: absolute; height: 20px; box-sizing: border-box; padding: 0 3px; font: 11.5px ui-monospace, Menlo, monospace; text-align: right; z-index: 5; border-radius: 3px; }
#editor .ed-tbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 8px 0 4px; }
#editor .ed-flags { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin: 4px 0 2px; font-size: 12px; }
#editor .ed-flags button { padding: 1px 8px; font-size: 12px; border-radius: 999px; }
#editor .ed-flags button::before { content: '●'; margin-right: 4px; font-size: 10px; vertical-align: 1px; }
#editor .ed-flags button.f1::before { color: var(--muted); } #editor .ed-flags button.f2::before { color: #4a8fd8; } #editor .ed-flags button.f3::before { color: #a06cc8; }
#editor .ed-flags button.f1, #editor .ed-flags button.f2, #editor .ed-flags button.f3 { color: var(--fg); font-weight: 400; }
#editor .ed-flags button:disabled::before { color: var(--muted) !important; }
#editor .ed-tfoot { margin-top: 6px; line-height: 1.4; }
#editor .ed-list { max-height: 440px; overflow: auto; margin-top: 6px; }
#editor .hi { display: grid; grid-template-columns: 14px 1fr auto; gap: 6px; align-items: center; padding: 3px 6px; border-radius: 5px; cursor: pointer; font-size: 12px; }
#editor .hi:hover { background: var(--card); }
#editor .hi.cur { background: rgba(0,113,227,.15); font-weight: 600; }
#editor .hi.off { opacity: .5; }
#editor .hi .lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#editor .hi .meta { color: var(--muted); font-size: 11px; white-space: nowrap; font-weight: 400; }
#editor .hi .acts { display: none; gap: 2px; }
#editor .hi:hover .acts { display: inline-flex; }
#editor .hi .acts button { padding: 0 5px; font-size: 11px; }
#editor .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); display: inline-block; justify-self: center; }
#editor .dot.k-load { border-radius: 2px; background: #3b7dd8; }
#editor .dot.k-tv { background: #9b59b6; transform: rotate(45deg); border-radius: 1px; }
#editor .ub { font-size: 11px; padding: 0 5px; border-radius: 8px; }
#editor .ub.ok { background: rgba(26,127,55,.16); color: var(--ok); }
#editor .ub.warn { background: rgba(224,160,0,.2); color: #a06d00; }
#editor .ub.bad { background: rgba(196,41,28,.14); color: var(--bad); }
#editor .card { border: 1px solid var(--line); border-radius: 6px; padding: 6px 8px; margin: 6px 0; font-size: 12px; }
#editor .card .row { margin: 4px 0 0; gap: 4px; }
#editor .card .row button { padding: 1px 7px; font-size: 11.5px; }
#editor .ed-help { position: fixed; z-index: 100; right: 24px; bottom: 24px; width: 560px; max-width: calc(100vw - 48px); max-height: 80vh; overflow: auto; background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 12px 16px; box-shadow: 0 12px 40px rgba(0,0,0,.3); font-size: 12.5px; }
#editor .ed-help td { padding: 2px 12px 2px 0; vertical-align: top; }
#editor .ed-help ol { margin: 0 0 8px; padding-left: 20px; }
#editor .ed-help li { margin: 4px 0; line-height: 1.45; }
#editor #ed-find { width: 70px; }
#editor kbd { font: 11px ui-monospace, Menlo, monospace; border: 1px solid var(--line); border-bottom-width: 2px; border-radius: 4px; padding: 0 4px; background: var(--bg); }
#editor .ed-empty .row { margin: 10px 0; }
#editor #ed-panels { display: flex; }
#editor #ed-panels > button { flex: 1; padding: 7px 10px; font-weight: 600; }
#editor .ed-wbtop { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
#editor #ed-wblevel { font-size: 13px; height: 30px; }
#editor .ed-wbreach { font-size: 12px; line-height: 1.4; margin: 2px 0 6px; min-height: 34px; color: var(--muted); }
#editor .wbs { display: grid; grid-template-columns: 78px 32px minmax(80px, 1fr) 32px 62px; gap: 6px; align-items: center; padding: 3px 6px; border-radius: 8px; border: 1px solid transparent; --c: var(--fg); }
#editor .wbs.cR { --c: #e0443e; } #editor .wbs.cG { --c: #2fa84f; } #editor .wbs.cB { --c: #3b7dd8; }
#editor .wbs.on { border-color: var(--c); }
#editor .wbs .wbn { color: var(--c); font-weight: 600; font-size: 13px; cursor: default; }
#editor .wbs input[type=range] { width: 100%; margin: 0; height: 22px; -webkit-appearance: none; appearance: none; cursor: pointer;
  background: linear-gradient(var(--muted), var(--muted)) center / 2px 12px no-repeat, linear-gradient(var(--line), var(--line)) center / 100% 4px no-repeat; }
#editor .wbs input[type=range]::-webkit-slider-runnable-track { height: 22px; background: none; }
#editor .wbs input[type=range]::-moz-range-track { height: 22px; background: none; }
#editor .wbs input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 16px; height: 16px; margin-top: 3px; border-radius: 50%; border: 2px solid var(--bg); background: var(--c); box-sizing: border-box; }
#editor .wbs input[type=range]::-moz-range-thumb { width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--bg); background: var(--c); box-sizing: border-box; }
#editor .wbs input[type=range]:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-radius: 4px; }
#editor .wbs button { height: 28px; padding: 0; font-size: 18px; line-height: 1; }
#editor .wbs input[type=text] { text-align: right; font-size: 13px; width: 100%; box-sizing: border-box; font-variant-numeric: tabular-nums; color: var(--fg); }
#editor .wbs.zero input[type=text] { color: var(--muted); }
#editor .ed-wbg { font-size: 12px; font-weight: 600; color: var(--muted); margin: 8px 0 2px 6px; }
#editor .ed-wbvals { font-size: 12px; margin: 6px 0 2px 6px; font-variant-numeric: tabular-nums; }
#editor .ed-wbline { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 9px 0 0; font-size: 12px; }
#editor .ed-wbline > button.on { background: var(--accent); border-color: var(--accent); color: #fff; }
#editor .ed-wbpush { font-size: 12px; line-height: 1.45; margin: 9px 0 0; padding: 6px 9px; border-radius: 6px; border-left: 3px solid var(--accent); background: color-mix(in srgb, var(--accent) 9%, transparent); }
#editor .ed-wbwarn { font-size: 12px; line-height: 1.45; margin: 9px 0 0; padding: 6px 9px; border-radius: 6px; border-left: 3px solid var(--try); background: color-mix(in srgb, var(--try) 9%, transparent); }
#editor .ed-wbfoot { font-size: 12px; color: var(--muted); line-height: 1.45; margin: 6px 0 0; }
#editor .ed-wbfoot:empty { display: none; }
#editor .ed-wbline input.lv { width: 84px; font-size: 13px; height: 30px; box-sizing: border-box; }
#editor .ed-wbnote { font-size: 12px; line-height: 1.45; margin: 6px 0; padding: 6px 9px; border-radius: 6px; border-left: 3px solid var(--accent); background: color-mix(in srgb, var(--accent) 8%, transparent); }
#editor #ed-wbtabs .dot1 { color: var(--accent); font-weight: 700; }
#editor #ed-wbtabs button.on .dot1 { color: inherit; }
#editor #ed-undernote { margin-bottom: 6px; color: var(--accent); }
/* ⚙ Chart → Advanced: hidden until turned on (renderAdv puts show-rows / show-ranges / show-lg on #editor). */
#editor:not(.show-rows) .adv-rows, #editor:not(.show-ranges) .adv-ranges, #editor:not(.show-lg) .adv-lg { display: none !important; }
#editor .ed-panel h3.ed-wbhead { display: flex; align-items: center; gap: 6px; margin: 0; }
#editor .ed-wbnum { display: inline-flex; align-items: center; gap: 2px; }
#editor .ed-wbnum button { width: 30px; height: 36px; padding: 0 0 3px; font-size: 24px; line-height: 1; border-color: transparent; background: none; }
#editor .ed-wbnum button:hover:not(:disabled) { background: var(--card); border-color: var(--line); }
#editor .ed-wbnum input { font: inherit; letter-spacing: inherit; width: 2.5ch; text-align: center; padding: 0 6px; height: 36px; box-sizing: content-box; border: 1px solid var(--line); border-radius: 7px; background: var(--bg); color: var(--fg); }
#editor .ed-wbnum input:hover { border-color: var(--muted); }
#editor .ed-wbnum input:focus { border-color: var(--accent); outline: none; }
#editor #ed-wbptname { padding: 0 4px; }
#editor #ed-chart.handle { cursor: ew-resize; }
#editor .legend label { margin: 0 2px 0 0; gap: 3px; font-size: 12px; font-weight: 600; }
`;

const wbSlider = (part, k) => `<div class="wbs c${k < 3 ? CH[k] : 'W'}" data-part="${part}" data-k="${k}">
  <span class="wbn" title="Double-click to set it to 0">${WB_NAMES[k]}</span><button data-d="-1" aria-label="${WB_NAMES[k]} down" title="Down one step (⇧ ×10)">−</button>
  <input type="range" min="${-W.MAX}" max="${W.MAX}" step="1" value="0" aria-label="${WB_NAMES[k]} ${['high', 'low'].includes(part) ? part : ''}">
  <button data-d="1" aria-label="${WB_NAMES[k]} up" title="Up one step (⇧ ×10)">+</button><input type="text" value="0" aria-label="${WB_NAMES[k]} clicks" title="Clicks, −50 to 50. Type a number and press Enter">
</div>`;
function build() {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  host.innerHTML = `
<div class="ed-bar" id="ed-tvbar">
  <span class="ed-grp" id="ed-filegrp">
    <details class="menu" id="ed-filemenu"><summary id="ed-saved" title="Open, export, or manage your autosaved session"><span class="fi">${ICON.file}</span>File <span class="ss" id="ed-sessstat"></span>▾</summary><div class="menu-body">
      <div class="ed-fmtop">
        <button id="ed-new" title="Clear this browser's session and start empty (asks first; export to keep it)">＋ New session…</button>
        <button id="ed-si" title="Open a session .json exported earlier. It replaces the current session (asks first)">Import session…</button>
      </div>
      <div class="hd">Open a LUT</div>
      <div class="sub" id="ed-loadbody"></div>
      <div class="hd ed-has">Export</div>
      <button id="ed-xcube" class="ed-has">Current state as .cube</button>
      <button id="ed-xjson" class="ed-has">Current state as .json (exact words)</button>
      <button id="ed-sx" class="ed-has">Whole session as .json</button>
      <div class="ed-fmfoot">
        <p id="ed-src" class="small" hidden></p>
        <span id="ed-sessinfo" class="small"></span>
        <button id="ed-compact" class="small ed-has" title="Drop states nothing points at. Keeps the current state, save states, uploads, backups and the steps that led to them">Compact</button>
      </div>
    </div></details>
    <span class="sep ed-has"></span>
    <button id="ed-undo" class="ed-has" title="Undo (⌘Z / Ctrl+Z)">↶</button>
    <button id="ed-redo" class="ed-has" title="Redo (⇧⌘Z / Ctrl+Y)">↷</button>
  </span>
  <span class="ed-grp ed-tvgrp" id="ed-tvgrp">
    <span id="ed-sync" class="ed-sync ed-has" hidden></span>
    <button id="ed-read" class="ed-has" title="Read the TV's 1D LUT for the picture mode on screen">Read 1D LUT</button>
    <button id="ed-upload" class="ed-has" title="Back up the TV's LUT, then upload the current state once (U)">Upload</button>
    <button id="ed-live" class="ed-has" title="Enter calibration mode once (one TV banner) and write every change as you make it, until you stop it">● Continuous upload</button>
    <details class="menu ed-has" id="ed-tvmenu"><summary title="Save state, A/B flip, backups, CAL_END">More ▾</summary><div class="menu-body right">
      <div class="hd">TV</div>
      <button id="ed-flip" title="Upload the compare state and the current state in turn, to judge them on the TV">A/B flip</button>
      <button id="ed-dlbackup">Download last backup (.json)</button>
      <button id="ed-calend" title="Only needed if an upload was interrupted and the TV stayed in calibration mode">Send CAL_END</button>
      <label class="small line" title="Continuous upload ends calibration mode (CAL_END) after this long with no edits, keys or clicks in the page">Stop continuous after <select id="ed-calidle"></select> idle</label>
      <div class="hd">History</div>
      <button id="ed-snap" title="Save state: give the current state a name so it's easy to come back to, compare against or upload later (⌘S / Ctrl+S)">★ Save state (⌘S)</button>
    </div></details>
    <button id="ed-helpbtn" title="How to use the editor, and keyboard shortcuts (?)">?</button>
  </span>
</div>
<div id="ed-empty" class="ed-empty">
  <p><b>Start from your TV's table</b>, a file or a backup.</p>
  <div class="row" id="ed-start"></div>
  <p class="muted small" id="ed-startnote"></p>
</div>
<div id="ed-main" hidden>
  <div id="ed-calbar" class="ed-msg" hidden><span id="ed-calstate"></span> <button id="ed-calkeep" class="small" hidden>Keep going</button></div>
  <div id="ed-resume" class="ed-resume" hidden><span id="ed-resumetext"></span> <button id="ed-resumenew" class="small">New session…</button><button id="ed-resumeok" class="small" title="Hide this">Keep going</button></div>
  <div id="ed-msg" class="ed-msg"></div>
  <div id="ed-beforebar" class="ed-beforebar" hidden><b>Before</b> <span id="ed-beforetext"></span> <button id="ed-beforeback" class="small">Back to After (X)</button></div>
  <div id="ed-cmpview" hidden>
    <canvas id="ed-cmpcv"></canvas>
    <div id="ed-cmpbar">
      <div id="ed-cmplabels"></div>
      <div id="ed-cmprow">
        <span class="grp"><button id="ed-cmpclose" title="Back to the editor (Esc)">✕</button></span>
        <span class="grp"><button id="ed-cmpprev" title="Previous level (←)">‹</button><span id="ed-cmplv"></span><button id="ed-cmpnext" title="Next level (→)">›</button></span>
        <span class="grp seg" id="ed-cmpk"><button data-k="3">Lum</button><button data-k="0">R</button><button data-k="1">G</button><button data-k="2">B</button></span>
        <span class="grp"><button id="ed-cmpdown" title="Down one step (↓). Hold to repeat">−</button><span id="ed-cmpval"></span><button id="ed-cmpup" title="Up one step (↑). Hold to repeat">+</button></span>
        <span class="grp"><button id="ed-cmplive"></button></span>
        <span class="grp">TV <span class="seg" id="ed-cmppat"><button data-pat="off">Off</button><button data-pat="ladder">Bars</button></span></span>
      </div>
      <div id="ed-cmpmsg"></div>
    </div>
  </div>
  <div class="ed-work">
    <div class="ed-left">
      <div id="ed-prslot"></div>
      <div id="ed-prnote" class="ed-prnote small" hidden></div>
      <div id="ed-patslot" hidden></div>
      <div class="ed-charthead">
        <span class="seg tools adv-rows" id="ed-tools"></span>
        <div id="ed-toolhint" class="ed-toolhint"></div>
        <span class="seg ed-ba" id="ed-ba" title="Before: the table as it was before any of your edits (where they began: the first TV read). After: with your edits. Not a history step. X switches"><button data-ba="1">Before</button><button data-ba="0">After</button></span>
        <details class="menu" id="ed-chartmenu"><summary title="Chart settings: what it shows, units, input signal, and the advanced tools">${ICON.gear}Chart ▾</summary><div class="menu-body right rich wide"><div class="col">
          <div class="hd">The chart shows (M)</div>
          <div class="opts" id="ed-modes"></div>
          <div class="hd">Dashed lines: compare with</div>
          <div class="line"><select id="ed-cmp"></select></div>
          <p class="d">Restore, Undo my edits here and A/B flip go back to it; Table → compare counts from it.</p>
          </div><div class="col">
          <div class="hd">Numbers in</div>
          <div class="line"><span class="seg" id="ed-units"></span></div>
          <p class="d">Used everywhere: chart, panel, table, typing. LG words (0–32767) are what the TV stores, exactly; one 10-bit code is 32 words.</p>
          <div class="hd">Curves</div>
          <div class="line legend" id="ed-legend"></div>
          <div class="hd">Strip under the chart</div>
          <div class="line"><span class="seg" id="ed-bits"><button data-bits="8" class="small">8-bit levels</button><button data-bits="10" class="small">10-bit codes</button></span></div>
          <p class="d">8-bit is what most test patterns and video use; 10-bit is every code the TV can receive.</p>
          <div class="hd">Pattern strip</div>
          <div class="line small">Brighten <select id="ed-patboost">${[1, 4, 16, 64].map(b => `<option value="${b}">${b === 1 ? 'off (1×)' : `${b}×`}</option>`).join('')}</select></div>
          <p class="d">The bars under the pattern controls (and the Practice TV's screen), as your table drives them. Brighten (light × this) if near-black steps don't show on this screen; the TV is unchanged.</p>
          <div class="hd">Input signal</div>
          <div class="line"><select id="ed-map"></select></div>
          <div class="line small" id="ed-custom" hidden>black code <input id="ed-cblack" type="number" min="0" max="1022"> white code <input id="ed-cwhite" type="number" min="1" max="1023"> → row <input id="ed-crow" type="number" min="1" max="1023"></div>
          <p class="d" id="ed-mapinfo"></p>
          <div class="hd">Advanced</div>
          <p class="d">All off to start with: most people only need 220-point, one level at a time.</p>
          <label class="line small"><input type="checkbox" id="ed-advranges"> Level ranges and Spread</label>
          <p class="d">Move several levels at once (drag across the chart, ⇧-click, or type 40-60), and let the ones next to them follow with Spread.</p>
          <label class="line small"><input type="checkbox" id="ed-advlg"> LG's menu: 2-point and 22-point</label>
          <p class="d">The TV's own white balance controls with finer steps, and LG's own table for a Gamma and Colour Temperature.</p>
          <label class="line small">When a level reaches the next one <select id="ed-wbpushpref"><option value="again">Stop, then push on the next step</option><option value="always">Push right away</option><option value="stop">Always stop</option></select></label>
          <p class="d">220-point and 877-point. Push: the levels on that side follow, fading out, as few as needed. Stop: they never move (pick a range or use Spread).</p>
          <label class="line small"><input type="checkbox" id="ed-rowsadv"> Row editing</label>
          <p class="d">Raise / lower, Draw and Restore on the chart, the Rows panel, and more zoom controls: edits the table row by row instead of through white balance. For experts.</p>
        </div></div></details>
      </div>
      <div class="ed-chartwrap" id="ed-chartwrap">
        <canvas id="ed-chart"></canvas>
        <canvas id="ed-strip"></canvas>
        <canvas id="ed-nav" title=""></canvas>
        <div id="ed-tip" class="tip" hidden></div>
      </div>
      <div class="ed-views">
        <span class="small muted" title="Show the first 8-bit levels from black: the near-black steps most test pattern bars use. Follows the input signal set in ⚙ Chart">Near black</span>
        <span class="seg" id="ed-nbbtns"></span>
        <span id="ed-nbinfo" class="muted small adv-rows"></span>
        <span class="seg" id="ed-zoomseg">
          <button id="ed-panl" class="small ic" title="Scroll left by half a screen">◀</button>
          <button id="ed-zoomout" class="small ic" title="Zoom out (−)">−</button>
          <button id="ed-zoomlvl" class="small zoomlvl" title="Zoom level. Click to show all rows (0)">1×</button>
          <button id="ed-zoomin" class="small ic" title="Zoom in (=)">+</button>
          <button id="ed-panr" class="small ic" title="Scroll right by half a screen">▶</button>
        </span>
        <button id="ed-all" class="small" title="Show all 1024 rows (0, or double-click the overview)">⤢ Fit all</button>
        <button id="ed-fit" class="small adv-rows" title="Zoom to the selection (F, or double-click the chart). Pinch or ⌘/⌥ + wheel zooms, ⇧ + wheel or Space-drag pans">Fit selection</button>
        <span class="small muted adv-rows">Jump to</span><span class="seg adv-rows" id="ed-viewbtns"></span>
        <span id="ed-viewinfo" class="muted small adv-rows"></span>
        <span class="grow"></span>
        <label class="small adv-rows" title="Type an input level and press Enter to pick it">Go to <input id="ed-find" type="number" min="0" max="1023" placeholder="level"></label>
        <span id="ed-findinfo" class="muted small adv-rows"></span>
        <button id="ed-inputbtn" class="small" title="What your source sends decides which row each level reads. Click to change it"></button>
      </div>
      <div class="ed-tl"><canvas id="ed-timeline"></canvas><div id="ed-tltip" class="tip" hidden></div></div>
    </div>
    <div class="ed-right">
    <span class="seg" id="ed-panels"><button data-panel="rows" title="Edit single rows of the table">Rows</button><button data-panel="wb" title="LG's white balance menu with finer steps, on top of the table">White balance<span id="ed-wbon"></span></button></span>
    <div class="ed-panel" id="ed-wb" hidden>
      <div class="ed-titlerow"><h3 class="ed-seltitle ed-wbhead"><span id="ed-wbtitle"></span><span class="ed-wbnum" id="ed-wbmove"><button data-wbmove="-1">‹</button><input id="ed-wbfinelv" type="text" inputmode="numeric" autocomplete="off" spellcheck="false"><span id="ed-wbptname"></span><button data-wbmove="1">›</button></span></h3>
        <span class="seg" id="ed-wbtabs"><button data-wbtab="220" class="small">220-point<span class="dot1"></span></button><button data-wbtab="877" class="small">877-point<span class="dot1"></span></button><button data-wbtab="22" class="small">22-point<span class="dot1"></span></button><button data-wbtab="2" class="small">2-point<span class="dot1"></span></button></span><button class="q" data-q="q-wb" title="How does this work?">?</button></div>
      <div class="qbox" id="q-wb" hidden><p>Like the TV's white balance menu, with a point for every level: <b>220-point</b> has one per 8-bit level
        (16–235), <b>877-point</b> one per 10-bit code. Pick a level by clicking a bar (on the TV pattern strip, the Practice
        screen or under the chart) or with ‹ ›. <b>Luminance</b> makes it brighter or darker; <b>Red</b>, <b>Green</b>,
        <b>Blue</b> change its tint. A level never moves the ones next to it.</p>
        <p>Set the TV's Contrast and Black Level first: changing them later shifts every point. Keys: ← → level, ↑ ↓ value, R G B W pick the slider.</p></div>
      <div id="ed-wbreach" class="ed-wbreach"></div>
      <div class="ed-wbnote" id="ed-wbinputnote" hidden><span></span> <button class="small" id="ed-wbtovideo">Switch to video range</button></div>
      <div class="ed-wbline adv-ranges" id="ed-wbfine" hidden><span id="ed-wbspreadbox">Spread <span class="seg" id="ed-wbspread"></span></span></div>
      <div id="ed-wbgrid" hidden>${WB_ORDER.map(k => wbSlider('fine', k)).join('')}</div>
      <div id="ed-wb22">${WB_ORDER.map(k => wbSlider('point', k)).join('')}</div>
      <div class="ed-wbnote" id="ed-wbblack" hidden><span></span> <button class="small" id="ed-wbunlock"></button></div>
      <div id="ed-wb2" hidden><div class="ed-wbg">High: bright end</div>${[0, 1, 2].map(k => wbSlider('high', k)).join('')}<div class="ed-wbg">Low: lower middle</div>${[0, 1, 2].map(k => wbSlider('low', k)).join('')}</div>
      <div id="ed-wbvals" class="ed-wbvals adv-rows"></div>
      <div class="ed-wbline" id="ed-wbshapes">Shape <span class="seg" id="ed-wbshape"><button data-wbshape="lg" class="small" title="As the TV does it: straight lines between the points, and clicks that get smaller past 30">LG</button><button data-wbshape="smooth" class="small" title="A rounded curve through the points that never goes past one, with even clicks">Smooth</button></span></div>
      <div class="ed-wbline" id="ed-wbpts">Point <select id="ed-wblevel" aria-label="Point"></select> at row <input id="ed-wbrow" type="number" step="1" title="Type a row to move this point, or drag its handle along the bottom of the chart">
        <button id="ed-wbadd" class="small" title="Add a point halfway to the next one, on the curve as it is">+ Add point</button><button id="ed-wbremove" class="small" title="Remove this point: its neighbours join up">Remove</button>
        <details class="menu" id="ed-wbplacemenu"><summary class="small">Points ▾</summary><div class="menu-body right rich">
          <button id="ed-wblg"><b>Put back LG's 22 points</b><span class="d">At the rows the TV uses, row = 942 × level. Added points go; the other values stay.</span></button>
          <button id="ed-wbinput"><b>Line up with the input signal</b><span class="d">Each level moves to the row that level of your source reads. Use it if Contrast isn't 85: LG's rows were only measured there.</span></button>
        </div></details></div>
      <div id="ed-wbpush" class="ed-wbpush" hidden></div>
      <div id="ed-wbwarn" class="ed-wbwarn" hidden><span id="ed-wbwarntext"></span> <button id="ed-wbinstead" class="small" title="Takes the same amount off all three, so the colour change stays and nothing is cut off">Lower the other two instead</button></div>
      <div class="ed-wbline ed-wbstepline">Step <span class="seg" id="ed-wbstep">${WB_STEPS.map(s => `<button data-wbstep="${s.id}" class="small" title="${esc(s.title)}. 220-point, 877-point and points up to 10 % keep their own step, finer to start with (, and .)">${s.label}</button>`).join('')}</span>
        <span class="grow"></span><details class="menu" id="ed-wbresetmenu"><summary title="Sliders back to 0. Only white balance: the table underneath stays">Reset ▾</summary><div class="menu-body right rich">
          <button id="ed-wbreset"></button><button id="ed-wbresetfine" hidden></button>
          <button id="ed-wbresetall"><b>Reset all white balance</b><span class="d">Every slider in every tab back to 0, and LG's 22 points back on their own rows. The table underneath stays.</span></button>
          <button id="ed-wbbypass"></button>
          <button id="ed-wbapply"><b>Apply to table</b><span class="d">The table takes on what the sliders do, and they go back to 0. Nothing changes on screen.</span></button>
          <p class="d">Undo (⌘Z) brings back anything done here.</p></div></details></div>
      <div class="ed-wbline"><button id="ed-cmpopen" class="small" title="Fills this screen with what the TV's bars should look like, with the controls at the bottom: hold the phone next to the TV and match by eye. Match the phone's brightness to the TV on a full field first">◐ Reference bars on this screen</button></div>
      <div class="ed-wbfoot"><span id="ed-wbbase"></span> <span id="ed-wbmatch" class="adv-lg"></span></div>
      <div class="ed-wbline adv-lg"><details class="menu" id="ed-wbbasemenu"><summary class="small" title="Start from the table the TV makes for a Gamma and Colour Temperature">Start from LG's own table ▾</summary><div class="menu-body rich">
          <p class="d">An uploaded 1D LUT greys out the TV's Gamma and White Balance. This makes the table those settings would give.</p>
          <div class="line">Gamma <select id="ed-wbgamma">${Object.entries(GAMMAS).map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></div>
          <div class="line">Colour Temperature <input id="ed-wbtemp" type="range" min="-50" max="50" step="1" value="-50" aria-label="Colour Temperature"> <b id="ed-wbtempname"></b></div>
          <button id="ed-wbload"><b>Load it…</b><span class="d">Asks first. The table you have now stays in the history.</span></button>
        </div></details></div>
    </div>
    <div class="ed-panel" id="ed-insp">
      <div id="ed-undernote" class="small" hidden></div>
      <div class="ed-titlerow"><h3 id="ed-seltitle" class="ed-seltitle">No rows selected</h3>
        <span class="ed-movebtns" id="ed-movebtns"><button data-move="-1" title="Previous row (←). ⇧ extends the selection, ⌥ steps by level">‹</button><button data-move="1" title="Next row (→). ⇧ extends the selection, ⌥ steps by level">›</button></span></div>
      <div id="ed-selreads" class="small muted"></div>
      <table class="ed-vals">
        <thead><tr><th></th><th class="cR">R</th><th class="cG">G</th><th class="cB">B</th></tr></thead>
        <tbody>
          <tr><th id="ed-vlabel">value</th><td><input id="ed-v0" type="text"></td><td><input id="ed-v1" type="text"></td><td><input id="ed-v2" type="text"></td></tr>
          <tr><th>Δ identity</th><td id="ed-di0"></td><td id="ed-di1"></td><td id="ed-di2"></td></tr>
          <tr><th id="ed-dclabel">Δ compare</th><td id="ed-dc0"></td><td id="ed-dc1"></td><td id="ed-dc2"></td></tr>
          <tr><th id="ed-stlabel">step in</th><td id="ed-st0"></td><td id="ed-st1"></td><td id="ed-st2"></td></tr>
        </tbody>
      </table>
      <div class="ed-pad" id="ed-pad">
        ${[['w', 'White', 'all three channels'], [0, 'Red', 'red only'], [1, 'Green', 'green only'], [2, 'Blue', 'blue only']].map(([c, name, what]) => `<div class="ed-col c${c === 'w' ? 'W' : CH[c]}" data-col="${c}">
          <span class="ed-colh">${name}</span>
          <button data-ch="${c}" data-dir="1" title="Brighter: ${what} up one step (⇧-click ×10)">+</button>
          <button data-ch="${c}" data-dir="-1" title="Darker: ${what} down one step (⇧-click ×10)">−</button>
        </div>`).join('')}
      </div>
      <div class="ed-knobs">
        <div class="ed-knob" title="How far one press moves (⇧ ×10; , and . change it). 1 code = 32 words. Shadow fixes are usually hundreds of words: 1 code with ⇧ gets there in a few presses">
          <label for="ed-step">Step</label><select id="ed-step"></select><small>how far one press moves</small>
        </div>
        <div class="ed-knob" title="The change fades out over this many rows each side, so a nudge makes a smooth bump instead of a ledge ([ and ])">
          <label for="ed-feather">Feather</label>
          <span class="ed-stepper"><button id="ed-fm" aria-label="Less feather">−</button><input id="ed-feather" type="number" min="0" max="64" step="1"><span class="u">rows</span><button id="ed-fp" aria-label="More feather">+</button></span>
          <small>fades the change into the rows around it</small>
        </div>
      </div>
      <div class="row ed-foot">
        <details class="menu" id="ed-shapemenu"><summary class="small" title="Straighten, ramp from black, undo edits on the selected rows">Shape ▾</summary><div class="menu-body rich">
          <button id="ed-line"><b>Straighten the selection</b><span class="d">The first and last selected rows stay put; every row between them goes onto a straight line. Irons out bumps and wiggles. Select at least 3 rows.</span></button>
          <button id="ed-black"><b>Straight ramp up from black</b><span class="d">Rows 0 up to the last selected row become a clean straight ramp from black to that row, keeping its colour balance (R:G:B). A fresh start for the shadows.</span></button>
          <button id="ed-revert"><b>Undo my edits here</b><span class="d" id="ed-revert-d">The selected rows go back to the compare state, fading out over the feather. Other rows are not touched.</span></button>
          <div class="d foot">Straighten and Ramp change the ● channels only. Everything can be undone with ⌘Z.</div>
        </div></details>
        <button id="ed-lock" class="small" title="Locked rows never move (L)">Lock</button>
        <span class="grow"></span>
        <span id="ed-hint" class="muted small"></span>
      </div>
    </div>
    <div class="ed-panel ed-side">
      <span class="seg" id="ed-tabs"><button data-tab="rows" class="small">Table</button><button data-tab="history" class="small">History</button><button data-tab="states" class="small">Save states</button><button data-tab="uploads" class="small">Uploads</button></span>
      <div id="ed-pane-rows">
      <div class="ed-tbar">
        <span class="seg" id="ed-tview"><button data-tview="rows" class="small" title="All 1024 rows of the TV's table, exactly as they upload. Double-click a value to type it">Every row</button><button data-tview="levels" class="small" title="One line per input level: the steps a test pattern shows. Click one to pick it, as in the strip under the chart">By level</button></span>
        <span class="grow"></span>
        <span class="small muted">Change from</span>
        <span class="seg" id="ed-tdelta"><button data-tdelta="id" class="small" title="Identity: a table that changes nothing (a straight line). A TV's own table already differs from it a little">identity</button><button data-tdelta="cmp" class="small" title="The compare state (Compare with, above the chart): exactly what you changed from it">compare</button></span>
      </div>
      <div class="ed-flags" id="ed-flagsum"></div>
      <div class="ed-tablewrap"><div id="ed-tgrid">
        <div class="vt-grp" id="ed-tgrp"></div>
        <div class="vt-head" id="ed-thead"></div>
        <div class="vt" id="ed-table"><div class="vt-spacer" id="ed-tspacer"><div id="ed-trows"></div><input id="ed-cellinput" type="text" hidden></div></div>
      </div></div>
      <div class="ed-tfoot small muted" id="ed-tfoot"></div>
      </div>
      <div id="ed-pane-history" hidden><div id="ed-hlist" class="ed-list"></div></div>
      <div id="ed-pane-states" hidden>
        <div class="row"><input id="ed-snapname" type="text" placeholder="Name for the current state" style="flex:1"><button id="ed-snap2" class="small">★ Save state</button></div>
        <div id="ed-slist" class="ed-list"></div>
      </div>
      <div id="ed-pane-uploads" hidden>
        <div id="ed-ulist" class="ed-list"></div>
      </div>
    </div>
    </div>
  </div>
</div>
<div id="ed-helpbox" class="ed-help" hidden></div>
<input type="file" id="ed-file" accept=".cube,.json" hidden>
<input type="file" id="ed-sessionfile" accept=".json" hidden>`;

  $('ed-tools').innerHTML = TOOLS.map(t => `<button data-tool="${t.id}" title="${esc(t.title)}">${ICON[t.id]}${t.label}</button>`).join('');
  $('ed-modes').innerHTML = MODES.map(m => `<button data-mode="${m.id}"><b>${m.name}</b><span class="d">${esc(m.desc)}</span></button>`).join('');
  $('ed-nbbtns').innerHTML = NEAR_BLACK.map(n => `<button data-nb="${n}" class="small"></button>`).join('');
  $('ed-viewbtns').innerHTML = VIEWS.map((v, i) => v.label === 'All' ? '' : `<button data-view="${i}" class="small" title="Rows ${Math.max(0, Math.ceil(v.x0))}–${Math.floor(v.x1)} (${v.key})">${v.label}</button>`).join('');
  $('ed-units').innerHTML = Object.entries(UNITS).map(([k, u]) => `<button data-units="${k}" class="small">${k === 'words' ? 'LG words' : k === 'code' ? '10-bit codes' : '% of full'}</button>`).join('');
  $('ed-map').innerHTML = Object.entries(MAPS).map(([k, m]) => `<option value="${k}">${m.label}</option>`).join('');
  $('ed-step').innerHTML = `<optgroup label="LG words (1/32767)">${STEPS.filter(s => s.mode === 'words').map(s => `<option value="${s.id}">${s.label}</option>`).join('')}</optgroup>`
    + `<optgroup label="Percent of the row's value">${STEPS.filter(s => s.mode === 'percent').map(s => `<option value="${s.id}">${s.label}</option>`).join('')}</optgroup>`;
  $('ed-legend').innerHTML = CH.map((c, i) => `<label style="color:${CH_COL[i]}"><input type="checkbox" data-show="${i}">${['Red', 'Green', 'Blue'][i]}</label>`).join('');
  $('ed-helpbox').innerHTML = `<div class="row" style="margin:0 0 6px"><b>Getting started</b><span class="grow"></span><button id="ed-helpclose" class="small">Close</button></div>
<ol>
<li><b>See changes as you make them.</b> Press <b>● Continuous upload</b>: every edit is written to the TV straight away. Or edit first and press <b>Upload</b> when you're done.</li>
<li><b>Show a test pattern</b> on the TV, such as near-black steps: <b>TV test pattern (iTPG)</b> above the chart draws one with no pattern source. (The Practice TV shows its screen there.)</li>
<li><b>Pick a level that looks wrong on the TV:</b> click it in the strip under the chart or on the chart, or step with <b>‹ ›</b> on either side of the level number (← →). Go by the screen, not the numbers: a good table often has uneven steps, because it evens out the panel.</li>
<li><b>Fix it</b> with the sliders on the right. <b>Luminance</b> makes the level brighter or darker; <b>Red</b>, <b>Green</b> and <b>Blue</b> change its tint. <b>Step</b> is how far one press goes. A level never moves the ones next to it. <b>877-point</b> works the same, with one point for every 10-bit code.</li>
<li><b>Before / After</b> (X, above the chart): Before is the table as it was before any of your edits, where they began (the first TV read). It is a view, not a step: editing anything goes back to After. With continuous upload on, the TV shows it too. <b>Reset ▾</b> puts sliders back to 0. White balance sits on top of the table, so the table under it never changes; <b>Apply to table</b> (in Reset ▾) makes it part of the table.</li>
<li><b>Keep what you like.</b> <b>★ Save state</b> names a version. <b>Undo</b> goes back step by step, and nothing is ever lost: History and the timeline under the chart keep every step.</li>
<li><b>Finish.</b> Stop continuous upload. Every upload backs up what the TV had first: <b>File ▾</b> and the <b>Uploads</b> tab take you back to it.</li>
</ol>
<p class="muted">Your work saves itself in this browser: <b>File ▾</b> has export, import and start over; hover it to see when it last saved. <b>⚙ Chart</b> changes what the chart shows and the input signal; its <b>Advanced</b> part turns on level ranges and Spread, LG's 2-point and 22-point menus, and row-by-row editing.</p>
<div class="row" style="margin:12px 0 6px"><b>Keyboard</b></div>
<table>
<tr><td><kbd>←</kbd> <kbd>→</kbd></td><td>Previous / next level</td></tr>
<tr><td><kbd>R</kbd> <kbd>G</kbd> <kbd>B</kbd> <kbd>W</kbd></td><td>Pick a slider (W: Luminance)</td></tr>
<tr><td><kbd>↑</kbd> <kbd>↓</kbd></td><td>Move it by the step (<kbd>⇧</kbd> ×10)</td></tr>
<tr><td><kbd>,</kbd> <kbd>.</kbd></td><td>Smaller / larger step</td></tr>
<tr><td><kbd>X</kbd></td><td>Before / After: the table before any of your edits, and back</td></tr>
<tr><td><kbd>⌘Z</kbd> <kbd>⇧⌘Z</kbd></td><td>Undo / redo (Ctrl+Z / Ctrl+Y). Nothing is lost: undo then edit starts a branch, still on the timeline</td></tr>
<tr><td><kbd>⌘S</kbd></td><td>Save state (name the current state)</td></tr>
<tr><td><kbd>M</kbd></td><td>What the chart shows: change from identity → value → step → change from compare → white balance change</td></tr>
<tr><td><kbd>1</kbd>…<kbd>5</kbd> <kbd>F</kbd> <kbd>0</kbd> <kbd>=</kbd> <kbd>−</kbd></td><td>Zoom: black, shadows, low, all, top · fit the pick · fit all · in / out</td></tr>
<tr><td><kbd>U</kbd></td><td>Back up, then upload (asks first)</td></tr>
<tr><td><kbd>Esc</kbd></td><td>Close this</td></tr>
<tr><td>Advanced</td><td>Level ranges: <kbd>⇧</kbd> <kbd>←</kbd> <kbd>→</kbd> picks a range, <kbd>[</kbd> <kbd>]</kbd> spread. Row editing, with the Rows panel open: <kbd>↑</kbd> <kbd>↓</kbd> raise / lower the selected rows, <kbd>←</kbd> <kbd>→</kbd> move the selection (<kbd>⇧</kbd> extends, <kbd>⌥</kbd> by level), <kbd>W</kbd> <kbd>R</kbd> <kbd>G</kbd> <kbd>B</kbd> channels, <kbd>[</kbd> <kbd>]</kbd> feather, <kbd>V</kbd> <kbd>D</kbd> <kbd>P</kbd> <kbd>E</kbd> tools, <kbd>L</kbd> lock, <kbd>Home</kbd> <kbd>End</kbd> first / last row</td></tr>
</table>
<p class="muted">Mouse: click the chart or a level in the strip to pick it, or drag along the chart to move through the levels. Double-click a value in Table → Every row to type it. Space-drag or ⇧-wheel pans, pinch or ⌘/⌥-wheel zooms. The <b>All rows</b> overview under the strip is the whole table: drag its window to scroll, drag the window's edges to zoom, drag anywhere else on it to draw a new window, double-click it to fit all.</p>`;
}

// ---------------------------------------------------------------- messages

function note(text, cls = '') {
  const el = $('ed-msg');
  if (!el) return;
  el.textContent = text;
  el.className = 'ed-msg' + (cls ? ' ' + cls : '');
}

// In-page dialogs (app.html's ask: themed, unlike confirm / prompt). The first line of `text` is the title.
function askText(text, opts = {}) {
  const [title, ...rest] = String(text).split('\n');
  return App.ask({ title, text: rest.join('\n'), ...opts });
}

// ---------------------------------------------------------------- mapping + prefs

function mapParams() { return S.prefs.mapping === 'custom' ? S.prefs.custom : (MAPS[S.prefs.mapping] || MAPS.video); }
function rebuildMap() {
  try { S.map = E.rowMapping(mapParams()); }
  catch (e) { note(`Mapping not usable (${e.message}); back to video range.`, 'bad'); S.prefs.mapping = 'video'; S.map = E.rowMapping(MAPS.video); }
  S.ver++;
}
// Another input signal: a picked level stays picked, at the row it reads now.
function mapChanged() {
  rebuildMap();
  const c = S.sel && S.sel.code;
  if (c) pickLevel(c.level, c.bits);
  renderGuideFind(); savePrefsSoon(); renderSoon();
}
function sanitizePrefs(p) {
  const d = clone(DEFAULT_PREFS);
  if (!MODES.some(m => m.id === p.mode)) p.mode = d.mode;
  if (!UNITS[p.units]) p.units = d.units;
  if (!STEPS.some(s => s.id === p.step)) p.step = d.step;
  p.feather = Math.max(0, Math.min(64, Math.round(Number(p.feather) || 0)));
  for (const k of ['channels', 'show']) p[k] = Array.isArray(p[k]) && p[k].length === 3 ? p[k].map(x => (x ? 1 : 0)) : d[k];
  if (!TOOLS.some(t => t.id === p.tool)) p.tool = d.tool;
  if (!p.view || !(Number(p.view.x1) > Number(p.view.x0))) p.view = d.view;
  if (!MAPS[p.mapping]) p.mapping = d.mapping;
  if (!p.custom || typeof p.custom !== 'object') p.custom = d.custom;
  p.bits = p.bits === 10 ? 10 : 8;
  if (!['history', 'states', 'uploads'].includes(p.tab)) p.tab = d.tab;   // 'session' moved to the title bar
  if (p.tview !== 'levels') p.tview = 'rows';
  if (p.tdelta !== 'cmp') p.tdelta = 'id';
  p.rowsPanel = p.rowsPanel ? 1 : 0; p.wbRanges = p.wbRanges ? 1 : 0; p.wbLG = p.wbLG ? 1 : 0;
  if (!p.rowsPanel) p.tool = 'select';
  if (p.panel !== 'wb' && p.panel !== 'rows' || !p.rowsPanel) p.panel = 'wb';
  if (!['2', '22', '220', '877'].includes(p.wbTab)) p.wbTab = d.wbTab;
  for (const [g, k] of Object.entries(WB_SPREAD_PREF)) if (!WB_SPREADS[g].includes(p[k])) p[k] = d[k];
  for (const k of ['wbStep', 'wbStepDark', 'wbStepFine']) if (!WB_STEPS.some(s => s.id === p[k])) p[k] = d[k];
  if (p.wbShape !== 'smooth') p.wbShape = 'lg';
  if (!WB_PUSH.includes(p.wbPush)) p.wbPush = d.wbPush;
  if (!CAL_IDLE.includes(p.calIdle)) p.calIdle = d.calIdle;
  return p;
}
function loadPrefs() {
  try {
    const p = JSON.parse(App.store.get(KEY_PREFS) || 'null');
    if (p && typeof p === 'object') {
      S.prefs = sanitizePrefs({ ...clone(DEFAULT_PREFS), ...p });
      // v2: the step / feather defaults went from 1 word / 0 rows (far too slow for shadow work) to 1 code / 8 rows.
      if (!(p.v >= 2)) { S.prefs.step = DEFAULT_PREFS.step; S.prefs.feather = DEFAULT_PREFS.feather; }
      // v3: the input signal starts on video range, which has the measured formula, instead of full-range RGB.
      if (!(p.v >= 3) && S.prefs.mapping === 'full') S.prefs.mapping = 'video';
      // v4: the editor opens on White balance → 220-point, the easiest way in. Moved once.
      if (!(p.v >= 4)) { S.prefs.panel = DEFAULT_PREFS.panel; S.prefs.wbTab = DEFAULT_PREFS.wbTab; }
      S.prefs.v = DEFAULT_PREFS.v;
    }
  }
  catch { S.prefs = clone(DEFAULT_PREFS); }
  rebuildMap();
}
function savePrefsSoon() {
  clearTimeout(S.saved.prefsTimer);
  S.saved.prefsTimer = setTimeout(() => App.store.set(KEY_PREFS, JSON.stringify(S.prefs)), 500);
}
function setPref(k, v) { S.prefs[k] = v; savePrefsSoon(); renderSoon(); }

// ---------------------------------------------------------------- view + selection

function clampView(x0, x1) {
  const span = Math.min(Math.max(x1 - x0, 8), N);
  let a = (x0 + x1) / 2 - span / 2, b = a + span;
  if (a < -0.5) { b += -0.5 - a; a = -0.5; }
  if (b > N - 0.5) { a -= b - (N - 0.5); b = N - 0.5; }
  return { x0: Math.max(-0.5, a), x1: b };
}
// animate: ease to the new view (buttons, keys, fit); direct for drags and wheels, which also cancel an animation.
let viewAnim = null;
function setView(x0, x1, { animate = false } = {}) {
  const to = clampView(x0, x1), from = S.prefs.view;
  if (viewAnim) { cancelAnimationFrame(viewAnim.raf); viewAnim = null; }
  const still = Math.abs(to.x0 - from.x0) < 0.01 && Math.abs(to.x1 - from.x1) < 0.01;
  if (!animate || still || matchMedia('(prefers-reduced-motion: reduce)').matches) { S.prefs.view = to; savePrefsSoon(); renderSoon(); return; }
  // Ease in log-span so zooming feels even, with the centre following.
  const t0 = performance.now(), dur = 240, s0 = Math.log(from.x1 - from.x0), s1 = Math.log(to.x1 - to.x0);
  const c0 = (from.x0 + from.x1) / 2, c1 = (to.x0 + to.x1) / 2;
  const step = now => {
    const t = Math.min(1, (now - t0) / dur), e = 1 - (1 - t) ** 3;
    if (t >= 1) { viewAnim = null; S.prefs.view = to; }
    else {
      const span = Math.exp(s0 + (s1 - s0) * e), c = c0 + (c1 - c0) * e;
      S.prefs.view = clampView(c - span / 2, c + span / 2);
      viewAnim.raf = requestAnimationFrame(step);
    }
    savePrefsSoon(); renderSoon();
  };
  viewAnim = { to, raf: requestAnimationFrame(step) };
}
const viewGoal = () => (viewAnim ? viewAnim.to : S.prefs.view);
function zoom(f, at, opts) {
  const v = viewGoal(), c = at ?? (S.sel ? (S.sel.lo + S.sel.hi) / 2 : (v.x0 + v.x1) / 2);
  setView(c - (c - v.x0) * f, c + (v.x1 - c) * f, opts);
}
function panBy(frac) { const v = viewGoal(), d = (v.x1 - v.x0) * frac; setView(v.x0 + d, v.x1 + d, { animate: true }); }
const fitAll = () => setView(-0.5, N - 0.5, { animate: true });
// Near-black presets: the first n 8-bit levels above black (0, or 16 in video range). Ends halfway to the next level,
// so the last one's cell shows whole. Uses the mapping.
const NEAR_BLACK = [16, 24, 32];
function levelView(n) {
  const b = S.map.levelRange(8)[0], r = l => S.map.rowOfCode(S.map.code8(b + l));
  return { x0: -0.5, x1: (r(n) + r(n + 1)) / 2 };
}
function revealSel() {
  if (!S.sel) return;
  const v = S.prefs.view, span = v.x1 - v.x0, { lo, hi } = S.sel;
  if (lo - 0.5 >= v.x0 && hi + 0.5 <= v.x1) return;
  if (hi - lo + 6 > span) setView(lo - 3, hi + 3);
  else { const c = (lo + hi) / 2; setView(c - span / 2, c + span / 2); }
}
function fitSel() { if (wbOpen()) wbFit(); else if (S.sel) { const pad = Math.max(3, (S.sel.hi - S.sel.lo) * 0.25 + S.prefs.feather); setView(S.sel.lo - pad, S.sel.hi + pad, { animate: true }); } }
function select(sel, { reveal = true, scroll = true, wb = true } = {}) {
  S.sel = sel;
  if (sel && wb && S.ready && wbPointsOpen()) wbPickNear(sel.code ? sel.code.x : (sel.lo + sel.hi) / 2);
  if (sel && wb && S.ready && wbFineOpen()) {
    fineFromRows(sel);
    if (!advRanges() && sel.lo !== sel.hi && !sel.code) { finePick(pick().at); return; }   // one level at a time: the rows follow it
  }
  if (sel && reveal) revealSel();
  if (sel && scroll) scrollTableToSel();
  renderSoon();
}
function selRows(a, b, anchor = a) {
  a = clampRow(a); b = clampRow(b);
  select({ lo: Math.min(a, b), hi: Math.max(a, b), anchor: clampRow(anchor), code: null });
}
function selCode(code, bits, level) {
  const x = S.map.rowOfCode(code);
  select({ lo: x, hi: x, anchor: x, code: { code, bits, level, x } });
}
const codeOfLevel = (l, bits = S.prefs.bits) => (bits === 8 ? S.map.code8(l) : l);
// Levels past black or white clip onto the end rows, so a pick stops there.
function pickLevel(l, bits = S.prefs.bits) {
  const [a, b] = S.map.levelRange(bits);
  l = Math.max(a, Math.min(b, l));
  selCode(codeOfLevel(l, bits), bits, l);
}
function stepLevel(dir) {
  const bits = S.prefs.bits, m = S.map, [min, max] = m.levelRange(bits);
  let l;
  if (S.sel && S.sel.code && S.sel.code.bits === bits) l = S.sel.code.level + dir;
  else {
    const ref = S.sel ? (dir > 0 ? S.sel.hi : S.sel.lo) : (dir > 0 ? -1 : N);
    if (dir > 0) { l = min; while (l < max && m.rowOfCode(codeOfLevel(l, bits)) <= ref) l++; }
    else { l = max; while (l > min && m.rowOfCode(codeOfLevel(l, bits)) >= ref) l--; }
  }
  pickLevel(l, bits);
}
function moveSel(dir, e) {
  if (e.altKey) return stepLevel(dir);
  if (!S.sel) return selRows(Math.max(0, Math.ceil(S.prefs.view.x0)), Math.max(0, Math.ceil(S.prefs.view.x0)));
  const { lo, hi, anchor } = S.sel;
  if (e.shiftKey && !S.sel.code) {
    const end = (anchor === lo ? hi : lo) + dir;
    return selRows(anchor, end, anchor);
  }
  if (S.sel.code) {   // from a level to the next whole row in that direction
    const r = clampRow(S.sel.code.x + dir);
    return selRows(r, r, r);
  }
  const n = hi - lo, a = Math.max(0, Math.min(N - 1 - n, lo + dir));
  selRows(a, a + n, a);
}

// ---------------------------------------------------------------- editing

const stepDef = () => STEPS.find(s => s.id === S.prefs.step) || STEPS[0];
function needSel() {
  if (S.sel) return true;
  note('Select a row first: click the chart or the table, or a level in the strip.');
  return false;
}
// Bookkeeping after the history head changed (edit, undo, jump, load).
function after(res, label, { edited = true } = {}) {
  if (edited) { $('ed-resume').hidden = true; S.ver++; S.flip = null; saveSoon(); scheduleLive(); }
  let msg = label;
  if (S.before) { S.before = null; msg += ' · back to After'; }
  if (res && res.moved) msg += ` · ${plural(res.moved, 'row')} nearby moved to stay monotone`;
  if (res && res.stuck) msg += ` · ${plural(res.stuck, 'fall')} left between locked rows`;
  note(msg, res && res.stuck ? 'bad' : '');
  renderSoon();
}
// res: an edit of under(), the table below white balance (the table itself when there is none).
function commitEdit(res, label) {
  if (E.wordsEqual(res.words, under())) { note(`${label}: no change${res.stuck ? ' (locked rows hold it)' : ''}`); return false; }
  S.run = null;
  const out = over(res.words, layer());
  S.hist.add(out.words, { label, layer: out.layer });
  after(res, label);
  return true;
}

// Arrow keys and the pad: a run on the same rows, channels, feather and kind of step is one history step,
// recomputed from where the run started (so ±1 word × 10 never drifts, and a run that comes back disappears).
function nudge(dir, { mult = 1, channels = S.prefs.channels } = {}) {
  if (!S.hist.size || S.stroke) return;
  if (!needSel()) return;
  if (!channels.some(Boolean)) { note('No channel is active: press W for all, or R, G, B.'); return; }
  const sel = S.sel, st = stepDef(), amount = dir * mult * st.amount;
  const key = JSON.stringify([sel.lo, sel.hi, sel.code ? sel.code.x : null, channels, S.prefs.feather, st.mode, S.lockVer]);
  const r = S.run;
  const cont = !!r && r.key === key && S.hist.current === (r.node ?? r.baseNode) && (r.node === null || S.hist.canAmend());
  const base = cont ? r.base : under(), ly = cont ? r.ly : layer(), shown = cont ? r.shown : cur(), baseNode = cont ? r.baseNode : S.hist.current;
  const total = cont ? round6(r.total + amount) : amount;
  const res = E.nudge(base, { lo: sel.lo, hi: sel.hi, feather: S.prefs.feather, channels, mode: st.mode, amount: total, locks: S.locks });
  const label = `${chName(channels)} ${amountText(st.mode, total)} · ${where(sel)}`;
  if (E.wordsEqual(res.words, base)) {
    const had = cont && r.node !== null;
    if (had) S.hist.drop();
    S.run = { key, base, ly, shown, baseNode, total, node: null };
    const why = !total ? 'back where this run started'
      : st.mode === 'percent' ? 'rounds to no change yet (a small % of a dark row is under one word)' : 'no change (locked rows hold it)';
    after(null, `${label}: ${why}`, { edited: had });
    return;
  }
  const out = over(res.words, ly, shown);
  if (cont && r.node !== null) { S.hist.amend(out.words, label, out.layer); r.total = total; }
  else { S.hist.add(out.words, { label, layer: out.layer }); S.run = { key, base, ly, shown, baseNode, total, node: S.hist.current }; }
  after(res, label);
}
function toolLine(fromBlack) {
  if (!needSel()) return;
  const { lo, hi } = S.sel, ch = S.prefs.channels;
  if (!fromBlack && hi - lo < 2) return note('Select at least 3 rows: the end rows stay and the rows between become a straight line.');
  if (fromBlack && hi < 2) return note('Select a row above 1: rows 0…that row become a straight line from black.');
  const label = fromBlack ? `Line from black to row ${hi}${ch.every(Boolean) ? ' (keeps its R:G:B)' : ` (${chName(ch)})`}` : `Line ${chName(ch)} · ${rowsText(lo, hi)}`;
  commitEdit(E.line(under(), { lo, hi, fromBlack, channels: ch, locks: S.locks }), label);
}
function toolRevert() {
  if (!needSel()) return;
  const c = cmpInfo();
  if (!c) return note('Nothing to compare with yet.');
  const { lo, hi } = S.sel;
  commitEdit(E.revert(under(), cmpUnder(c), { lo, hi, feather: S.prefs.feather, channels: S.prefs.channels, locks: S.locks }),
    `Revert ${chName(S.prefs.channels)} · ${rowsText(lo, hi)} → ${c.label}`);
}
function toolLock() {
  if (!needSel()) return;
  const { lo, hi } = S.sel;
  let all = true;
  for (let r = lo; r <= hi; r++) if (!S.locks[r]) all = false;
  for (let r = lo; r <= hi; r++) S.locks[r] = all ? 0 : 1;
  S.lockVer++; S.run = null; saveSoon();
  note(`${all ? 'Unlocked' : 'Locked'} ${rowsText(lo, hi)}${all ? '' : ': edits and the monotone repair leave them alone'}`);
  renderSoon();
}
function parseUnits(text) {
  const v = Number(String(text).trim().replace(/[−–]/g, '-').replace(',', '.'));
  if (String(text).trim() === '' || !Number.isFinite(v)) return null;
  return Math.max(0, Math.min(MAXW, Math.round(v / unitK())));
}
function setValue(row, c, text) {
  const w = parseUnits(text);
  if (w === null) { note(`"${text}" isn't a number`, 'bad'); return; }
  if (S.locks[row]) { note(`Row ${row} is locked (select it and press L to unlock).`, 'bad'); return; }
  if (w === cur()[c * N + row]) return;
  const ch = [0, 1, 2].map(i => (i === c ? 1 : 0));
  // Through white balance: find the value under it that shows as w (a gain can skip a word, so it may land one off).
  const ly = layer(), i = c * N + row;
  let v = ly ? W.under(ly.base, ly.wb)(row, c, w) : w, res, shown;
  for (let k = 0; k < 4; k++) {
    res = E.paint(under(), { lo: row, hi: row, channels: ch, locks: S.locks, value: () => v });
    shown = over(res.words, ly).words[i];
    if (shown === w) break;
    v += w - shown;
  }
  if (commitEdit(res, `Set ${CH[c]} row ${row} = ${fmtW(shown)}`) && shown !== w) note(`Set ${CH[c]} row ${row} to ${fmtW(shown)}: white balance can't reach exactly ${fmtW(w)} here`);
}
function setFeather(v) { setPref('feather', Math.max(0, Math.min(64, Math.round(v)))); S.run = null; note(`Feather ${S.prefs.feather} row${S.prefs.feather === 1 ? '' : 's'}${S.prefs.feather ? ' (the change fades out over these rows each side)' : ' (hard edges)'}`); }
function stepBy(d) {
  const i = Math.max(0, Math.min(STEPS.length - 1, STEPS.findIndex(s => s.id === S.prefs.step) + d));
  setPref('step', STEPS[i].id);
}
function solo(c) { setPref('channels', c === 'w' ? [1, 1, 1] : [0, 1, 2].map(i => (i === c ? 1 : 0))); }

// ---------------------------------------------------------------- white balance panel

// LG's 2-point / 22-point menu as a layer over the table (LGLUT.wb). A state with a layer keeps the table under it, so
// sliders always start from untouched words. With no layer yet the panel shows a draft: all zero, not in the history.
const layer = () => (S.hist.head && S.hist.head.layer) || null;
const under = () => { const l = layer(); return l ? l.base : cur(); };   // what row edits work on
function over(base, ly, hold = cur()) {
  return ly ? { words: W.compose(base, ly.wb, { locks: S.locks, hold }).words, layer: { base, wb: ly.wb } } : { words: base, layer: null };
}
const cmpUnder = c => (layer() && c.id !== null && S.hist.get(c.id) && S.hist.get(c.id).layer ? S.hist.get(c.id).layer.base : c.words);
function wbNow() {
  const l = layer();
  if (l) return l.wb;
  const key = `${S.hist.current}|${S.ver}|${S.prefs.wbShape}`;
  if (S.wb.draftKey !== key) { S.wb.draft = W.create(cur(), S.prefs.wbShape); S.wb.draftKey = key; }
  return S.wb.draft;
}
const wbOpen = () => S.prefs.panel === 'wb' && S.hist.size > 0;
const wbPointsOpen = () => wbOpen() && S.prefs.wbTab === '22';
const wbI = () => (S.wb.i = Math.max(0, Math.min(S.wb.i, wbNow().points.length - 1)));
const wbFineOpen = () => wbOpen() && !!WB_GRID_TAB[S.prefs.wbTab];
// ⚙ Chart → Advanced. All off by default: 220-point or 877-point, one level at a time, no row tools.
const advRows = () => !!S.prefs.rowsPanel, advRanges = () => !!S.prefs.wbRanges, advLG = () => !!S.prefs.wbLG;
const wbUsed = wb => ({ 2: [...wb.high, ...wb.low].some(Boolean), 22: wb.points.some(q => q.v.some(Boolean)), 220: wb.fine.length > 0, 877: wb.codes.length > 0 });
// LG's 2-point and 22-point tabs show with Advanced on, or while they hold changes (nothing that changes the table hides).
const wbTabShown = id => !(id === '2' || id === '22') || advLG() || wbUsed(wbNow())[id];
const wbPart = () => (S.prefs.wbTab === '22' ? 'point' : WB_GRID_TAB[S.prefs.wbTab] ? 'fine' : S.wb.part);
// 220-point and 877-point share the 'fine' sliders; the tab says which grid (W.GRIDS) they edit.
const gridKey = () => WB_GRID_TAB[S.prefs.wbTab] || 'fine', grid = () => W.GRIDS[gridKey()];
// How bars name their codes: 220-point counts 8-bit levels, 877-point 10-bit codes; elsewhere ⚙ Chart's strip bits.
const labelBits = () => (wbFineOpen() ? (grid().per === 1 ? 10 : 8) : S.prefs.bits);
const gRow = x => W.gridRow(gridKey(), x), pick = () => S.wb.picks[gridKey()];
const spreadPref = () => WB_SPREAD_PREF[gridKey()], spreads = () => WB_SPREADS[gridKey()];
const spreadNow = () => (advRanges() ? S.prefs[spreadPref()] : 0);   // Spread is hidden, and off, without Advanced
const cap = t => t[0].toUpperCase() + t.slice(1);
const pointName = p => (p.level === null ? `row ${p.row}` : `${p.level} %`);
const clicks = u => trimZeros((Math.abs(u) / W.UNIT).toFixed(2)).replace(/^/, u > 0 ? '+' : u < 0 ? '−' : '');
const wbDark = () => wbPart() === 'point' && wbNow().points[wbI()].row <= WB_DARK;
const wbStepPref = () => (wbPart() === 'fine' ? 'wbStepFine' : wbDark() ? 'wbStepDark' : 'wbStep'), wbStepId = () => S.prefs[wbStepPref()];
function wbStepUnits(part, k) {
  const id = wbStepId(), wb = wbNow();
  if (id !== 'word') return id === 'click' ? W.UNIT : W.UNIT / 10;
  if (part === 'high' || part === 'low') return W.WORD[part];
  const n = part === 'point' && wb.shape === 'smooth' && k < 3 ? 192 : wb.ref.n[k === 3 ? 1 : k] + wb.high[k === 3 ? 1 : k] / (2 * W.UNIT);   // Luminance: one word of green
  return Math.round(W.WORD.point * 192 / n);
}
// 220-point / 877-point: what the sliders change. Black (level 16, code 64) is left out until it's unlocked.
function fineSel() {
  const { lo, hi, at } = pick(), black = S.wb.black, g = grid();
  return { grid: g.key, lo, hi, at: at === g.first && !black && hi > at ? at + 1 : at, spread: spreadNow(), black };
}
const fineKey = (fs, k) => `wb:fine:${JSON.stringify(fs)}:${k}`;
// The push in progress on the picked points and slider, if any: { key, n (points that follow), side }.
// A push belongs to one run of steps (or to the stop just before it): a new run stops first again.
const pushValid = key => { const p = S.wb.push; return !!p && p.key === key && (runCont(key) || S.hist.current === p.head); };
function pushNow() { const key = fineKey(fineSel(), S.wb.k), p = S.wb.push; return pushValid(key) && (p.armed || p.n) ? p : null; }
const fineLocked = () => pick().hi === grid().first && !S.wb.black;   // only black is picked, and it is locked
const fineName = ({ lo, hi }) => (lo === hi ? `${grid().unit} ${lo}` : `${grid().unit}s ${lo}–${hi}`);
// The point whose row is nearest (the rows go up with the points, so stop once they move away).
const fineNear = row => { const g = grid(); let best = g.first; for (let x = g.first + 1; x <= g.last && Math.abs(gRow(x) - row) < Math.abs(gRow(best) - row); x++) best = x; return best; };
// What the open slider reaches: { lo, hi, row (the peak), w (0…1 per row), name }.
function wbTarget() {
  const wb = wbNow(), part = wbPart();
  const fs = fineSel(), pn = part === 'fine' ? pushNow() : null;
  const key = `${part}|${part === 'fine' ? JSON.stringify(fs) + (pn ? `${pn.side}${pn.n}` : '') : part === 'point' ? `${wbI()}|${wb.shape}|${wb.points.map(p => p.row)}` : ''}|${S.map.lastRow}`;
  if (S.wb.targetKey === key) return S.wb.target;
  let w, row, name;
  if (part === 'point') { w = W.influence(wb, wbI()); row = wb.points[wbI()].row; name = pointName(wb.points[wbI()]); }
  else if (part === 'fine') { const p = pushNow(); w = W.fineInfluence({ ...fs, ...(p && p.n ? { [p.side]: p.n } : {}), black: fs.black || fineLocked() }); row = gRow(fs.at); name = fineName(fs); }
  else if (part === 'low') {
    const [a, b, c, d] = W.LOW_ROWS;
    w = Float64Array.from({ length: N }, (_, r) => (r <= a || r >= d ? 0 : r < b ? (r - a) / (b - a) : r > c ? (d - r) / (d - c) : 1)); row = Math.round((b + c) / 2); name = 'Low';
  } else { w = Float64Array.from({ length: N }, (_, r) => r / (N - 1)); row = S.map.lastRow; name = 'High'; }
  let lo = 0, hi = N - 1;
  while (lo < N - 1 && !(w[lo] > 0)) lo++;
  while (hi > lo && !(w[hi] > 0)) hi--;
  S.wb.targetKey = key;
  return (S.wb.target = { lo, hi, row, w, name });
}
// First and last input level that reads rows lo…hi; the level whose row is nearest to `row`.
function levelSpan(lo, hi, bits) {
  const m = S.map, [a, b] = m.levelRange(bits);
  let f = null, l = null;
  for (let v = a; v <= b; v++) { const x = m.rowOfCode(codeOfLevel(v, bits)); if (x >= lo && x <= hi) { f ??= v; l = v; } }
  return f === null ? null : [f, l];
}
function nearestLevel(row, bits) {
  const m = S.map, [a, b] = m.levelRange(bits);
  let best = a, bd = Infinity;
  for (let v = a; v <= b; v++) { const d = Math.abs(m.rowOfCode(codeOfLevel(v, bits)) - row); if (d < bd) { bd = d; best = v; } }
  return best;
}
// What the strip, the overview and the Practice TV outline: the picked rows, or what the open slider reaches.
function markSel() {
  if (!wbOpen()) return S.sel;
  // 220-point picks 8-bit levels and 877-point 10-bit codes, whatever ⚙ Chart's strip shows: the TV's Bars step the same way.
  const t = wbTarget(), bits = labelBits(), level = nearestLevel(t.row, bits), code = codeOfLevel(level, bits);
  return { lo: t.lo, hi: t.hi, code: { code, bits, level, x: S.map.rowOfCode(code) }, wb: true };
}
function wbLimits() {
  const l = layer();
  if (!l) return { clipped: null, floored: null, moved: null, stuck: 0 };
  const key = `${S.ver}|${S.lockVer}|${S.map.lastRow}`;
  if (S.wb.limKey !== key) { S.wb.lim = W.compose(l.base, l.wb, { locks: S.locks, hold: cur(), lastRow: S.map.lastRow }); S.wb.limKey = key; }
  return S.wb.lim;
}

// New settings → the history. Changes with the same key are one step, like a run of nudges, and it disappears if the
// sliders come back to where the run started. extra: more for the note, not for the history.
// True while changes with this key still go into the same history step.
function runCont(key) {
  const r = S.run;
  return !!(key && r && r.key === key && r.lockVer === S.lockVer && S.hist.current === (r.node ?? r.baseNode) && (r.node === null || S.hist.canAmend()));
}
function wbCommit(next, label, key = null, extra = '') {
  if (!S.hist.size || (S.stroke && S.stroke.kind !== 'wbpoint')) return;
  const r = S.run, cont = runCont(key);
  const start = cont ? r.start : { words: cur(), base: under(), layer: layer(), wb: wbNow() }, baseNode = cont ? r.baseNode : S.hist.current;
  const back = start.layer && !start.layer.wb.on;
  const wb = { ...next, on: true }, res = W.compose(start.base, wb, { locks: S.locks, hold: start.words });
  const ly = W.isZero(wb) && W.isStandard(wb) ? null : { base: start.base, wb };
  if (!ly && S.prefs.wbShape !== wb.shape) { S.prefs.wbShape = wb.shape; savePrefsSoon(); }
  const keep = node => { S.run = key ? { key, lockVer: S.lockVer, start, baseNode, node } : null; };
  if (E.wordsEqual(res.words, start.words) && JSON.stringify(ly && ly.wb) === JSON.stringify(start.layer && start.layer.wb)) {
    const had = cont && r.node !== null;
    if (had) S.hist.drop();
    keep(null);
    after(null, `${label}: back where it started`, { edited: had });
    return;
  }
  if (cont && r.node !== null) { S.hist.amend(res.words, label, ly); keep(r.node); }
  else { S.hist.add(res.words, { label, layer: ly }); keep(S.hist.current); }
  after(null, `${label}${back ? ' · white balance is on again' : ''}${extra}`);
}
const wbValue = (wb, part, k) => (part === 'fine' ? W.fineValue(wb, fineSel().at, gridKey())[k] : part === 'point' ? wb.points[wbI()].v[k] : wb[part][k]);
// The neighbour that stops a move, as words ("level 18"): going up only the one above can be in the way, going down
// only the one below.
function fineBlockers(fs, dir) {
  const g = grid(), x = dir > 0 ? fs.hi + fs.spread + 1 : fs.lo - fs.spread - 1;
  return x >= g.first && x <= g.last ? `${g.unit} ${x}` : `the ${g.unit} next to it`;
}
function wbSet(part, k, units) {
  const now = wbNow(), u = Math.max(-W.MAX, Math.min(W.MAX, Math.round(units)));
  S.wb.k = k; if (part === 'high' || part === 'low') S.wb.part = part;
  if (part === 'fine' && fineLocked()) { note(`${cap(grid().unit)} ${grid().first} is video black and locked. Press Unlock black to change it.`); renderSoon(); return; }
  if (wbValue(now, part, k) === u) {
    if (Math.abs(units) > W.MAX) note('±50 clicks is the end of the slider, as on the TV.');
    renderSoon(); return;
  }
  if (part === 'fine') {
    // A point doesn't move another by itself: the move stops where the non-decreasing rule would have to shift one.
    // With ⚙ Chart → Advanced → "When a level reaches the one next to it" on push (the default: after one stop), the
    // side it moves toward follows instead, fading out (W.finePush). Worked out from where the run of steps began, so
    // stepping back brings the followers back and ⌘Z undoes the lot.
    const fs = fineSel(), key = fineKey(fs, k), cont = runCont(key), from = cont ? S.run.start.wb : now, hold = cont ? S.run.start.words : cur();
    const old = wbValue(now, part, k), u8 = grid().unit, d = Math.sign(u - old), sel = { ...fs, k, value: u }, opts = { locks: S.locks, hold };
    if (!W.setFine(from, sel)) { note(`One of the ${u8}s that move along would pass ±50 clicks. Pick fewer ${u8}s${fs.spread ? ' or less Spread' : ''}.`); renderSoon(); return; }
    const mode = S.prefs.wbPush, push = mode === 'always' || (mode === 'again' && pushValid(key));
    const got = push ? W.finePush(under(), from, sel, opts) : W.setFineKept(under(), from, sel, opts);
    const by = fineBlockers(fs, d), way = d > 0 ? 'higher' : 'lower', arrow = d > 0 ? '↑' : '↓', side = d > 0 ? 'above' : 'below';
    const stopText = mode === 'again' ? `${arrow} again takes ${by} and the ${u8}s ${side} along` : `turn on pushing in ⚙ Chart → Advanced, pick a range that includes it, or use ${fs.spread ? 'more ' : ''}Spread`;
    if (!push && (!got || got.value !== u) && mode === 'again') S.wb.push = { key, n: 0, armed: true };
    if (!got) {
      if (S.wb.push) S.wb.push.head = S.hist.current;
      note(push ? `${cap(fineName(fs))} ${WB_NAMES[k]} can't go ${way}: the ${u8}s ${side} are at their limit${d < 0 && !fs.black ? ` (${u8} ${grid().first} is black, locked)` : ''}.`
        : `${cap(fineName(fs))} ${WB_NAMES[k]} stops here: ${way} would move ${by}. ${cap(stopText)}.`);
      renderSoon(); return;
    }
    const n = got.pushed || 0, g = grid(), ends = d < 0 ? [fs.lo - n, fs.lo - 1] : [fs.hi + 1, fs.hi + n];
    const follow = n ? ` · ${n === 1 ? `${u8} ${ends[0]}` : `${u8}s ${Math.max(g.first, ends[0])}–${Math.min(g.last, ends[1])}`} follow` : '';
    if (push) S.wb.push = got.value === wbValue(from, part, k) ? null : { key, n, side: got.side };   // back at the start: the next run stops first again
    wbCommit(got.wb, `WB ${fineName(fs)}${fs.lo < fs.hi ? ` (at ${fs.at})` : ''}${fs.spread ? ` ±${fs.spread}` : ''} · ${WB_NAMES[k]} ${clicks(got.value)}${follow}`, key,
      got.value === u ? '' : push ? ` · as far as it goes: the ${u8}s ${side} are at their limit${d < 0 && !fs.black ? ` (black is locked)` : ''}` : ` · stopped: ${way} would move ${by}. ${cap(stopText)}`);
    if (S.wb.push) S.wb.push.head = S.hist.current;
    return;
  }
  const wb = W.copy(now), p = part === 'point' ? wb.points[wbI()] : null;
  if (p) p.v[k] = u; else wb[part][k] = u;
  wbCommit(wb, `WB ${p ? pointName(p) : part === 'high' ? 'High' : 'Low'} · ${WB_NAMES[k]} ${clicks(u)}`, `wb:${part}:${p ? p.row : ''}:${k}`);
}
// A step that would cross zero stops on zero first (roon: easy to find "no change" again); the next step goes on past it.
const wbNudge = (part, k, dir, mult = 1) => {
  const v = wbValue(wbNow(), part, k), to = v + dir * mult * wbStepUnits(part, k);
  wbSet(part, k, v !== 0 && Math.sign(to) !== Math.sign(v) ? 0 : to);
};
function wbSetStep(id) {
  setPref(wbStepPref(), id);
}
function wbPick(i, { reveal = true } = {}) {
  S.wb.i = Math.max(0, Math.min(wbNow().points.length - 1, i));
  if (reveal) wbReveal();
  renderSoon();
}
function wbReveal() {
  const { row, lo, hi } = wbTarget(), v = viewGoal(), edge = W.FINE.map(W.fineRow).includes(row) ? 0 : 1;
  if (row < v.x0 + edge || row > v.x1 - edge) { const half = Math.max((v.x1 - v.x0) / 2, (hi - lo) * 0.7); setView(row - half, row + half, { animate: true }); }
}
// 220-point / 877-point: pick the points between a and b. The sliders show a; ⇧ and dragging keep a and move b.
function finePick(a, b = a) {
  const g = grid(), c = x => Math.max(g.first, Math.min(g.last, Math.round(x)));
  a = c(a); b = advRanges() ? c(b) : a;
  const f = S.wb.picks[g.key] = { lo: Math.min(a, b), hi: Math.max(a, b), at: a, anchor: a };
  const [lo, hi] = [f.lo, f.hi].map(gRow), code = S.map.exact && a === b ? { code: g.per * a, bits: g.per === 4 ? 8 : 10, level: a, x: lo } : null;
  select({ lo, hi, anchor: gRow(a), code }, { wb: false, reveal: false });   // the table and the Rows panel follow
  wbReveal();
}
// Rows picked on the chart, the strip or the table → the points on them, or the nearest one.
function fineFromRows({ lo, hi, anchor, code }) {
  const g = grid();
  let a = null, b = null;
  for (let x = g.first; x <= g.last; x++) { const r = gRow(x); if (r >= lo && r <= hi) { a ??= x; b = x; } }
  if (a === null || code) a = b = fineNear(code ? code.x : (lo + hi) / 2);
  const at = Math.max(a, Math.min(b, fineNear(anchor ?? lo)));
  S.wb.picks[g.key] = advRanges() ? { lo: a, hi: b, at, anchor: at } : { lo: at, hi: at, at, anchor: at };
}
function wbStep(dir, extend = false) {
  if (wbPart() === 'point') { wbPick(wbI() + dir); return; }
  if (wbPart() !== 'fine') return;
  const f = pick(), end = f.anchor === f.lo ? f.hi : f.lo;
  if (extend && advRanges()) finePick(f.anchor, end + dir); else finePick((f.lo === f.hi ? f.at : dir > 0 ? f.hi : f.lo) + dir);
}
function setSpread(n) { const u = grid().unit; setPref(spreadPref(), n); note(n ? `Spread ±${n}: ${plural(n, u)} on each side follow, less and less` : `Spread off: only the picked ${u}s move, and never push the ones next to them`); }
function wbPickNear(row) {
  const ps = wbNow().points;
  wbPick(ps.reduce((best, p, i) => (Math.abs(p.row - row) < Math.abs(ps[best].row - row) ? i : best), 0), { reveal: false });
}
function wbFit() { const { lo, hi } = wbTarget(), pad = Math.max(4, (Math.min(hi, N - 1) - lo) * 0.15); setView(lo - pad, hi + pad, { animate: true }); }
function wbBypass() {
  const l = layer();
  if (!l) { note('Nothing to turn off: every white balance slider is at 0.'); return; }
  const on = !l.wb.on, only = wb => JSON.stringify({ ...wb, on: null }), head = S.hist.head;
  const twin = n => !!(n && n.layer && n.layer.wb.on === on && only(n.layer.wb) === only(l.wb) && E.wordsEqual(n.layer.base, l.base));
  // Flipping back and forth goes between the same two states, so it doesn't fill the history.
  const to = [S.hist.get(head.parent), ...S.hist.children(head.id)].find(twin), label = on ? 'White balance on' : 'White balance off';
  S.run = null;
  if (to) S.hist.jump(to.id);
  else { const ly = { base: l.base, wb: { ...l.wb, on } }; S.hist.add(over(l.base, ly).words, { label, layer: ly }); }
  $('ed-wbresetmenu').open = false;
  after(null, on ? 'White balance is on again' : 'White balance off: this is the table without it (Reset ▾ turns it back on)');
}
function wbApply() {
  const l = layer();
  if (!l) { note('Nothing to apply: every white balance slider is at 0.'); return; }
  if (!l.wb.on) { note('White balance is off. Turn it back on (Reset ▾), then apply it.'); return; }
  S.run = null; S.prefs.wbShape = l.wb.shape; savePrefsSoon();
  S.hist.add(cur(), { label: 'White balance applied to the table' });
  after(null, 'White balance is now part of the table, and the sliders are back at 0. Undo brings them back.');
}
function wbReset(all) {
  const wb = W.copy(wbNow()), { lo, hi } = pick();
  if (!all && wbPart() === 'fine') { wbCommit(W.clearFine(wb, lo, hi, gridKey()), `WB ${fineName(pick())} reset`); return; }
  if (all) { wb.fine = []; wb.codes = []; wb.high = [0, 0, 0]; wb.low = [0, 0, 0]; wb.points = W.create(under()).points; wbCommit(wb, 'WB reset'); wbI(); return; }
  if (wbPart() === 'point') { const p = wb.points[wbI()]; p.v = [0, 0, 0, 0]; wbCommit(wb, `WB ${pointName(p)} reset`); }
  else { wb.high = [0, 0, 0]; wb.low = [0, 0, 0]; wbCommit(wb, 'WB 2-point reset'); }
}
function wbShape(shape) {
  if (wbNow().shape === shape) return;
  S.prefs.wbShape = shape; savePrefsSoon();
  if (layer()) wbCommit({ ...W.copy(wbNow()), shape }, `WB shape ${shape === 'lg' ? 'LG' : 'Smooth'}`);
  else { note(`White balance shape: ${shape === 'lg' ? 'LG, straight lines as the TV does it' : 'Smooth, rounded curves with even steps'}`); renderSoon(); }
}
function wbMoveTo(row, key = null) {
  const wb = wbNow(), i = wbI(), [a, b] = W.room(wb, i);
  if (!Number.isFinite(row)) return;
  const next = W.movePoint(wb, i, row), p = next.points[i];
  if (p.row === wb.points[i].row) { if (Math.round(row) !== p.row) note(`This point can sit at rows ${a}–${b}: between its neighbours.`); renderSoon(); return; }
  wbCommit(next, `WB point moved to row ${p.row}`, key);
}
function wbAdd() {
  const wb = wbNow(), i = wbI(), ps = wb.points, at = ps[i].row, up = i + 1 < ps.length ? ps[i + 1].row : N, down = i ? ps[i - 1].row : 0;
  const row = up - at > 1 && i + 1 < ps.length ? Math.round((at + up) / 2) : Math.round((at + down) / 2), next = W.addPoint(wb, row);
  if (!next) { note('No room for another point here.'); return; }
  wbCommit(next, `WB point added at row ${row}`);
  S.wb.i = next.points.findIndex(p => p.row === row);
  note(`Added a point at row ${row}. Drag its handle on the chart, or type a row, to move it.`);
}
function wbRemove() {
  const wb = wbNow(), p = wb.points[wbI()], next = W.removePoint(wb, wbI());
  if (!next) { note('The last point stays.'); return; }
  wbCommit(next, `WB point ${pointName(p)} removed`); wbI();
}
function wbPlace(input) {
  const m = S.map, wb = wbNow();
  const next = W.placePoints(wb, input ? l => m.rowOfCode(Math.round(m.blackCode + (m.whiteCode - m.blackCode) * l / 100)) : undefined);
  if (!next) { note('The points don\'t fit this input signal.', 'bad'); return; }
  wbCommit(next, input ? `WB points lined up with ${MAPS[S.prefs.mapping].short}` : 'WB points back on LG\'s rows'); wbI();
}
// A channel raised past full scale: take the same amount off all three instead, so the balance is kept in range.
function wbInstead() {
  const cl = wbLimits().clipped, wb = wbNow(), part = wbPart() === 'low' ? 'high' : wbPart();
  if (!cl || !wb.on) return null;
  const fs = fineSel(), v = part === 'fine' ? W.fineValue(wb, fs.at, gridKey()) : part === 'point' ? wb.points[wbI()].v : wb.high, most = Math.max(...[0, 1, 2].map(c => (cl.channels[c] ? v[c] : 0)));
  if (!(most > 0) || [0, 1, 2].some(c => v[c] - most < -W.MAX)) return null;
  if (part === 'fine') {   // only if no point next to it has to move (worked out once per state and pick)
    const key = `${S.ver}|${S.lockVer}|${JSON.stringify(fs)}`;
    if (S.wb.insteadKey !== key) {
      const opts = { locks: S.locks, hold: cur() }, one = (x, c) => { const g = x && W.setFineKept(under(), x, { ...fs, k: c, value: v[c] - most }, opts); return g && g.value === v[c] - most ? g.wb : null; };
      S.wb.insteadKey = key; S.wb.instead = [0, 1, 2].reduce(one, wb);
    }
    const next = S.wb.instead;
    return next && (() => wbCommit(next, `WB ${fineName(fs)} · lowered the others instead`));
  }
  return () => {
    const next = W.copy(wb), t = part === 'point' ? next.points[wbI()].v : next.high;
    for (let c = 0; c < 3; c++) t[c] -= most;
    wbCommit(next, `WB ${part === 'point' ? pointName(next.points[wbI()]) : 'High'} · lowered the others instead`);
  };
}
async function loadLGTable() {
  const gamma = $('ed-wbgamma').value, k = Math.round(Number($('ed-wbtemp').value)) || 0;
  $('ed-wbbasemenu').open = false;
  const name = `${GAMMAS[gamma]} · ${tempName(k)}`;
  if (!(await askText(`Load LG's own table for Gamma ${GAMMAS[gamma]}, Colour Temperature ${tempName(k)}?\nIt is worked out from the rules measured on one C4 (Filmmaker, SDR, Contrast 85 / Black Level 50), not read from your TV. It replaces the table you are editing; that one stays in the history.\n\nUploading it replaces whatever calibration the TV has (the TV's LUT is still backed up first).`, { ok: 'Load it' }))) return;
  load(W.lgTable(gamma, k), `LG table · ${name}`, { lgTable: true });
}

// 220-point / 877-point: the picked points as 8-bit, 10-bit, % and row, and where a change ends.
function fineReachText(t) {
  const g = grid(), { lo, hi } = pick(), sp = spreadNow(), one = lo === hi, span = f => (one ? f(lo) : `${f(lo)}–${f(hi)}`), u = g.unit;
  const code = x => g.per * x, pct = x => ((code(x) - 64) / 876 * 100).toFixed(1), eight = x => trimZeros((code(x) / 4).toFixed(2));
  const pn = pushNow(), dn = pn && pn.side === 'below' ? Math.max(sp, pn.n) : sp, up = pn && pn.side === 'above' ? Math.max(sp, pn.n) : sp;   // a push widens one side
  const a = Math.max(S.wb.black || fineLocked() ? g.first - 1 : g.first, lo - dn - 1), b = hi + up + 1;
  const ends = [a >= g.first ? `${u} ${a}` : null, b <= g.last ? `${u} ${b}` : null].filter(Boolean);
  const names = g.per === 4 ? `<b>8-bit ${span(x => x)}</b> · 10-bit ${span(code)}` : `<b>10-bit ${span(x => x)}</b> · 8-bit ${span(eight)}`;
  const fade = `Changes rows ${t.lo}–${Math.min(t.hi, S.map.lastRow)}, fading to nothing at ${ends.join(' and ')}${b > g.last ? '. Everything above white moves with it' : ''}`;
  $('ed-wbreach').title = fade;
  return `${names} · ${span(pct)} % · row${one ? '' : 's'} ${span(gRow)}${one ? '' : ` · the sliders show ${u} ${fineSel().at}`}`
    + (one && !dn && !up ? '' : `<br><b>${fade}</b>`);
}
function wbReachText(t) {
  if (wbPart() === 'fine') return fineReachText(t);
  const m = S.map, ten = levelSpan(t.lo, t.hi, 10), eight = levelSpan(t.lo, t.hi, 8), hi = Math.min(t.hi, m.lastRow);
  const reads = ten ? ` · read by codes ${m.approx ? '≈ ' : ''}${ten[0]}–${ten[1]}${eight ? ` · 8-bit ${eight[0]}–${eight[1]}` : ''}` : ' · above white: no input level reaches them';
  if (wbPart() === 'high') return `<b>High</b> scales every row by the same share: most at white (row ${m.lastRow}), nothing at black.`;
  if (wbPart() === 'low') return `<b>Low</b> changes rows ${t.lo}–${t.hi}, in full from ${W.LOW_ROWS[1]} to ${W.LOW_ROWS[2]}${reads}. It leaves near black alone; use the 22-point levels there.`;
  let peak;
  const c10 = nearestLevel(t.row, 10), c8 = nearestLevel(t.row, 8), r8 = m.rowOfCode(m.code8(c8));
  const near8 = `8-bit ${c8}${r8 === t.row ? '' : ` is nearest (row ${rowText(r8)})`}`;
  if (t.row > m.lastRow) peak = t.w[m.lastRow] > 0 ? `just above white. White reads row ${m.lastRow} and gets ${Math.round(t.w[m.lastRow] * 100)} % of it` : 'above white: no input level reads it';
  else if (m.isUnread(t.row)) {
    const a = nearestLevel(t.row - 1, 10), b = nearestLevel(t.row + 1, 10);
    peak = `no video code reads this row itself; codes ${a} (row ${m.rowOfCode(a)}) and ${b} (row ${m.rowOfCode(b)}) are next to it`;
  } else peak = `read by code ${m.approx ? '≈ ' : ''}${c10} · ${near8}`;
  return `<b>Peak: row ${t.row}</b> · ${peak}<br><b>Changes rows ${t.lo}–${hi}</b>${reads}`;
}
function renderWB() {
  const open = wbOpen(), l = layer(), wb = wbNow();
  for (const b of $('ed-panels').children) b.classList.toggle('on', b.dataset.panel === S.prefs.panel);
  $('ed-panels').hidden = !S.prefs.rowsPanel;
  $('ed-wbon').textContent = !l ? '' : l.wb.on ? ' · on' : ' · off';
  $('ed-insp').hidden = open; $('ed-wb').hidden = !open;
  $('ed-undernote').hidden = !l;
  $('ed-undernote').textContent = l ? `White balance is ${l.wb.on ? 'on' : 'off'}. Row edits go into the table under it.` : '';
  if (!open) return;
  if (!wbTabShown(S.prefs.wbTab)) { S.prefs.wbTab = '220'; savePrefsSoon(); }   // its tab went behind Advanced
  const two = S.prefs.wbTab === '2', fine = !!WB_GRID_TAB[S.prefs.wbTab], i = wbI(), p = wb.points[i], t = wbTarget(), base = under(), now = cur(), m = S.map;
  for (const b of $('ed-wbtabs').children) b.classList.toggle('on', b.dataset.wbtab === S.prefs.wbTab);
  const used = wbUsed(wb);
  for (const b of $('ed-wbtabs').children) {
    const id = b.dataset.wbtab, what = { 2: 'High and Low, as in the TV\'s menu', 22: 'LG\'s 22 levels, as in the TV\'s menu', 220: 'One point for every 8-bit video level, 16 to 235', 877: 'One point for every 10-bit video code, 64 to 940' }[id];
    b.hidden = !wbTabShown(id);
    b.lastElementChild.textContent = used[id] ? ' •' : ''; b.title = `${what}${used[id] ? '. Has changes' : ''}. The tabs add up`;
  }
  $('ed-wb2').hidden = !two; $('ed-wb22').hidden = $('ed-wbpts').hidden = two || fine;
  $('ed-wbgrid').hidden = $('ed-wbfine').hidden = $('ed-wbresetfine').hidden = !fine;
  $('ed-wbshapes').hidden = fine;   // the 220 and 877 points are a smooth curve in both shapes
  renderFine(fine, wb);
  // Title: "Level ‹ 18 ›". The arrows sit around the number they change, away from the tabs.
  const pk0 = pick(), g0 = grid(), what = fine ? g0.unit : 'point';
  $('ed-wbtitle').textContent = fine ? cap(g0.unit) + (pk0.lo === pk0.hi ? '' : 's') : two ? (S.wb.part === 'high' ? 'High' : 'Low') : 'Point';
  $('ed-wbfinelv').hidden = !fine; $('ed-wbptname').hidden = fine;
  $('ed-wbptname').textContent = fine || two ? '' : pointName(p);
  const [prev, next] = [$('ed-wbmove').firstElementChild, $('ed-wbmove').lastElementChild];
  prev.title = `Previous ${what} (←)`; next.title = `Next ${what} (→)`;
  prev.disabled = fine ? pk0.lo <= g0.first : i <= 0;
  next.disabled = fine ? pk0.hi >= g0.last : i >= wb.points.length - 1;
  $('ed-wbmove').hidden = two;
  $('ed-wbreach').title = ''; $('ed-wbreach').innerHTML = wbReachText(t);
  const opts = wb.points.map((q, j) => `<option value="${j}">${pointName(q)}${q.v.some(Boolean) ? ' •' : ''}</option>`).join('');
  if (opts !== S.wb.optKey && document.activeElement !== $('ed-wblevel')) { $('ed-wblevel').innerHTML = opts; S.wb.optKey = opts; }
  $('ed-wblevel').value = String(i);
  for (const el of $('ed-wb').querySelectorAll('.wbs')) {
    const part = el.dataset.part, k = +el.dataset.k;
    if (part !== wbPart() && !(two && (part === 'high' || part === 'low'))) continue;
    const u = wbValue(wb, part, k), [range, num] = [el.querySelector('input[type=range]'), el.querySelector('input[type=text]')];
    if (part === 'fine') {   // a level rarely needs more than a few clicks, so the slider covers ±12 until a value is past that
      const max = Math.abs(u) > WB_FINE_MAX ? W.MAX : WB_FINE_MAX;
      range.min = -max; range.max = max;
      for (const x of el.querySelectorAll('input, button')) x.disabled = fineLocked();
    }
    range.value = u;
    range.setAttribute('aria-valuetext', `${clicks(u)} clicks`);
    if (document.activeElement !== num) num.value = clicks(u);
    el.classList.toggle('on', part === wbPart() && k === S.wb.k);
    el.classList.toggle('zero', !u);
  }
  // Row values at the peak, or at white / the middle for 2-point.
  const row = Math.min(t.row, m.lastRow);
  $('ed-wbvals').innerHTML = `Row ${row} now: ${CH.map((c, j) => `<b class="c${c}">${c}</b> ${fmtW(now[j * N + row])} (${fmtD(now[j * N + row] - base[j * N + row])})`).join(' · ')} <span class="muted">${esc(UNITS[S.prefs.units].label)}</span>`;
  const sid = wbStepId();
  for (const b of $('ed-wbstep').children) b.classList.toggle('on', b.dataset.wbstep === sid);
  for (const b of $('ed-wbshape').children) b.classList.toggle('on', b.dataset.wbshape === wb.shape);
  if (document.activeElement !== $('ed-wbrow')) $('ed-wbrow').value = p.row;
  [$('ed-wbrow').min, $('ed-wbrow').max] = W.room(wb, i);
  $('ed-wbremove').disabled = wb.points.length < 2;
  $('ed-wbbypass').disabled = $('ed-wbapply').disabled = $('ed-wbresetall').disabled = !l;
  $('ed-wbapply').disabled = !l || !l.wb.on;
  $('ed-wbbypass').innerHTML = l && !l.wb.on ? '<b>Turn white balance back on</b><span class="d">It is off: the table underneath is used. The sliders kept their values.</span>'
    : '<b>Turn white balance off</b><span class="d">Uses the table underneath and keeps the sliders, as a history step. To see everything as it was before your edits, use Before above the chart (X).</span>';
  const pk = pick(), picked = wb[gridKey()].filter(f => f[0] >= pk.lo && f[0] <= pk.hi);
  $('ed-wbreset').innerHTML = fine ? `<b>Reset ${esc(fineName(pk))}</b><span class="d">${pk.lo === pk.hi ? 'This' : 'These'} ${grid().unit}${pk.lo === pk.hi ? '' : 's'} back to 0. The rest of ${grid().name} stays.</span>`
    : two ? '<b>Reset 2-point</b><span class="d">High and Low back to 0. The other tabs stay.</span>'
    : `<b>Reset ${esc(pointName(p))}</b><span class="d">This point back to 0. The other 22-point points stay.</span>`;
  $('ed-wbresetfine').disabled = !wb[gridKey()].length;
  $('ed-wbresetfine').innerHTML = `<b>Reset ${grid().name}</b><span class="d">Every ${grid().name} ${grid().unit} back to 0. The other tabs (${['2-point', '22-point', '220-point', '877-point'].filter(n => n !== grid().name).join(', ')}) stay.</span>`;
  $('ed-wbreset').disabled = fine ? !picked.length : two ? ![...wb.high, ...wb.low].some(Boolean) : !p.v.some(Boolean);
  // What the limits did, and whether the TV's own menu could do the same.
  const lim = l && l.wb.on ? wbLimits() : { clipped: null, floored: null, moved: null }, warn = [];
  const chans = x => CH.map((c, j) => (x.channels[j] ? ['Red', 'Green', 'Blue'][j] : null)).filter(Boolean).join(' and ');
  if (lim.clipped) warn.push(`${chans(lim.clipped)} would go past full scale: ${rowsText(lim.clipped.first, lim.clipped.last)} stop there (up to ${fmtW(lim.clipped.most)} ${UNITS[S.prefs.units].label} cut off).`);
  if (lim.floored) warn.push(`${chans(lim.floored)} would go below 0: ${rowsText(lim.floored.first, lim.floored.last)} stay at 0.`);
  if (lim.moved) warn.push(`${chans(lim.moved)}: ${plural(lim.moved.rows, 'row')} between ${lim.moved.first} and ${lim.moved.last} moved by up to ${fmtW(lim.moved.most)} ${UNITS[S.prefs.units].label}, so the table never falls.${fine ? ` No ${grid().unit} moved: only the rows between them.` : ''}`);
  $('ed-wbwarn').hidden = !warn.length;
  const pn = wbPart() === 'fine' ? pushNow() : null, gu = grid().unit;
  $('ed-wbpush').hidden = !pn;
  if (pn) $('ed-wbpush').textContent = pn.n
    ? `${pn.side === 'below' ? '↓' : '↑'} ${plural(pn.n, gu)} ${pn.side} follow this one, fading out: as few as it needs to keep going. Stepping back brings them back; ⌘Z undoes it all.`
    : `Stopped at the ${gu} next to it. The next step the same way takes the ${gu}s on that side along, fading out.`;
  $('ed-wbwarntext').textContent = warn.join(' ');
  $('ed-wbinstead').hidden = !wbInstead();
  if (S.wb.srcBase !== base) { S.wb.srcBase = base; S.wb.src = W.lgSource(base); }
  const src = S.wb.src, srcName = src ? `${GAMMAS[src.gamma]}, ${tempName(src.temperatures[0])}` : '';
  $('ed-wbbase').textContent = src ? `Base: LG Gamma ${srcName}` : '';
  const foot = $('ed-wbbase').parentElement;
  if (foot) foot.hidden = !src && !advLG();
  const own = [wb.fine.length && '220', wb.codes.length && '877'].filter(Boolean).join(' and ');
  $('ed-wbmatch').textContent = own ? `The ${own} points are our own; the TV's menu doesn't have them.`
    : wb.shape === 'smooth' ? 'Smooth is our own shape; the TV\'s menu can\'t make it.'
    : !W.isStandard(wb) ? 'LG\'s shape, with points the TV\'s menu doesn\'t have.'
    : [...wb.high, ...wb.low, ...wb.points.flatMap(q => q.v)].some(u => u % W.UNIT) ? 'LG\'s shape, with finer steps than the TV\'s menu has.'
    : src && W.isLG(wb) && !warn.length ? 'The same numbers in the TV\'s own menu make this exact table (checked on one C4: Filmmaker, SDR, Contrast 85 / Black Level 50).'
    : 'LG\'s shape and whole clicks.';
}
function renderFine(fine, wb) {
  const f = pick(), g = grid(), u = g.unit, input = $('ed-wbinputnote'), black = $('ed-wbblack'), hasBlack = f.lo === g.first;
  input.hidden = !fine || S.prefs.mapping === 'video';
  black.hidden = !fine || !(hasBlack || S.wb.black);
  if (!fine) return;
  input.firstElementChild.textContent = `These are video ${u}s (${g.first} is black, ${g.last} is white), but the input signal is set to ${MAPS[S.prefs.mapping].short}. The rows are right; the ${u} numbers on the chart and the strip are not these.`;
  black.firstElementChild.textContent = S.wb.black ? `${cap(u)} ${g.first} is unlocked: raising it lifts video black on the whole screen.`
    : f.hi === g.first ? `${cap(u)} ${g.first} is video black. Raising it lifts black on the whole screen, so it is locked.` : `${cap(u)} ${g.first} (video black) is locked and stays where it is.`;
  $('ed-wbunlock').textContent = S.wb.black ? 'Lock black' : 'Unlock black';
  const lv = $('ed-wbfinelv'), eg = g.per === 4 ? '40-60' : '160-240';
  lv.title = `Type ${g.per === 4 ? 'an 8-bit video level' : 'a 10-bit video code'} from ${g.first} to ${g.last}${advRanges() ? `, or a range such as ${eg}` : ''}, and press Enter. ↑ ↓ step`;
  lv.setAttribute('aria-label', cap(u));
  if (document.activeElement !== lv) { lv.value = f.lo === f.hi ? String(f.lo) : `${f.lo}-${f.hi}`; fitLevelBox(lv); }
  const box = $('ed-wbspread');
  if (box.dataset.grid !== g.key) {
    box.dataset.grid = g.key;
    box.innerHTML = spreads().map(n => `<button data-spread="${n}" class="small" title="${n ? `${n} ${u}s on each side follow, fading out` : `Only the picked ${u}s move`}">${n ? `±${n}` : 'Off'}</button>`).join('');
    $('ed-wbspreadbox').title = `How many ${u}s on each side follow, less and less ([ and ]). Off: a ${u} never moves the ones next to it`;
  }
  for (const b of box.children) b.classList.toggle('on', +b.dataset.spread === S.prefs[spreadPref()]);
}
const fitLevelBox = lv => { lv.style.width = `${Math.max(2.5, lv.value.length + 0.5)}ch`; };
// Chart: how much of the slider each row gets, the peak, and the points as handles along the bottom.
const WB_HANDLE_Y = 9;
function drawWBReach(g, w, ph, r0, r1, th) {
  const t = wbTarget();
  for (let r = Math.max(r0, t.lo); r <= Math.min(r1, t.hi); r++) {
    g.fillStyle = `rgba(${th.sel},${(0.03 + 0.19 * t.w[r]).toFixed(3)})`;
    g.fillRect(xOf(r - 0.5, w), PAD.t, Math.max(1, xOf(r + 0.5, w) - xOf(r - 0.5, w)), ph);
  }
  if (wbPart() !== 'point' && wbPart() !== 'fine') return;
  g.strokeStyle = th.accent; g.lineWidth = 1.5; g.setLineDash([5, 3]);
  g.beginPath(); g.moveTo(xOf(t.row, w), PAD.t); g.lineTo(xOf(t.row, w), PAD.t + ph); g.stroke(); g.setLineDash([]);
}
function drawWBHandles(g, w, ph, th) {
  const wb = wbNow(), y = PAD.t + ph - WB_HANDLE_Y, sel = wbI();
  g.lineWidth = 1.5; g.font = '11px -apple-system, BlinkMacSystemFont, sans-serif'; g.textBaseline = 'middle';
  wb.points.forEach((p, i) => {
    const x = xOf(p.row, w);
    if (i === sel || x < PAD.l - 8 || x > w - PAD.r + 8) return;
    g.beginPath(); g.arc(x, y, S.wb.hover === i ? 5.5 : 4, 0, 7);
    g.fillStyle = p.v.some(Boolean) ? th.accent : th.bg; g.fill(); g.strokeStyle = th.accent; g.stroke();
  });
  const p = wb.points[sel], x = xOf(p.row, w), text = pointName(p), tw = g.measureText(text).width + 12;
  if (x < PAD.l - 8 || x > w - PAD.r + 8) return;
  const bx = Math.max(PAD.l, Math.min(w - PAD.r - tw, x - tw / 2));
  g.fillStyle = th.accent; g.beginPath(); g.roundRect(bx, y - 8, tw, 16, 8); g.fill();
  g.fillStyle = th.bg; g.textAlign = 'center'; g.fillText(text, bx + tw / 2, y + 0.5);
}
// 220-point / 877-point: a mark per point along the bottom (filled: changed), all of them once there's room, and the
// pick's name.
function drawFineMarks(g, w, ph, th) {
  const G = grid(), y = PAD.t + ph - WB_HANDLE_Y, f = pick(), on = new Set(wbNow()[G.key].map(x => x[0])), gap = (xOf(941, w) - xOf(0, w)) / (G.last - G.first);
  for (let l = G.first; l <= G.last; l++) {
    const x = xOf(gRow(l), w), inSel = l >= f.lo && l <= f.hi;
    if (x < PAD.l - 4 || x > w - PAD.r + 4 || !(on.has(l) || inSel || gap >= 7)) continue;
    g.beginPath();
    if (gap >= 7) g.arc(x, y, Math.min(4, gap / 3), 0, 7); else g.rect(x - 0.75, y - 4, 1.5, 8);
    g.fillStyle = on.has(l) || gap < 7 ? th.accent : th.bg; g.fill();
    if (gap >= 7) { g.lineWidth = inSel ? 2 : 1; g.strokeStyle = th.accent; g.stroke(); }
  }
  const x = (xOf(gRow(f.lo), w) + xOf(gRow(f.hi), w)) / 2;
  if (x < PAD.l - 8 || x > w - PAD.r + 8) return;
  g.font = '11px -apple-system, BlinkMacSystemFont, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center';
  const text = f.lo === f.hi ? String(f.lo) : `${f.lo}–${f.hi}`, tw = g.measureText(text).width + 12, bx = Math.max(PAD.l, Math.min(w - PAD.r - tw, x - tw / 2));
  g.fillStyle = th.accent; g.beginPath(); g.roundRect(bx, y - 8, tw, 16, 8); g.fill();
  g.fillStyle = th.bg; g.fillText(text, bx + tw / 2, y + 0.5);
}
function wbHandleAt(px, py) {
  if (!wbPointsOpen() || Math.abs(py - (S.geo.h - PAD.b - WB_HANDLE_Y)) > 11) return null;
  let best = null, bd = 10;
  const sel = wbI();
  wbNow().points.forEach((p, i) => { const d = Math.max(0, Math.abs(xOf(p.row, S.geo.w) - px) - (i === sel ? 14 : 0)); if (d < bd) { bd = d; best = i; } });
  return best;
}
function setPanel(id) {
  if (id === S.prefs.panel) return;
  setPref('panel', id);
  if (id !== 'wb') { S.wb.hover = null; if (S.prefs.mode === 'wb') setPref('mode', S.wb.prevMode || 'delta'); return; }
  wbStart();
}
// Start on a point the chart is already showing.
function wbStart() {
  if (!wbOpen()) return;
  const v = viewGoal(), { row } = wbTarget(), near = S.sel && S.sel.hi >= v.x0 && S.sel.lo <= v.x1 ? (S.sel.lo + S.sel.hi) / 2 : (v.x0 + v.x1) / 2;
  if (wbPart() === 'high' || wbPart() === 'low' || (row >= v.x0 && row <= v.x1)) return;
  if (wbPart() === 'fine') finePick(Math.max(grid().first + 1, fineNear(near))); else wbPickNear(near);   // not black, which is locked
}
// Another tab stays at the same place in the table: 220-point and 877-point keep their pick if the 22-point level
// reaches it, and pick the same rows as each other.
function wbSetTab(id) {
  if (id === S.prefs.wbTab) return;
  const t = wbTarget(), from = wbPart(), was = from === 'fine' ? [pick().at, pick().lo, pick().hi].map(gRow) : null;
  if (id === '2' && S.wb.k > 2) S.wb.k = 0;
  setPref('wbTab', id);
  const to = wbPart();
  if (from === 'fine' && to === 'point') wbPickNear(t.row);
  else if (from === 'fine' && to === 'fine') {
    const [at, lo, hi] = was.map(fineNear);
    finePick(lo === hi ? at : at === lo ? lo : at === hi ? hi : lo, at === hi && lo !== hi ? lo : hi);
  } else if (from === 'point' && to === 'fine') { const r = gRow(pick().at); if (r <= t.lo || r >= t.hi) finePick(fineNear(t.row)); }
  if (id !== '2') wbReveal();
}
function wireWB() {
  $('ed-panels').addEventListener('click', e => { const b = e.target.closest('button[data-panel]'); if (b) setPanel(b.dataset.panel); });
  $('ed-wbtabs').addEventListener('click', e => { const b = e.target.closest('button[data-wbtab]'); if (b) wbSetTab(b.dataset.wbtab); });
  $('ed-wblevel').addEventListener('change', e => { wbPick(+e.target.value); e.target.blur(); });
  $('ed-wbmove').addEventListener('click', e => { const b = e.target.closest('button[data-wbmove]'); if (b) wbStep(+b.dataset.wbmove, e.shiftKey); });
  const lv = $('ed-wbfinelv');
  lv.addEventListener('change', () => {
    const m = lv.value.trim().match(/^(\d+)(?:\s*[-–−. ]+\s*(\d+))?$/), a = m && +m[1], b = m && m[2] !== undefined ? +m[2] : a, g = grid();
    if (!m || Math.min(a, b) < g.first || Math.max(a, b) > g.last) { note(`"${lv.value}" isn't a video ${g.unit}: type ${g.first} to ${g.last}, or a range such as ${g.per === 4 ? '40-60' : '160-240'}`, 'bad'); renderSoon(); return; }
    if (a !== b && !advRanges()) note(`Picked ${g.unit} ${a}. To move several at once, turn on ⚙ Chart → Advanced → Level ranges.`);
    finePick(a, b);
  });
  lv.addEventListener('input', () => fitLevelBox(lv));
  lv.addEventListener('focus', () => lv.select());
  lv.addEventListener('keydown', e => {
    const d = { ArrowUp: 1, ArrowDown: -1 }[e.key];
    if (e.key === 'Enter') lv.blur();
    else if (e.key === 'Escape') { const f = pick(); lv.value = f.lo === f.hi ? f.lo : `${f.lo}-${f.hi}`; lv.blur(); }
    else if (d) { e.preventDefault(); wbStep(d); lv.value = pick().at; }
    e.stopPropagation();
  });
  $('ed-wbspread').addEventListener('click', e => { const b = e.target.closest('button[data-spread]'); if (b) setSpread(+b.dataset.spread); });
  $('ed-wbunlock').onclick = () => { S.wb.black = !S.wb.black; note(S.wb.black ? 'Black (level 16, code 64) is unlocked until you lock it or reload the page' : 'Black (level 16, code 64) is locked'); renderSoon(); };
  $('ed-wbtovideo').onclick = () => { S.prefs.mapping = 'video'; mapChanged(); note('Input signal: video range'); };
  $('ed-wbresetfine').onclick = () => { $('ed-wbresetmenu').open = false; wbCommit(W.clearFine(wbNow(), null, null, gridKey()), `WB ${grid().name} reset`); };
  const box = $('ed-wb'), of = e => { const el = e.target.closest('.wbs'); return el && { part: el.dataset.part, k: +el.dataset.k }; };
  const focus = s => { S.wb.k = s.k; if (s.part === 'high' || s.part === 'low') S.wb.part = s.part; renderSoon(); };
  box.addEventListener('pointerdown', e => { const s = of(e); if (!s) return; focus(s); if (e.target.type === 'range') S.run = null; });   // each drag is its own step
  box.addEventListener('focusin', e => { const s = of(e); if (s) focus(s); });
  box.addEventListener('input', e => {
    const s = of(e);
    if (!s || e.target.type !== 'range') return;
    const st = wbStepUnits(s.part, s.k);
    wbSet(s.part, s.k, Math.round(Number(e.target.value) / st) * st);
  });
  box.addEventListener('click', e => { const s = of(e), b = e.target.closest('button[data-d]'); if (s && b) wbNudge(s.part, s.k, +b.dataset.d, e.shiftKey ? 10 : 1); });
  box.addEventListener('dblclick', e => { const s = of(e); if (s && e.target.closest('.wbn')) wbSet(s.part, s.k, 0); });
  const typed = (s, inp) => {
    const text = inp.value.trim().replace(/[−–]/g, '-').replace(',', '.'), v = Number(text);
    if (inp.value === clicks(wbValue(wbNow(), s.part, s.k))) return;   // not changed: keep what rounding hides
    if (!text || !Number.isFinite(v)) { note(`"${inp.value}" isn't a number of clicks`, 'bad'); renderSoon(); return; }
    S.run = null; wbSet(s.part, s.k, v * W.UNIT);
  };
  box.addEventListener('keydown', e => {
    const s = of(e);
    if (!s) return;
    const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (e.target.type === 'range' && d && !e.metaKey && !e.ctrlKey) { e.preventDefault(); e.stopPropagation(); wbNudge(s.part, s.k, d, e.shiftKey ? 10 : 1); }
    else if (e.target.type === 'text') {
      if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
      else if (e.key === 'Escape') { e.target.value = clicks(wbValue(wbNow(), s.part, s.k)); e.target.blur(); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); typed(s, e.target); wbNudge(s.part, s.k, d, e.shiftKey ? 10 : 1); e.target.value = clicks(wbValue(wbNow(), s.part, s.k)); }
      e.stopPropagation();
    }
  });
  box.addEventListener('change', e => { const s = of(e); if (s && e.target.type === 'text') typed(s, e.target); });
  $('ed-wbstep').addEventListener('click', e => { const b = e.target.closest('button[data-wbstep]'); if (b) wbSetStep(b.dataset.wbstep); });
  $('ed-wbshape').addEventListener('click', e => { const b = e.target.closest('button[data-wbshape]'); if (b) wbShape(b.dataset.wbshape); });
  $('ed-wbbypass').onclick = wbBypass;
  for (const b of $('ed-ba').children) b.onclick = () => setBefore(b.dataset.ba === '1');
  $('ed-beforeback').onclick = () => setBefore(false); $('ed-wbapply').onclick = () => { $('ed-wbresetmenu').open = false; wbApply(); };
  $('ed-wbreset').onclick = () => { $('ed-wbresetmenu').open = false; wbReset(false); };
  $('ed-wbresetall').onclick = () => { $('ed-wbresetmenu').open = false; wbReset(true); };
  $('ed-wbadd').onclick = wbAdd; $('ed-wbremove').onclick = wbRemove;
  $('ed-wbrow').addEventListener('change', e => wbMoveTo(e.target.value === '' ? NaN : Number(e.target.value)));
  $('ed-wbrow').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); e.stopPropagation(); });
  $('ed-wblg').onclick = () => { $('ed-wbplacemenu').open = false; wbPlace(false); };
  $('ed-wbinput').onclick = () => { $('ed-wbplacemenu').open = false; wbPlace(true); };
  $('ed-wbinstead').onclick = () => { const f = wbInstead(); if (f) f(); };
  const temp = () => { $('ed-wbtempname').textContent = tempName(Number($('ed-wbtemp').value)); };
  $('ed-wbtemp').addEventListener('input', temp); temp();
  $('ed-wbload').onclick = loadLGTable;
}

// ---------------------------------------------------------------- history navigation

function moved(from, what) {
  S.run = null; S.flip = null; S.ver++;
  const a = rootOf(from), b = rootOf(S.hist.current);
  if (S.live.on && a && b && a.id !== b.id) pauseLive('you moved to a different loaded LUT; start it again to upload that one');
  const h = S.hist.head, f = S.hist.get(from), nm = n => `${n.name ? `★ ${n.name} — ` : ''}${n.label}`;
  note(what === 'Undo' && f ? `Undid ${f.label}` : what === 'Redo' ? `Redid ${nm(h)}` : `${what}: ${nm(h)}`);
  saveSoon(); scheduleLive(); renderSoon();
}
function undo() {
  if (S.stroke) return;
  const from = S.hist.current;
  if (!S.hist.undo()) return note('Nothing to undo: this is where the loaded LUT started.');
  moved(from, 'Undo');
}
function redo() {
  if (S.stroke) return;
  const from = S.hist.current;
  if (!S.hist.redo()) return note('Nothing to redo.');
  moved(from, 'Redo');
}
function jumpTo(id, what = 'Went to') {
  const from = S.hist.current;
  if (from === id || !S.hist.jump(id)) return;
  moved(from, what);
}
async function saveState(name) {
  const n = S.hist.head;
  if (!n) return;
  const count = [...S.hist.nodes.values()].filter(x => x.name).length;
  if (name === undefined || name === null) {
    name = await App.ask({ title: 'Save state', text: 'A name for the current state, so it is easy to find, compare against or upload later.', input: n.name || `State ${count + 1}`, ok: '★ Save' });
    if (name === null) return;
  }
  name = String(name).trim() || `State ${count + 1}`;
  S.hist.name(n.id, name);
  S.run = null; S.ver++; saveSoon();
  note(`Saved state ★ ${name}`, 'ok');
  renderSoon();
}

// ---------------------------------------------------------------- loading + export

function load(words, label, meta = {}) {
  S.run = null; S.flip = null;
  S.hist.add(words, { parent: null, kind: 'load', label, meta });
  if (S.live.on) pauseLive('a different LUT was loaded; start it again to upload that one');
  if (!S.sel && wbOpen()) wbStart();
  if (!S.sel) select({ lo: 0, hi: 0, anchor: 0, code: null }, { reveal: false, wb: false });
  after(null, `Loaded ${label}`);
}
function loadRecord(rec, what) {
  let w;
  try { w = E.wordsFromBase64(rec.data); } catch (e) { note(`${what}: ${e.message}`, 'bad'); return; }
  if (S.hist.size && E.wordsEqual(w, cur())) { note(`The current state already equals this ${what}.`); return; }
  // Already in the history (an earlier load, an uploaded edit, a backup): go there instead of adding a copy.
  const id = S.hist.find(w);
  if (id !== null) { jumpTo(id, `Went to the state equal to this ${what}`); return; }
  load(w, `${what} · ${L.pictureModeName(rec.pictureMode) || 'active mode'} · ${when(rec.at)}`, { mode: rec.pictureMode || null, at: rec.at });
}
async function readTVNow() {
  if (!App.connected) { note('Connect to the TV first (at the top).', 'bad'); return null; }
  if (App.busy) { note('The TV is busy; try again in a moment.'); return null; }
  note('Reading the TV…');
  const rec = await App.read();
  if (!rec) note(App.readCancelled ? 'Read cancelled: nothing was read.' : 'Could not read the TV (see the log).', App.readCancelled ? '' : 'bad');
  return rec;
}
async function loadFromTV(fresh) {
  if (!fresh) {
    if (!App.lastRead) { note('No TV read yet: press Read TV.'); return; }
    loadRecord(App.lastRead, 'TV read');
    return;
  }
  const wasEmpty = !S.hist.size, rec = await readTVNow();
  if (rec && !wasEmpty) loadRecord(rec, 'TV read');
}
async function loadUnity() {
  if (!(await askText('Load unity (identity)?\nEvery row becomes the identity value. Uploading it replaces whatever calibration the TV has (the TV\'s LUT is still backed up first). Use it only if you mean to start from identity.', { ok: 'Load unity' }))) return;
  load(E.unityWords(), 'Unity (identity)', { unity: true });
}
function storedBackups() {
  const out = [];
  for (const k of App.store.keys('lgweblut.backup.')) {
    try {
      const j = JSON.parse(App.store.get(k));
      if (j && typeof j.data === 'string') out.push({ key: k, first: k.startsWith('lgweblut.backup.first.'), mode: j.pictureMode, at: j.at, rec: j });
    } catch { /* not ours */ }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
async function splicePreset(preset, name) {
  if (!S.hist.size) throw new Error('load the LUT to splice into first');
  const top = preset.top, blend = preset.blendRows ?? 12;
  for (let r = 0; r <= Math.min(N - 1, top + blend); r++) if (S.locks[r]) throw new Error(`row ${r} is locked; unlock rows 0–${top + blend} to splice`);
  if (!(await askText(`Splice the shadow preset "${name}"?\nRows 0–${top} come from the preset, blended over ${blend} rows into the current state.${layer() ? ' White balance stays on top of it.' : ''}\n\n⚠ A shadow preset only fits the OLED Light, contrast, black level and picture mode it was solved on. Turn off any other near-black lift, or the shadows lift twice.`, { ok: 'Splice' }))) return;
  const rows = L.shadow.spliceShadowPreset(preset, E.rowsFromWords(under())).map(r => r.map(v => Math.min(1, Math.max(0, v))));
  commitEdit({ words: E.wordsFromRows(rows), moved: 0, stuck: 0 }, `Splice shadow preset ${name} (rows 0–${top} + ${blend} blend)`);
}
async function loadFile(file) {
  let text;
  try { text = await file.text(); } catch (e) { note(`${file.name}: ${e.message}`, 'bad'); return; }
  try {
    if (/\.cube$/i.test(file.name) || /^\s*(TITLE|LUT_1D_SIZE|LUT_3D_SIZE)/m.test(text.slice(0, 4000))) {
      load(E.wordsFromRows(L.parseCube1D(text)), `File ${file.name}`, { file: file.name });
      return;
    }
    const j = JSON.parse(text);
    if (j && j.format === 'lgweblut-session') { await importSession(j, file.name); return; }
    if (j && typeof j.data === 'string') {
      load(E.wordsFromBase64(j.data), `File ${file.name}${j.pictureMode ? ` · ${L.pictureModeName(j.pictureMode)}` : ''}`, { mode: j.pictureMode || null, file: file.name });
      return;
    }
    if (j && Number.isInteger(j.top) && Array.isArray(j.rows)) { await splicePreset(j, file.name); return; }
    throw new Error('not a 1D LUT (.cube, backup .json), an editor session or a shadow preset');
  } catch (e) { note(`${file.name}: ${e.message}`, 'bad'); }
}
function stateRecord(id) {
  const n = S.hist.get(id);
  return { format: 'lgweblut-1d', at: new Date().toISOString(), label: n.name || n.label, pictureMode: modeOf(id),
           command: 'GET_1D_DPG_DATA', dataType: 'unsigned integer16', dataCount: 3 * N, data: E.wordsToBase64(n.words) };
}
const fileStem = id => `lg-1d-${(modeOf(id) || 'edit')}-${App.stampOf(Date.now())}`;
function exportCube(id = S.hist.current) {
  const n = S.hist.get(id);
  App.download(`${fileStem(id)}.cube`, L.cube1DText(E.rowsFromWords(n.words), `LG 1D ${n.name || n.label}`), 'text/plain');
}
function exportJSON(id = S.hist.current) { App.download(`${fileStem(id)}.json`, JSON.stringify(stateRecord(id), null, 2), 'application/json'); }

// ---------------------------------------------------------------- TV: reads, uploads, live, A/B

// A TV table's words, or null if the editor can't hold it (not 3072 words, or a word above 32767).
const tvWords = b64 => { try { return E.wordsFromBase64(b64); } catch { return null; } };

App.on('read', rec => {
  let w;
  try { w = E.wordsFromBase64(rec.data); } catch (e) { note(`TV read not usable: ${e.message}`, 'bad'); return; }
  S.tv = { words: w, at: rec.at, mode: rec.pictureMode || null, unverified: false };
  if (!S.ready) { S.pendingRead = rec; return; }   // the autosaved session isn't restored yet
  onTVRead(rec, w);
});
function onTVRead(rec, w) {
  const label = `TV read · ${L.pictureModeName(rec.pictureMode) || 'active mode'} · ${when(rec.at)}`;
  if (!S.hist.size) { load(w, label, { mode: rec.pictureMode || null, at: rec.at }); return; }
  const id = S.hist.find(w);
  if (id !== null) S.hist.record('read', { id, mode: rec.pictureMode || null });
  else S.hist.add(w, { parent: null, kind: 'tv', label, meta: { mode: rec.pictureMode || null, at: rec.at }, select: false });
  S.ver++; saveSoon();
  const d = E.diffSummary(w, cur());
  note(d.rows ? `TV read: it differs from the current state in ${plural(d.rows, 'row')} (${rowsText(d.first, d.last)}). File ▾ → Last TV read to edit what's on the TV.` : 'TV read: it matches the current state.', d.rows ? '' : 'ok');
  renderSoon();
}
App.on('connection', on => { if (!on) pauseLive('the TV disconnected'); renderSoon(); });
App.on('cal', info => {
  if (!info.open && S.live.on) { S.live.on = false; clearTimeout(S.live.timer); note(`Continuous upload stopped: ${info.reason || 'calibration mode closed'}.`, info.reason === 'Stop pressed' ? '' : 'bad'); }
  renderSoon();
});
let lastTouch = 0;
function touchLive() { if (S.live.on && Date.now() - lastTouch > 1000) { lastTouch = Date.now(); App.touchCal(); } }
App.on('busy', b => { renderSoon(); if (!b && S.live.again) scheduleLive(100); });
App.on('storage-error', e => {
  if (e && e.key === KEY_SESSION) {
    S.saved.error = e.message;
    note('Autosave failed: this browser\'s storage is full. Export the session (Session, next to the editor title), then compact the history.', 'bad');
    renderSoon();
  }
});

// Upload questions: say when the table didn't come from a TV or a file, and when white balance is left out.
function originText(node) {
  const r = rootOf(node.id), m = (r && r.meta) || {}, out = [];
  if (m.unity) out.push('', '⚠ This state started from unity (identity), not from a TV read or a file.');
  if (m.lgTable) out.push('', "⚠ This state started from LG's own table as worked out here, not from a TV read or a file.");
  if (node.layer && !node.layer.wb.on) out.push('', 'White balance is turned off: the table without it is uploaded.');
  return out;
}
function confirmText(node, mode, chosen) {
  const lines = [`Upload "${node.name || node.label}" to the ${mode} 1D LUT?`, ''];
  if (chosen) lines.push(`⚠ This TV doesn't report its picture mode; ${mode} is the one picked at the top. Check the TV is showing ${mode}: otherwise another mode's LUT is overwritten, with no backup.`, '');
  if (S.tv) {
    const d = E.diffSummary(S.tv.words, node.words);
    lines.push(d.rows ? `It differs from what the editor last saw on the TV in ${plural(d.rows, 'row')} (${rowsText(d.first, d.last)}${peakText(d)}).` : 'It is the same as what the editor last saw on the TV.');
  } else lines.push("The editor hasn't seen the TV's LUT yet.");
  const m = modeOf(node.id);
  if (m && m !== mode) lines.push('', `⚠ This state was loaded from ${m}; the TV is in ${mode}.`);
  lines.push(...originText(node));
  lines.push('', "The TV's current LUT is read and kept as a backup first.");
  return lines.join('\n');
}

// Upload a history state. Returns true when it was uploaded and the read-back matched.
async function uploadNode(id, { live = false, flip = false } = {}) {
  const node = S.hist.get(id);
  if (!node) return false;
  if (!App.connected) { note('Connect to the TV first (at the top).', 'bad'); return false; }
  if (!App.canWrite) { note(App.NO_WRITE, 'bad'); return false; }
  if (App.busy) { note('The TV is busy; try again in a moment.'); return false; }
  const words = node.words.slice(), rows = E.rowsFromWords(words), data = E.wordsToBase64(words);
  if (L.upload1DBody(rows).data !== data) { note('Internal check failed: the encoded table differs from the editor state. Nothing was sent.', 'bad'); return false; }
  const expect = S.tv ? S.tv.words : null, label = node.name || node.label;
  S.uploading = id; renderSoon();
  const res = await App.uploadRows(rows, {
    label,
    confirm: live || flip ? null : (mode, source) => askText(confirmText(node, mode, source === 'chosen'), { ok: 'Back up, then upload' }),
    check: async backup => {
      let bw;
      try { bw = E.wordsFromBase64(backup.data); } catch (e) { return `the backup isn't readable (${e.message})`; }
      if (live && S.live.mode && backup.pictureMode !== S.live.mode) return `the picture mode changed to ${L.pictureModeName(backup.pictureMode)}`;
      if (expect && !E.wordsEqual(bw, expect)) {
        if (live || flip) return 'the TV LUT changed outside the editor (it is kept as a backup state)';
        if (!(await askText("The TV's LUT changed since the editor last saw it\nAnother tool, or a picture reset? What the TV held has been kept as a backup state.\n\nUpload anyway?", { ok: 'Upload anyway' }))) return 'cancelled: the TV had changed';
      }
      return true;
    },
  });
  S.uploading = null;
  let backupId = null;
  const bw = res.backup ? tvWords(res.backup.data) : null;   // null also when the editor can't hold it (it is still saved)
  if (bw) {
    const outside = expect && !E.wordsEqual(bw, expect);
    backupId = S.hist.find(bw);
    if (backupId === null) {
      backupId = S.hist.add(bw, { parent: null, kind: 'tv', select: false, meta: { mode: res.backup.pictureMode, at: res.backup.at },
        label: `TV before upload · ${L.pictureModeName(res.backup.pictureMode)} · ${when(res.backup.at)}${outside ? ' (changed outside the editor)' : ''}` }).id;
    }
    S.tv = { words: bw, at: res.backup.at, mode: res.backup.pictureMode, unverified: false };
  }
  if (res.cancelled) { note('Upload cancelled: nothing was read or written.'); renderSoon(); return false; }
  const ev = { id, backup: backupId, mode: res.mode, live: live || undefined, flip: flip || undefined };
  if (res.aborted || !res.ok) {
    const why = res.aborted || res.error;
    S.hist.record('upload', { ...ev, ok: false, aborted: res.aborted ? true : undefined, error: why });
    S.ver++; saveSoon();
    if (live) pauseLive(why);
    note(`${live ? 'Continuous upload stopped. ' : ''}${res.aborted ? 'Upload stopped before writing anything' : 'Upload failed'}: ${why}`, 'bad');
    renderSoon();
    return false;
  }
  const why = res.verified ? undefined : res.mismatch || `the read-back failed (${res.verifyError || 'unknown'})`;
  S.hist.record('upload', { ...ev, ok: true, verified: res.verified, error: why });
  const aw = res.after ? tvWords(res.after.data) : null;
  S.tv = aw ? { words: aw, at: res.after.at, mode: res.after.pictureMode, unverified: false }
    : { words, at: new Date().toISOString(), mode: res.mode, unverified: true };
  S.ver++; saveSoon();
  if (res.verified) note(`${live ? 'Continuous: ' : flip ? 'A/B: ' : ''}uploaded and verified → ${res.mode} · ${label}`, 'ok');
  else {
    if (live) pauseLive(why);
    note(`${live ? 'Continuous upload stopped. ' : ''}Uploaded, but ${why}.`, 'bad');
  }
  renderSoon();
  return res.verified;
}
function uploadCurrent() {
  if (!S.hist.size) return;
  if (S.live.on) { note('Continuous upload is on: changes upload by themselves.'); return; }
  uploadNode(S.hist.current);
}

const liveTarget = () => (showingBefore() ? S.before.id : S.hist.current);
function scheduleLive(delay = 150) {
  if (!S.live.on) return;
  touchLive();
  clearTimeout(S.live.timer);
  S.live.timer = setTimeout(liveTick, delay);
}
async function liveTick() {
  if (!S.live.on || S.stroke) return;
  if (S.live.busy || App.busy) { S.live.again = true; return; }
  const id = liveTarget(), w = S.hist.words(id);
  if (!w || (S.tv && !S.tv.unverified && E.wordsEqual(w, S.tv.words))) { renderSoon(); return; }
  S.live.busy = true; S.live.again = false; renderSoon();
  try { await liveWrite(id); }
  finally { S.live.busy = false; }
  if (S.live.on && (S.live.again || liveTarget() !== id)) scheduleLive(30);
  renderSoon();
}
// One write inside the calibration session (no backup read, no CAL_START: those happened when live started).
async function liveWrite(id) {
  const node = S.hist.get(id);
  if (!node) return false;
  const words = node.words.slice(), rows = E.rowsFromWords(words), data = E.wordsToBase64(words);
  if (L.upload1DBody(rows).data !== data) { pauseLive('internal check failed: the encoded table differs from the editor state; nothing was sent'); return false; }
  S.uploading = id; renderSoon();
  const res = await App.calWrite(rows, { label: node.name || node.label });
  S.uploading = null;
  const ev = { id, backup: S.live.backup, mode: res.mode, live: true };
  if (!res.ok) {
    S.hist.recordLive({ ...ev, ok: false, aborted: res.aborted ? true : undefined, error: res.aborted || res.error });
    S.ver++; saveSoon(); renderSoon();
    return false;   // the session has ended; the 'cal' event says why
  }
  S.hist.recordLive({ ...ev, ok: true, verified: res.verified, error: res.verified ? undefined : res.error });
  S.tv = { words, at: new Date().toISOString(), mode: res.mode, unverified: !res.verified };
  S.ver++; saveSoon(); renderSoon();
  return res.verified;
}
async function toggleLive() {
  if (S.live.on) { pauseLive(null); return; }
  if (!S.hist.size) return;
  if (!App.connected) { note('Connect to the TV first (at the top).', 'bad'); return; }
  if (!App.canWrite) { note(App.NO_WRITE, 'bad'); return; }
  if (App.busy) { note('The TV is busy; try again in a moment.'); return; }
  App.setCalIdle(S.prefs.calIdle * 60000);
  // Calibration mode already on (the switch at the top): write into that session. Stopping leaves it on.
  if (App.cal.open) {
    Object.assign(S.live, { on: true, used: true, mode: App.cal.mode, ownsCal: false, beforeOk: false }); S.flip = null; S.before = null;
    note(`Continuous upload: every change is written to ${L.pictureModeName(App.cal.mode)} as you make it.`, 'ok');
    scheduleLive(30); renderSoon(); return;
  }
  const expect = S.tv ? S.tv.words : null;
  const res = await App.startCalSession({
    confirm: (mode, source) => {
      const lines = [App.practice ? `Continuous upload to the Practice TV (${L.pictureModeName(mode)})?` : `Start continuous upload on ${L.pictureModeName(mode)}?`, '',
        ...(App.practice ? ['Only the simulated TV in this page changes: no real TV is connected and nothing is sent anywhere. Continuous upload is the best way to try it: edit, and watch the simulated screen above the chart change.', ''] : []),
        'Continuous upload keeps the TV in calibration mode and writes every change as you make it. The TV shows its "calibration start" banner once; after that each change lands in a fraction of a second with no banner.',
        ...(App.practice ? [''] : [`The TV stays in calibration mode until you press Stop continuous upload, or after ${S.prefs.calIdle} min with no activity. If the page closes or crashes, the next connect ends it.`, '']),
        `Don't change the picture mode while it is on: the TV would keep writing to ${L.pictureModeName(mode)} while showing another mode. Every write is checked first, and it stops if the screen changed.`, ''];
      if (source === 'chosen') lines.push(`⚠ This TV doesn't report its picture mode; ${mode} is the one picked at the top. Check the TV is showing it.`, '');
      if (S.tv) {
        const d = E.diffSummary(S.tv.words, cur());
        lines.push(d.rows ? `The current state differs from the TV in ${plural(d.rows, 'row')} (${rowsText(d.first, d.last)}${peakText(d)}): it is written right away.` : 'The current state matches the TV.');
      } else lines.push("The editor hasn't seen the TV's LUT yet; the current state is written right away.");
      const m = modeOf(S.hist.current);
      if (m && m !== mode) lines.push('', `⚠ This state was loaded from ${m}; the TV is in ${mode}.`);
      lines.push(...originText(S.hist.head));
      if (!App.practice) lines.push('', "The TV's current LUT is read and kept as a backup first.");
      return askText(lines.join('\n'), { ok: '● Start continuous upload' });
    },
    check: backup => {
      let bw;
      try { bw = E.wordsFromBase64(backup.data); } catch (e) { return `the backup isn't readable (${e.message})`; }
      if (expect && !E.wordsEqual(bw, expect)) return 'the TV LUT changed since the editor last saw it (it is kept as a backup state): load it or check the current state, then start continuous upload again';
      return true;
    },
  });
  const bw = res.backup ? tvWords(res.backup.data) : null;
  if (bw) {
    let backupId = S.hist.find(bw);
    if (backupId === null) {
      backupId = S.hist.add(bw, { parent: null, kind: 'tv', select: false, meta: { mode: res.backup.pictureMode, at: res.backup.at },
        label: `TV before continuous upload · ${L.pictureModeName(res.backup.pictureMode)} · ${when(res.backup.at)}` }).id;
    }
    S.tv = { words: bw, at: res.backup.at, mode: res.backup.pictureMode, unverified: false };
    S.live.backup = backupId;
    S.ver++; saveSoon();
  }
  if (res.cancelled) { note('Continuous upload stays off.'); renderSoon(); return; }
  if (!res.ok) { note(`Continuous upload didn't start: ${res.aborted || res.error}`, 'bad'); renderSoon(); return; }
  S.live.on = true; S.live.used = true; S.live.mode = res.mode; S.live.ownsCal = true; S.live.beforeOk = false; S.flip = null; S.before = null;
  note(App.practice ? `Continuous upload to the Practice TV (${L.pictureModeName(res.mode)}): every change shows on the simulated screen as you make it. No real TV is involved.`
    : `Continuous upload: calibration mode is on for ${L.pictureModeName(res.mode)}; every change is written as you make it. Stop it when you're done.`, 'ok');
  scheduleLive(30); renderSoon();
}
function pauseLive(reason) {
  if (!S.live.on) return;
  S.live.on = false; clearTimeout(S.live.timer);
  const ends = S.live.ownsCal !== false;   // a session the switch at the top opened stays on
  note(reason ? `Continuous upload stopped: ${reason}.` : ends ? 'Continuous upload stopped (CAL_END sent).' : 'Continuous upload stopped. Calibration mode is still on.', reason ? 'bad' : '');
  if (App.cal.open && (ends || reason)) App.endCalSession(reason || 'Stop pressed');
  renderSoon();
}
async function flipAB() {
  if (S.live.on) { note('Stop continuous upload to flip A/B.'); return; }
  const a = S.hist.current, c = cmpInfo();
  let b = c ? c.id : null;
  if (c && b === null) b = S.hist.add(c.words, { parent: null, kind: 'tv', label: `TV state · ${S.tv && S.tv.mode || ''}`, select: false }).id;
  if (b === null || b === a || E.wordsEqual(S.hist.words(b), S.hist.words(a))) { note('A/B needs a compare state that differs from the current one (pick one under Compare).'); return; }
  if (!S.flip || S.flip.a !== a || S.flip.b !== b) {
    const bn = S.hist.get(b);
    if (!(await askText(`A/B flip\nUploads B (compare: ${bn.name || bn.label}) and A (the current state) in turn, each with a backup first.\n\nStart with B?`, { ok: 'Upload B' }))) return;
    S.flip = { a, b, showing: S.tv && E.wordsEqual(S.tv.words, S.hist.words(a)) ? 'a' : null };
  }
  const next = S.flip.showing === 'b' ? 'a' : 'b';
  const ok = await uploadNode(next === 'a' ? a : b, { flip: true });
  if (ok && S.flip) S.flip.showing = next;
  renderSoon();
}

// ---------------------------------------------------------------- session: autosave, export, import

function sessionObj() {
  const locks = [];
  for (let r = 0; r < N; r++) if (S.locks[r]) locks.push(r);
  return { format: 'lgweblut-session', version: 1, savedAt: new Date().toISOString(), history: S.hist.serialize(), locks, cmp: S.cmp, cmpV: 2 };
}
function applySession(obj) {
  if (!obj || obj.format !== 'lgweblut-session' || obj.version !== 1) throw new Error('not an editor session (or a newer version)');
  const h = L.History.deserialize(obj.history), locks = new Uint8Array(N);
  for (const r of obj.locks || []) if (Number.isInteger(r) && r >= 0 && r < N) locks[r] = 1;
  pauseLive('the session changed');
  S.hist = h; S.locks = locks; S.lockVer++;
  S.cmp = (obj.cmp === 'tv' && obj.cmpV === 2) || (Number.isInteger(obj.cmp) && h.get(obj.cmp)) ? obj.cmp : 'start';
  S.before = null; S.sel = null; S.run = null; S.flip = null; S.ver++; S.tl.follow = true;
}
function saveSoon() { clearTimeout(S.saved.timer); S.saved.timer = setTimeout(saveNow, 700); }
function saveNow() {
  clearTimeout(S.saved.timer);
  if (!S.hist.size) return;
  let text = JSON.stringify(sessionObj());
  if (text.length > 2500000) {
    const n = S.hist.compact(typeof S.cmp === 'number' ? [S.cmp] : []);
    text = JSON.stringify(sessionObj());
    note(`The autosave got big, so the history was compacted (${plural(n, 'state')} nothing pointed at were dropped).`);
  }
  S.saved.error = null;
  App.store.set(KEY_SESSION, text);
  S.saved.at = Date.now(); S.saved.size = text.length;
  renderSoon();
}
function exportSession() { saveNow(); App.download(`lg-1d-session-${App.stampOf(Date.now())}.json`, JSON.stringify(sessionObj()), 'application/json'); }
async function importSession(obj, name) {
  const h = L.History.deserialize(obj.history);   // validate before asking
  if (S.hist.size && !(await askText(`Replace the current session?\nThe current one (${plural(S.hist.size, 'step')}) is replaced by ${name} (${plural(h.size, 'step')}). Export the current one first if you want to keep it.`, { ok: 'Replace', danger: true }))) return;
  applySession(obj);
  saveNow(); $('ed-resume').hidden = true;
  note(`Imported session ${name}: ${plural(S.hist.size, 'step')}.`, 'ok');
  renderSoon();
}
async function newSession() {
  if (!(await askText(`Start a new, empty session?\nThe current one (${plural(S.hist.size, 'step')}) is removed from this browser. Export it first to keep it.`, { ok: 'Start new', danger: true }))) return;
  pauseLive('new session');
  S.hist = new L.History(); S.locks = new Uint8Array(N); S.lockVer++; S.cmp = 'tv';
  S.sel = null; S.run = null; S.flip = null; S.ver++;
  App.store.remove(KEY_SESSION);
  S.saved.at = null; S.saved.size = 0; $('ed-resume').hidden = true;
  note('New session: load a LUT to start.');
  renderSoon();
}
async function compactHistory() {
  const before = S.hist.size;
  if (!(await askText('Compact the history?\nKeeps the current state, every save state, every uploaded or backed-up state and the states leading to them; drops other branches.', { ok: 'Compact' }))) return;
  S.hist.compact(typeof S.cmp === 'number' ? [S.cmp] : []);
  S.ver++; S.tl.follow = true; saveNow();
  note(`Compacted: ${plural(before - S.hist.size, 'state')} dropped, ${S.hist.size} kept.`);
}

// ---------------------------------------------------------------- rendering

let raf = 0;
// Keep a pressed control under the finger (roon, 2026-12-12: tapping Luminance + fast, a note growing above it scrolled
// the + away). For 2 s after the last press, each frame the page scrolls by however far the control moved; a drag or
// wheel by the person ends it. Safari has no CSS scroll anchoring, so it is done here.
const PIN = { el: null, top: 0, until: 0, raf: 0 };
function pinTick() {
  PIN.raf = 0;
  const el = PIN.el;
  if (!el || Date.now() > PIN.until || !el.isConnected || !el.offsetParent) { PIN.el = null; return; }
  const d = el.getBoundingClientRect().top - PIN.top;
  if (Math.abs(d) >= 1) (document.scrollingElement || document.documentElement).scrollTop += d;
  PIN.raf = requestAnimationFrame(pinTick);
}
function pinStart(e) {
  const el = e.target.closest && e.target.closest('#editor button, #editor input[type=range], #editor .seg');
  if (!el || el.closest('.menu-body, #ed-cmpview, dialog')) return;
  if (PIN.el !== el) { PIN.el = el; PIN.top = el.getBoundingClientRect().top; }
  PIN.until = Date.now() + 2000;
  if (!PIN.raf) PIN.raf = requestAnimationFrame(pinTick);
}
document.addEventListener('pointerdown', pinStart, true);
document.addEventListener('click', pinStart, true);
let pinY = 0;   // a thumb resting on + wobbles a little: only a real drag (> 10 px) lets go
document.addEventListener('touchstart', e => { pinY = e.touches[0].clientY; }, { passive: true, capture: true });
document.addEventListener('touchmove', e => { if (Math.abs(e.touches[0].clientY - pinY) > 10 && !e.target.closest('input[type=range]')) PIN.el = null; }, { passive: true, capture: true });
document.addEventListener('wheel', () => { PIN.el = null; }, { passive: true, capture: true });
document.addEventListener('keydown', e => { if (e.key === 'PageUp' || e.key === 'PageDown' || e.key === ' ') PIN.el = null; }, true);

function renderSoon() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); }
function theme() {
  const cs = getComputedStyle(document.documentElement), v = n => cs.getPropertyValue(n).trim();
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  return {
    fg: v('--fg'), muted: v('--muted'), bg: v('--bg'), line: v('--line'), accent: v('--accent'), bad: v('--bad'), ok: v('--ok'),
    sel: dark ? '78,161,255' : '0,113,227', lock: dark ? 'rgba(255,170,60,.18)' : 'rgba(255,150,0,.15)',
    head: dark ? 'rgba(255,255,255,.045)' : 'rgba(0,0,0,.04)', amber: '#d99a00', orange: '#e8661a', purple: '#9b59b6', blue: '#3b7dd8', gold: '#e2b400',
    same: dark ? 'rgba(170,175,185,.75)' : 'rgba(110,115,125,.7)', small: '#4a8fd8', big: '#a06cc8',
  };
}
function fitCanvas(cv) {
  const dpr = window.devicePixelRatio || 1, w = Math.max(1, cv.clientWidth), h = Math.max(1, cv.clientHeight);
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h };
}
const xOf = (row, w) => PAD.l + (row - S.prefs.view.x0) / (S.prefs.view.x1 - S.prefs.view.x0) * (w - PAD.l - PAD.r);
const rowAtX = (px, w) => S.prefs.view.x0 + (px - PAD.l) / (w - PAD.l - PAD.r) * (S.prefs.view.x1 - S.prefs.view.x0);
function niceStep(span, count) {
  const raw = span / Math.max(count, 1), p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}
function chartMode() { return S.prefs.mode === 'ref' && !cmpInfo() ? 'delta' : S.prefs.mode; }
function seriesVal(words, c, r, ref, mode) {
  const v = words[c * N + r], k = unitK();
  if (mode === 'value') return v * k;
  if (mode === 'step') return r ? (v - words[c * N + r - 1]) * k : null;
  if (mode === 'ref') return ref ? (v - ref[c * N + r]) * k : null;
  if (mode === 'wb') return (v - under()[c * N + r]) * k;
  return (v - E.identityWord(r)) * k;
}
function yRange(words, ref, r0, r1, mode) {
  let lo = Infinity, hi = -Infinity;
  const take = v => { if (v !== null && Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } };
  for (let r = r0; r <= r1; r++) {
    for (let c = 0; c < 3; c++) {
      if (!S.prefs.show[c]) continue;
      take(seriesVal(words, c, r, ref, mode));
      if (ref && mode !== 'ref' && mode !== 'wb') take(seriesVal(ref, c, r, null, mode));
    }
  }
  const k = unitK();
  if (mode !== 'value') take(0);
  if (mode === 'step') take(32 * k);
  if (lo === Infinity) { lo = 0; hi = 1; }
  const minSpan = (mode === 'value' ? 64 : mode === 'step' ? 48 : 12) * k;
  if (hi - lo < minSpan) { const m = (hi + lo) / 2; lo = m - minSpan / 2; hi = m + minSpan / 2; }
  const pad = (hi - lo) * 0.08;
  return [lo - pad, hi + pad];
}

function drawChart() {
  const cv = $('ed-chart'), { g, w, h } = fitCanvas(cv), th = theme();
  const bf = showingBefore(), cmp = cmpInfo(), words = shown(), ref = bf ? cur() : cmp ? cmp.words : null, a = an(), mode = chartMode();
  const v = S.prefs.view, r0 = Math.max(0, Math.floor(v.x0)), r1 = Math.min(N - 1, Math.ceil(v.x1));
  const [y0, y1] = S.stroke && S.stroke.yr ? S.stroke.yr : yRange(words, ref, r0, r1, mode);
  S.geo = { w, h, y0, y1 };
  const pw = w - PAD.l - PAD.r, ph = h - PAD.t - PAD.b;
  const yOf = val => PAD.t + (1 - (val - y0) / (y1 - y0)) * ph;
  const k = unitK();
  g.clearRect(0, 0, w, h);
  g.save();
  g.beginPath(); g.rect(PAD.l, PAD.t, pw, ph); g.clip();
  // headroom, locks, selection + feather weights
  if (S.map.lastRow < N - 1) { g.fillStyle = th.head; g.fillRect(xOf(S.map.lastRow + 0.5, w), PAD.t, w, ph); }
  g.fillStyle = th.lock;
  for (let r = r0; r <= r1; r++) if (S.locks[r]) g.fillRect(xOf(r - 0.5, w), PAD.t, Math.max(1, xOf(r + 0.5, w) - xOf(r - 0.5, w)), ph);
  if (wbOpen()) drawWBReach(g, w, ph, r0, r1, th);
  else if (S.sel) {
    for (const [r, wt] of E.editWeights({ lo: S.sel.lo, hi: S.sel.hi, feather: S.prefs.feather })) {
      if (r < r0 - 1 || r > r1 + 1) continue;
      g.fillStyle = `rgba(${th.sel},${(0.06 + 0.16 * wt).toFixed(3)})`;
      g.fillRect(xOf(r - 0.5, w), PAD.t, Math.max(1, xOf(r + 0.5, w) - xOf(r - 0.5, w)), ph);
    }
    if (S.sel.code) {
      const x = xOf(S.sel.code.x, w);
      g.strokeStyle = th.accent; g.lineWidth = 1.5; g.setLineDash([5, 3]);
      g.beginPath(); g.moveTo(x, PAD.t); g.lineTo(x, PAD.t + ph); g.stroke(); g.setLineDash([]);
    }
  }
  // grid
  g.strokeStyle = th.line; g.lineWidth = 1; g.globalAlpha = 0.6;
  const ys = niceStep(y1 - y0, 6), xs = Math.max(1, niceStep(v.x1 - v.x0, 10));
  for (let t = Math.ceil(y0 / ys) * ys; t <= y1; t += ys) { const y = Math.round(yOf(t)) + 0.5; g.beginPath(); g.moveTo(PAD.l, y); g.lineTo(PAD.l + pw, y); g.stroke(); }
  for (let t = Math.ceil(v.x0 / xs) * xs; t <= v.x1; t += xs) { const x = Math.round(xOf(t, w)) + 0.5; g.beginPath(); g.moveTo(x, PAD.t); g.lineTo(x, PAD.t + ph); g.stroke(); }
  g.globalAlpha = 1;
  // guides: zero / identity / identity step
  g.strokeStyle = th.muted; g.lineWidth = 1;
  if (mode === 'value') {
    g.setLineDash([6, 4]); g.beginPath(); g.moveTo(xOf(r0, w), yOf(E.identityWord(r0) * k)); g.lineTo(xOf(r1, w), yOf(E.identityWord(r1) * k)); g.stroke(); g.setLineDash([]);
  } else {
    g.beginPath(); g.moveTo(PAD.l, yOf(0)); g.lineTo(PAD.l + pw, yOf(0)); g.stroke();
    if (mode === 'step') { g.setLineDash([6, 4]); g.beginPath(); g.moveTo(PAD.l, yOf(32 * k)); g.lineTo(PAD.l + pw, yOf(32 * k)); g.stroke(); g.setLineDash([]); }
  }
  // compare curves (dashed), then the current curves
  const dense = r1 - r0 <= 220;
  const curve = (src, c, dashed) => {
    g.strokeStyle = CH_COL[c]; g.lineWidth = dashed ? 1.2 : 1.7; g.globalAlpha = dashed ? 0.5 : 1;
    g.setLineDash(dashed ? [4, 3] : []);
    g.beginPath();
    let started = false;
    for (let r = Math.max(0, r0 - 1); r <= Math.min(N - 1, r1 + 1); r++) {
      const val = seriesVal(src, c, r, ref, mode);
      if (val === null) { started = false; continue; }
      const x = xOf(r, w), y = yOf(val);
      if (started) g.lineTo(x, y); else { g.moveTo(x, y); started = true; }
    }
    g.stroke(); g.setLineDash([]);
    if (!dashed && dense) {
      g.fillStyle = CH_COL[c];
      const rad = r1 - r0 <= 80 ? 2.4 : 1.6;
      for (let r = r0; r <= r1; r++) {
        const val = seriesVal(src, c, r, ref, mode);
        if (val === null) continue;
        g.beginPath(); g.arc(xOf(r, w), yOf(val), rad, 0, 7);
        if (S.map.isUnread(r)) { g.fillStyle = th.bg; g.fill(); g.lineWidth = 1; g.stroke(); g.fillStyle = CH_COL[c]; } else g.fill();   // hollow: no code reads it
      }
    }
    g.globalAlpha = 1;
  };
  if (ref && mode !== 'ref' && mode !== 'wb') for (let c = 0; c < 3; c++) if (S.prefs.show[c]) curve(ref, c, true);
  for (let c = 0; c < 3; c++) if (S.prefs.show[c]) curve(words, c, false);
  // step flags along the top
  for (let r = r0; r <= r1; r++) {
    const f = a.flags[r];
    if (!f) continue;
    g.fillStyle = f === E.FLAG.FLAT ? th.same : f === E.FLAG.COMPRESSED ? th.small : th.big;
    const x = xOf(r, w);
    g.fillRect(x - Math.max(1, Math.min(3, pw / (r1 - r0 + 1) / 2)), PAD.t, Math.max(2, Math.min(6, pw / (r1 - r0 + 1))), 4);
  }
  if (wbPointsOpen()) drawWBHandles(g, w, ph, th);
  if (wbFineOpen()) drawFineMarks(g, w, ph, th);
  // hover
  if (S.hover && !S.stroke?.yr) {
    const x = xOf(S.hover.row, w);
    g.strokeStyle = th.fg; g.globalAlpha = 0.35; g.setLineDash([2, 3]);
    g.beginPath(); g.moveTo(x, PAD.t); g.lineTo(x, PAD.t + ph); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
  }
  g.restore();
  // axes
  g.fillStyle = th.muted; g.font = '11px -apple-system, BlinkMacSystemFont, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'middle';
  const ydp = Math.max(0, Math.min(4, -Math.floor(Math.log10(ys) + 1e-9)));
  for (let t = Math.ceil(y0 / ys) * ys; t <= y1; t += ys) g.fillText(Math.abs(t) < ys / 1e6 ? '0' : t.toFixed(ydp), PAD.l - 6, yOf(t));
  g.textAlign = 'center'; g.textBaseline = 'top';
  for (let t = Math.ceil(v.x0 / xs) * xs; t <= v.x1; t += xs) g.fillText(String(Math.round(t)), xOf(t, w), PAD.t + ph + 5);
  g.save(); g.translate(12, PAD.t + ph / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.textBaseline = 'middle';
  const unitName = S.prefs.units === 'words' ? 'words' : S.prefs.units === 'code' ? '10-bit' : '%';
  g.fillText(`${MODES.find(m => m.id === mode).label} (${unitName})`, 0, 0);
  g.restore();
  if (mode !== S.prefs.mode) { g.textAlign = 'left'; g.fillStyle = th.bad; g.fillText('nothing to compare with yet: showing Δ identity', PAD.l + 6, PAD.t + 6); }
  if (bf) {
    g.font = '600 12px -apple-system, BlinkMacSystemFont, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top';
    const t = `BEFORE  ·  dashed: After (your edits)`, tw = g.measureText(t).width;
    g.fillStyle = th.accent; g.fillRect(PAD.l + 4, PAD.t + 4, tw + 16, 20);
    g.fillStyle = '#fff'; g.fillText(t, PAD.l + 12, PAD.t + 8);
  }
}

function stripCells() {
  const bits = S.prefs.bits, v = S.prefs.view, [min, max] = S.map.levelRange(bits), out = [];
  for (let l = min; l <= max; l++) {
    const row = S.map.rowOfCode(codeOfLevel(l, bits));
    if (row >= v.x0 - 3 && row <= v.x1 + 3) out.push(l);
  }
  return out;
}
function drawStrip() {
  const cv = $('ed-strip'), { g, w, h } = fitCanvas(cv), th = theme(), bits = S.prefs.bits, m = S.map;
  g.clearRect(0, 0, w, h);
  g.font = '10px -apple-system, BlinkMacSystemFont, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'right';
  g.fillStyle = th.muted; g.fillText(bits === 8 ? '8-bit' : '10-bit', PAD.l - 6, h / 2);
  const cells = stripCells();
  if (!cells.length) return;
  const px = l => xOf(m.rowOfCode(codeOfLevel(l, bits)), w);
  // A level's cell runs halfway to its neighbours. 10-bit codes in an exact mapping are one row wide, so a row no
  // code reads shows as a gap.
  const one = m.exact && bits === 10, [minL, maxL] = m.levelRange(bits), rowL = l => m.rowOfCode(codeOfLevel(l, bits));
  const edges = l => {
    const r = rowL(l);
    if (one) return [xOf(r - 0.5, w), xOf(r + 0.5, w)];
    const a = l > minL ? r - rowL(l - 1) : rowL(l + 1) - r, b = l < maxL ? rowL(l + 1) - r : r - rowL(l - 1);
    return [xOf(r - a / 2, w), xOf(r + b / 2, w)];
  };
  const cellW = cells.length > 1 ? (px(cells[cells.length - 1]) - px(cells[0])) / (cells.length - 1) : 24;
  const steps = E.levelSteps(shown(), m, { bits, from: cells[0], to: cells[cells.length - 1] });
  g.save(); g.beginPath(); g.rect(PAD.l, 0, w - PAD.l - PAD.r, h); g.clip();
  g.textAlign = 'center';
  const gap = cellW >= 4 ? 1 : 0, sel = markSel(), isPicked = l => sel && sel.code && sel.code.bits === bits && sel.code.level === l;
  let tLo = null, tHi = null;   // touched cells, outlined as one range when they're too thin to outline each
  cells.forEach((l, i) => {
    const s = steps[i], ideal = l > minL ? (rowL(l) - rowL(l - 1)) * CW : 0;
    const ratio = s.step !== null && ideal > 0 ? s.step / ideal : null;
    // Neutral colours on purpose: an uneven step is often what the panel needs, not a mistake.
    g.fillStyle = ratio === null ? 'rgba(128,128,128,.16)' : ratio <= 0 ? 'rgba(128,134,148,.6)'
      : ratio < 0.5 ? 'rgba(74,143,216,.5)' : ratio > 2 ? 'rgba(160,108,200,.55)' : 'rgba(128,128,128,.16)';
    const [xa, xb] = edges(l), x0 = xa + gap / 2, cw = Math.max(one ? 0.6 : 1, xb - xa - gap);
    g.fillRect(x0, 3, cw + (gap || one ? 0 : 0.6), h - 6);
    const picked = isPicked(l);
    const touches = sel && !picked && rowL(l) > sel.lo - 1 && rowL(l) < sel.hi + 1;
    if (touches) { tLo ??= x0; tHi = x0 + cw; }
    if (cellW >= 6 && (picked || touches)) { g.strokeStyle = th.accent; g.lineWidth = picked ? 2 : 1; g.strokeRect(x0 + 0.5, 3.5, cw - 1, h - 7); }
  });
  if (cellW < 6 && tLo !== null) { g.strokeStyle = th.accent; g.lineWidth = 1; g.strokeRect(Math.round(tLo) + 0.5, 3.5, Math.max(1, Math.round(tHi - tLo) - 1), h - 7); }
  // Labels, best effort like an axis: every level if they fit inside the cells, else every 2nd, 5th, 10th, 20th…
  // with a tick, on a backing so they read over the colours. The picked level is always labelled.
  const widest = g.measureText(String(cells[cells.length - 1])).width;
  const inCell = cellW >= widest + 5;
  const every = inCell ? 1 : [2, 5, 10, 20, 25, 50, 100, 200, 250, 500].find(k => k * cellW >= widest + 12) || 1000;
  const pk = cells.find(isPicked), pkx = pk === undefined ? null : px(pk);
  const label = (l, x, accent) => {
    const t = String(l), tw = g.measureText(t).width + 6;
    if (!accent && (x < PAD.l || x > w - PAD.r)) return;   // its level is off the chart: no label
    const kept = Math.max(PAD.l + tw / 2, Math.min(w - PAD.r - tw / 2, x));   // keep labels whole at the edges
    if (inCell && !accent && Math.abs(kept - x) > 1) return;   // its cell is cut off: moved in, it would sit on the next one
    x = kept;
    if (!inCell || accent) {
      g.globalAlpha = accent ? 1 : 0.88; g.fillStyle = accent ? th.accent : th.bg;
      g.beginPath(); g.roundRect(x - tw / 2, h / 2 - 7, tw, 14, 3); g.fill(); g.globalAlpha = 1;
    }
    g.fillStyle = accent ? '#fff' : th.fg; g.fillText(t, x, h / 2 + 0.5);
  };
  for (const l of cells) {
    if (l % every || l === pk) continue;
    const x = px(l);
    if (!inCell && pkx !== null && Math.abs(x - pkx) < widest + 10) continue;   // would sit under the picked one's label
    if (!inCell) {   // tick at both edges, so the label sits on its level
      g.fillStyle = th.fg; g.globalAlpha = 0.55;
      g.fillRect(Math.round(x) - 0.5, 1, 1, 4); g.fillRect(Math.round(x) - 0.5, h - 5, 1, 4); g.globalAlpha = 1;
    }
    label(l, x, false);
  }
  if (pk !== undefined && (!inCell || cellW < 6)) label(pk, pkx, true);
  else if (pk !== undefined) label(pk, pkx, false);
  g.restore();
}

// Overview under the strip: the whole table in miniature, with a window on what the chart shows (a scroll bar).
const NAV_SB = 8;   // scroll bar height, at the bottom
const navGeo = w => ({ l: PAD.l, pw: w - PAD.l - PAD.r });
const navX = (row, w) => PAD.l + (row + 0.5) / N * (w - PAD.l - PAD.r);
const navRow = (px, w) => (px - PAD.l) / (w - PAD.l - PAD.r) * N - 0.5;
function drawNav() {
  const cv = $('ed-nav'), { g, w, h } = fitCanvas(cv), th = theme(), v = S.prefs.view, nv = S.nav;
  const words = cur(), cmp = cmpInfo(), ref = cmp ? cmp.words : null, cm = chartMode(), mode = cm === 'step' ? 'delta' : cm;
  const { l: L0, pw } = navGeo(w), top = 4, bot = h - NAV_SB - 7, ph = bot - top, R0 = L0 + pw;
  nv.w = w; nv.top = top; nv.bot = bot;
  g.clearRect(0, 0, w, h);
  g.font = '10px -apple-system, BlinkMacSystemFont, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'right';
  g.fillStyle = th.muted; g.fillText('All rows', L0 - 6, top + ph / 2);
  g.save(); g.beginPath(); g.rect(L0, top, pw, ph); g.clip();
  g.fillStyle = th.head; g.fillRect(L0, top, pw, ph);
  if (S.map.lastRow < N - 1) g.fillRect(navX(S.map.lastRow + 0.5, w), top, w, ph);
  g.strokeStyle = th.line; g.lineWidth = 1;
  g.fillStyle = th.muted; g.textAlign = 'left'; g.textBaseline = 'top'; g.font = '9px -apple-system, BlinkMacSystemFont, sans-serif';
  for (let r = 128; r < N; r += 128) {
    const x = Math.round(navX(r, w)) + 0.5;
    g.beginPath(); g.moveTo(x, top); g.lineTo(x, bot); g.stroke();
    if (r % 256 === 0 && pw > 360) { g.globalAlpha = 0.7; g.fillText(String(r), x + 3, top + 2); g.globalAlpha = 1; }
  }
  g.fillStyle = th.lock;
  for (let r = 0; r < N; r++) if (S.locks[r]) g.fillRect(navX(r - 0.5, w), top, Math.max(1, pw / N), ph);
  // the curves, as the chart shows them (Step is too noisy at this size: change from identity instead)
  const [y0, y1] = yRange(words, ref, 0, N - 1, mode), yOf = val => top + 3 + (1 - (val - y0) / (y1 - y0)) * (ph - 6);
  if (mode !== 'value') { g.strokeStyle = th.muted; g.globalAlpha = 0.5; g.beginPath(); g.moveTo(L0, Math.round(yOf(0)) + 0.5); g.lineTo(R0, Math.round(yOf(0)) + 0.5); g.stroke(); g.globalAlpha = 1; }
  g.lineWidth = 1.1; g.lineJoin = 'round';
  for (let c = 0; c < 3; c++) {
    if (!S.prefs.show[c]) continue;
    g.strokeStyle = CH_COL[c]; g.globalAlpha = 0.85; g.beginPath();
    let started = false;
    for (let r = 0; r < N; r++) {
      const val = seriesVal(words, c, r, ref, mode);
      if (val === null) { started = false; continue; }
      if (started) g.lineTo(navX(r, w), yOf(val)); else { g.moveTo(navX(r, w), yOf(val)); started = true; }
    }
    g.stroke();
  }
  g.globalAlpha = 1;
  const sel = markSel();
  if (sel) {
    const a = navX(sel.lo - 0.5, w), b = navX(sel.hi + 0.5, w);
    g.fillStyle = th.accent; g.fillRect(a, bot - 3, Math.max(2, b - a), 3);
  }
  g.restore();
  // the window: dim what's outside it, outline it, grips on both edges
  const a = Math.max(L0, navX(v.x0, w)), b = Math.min(R0, Math.max(a + 2, navX(v.x1, w)));
  g.globalAlpha = 0.6; g.fillStyle = th.bg;
  g.fillRect(L0, top, a - L0, ph); g.fillRect(b, top, R0 - b, ph);
  g.globalAlpha = 1;
  g.fillStyle = `rgba(${th.sel},.07)`; g.fillRect(a, top, b - a, ph);
  g.strokeStyle = th.accent; g.lineWidth = 1;
  g.strokeRect(Math.round(a) + 0.5, top + 0.5, Math.max(1, Math.round(b - a) - 1), ph - 1);
  const hot = nv.drag ? nv.drag.kind : nv.hover;
  for (const [x, k] of [[a, 'l'], [b, 'r']]) {
    const hw = 8, hh = Math.min(22, ph - 8), hx = Math.round(x - hw / 2) + 0.5, hy = Math.round(top + (ph - hh) / 2) + 0.5;
    g.beginPath(); g.roundRect(hx, hy, hw, hh, 3);
    g.fillStyle = hot === k ? th.accent : th.bg; g.fill(); g.strokeStyle = th.accent; g.stroke();
    g.strokeStyle = hot === k ? th.bg : th.accent; g.globalAlpha = 0.8;
    for (const dx of [-1.5, 1.5]) { g.beginPath(); g.moveTo(hx + hw / 2 + dx, hy + hh / 2 - 4); g.lineTo(hx + hw / 2 + dx, hy + hh / 2 + 4); g.stroke(); }
    g.globalAlpha = 1;
  }
  // edge labels while hovering or dragging
  if (nv.hover || nv.drag) {
    g.font = '10px ui-monospace, Menlo, monospace'; g.textBaseline = 'middle';
    const lab = (txt, x, side) => {
      const tw = g.measureText(txt).width + 8, y = top + ph / 2;
      let bx = side < 0 ? x - 7 - tw : x + 7;
      if (bx < L0 + 1) bx = x + 7; if (bx + tw > R0 - 1) bx = x - 7 - tw;
      g.fillStyle = th.accent; g.beginPath(); g.roundRect(bx, y - 8, tw, 16, 4); g.fill();
      g.fillStyle = '#fff'; g.textAlign = 'left'; g.fillText(txt, bx + 4, y + 0.5);
    };
    lab(String(Math.max(0, Math.ceil(v.x0))), a, -1);
    lab(String(Math.min(N - 1, Math.floor(v.x1))), b, 1);
  }
  // scroll bar
  const sy = h - NAV_SB - 2;
  g.fillStyle = th.head; g.beginPath(); g.roundRect(L0, sy, pw, NAV_SB, NAV_SB / 2); g.fill();
  g.fillStyle = th.muted; g.globalAlpha = hot === 'move' || hot === 'bar' ? 0.75 : 0.4;
  g.beginPath(); g.roundRect(a, sy + 1, Math.max(NAV_SB, b - a), NAV_SB - 2, (NAV_SB - 2) / 2); g.fill();
  g.globalAlpha = 1;
}
// What's under the pointer: 'l' / 'r' (edges), 'move' (inside the window), 'bar' (the scroll bar thumb), 'out'.
function navHit(px, py) {
  const w = S.nav.w, v = S.prefs.view, a = navX(v.x0, w), b = navX(v.x1, w);
  if (py >= S.nav.bot + 2) return px >= a - 2 && px <= b + 2 ? 'bar' : 'out';
  const dl = Math.abs(px - a), dr = Math.abs(px - b);
  if (b - a < 14 && px > a + 2 && px < b - 2) return 'move';
  if (Math.min(dl, dr) <= 7) return dl <= dr ? 'l' : 'r';
  return px > a && px < b ? 'move' : 'out';
}

// The latest ok continuous-upload write of each state: id → event (with .writes, how many writes it stands for).
function liveWrites() {
  const m = new Map();
  for (const e of S.hist.events) if (e.type === 'upload' && e.live && e.ok) m.set(e.id, e);
  return m;
}
function drawTimeline() {
  const cv = $('ed-timeline'), { g, w, h } = fitCanvas(cv), th = theme();
  g.clearRect(0, 0, w, h);
  // Slots: every event except ok continuous writes, which show as a green band under the state they wrote.
  const ev = S.hist.events, anc = S.hist.ancestors(), x0 = 70, live = liveWrites(), slots = [];
  ev.forEach((e, i) => { if (!(e.type === 'upload' && e.live && e.ok)) slots.push(i); });
  const n = slots.length; S.tl.n = n;
  g.fillStyle = th.muted; g.font = '11px -apple-system, BlinkMacSystemFont, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'left';
  g.fillText('Timeline', 8, h / 2);
  const gap = Math.max(7, Math.min(18, (w - x0 - 16) / Math.max(n, 1))), fit = Math.max(1, Math.floor((w - x0 - 16) / gap));
  if (S.tl.follow) S.tl.off = Math.max(0, n - fit);
  S.tl.off = Math.max(0, Math.min(S.tl.off, Math.max(0, n - fit)));
  const y = h / 2 + 3;
  g.strokeStyle = th.line; g.lineWidth = 1; g.beginPath(); g.moveTo(x0 - 4, y); g.lineTo(w - 8, y); g.stroke();
  if (S.tl.off > 0) { g.fillStyle = th.muted; g.fillText(`‹ ${S.tl.off}`, x0 - 30, y); }
  S.tl.layout = [];
  for (let k = S.tl.off; k < n && k < S.tl.off + fit; k++) {
    const i = slots[k], e = ev[i], node = S.hist.get(e.id);
    if (!node) continue;
    const x = x0 + (k - S.tl.off + 0.5) * gap;
    g.globalAlpha = anc.has(e.id) ? 1 : 0.32;
    if (e.type === 'node' && live.has(e.id)) {   // written by continuous upload: a band joining neighbours that were too
      const lw = live.get(e.id);
      g.fillStyle = lw.verified ? th.ok : th.amber;
      g.fillRect(x - gap / 2, y + 6, gap, 3);
    }
    if (e.type === 'node') {
      if (node.kind === 'load') { g.fillStyle = th.blue; g.fillRect(x - 4.5, y - 4.5, 9, 9); }
      else if (node.kind === 'tv') { g.fillStyle = th.purple; g.beginPath(); g.moveTo(x, y - 5.5); g.lineTo(x + 5.5, y); g.lineTo(x, y + 5.5); g.lineTo(x - 5.5, y); g.closePath(); g.fill(); }
      else { g.fillStyle = anc.has(e.id) ? th.fg : th.muted; g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill(); }
      if (node.name) { g.fillStyle = th.gold; g.textAlign = 'center'; g.font = '12px -apple-system, sans-serif'; g.fillText('★', x, y - 12); g.font = '11px -apple-system, BlinkMacSystemFont, sans-serif'; g.textAlign = 'left'; }
      if (e.id === S.hist.current) { g.globalAlpha = 1; g.strokeStyle = th.accent; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 7.5, 0, 7); g.stroke(); }
    } else if (e.type === 'upload' && e.aborted) {   // stopped before anything was written: a hollow ring
      g.strokeStyle = th.bad; g.lineWidth = 1.6; g.beginPath(); g.arc(x, y + 0.5, 4.8, 0, 7); g.stroke();
      g.beginPath(); g.moveTo(x - 2.6, y + 3.1); g.lineTo(x + 2.6, y - 2.1); g.stroke();
    } else if (e.type === 'upload') {
      g.fillStyle = e.ok ? (e.verified ? th.ok : th.amber) : th.bad;
      g.beginPath(); g.arc(x, y + 0.5, 5.5, 0, 7); g.fill();
      g.strokeStyle = '#fff'; g.lineWidth = 1.4; g.beginPath(); g.moveTo(x, y + 3); g.lineTo(x, y - 2.5); g.moveTo(x - 2.5, y); g.lineTo(x, y - 2.5); g.lineTo(x + 2.5, y); g.stroke();
    } else if (e.type === 'read') {
      g.strokeStyle = th.purple; g.lineWidth = 1.6; g.beginPath(); g.arc(x, y, 4, 0, 7); g.stroke();
    }
    S.tl.layout.push({ i, x });
  }
  g.globalAlpha = 1;
  if (S.tl.off + fit < n) { g.fillStyle = th.muted; g.textAlign = 'right'; g.fillText(`${n - S.tl.off - fit} ›`, w - 4, y); }
}

function rangeText(vals, f) {
  if (!vals.length) return '—';
  const lo = Math.min(...vals), hi = Math.max(...vals);
  return lo === hi ? f(lo) : `${f(lo)}…${f(hi)}`;
}
function renderInspector() {
  const sel = S.sel, words = shown(), cmp = cmpInfo(), ref = cmp && cmp.words, m = S.map;
  const has = !!sel;
  $('ed-seltitle').innerHTML = has
    ? esc(sel.code ? where(sel) : rowsText(sel.lo, sel.hi)) + (!sel.code && sel.hi > sel.lo ? ` <span class="n">${sel.hi - sel.lo + 1} rows</span>` : '')
    : '<span class="none">No rows selected</span>';
  let reads = '';
  const about = m.approx ? '≈ ' : '';
  if (has && sel.code) reads = `reads row ${rowText(sel.code.x)} alone; with feather 0 a nudge moves only that row${m.approx && sel.code.x ? '. This input signal was not read code by code, so it could be one row off' : ''}`;
  else if (has) {
    const codes = new Set(), levels = new Set();
    let skipped = 0;
    for (let r = sel.lo; r <= sel.hi; r++) {
      for (const c of m.codesForRow(r)) codes.add(c);
      for (const l of m.levelsForRow(r)) levels.add(l);
      if (m.isUnread(r)) skipped++;
    }
    const cs = [...codes].sort((a, b) => a - b), ls = [...levels].sort((a, b) => a - b), one = sel.lo === sel.hi;
    if (sel.lo > m.lastRow) reads = 'headroom: no input code reaches these rows with this input signal';
    else if (one && m.isUnread(sel.lo)) reads = `${NOT_READ}, so changing it alone changes no plain grey. Keep it in line with the rows around it: another Contrast or source reads it`;
    else if (one) reads = `read by code ${cs.length ? about + cs.join(' · ') : '—'}${ls.length ? ` · 8-bit ${ls.join(', ')}` : ''}`;
    else reads = `read by codes ${cs.length ? about + listRange(cs) : '—'}${ls.length ? ` · 8-bit ${listRange(ls)}` : ''}`;
    if (m.exact && one && sel.lo === m.lastRow) reads += ` · this is white; codes above ${m.whiteCode} clip here`;
    if (!one && skipped) reads += ` · ${skipped} of these rows ${skipped === 1 ? 'is' : 'are'} read by no video code`;
    if (sel.lo > 0 && sel.lo <= m.lastRow && sel.hi > m.lastRow) reads += ' (and headroom)';
  }
  $('ed-selreads').textContent = reads;
  $('ed-dclabel').textContent = cmp ? 'Δ compare' : 'Δ compare —';
  const single = has && !sel.code && sel.lo === sel.hi;
  $('ed-vlabel').textContent = has && sel.code ? 'output' : 'value';
  $('ed-stlabel').textContent = has && sel.code ? `${sel.code.bits}-bit step` : 'step in';
  for (let c = 0; c < 3; c++) {
    const inp = $(`ed-v${c}`), o = c * N;
    let val = '', di = '', dc = '', st = '';
    if (has && sel.code) {
      const x = sel.code.x, d = E.wordAt(words, c, x), idv = E.identityWord(x);
      const prevL = sel.code.level - 1, prev = prevL >= m.levelRange(sel.code.bits)[0] ? E.wordAt(words, c, m.rowOfCode(codeOfLevel(prevL, sel.code.bits))) : null;
      val = fmtW(d); di = fmtD(d - idv); dc = ref ? fmtD(d - E.wordAt(ref, c, x)) : ''; st = prev === null ? '' : fmtD(d - prev);
    } else if (has) {
      const rows = []; for (let r = sel.lo; r <= sel.hi; r++) rows.push(r);
      val = single ? fmtW(words[o + sel.lo]) : `${fmtW(words[o + sel.lo])}…${fmtW(words[o + sel.hi])}`;
      di = rangeText(rows.map(r => words[o + r] - E.identityWord(r)), fmtD);
      dc = ref ? rangeText(rows.map(r => words[o + r] - ref[o + r]), fmtD) : '';
      st = rangeText(rows.filter(r => r > 0).map(r => words[o + r] - words[o + r - 1]), fmtD);
    }
    if (document.activeElement !== inp) inp.value = val;
    inp.disabled = !single;
    inp.title = single ? `Type a value (${UNITS[S.prefs.units].label}) and press Enter` : 'Select a single row to type a value';
    $(`ed-di${c}`).textContent = di; $(`ed-dc${c}`).textContent = dc; $(`ed-st${c}`).textContent = st;
  }
  for (const b of $('ed-pad').querySelectorAll('button')) b.disabled = !has;
  for (const id of ['ed-line', 'ed-black', 'ed-revert', 'ed-lock']) $(id).disabled = !has;
  $('ed-shapemenu').querySelector('summary').style.opacity = has ? '' : '.45';
  $('ed-revert').disabled = !has || !cmp;
  $('ed-revert-d').textContent = cmp
    ? `The selected rows go back to how they are in ${cmp.label} (the Δ compare line), fading out over the feather. Other rows are not touched.`
    : 'Nothing to go back to yet.';
  if (has) {
    let all = true; for (let r = sel.lo; r <= sel.hi; r++) if (!S.locks[r]) all = false;
    $('ed-lock').textContent = all ? 'Unlock' : 'Lock';
  }
  if (document.activeElement !== $('ed-step')) $('ed-step').value = S.prefs.step;
  if (document.activeElement !== $('ed-feather')) $('ed-feather').value = S.prefs.feather;
  const chs = S.prefs.channels, allOn = chs.every(Boolean);
  for (const col of $('ed-pad').querySelectorAll('.ed-col')) col.classList.toggle('on', col.dataset.col === 'w' ? allOn : !allOn && !!chs[+col.dataset.col]);
  $('ed-hint').textContent = has
    ? '● marks what ↑ ↓ and the chart tools move · ⇧ ×10 · ? Help'
    : 'Click a row in the chart or the table, or a level in the strip. ⌥ ← → steps through 8-bit levels.';
}

// ---------------------------------------------------------------- Table tab

// Every input level (8-bit or 10-bit, as the strip): the row it reads, its output, its rise from the level below and
// a flag like the rows' (same ≤ 0, under half, over twice the identity rise; the strip's colours).
function levelTable() {
  const bits = S.prefs.bits, key = `${S.ver}|${bits}|${showingBefore()}`;
  if (S.lv && S.lv.key === key) return S.lv;
  const [from, to] = S.map.levelRange(bits), list = E.levelSteps(shown(), S.map, { bits, from, to });
  const counts = { flat: 0, compressed: 0, stretched: 0 };
  list.forEach((x, i) => {
    x.flag = E.FLAG.NONE; x.ratio = null;
    const ideal = i ? (x.row - list[i - 1].row) * CW : 0;
    if (!i || x.step === null || !(ideal > 0)) return;   // the first level (black)
    x.ratio = x.step / ideal;
    x.flag = x.ratio <= 0 ? E.FLAG.FLAT : x.ratio < 0.5 ? E.FLAG.COMPRESSED : x.ratio > 2 ? E.FLAG.STRETCHED : E.FLAG.NONE;
    if (x.flag === E.FLAG.FLAT) counts.flat++; else if (x.flag === E.FLAG.COMPRESSED) counts.compressed++; else if (x.flag === E.FLAG.STRETCHED) counts.stretched++;
  });
  if (from) list[0].step = null;   // nothing below black to step from
  S.lv = { key, bits, list, counts, from };
  return S.lv;
}
// What the table's Δ columns subtract: the compare state if picked (and there is one), else identity.
function tableRef() {
  const cmp = S.prefs.tdelta === 'cmp' ? cmpInfo() : null;
  return cmp ? { words: cmp.words, label: cmp.label } : { words: null, label: 'identity' };
}
const isZero = s => /^[+−]?0(\.0+)?$/.test(s);
function deltaCell(d, c) { const s = fmtD(d); return isZero(s) ? '<span class="m">·</span>' : `<span class="c${CH[c]}">${s}</span>`; }
// The lines of the current view (levels or rows) that the selection covers, for scrolling.
function selLines() {
  const sel = S.sel;
  if (!sel) return null;
  if (S.prefs.tview !== 'levels') return [sel.lo, sel.hi];
  const { list, bits, from } = levelTable();
  if (sel.code && sel.code.bits === bits) return [sel.code.level - from, sel.code.level - from];
  let a = list.findIndex(x => x.row > sel.lo - 1), b = a;
  if (a < 0) return [list.length - 1, list.length - 1];
  while (b + 1 < list.length && list[b + 1].row < sel.hi + 1) b++;
  return [a, b];
}
function scrollTableToSel() {
  const box = $('ed-table'), lines = selLines();
  if (!box || !lines) return;
  const top = lines[0] * ROW_H, bottom = (lines[1] + 1) * ROW_H, h = box.clientHeight || 400;
  if (top < box.scrollTop || bottom > box.scrollTop + h) box.scrollTop = Math.max(0, top - h / 3);
}
function renderTableHead(lv, ref) {
  const unit = S.prefs.units === 'words' ? 'LG words' : S.prefs.units === 'code' ? '10-bit' : '%', bits = S.prefs.bits;
  const key = [lv, unit, ref.label, bits].join('|');
  if (key === S.theadKey) return;
  S.theadKey = key;
  $('ed-tgrid').classList.toggle('lv', lv);
  const span = (a, b, t = '', title = '') => `<span style="grid-column:${a}/${b}"${title ? ` title="${esc(title)}"` : ''}>${esc(t)}</span>`;
  const rgb = '<span class="cR">R</span><span class="cG">G</span><span class="cB">B</span>';
  const delta = `change from ${ref.label}`;
  const stepTitle = lv
    ? 'Rise from the level below (the smallest channel), next to an untouched table. Grey: the same output as the level below. Blue: under half the untouched step. Purple: over twice. These aren\'t mistakes: a table often needs uneven steps to even out the panel. Judge by the screen'
    : 'Rise from the row below (the smallest channel), next to an untouched table. Grey: no rise. Blue: under half the untouched step. Purple: over twice. These aren\'t mistakes: a table often needs uneven steps to even out the panel. Judge by the screen';
  if (lv) {
    $('ed-tgrp').innerHTML = span(1, 3, 'input') + span(3, 4) + span(4, 7, `output · ${unit}`, 'What the TV sends to the panel for this level') + span(7, 10, delta) + span(10, 11);
    $('ed-thead').innerHTML = `<span title="${bits}-bit input level">${bits}-bit</span><span title="Input level as a percentage of white">%</span><span title="The row this level reads: one whole row, never a blend of two">row</span>${rgb}${rgb}<span title="${esc(stepTitle)}">step</span>`;
  } else {
    $('ed-tgrp').innerHTML = span(1, 3) + span(3, 5, 'read by', 'Input levels that read this row') + span(5, 8, `value · ${unit}`, 'The table value: exactly what uploads') + span(8, 11, delta) + span(11, 12);
    $('ed-thead').innerHTML = `<span title="Locked rows never move: click a row's lock cell (or press L)">🔒</span><span>row</span><span title="10-bit input codes that read this row. –: none does with this input signal (it still shapes the curve for other sources and Contrast settings)">10-bit</span><span title="8-bit levels that read this row">8-bit</span>${rgb}${rgb}<span title="${esc(stepTitle)}">step</span>`;
  }
}
function renderTableBars(lv) {
  const c = lv ? levelTable().counts : an().counts;
  let locked = 0; for (let r = 0; r < N; r++) if (S.locks[r]) locked++;
  const m = S.map, key = [lv, c.flat, c.compressed, c.stretched, lv ? S.prefs.bits : an().counts.edited, locked, S.prefs.mapping, m.lastRow, advRows(), advRanges()].join('|');
  if (key === S.tbarKey) return;
  S.tbarKey = key;
  const what = lv ? 'level' : 'row', btn = (f, n, word, title) => `<button data-jump="${f}" class="f${f}" ${n ? '' : 'disabled'} title="${esc(title)}">${word} · ${n}${n ? ' ›' : ''}</button>`;
  const why = 'Not a mistake in itself: a table often needs uneven steps to even out the panel (to step over a level it posterises, for example). Judge by the screen';
  $('ed-flagsum').innerHTML = `<span class="muted" title="${esc(`Where this table's steps differ from an untouched table's. ${why}`)}">Find ${what}s whose step is</span>`
    + btn(1, c.flat, 'same as below', `${lv ? 'Levels with the same output as the level below' : 'Rows no higher than the row below'}. ${why}. Click for the next one`)
    + btn(2, c.compressed, 'under half', `Under half an untouched table's step. ${why}. Click for the next one`)
    + btn(3, c.stretched, 'over twice', `Over twice an untouched table's step. ${why}. Click for the next one`);
  $('ed-tfoot').innerHTML = lv
    ? (m.exact ? `Codes ${m.blackCode} and below are black; above ${m.whiteCode} clip to row ${m.lastRow}` : '')
    : `${plural(an().counts.edited, 'row')} changed${locked ? ` · 🔒 ${locked} locked` : ''}${m.unread.length ? ` · <span title="Read by no video code at these settings (– in the table, hollow dots on the chart). Keep them in line with their neighbours">${m.unread.length} rows unused (–)</span>` : ''}`;
}
function renderTable() {
  if (S.prefs.tab !== 'rows') return;
  const lv = S.prefs.tview === 'levels', box = $('ed-table'), words = shown(), m = S.map, ref = tableRef();
  for (const b of $('ed-tview').children) b.classList.toggle('on', b.dataset.tview === S.prefs.tview);
  for (const b of $('ed-tdelta').children) {
    b.classList.toggle('on', b.dataset.tdelta === (ref.words ? 'cmp' : 'id'));
    if (b.dataset.tdelta === 'cmp') b.disabled = !cmpInfo();
  }
  renderTableHead(lv, ref);
  renderTableBars(lv);
  const lt = lv ? levelTable() : null, count = lv ? lt.list.length : N;
  $('ed-tspacer').style.height = `${count * ROW_H}px`;
  if (S.tScroll) { S.tScroll = false; scrollTableToSel(); }
  const top = box.scrollTop, h = box.clientHeight || 400;
  const first = Math.max(0, Math.floor(top / ROW_H) - 4), last = Math.min(count - 1, Math.ceil((top + h) / ROW_H) + 4);
  let html = '';
  if (lv) {
    const bits = lt.bits, max = lt.from + count - 1, sel = S.sel;
    for (let i = first; i <= last; i++) {
      const x = lt.list[i], lev = x.level, picked = sel && sel.code && sel.code.bits === bits && sel.code.level === lev;
      const touch = sel && !picked && x.row > sel.lo - 1 && x.row < sel.hi + 1;
      const pct = (x.code - m.blackCode) / (m.whiteCode - m.blackCode) * 100;
      let cells = '';
      for (let c = 0; c < 3; c++) cells += `<span>${fmtW(x.drive[c])}</span>`;
      for (let c = 0; c < 3; c++) cells += deltaCell(x.drive[c] - (ref.words ? E.wordAt(ref.words, c, x.row) : E.identityWord(x.row)), c);
      const st = x.step === null ? '' : `<span class="f${x.flag}"${x.ratio === null ? '' : ` title="${Math.round(x.ratio * 100)} % of an untouched table's step${x.flag === E.FLAG.FLAT ? ': the same output as the level below' : ''}"`}>${fmtD(x.step)}</span>`;
      html += `<div class="vt-row${picked ? ' sel' : touch ? ' touch' : ''}" data-l="${lev}" style="top:${i * ROW_H}px">`
        + `<span>${lev}</span><span class="m">${pct < -1e-9 ? '—' : pct.toFixed(bits === 8 || lev === max ? 1 : 2)}</span><span class="m">${x.row.toFixed(x.row % 1 ? 2 : 0)}</span>${cells}${st}</div>`;
    }
  } else {
    const a = an();
    for (let r = first; r <= last; r++) {
      const sel = S.sel && r >= S.sel.lo && r <= S.sel.hi, f = a.flags[r];
      const codes = m.codesForRow(r), lvs = m.levelsForRow(r);
      const codeTxt = r > m.lastRow ? 'headroom' : codes.length ? (codes.length > 3 ? listRange(codes) : codes.join('·')) : '–';
      let cells = '';
      for (let c = 0; c < 3; c++) cells += `<span class="v" data-c="${c}" title="Double-click to type">${fmtW(words[c * N + r])}</span>`;
      for (let c = 0; c < 3; c++) cells += deltaCell(words[c * N + r] - (ref.words ? ref.words[c * N + r] : E.identityWord(r)), c);
      html += `<div class="vt-row${sel ? ' sel' : ''}${r > m.lastRow ? ' hr' : ''}" data-r="${r}" style="top:${r * ROW_H}px">`
        + `<span class="lk" title="${S.locks[r] ? 'Locked: click to unlock' : 'Click to lock: locked rows never move'}">${S.locks[r] ? '🔒' : ''}</span><span>${r}</span><span class="m">${codeTxt}</span><span class="m">${lvs.join('·')}</span>${cells}<span class="f${f}">${r ? signed(a.minStep[r]) : ''}</span></div>`;
    }
  }
  $('ed-trows').innerHTML = html;
}

function historyItem(node, anc, ups) {
  const isCur = node.id === S.hist.current, on = anc.has(node.id), last = ups && ups[ups.length - 1];
  const badge = last ? `<span class="ub ${last.ok ? (last.verified ? 'ok' : 'warn') : 'bad'}" title="${plural(ups.length, 'upload')}; the last ${last.ok ? (last.verified ? 'verified' : 'not verified') : 'failed'}">⇪${ups.length > 1 ? ups.length : ''}</span>` : '';
  return `<div class="hi${isCur ? ' cur' : ''}${on ? '' : ' off'}" data-id="${node.id}" title="${esc(node.label)}${on ? '' : ' (another branch: click to go there)'}">`
    + `<span class="dot k-${node.kind}"></span><span class="lbl">${node.name ? `<b>★ ${esc(node.name)}</b> · ` : ''}${esc(node.label)}</span>`
    + `<span class="meta">${badge} ${esc(when(node.at))} <span class="acts"><button data-act="cmp" title="Compare with this state">◐</button><button data-act="name" title="Save (name) this state">★</button></span></span></div>`;
}
function renderSide() {
  const tab = S.prefs.tab;
  for (const b of $('ed-tabs').querySelectorAll('button')) b.classList.toggle('on', b.dataset.tab === tab);
  for (const t of ['rows', 'history', 'states', 'uploads']) $(`ed-pane-${t}`).hidden = t !== tab;
  const key = [tab, S.ver, S.hist.events.length, S.hist.current, S.cmp, S.prefs.units].join('|');
  if (key === S.sideKey) return;
  S.sideKey = key;
  if (tab === 'history') {
    const made = S.hist.events.filter(e => e.type === 'node'), anc = S.hist.ancestors(), ups = new Map();
    for (const e of S.hist.events) if (e.type === 'upload') { if (!ups.has(e.id)) ups.set(e.id, []); ups.get(e.id).push(e); }
    $('ed-hlist').innerHTML = made.slice(-400).reverse().map(e => S.hist.get(e.id)).filter(Boolean).map(n => historyItem(n, anc, ups.get(n.id))).join('')
      + (made.length > 400 ? '<p class="muted small">Older states are on the timeline.</p>' : '');
  } else if (tab === 'states') {
    const named = [...S.hist.nodes.values()].filter(n => n.name).sort((a, b) => b.id - a.id), w = cur();
    $('ed-slist').innerHTML = named.length ? named.map(n => {
      const d = E.diffSummary(w, n.words);
      return `<div class="card${n.id === S.hist.current ? ' cur' : ''}" data-id="${n.id}"><b>★ ${esc(n.name)}</b> <span class="muted">· ${esc(when(n.at))}${n.id === S.hist.current ? ' · current' : ` · ${d.rows ? `${plural(d.rows, 'row')} differ from current` : 'same as current'}`}</span><div class="muted small">${esc(n.label)}</div>`
        + `<div class="row"><button data-act="go">Go</button><button data-act="cmp">Compare</button><button data-act="up">Upload</button><button data-act="cube">.cube</button><button data-act="json">.json</button><button data-act="rename">Rename</button><button data-act="unname">Remove</button></div></div>`;
    }).join('') : '<p class="muted small">No save states yet. ★ Save state (⌘S) names the current state so you can come back to it, compare against it or upload it later.</p>';
  } else if (tab === 'uploads') {
    const ups = S.hist.events.filter(e => e.type === 'upload').reverse();
    $('ed-ulist').innerHTML = ups.length ? ups.map(e => {
      const n = S.hist.get(e.id), b = e.backup ? S.hist.get(e.backup) : null;
      const st = e.ok ? (e.verified ? '<span class="ub ok">verified</span>' : '<span class="ub warn">not verified</span>') : `<span class="ub bad">${e.aborted ? 'stopped, nothing written' : 'failed'}</span>`;
      return `<div class="card" data-id="${e.id}" data-backup="${e.backup || ''}">${st} <b>${esc(e.mode || '?')}</b> <span class="muted">· ${esc(when(e.at))}${e.live ? ` · continuous${e.writes > 1 ? ` (${e.writes} writes)` : ''}` : ''}${e.flip ? ' · A/B' : ''}</span>`
        + `<div class="small">${n ? `${n.name ? `★ ${esc(n.name)} · ` : ''}${esc(n.label)}` : '?'}</div>${e.error ? `<div class="small bad">${esc(e.error)}</div>` : ''}`
        + `<div class="row"><button data-act="go" title="Go to the state that was sent">Go to sent</button>${b ? '<button data-act="backup" title="Go to what the TV held just before">Go to backup</button><button data-act="bjson" title="Download that backup as .json">Backup .json</button>' : ''}</div></div>`;
    }).join('') : '<p class="muted small">No uploads in this session yet. Every upload reads the TV\'s LUT first and keeps it as a backup state here.</p>';
  }
}
// File ▾ menu: open/import, export, and autosaved session status + actions.
function renderSession() {
  const sum = $('ed-saved'), at = S.saved.at;
  $('ed-sessstat').innerHTML = S.saved.error ? '<span class="bad">⚠</span> ' : '';
  sum.title = S.saved.error ? `Session not saving: ${S.saved.error}` : at ? `Open, export, or manage session (autosaved ${when(at)})` : 'Open, export, or manage your autosaved session';
  sum.className = S.saved.error ? 'bad' : '';
  if (!$('ed-filemenu').open) return;
  const ups = S.hist.events.filter(e => e.type === 'upload').length, named = [...S.hist.nodes.values()].filter(n => n.name).length;
  $('ed-sessinfo').innerHTML = (S.hist.size ? `${plural(S.hist.size, 'step')} · ${plural(named, 'save state')} · ${plural(ups, 'upload')}<br>` : 'Empty: load a LUT to start.<br>')
    + (S.saved.error ? `<span class="bad">Autosave failed: ${esc(S.saved.error)}. Export the session, then compact the history.</span>` : at ? `Autosaved ${esc(when(at))} (${Math.ceil(S.saved.size / 1024)} KB)` : 'Not autosaved yet');
  $('ed-sx').disabled = $('ed-compact').disabled = $('ed-new').disabled = !S.hist.size;
}

// The Practice TV screen sits between the upload bar and the chart while a LUT is loaded, so the edit and its
// effect are on one screen; with no LUT it stays in section 2 (its home in app.html).
function placePractice(inEditor) {
  const pr = document.getElementById('practice'), home = inEditor ? $('ed-prslot') : document.getElementById('practiceHome');
  if (pr && home && pr.parentNode !== home) home.appendChild(pr);
}

function renderTop() {
  const has = S.hist.size > 0;
  host.classList.toggle('ed-loaded', has);
  $('ed-empty').hidden = has; $('ed-main').hidden = !has;
  placePractice(has);
  const src = $('ed-src'), sync = $('ed-sync');
  src.hidden = sync.hidden = !has;
  $('ed-prnote').hidden = !(has && App.practice && App.connected);
  renderSession();
  if (!has) { renderStart(); return; }
  const root = rootOf(S.hist.current), head = S.hist.head;
  src.textContent = `Editing: ${root.label}${head.id !== root.id ? ` → ${head.name ? `★ ${head.name}` : head.label}` : ''}`;
  const d = S.tv ? E.diffSummary(S.tv.words, cur()) : null;
  sync.className = 'ed-sync' + (!App.connected ? ' bad' : d ? (d.rows ? '' : ' ok') : '');
  sync.textContent = !App.connected ? 'TV not connected'
    : App.busy ? (S.uploading ? (S.live.on ? 'Writing…' : 'Uploading…') : 'Talking to the TV…')
    : !d ? 'TV: not seen yet (Read TV)' : d.rows ? `TV differs: ${plural(d.rows, 'row')} (${rowsText(d.first, d.last)})` : `TV matches${S.tv.unverified ? ' (unverified)' : ''} ✓`;
  sync.title = S.tv ? `What the editor last saw on the TV${S.tv.mode ? ` (${S.tv.mode})` : ''}, ${when(S.tv.at)}` : '';
  // Under the Practice TV screen: a warning when edits aren't on it yet, else how to pick from it. Always one line, so
  // it never moves the controls under it.
  if (!$('ed-prnote').hidden) {
    const pending = !S.live.on && !App.busy && d && d.rows;
    $('ed-prnote').className = `ed-prnote small${pending ? ' warn' : ''}`;
    $('ed-prnote').innerHTML = pending ? '<b>Edits not on this screen yet:</b> turn on Continuous upload.' : 'Tap a step to edit that level.';
  }
}
// The Practice TV screen picks levels on click and outlines what's picked (solid: the level, dashed: levels that
// read the picked rows). Only while the editor has a LUT.
function syncPractice() {
  const P = globalThis.LGPractice;
  if (!P || !P.onPick) return;
  const on = !!(App.practice && S.hist.size), sel = markSel(), m = S.map, peak = sel && sel.wb ? nearestLevel(wbTarget().row, 8) : null;
  const key = on ? [sel ? `${sel.lo}|${sel.hi}|${sel.code ? `${sel.code.bits}:${sel.code.level}` : ''}` : '-', peak, m.blackCode, m.whiteCode, m.whiteRow, m.exact, labelBits()].join('|') : 'off';
  if (key === S.prKey) return;
  S.prKey = key;
  if (P.setInput) P.setInput(S.map);
  if (P.setLabelBits) P.setLabelBits(labelBits());
  P.onPick(on ? l => { pickLevel(l, 8); } : null);
  P.setMark(on ? l => {
    const s = sel;
    if (!s) return 0;
    if (s.wb) { const r = m.rowOfCode(m.code8(l)); return l === peak ? 2 : r >= s.lo && r <= s.hi ? 1 : 0; }
    if (s.code && s.code.bits === 8) return s.code.level === l ? 2 : 0;
    const r = S.map.rowOfCode(S.map.code8(l));
    return r > s.lo - 1 && r < s.hi + 1 ? 1 : 0;
  } : null);
}
// The line under the chart's tools: what the active tool does, on which channels, with which feather.
function chText(ch) {
  if (ch.every(Boolean)) return '<b class="cW">White</b> (all three channels)';
  return ch.map((on, c) => (on ? `<b class="c${CH[c]}">${['Red', 'Green', 'Blue'][c]}</b>` : null)).filter(Boolean).join(' + ') || 'no channel';
}
function renderToolHint() {
  const t = S.prefs.tool, f = S.prefs.feather, ch = S.prefs.channels, cmp = cmpInfo(), mode = chartMode();
  const key = [t, f, ch, cmp && cmp.label, mode, App.practice, wbOpen(), S.prefs.wbTab, !!layer(), advRanges()].join('|');
  if (key === S.hintKey) return;
  S.hintKey = key;
  const chs = chText(ch), all = ch.every(Boolean), fade = f ? `over ${plural(f, 'row')} each side` : 'with hard edges (feather 0)';
  let h;
  if (t === 'adjust') h = `<b>Raise / lower:</b> drag up or down on the chart (⇧ for fine). Moves ${chs}.`;
  else if (t === 'pencil') {
    h = `<b>Draw:</b> drag across the chart to draw the curve. Draws ${chs}.`;
    if (mode === 'step' || mode === 'wb') h += ' <span class="bad">The chart shows ' + (mode === 'wb' ? 'the white balance change' : 'steps') + ': switch it under ⚙ Chart to draw.</span>';
  } else if (t === 'eraser') {
    h = cmp ? `<b>Restore:</b> brush the chart to put rows back as in <b>${esc(cmp.label)}</b> (dashed).` : '<b>Restore:</b> nothing to restore to yet.';
  } else if (wbPointsOpen()) h = '<b>White balance:</b> click near a point to pick it; drag its handle along the bottom to move it.';
  else if (wbOpen()) h = '';
  else h = `<b>Select:</b> click a row or drag across several, then <b>+ / −</b> (↑ ↓).`;
  $('ed-toolhint').innerHTML = h;
}
// ⚙ Chart → Advanced on the page: the CSS hides .adv-rows / .adv-ranges / .adv-lg while they are off.
function renderAdv() {
  host.classList.toggle('show-rows', advRows()); host.classList.toggle('show-ranges', advRanges()); host.classList.toggle('show-lg', advLG());
  $('ed-wbpushpref').value = S.prefs.wbPush;
  $('ed-rowsadv').checked = advRows(); $('ed-advranges').checked = advRanges(); $('ed-advlg').checked = advLG();
}
function renderBars() {
  renderAdv();
  $('ed-undo').disabled = !S.hist.canUndo; $('ed-redo').disabled = !S.hist.canRedo;
  for (const b of $('ed-tools').children) b.classList.toggle('on', b.dataset.tool === S.prefs.tool);
  for (const b of $('ed-modes').children) b.classList.toggle('on', b.dataset.mode === S.prefs.mode);
  for (const b of $('ed-bits').children) b.classList.toggle('on', +b.dataset.bits === S.prefs.bits);
  for (const b of $('ed-legend').querySelectorAll('input')) b.checked = !!S.prefs.show[+b.dataset.show];
  const chart = $('ed-chart');
  chart.className = `t-${S.prefs.tool}${S.space ? ' panning' : S.wb.hover !== null ? ' handle' : ''}`;
  for (const b of $('ed-units').children) b.classList.toggle('on', b.dataset.units === S.prefs.units);
  // compare options
  const named = [...S.hist.nodes.values()].filter(n => n.name);
  const extra = typeof S.cmp === 'number' && S.hist.get(S.cmp) && !S.hist.get(S.cmp).name ? [S.hist.get(S.cmp)] : [];
  const cmpKey = [S.cmp, ...named.map(n => `${n.id}:${n.name}`), ...extra.map(n => n.id), !!S.tv].join('|');
  if (cmpKey !== S.cmpKey && document.activeElement !== $('ed-cmp')) {
    S.cmpKey = cmpKey;
    $('ed-cmp').innerHTML = `<option value="start">Before: where these edits began (first TV read)</option><option value="tv">What's on the TV now${S.tv ? '' : ' — not seen yet'}</option>`
      + named.map(n => `<option value="${n.id}">★ ${esc(n.name)}</option>`).join('')
      + extra.map(n => `<option value="${n.id}">${esc(n.label.slice(0, 60))}</option>`).join('');
    $('ed-cmp').value = String(S.cmp);
  }
  // views
  const v = S.prefs.view;
  for (const b of $('ed-viewbtns').children) { const p = VIEWS[+b.dataset.view]; b.classList.toggle('on', Math.abs(p.x0 - v.x0) < 0.01 && Math.abs(p.x1 - v.x1) < 0.01); }
  const nb0 = S.map.levelRange(8)[0];
  let nbOn = null;
  for (const b of $('ed-nbbtns').children) {
    const n = +b.dataset.nb, p = levelView(n), on = Math.abs(p.x0 - v.x0) < 0.01 && Math.abs(p.x1 - v.x1) < 0.01;
    b.classList.toggle('on', on); if (on) nbOn = n;
    b.textContent = `${nb0}–${nb0 + n}`;
    b.title = `8-bit levels ${nb0}–${nb0 + n} (codes ${S.map.code8(nb0)}–${S.map.code8(nb0 + n)}): rows 0–${Math.floor(p.x1)}`;
  }
  $('ed-nbinfo').textContent = nbOn === null ? '' : `levels ${nb0}–${nb0 + nbOn} → rows 0–${Math.floor(levelView(nbOn).x1)}`;
  $('ed-inputbtn').textContent = `Input: ${MAPS[S.prefs.mapping].short}`;
  $('ed-zoomlvl').textContent = `${(N / (v.x1 - v.x0)).toFixed(N / (v.x1 - v.x0) < 10 ? 1 : 0)}×`;
  $('ed-zoomout').disabled = v.x1 - v.x0 >= N - 0.01;
  $('ed-zoomin').disabled = v.x1 - v.x0 <= 8.01;
  $('ed-panl').disabled = v.x0 <= -0.49; $('ed-panr').disabled = v.x1 >= N - 0.51;
  const lv = stripCells();
  $('ed-viewinfo').textContent = `rows ${Math.max(0, Math.ceil(v.x0))}–${Math.min(N - 1, Math.floor(v.x1))}${lv.length ? ` · ${S.prefs.bits}-bit ${lv[0]}–${lv[lv.length - 1]}` : ''}`;
  // mapping
  if (document.activeElement !== $('ed-map')) $('ed-map').value = S.prefs.mapping;
  $('ed-custom').hidden = S.prefs.mapping !== 'custom';
  if (S.prefs.mapping === 'custom') {
    const c = S.prefs.custom;
    for (const [id, k] of [['ed-cblack', 'blackCode'], ['ed-cwhite', 'whiteCode'], ['ed-crow', 'whiteRow']]) if (document.activeElement !== $(id)) $(id).value = c[k];
  }
  const m = S.map;
  const scale = m.exact ? `row = (${m.mult} × (code − ${m.blackCode}) + ${m.add}) >> ${m.shift}`
    : `row ${m.approx ? '≈' : '='} ${m.whiteRow === m.whiteCode - m.blackCode ? '' : `${m.whiteRow}/${m.whiteCode - m.blackCode} × `}${m.blackCode ? `(code − ${m.blackCode})` : 'code'}`;
  const why = {
    full: 'What a PC or Mac sends as full-range RGB. Measured on one C4 at Contrast 85 / Black Level 50: black is row 0 and white is about row 941. Each level is on the nearest whole row. That was not read code by code, so it could be one row off (≈).',
    video: `Limited range: players, consoles and most video. Read code by code on one C4 at Contrast 85 / Black Level 50, in SDR: each code from 64 (black) to 940 (white) reads one whole row, white is row 941 and codes above it clip there. ${m.unread.length} rows in between are read by no code.`,
    direct: 'Full-range RGB with the TV\'s Contrast at 100.',
    custom: 'Your own line from black to white.',
  }[S.prefs.mapping];
  $('ed-map').title = `Which row an input level reads (only moves the guide, never the table): ${scale}`;
  $('ed-mapinfo').textContent = `${why} ${scale}${m.lastRow < N - 1 ? `; rows ${m.lastRow + 1}–1023 are headroom` : ''}. The scale comes from the TV's Contrast, which acts before this table, so other Contrast or Black Level settings read other rows. This only moves the guide, never the table.`;
  renderToolHint();
  // TV bar
  const conn = App.connected, busy = App.busy, pr = App.practice, wr = App.canWrite;
  $('ed-read').disabled = !conn || busy;
  $('ed-upload').disabled = !conn || busy || S.live.on || !wr;
  $('ed-upload').title = wr ? "Back up the TV's LUT, then upload the current state once (U)" : App.NO_WRITE;
  // Continuous upload is the primary button on both real and Practice TVs; one-shot Upload sits next to it.
  $('ed-live').disabled = !conn || (busy && !S.live.on) || (!wr && !S.live.on);
  $('ed-live').classList.toggle('live-on', S.live.on);
  $('ed-live').classList.toggle('go-live', pr && !S.live.on);
  $('ed-live').classList.toggle('primary', !pr && !S.live.on && wr);
  $('ed-live').textContent = S.live.on ? `■ Stop continuous upload${S.live.busy ? ' (writing…)' : ''}` : '● Continuous upload';
  $('ed-live').title = pr ? 'Write every change to the simulated Practice TV as you make it (no real TV is involved)'
    : wr ? 'Enter calibration mode once (one TV banner) and write every change as you make it, until you stop it' : App.NO_WRITE;
  if (document.activeElement !== $('ed-calidle')) $('ed-calidle').value = S.prefs.calIdle;
  const ci = App.cal;
  $('ed-calbar').hidden = !S.live.on;
  if (S.live.on && ci.open) {
    const s = Math.ceil(ci.endsIn / 1000), mmss = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`, warn = ci.endsIn <= ci.warnMs;
    $('ed-calstate').textContent = `Calibration mode on · ${L.pictureModeName(ci.mode)} · ${warn ? `ending in ${mmss} (no activity)` : `ends after ${mmss} with no activity`}`;
    $('ed-calbar').className = `ed-msg ${warn ? 'bad' : ''}`;
    $('ed-calkeep').hidden = !warn;
  }
  $('ed-flip').disabled = !conn || busy || S.live.on || !wr;
  $('ed-flip').textContent = S.flip && S.flip.showing ? `A/B flip (TV shows ${S.flip.showing.toUpperCase()})` : 'A/B flip';
  $('ed-tvgrp').classList.toggle('live', S.live.on);
}
function backupLabel(b, hosts) {
  return `${b.first ? 'Original (first backup this browser took)' : 'Last backup'} · ${esc(b.mode || '?')}${hosts > 1 ? ` · ${esc(b.rec.host || '?')}` : ''} · ${esc(when(b.at))}`;
}
function renderStart() {
  if (!S.ready) { $('ed-start').innerHTML = '<span class="muted">Loading the saved session…</span>'; return; }
  const backups = storedBackups(), rec = App.lastRead, hosts = new Set(backups.map(b => b.rec.host)).size;
  let html = `<button class="primary" data-start="read" ${App.connected && !App.busy ? '' : 'disabled title="Connect first (at the top)"'}>Read the TV</button>`
    + (rec ? `<button data-start="last">Use last TV read (${esc(L.pictureModeName(rec.pictureMode) || 'active')} · ${esc(when(rec.at))})</button>` : '')
    + '<button data-start="file">Open a file (.cube / .json)…</button>';
  for (const b of [...backups.filter(x => !x.first), ...backups.filter(x => x.first)].slice(0, 8)) {
    html += `<button data-start="backup" data-key="${esc(b.key)}">${backupLabel(b, hosts)}</button>`;
  }
  html += '<button data-start="unity" class="small" title="A table that changes nothing: a straight line (unity / identity)">Straight-line table…</button>';
  $('ed-start').innerHTML = html;
  $('ed-startnote').textContent = !App.connected ? 'Not connected: files and backups still open.' : App.canWrite ? '' : 'Uploading is off on this page.';
}
function renderLoadMenu() {
  const backups = storedBackups(), rec = App.lastRead;
  let html = `<button data-load="read" ${App.connected && !App.busy ? '' : 'disabled'}>Read TV now and load it</button>`
    + `<button data-load="last" ${rec ? '' : 'disabled'}>Last TV read${rec ? ` · ${esc(L.pictureModeName(rec.pictureMode) || 'active')} · ${esc(when(rec.at))}` : ' (none yet)'}</button>`
    + '<button data-load="file" title=".cube, backup .json, session .json or shadow preset">From a file…</button>'
    + '<button data-load="unity">Unity (identity)…</button>';
  if (backups.length) {
    const hosts = new Set(backups.map(b => b.rec.host)).size;
    html += `<details class="ed-fmbk"><summary>Backups in this browser (${backups.length > 12 ? '12+' : backups.length})</summary><div>`;
    for (const b of backups.slice(0, 12)) html += `<button data-load="backup" data-key="${esc(b.key)}">${backupLabel(b, hosts)}</button>`;
    html += '</div></details>';
  }
  $('ed-loadbody').innerHTML = html;
}
function renderGuideFind() {
  const v = $('ed-find').value, bits = S.prefs.bits, m = S.map;
  $('ed-find').placeholder = bits === 8 ? '8-bit' : '10-bit';
  [$('ed-find').min, $('ed-find').max] = m.levelRange(bits);
  if (v === '') { $('ed-findinfo').textContent = ''; return; }
  const l = Math.round(Number(v)), [min, max] = m.levelRange(bits);
  if (!Number.isFinite(l) || l < min || l > max) { $('ed-findinfo').textContent = `${min}…${max}`; return; }
  const code = codeOfLevel(l, bits);
  $('ed-findinfo').textContent = `${bits === 8 ? `→ code ${code} ` : ''}→ row ${rowText(m.rowOfCode(code))} · Enter picks it`;
}
// "Pattern on the TV" (LG's test pattern, app.html owns it): it follows the picked row, in 8-bit or 10-bit steps.
function syncPattern() {
  if (!App.pattern) return;
  const s = S.hist.size ? markSel() : null, pick = s ? { row: s.code ? s.code.x : Math.round((s.lo + s.hi) / 2), bits: s.code ? s.code.bits : S.prefs.bits } : null;
  if (pick) pick.label = labelBits();
  App.pattern.follow(pick, { words: S.hist.size ? shown() : null,
    onPick: code => { const b = pick ? pick.bits : S.prefs.bits; pickLevel(b === 8 && code % 4 === 0 ? code / 4 : b === 8 ? Math.round(code / 4) : code, b); } });
}
function renderBefore() {
  if (S.before && !showingBefore()) S.before = null;   // the head moved (an edit, undo, a load): After again
  const on = showingBefore(), b = S.hist.size ? beforeInfo() : null, same = !b || E.wordsEqual(b.words, cur());
  $('editor').classList.toggle('before', on);
  for (const x of $('ed-ba').children) { x.classList.toggle('on', (x.dataset.ba === '1') === on); x.disabled = x.dataset.ba === '1' && same && !on; }
  $('ed-ba').title = b ? `Before: ${b.label}${b.what ? ` (${b.what})` : ''}, as it was before any of your edits. After: with your edits.${same ? ' No edits yet.' : ''} Not a history step: X switches.` : '';
  $('ed-beforebar').hidden = !on;
  if (on) $('ed-beforetext').textContent = `${b.label}${b.what ? ` (${b.what})` : ''}: the table before any of your edits. `
    + (S.live.on ? 'The TV shows it too.' : App.connected && !App.practice ? 'Chart only: the TV keeps what was last uploaded (continuous upload shows Before on the TV).' : App.practice ? 'Chart only: the Practice TV changes with continuous upload on.' : '')
    + ' Editing anything goes back to After.';
}
function render() {
  if (S.hist.size) renderBefore();
  renderTop();
  syncPractice();
  syncPattern();
  if (!S.hist.size) return;
  renderBars();
  drawChart(); drawStrip(); drawNav(); drawTimeline();
  renderWB(); renderInspector(); renderSide(); renderTable();   // side first: it shows the Table pane, which renderTable measures
  renderCompare();
}

// ---------------------------------------------------------------- Compare view (a phone next to the TV)
// The whole screen shows what the TV should show for the bars it shows (or the guide's bars, with no pattern on):
// LGLUT.ref draws each code as BT.1886 asks, on this screen's own white, which the user sets first by matching the
// screen's brightness to the TV on a full field. A strip at the bottom has the level, the white balance slider,
// continuous upload and the pattern on the TV. Tap the picture to hide the strip, swipe sideways to change level.
const CMP = { open: false, key: '', bare: false, sx: null, rep: 0 };
function cmpOpen() {
  if (!S.hist.size) return;
  if (S.prefs.panel !== 'wb') setPref('panel', 'wb');
  if (!WB_GRID_TAB[S.prefs.wbTab]) wbSetTab('220');
  Object.assign(CMP, { open: true, key: '', bare: false });
  $('ed-cmpview').hidden = false; document.documentElement.classList.add('cmp-open');
  if (App.pageBlack) App.pageBlack(true);
  if (App.awake) App.awake('compare', true);
  renderSoon();
}
function cmpClose() {
  if (!CMP.open) return;
  CMP.open = false; cmpRepeat(0);
  $('ed-cmpview').hidden = true; document.documentElement.classList.remove('cmp-open');
  if (App.pageBlack) App.pageBlack(false);
  if (App.awake) App.awake('compare', false);
  renderSoon();
}
// Target and the phone's black, as the reference page (ref.html) on this phone saved them; its defaults otherwise.
function cmpRefOpts() {
  let p = {};
  try { p = JSON.parse(App.store.get('lgweblut.ref') || '{}') || {}; } catch {}
  const o = { gamma: p.v === 2 && L.ref.GAMMAS.includes(p.gamma) ? p.gamma : 'srgb', decode: L.ref.DECODES.includes(p.decode) ? p.decode : 'srgb',
    lb: (Number.isFinite(p.lb) ? p.lb : 0.005) / (Number.isFinite(p.lw) && p.lw >= 10 ? p.lw : 100), floor: Number.isInteger(p.floor) ? p.floor : 1 };
  return o;
}
// The bars as the TV has them, in this canvas's pixels.
function cmpRegions(W) {
  const v = App.pattern && App.pattern.bars ? App.pattern.bars() : null;
  return v ? v.bars.map(b => ({ x0: Math.round(b.x0 / v.width * W), x1: Math.round(b.x1 / v.width * W), code: b.c, pick: b.pick })) : [];
}
function cmpDraw() {
  const cv = $('ed-cmpcv'), dpr = window.devicePixelRatio || 1, cw = window.innerWidth, ch = window.innerHeight;
  const W = Math.round(cw * dpr), H = Math.round(ch * dpr), regs = cmpRegions(W);
  const key = `${W}x${H}|${regs.map(r => `${r.x0}:${r.code}`).join(',')}|${App.store.get('lgweblut.ref') || ''}`;
  if (key !== CMP.key) {   // only when the bars change: a full repaint is a few million pixels
    CMP.key = key;
    cv.style.width = `${cw}px`; cv.style.height = `${ch}px`;
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext('2d', { alpha: false }), img = g.createImageData(W, H);
    L.ref.paint(img, regs, cmpRefOpts());
    g.putImageData(img, 0, 0);
  }
  $('ed-cmplabels').innerHTML = regs.map(r => `<span class="${r.pick ? 'pick' : ''}" style="left:${((r.x0 + r.x1) / 2 / W) * 100}%">${L.itpg.codeLabel(r.code, labelBits())}</span>`).join('');
}
function renderCompare() {
  if (!CMP.open) return;
  if (!S.hist.size || !wbFineOpen()) { cmpClose(); return; }
  cmpDraw();
  const f = pick(), g = grid(), k = S.wb.k, locked = fineLocked(), canTV = App.connected && App.canWrite;
  $('ed-cmpview').classList.toggle('bare', CMP.bare);
  $('ed-cmplv').textContent = `${cap(g.unit)} ${f.at}`;
  $('ed-cmpprev').disabled = f.lo <= g.first; $('ed-cmpnext').disabled = f.hi >= g.last;
  for (const b of $('ed-cmpk').children) { b.classList.toggle('on', +b.dataset.k === k); b.title = `${WB_NAMES[+b.dataset.k]} (${'rgbw'[+b.dataset.k].toUpperCase()})`; }
  $('ed-cmpval').textContent = clicks(wbValue(wbNow(), 'fine', k)) || '0';
  $('ed-cmpdown').disabled = $('ed-cmpup').disabled = locked;
  const live = $('ed-cmplive');
  live.textContent = S.live.on ? '■ Stop upload' : '● Continuous upload';
  live.classList.toggle('liveon', S.live.on);
  live.disabled = !S.live.on && !canTV;
  live.title = S.live.on ? 'Stop writing every change to the TV' : !App.connected ? 'Connect to the TV first' : !App.canWrite ? App.NO_WRITE : 'Write every change to the TV as you make it (one calibration banner on the TV first)';
  const kind = App.pattern ? App.pattern.kind : 'off';
  for (const b of $('ed-cmppat').children) { b.classList.toggle('on', b.dataset.pat === (kind === 'ladder' ? 'ladder' : 'off')); b.disabled = !canTV; }
  const m = $('ed-msg'), why = locked ? `${cap(g.unit)} ${g.first} is video black and locked (Unlock black in the editor).` : '';
  $('ed-cmpmsg').textContent = why || (m ? m.textContent : '');
  $('ed-cmpmsg').className = !why && m && m.classList.contains('bad') ? 'bad' : '';
}
// − / +: one step on press, then repeats while held (as a key does).
function cmpRepeat(dir) {
  clearTimeout(CMP.rep); CMP.rep = 0;
  if (!dir) return;
  wbNudge('fine', S.wb.k, dir);
  const again = delay => { CMP.rep = setTimeout(() => { if (!CMP.open) return; wbNudge('fine', S.wb.k, dir); again(110); }, delay); };
  again(450);
}
function wireCompare() {
  const pb = $('ed-patboost');
  if (App.pattern && 'boost' in App.pattern) { pb.value = String(App.pattern.boost); pb.onchange = () => { App.pattern.boost = +pb.value; }; }
  else pb.closest('.line').hidden = true;
  $('ed-cmpopen').onclick = cmpOpen;
  $('ed-tvmenu').addEventListener('click', e => { if (e.target.closest('.menu-body button')) $('ed-tvmenu').open = false; });
  $('ed-cmpclose').onclick = cmpClose;
  $('ed-cmpprev').onclick = () => wbStep(-1);
  $('ed-cmpnext').onclick = () => wbStep(1);
  $('ed-cmpk').onclick = e => { const b = e.target.closest('button[data-k]'); if (b) { S.wb.k = +b.dataset.k; note(`− + move ${WB_NAMES[S.wb.k]}`); renderSoon(); } };
  for (const [id, dir] of [['ed-cmpdown', -1], ['ed-cmpup', 1]]) {
    const b = $(id);
    b.addEventListener('pointerdown', e => { if (b.disabled) return; e.preventDefault(); b.setPointerCapture(e.pointerId); cmpRepeat(dir); });
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(t, () => cmpRepeat(0));
  }
  $('ed-cmplive').onclick = () => toggleLive();
  $('ed-cmppat').onclick = e => { const b = e.target.closest('button[data-pat]'); if (b && App.pattern && App.pattern.choose) App.pattern.choose(b.dataset.pat); };
  const view = $('ed-cmpview');
  // Tap the picture: hide or show the strip. Swipe sideways: next / previous level.
  view.addEventListener('pointerdown', e => { if (!e.target.closest('#ed-cmpbar')) CMP.sx = { x: e.clientX, y: e.clientY }; });
  view.addEventListener('pointerup', e => {
    const s0 = CMP.sx; CMP.sx = null;
    if (!s0 || e.target.closest('#ed-cmpbar')) return;
    const dx = e.clientX - s0.x, dy = e.clientY - s0.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) wbStep(dx < 0 ? 1 : -1);
    else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) { CMP.bare = !CMP.bare; renderSoon(); }
  });
  window.addEventListener('resize', () => { if (CMP.open) renderSoon(); });
}

// ---------------------------------------------------------------- tooltips

function showTip(el, html, x, y, { above = false } = {}) {
  el.innerHTML = html; el.hidden = false;
  const box = el.parentElement.getBoundingClientRect(), tw = el.offsetWidth, tH = el.offsetHeight;
  el.style.left = `${Math.max(4, Math.min(box.width - tw - 4, x + 14))}px`;
  el.style.top = `${above ? -tH - 6 : Math.max(4, y - tH - 10)}px`;
}
function chartTip(p) {
  const r = p.r, words = shown(), cmp = cmpInfo(), ref = cmp && cmp.words, a = an(), m = S.map;
  const codes = (m.approx ? '≈ ' : '') + m.codesForRow(r).join(' · ');
  const lv = m.levelsForRow(r).join(', ');
  const fl = ['', 'no rise over the row below', 'step under half', 'step over twice'][a.flags[r]];
  let t = `row ${r}${r > m.lastRow ? ' · headroom' : m.isUnread(r) ? ` · ${NOT_READ}` : ` · code ${codes || '—'}`}${lv ? ` · 8-bit ${lv}` : ''}${S.locks[r] ? ' · 🔒' : ''}${fl ? ` · ${fl}` : ''}\n`;
  for (let c = 0; c < 3; c++) {
    const v = words[c * N + r];
    t += `<span class="c${CH[c]}">${CH[c]}</span> ${fmtW(v).padStart(7)}  Δid ${fmtD(v - E.identityWord(r)).padStart(6)}${ref ? `  Δcmp ${fmtD(v - ref[c * N + r]).padStart(6)}` : ''}  step ${r ? fmtD(v - words[c * N + r - 1]).padStart(6) : '     —'}\n`;
  }
  if (S.prefs.tool === 'pencil' || S.prefs.tool === 'adjust') t += `<span class="muted">pointer: ${p.val.toFixed(unitDp() + 1)} (${MODES.find(x => x.id === chartMode()).label})</span>`;
  showTip($('ed-tip'), t.trimEnd(), p.px, p.py);
}

// ---------------------------------------------------------------- chart gestures

function chartPt(e) {
  const rect = $('ed-chart').getBoundingClientRect(), px = e.clientX - rect.left, py = e.clientY - rect.top, geo = S.geo;
  const row = rowAtX(px, geo.w);
  return { px, py, row, r: clampRow(row), val: geo.y0 + (1 - (py - PAD.t) / (geo.h - PAD.t - PAD.b)) * (geo.y1 - geo.y0) };
}
// One gesture = one history step: the first change adds it, later moves rewrite it, returning to the start removes it.
function strokeCommit(res, label) {
  const st = S.stroke, mine = st.node !== null && S.hist.current === st.node && S.hist.canAmend();
  const out = over(res.words, st.ly, st.shown);
  if (E.wordsEqual(res.words, st.base)) { if (mine) { S.hist.drop(); st.node = null; } }
  else if (mine) S.hist.amend(out.words, label, out.layer);
  else { S.hist.add(out.words, { label, layer: out.layer }); st.node = S.hist.current; }
  st.res = res; st.label = label;
  S.ver++;
  renderSoon();
}
function applyAdjust() {
  const st = S.stroke, sel = S.sel;
  const res = E.nudge(st.base, { lo: sel.lo, hi: sel.hi, feather: S.prefs.feather, channels: S.prefs.channels, mode: 'words', amount: st.amount, locks: S.locks });
  strokeCommit(res, `Drag ${chName(S.prefs.channels)} ${amountText('words', st.amount)} · ${where(sel)}`);
}
function strokeAdd(p) {
  const st = S.stroke;
  if (st.last && st.last.r !== p.r) {
    const a = st.last, n = Math.abs(p.r - a.r), dir = Math.sign(p.r - a.r);
    for (let i = 1; i < n; i++) st.pts.set(a.r + dir * i, a.val + (p.val - a.val) * i / n);
  }
  st.pts.set(p.r, p.val);
  st.last = { r: p.r, val: p.val };
}
function applyStroke() {
  const st = S.stroke, rows = [...st.pts.keys()], lo = Math.min(...rows), hi = Math.max(...rows), ch = S.prefs.channels, k = unitK();
  const cmp = cmpInfo(), ref = cmp && cmp.words, mode = chartMode();
  let value, label;
  if (st.kind === 'eraser') {
    const to = cmpUnder(cmp);
    value = (r, c) => (st.pts.has(r) ? to[c * N + r] : st.base[c * N + r]);
    label = `Erase ${chName(ch)} → ${cmp.label} · ${rowsText(lo, hi)}`;
  } else {
    // The active channels' average follows the pointer and each keeps its offset from the others (white balance);
    // with one channel active that is the channel itself.
    const act = [0, 1, 2].filter(c => ch[c]);
    value = (r, c) => {
      if (!st.pts.has(r)) return st.base[c * N + r];
      const mean = act.reduce((s, a) => s + seriesVal(st.shown, a, r, ref, mode), 0) / act.length / k;
      return st.conv(r, c, st.shown[c * N + r] + st.pts.get(r) / k - mean);
    };
    label = `Pencil ${chName(ch)} · ${rowsText(lo, hi)}`;
  }
  strokeCommit(E.paint(st.base, { lo, hi, value, feather: S.prefs.feather, channels: ch, locks: S.locks }), label);
}
function onChartDown(e) {
  if (!S.hist.size) return;
  const cv = $('ed-chart'), p = chartPt(e);
  if (e.button === 1 || (e.button === 0 && S.space)) {
    e.preventDefault();
    cv.setPointerCapture(e.pointerId);
    S.stroke = { kind: 'pan', x: p.px, view: { ...S.prefs.view } };
    return;
  }
  if (e.button !== 0) return;
  cv.setPointerCapture(e.pointerId);
  const tool = S.prefs.tool, yr = [S.geo.y0, S.geo.y1], handle = wbHandleAt(p.px, p.py);
  if (handle !== null) { wbPick(handle, { reveal: false }); S.run = null; S.stroke = { kind: 'wbpoint', px: p.px, off: p.row - wbNow().points[handle].row, moved: false }; return; }
  if (tool === 'select') {
    if (e.shiftKey && wbFineOpen() && advRanges()) { const a = gRow(pick().anchor); selRows(a, p.r, a); }
    else if (e.shiftKey && S.sel && !S.sel.code) selRows(S.sel.anchor, p.r, S.sel.anchor); else selRows(p.r, p.r, p.r);
    S.stroke = { kind: 'select', anchor: S.sel.anchor };
    return;
  }
  if (!S.prefs.channels.some(Boolean)) { note('No channel is active: press W for all, or R, G, B.'); return; }
  S.run = null; S.flip = null;
  if (tool === 'adjust') {
    const f = S.prefs.feather + 1;
    if (!S.sel || p.r < S.sel.lo - f || p.r > S.sel.hi + f) selRows(p.r, p.r, p.r);
    S.stroke = { kind: 'adjust', py: p.py, base: under(), ly: layer(), shown: cur(), node: null, yr, amount: 0 };
    return;
  }
  if (tool === 'pencil' && ['step', 'wb'].includes(chartMode())) { note('Draw sets values: switch the chart (⚙ Chart) to Change from identity, Output value or Change from compare.'); return; }
  if (tool === 'eraser' && !cmpInfo()) { note('Nothing to erase back to yet.'); return; }
  const ly = layer();
  S.stroke = { kind: tool, base: under(), ly, shown: cur(), conv: W.under(under(), ly && ly.wb), node: null, yr, pts: new Map(), last: null };
  strokeAdd(p); applyStroke();
}
function onChartMove(e) {
  if (!S.hist.size) return;
  const p = chartPt(e), st = S.stroke;
  S.hover = { row: p.r };
  if (st) {
    if (st.kind === 'pan') {
      const dr = (p.px - st.x) / (S.geo.w - PAD.l - PAD.r) * (st.view.x1 - st.view.x0);
      setView(st.view.x0 - dr, st.view.x1 - dr);
    } else if (st.kind === 'wbpoint') {
      if (Math.abs(p.px - st.px) > 4) st.moved = true;
      if (st.moved) wbMoveTo(Math.max(1, Math.min(N - 1, Math.round(p.row - st.off))), 'wb:move');
    } else if (st.kind === 'select') {
      if (wbFineOpen() && !advRanges()) { if (pick().at !== fineNear(p.r)) selRows(p.r, p.r); }   // one level at a time: dragging scrubs
      else if (!S.sel || S.sel.hi !== Math.max(st.anchor, p.r) || S.sel.lo !== Math.min(st.anchor, p.r)) selRows(st.anchor, p.r, st.anchor);
    } else if (st.kind === 'adjust') {
      const perPx = (st.yr[1] - st.yr[0]) / (S.geo.h - PAD.t - PAD.b);
      let amount = (st.py - p.py) * perPx / unitK();
      if (e.shiftKey) amount /= 10;
      amount = Math.round(amount);
      if (amount !== st.amount) { st.amount = amount; applyAdjust(); }
    } else { strokeAdd(p); applyStroke(); }
  }
  if (!st) S.wb.hover = wbHandleAt(p.px, p.py);
  chartTip(p);
  renderSoon();
}
function onChartUp(e) {
  const st = S.stroke;
  if (!st) return;
  S.stroke = null;
  try { $('ed-chart').releasePointerCapture(e.pointerId); } catch { /* already released */ }
  if (st.kind === 'wbpoint') { S.run = null; scheduleLive(); }
  else if (st.kind !== 'pan' && st.kind !== 'select') {
    if (st.node !== null) after(st.res, st.label);
    else note(st.kind === 'adjust' ? 'Drag up or down to raise or lower the selection.' : 'No change.');
  }
  renderSoon();
}
function onChartWheel(e) {
  const zoomIt = e.ctrlKey || e.metaKey || e.altKey, panIt = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
  if (!zoomIt && !panIt) return;   // plain wheel scrolls the page
  e.preventDefault();
  const v = S.prefs.view, span = v.x1 - v.x0, pw = S.geo.w - PAD.l - PAD.r;
  if (zoomIt) zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? 0.01 : 0.004)), rowAtX(chartPt(e).px, S.geo.w));
  else { const d = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX; setView(v.x0 + d / pw * span, v.x1 + d / pw * span); }
}

// ---------------------------------------------------------------- wiring

function wire() {
  wireWB(); wireCompare();
  const chart = $('ed-chart');
  chart.addEventListener('pointerdown', onChartDown);
  chart.addEventListener('pointermove', onChartMove);
  chart.addEventListener('pointerup', onChartUp);
  chart.addEventListener('pointercancel', onChartUp);
  chart.addEventListener('pointerleave', () => { if (!S.stroke) { S.hover = null; S.wb.hover = null; $('ed-tip').hidden = true; renderSoon(); } });
  chart.addEventListener('wheel', onChartWheel, { passive: false });
  chart.addEventListener('dblclick', () => (S.sel || wbOpen() ? fitSel() : setView(VIEWS[1].x0, VIEWS[1].x1)));

  // Overview: drag the window to pan, its edges to zoom, drag outside it to draw a new window, click to jump there,
  // double-click for all rows. Wheel zooms around the pointer; sideways or ⇧ wheel pans.
  const nav = $('ed-nav');
  const navPt = e => { const r = nav.getBoundingClientRect(); return { px: e.clientX - r.left, py: e.clientY - r.top }; };
  const navCursor = k => ({ l: 'ew-resize', r: 'ew-resize', move: 'grab', bar: 'grab', out: 'pointer' })[k];
  nav.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !S.hist.size) return;
    try { nav.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    const { px, py } = navPt(e), row = navRow(px, S.nav.w), v = S.prefs.view, k = navHit(px, py);
    if (viewAnim) setView(v.x0, v.x1);   // stop easing, drag from here
    S.nav.drag = k === 'out' ? { kind: 'brush', start: row, px0: px, moved: false } : { kind: k, off: row - v.x0, span: v.x1 - v.x0 };
    if (k === 'move' || k === 'bar') nav.style.cursor = 'grabbing';
    renderSoon();
  });
  nav.addEventListener('pointermove', e => {
    const { px, py } = navPt(e), d = S.nav.drag, row = Math.max(-0.5, Math.min(N - 0.5, navRow(px, S.nav.w))), v = S.prefs.view;
    if (!d) { const k = navHit(px, py); if (k !== S.nav.hover) { S.nav.hover = k; nav.style.cursor = navCursor(k); renderSoon(); } return; }
    if (d.kind === 'l') setView(Math.min(row, v.x1 - 8), v.x1);
    else if (d.kind === 'r') setView(v.x0, Math.max(row, v.x0 + 8));
    else if (d.kind === 'move' || d.kind === 'bar') setView(row - d.off, row - d.off + d.span);
    else {
      if (Math.abs(px - d.px0) > 3) d.moved = true;
      if (d.moved) setView(Math.min(d.start, row), Math.max(d.start, row));
    }
  });
  const navUp = e => {
    const d = S.nav.drag;
    if (!d) return;
    S.nav.drag = null;
    try { nav.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    if (d.kind === 'brush' && !d.moved) { const v = S.prefs.view, s = v.x1 - v.x0; setView(d.start - s / 2, d.start + s / 2, { animate: true }); }
    const { px, py } = navPt(e); S.nav.hover = navHit(px, py); nav.style.cursor = navCursor(S.nav.hover);
    renderSoon();
  };
  nav.addEventListener('pointerup', navUp);
  nav.addEventListener('pointercancel', navUp);
  nav.addEventListener('pointerleave', () => { if (!S.nav.drag && S.nav.hover) { S.nav.hover = null; renderSoon(); } });
  nav.addEventListener('dblclick', fitAll);
  nav.addEventListener('wheel', e => {
    if (!S.hist.size) return;
    e.preventDefault();
    const v = S.prefs.view, span = v.x1 - v.x0;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const d = (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) / (S.nav.w - PAD.l - PAD.r) * N;
      setView(v.x0 + d, v.x1 + d);
    } else {
      const at = Math.max(v.x0, Math.min(v.x1, navRow(navPt(e).px, S.nav.w)));
      zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? 0.01 : 0.004)), at);
    }
  }, { passive: false });

  const strip = $('ed-strip');
  const levelAt = e => {
    const rect = strip.getBoundingClientRect(), px = e.clientX - rect.left, w = rect.width, cells = stripCells();
    let best = null, bd = Infinity;
    for (const l of cells) { const d = Math.abs(xOf(S.map.rowOfCode(codeOfLevel(l)), w) - px); if (d < bd) { bd = d; best = l; } }
    return { l: best, px, py: e.clientY - rect.top + strip.offsetTop };
  };
  strip.addEventListener('pointerdown', e => {
    const { l } = levelAt(e);
    if (l === null) return;
    if (e.shiftKey && wbFineOpen() && advRanges()) finePick(pick().anchor, fineNear(S.map.rowOfCode(codeOfLevel(l)))); else selCode(codeOfLevel(l), S.prefs.bits, l);
  });
  strip.addEventListener('pointermove', e => {
    const { l, px, py } = levelAt(e);
    if (l === null) return;
    const bits = S.prefs.bits, code = codeOfLevel(l), row = S.map.rowOfCode(code), d = E.driveAt(shown(), row);
    const s = E.levelSteps(shown(), S.map, { bits, from: l, to: l })[0];
    const ideal = l > S.map.levelRange(bits)[0] ? (row - S.map.rowOfCode(codeOfLevel(l - 1))) * CW : 0;
    showTip($('ed-tip'), `${bits === 8 ? `8-bit ${l} → code ${code}` : `code ${code}`} → row ${rowText(row)}\n`
      + `output R ${fmtW(d[0])}  G ${fmtW(d[1])}  B ${fmtW(d[2])}\n`
      + (s.step === null || !ideal ? '' : `step from ${l - 1}: ${fmtD(s.step)} (${Math.round(s.step / ideal * 100)} % of identity)${s.step <= 0 ? ` · the same output as ${l - 1}` : ''}`), px, py);
  });
  strip.addEventListener('pointerleave', () => { $('ed-tip').hidden = true; });

  const tl = $('ed-timeline');
  const eventAt = e => {
    const rect = tl.getBoundingClientRect(), px = e.clientX - rect.left;
    let best = null, bd = 9;
    for (const it of S.tl.layout) { const d = Math.abs(it.x - px); if (d < bd) { bd = d; best = it; } }
    return best ? { e: S.hist.events[best.i], x: best.x } : null;
  };
  tl.addEventListener('pointermove', e => {
    const hit = eventAt(e), tip = $('ed-tltip');
    if (!hit) { tip.hidden = true; return; }
    const ev = hit.e, n = S.hist.get(ev.id);
    let t = '';
    if (ev.type === 'node') {
      const lw = liveWrites().get(ev.id);
      t = `${n.kind === 'load' ? 'Loaded' : n.kind === 'tv' ? 'TV state' : 'Edit'} · ${when(ev.at)}\n${n.name ? `★ ${n.name} · ` : ''}${n.label}`
        + (lw ? `\nContinuous upload → ${lw.mode || '?'} · ${lw.verified ? 'verified' : 'not verified'} · ${when(lw.at)}${lw.writes > 1 ? ` (${lw.writes} writes)` : ''}` : '');
    }
    else if (ev.type === 'upload') t = `Upload ${ev.ok ? (ev.verified ? 'verified' : 'not verified') : ev.aborted ? 'stopped (nothing written)' : 'failed'} → ${ev.mode || '?'} · ${when(ev.at)}${ev.live ? ' · continuous' : ''}\n${n.name ? `★ ${n.name} · ` : ''}${n.label}${ev.error ? `\n${ev.error}` : ''}`;
    else if (ev.type === 'read') t = `TV read (matched a known state) · ${when(ev.at)}\n${n.label}`;
    showTip(tip, esc(t) + (ev.id === S.hist.current ? '\n(current)' : '\nclick to go here'), hit.x, 0, { above: true });
  });
  tl.addEventListener('pointerleave', () => { $('ed-tltip').hidden = true; });
  tl.addEventListener('click', e => { const hit = eventAt(e); if (hit) jumpTo(hit.e.id); });
  tl.addEventListener('wheel', e => {
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (!d) return;
    e.preventDefault();
    S.tl.off += Math.sign(d) * Math.max(1, Math.round(Math.abs(d) / 20));
    S.tl.follow = S.tl.off + 1 >= (S.tl.n || 0) - Math.floor(($('ed-timeline').clientWidth - 86) / 7);
    renderSoon();
  }, { passive: false });

  // table
  const box = $('ed-table');
  box.addEventListener('scroll', () => { renderTable(); });
  $('ed-trows').addEventListener('click', e => {
    const rowEl = e.target.closest('.vt-row');
    if (!rowEl) return;
    if (rowEl.dataset.l !== undefined) {   // By level: pick the level (as in the strip); ⇧ picks the rows in between
      const l = +rowEl.dataset.l, bits = S.prefs.bits, code = codeOfLevel(l, bits);
      if (!e.shiftKey || !S.sel) { selCode(code, bits, l); return; }
      selRows(S.sel.anchor, S.map.rowOfCode(code), S.sel.anchor);
      return;
    }
    const r = +rowEl.dataset.r;
    if (e.target.closest('.lk') && advRows()) {   // locks are row editing
      S.locks[r] = S.locks[r] ? 0 : 1; S.lockVer++; S.run = null; saveSoon();
      note(`${S.locks[r] ? 'Locked' : 'Unlocked'} row ${r}`); renderSoon();
      return;
    }
    if (e.shiftKey && S.sel && !S.sel.code) selRows(S.sel.anchor, r, S.sel.anchor); else selRows(r, r, r);
  });
  $('ed-trows').addEventListener('dblclick', e => {
    const cell = e.target.closest('.v'), rowEl = e.target.closest('.vt-row');
    if (!cell || !rowEl || !advRows()) return;   // typing a value is row editing
    const r = +rowEl.dataset.r, c = +cell.dataset.c, inp = $('ed-cellinput');
    inp.dataset.r = r; inp.dataset.c = c;
    inp.style.top = `${r * ROW_H}px`; inp.style.left = `${cell.offsetLeft + rowEl.offsetLeft - 4}px`; inp.style.width = `${cell.offsetWidth + 8}px`;
    inp.value = fmtW(cur()[c * N + r]); inp.hidden = false; inp.focus(); inp.select();
  });
  const cellDone = commit => {
    const inp = $('ed-cellinput');
    if (inp.hidden) return;
    inp.hidden = true;
    if (commit) setValue(+inp.dataset.r, +inp.dataset.c, inp.value);
  };
  $('ed-cellinput').addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); cellDone(true); }
    else if (e.key === 'Escape') { e.preventDefault(); cellDone(false); }
    e.stopPropagation();
  });
  $('ed-cellinput').addEventListener('blur', () => cellDone(true));
  $('ed-flagsum').addEventListener('click', e => {
    const b = e.target.closest('button[data-jump]');
    if (!b) return;
    const f = +b.dataset.jump;
    if (S.prefs.tview === 'levels') {   // the next level with that flag after the selection
      const { list, bits, from } = levelTable(), sel = S.sel, n = list.length;
      let start = 0;
      if (sel) start = sel.code && sel.code.bits === bits ? sel.code.level - from + 1 : Math.max(0, list.findIndex(x => x.row > sel.hi));
      for (let i = 0; i < n; i++) { const x = list[(start + i) % n]; if (x.flag === f) { pickLevel(x.level, bits); return; } }
    } else {
      const a = an(), start = S.sel ? S.sel.hi + 1 : 0;
      for (let i = 0; i < N; i++) { const r = (start + i) % N; if (a.flags[r] === f) { selRows(r, r, r); return; } }
    }
    note('None of those.');
  });

  // inspector
  for (let c = 0; c < 3; c++) {
    const inp = $(`ed-v${c}`);
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); if (S.sel && S.sel.lo === S.sel.hi && !S.sel.code) setValue(S.sel.lo, c, inp.value); inp.blur(); }
      else if (e.key === 'Escape') { inp.blur(); renderSoon(); }
      e.stopPropagation();
    });
  }
  $('ed-pad').addEventListener('click', e => {
    const b = e.target.closest('button[data-dir]');
    if (!b) return;
    const ch = b.dataset.ch === 'w' ? [1, 1, 1] : [0, 1, 2].map(i => (i === +b.dataset.ch ? 1 : 0));
    setPref('channels', ch);   // the arrow keys and drag follow the last column used
    nudge(+b.dataset.dir, { channels: ch, mult: e.shiftKey ? 10 : 1 });
  });
  $('ed-step').addEventListener('change', e => { setPref('step', e.target.value); S.run = null; });
  $('ed-feather').addEventListener('change', e => setFeather(Number(e.target.value)));
  $('ed-movebtns').addEventListener('click', e => { const b = e.target.closest('button[data-move]'); if (b) moveSel(+b.dataset.move, e); });
  $('ed-fm').onclick = () => setFeather(S.prefs.feather - 1);
  $('ed-fp').onclick = () => setFeather(S.prefs.feather + 1);
  const shape = fn => () => { $('ed-shapemenu').open = false; fn(); };
  $('ed-line').onclick = shape(() => toolLine(false));
  $('ed-black').onclick = shape(() => toolLine(true));
  $('ed-revert').onclick = shape(toolRevert);
  $('ed-lock').onclick = toolLock;

  // bars
  $('ed-undo').onclick = undo; $('ed-redo').onclick = redo;
  $('ed-snap').onclick = () => saveState();
  $('ed-tools').addEventListener('click', e => { const b = e.target.closest('button[data-tool]'); if (b) setPref('tool', b.dataset.tool); });
  $('ed-modes').addEventListener('click', e => { const b = e.target.closest('button[data-mode]'); if (b) setPref('mode', b.dataset.mode); });
  $('ed-units').addEventListener('click', e => { const b = e.target.closest('button[data-units]'); if (b) setPref('units', b.dataset.units); });
  $('ed-cmp').addEventListener('change', e => { const v = e.target.value; S.cmp = v === 'tv' || v === 'start' ? v : Number(v); S.cmpKey = ''; saveSoon(); renderSoon(); });
  $('ed-viewbtns').addEventListener('click', e => { const b = e.target.closest('button[data-view]'); if (b) { const p = VIEWS[+b.dataset.view]; setView(p.x0, p.x1, { animate: true }); } });
  $('ed-zoomin').onclick = () => zoom(0.6, undefined, { animate: true });
  $('ed-zoomout').onclick = () => zoom(1 / 0.6, undefined, { animate: true });
  $('ed-nbbtns').addEventListener('click', e => { const b = e.target.closest('button[data-nb]'); if (b) { const p = levelView(+b.dataset.nb); setView(p.x0, p.x1, { animate: true }); } });
  $('ed-zoomlvl').onclick = fitAll; $('ed-all').onclick = fitAll;
  $('ed-panl').onclick = () => panBy(-0.5); $('ed-panr').onclick = () => panBy(0.5);
  $('ed-fit').onclick = fitSel;
  $('ed-legend').addEventListener('change', e => { const i = +e.target.dataset.show; const s = S.prefs.show.slice(); s[i] = e.target.checked ? 1 : 0; setPref('show', s); });
  $('ed-map').addEventListener('change', e => { S.prefs.mapping = e.target.value; mapChanged(); });
  $('ed-inputbtn').addEventListener('click', e => { e.stopPropagation(); $('ed-chartmenu').open = true; $('ed-chartmenu').scrollIntoView({ block: 'nearest' }); $('ed-map').focus(); });
  for (const [id, k] of [['ed-cblack', 'blackCode'], ['ed-cwhite', 'whiteCode'], ['ed-crow', 'whiteRow']]) {
    $(id).addEventListener('change', e => { S.prefs.custom = { ...S.prefs.custom, [k]: Math.round(Number(e.target.value)) }; mapChanged(); });
  }
  $('ed-rowsadv').addEventListener('change', e => { setPref('rowsPanel', e.target.checked ? 1 : 0); if (!e.target.checked) { setPref('tool', 'select'); setPanel('wb'); } });
  $('ed-advranges').addEventListener('change', e => {
    setPref('wbRanges', e.target.checked ? 1 : 0);
    if (e.target.checked) return;
    for (const [k, f] of Object.entries(S.wb.picks)) S.wb.picks[k] = { lo: f.at, hi: f.at, at: f.at, anchor: f.at };
    if (wbFineOpen()) finePick(pick().at);
  });
  $('ed-wbpushpref').addEventListener('change', e => { setPref('wbPush', e.target.value); S.wb.push = null; });
  $('ed-advlg').addEventListener('change', e => { setPref('wbLG', e.target.checked ? 1 : 0); if (!e.target.checked && !wbTabShown(S.prefs.wbTab)) wbSetTab('220'); });
  $('ed-bits').addEventListener('click', e => { const b = e.target.closest('button[data-bits]'); if (b) { setPref('bits', +b.dataset.bits); renderGuideFind(); } });
  $('ed-find').addEventListener('input', renderGuideFind);
  $('ed-find').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const l = Math.round(Number($('ed-find').value));
      if ($('ed-find').value !== '' && Number.isFinite(l)) pickLevel(l);
    }
    e.stopPropagation();
  });

  // TV bar
  $('ed-read').onclick = () => readTVNow();
  $('ed-upload').onclick = uploadCurrent;
  $('ed-live').onclick = toggleLive;
  $('ed-calidle').innerHTML = CAL_IDLE.map(m => `<option value="${m}">${m} min</option>`).join('');
  $('ed-calidle').onchange = e => { setPref('calIdle', +e.target.value); App.setCalIdle(S.prefs.calIdle * 60000); };
  $('ed-calkeep').onclick = () => { lastTouch = 0; touchLive(); };
  for (const t of ['keydown', 'pointerdown', 'wheel']) document.addEventListener(t, touchLive, { passive: true, capture: true });
  $('ed-flip').onclick = () => { $('ed-tvmenu').open = false; flipAB(); };

  // menus
  const closeFile = fn => () => { $('ed-filemenu').open = false; fn(); };
  $('ed-filemenu').addEventListener('toggle', e => { if (e.target.open) { renderLoadMenu(); renderSession(); } });
  $('ed-loadbody').addEventListener('click', e => {
    const b = e.target.closest('button[data-load]');
    if (!b) return;
    $('ed-filemenu').open = false;
    startAction(b.dataset.load, b.dataset.key);
  });
  $('ed-start').addEventListener('click', e => { const b = e.target.closest('button[data-start]'); if (b) startAction(b.dataset.start, b.dataset.key); });
  document.addEventListener('click', e => {
    for (const d of host.querySelectorAll('details.menu[open]')) if (!d.contains(e.target)) d.open = false;
  });
  $('ed-file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) loadFile(f); });
  $('ed-sessionfile').addEventListener('change', async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try { await importSession(JSON.parse(await f.text()), f.name); } catch (err) { note(`${f.name}: ${err.message}`, 'bad'); }
  });
  $('ed-xcube').onclick = closeFile(exportCube);
  $('ed-xjson').onclick = closeFile(exportJSON);

  // side
  $('ed-tabs').addEventListener('click', e => { const b = e.target.closest('button[data-tab]'); if (b) { S.tScroll = true; setPref('tab', b.dataset.tab); } });
  $('ed-tview').addEventListener('click', e => { const b = e.target.closest('button[data-tview]'); if (b) { S.tScroll = true; setPref('tview', b.dataset.tview); } });
  $('ed-tdelta').addEventListener('click', e => { const b = e.target.closest('button[data-tdelta]'); if (b && !b.disabled) setPref('tdelta', b.dataset.tdelta); });
  $('ed-hlist').addEventListener('click', e => {
    const item = e.target.closest('.hi');
    if (!item) return;
    const id = +item.dataset.id, act = e.target.closest('button[data-act]');
    if (act && act.dataset.act === 'cmp') { S.cmp = id; S.cmpKey = ''; saveSoon(); note(`Comparing with: ${S.hist.get(id).name || S.hist.get(id).label}`); renderSoon(); return; }
    if (act && act.dataset.act === 'name') { jumpTo(id); saveState(); return; }
    jumpTo(id);
  });
  $('ed-snap2').onclick = () => { saveState($('ed-snapname').value); $('ed-snapname').value = ''; };
  $('ed-snapname').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('ed-snap2').click(); } e.stopPropagation(); });
  $('ed-slist').addEventListener('click', e => {
    const card = e.target.closest('.card'), b = e.target.closest('button[data-act]');
    if (!card || !b) return;
    const id = +card.dataset.id, n = S.hist.get(id);
    switch (b.dataset.act) {
      case 'go': jumpTo(id); break;
      case 'cmp': S.cmp = id; S.cmpKey = ''; saveSoon(); note(`Comparing with ★ ${n.name}`); renderSoon(); break;
      case 'up': if (S.live.on) note('Stop continuous upload first (or go to the state: continuous upload sends it).'); else uploadNode(id); break;
      case 'cube': exportCube(id); break;
      case 'json': exportJSON(id); break;
      case 'rename': App.ask({ title: 'Rename save state', input: n.name, ok: 'Rename' }).then(v => { if (v !== null && v.trim()) { S.hist.name(id, v.trim()); S.ver++; saveSoon(); renderSoon(); } }); break;
      case 'unname': S.hist.name(id, null); S.ver++; saveSoon(); note(`Removed ★ ${n.name} (the state itself stays in the history)`); renderSoon(); break;
    }
  });
  $('ed-ulist').addEventListener('click', e => {
    const card = e.target.closest('.card'), b = e.target.closest('button[data-act]');
    if (!card || !b) return;
    const id = +card.dataset.id, backup = +card.dataset.backup || null;
    if (b.dataset.act === 'go') jumpTo(id);
    else if (b.dataset.act === 'backup' && backup) jumpTo(backup, 'Went to the backup');
    else if (b.dataset.act === 'bjson' && backup) exportJSON(backup);
  });
  $('ed-calend').onclick = async () => {
    $('ed-tvmenu').open = false;
    if (!App.connected) return note('Not connected.', 'bad');
    const ok = await App.sendCalEnd();
    note(ok ? 'CAL_END sent.' : 'CAL_END failed (see the log).', ok ? 'ok' : 'bad');
  };
  $('ed-dlbackup').onclick = () => {
    $('ed-tvmenu').open = false;
    const b = App.lastBackup;
    if (!b) return note('No backup taken on this page yet. Older ones: File ▾ lists the backups kept in this browser.');
    const { rows, ...raw } = b;
    App.download(`lg-1d-backup-${b.pictureMode}-${App.stampOf(b.at)}.json`, JSON.stringify(raw, null, 2), 'application/json');
  };
  $('ed-sx').onclick = closeFile(exportSession);
  $('ed-si').onclick = closeFile(() => $('ed-sessionfile').click());
  $('ed-compact').onclick = closeFile(compactHistory);
  $('ed-new').onclick = closeFile(newSession);
  $('ed-resumenew').onclick = newSession;
  $('ed-resumeok').onclick = () => { $('ed-resume').hidden = true; };
  $('ed-helpbtn').onclick = () => { $('ed-helpbox').hidden = !$('ed-helpbox').hidden; };
  $('ed-helpbox').addEventListener('click', e => { if (e.target.id === 'ed-helpclose') $('ed-helpbox').hidden = true; });

  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', e => { if (e.key === ' ' && S.space) { S.space = false; renderSoon(); } });
  new ResizeObserver(() => renderSoon()).observe($('ed-chartwrap'));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderSoon);
  window.addEventListener('beforeunload', () => { if (S.saved.timer) saveNow(); });
}

function startAction(what, key) {
  switch (what) {
    case 'read': loadFromTV(true); break;
    case 'last': loadFromTV(false); break;
    case 'file': $('ed-file').click(); break;
    case 'unity': loadUnity(); break;
    case 'backup': {
      try {
        const j = JSON.parse(App.store.get(key));
        loadRecord(j, key.startsWith('lgweblut.backup.first.') ? 'Original backup' : 'Backup');
      } catch (e) { note(`That backup isn't readable: ${e.message}`, 'bad'); }
      break;
    }
  }
}

function onKey(e) {
  if ($('ed-main').hidden || document.querySelector('dialog[open]')) return;
  if (CMP.open && e.key === 'Escape') { cmpClose(); return; }
  const t = e.target;
  if (t && t.closest && t.closest('input:not([type=range]), select, textarea, [contenteditable="true"]')) return;
  if (e.key === 'Escape' && !$('ed-helpbox').hidden) { $('ed-helpbox').hidden = true; return; }
  const mod = e.metaKey || e.ctrlKey, k = e.key;
  if (mod && (k === 'z' || k === 'Z')) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && (k === 'y' || k === 'Y')) { e.preventDefault(); redo(); return; }
  if (mod && (k === 's' || k === 'S')) { e.preventDefault(); saveState(); return; }
  if (mod) return;
  const lower = k.length === 1 ? k.toLowerCase() : k;
  const handled = () => e.preventDefault();
  if (wbOpen()) {
    const two = S.prefs.wbTab === '2', part = wbPart(), steps = WB_STEPS.map(s => s.id);
    switch (lower) {
      case 'ArrowUp': case 'ArrowDown': handled(); wbNudge(part, S.wb.k, k === 'ArrowUp' ? 1 : -1, e.shiftKey ? 10 : 1); return;
      case 'ArrowLeft': case 'ArrowRight': handled(); wbStep(k === 'ArrowRight' ? 1 : -1, e.shiftKey); return;
      case 'r': case 'g': case 'b': handled(); S.wb.k = 'rgb'.indexOf(lower); note(`↑ ↓ move ${WB_NAMES[S.wb.k]}`); renderSoon(); return;
      case 'w': handled(); if (two) note('2-point has no Luminance slider.'); else { S.wb.k = 3; note('↑ ↓ move Luminance'); renderSoon(); } return;
      case ',': case '<': handled(); wbSetStep(steps[Math.min(2, steps.indexOf(wbStepId()) + 1)]); return;
      case '.': case '>': handled(); wbSetStep(steps[Math.max(0, steps.indexOf(wbStepId()) - 1)]); return;
      case '[': case ']': case '{': case '}':
        if (part === 'fine' && advRanges()) { const sp = spreads(); handled(); setSpread(sp[Math.max(0, Math.min(sp.length - 1, sp.indexOf(S.prefs[spreadPref()]) + (k === '[' || k === '{' ? -1 : 1)))]); }
        return;
    }
  }
  switch (lower) {
    case 'ArrowUp': case 'ArrowDown': handled(); nudge(k === 'ArrowUp' ? 1 : -1, { mult: e.shiftKey ? 10 : 1 }); return;
    case 'ArrowLeft': case 'ArrowRight': handled(); moveSel(k === 'ArrowRight' ? 1 : -1, e); return;
    case '[': case '{': handled(); setFeather(S.prefs.feather - 1); return;
    case ']': case '}': handled(); setFeather(S.prefs.feather + 1); return;
    case ',': case '<': handled(); stepBy(-1); return;
    case '.': case '>': handled(); stepBy(1); return;
    case 'w': handled(); solo('w'); return;
    case 'r': handled(); solo(0); return;
    case 'g': handled(); solo(1); return;
    case 'b': handled(); solo(2); return;
    case 'l': if (advRows()) { handled(); toolLock(); } return;
    case 'v': if (advRows()) { handled(); setPref('tool', 'select'); } return;
    case 'd': if (advRows()) { handled(); setPref('tool', 'adjust'); } return;
    case 'p': if (advRows()) { handled(); setPref('tool', 'pencil'); } return;
    case 'e': if (advRows()) { handled(); setPref('tool', 'eraser'); } return;
    case 'm': handled(); setPref('mode', MODES[(MODES.findIndex(m => m.id === S.prefs.mode) + 1) % MODES.length].id); return;
    case 'f': handled(); fitSel(); return;
    case 'x': handled(); toggleBefore(); return;
    case '=': case '+': handled(); zoom(0.6, undefined, { animate: true }); return;
    case '-': case '_': handled(); zoom(1 / 0.6, undefined, { animate: true }); return;
    case '0': handled(); fitAll(); return;
    case 'u': handled(); uploadCurrent(); return;
    case '?': handled(); $('ed-helpbox').hidden = !$('ed-helpbox').hidden; return;
    case 'Home': handled(); selRows(0, 0); return;
    case 'End': handled(); selRows(S.map.lastRow, S.map.lastRow); return;
    case 'Escape': if (S.sel) { handled(); select(null); } return;
    case ' ': if (S.hover) { handled(); if (!S.space) { S.space = true; renderSoon(); } } return;
    default: {
      const view = VIEWS.find(v => v.key === k);
      if (view) { handled(); setView(view.x0, view.x1, { animate: true }); }
    }
  }
}

// ---------------------------------------------------------------- start

build();
if (App.pattern) App.pattern.mount($('ed-patslot'));
wire();
rebuildMap();
render();
App.storeReady.then(() => {
  loadPrefs();
  const text = App.store.get(KEY_SESSION);
  if (text) {
    try {
      const obj = JSON.parse(text);
      applySession(obj);
      S.saved.at = Date.parse(obj.savedAt) || null; S.saved.size = text.length;
      const ups = S.hist.events.filter(e => e.type === 'upload' && e.ok).length;
      $('ed-resumetext').textContent = `Your last session is back: ${plural(S.hist.size, 'step')}${ups ? `, ${plural(ups, 'upload')}` : ''}, saved ${when(obj.savedAt)}.`;
      $('ed-resume').hidden = false;
      select({ lo: 0, hi: 0, anchor: 0, code: null }, { reveal: false });
    } catch (e) {
      App.store.set(`${KEY_SESSION}.unreadable`, text);
      note(`The autosaved session couldn't be read (${e.message}); a copy is kept as ${KEY_SESSION}.unreadable.`, 'bad');
    }
  }
  S.ready = true;
  if (wbPointsOpen() || wbFineOpen()) wbStart();
  if (S.pendingRead) { const rec = S.pendingRead; S.pendingRead = null; onTVRead(rec, E.wordsFromBase64(rec.data)); }
  renderGuideFind();
  renderSoon();
});
})();
