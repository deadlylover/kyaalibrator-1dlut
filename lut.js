// LUT helpers (no DOM, no network). Classic script: defines globalThis.LGLUT so it loads in the
// sandboxed (opaque-origin) app frame without a CORS module fetch; node tests read it the same way.
//   decode1DLUT        base64 GET_1D_DPG_DATA → rows [[r,g,b]…], channel-major LE uint16 / 32767
//   encode1DLUT        rows → base64, same packing (clamp 0…1, round ×32767, all R, all G, all B)
//   validate1DRows     throws unless exactly 1024 finite [r,g,b] rows within 0…1
//   upload1DBody       the 1D_DPG_DATA setExternalPqData payload (dataOpt 1 = apply and save)
//   calStartBody / calEndBody
//   calPictureMode     webOS settings pictureMode → CAL_START picMode, or null if not calibratable
//   unity1DRows        rint(linspace(0, 32767, 1024)) / 32767 per channel
//   parseCube1D        .cube text (LUT_1D_SIZE) → rows
//   cube1DText         TITLE, LUT_1D_SIZE, %.10f rows
//   ROW_SCALE / rowOf / codeOf / valueAtRow   the shadow solve's code → row scale (940/1023, full-range RGB)
//   shadow.*           shadow solve (straight table, isotonic, invert, solve, missRatio) + preset splice
//   targets.*          bt1886, blendedShadowTarget (soft-2's BT.1886 → power blend)
//   edit.*             row editor core on the TV's words (Uint16Array 3072): nudge / paint / line / revert with
//                      feathering and local monotone repair, analyze (step flags), input-code → row guide
//   wb.*               white balance layer over a base table: LG's 2-point / 22-point rules (measured) or a smooth
//                      shape, our own 220 points (one per 8-bit video level) and 877 points (one per 10-bit video
//                      code), compose (clamp, non-decreasing, locks), LG's own table from Gamma + Colour Temperature
//   History            edit history tree + timeline events, serialize / deserialize, compact
//   itpg.*             LG's internal test pattern generator: window / gradation / show / off bodies and their checks,
//                      patterns built on them (full field, patch on a background, ladder, step ramp), and the code a
//                      row is assumed to be read from. Untested on a C4: see the comment above the code
(function (root) {
  const LUT_SIZE = 1024;
  const SCALE = 32767;

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  function decode1DLUT(b64, expectedCount = 3 * LUT_SIZE) {
    const bytes = base64ToBytes(b64);
    if (bytes.length !== expectedCount * 2) {
      throw new Error(`1D LUT is ${bytes.length} bytes, expected ${expectedCount * 2} (${expectedCount} values)`);
    }
    const view = new DataView(bytes.buffer);
    const n = expectedCount / 3;
    const rows = [];
    for (let i = 0; i < n; i++) {
      rows.push([0, 1, 2].map(c => view.getUint16((i + c * n) * 2, true) / SCALE));
    }
    return rows;
  }

  function validate1DRows(rows) {
    if (!Array.isArray(rows) || rows.length !== LUT_SIZE) {
      throw new Error(`1D LUT needs exactly ${LUT_SIZE} rows, got ${Array.isArray(rows) ? rows.length : typeof rows}`);
    }
    rows.forEach((r, i) => {
      if (!Array.isArray(r) || r.length !== 3) throw new Error(`row ${i} is not [r, g, b]`);
      r.forEach((v, c) => {
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`row ${i} channel ${'RGB'[c]} is not a finite number`);
        if (v < 0 || v > 1) throw new Error(`row ${i} channel ${'RGB'[c]} = ${v} is outside 0…1`);
      });
    });
  }

  // Same packing as bscpylgtv and as GET_1D_DPG_DATA returns, so a read uploads back unchanged.
  function encode1DLUT(rows) {
    validate1DRows(rows);
    const n = rows.length;
    const view = new DataView(new ArrayBuffer(n * 3 * 2));
    rows.forEach((r, i) => {
      for (let c = 0; c < 3; c++) {
        const v = Math.min(1, Math.max(0, r[c]));
        view.setUint16((i + c * n) * 2, Math.round(v * SCALE), true);
      }
    });
    return bytesToBase64(new Uint8Array(view.buffer));
  }

  const calBase = command => ({ command, profileNo: 0, programID: 1 });
  const calStartBody = picMode => ({ ...calBase('CAL_START'), picMode });
  const calEndBody = () => calBase('CAL_END');
  function upload1DBody(rows) {
    return { ...calBase('1D_DPG_DATA'), data: encode1DLUT(rows), dataType: 'unsigned integer16', dataCount: 3 * LUT_SIZE, dataOpt: 1 };
  }

  const SDR_MODES = ['cinema', 'expert1', 'expert2', 'game', 'technicolorExpert', 'filmMaker'];
  const HDR_MODES = ['hdr_cinema', 'hdr_game', 'hdr_technicolorExpert', 'hdr_filmMaker'];
  // Settings names: SDR identical; HDR "hdrCinema" ↔ CAL_START "hdr_cinema".
  function calPictureMode(settingsMode) {
    if (!settingsMode) return null;
    if (SDR_MODES.includes(settingsMode)) return settingsMode;
    const m = /^hdr([A-Z].*)$/.exec(settingsMode);
    const cal = m ? 'hdr_' + m[1][0].toLowerCase() + m[1].slice(1) : null;
    return HDR_MODES.includes(cal) ? cal : null;
  }

  // webOS settings pictureMode → the name in the TV's picture menu. Calibratable modes first (picker order).
  const PICTURE_MODES = [
    { key: 'filmMaker', name: 'Filmmaker Mode', hdr: false },
    { key: 'expert2', name: 'ISF Expert (Dark Room)', hdr: false },
    { key: 'expert1', name: 'ISF Expert (Bright Room)', hdr: false },
    { key: 'cinema', name: 'Cinema', hdr: false },
    { key: 'game', name: 'Game Optimizer', hdr: false },
    { key: 'technicolorExpert', name: 'Technicolor Expert', hdr: false, older: true },
    { key: 'hdrFilmMaker', name: 'Filmmaker Mode (HDR)', hdr: true },
    { key: 'hdrCinema', name: 'Cinema (HDR)', hdr: true },
    { key: 'hdrGame', name: 'Game Optimizer (HDR)', hdr: true },
    { key: 'hdrTechnicolorExpert', name: 'Technicolor (HDR)', hdr: true, older: true },
  ];
  // Known but not calibratable (shown so people can tell what to switch away from).
  const OTHER_PICTURE_MODES = [
    { key: 'vivid', name: 'Vivid' }, { key: 'normal', name: 'Standard' }, { key: 'eco', name: 'Eco' },
    { key: 'sports', name: 'Sports' },
  ];
  function pictureModeName(key) {
    if (!key) return key;
    const m = PICTURE_MODES.find(p => p.key === key) || OTHER_PICTURE_MODES.find(p => p.key === key);
    return m ? m.name : key;
  }

  function unity1DRows() {
    const rows = [];
    for (let i = 0; i < LUT_SIZE; i++) {
      // Math.round is half-up, numpy rint is half-even; no linspace value here lands on .5.
      const v = Math.round(i * SCALE / (LUT_SIZE - 1)) / SCALE;
      rows.push([v, v, v]);
    }
    return rows;
  }

  function parseCube1D(text) {
    let size = null;
    const rows = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const kw = /^([A-Z_0-9]+)\s+(.*)$/.exec(line);
      if (kw && !/^[-+.\d]/.test(line)) {
        if (kw[1] === 'LUT_1D_SIZE') size = parseInt(kw[2], 10);
        if (kw[1] === 'LUT_3D_SIZE') throw new Error('this is a 3D .cube, not a 1D LUT');
        continue;   // TITLE, DOMAIN_MIN/MAX, …
      }
      const nums = line.split(/\s+/).map(Number);
      if (nums.length !== 3 || nums.some(v => !Number.isFinite(v))) throw new Error(`bad .cube row: "${line.slice(0, 40)}"`);
      rows.push(nums);
    }
    if (size === null) throw new Error('.cube has no LUT_1D_SIZE');
    if (rows.length !== size) throw new Error(`.cube says LUT_1D_SIZE ${size} but has ${rows.length} rows`);
    return rows;
  }

  function cube1DText(rows, title) {
    const lines = [`TITLE "${title}"`, `LUT_1D_SIZE ${rows.length}`];
    for (const r of rows) lines.push(r.map(v => v.toFixed(10)).join(' '));
    return lines.join('\n') + '\n';
  }

  // ---- The shadow solve's row scale (full-range RGB) ----
  // At Contrast 85 / Black Level 50 a full-range code c reads row ≈ 0.92 · c (black row 0, no 64 offset). The scale
  // is the TV's Contrast setting, which acts before the 1D; at Contrast 100 row = code. The measured shadow solve ran
  // with 940/1023, so it keeps that number. White was since found on row 941 (see MAPPINGS below); the difference is
  // a fifth of a row at the solve's top.
  const ROW_SCALE = 940 / 1023;
  const rowOf = (code, scale = ROW_SCALE) => code * scale;
  const codeOf = (row, scale = ROW_SCALE) => row / scale;

  // Table value at a fractional row: linear between rows, clamped to the table.
  function valueAtRow(curve, row) {
    const last = curve.length - 1;
    if (last < 0) return [0, 0, 0];
    if (last === 0) return curve[0].slice();
    const r = Math.min(Math.max(row, 0), last);
    const i = Math.min(Math.floor(r), last - 1), f = r - i;
    return [0, 1, 2].map(c => curve[i][c] * (1 - f) + curve[i + 1][c] * f);
  }

  // ---- Shadow solve ----
  // Port of a shadow solve verified on hardware (LG C4: codes 2–208 within ±5 % of BT.1886 after 2 passes).
  // It's a measured inversion, not a smoothing filter: isotonic fit of (u, Y) readings,
  // invert per row, ease into the untouched curve, keep monotone. Don't add smoothing here.
  //   u-space: u ≤ knee is a straight line to the curve's own row `knee` (keeps that row's R:G:B, its chroma);
  //   u > knee reads the original curve at row u. Rows above `top` stay as they were.
  const SHADOW_DEFAULTS = Object.freeze({ knee: 150, top: 205, easeRows: 8, resolveNits: 0.0012, passes: 2 });

  function shadowSettings(s = {}) {
    const out = { ...SHADOW_DEFAULTS, ...s };
    if (!(out.knee > 0 && out.top > out.knee && out.easeRows >= 0)) throw new Error('shadow settings need 0 < knee < top');
    return out;
  }

  // Characterization codes: every code 12…30, then every 2nd code past the solved rows.
  function characterizationCodes(s = SHADOW_DEFAULTS, scale = ROW_SCALE) {
    const end = Math.ceil((s.top + 16) / scale), out = [];
    for (let c = 12; c <= 30; c++) out.push(c);
    for (let c = 32; c <= end; c += 2) out.push(c);
    return out;
  }

  // Verify codes: dense near black, then every 16 past the solved rows.
  function verifyCodes(s = SHADOW_DEFAULTS, scale = ROW_SCALE) {
    const end = Math.ceil(s.top / scale) + 32;
    const out = [0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96];
    for (let c = 112; c <= Math.max(112, end); c += 16) out.push(c);
    return out;
  }

  function valueAtU(u, original, knee) {
    if (u <= knee) return original[knee].map(v => v * Math.max(u, 0) / knee);
    return valueAtRow(original, u);
  }

  // Per-row u for rows 0…u.length−1 → full table; rows past that keep the original. Clamped 0…1, non-decreasing.
  function monotone(rows) {
    for (let r = 0; r < rows.length; r++) {
      rows[r] = rows[r].map(v => Math.min(1, Math.max(0, v)));
      if (r > 0) rows[r] = rows[r].map((v, c) => Math.max(v, rows[r - 1][c]));
    }
    return rows;
  }

  function shadowTable(u, original, knee) {
    return monotone(original.map((row, r) => r < u.length ? valueAtU(u[r], original, knee) : row.slice()));
  }

  // The characterization table: u = row for every row ≤ top.
  function straightTable(original, s = SHADOW_DEFAULTS) {
    return shadowTable(Array.from({ length: s.top + 1 }, (_, r) => r), original, s.knee);
  }

  // Pool-adjacent-violators: non-decreasing fit of [{u, y}] by u. Violating neighbours merge into their weighted mean.
  function isotonic(points) {
    const blocks = [];
    for (const p of [...points].sort((a, b) => a.u - b.u)) {
      blocks.push({ u: p.u, y: p.y, n: 1 });
      while (blocks.length > 1 && blocks[blocks.length - 2].y > blocks[blocks.length - 1].y) {
        const b = blocks.pop(), a = blocks.pop(), n = a.n + b.n;
        blocks.push({ u: (a.u * a.n + b.u * b.n) / n, y: (a.y * a.n + b.y * b.n) / n, n });
      }
    }
    return blocks.map(({ u, y }) => ({ u, y }));
  }

  // u giving luminance y on a monotone fit; null outside it.
  function invert(fit, y) {
    if (!fit.length || y < fit[0].y || y > fit[fit.length - 1].y) return null;
    const i = fit.findIndex(p => p.y >= y);
    if (i <= 0) return fit[0].u;
    const a = fit[i - 1], b = fit[i];
    return b.y === a.y ? a.u : a.u + (y - a.y) / (b.y - a.y) * (b.u - a.u);
  }

  // Per-row u for rows 0…top. target(code) = absolute target Y; scale(row) divides it (previous pass's miss, 1 first).
  function solveShadows({ fit, black, settings = SHADOW_DEFAULTS, target, scale = () => 1, rowScale = ROW_SCALE }) {
    const { top } = settings;
    const u = new Array(top + 1).fill(0);
    let first = null;
    for (let r = 1; r <= top; r++) {
      const t = target(r / rowScale);
      if (t - black < settings.resolveNits) continue;
      const v = invert(fit, t / scale(r));
      u[r] = v === null ? r : v;
      if (first === null) first = r;
    }
    const firstRow = first ?? top;
    for (let r = 1; r < firstRow; r++) u[r] = u[firstRow] * r / firstRow;
    const ease = Math.max(0, Math.min(settings.easeRows, top));
    if (ease > 0) {
      for (let r = top - ease; r <= top; r++) {
        const w = (r - (top - ease)) / ease;
        u[r] = (1 - w) * u[r] + w * r;
      }
    }
    for (let r = 1; r <= top; r++) u[r] = Math.max(u[r], u[r - 1]);
    return u;
  }

  // measured / target per row from verify reads [{code, y}]: linear between resolvable codes, flat past the ends,
  // clamped 0.5…2. null when no code is usable.
  function missRatio({ verify, black, settings = SHADOW_DEFAULTS, target, rowScale = ROW_SCALE }) {
    const miss = verify.flatMap(({ code, y }) => {
      const t = target(code);
      return code > 0 && y > 0 && t - black >= settings.resolveNits ? [{ row: code * rowScale, ratio: y / t }] : [];
    }).sort((a, b) => a.row - b.row);
    if (!miss.length) return null;
    const first = miss[0], last = miss[miss.length - 1];
    return row => {
      let q;
      if (row <= first.row) q = first.ratio;
      else if (row >= last.row) q = last.ratio;
      else {
        const i = miss.findIndex(m => m.row >= row), a = miss[i - 1], b = miss[i];
        q = a.ratio + (row - a.row) / (b.row - a.row) * (b.ratio - a.ratio);
      }
      return Math.min(Math.max(q, 0.5), 2);
    };
  }

  // ---- Targets (absolute nits by 10-bit code) ----
  function bt1886({ white, black, gamma = 2.4 }) {
    const wg = white ** (1 / gamma), bg = black ** (1 / gamma);
    const a = (wg - bg) ** gamma, b = bg / (wg - bg);
    return code => a * Math.max(code / 1023 + b, 0) ** gamma;
  }
  // soft-2's target: BT.1886 to code `from`, cosine blend to black + white·v^gamma by code `to`, so a shadow solve
  // meets a power-gamma curve above without a flat band (plain BT.1886 left one at codes 128–160).
  function blendedShadowTarget({ white, black, gamma = 2.4, from = 96, to = 220 }) {
    const bt = bt1886({ white, black, gamma });
    return code => {
      const power = black + white * (code / 1023) ** gamma;
      if (code <= from) return bt(code);
      if (code >= to) return power;
      const w = 0.5 + 0.5 * Math.cos(Math.PI * (code - from) / (to - from));
      return w * bt(code) + (1 - w) * power;
    };
  }

  // ---- Shadow presets (JSON: absolute rows 0…top, optional blendRows, default 12) ----
  // Rows 0…top from the preset; the next blendRows smoothstep from the preset's top row (carried at the curve's own
  // per-channel ratio) into the curve; non-decreasing afterwards.
  function spliceShadowPreset(preset, values) {
    const top = preset.top, blend = preset.blendRows ?? 12, rows = preset.rows;
    if (!Number.isInteger(top) || !Array.isArray(rows) || rows.length !== top + 1 || !rows.every(r => Array.isArray(r) && r.length === 3)) {
      throw new Error(`shadow preset needs top + 1 = ${top + 1} rows of R G B; it has ${Array.isArray(rows) ? rows.length : 'none'}`);
    }
    if (values.length <= top + blend) throw new Error(`the curve has ${values.length} rows; the preset needs more than ${top + blend}`);
    const out = values.map((v, r) => (r <= top ? rows[r] : v).slice());
    for (let r = top + 1; r <= top + blend; r++) {
      const t = (r - top) / blend, w = t * t * (3 - 2 * t);
      for (let c = 0; c < 3; c++) {
        const base = values[top][c];
        const carried = base > 0 ? rows[top][c] * values[r][c] / base : values[r][c];
        out[r][c] = (1 - w) * carried + w * values[r][c];
      }
    }
    for (let r = 1; r < out.length; r++) out[r] = out[r].map((v, c) => Math.max(v, out[r - 1][c]));
    return out;
  }

  const presetRows = (curve, top) => curve.slice(0, top + 1).map(r => r.slice());

  // ---- Row editor core ----
  // The editor works in the TV's own words: Uint16Array(3072), channel-major like the wire format (index
  // c·1024 + row, 0…32767), so what you see is exactly what uploads. Every edit is computed from the state it
  // started on and rounded once (half away from zero, so +x and −x mirror). After an edit each channel is kept
  // non-decreasing, locally: a step may not end lower than min(0, what it was before the edit), so a new fall is
  // repaired (raises push the rows above up, lowers pull the rows below down) and an
  // old one elsewhere is left alone. Locked rows never move; an edit that would cross one is capped.
  const WORDS = 3 * LUT_SIZE;
  const CODE_WORDS = SCALE / (LUT_SIZE - 1);   // one 10-bit code ≈ 32.03 words
  const clampWord = v => (v < 0 ? 0 : v > SCALE ? SCALE : v);
  const roundAway = x => (x < 0 ? -Math.round(-x) : Math.round(x));
  const identityWord = r => Math.round(r * SCALE / (LUT_SIZE - 1));

  function checkWords(w) {
    if (!(w instanceof Uint16Array) || w.length !== WORDS) throw new Error(`a 1D table is ${WORDS} words`);
    for (let i = 0; i < WORDS; i++) if (w[i] > SCALE) throw new Error(`word ${i} is ${w[i]}, above ${SCALE}`);
    return w;
  }
  function wordsFromRows(rows) {
    validate1DRows(rows);
    const w = new Uint16Array(WORDS);
    rows.forEach((row, r) => { for (let c = 0; c < 3; c++) w[c * LUT_SIZE + r] = Math.round(row[c] * SCALE); });
    return w;
  }
  function rowsFromWords(w) {
    checkWords(w);
    const rows = new Array(LUT_SIZE);
    for (let r = 0; r < LUT_SIZE; r++) rows[r] = [w[r] / SCALE, w[LUT_SIZE + r] / SCALE, w[2 * LUT_SIZE + r] / SCALE];
    return rows;
  }
  function wordsFromBase64(b64) {
    const bytes = base64ToBytes(b64);
    if (bytes.length !== WORDS * 2) throw new Error(`1D LUT is ${bytes.length} bytes, expected ${WORDS * 2}`);
    const view = new DataView(bytes.buffer), w = new Uint16Array(WORDS);
    for (let i = 0; i < WORDS; i++) w[i] = view.getUint16(i * 2, true);
    return checkWords(w);
  }
  function wordsToBase64(w) {
    checkWords(w);
    const view = new DataView(new ArrayBuffer(WORDS * 2));
    for (let i = 0; i < WORDS; i++) view.setUint16(i * 2, w[i], true);
    return bytesToBase64(new Uint8Array(view.buffer));
  }
  function unityWords() {
    const w = new Uint16Array(WORDS);
    for (let r = 0; r < LUT_SIZE; r++) w[r] = w[LUT_SIZE + r] = w[2 * LUT_SIZE + r] = identityWord(r);
    return w;
  }
  function wordsEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  // FNV-1a, for spotting equal tables quickly (always confirm with wordsEqual).
  function wordsHash(w) {
    let h = 0x811c9dc5;
    for (let i = 0; i < w.length; i++) {
      h = Math.imul(h ^ (w[i] & 0xff), 0x01000193);
      h = Math.imul(h ^ (w[i] >>> 8), 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }
  // Channel c at a fractional row (linear between rows, clamped), in words.
  function wordAt(w, c, row) {
    const x = Math.min(Math.max(row, 0), LUT_SIZE - 1), i = Math.min(Math.floor(x), LUT_SIZE - 2), f = x - i;
    return w[c * LUT_SIZE + i] * (1 - f) + w[c * LUT_SIZE + i + 1] * f;
  }
  const driveAt = (w, row) => [0, 1, 2].map(c => wordAt(w, c, row));

  // Rows an edit touches and how much. Rows lo…hi get 1 and the change fades over `feather` rows each side with a
  // raised cosine ½(1 + cos(π·d / (feather + 1))). With `center` (a code's fractional row) it is a feathered point
  // edit: rows within ±max(feather, 1) of the center, weighted by distance, so the two rows a code reads
  // between share the change by how close the code lands to each.
  const fade = (d, W) => 0.5 * (1 + Math.cos(Math.PI * d / (W + 1)));
  function editWeights({ lo = 0, hi = lo, center = null, feather = 0 } = {}) {
    const out = [];
    if (center !== null) {
      const W = Math.max(Math.round(feather), 1);
      const a = Math.max(Math.ceil(center - W), 0), b = Math.min(Math.floor(center + W), LUT_SIZE - 1);
      for (let r = a; r <= b; r++) out.push([r, fade(Math.abs(r - center), W)]);
      return out;
    }
    const W = Math.max(Math.round(feather), 0);
    for (let r = Math.max(lo - W, 0); r <= Math.min(hi + W, LUT_SIZE - 1); r++) {
      const d = r < lo ? lo - r : r > hi ? r - hi : 0;
      out.push([r, d ? fade(d, W) : 1]);
    }
    return out;
  }

  // Make `want` (an edited copy of `before`) a valid table, in place. Held words (the ones the user set) and locked
  // rows stay; if that leaves a fall (a held row pressed against a lock) the held words give way, the locks don't.
  // Returns { words, moved: rows the repair changed beyond the edit, stuck: falls left (only between locks) }.
  function settle(want, before, { held = null, locks = null } = {}) {
    const N = LUT_SIZE, edited = want.slice();
    let stuck = 0;
    for (let c = 0; c < 3; c++) {
      const o = c * N;
      let up = 0, down = 0;
      for (let r = 0; r < N; r++) { const d = want[o + r] - before[o + r]; if (d > 0) up += d; else down -= d; }
      if (!up && !down) continue;
      const allow = r => Math.min(0, before[o + r] - before[o + r - 1]);
      const locked = r => !!(locks && locks[r]);
      const fixed = r => locked(r) || !!(held && held[o + r]);
      const pass = (dir, keep) => {
        if (dir > 0) {
          for (let r = 1; r < N; r++) { const m = want[o + r - 1] + allow(r); if (want[o + r] < m && !keep(r)) want[o + r] = m; }
        } else {
          for (let r = N - 1; r >= 1; r--) { const m = want[o + r] - allow(r); if (want[o + r - 1] > m && !keep(r - 1)) want[o + r - 1] = m; }
        }
      };
      const falls = () => { let n = 0; for (let r = 1; r < N; r++) if (want[o + r] - want[o + r - 1] < allow(r)) n++; return n; };
      const order = up >= down ? [1, -1] : [-1, 1];
      order.forEach(d => pass(d, fixed));
      if (falls()) order.forEach(d => pass(d, locked));
      stuck += falls();
    }
    let moved = 0;
    for (let r = 0; r < N; r++) {
      if (want[r] !== edited[r] || want[N + r] !== edited[N + r] || want[2 * N + r] !== edited[2 * N + r]) moved++;
    }
    return { words: want, moved, stuck };
  }

  // Raise or lower rows. mode 'words' adds `amount` words; 'percent' adds amount % of the row's own value (at least
  // one 10-bit code's worth, so a crushed row can still lift). With `center` the change is worked out at that
  // fractional row and spread with the weights (a feathered point edit); otherwise every row in lo…hi gets its own.
  function nudge(before, { lo = 0, hi = lo, center = null, feather = 0, channels = [1, 1, 1], mode = 'words', amount = 0, locks = null } = {}) {
    const want = before.slice(), held = new Uint8Array(WORDS);
    if (!amount || !Number.isFinite(amount)) return { words: want, moved: 0, stuck: 0 };
    const weights = editWeights({ lo, hi, center, feather });
    const change = v => (mode === 'percent' ? Math.max(v, CODE_WORDS) * amount / 100 : amount);
    for (let c = 0; c < 3; c++) {
      if (!channels[c]) continue;
      const o = c * LUT_SIZE, at = center === null ? null : change(wordAt(before, c, center));
      for (const [r, w] of weights) {
        if (locks && locks[r]) continue;
        const v = before[o + r];
        want[o + r] = clampWord(v + roundAway((at === null ? change(v) : at) * w));
        if (center === null && w === 1) held[o + r] = 1;
      }
    }
    return settle(want, before, { held, locks });
  }

  // Set rows lo…hi to value(row, channel) (held) and fade each end's change over `feather` rows outside.
  function paint(before, { lo, hi = lo, value, feather = 0, channels = [1, 1, 1], locks = null }) {
    const want = before.slice(), held = new Uint8Array(WORDS), W = Math.max(Math.round(feather), 0);
    lo = Math.max(0, lo); hi = Math.min(LUT_SIZE - 1, hi);
    for (let c = 0; c < 3; c++) {
      if (!channels[c]) continue;
      const o = c * LUT_SIZE;
      for (let r = lo; r <= hi; r++) {
        if (locks && locks[r]) continue;
        want[o + r] = clampWord(roundAway(value(r, c)));
        held[o + r] = 1;
      }
      const dLo = want[o + lo] - before[o + lo], dHi = want[o + hi] - before[o + hi];
      for (let d = 1; d <= W; d++) {
        const w = fade(d, W), a = lo - d, b = hi + d;
        if (a >= 0 && !(locks && locks[a])) want[o + a] = clampWord(before[o + a] + roundAway(dLo * w));
        if (b < LUT_SIZE && !(locks && locks[b])) want[o + b] = clampWord(before[o + b] + roundAway(dHi * w));
      }
    }
    return settle(want, before, { held, locks });
  }

  // Rows lo…hi become a straight line per channel between the end rows' values. fromBlack: rows 0…hi become a line
  // from 0 to row hi (the shadow solve's straight table: every row keeps row hi's R:G:B).
  function line(before, { lo = 0, hi, fromBlack = false, channels = [1, 1, 1], locks = null }) {
    const a = fromBlack ? 0 : lo;
    if (!(hi > a)) return { words: before.slice(), moved: 0, stuck: 0 };
    return paint(before, {
      lo: a, hi, channels, locks,
      value: (r, c) => {
        const o = c * LUT_SIZE, va = fromBlack ? 0 : before[o + a], vb = before[o + hi];
        return va + (vb - va) * (r - a) / (hi - a);
      },
    });
  }

  // Rows lo…hi back to `source` (a snapshot, the base, the TV), fading over `feather` rows.
  const revert = (before, source, opts) => paint(before, { ...opts, value: (r, c) => source[c * LUT_SIZE + r] });

  // Per-row health, in words: the smallest per-channel rise from the previous row, flagged against the identity rise
  // (flat or falling = crushed / clipped, under half = compressed, over twice = stretched). Rows past `lastRow` are
  // headroom no input code reaches; only a fall counts there.
  const FLAG = Object.freeze({ NONE: 0, FLAT: 1, COMPRESSED: 2, STRETCHED: 3 });
  function analyze(w, { lastRow = LUT_SIZE - 1 } = {}) {
    const minStep = new Int32Array(LUT_SIZE), flags = new Uint8Array(LUT_SIZE);
    const counts = { flat: 0, compressed: 0, stretched: 0, edited: 0 };
    for (let r = 0; r < LUT_SIZE; r++) {
      const id = identityWord(r);
      if (w[r] !== id || w[LUT_SIZE + r] !== id || w[2 * LUT_SIZE + r] !== id) counts.edited++;
      if (!r) continue;
      let step = Infinity;
      for (let c = 0; c < 3; c++) step = Math.min(step, w[c * LUT_SIZE + r] - w[c * LUT_SIZE + r - 1]);
      minStep[r] = step;
      const ideal = id - identityWord(r - 1);
      let f = FLAG.NONE;
      if (r > lastRow) f = step < 0 ? FLAG.FLAT : FLAG.NONE;
      else if (step <= 0) f = FLAG.FLAT;
      else if (step * 2 < ideal) f = FLAG.COMPRESSED;
      else if (step > ideal * 2) f = FLAG.STRETCHED;
      flags[r] = f;
      if (f === FLAG.FLAT) counts.flat++; else if (f === FLAG.COMPRESSED) counts.compressed++; else if (f === FLAG.STRETCHED) counts.stretched++;
    }
    return { minStep, flags, counts };
  }

  // What changed from a to b: rows touched, their span, and per channel the largest change { row, delta } (words).
  function diffSummary(a, b) {
    let rows = 0, first = -1, last = -1;
    const peak = [null, null, null];
    for (let r = 0; r < LUT_SIZE; r++) {
      let changed = false;
      for (let c = 0; c < 3; c++) {
        const d = b[c * LUT_SIZE + r] - a[c * LUT_SIZE + r];
        if (!d) continue;
        changed = true;
        if (!peak[c] || Math.abs(d) > Math.abs(peak[c].delta)) peak[c] = { row: r, delta: d };
      }
      if (changed) { rows++; if (first < 0) first = r; last = r; }
    }
    return { rows, first, last, peak };
  }

  // ---- Input code → LUT row (a guide for which rows a pattern reads) ----
  // Measured on one C4 in SDR at Contrast 85 / Black Level 50. Contrast and Black Level act before the 1D, so other
  // settings read other rows: at Contrast 100, row = code.
  //   video   10-bit video range, read code by code: row = (4399 · (code − 64) + 2048) >> 12 for codes 64…940. Each
  //           code reads one whole row. White (940) is row 941 and codes above it clip there. 4399/4096 is about
  //           1.074, so 65 rows on the way up are read by no code.
  //   full    full-range RGB, about 0.92 · code with white on about row 941: the nearest whole row (the TV doesn't blend
  //           rows). Not read code by code, so a code near a half could be one row off (approx).
  //   direct  full-range RGB at Contrast 100: row = code.
  // Every mapping gives one whole row per code. With mult / add / shift it is the measured formula (exact); without
  // them it is the line (code − blackCode) · whiteRow / (whiteCode − blackCode), rounded and clamped to the table.
  const MAPPINGS = Object.freeze({
    full: Object.freeze({ blackCode: 0, whiteCode: 1023, whiteRow: 941 }),
    video: Object.freeze({ blackCode: 64, whiteCode: 940, whiteRow: 941, mult: 4399, add: 2048, shift: 12 }),
    direct: Object.freeze({ blackCode: 0, whiteCode: 1023, whiteRow: 1023 }),
  });
  function rowMapping({ blackCode = 0, whiteCode = 1023, whiteRow = 941, mult = null, add = 0, shift = 0 } = {}) {
    if (!(whiteCode > blackCode && whiteRow > 0 && whiteRow <= LUT_SIZE - 1)) throw new Error('mapping needs black code < white code and a white row in 1…1023');
    const exact = mult !== null, k = whiteRow / (whiteCode - blackCode), approx = !exact && k !== 1, top = LUT_SIZE - 1;
    const rowOfCode = exact
      ? c => (mult * (Math.min(Math.max(Math.round(c), blackCode), whiteCode) - blackCode) + add) >> shift
      : c => Math.min(Math.max(Math.round((c - blackCode) * k), 0), top);
    if (exact && rowOfCode(whiteCode) !== whiteRow) throw new Error('the exact mapping does not put white on its white row');
    // 8-bit level → 10-bit code: bit replication when white is 1023 (255 → 1023), ×4 otherwise (235 → 940).
    const code8 = l => (whiteCode >= 1020 ? (l << 2) | (l >> 6) : l * 4);
    const lastRow = rowOfCode(1023);
    // The levels that differ from each other: black up to where the input clips.
    const levelRange = (bits = 8) => {
      if (bits !== 8) return [blackCode, exact ? whiteCode : 1023];
      let lo = 0, hi = 255;
      while (lo < 255 && code8(lo) < blackCode) lo++;
      if (exact) while (hi > lo && code8(hi) > whiteCode) hi--;
      return [lo, hi];
    };
    // Codes (10-bit) and 8-bit levels that read each row. An exact mapping lists only black…white (codes outside clip
    // onto the end rows); a line lists every code, clamped ones too.
    const byCode = Array.from({ length: LUT_SIZE }, () => []), byLevel = Array.from({ length: LUT_SIZE }, () => []);
    const [c0, c1] = exact ? levelRange(10) : [0, 1023], [l0, l1] = exact ? levelRange(8) : [0, 255];
    for (let c = c0; c <= c1; c++) byCode[rowOfCode(c)].push(c);
    for (let l = l0; l <= l1; l++) byLevel[rowOfCode(code8(l))].push(l);
    const codesForRow = r => byCode[r] || [], levelsForRow = r => byLevel[r] || [];
    // Rows between black and white that no 10-bit code lands on. Only an exact mapping can say; a line returns none.
    const unread = [];
    if (exact) for (let r = 0; r <= lastRow; r++) if (!byCode[r].length) unread.push(r);
    const unreadSet = new Set(unread), isUnread = r => unreadSet.has(r);
    return { blackCode, whiteCode, whiteRow, k, exact, approx, mult, add, shift, rowOfCode, code8, lastRow, levelRange, codesForRow, levelsForRow, unread, isUnread };
  }

  // Output step between consecutive input levels (8-bit levels or 10-bit codes) from..to: what the panel gets at each
  // level and the smallest channel's rise from the level below, in words. A rise ≤ 0 merges two levels (posterisation).
  function levelSteps(w, mapping, { bits = 8, from = 0, to = 32 } = {}) {
    const codeOf = l => (bits === 8 ? mapping.code8(l) : l);
    const out = [];
    let prev = from > 0 ? driveAt(w, mapping.rowOfCode(codeOf(from - 1))) : null;
    for (let l = from; l <= to; l++) {
      const code = codeOf(l), row = mapping.rowOfCode(code), drive = driveAt(w, row);
      const step = prev ? Math.min(...drive.map((v, c) => v - prev[c])) : null;
      out.push({ level: l, code, row, drive, step });
      prev = drive;
    }
    return out;
  }

  // ---- White balance layer ----
  // LG's 2-point and 22-point white balance as a layer over an untouched base table, with finer steps and movable
  // points, plus two sets of our own: 220-point (one point per 8-bit video level) and 877-point (one per 10-bit video
  // code). All four add up. The rules are LG's, measured on one C4 (Filmmaker, SDR, Contrast 85 / Black Level 50), where
  // the menu is baked into the 1D table:
  //   Gamma        base = round(32767 · (row/1023)^(power/2.2)), power 1.9 / 2.2 / 2.4; BT.1886 is 2.4 plus TOE
  //   Colour Temp  a gain of n/192 per channel, n in halves
  //   2-point High n + clicks/2
  //   2-point Low  32 words a click: 0 at row 102, full from 256 to 614, 0 again at 819
  //   22-point     straight lines between the points; 112/3 words a click to 30, then 24, then 32 past 50 (a colour
  //                slider plus Luminance), times n/192. A level's point is at row round(942 · level)
  // Settings { v, shape, on, ref: { gamma, n }, high, low, points: [{ row, level, v: [R, G, B, Luminance] }],
  //   fine: [[level, R, G, B, Luminance], …], codes: [[code, R, G, B, Luminance], …] }. fine and codes hold only the
  //   points that aren't at zero (levels 16…235, codes 64…940), in order; settings from before them have none.
  //   220-point    level l sits on the row 10-bit code 4·l reads in video range (the exact mapping, whatever input the
  //   877-point    guide is set to); code c on the row c reads. A monotone cubic between the points, flat above white,
  //                112/3 words a click all the way, times n/192, in both shapes
  // Slider values are whole units of 1/1120 click, so any run of steps that adds up to zero is exactly zero:
  // 0.1 click = 112 units and one word of a point = 30.
  //   shape 'lg'      rounds where the TV rounds, so whole clicks on LG's 22 points give LG's table word for word
  //   shape 'smooth'  a monotone cubic through the points (no overshoot), even clicks, rounded once at the end
  // ref says how the base was made, read off it when the layer starts: LG's gamma curve and n per channel, or
  // gamma null and n 192 for a table LG didn't make (a calibrated one, unity), where a click is worth the same words
  // in every channel.
  const WB_UNIT = 1120, WB_MAX = 50 * WB_UNIT, WB_TOP_ROW = 942;
  const WB_WORD = Object.freeze({ point: 30, low: 35, high: 14 });   // units for one word (High: about one, at white)
  const WB_LEVELS = Object.freeze([2.5, 5, 7.5, ...Array.from({ length: 19 }, (_, i) => 10 + 5 * i)]);
  const WB_GAMMA = Object.freeze({ low: 1.9, medium: 2.2, high1: 2.4, high2: 2.4 });
  const WB_TOE = [0, 15, 14, 14, 16, 18, 21, 22, 25, 29, 20, 17, 8];
  const WB_LOW = Object.freeze([102, 256, 614, 819]);
  const WB_N_MIN = 96;   // smallest base gain taken as LG's (its own go down to 154); High can then take 25 off safely
  const halfUp = x => Math.floor(x + 0.5);
  const wbLevelRow = p => Math.min(halfUp(p * WB_TOP_ROW / 100), LUT_SIZE - 1);

  const gammaCurves = {};
  function gammaCurve(gamma) {
    if (!Object.hasOwn(WB_GAMMA, gamma)) throw new Error(`unknown gamma ${gamma}`);
    return gammaCurves[gamma] ??= Array.from({ length: LUT_SIZE }, (_, i) =>
      halfUp(SCALE * (i / (LUT_SIZE - 1)) ** (WB_GAMMA[gamma] / 2.2)) + (gamma === 'high2' && i < WB_TOE.length ? WB_TOE[i] : 0));
  }
  // n for R, G, B at a Colour Temperature from −50 (Warm 50) to 50 (Cool 50).
  function colourGains(k) {
    if (!Number.isInteger(k) || k < -50 || k > 50) throw new Error('Colour Temperature is a whole number from −50 to 50');
    let h;
    if (k <= 0) {
      const warm = k + 50, shift = Math.ceil(Math.min(warm, 30) / 6) + Math.ceil(Math.max(warm - 30, 0) / 10);
      h = [384, 360 + shift, 308 + warm + shift];
    } else h = [384 - Math.ceil(k / 10), 367 + Math.ceil(k / 25), 365 + Math.ceil(19 * k / 50)];
    return h.map(x => x / 2);
  }
  // word · n/192 the TV's way: the gain goes through a single-precision percentage, which only decides exact halves.
  const gain192 = n => Math.fround(Math.fround(n / 192 * 100) / 100);
  const scaleWord = (w, g) => halfUp(Math.fround(w * g));
  // The table the TV makes from Gamma and Colour Temperature with white balance at zero.
  function lgTable(gamma = 'high2', temperature = -50) {
    const w = new Uint16Array(WORDS), curve = gammaCurve(gamma);
    colourGains(temperature).forEach((n, c) => { const g = gain192(n); curve.forEach((v, r) => { w[c * LUT_SIZE + r] = clampWord(scaleWord(v, g)); }); });
    return w;
  }
  // How a table was made: LG's gamma and gains if more than half of every channel's rows are exactly that curve.
  function wbRef(base) {
    const n = [0, 1, 2].map(c => halfUp(base[c * LUT_SIZE + LUT_SIZE - 1] / SCALE * 384) / 2);
    let best = null;
    for (const gamma of Object.keys(WB_GAMMA)) {
      const curve = gammaCurve(gamma);
      const same = n.map((x, c) => { const g = gain192(x); return curve.reduce((s, v, r) => s + (scaleWord(v, g) === base[c * LUT_SIZE + r] ? 1 : 0), 0); });
      const least = Math.min(...same);
      if (Math.min(...n) >= WB_N_MIN && least > LUT_SIZE / 2 && (!best || least > best.least)) best = { gamma, n, least };
    }
    return best ? { gamma: best.gamma, n: best.n } : { gamma: null, n: [192, 192, 192] };
  }

  // { gamma, temperatures } if the table is exactly the TV's own for a Gamma and Colour Temperature, else null.
  function lgSource(base) {
    const { gamma, n } = wbRef(base);
    if (gamma === null) return null;
    const temperatures = [];
    for (let k = -50; k <= 50; k++) if (colourGains(k).every((x, c) => x === n[c])) temperatures.push(k);
    return temperatures.length && wordsEqual(lgTable(gamma, temperatures[0]), base) ? { gamma, temperatures } : null;
  }

  const wbPoints = () => WB_LEVELS.map(level => ({ row: wbLevelRow(level), level, v: [0, 0, 0, 0] }));
  const wbNew = (base, shape = 'lg') => ({ v: 1, shape, on: true, ref: wbRef(base), high: [0, 0, 0], low: [0, 0, 0], points: wbPoints(), fine: [], codes: [] });
  const wbCopy = wb => JSON.parse(JSON.stringify(wb));
  // A checked copy of settings from a file or storage; throws if they can't be used.
  function wbCheck(o) {
    const bad = what => { throw new Error(`white balance settings: bad ${what}`); };
    const nums = (a, n, what) => (Array.isArray(a) && a.length === n && a.every(x => Number.isInteger(x) && Math.abs(x) <= WB_MAX) ? a.slice() : bad(what));
    if (!o || o.v !== 1) bad('version');
    if (o.shape !== 'lg' && o.shape !== 'smooth') bad('shape');
    const ref = o.ref;
    if (!ref || !(ref.gamma === null || Object.hasOwn(WB_GAMMA, ref.gamma)) || !Array.isArray(ref.n) || ref.n.length !== 3
      || !ref.n.every(x => Number.isFinite(x) && x >= WB_N_MIN && x <= 192)) bad('reference');
    if (!Array.isArray(o.points) || o.points.length < 1 || o.points.length > 200) bad('points');
    const points = o.points.map(p => {
      if (!p || !Number.isInteger(p.row) || p.row < 1 || p.row >= LUT_SIZE) bad('point row');
      return { row: p.row, level: WB_LEVELS.includes(p.level) ? p.level : null, v: nums(p.v, 4, 'point') };
    });
    points.forEach((p, i) => { if (i && p.row <= points[i - 1].row) bad('point order'); });
    const grid = g => {   // missing in older settings
      const out = [], what = `${g.name} ${g.unit}`;
      if (o[g.key] !== undefined && !Array.isArray(o[g.key])) bad(`${what}s`);
      for (const f of o[g.key] || []) {
        if (!Array.isArray(f) || f.length !== 5 || !Number.isInteger(f[0]) || f[0] < g.first || f[0] > g.last || (out.length && f[0] <= out[out.length - 1][0])) bad(what);
        out.push([f[0], ...nums(f.slice(1), 4, `${g.name} value`)]);
      }
      return out;
    };
    return { v: 1, shape: o.shape, on: o.on !== false, ref: { gamma: ref.gamma, n: ref.n.slice() }, high: nums(o.high, 3, 'High'), low: nums(o.low, 3, 'Low'), points,
             fine: grid(WB_GRIDS.fine), codes: grid(WB_GRIDS.codes) };
  }
  const wbZero = wb => !wb.fine.length && !wb.codes.length && [...wb.high, ...wb.low, ...wb.points.flatMap(p => p.v)].every(x => !x);
  const wbStandard = wb => wb.points.length === WB_LEVELS.length && wb.points.every((p, i) => p.row === wbLevelRow(WB_LEVELS[i]));
  // True when LG's own menu can be set to exactly this: LG's shape and points, whole clicks, on a table LG made.
  const wbIsLG = wb => wb.shape === 'lg' && wb.ref.gamma !== null && wbStandard(wb) && !wb.fine.length && !wb.codes.length
    && [...wb.high, ...wb.low, ...wb.points.flatMap(p => p.v)].every(x => x % WB_UNIT === 0);

  // A point's value in words before the channel's gain. LG: a raise rounds and a cut drops the fraction.
  function wbPointWords(u, shape = 'lg') {
    if (shape === 'smooth') return u / WB_WORD.point;
    const a = Math.abs(u), w = a <= 30 * WB_UNIT ? a / 30 : a <= WB_MAX ? 1120 + (a - 30 * WB_UNIT) * 3 / 140 : 1600 + (a - WB_MAX) / 35;
    return u >= 0 ? halfUp(w) : -Math.floor(w);
  }
  // Straight lines between whole-word knots; the step from the left knot is cut toward zero. Flat after the last.
  function wholeLine(xs, ys) {
    const out = new Float64Array(LUT_SIZE).fill(ys[ys.length - 1]);
    for (let i = 1; i < xs.length; i++) {
      const a = xs[i - 1], b = xs[i], d = ys[i] - ys[i - 1];
      for (let r = a; r < b; r++) out[r] = ys[i - 1] + Math.trunc(d * (r - a) / (b - a));
    }
    return out;
  }
  // Monotone cubic through the knots (Fritsch–Carlson): never goes past a point, flat at peaks. Flat outside.
  function monotoneCubic(xs, ys) {
    const n = xs.length, h = [], d = [], m = new Array(n).fill(0), out = new Float64Array(LUT_SIZE);
    for (let i = 0; i + 1 < n; i++) { h.push(xs[i + 1] - xs[i]); d.push((ys[i + 1] - ys[i]) / h[i]); }
    for (let i = 1; i + 1 < n; i++) {
      if (d[i - 1] * d[i] > 0) { const a = 2 * h[i] + h[i - 1], b = h[i] + 2 * h[i - 1]; m[i] = (a + b) / (a / d[i - 1] + b / d[i]); }
    }
    let i = 0;
    for (let r = 0; r < LUT_SIZE; r++) {
      if (r <= xs[0]) { out[r] = ys[0]; continue; }
      if (r >= xs[n - 1]) { out[r] = ys[n - 1]; continue; }
      while (r > xs[i + 1]) i++;
      const t = (r - xs[i]) / h[i], t2 = t * t, t3 = t2 * t;
      out[r] = ys[i] * (2 * t3 - 3 * t2 + 1) + h[i] * m[i] * (t3 - 2 * t2 + t) + ys[i + 1] * (3 * t2 - 2 * t3) + h[i] * m[i + 1] * (t3 - t2);
    }
    return out;
  }
  function wbLowWords(u, r) {
    const [a, b, c, d] = WB_LOW;
    if (!u || r <= a || r >= d) return 0;
    const num = r < b ? r - a : r > c ? d - r : 1, den = (r < b ? b - a : r > c ? d - c : 1) * WB_WORD.low;
    return Math.floor((2 * u * num + den) / (2 * den));
  }

  // The fine grids, our own: 220-point (settings key `fine`) has one point per 8-bit video level, 16 (black) to 235
  // (white); 877-point (`codes`) one per 10-bit video code, 64 to 940. Each point sits on the row its code reads in video
  // range (the exact mapping, whatever input the guide is set to): levels 4 or 5 rows apart, codes 1 or 2.
  const videoRow = rowMapping(MAPPINGS.video).rowOfCode;
  const wbGridDef = (key, first, last, per, name, unit) => Object.freeze({ key, first, last, per, name, unit,
    rows: Object.freeze(Array.from({ length: last - first + 1 }, (_, i) => videoRow(per * (first + i)))) });
  const WB_GRIDS = Object.freeze({ fine: wbGridDef('fine', 16, 235, 4, '220-point', 'level'), codes: wbGridDef('codes', 64, 940, 1, '877-point', 'code') });
  const WB_FINE = Object.freeze([WB_GRIDS.fine.first, WB_GRIDS.fine.last]);
  const wbGrid = key => WB_GRIDS[key] || (() => { throw new Error(`no white balance grid ${key}`); })();
  const wbGridRow = (key, x) => wbGrid(key).rows[x - wbGrid(key).first];
  const wbFineRow = l => wbGridRow('fine', l);
  const wbFineValue = (wb, x, key = 'fine') => { const f = wb[key].find(y => y[0] === x); return f ? f.slice(1) : [0, 0, 0, 0]; };
  // One value per point → every row: a monotone cubic through the points (smooth, never past a point, flat at a peak
  // or a dip), flat above white. A level moved on its own rises in an S to its row and comes back down the same way.
  const gridLine = (g, ys) => monotoneCubic(g.rows, ys);
  // Both grids' words for channel c at gain n, added up; null when neither has a point.
  function wbFineWords(wb, c, n) {
    let out = null;
    for (const g of Object.values(WB_GRIDS)) {
      if (!wb[g.key].length) continue;
      const ys = g.rows.map(() => 0);
      for (const f of wb[g.key]) ys[f[0] - g.first] = (f[1 + c] + f[4]) / WB_WORD.point * n / 192;
      const line = gridLine(g, ys);
      if (out) for (let r = 0; r < LUT_SIZE; r++) out[r] += line[r]; else out = line;
    }
    return out;
  }
  // How much of a change each point gets: 1 from lo to hi, fading over `spread` points on each side (`below` / `above`
  // set one side on its own: a push takes only the side it pushes). Black (level 16, code 64) is left out unless
  // `black`: raising it lifts video black.
  function wbFineWeights({ grid = 'fine', lo, hi = lo, spread = 0, below = spread, above = spread, black = false }) {
    const g = wbGrid(grid), out = [];
    for (let x = Math.max(black ? g.first : g.first + 1, lo - below); x <= Math.min(g.last, hi + above); x++) out.push([x, x < lo ? fade(lo - x, below) : x > hi ? fade(x - hi, above) : 1]);
    return out;
  }
  // Slider k (R, G, B, Luminance) of point `at` (lo…hi) in a grid to `value`; the rest of lo…hi moves by the same amount
  // and the spread by its share. A point's share is rounded from where `at` stands, not from the step, so a slider moved
  // up and back with the same settings leaves every point where it was. null when a point would pass the end of its
  // range, or `at` is black and black is left out.
  function wbFineSet(wb, { grid = 'fine', lo, hi = lo, at = lo, k, value, spread = 0, below = spread, above = spread, black = false }) {
    const g = wbGrid(grid), old = wbFineValue(wb, at, grid)[k], share = (w, u) => Math.sign(u) * Math.round(Math.abs(u) * w);
    if (at < lo || at > hi || (at === g.first && !black)) return null;
    const map = new Map(wb[grid].map(f => [f[0], f.slice()]));
    for (const [x, w] of wbFineWeights({ grid, lo, hi, spread, below, above, black })) {
      const f = map.get(x) || [x, 0, 0, 0, 0];
      f[k + 1] += share(w, value) - share(w, old);
      if (Math.abs(f[k + 1]) > WB_MAX) return null;
      f[k + 1] += 0;   // −0 → 0
      map.set(x, f);
    }
    return { ...wbCopy(wb), [grid]: fineList(map) };
  }
  const fineList = map => [...map.values()].filter(f => f.slice(1).some(Boolean)).sort((a, b) => a[0] - b[0]);
  // Points lo…hi of a grid back to zero (default: all of them).
  function wbFineClear(wb, lo = null, hi = null, grid = 'fine') {
    const g = wbGrid(grid), a = lo ?? g.first, b = hi ?? g.last, out = wbCopy(wb);
    out[grid] = out[grid].filter(f => f[0] < a || f[0] > b);
    return out;
  }
  // How much of a change each row gets, 0…1.
  function wbFineInfluence(sel) {
    const g = wbGrid(sel.grid || 'fine'), ys = g.rows.map(() => 0);
    for (const [x, w] of wbFineWeights(sel)) ys[x - g.first] = w;
    return gridLine(g, ys);
  }

  // What the layer makes of the base, as whole numbers that may lie outside 0…32767.
  function wbRaw(base, wb) {
    const out = new Int32Array(WORDS), xs = [0, ...wb.points.map(p => p.row)], curve = wb.ref.gamma === null ? null : gammaCurve(wb.ref.gamma);
    for (let c = 0; c < 3; c++) {
      const o = c * LUT_SIZE, n0 = wb.ref.n[c], n = n0 + wb.high[c] / (2 * WB_UNIT), fine = wbFineWords(wb, c, n);
      if (wb.shape === 'lg') {
        const ys = [0, ...wb.points.map(p => { const w = wbPointWords(p.v[c] + p.v[3]), s = halfUp(Math.abs(w) * n / 192); return w < 0 ? -s : s; })];
        const line = wholeLine(xs, ys), g0 = gain192(n0), g = gain192(n);
        for (let r = 0; r < LUT_SIZE; r++) {
          const v = base[o + r];
          const s = n === n0 ? v : curve && scaleWord(curve[r], g0) === v ? scaleWord(curve[r], g) : halfUp(v * n / n0);
          out[o + r] = s + line[r] + wbLowWords(wb.low[c], r) + (fine ? halfUp(fine[r]) : 0);
        }
      } else {
        const line = monotoneCubic(xs, [0, ...wb.points.map(p => wbPointWords(p.v[c], 'smooth') + wbPointWords(p.v[3], 'smooth') * n / 192)]);
        const full = wb.low[c] / WB_WORD.low, low = monotoneCubic([...WB_LOW], [0, full, full, 0]);
        for (let r = 0; r < LUT_SIZE; r++) out[o + r] = halfUp((n === n0 ? base[o + r] : base[o + r] * n / n0) + line[r] + low[r] + (fine ? fine[r] : 0));
      }
    }
    return out;
  }
  // base + layer → a valid table: clamped, no channel falling where the base didn't, locked rows as in `hold` (the
  // table they were locked in). Always worked out from the base, so a slider moved up and back gives the same words.
  // clipped (over full), floored (below 0) and moved (by the non-decreasing rule) say what the limits did, up to
  // lastRow: { channels, first, last, rows, most } in words, or null. limited is the table before the non-decreasing
  // rule (clamped, locks applied).
  function wbCompose(base, wb, { locks = null, hold = base, lastRow = LUT_SIZE - 1 } = {}) {
    checkWords(base);
    const raw = wb && wb.on ? wbRaw(base, wb) : base, want = new Uint16Array(WORDS);
    for (let i = 0; i < WORDS; i++) want[i] = locks && locks[i % LUT_SIZE] ? hold[i] : clampWord(raw[i]);
    const clampedTo = want.slice(), { words, stuck } = settle(want, base, { locks });
    const report = (a, b, only) => {
      const rows = new Set(), out = { channels: [false, false, false], first: 0, last: 0, rows: 0, most: 0 };
      for (let c = 0; c < 3; c++) for (let r = 0; r <= lastRow; r++) {
        const d = Math.abs(a[c * LUT_SIZE + r] - b[c * LUT_SIZE + r]);
        if (!d || (locks && locks[r]) || (only && !only(c * LUT_SIZE + r))) continue;
        rows.add(r); out.channels[c] = true; out.most = Math.max(out.most, d);
      }
      if (!rows.size) return null;
      return { ...out, rows: rows.size, first: Math.min(...rows), last: Math.max(...rows) };
    };
    return { words, stuck, limited: clampedTo, clipped: report(raw, clampedTo, i => raw[i] > SCALE), floored: report(raw, clampedTo, i => raw[i] < 0), moved: report(clampedTo, words) };
  }
  // How far the non-decreasing rule moved each point of a grid, per channel: words at index c · (grid size) + i.
  function wbGridRepairs(res, grid) {
    const rows = wbGrid(grid).rows, out = new Int32Array(3 * rows.length);
    for (let c = 0; c < 3; c++) rows.forEach((r, i) => { out[c * rows.length + i] = Math.abs(res.words[c * LUT_SIZE + r] - res.limited[c * LUT_SIZE + r]); });
    return out;
  }
  // setFine for the panel: a point moves only as far as it can without the non-decreasing rule moving any point of the
  // grid (picked or not; the spread moves neighbours on purpose, the rule never does). The rows between points may
  // still be evened out. { wb, value } with the value it got to (the one asked for when nothing is in the way), or null
  // when it can't move that way at all or a point would pass ±50 clicks. opts: compose's locks and hold.
  function wbFineSetKept(base, wb, sel, opts = {}) {
    const grid = sel.grid || 'fine', old = wbFineValue(wb, sel.at ?? sel.lo, grid)[sel.k], to = v => wbFineSet(wb, { ...sel, value: v });
    const had = wbGridRepairs(wbCompose(base, wb, opts), grid);
    const ok = next => !!next && wbGridRepairs(wbCompose(base, next, opts), grid).every((d, i) => d <= had[i]);
    const want = to(sel.value);
    if (!want) return null;
    if (ok(want)) return { wb: want, value: sel.value };
    let good = old, bad = sel.value;   // the furthest whole unit that is fine
    while (Math.abs(bad - good) > 1) { const mid = good + Math.trunc((bad - good) / 2); if (ok(to(mid))) good = mid; else bad = mid; }
    return good === old ? null : { wb: to(good), value: good };
  }
  // setFineKept, but a point that would move a neighbour takes it along instead: the side it moves toward (below when
  // lowering) follows with the narrowest one-sided spread that lets the move go all the way while each step there keeps
  // at least half its size. Points past that spread stay put. If even the widest spread
  // (to black, or to the end) can't, it goes as far as that one allows. { wb, value, pushed: points that follow, side }
  // or null; pushed is 0 when nothing was in the way.
  function wbFinePush(base, wb, sel, opts = {}) {
    const g = wbGrid(sel.grid || 'fine'), at = sel.at ?? sel.lo, hi = sel.hi ?? sel.lo, d = Math.sign(sel.value - wbFineValue(wb, at, g.key)[sel.k]);
    const plain = wbFineSetKept(base, wb, sel, opts), side = d < 0 ? 'below' : 'above', own = sel[side] ?? sel.spread ?? 0;
    const done = (r, n) => (r ? { ...r, pushed: n, side } : null);
    if (!d || (plain && plain.value === sel.value)) return done(plain, 0);
    const room = d < 0 ? sel.lo - (sel.black ? g.first : g.first + 1) : g.last - hi;
    if (room <= own) return done(plain, 0);
    const start = wbCompose(base, wb, opts), had = wbGridRepairs(start, g.key);
    // Steps between the points that follow (and the one past them) keep at least half their size: the narrowest spread
    // squeezes them all against the first point that stays.
    const edge = d < 0 ? sel.lo : hi, gap = (w, c, x) => w[c * LUT_SIZE + wbGridRow(g.key, x)] - w[c * LUT_SIZE + wbGridRow(g.key, x - 1)];
    const even = (w, n) => { for (let c = 0; c < 3; c++) for (let j = 1; j <= n; j++) { const x = d < 0 ? edge - j : edge + j + 1; if (x - 1 >= g.first && x <= g.last && gap(w, c, x) * 2 < gap(start.words, c, x)) return false; } return true; };
    const reach = (n, steps = true) => { const next = wbFineSet(wb, { ...sel, [side]: n }); if (!next) return false; const r = wbCompose(base, next, opts); return wbGridRepairs(r, g.key).every((x, i) => x <= had[i]) && (!steps || even(r.words, n)); };
    if (!reach(room)) {
      if (reach(room, false)) return done({ wb: wbFineSet(wb, { ...sel, [side]: room }), value: sel.value }, room);   // as even as it gets
      const far = wbFineSetKept(base, wb, { ...sel, [side]: room }, opts);
      return far && (!plain || far.value !== plain.value) ? done(far, room) : done(plain, 0);
    }
    let bad = own, good = room;   // the narrowest that reaches
    while (good - bad > 1) { const mid = (good + bad) >> 1; if (reach(mid)) good = mid; else bad = mid; }
    return done({ wb: wbFineSet(wb, { ...sel, [side]: good }), value: sel.value }, good);
  }
  // The other way: the base value that makes the layer give `v` at a row of channel c (before rounding and limits).
  function wbUnder(base, wb) {
    if (!wb || !wb.on) return (r, c, v) => v;
    const raw = wbRaw(base, wb), g = wb.ref.n.map((n0, c) => (n0 + wb.high[c] / (2 * WB_UNIT)) / n0);
    return (r, c, v) => base[c * LUT_SIZE + r] + (v - raw[c * LUT_SIZE + r]) / g[c];
  }

  // Points can be moved, added and removed; they stay in row order, at least one row apart. Each returns the new
  // settings, or null if there's no room. A point keeps its level only while it sits where LG has it.
  const levelAtRow = row => WB_LEVELS.find(l => wbLevelRow(l) === row) ?? null;
  // A new point starts on the curve between its neighbours, so adding one changes next to nothing.
  function wbAddPoint(wb, row) {
    if (!Number.isInteger(row) || row < 1 || row >= LUT_SIZE || wb.points.some(p => p.row === row)) return null;
    const out = wbCopy(wb), xs = [0, ...wb.points.map(p => p.row)];
    const v = [0, 1, 2, 3].map(k => {
      const ys = [0, ...wb.points.map(p => p.v[k])];
      if (wb.shape === 'smooth') return Math.round(monotoneCubic(xs, ys)[row]);
      const i = xs.findIndex(x => x > row);
      return i < 0 ? ys[ys.length - 1] : Math.round(ys[i - 1] + (ys[i] - ys[i - 1]) * (row - xs[i - 1]) / (xs[i] - xs[i - 1]));
    });
    out.points.push({ row, level: levelAtRow(row), v });
    out.points.sort((a, b) => a.row - b.row);
    return out;
  }
  // The rows point i can move to: [first, last], between its neighbours.
  const wbRoom = (wb, i) => [i ? wb.points[i - 1].row + 1 : 1, i + 1 < wb.points.length ? wb.points[i + 1].row - 1 : LUT_SIZE - 1];
  function wbMovePoint(wb, i, row) {
    const [a, b] = wbRoom(wb, i), out = wbCopy(wb), r = Math.max(a, Math.min(b, Math.round(row)));
    out.points[i].row = r; out.points[i].level = levelAtRow(r);
    return out;
  }
  function wbRemovePoint(wb, i) {
    if (wb.points.length < 2) return null;
    const out = wbCopy(wb);
    out.points.splice(i, 1);
    return out;
  }
  // LG's 22 points again, at rowOf(level) (default LG's own rows), keeping the values of points still at a level.
  function wbPlacePoints(wb, rowOf = wbLevelRow) {
    const out = wbCopy(wb);
    out.points = wbPoints().map(p => ({ ...p, row: rowOf(p.level), v: (wb.points.find(q => q.level === p.level) || p).v.slice() }));
    return out.points.every((p, i) => Number.isInteger(p.row) && p.row > (i ? out.points[i - 1].row : 0) && p.row < LUT_SIZE) ? out : null;
  }

  // How much of point i's value each row gets, 0…1.
  function wbInfluence(wb, i) {
    const xs = [0, ...wb.points.map(p => p.row)], ys = xs.map((_, j) => (j === i + 1 ? 1 : 0));
    if (wb.shape === 'smooth') return monotoneCubic(xs, ys);
    const w = new Float64Array(LUT_SIZE), p = xs[i + 1], a = xs[i], b = xs[i + 2] ?? null;
    for (let r = 0; r < LUT_SIZE; r++) w[r] = r <= a ? 0 : r <= p ? (r - a) / (p - a) : b === null ? 1 : r < b ? (b - r) / (b - p) : 0;
    return w;
  }

  // ---- Edit history ----
  // A tree of table states (nothing is lost: an edit after an undo starts a branch) plus a chronological event list
  // for the timeline: { type: 'node' } when a state is made, 'upload' (state sent to the TV, with its backup),
  // 'read' (a TV read that matched a known state). Nodes keep their words in memory; serialize() writes roots and
  // every 32nd generation whole (base64) and the rest as runs of changed words against the parent (or whole too when
  // that is shorter). A state with a white balance layer also has layer = { base, wb }: the table under it and its
  // settings; words is still the finished table. States without one, and older files, have layer null.
  const copyLayer = l => (l ? { base: checkWords(l.base).slice(), wb: wbCheck(l.wb) } : null);
  function diffRuns(a, b) {
    const runs = [];
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      const run = [i];
      while (i < a.length && a[i] !== b[i]) run.push(b[i++]);
      runs.push(run);
    }
    return runs;
  }
  function applyRuns(a, runs) {
    const w = a.slice();
    for (const run of runs) {
      if (!Array.isArray(run) || !Number.isInteger(run[0]) || run[0] < 0 || run[0] + run.length - 1 > w.length) throw new Error('bad history run');
      for (let j = 1; j < run.length; j++) {
        const v = run[j];
        if (!Number.isInteger(v) || v < 0 || v > SCALE) throw new Error('bad history word');
        w[run[0] + j - 1] = v;
      }
    }
    return checkWords(w);
  }

  const isLiveOk = e => e.type === 'upload' && e.live && e.ok;
  class History {
    constructor() { this.nodes = new Map(); this.events = []; this.current = null; this.nextId = 1; }
    get(id) { return this.nodes.get(id) || null; }
    get head() { return this.get(this.current); }
    get size() { return this.nodes.size; }
    words(id = this.current) { const n = this.get(id); return n ? n.words : null; }
    children(id) { return [...this.nodes.values()].filter(n => n.parent === id); }

    // A new state, child of `parent` (null: a root, e.g. a load). select: make it the current state.
    add(words, { parent = this.current, kind = 'edit', label = '', meta = null, layer = null, at = Date.now(), select = true } = {}) {
      checkWords(words);
      if (parent !== null && !this.nodes.has(parent)) throw new Error(`no history state ${parent}`);
      const node = { id: this.nextId++, parent, kind, label, at, words: words.slice(), layer: copyLayer(layer), name: null, meta, lastChild: null };
      this.nodes.set(node.id, node);
      this.events.push({ type: 'node', id: node.id, at });
      if (select) {
        if (parent !== null) this.get(parent).lastChild = node.id;
        this.current = node.id;
      }
      return node;
    }
    // The head may be rewritten in place (a run of nudges on the same rows is one step) while nothing points at it.
    // A continuous-upload write (a live, ok upload) doesn't pin it as long as nothing else was written or read since:
    // the run goes on, and the next write updates that same record (see recordLive).
    canAmend(id = this.current) {
      const n = this.get(id);
      if (!n || n.kind !== 'edit' || n.name || this.children(id).length) return false;
      const last = this.lastRecord();
      return !this.events.some(e => e.type !== 'node' && (e.backup === id || (e.id === id && !(e === last && isLiveOk(e)))));
    }
    lastRecord() { for (let i = this.events.length - 1; i >= 0; i--) if (this.events[i].type !== 'node') return this.events[i]; return null; }
    amend(words, label, layer = null) {
      if (!this.canAmend()) throw new Error('this state can no longer change');
      checkWords(words);
      const n = this.head;
      n.words = words.slice(); n.layer = copyLayer(layer);
      if (label !== undefined) n.label = label;
      return n;
    }
    // Remove the head (a run that came back to where it started).
    drop() {
      if (!this.canAmend()) return false;
      const n = this.head;
      this.nodes.delete(n.id);
      this.events = this.events.filter(e => e.id !== n.id);
      const p = this.get(n.parent);
      if (p) { const kids = this.children(p.id); p.lastChild = kids.length ? kids[kids.length - 1].id : null; }
      this.current = n.parent;
      return true;
    }
    get canUndo() { const n = this.head; return !!n && n.parent !== null; }
    get canRedo() { const n = this.head; return !!n && n.lastChild !== null && this.nodes.has(n.lastChild); }
    undo() {
      if (!this.canUndo) return false;
      const n = this.head;
      this.get(n.parent).lastChild = n.id;
      this.current = n.parent;
      return true;
    }
    redo() {
      if (!this.canRedo) return false;
      this.current = this.head.lastChild;
      return true;
    }
    // Go to any state; redo from its ancestors then leads back down to it.
    jump(id) {
      if (!this.nodes.has(id)) return false;
      this.current = id;
      for (let n = this.get(id); n.parent !== null; n = this.get(n.parent)) this.get(n.parent).lastChild = n.id;
      return true;
    }
    ancestors(id = this.current) {
      const out = new Set();
      for (let n = this.get(id); n; n = this.get(n.parent)) out.add(n.id);
      return out;
    }
    name(id, name) { const n = this.get(id); if (n) n.name = name ? String(name).slice(0, 80) : null; return n; }
    record(type, data = {}) { const e = { type, at: Date.now(), ...data }; this.events.push(e); return e; }
    // A continuous-upload write: when the last record is an ok live write of the same state in the same session, it is
    // updated in place (writes counts them) instead of adding one record per keypress.
    recordLive(data) {
      const last = this.lastRecord();
      if (data.ok && last && isLiveOk(last) && last.id === data.id && last.backup === data.backup && last.mode === data.mode) {
        Object.assign(last, data, { at: Date.now(), writes: (last.writes || 1) + 1, live: true, type: 'upload' });
        return last;
      }
      return this.record('upload', { ...data, live: true });
    }
    // A state with these words: the head first, then its ancestors, then the newest.
    find(words) {
      for (const id of this.ancestors()) if (wordsEqual(this.get(id).words, words)) return id;
      const all = [...this.nodes.values()];
      for (let i = all.length - 1; i >= 0; i--) if (wordsEqual(all[i].words, words)) return all[i].id;
      return null;
    }
    // Keep the head, named states, states an upload or read points at, and `keep`, with their ancestors.
    compact(keep = []) {
      const want = new Set();
      const mark = id => { for (let n = this.get(id); n && !want.has(n.id); n = this.get(n.parent)) want.add(n.id); };
      mark(this.current);
      keep.forEach(mark);
      for (const n of this.nodes.values()) if (n.name) mark(n.id);
      for (const e of this.events) if (e.type !== 'node') { mark(e.id); if (e.backup) mark(e.backup); }
      let dropped = 0;
      for (const id of [...this.nodes.keys()]) if (!want.has(id)) { this.nodes.delete(id); dropped++; }
      for (const n of this.nodes.values()) if (n.lastChild !== null && !this.nodes.has(n.lastChild)) n.lastChild = null;
      this.events = this.events.filter(e => this.nodes.has(e.id));
      return dropped;
    }
    serialize() {
      const depth = new Map(), nodes = [];
      for (const n of [...this.nodes.values()].sort((a, b) => a.id - b.id)) {
        const p = this.get(n.parent), d = p ? depth.get(p.id) + 1 : 0, whole = !p || d >= 32;
        depth.set(n.id, whole ? 0 : d);
        const out = { id: n.id, parent: n.parent, kind: n.kind, label: n.label, at: n.at };
        if (n.name) out.name = n.name;
        if (n.meta) out.meta = n.meta;
        if (n.lastChild !== null) out.lastChild = n.lastChild;
        const runs = whole ? null : diffRuns(p.words, n.words);
        if (whole || JSON.stringify(runs).length > 8200) { out.w = wordsToBase64(n.words); depth.set(n.id, 0); } else out.d = runs;
        if (n.layer) {   // the base is usually the parent's table or the parent's own base
          const b = n.layer.base;
          out.wb = n.layer.wb;
          out.base = p && p.layer && wordsEqual(p.layer.base, b) ? 'base' : p && wordsEqual(p.words, b) ? 'words' : wordsToBase64(b);
        }
        nodes.push(out);
      }
      return { format: 'lgweblut-history', version: 1, nextId: this.nextId, current: this.current, nodes, events: this.events.map(e => ({ ...e })) };
    }
    static deserialize(obj) {
      if (!obj || obj.format !== 'lgweblut-history' || obj.version !== 1 || !Array.isArray(obj.nodes)) throw new Error('not an LG 1D edit history');
      const h = new History();
      for (const s of [...obj.nodes].sort((a, b) => a.id - b.id)) {
        if (!Number.isInteger(s.id) || h.nodes.has(s.id)) throw new Error('bad history state id');
        const p = s.parent === null ? null : h.get(s.parent);
        if (s.parent !== null && !p) throw new Error(`history state ${s.id} has no parent ${s.parent}`);
        const words = typeof s.w === 'string' ? wordsFromBase64(s.w) : p && Array.isArray(s.d) ? applyRuns(p.words, s.d) : null;
        if (!words) throw new Error(`history state ${s.id} has no table`);
        let layer = null;
        if (s.wb) {   // a layer that can't be read is dropped; the finished table stays
          try {
            const base = s.base === 'base' ? p && p.layer && p.layer.base : s.base === 'words' ? p && p.words : wordsFromBase64(s.base);
            if (base) layer = copyLayer({ base, wb: s.wb });
          } catch { layer = null; }
        }
        h.nodes.set(s.id, { id: s.id, parent: s.parent, kind: String(s.kind || 'edit'), label: String(s.label || ''), at: Number(s.at) || 0,
                            words, layer, name: s.name ? String(s.name) : null, meta: s.meta || null, lastChild: Number.isInteger(s.lastChild) ? s.lastChild : null });
      }
      for (const n of h.nodes.values()) if (n.lastChild !== null && !h.nodes.has(n.lastChild)) n.lastChild = null;
      h.events = (Array.isArray(obj.events) ? obj.events : []).filter(e => e && typeof e.type === 'string' && h.nodes.has(e.id));
      const ids = [...h.nodes.keys()];
      h.nextId = Math.max(Number(obj.nextId) || 1, ...ids.map(i => i + 1), 1);
      h.current = h.nodes.has(obj.current) ? obj.current : ids.length ? ids[ids.length - 1] : null;
      return h;
    }
  }

  // ---- LG's internal test pattern generator (iTPG) ----
  // Three setExternalPqData commands draw a pattern over the input picture, as bscpylgtv sends them (all with
  // programID 1, no CAL_START needed): PTN_SINGLE_WINBOX_ATTR defines a solid window, PTN_SINGLE_GRADATION_ATTR a
  // stepped bar, PTN_CTRL shows the first numOfBox of them (ptnType 0 windows, 1 vertical bars, 2 horizontal bars) or
  // turns the pattern off. Colours are 10-bit codes. Sizes are panel pixels (3840 × 2160 on a UHD set), window 0 is at
  // the back. The limits checked here are bscpylgtv's, cut to a UHD panel; what a TV accepts or clips isn't known.
  // NOT tried on a C4: whether its firmware takes these, which codes are black and white (64 / 940 assumed, as video
  // range), whether the 1D LUT applies to the pattern and which row a code reads (the measured video-range formula is
  // assumed), whether a pattern survives an input change or a closed connection. Every helper re-sends the whole
  // pattern (its windows or bars, then PTN_CTRL), as bscpylgtv's own script does.
  // A pattern code as a label under a bar. bits 8: the 8-bit level where there is one (else the 10-bit code);
  // bits 10: the 10-bit code. Black says so: "16 (black)" / "64 (black)".
  const itpgCodeLabel = (c, bits = 8) => {
    const n = bits === 10 || c % 4 ? String(c) : String(c / 4);
    return c === 64 ? `${n} (black)` : n;
  };
  const ITPG = Object.freeze({ PANEL_W: 3840, PANEL_H: 2160, MAX_CODE: 1023, MIN_W: 100, MIN_H: 56, WINDOWS: 10, BARS: 4,
                               MAX_STEP: 512, BLACK: 64, WHITE: 940, PROGRAM_ID: 1 });
  const PTN = Object.freeze({ window: 'PTN_SINGLE_WINBOX_ATTR', bar: 'PTN_SINGLE_GRADATION_ATTR', ctrl: 'PTN_CTRL' });
  const PTN_TYPES = Object.freeze({ windows: 0, vertical: 1, horizontal: 2 });
  const PTN_KEYS = Object.freeze({
    [PTN.window]: ['command', 'fillR', 'fillG', 'fillB', 'winId', 'width', 'height', 'startX', 'startY', 'programID'],
    [PTN.bar]: ['command', 'barId', 'strideSize', 'startR', 'startG', 'startB', 'stepR', 'stepG', 'stepB', 'programID'],
    [PTN.ctrl]: ['command', 'enable', 'numOfBox', 'ptnType', 'programID'],
  });
  const rgbOf = v => (Array.isArray(v) ? v.slice(0, 3) : [v, v, v]);
  const intIn = (v, lo, hi, what) => {
    if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${what} must be a whole number ${lo}…${hi}, got ${v}`);
    return v;
  };
  // One body, as it would be sent: the exact keys, whole numbers in range, a window inside the panel.
  function itpgCheck(b) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error('an iTPG body must be an object');
    const keys = PTN_KEYS[b.command];
    if (!keys) throw new Error(`not an iTPG command: ${b.command}`);
    const got = Object.keys(b);
    if (got.length !== keys.length || keys.some(k => !(k in b))) throw new Error(`${b.command} needs exactly ${keys.join(', ')}`);
    if (b.programID !== ITPG.PROGRAM_ID) throw new Error(`${b.command}: programID must be 1`);
    if (b.command === PTN.window) {
      for (const k of ['fillR', 'fillG', 'fillB']) intIn(b[k], 0, ITPG.MAX_CODE, k);
      intIn(b.winId, 0, ITPG.WINDOWS - 1, 'winId');
      intIn(b.width, ITPG.MIN_W, ITPG.PANEL_W, 'width'); intIn(b.height, ITPG.MIN_H, ITPG.PANEL_H, 'height');
      intIn(b.startX, 0, ITPG.PANEL_W - b.width, `startX (window ${b.width} wide)`);
      intIn(b.startY, 0, ITPG.PANEL_H - b.height, `startY (window ${b.height} high)`);
    } else if (b.command === PTN.bar) {
      intIn(b.barId, 0, ITPG.BARS - 1, 'barId'); intIn(b.strideSize, 1, ITPG.PANEL_W, 'strideSize');
      for (const k of ['startR', 'startG', 'startB']) intIn(b[k], 0, ITPG.MAX_CODE, k);
      for (const k of ['stepR', 'stepG', 'stepB']) intIn(b[k], 0, ITPG.MAX_STEP, k);
    } else {
      const on = b.enable === 'true' || b.enable === true;
      if (!on && b.enable !== 'false' && b.enable !== false) throw new Error('PTN_CTRL enable must be "true" / "false" (or a bool on older firmware)');
      intIn(b.ptnType, 0, 2, 'ptnType');
      if (!on) intIn(b.numOfBox, 0, 0, 'numOfBox when off');
      else intIn(b.numOfBox, 1, b.ptnType === PTN_TYPES.windows ? ITPG.WINDOWS : ITPG.BARS, b.ptnType === PTN_TYPES.windows ? 'numOfBox (windows)' : 'numOfBox (bars)');
    }
    return b;
  }
  const itpgWindow = ({ id = 0, fill, x = 0, y = 0, w = ITPG.PANEL_W, h = ITPG.PANEL_H } = {}) => {
    const [r, g, bl] = rgbOf(fill);
    return itpgCheck({ command: PTN.window, fillR: r, fillG: g, fillB: bl, winId: id, width: w, height: h, startX: x, startY: y, programID: ITPG.PROGRAM_ID });
  };
  const itpgGradation = ({ id = 0, start, step = 1, stride } = {}) => {
    const [r, g, bl] = rgbOf(start), [sr, sg, sb] = rgbOf(step);
    return itpgCheck({ command: PTN.bar, barId: id, strideSize: stride, startR: r, startG: g, startB: bl, stepR: sr, stepG: sg, stepB: sb, programID: ITPG.PROGRAM_ID });
  };
  // bool: send enable as a bool, for older firmware (bscpylgtv). A C4 refuses the bool ("not a string").
  const ptnType = t => (typeof t === 'string' ? PTN_TYPES[t] : t);
  const itpgShow = ({ boxes = 1, type = 'windows', bool = false } = {}) =>
    itpgCheck({ command: PTN.ctrl, enable: bool ? true : 'true', numOfBox: boxes, ptnType: ptnType(type), programID: ITPG.PROGRAM_ID });
  const itpgOff = ({ bool = false } = {}) => itpgCheck({ command: PTN.ctrl, enable: bool ? false : 'false', numOfBox: 0, ptnType: 0, programID: ITPG.PROGRAM_ID });

  // A whole pattern: its bodies, ending with PTN_CTRL. On: exactly the windows (or bars) 0…numOfBox−1, each once.
  // → { on, type, windows: [body by winId], bars: [body by barId] }.
  function itpgCheckPattern(bodies) {
    if (!Array.isArray(bodies) || !bodies.length) throw new Error('a pattern is a list of bodies');
    bodies.forEach(itpgCheck);
    const ctrl = bodies[bodies.length - 1];
    if (ctrl.command !== PTN.ctrl) throw new Error('a pattern ends with PTN_CTRL');
    if (bodies.slice(0, -1).some(b => b.command === PTN.ctrl)) throw new Error('only one PTN_CTRL, at the end');
    const on = ctrl.enable === 'true' || ctrl.enable === true, defs = bodies.slice(0, -1);
    const out = { on, type: ctrl.ptnType, windows: [], bars: [] };
    if (!on) { if (defs.length) throw new Error('nothing to define when turning the pattern off'); return out; }
    const isWin = ctrl.ptnType === PTN_TYPES.windows, want = isWin ? PTN.window : PTN.bar, list = isWin ? out.windows : out.bars;
    for (const b of defs) {
      if (b.command !== want) throw new Error(`ptnType ${ctrl.ptnType} shows ${isWin ? 'windows' : 'bars'} only, got ${b.command}`);
      const id = isWin ? b.winId : b.barId;
      if (list[id]) throw new Error(`${isWin ? 'window' : 'bar'} ${id} is defined twice`);
      list[id] = b;
    }
    if (defs.length !== ctrl.numOfBox || defs.some(b => (isWin ? b.winId : b.barId) >= ctrl.numOfBox))
      throw new Error(`numOfBox ${ctrl.numOfBox} needs ${isWin ? 'windows' : 'bars'} 0…${ctrl.numOfBox - 1}, each once`);
    return out;
  }

  // Patterns. Each → { kind, bodies, codes, pick }: codes left to right as they show, pick = index of the picked code.
  const fullField = (code, { bool = false } = {}) =>
    ({ kind: 'full', bodies: [itpgWindow({ id: 0, fill: code }), itpgShow({ boxes: 1, bool })], codes: [code], pick: 0 });
  // A centred window with the screen's aspect covering `area` of it (0.10 = 10 %), as bscpylgtv's measuring script
  // sizes its windows: 10 % → 1214 × 683 at 1313, 738.
  function windowRect(area = 0.1) {
    if (!(area > 0 && area <= 1)) throw new Error('window area must be above 0 and at most 1');
    const h = Math.max(ITPG.MIN_H, Math.min(ITPG.PANEL_H, Math.round(ITPG.PANEL_H * Math.sqrt(area))));
    const w = Math.max(ITPG.MIN_W, Math.min(ITPG.PANEL_W, Math.round(h * 16 / 9)));
    return { w, h, x: Math.floor((ITPG.PANEL_W - w) / 2), y: Math.floor((ITPG.PANEL_H - h) / 2) };
  }
  // Patch first, then the background, as bscpylgtv's script sends them.
  const patch = ({ code, background = ITPG.BLACK, area = 0.1, bool = false } = {}) =>
    ({ kind: 'patch', bodies: [itpgWindow({ id: 1, fill: code, ...windowRect(area) }), itpgWindow({ id: 0, fill: background }), itpgShow({ boxes: 2, bool })],
       codes: [code], pick: 0, background });
  // Up to 9 patches (size wide, height high; square by default) in a centred row on a full-screen background (window
  // 0): the picked code and its neighbours `step` apart. The row shifts to stay within black…white when it can, so the
  // pick isn't always in the middle. pickExtra makes the picked patch that much taller, half above and half below,
  // so it stands out on the TV with no marker of another level near it.
  // fill: full-height bars side by side covering the whole screen, the picked one pickWidth wide and the rest sharing
  // what is left. Measured on a C4 (2026-12-11): a pattern window on a different surround reads off by up to +12 % near
  // black, while bars one step apart covering the screen read within ~1 % of the same code from the input.
  // pickWidth 0: every bar the same width, so the bodies don't depend on which bar is picked. first: the leftmost
  // code, to keep a layout already on the TV (code must then be one of its bars). Every change of pattern tints the
  // C4's screen for one frame, so a pick among the bars shown sends nothing when nothing marks it.
  function ladder({ code, step = 4, count = 9, background = ITPG.BLACK, black = ITPG.BLACK, white = ITPG.WHITE, size = 400, height = size, gap = 20, pickExtra = 0, fill = false, pickWidth = 640, first = null, bool = false } = {}) {
    intIn(code, 0, ITPG.MAX_CODE, 'code'); intIn(step, 1, ITPG.MAX_CODE, 'step'); intIn(count, 1, ITPG.WINDOWS - 1, 'count (patches)');
    let k;
    if (first !== null) {
      k = (code - first) / step;
      if (!Number.isInteger(k) || k < 0 || k >= count) throw new Error(`code ${code} is not one of the bars from ${first}, ${step} apart`);
    } else {
      k = Math.min(Math.floor((count - 1) / 2), Math.max(0, Math.floor((code - black) / step)));
      k = Math.min(count - 1, Math.max(k, count - 1 - Math.max(0, Math.floor((white - code) / step))));
    }
    const codes = Array.from({ length: count }, (_, i) => Math.max(0, Math.min(ITPG.MAX_CODE, code + (i - k) * step)));
    if (fill) {
      if (count === 1) pickWidth = ITPG.PANEL_W;
      const even = pickWidth === 0;
      if (even) pickWidth = Math.floor(ITPG.PANEL_W / count);
      else intIn(pickWidth, ITPG.MIN_W, ITPG.PANEL_W - (count - 1) * ITPG.MIN_W, 'pickWidth');
      const w = even ? pickWidth : Math.floor((ITPG.PANEL_W - pickWidth) / Math.max(1, count - 1));
      const bodies = [itpgWindow({ id: 0, fill: background })];
      let x = 0;
      codes.forEach((c, i) => {
        const bw = i === count - 1 ? ITPG.PANEL_W - x : i === k ? pickWidth : w;
        bodies.push(itpgWindow({ id: i + 1, fill: c, x, y: 0, w: bw, h: ITPG.PANEL_H }));
        x += bw;
      });
      bodies.push(itpgShow({ boxes: count + 1, bool }));
      return { kind: 'ladder', bodies, codes, pick: k, background, step, fill: true, marked: !even };
    }
    const x0 = Math.floor((ITPG.PANEL_W - (count * size + (count - 1) * gap)) / 2), y = Math.floor((ITPG.PANEL_H - height) / 2);
    if (x0 < 0) throw new Error(`${count} patches of ${size} px don't fit on the panel`);
    const tall = Math.min(ITPG.PANEL_H, height + pickExtra), ty = Math.floor((ITPG.PANEL_H - tall) / 2);
    const bodies = [itpgWindow({ id: 0, fill: background })];
    codes.forEach((c, i) => bodies.push(itpgWindow({ id: i + 1, fill: c, x: x0 + i * (size + gap), y: i === k ? ty : y, w: size, h: i === k ? tall : height })));
    bodies.push(itpgShow({ boxes: count + 1, bool }));
    return { kind: 'ladder', bodies, codes, pick: k, background, step };
  }
  // One bar of vertical stripes stepping left to right: start, start + step, … each `stride` px wide. bscpylgtv says
  // the rest of the screen takes the last step's colour; codes past 1023 are taken to stop there (not known).
  function rampBodies({ start, step = 1, stride, bool = false } = {}) {
    const bodies = [itpgGradation({ id: 0, start, step, stride }), itpgShow({ boxes: 1, type: 'vertical', bool })];
    const n = Math.ceil(ITPG.PANEL_W / stride);
    return { kind: 'ramp', bodies, codes: Array.from({ length: n }, (_, i) => Math.min(ITPG.MAX_CODE, start + i * step)), pick: -1, step, stride };
  }
  // A ramp of `steps` steps `step` apart that holds the picked code. It starts at black and moves a page at a time
  // (pages share one step), so picking another level on the same page doesn't move it.
  function ramp({ code, step = 4, steps = 25, black = ITPG.BLACK, bool = false } = {}) {
    intIn(code, 0, ITPG.MAX_CODE, 'code'); intIn(steps, 2, ITPG.PANEL_W, 'steps');
    const page = (steps - 1) * step, start = code <= black ? Math.min(code, black) : black + Math.floor((code - black) / page) * page;
    const r = rampBodies({ start: Math.min(start, ITPG.MAX_CODE), step, stride: Math.floor(ITPG.PANEL_W / steps), bool });
    const i = r.codes.indexOf(code);
    return { ...r, pick: i };
  }
  // The code that reads a row, assuming the pattern is read like an external video-range signal at Contrast 85 /
  // Black Level 50 (measured for external video only). A row no code reads gets the code of the nearest row
  // (exact: false), lower one on a tie.
  const itpgMap = rowMapping(MAPPINGS.video);
  function codeForRow(row) {
    let best = ITPG.BLACK, bd = Infinity;
    for (let c = ITPG.BLACK; c <= ITPG.WHITE; c++) {
      const d = Math.abs(itpgMap.rowOfCode(c) - row);
      if (d < bd) { bd = d; best = c; }
      if (d === 0) break;
    }
    return { code: best, row: itpgMap.rowOfCode(best), exact: bd === 0 };
  }

  // ---- Reference screen: grey levels as a BT.1886 TV should show them, drawn on another screen ----
  // A code is a 10-bit video level (64 black, 940 white, as iTPG takes it); the light it should give, as a share of
  // white, is level^2.4 (BT.1886 with a black of 0, as on an OLED), or 2.2 / sRGB. The light goes onto an sRGB canvas
  // and the browser's colour management takes it to the panel. Near black that light is finer than 8-bit sRGB (code 1
  // is already 0.03 %), so each patch mixes two neighbouring codes pixel by pixel (64 × 64 ordered dither) in the share
  // whose average is the light exactly (to 1/4096 of a step). decode: how the screen shows sRGB ('srgb' = the sRGB
  // curve, as Apple's colour management does; '2.2' = a plain power 2.2).
  // gamma 'bt1886' is the full BT.1886 curve with a black above 0: L = a · (V + b)^2.4, lb = black / white (0.005 nit
  // at 100 nit = 5e-5), so black shows at lb and white at 1. floor: the first 8-bit code the screen really shows (a
  // phone may show code 1 as black); light below it mixes black with that code instead of with code 1.
  const REF_N = 64;
  const REF_BAYER = (() => {
    let m = [[0]];
    while (m.length < REF_N) {
      const n = m.length, o = [];
      for (let y = 0; y < 2 * n; y++) { o.push([]); for (let x = 0; x < 2 * n; x++) o[y].push(4 * m[y % n][x % n] + [[0, 2], [3, 1]][(y / n) | 0][(x / n) | 0]); }
      m = o;
    }
    return Float32Array.from(m.flat(), k => (k + 0.5) / (REF_N * REF_N));
  })();
  const REF_GAMMAS = Object.freeze(['2.4', '2.2', 'srgb', 'bt1886']), REF_DECODES = Object.freeze(['srgb', '2.2']);
  const srgbToLinear = x => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  const refLevel = (code, { black = 64, white = 940 } = {}) => Math.min(1, Math.max(0, (code - black) / (white - black)));
  const REF_LB = 5e-5;   // 0.005 nit black at 100 nit white
  function refLight(code, { gamma = '2.4', black = 64, white = 940, lb = REF_LB } = {}) {
    const v = refLevel(code, { black, white });
    if (gamma === 'bt1886') {
      const k = Math.min(0.5, Math.max(0, lb)) ** (1 / 2.4);
      return (1 - k) ** 2.4 * (v + k / (1 - k)) ** 2.4;
    }
    return gamma === 'srgb' ? srgbToLinear(v) : v ** Number(gamma);
  }
  const refShown = (c, decode = 'srgb') => (decode === '2.2' ? (c / 255) ** 2.2 : srgbToLinear(c / 255));
  // The 8-bit code c below light L and the share f of pixels at hi (one code up): f · shown(hi) + (1 − f) · shown(c) = L.
  // Below the floor's light: black and the floor code.
  function refMix(L, decode = 'srgb', floor = 1) {
    if (!(L > 0)) return { c: 0, f: 0, hi: 1 };
    if (L >= 1) return { c: 255, f: 0, hi: 255 };
    if (floor > 1 && floor < 255 && L < refShown(floor, decode)) return { c: 0, f: L / refShown(floor, decode), hi: floor };
    let lo = 0, hi = 255;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (refShown(m, decode) <= L) lo = m; else hi = m; }
    const a = refShown(lo, decode), b = refShown(lo + 1, decode);
    return { c: lo, f: (L - a) / (b - a), hi: lo + 1 };
  }
  // Paint full-height regions [{ x0, x1, code }] into RGBA pixels { data, width, height } (device pixels, 1:1).
  // A region with raw instead of code is that 8-bit value as it is (the screen's own black check).
  function refPaint(img, regions, opts = {}) {
    const { data: d, width: W, height: H } = img, M = REF_N - 1;
    const regs = regions.map(r => {
      const { c, f, hi } = r.raw !== undefined ? { c: r.raw, f: 0, hi: r.raw } : refMix(refLight(r.code, opts), opts.decode, opts.floor), rows = [];
      for (let y = 0; y < REF_N; y++) {
        const row = new Uint8Array(REF_N);
        for (let x = 0; x < REF_N; x++) row[x] = f > REF_BAYER[y * REF_N + x] ? hi : c;
        rows.push(row);
      }
      return { x0: Math.max(0, Math.round(r.x0)), x1: Math.min(W, Math.round(r.x1)), rows };
    });
    for (let y = 0; y < H; y++) {
      const by = y & M, base = y * W * 4;
      for (const r of regs) {
        const row = r.rows[by];
        for (let x = r.x0; x < r.x1; x++) { const v = row[x & M], i = base + x * 4; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; }
      }
    }
    return img;
  }
  // Rectangles [{ x0, x1, y0, y1, code }] (half-open, later ones on top), dithered like refPaint.
  function refPaintRects(img, rects, opts = {}) {
    const { data: d, width: W, height: H } = img, M = REF_N - 1, mixes = new Map();
    for (const r of rects) {
      if (!mixes.has(r.code)) mixes.set(r.code, refMix(refLight(r.code, opts), opts.decode, opts.floor));
      const { c, f, hi } = mixes.get(r.code), x0 = Math.max(0, r.x0), x1 = Math.min(W, r.x1), y1 = Math.min(H, r.y1);
      for (let y = Math.max(0, r.y0); y < y1; y++) {
        const by = (y & M) * REF_N, base = y * W * 4;
        for (let x = x0; x < x1; x++) { const v = f > REF_BAYER[by + (x & M)] ? hi : c, i = base + x * 4; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; }
      }
    }
    return img;
  }
  // PLUGE as ITU-R BT.814-4 Annex 2 Figure 2 (HDTV SDR): 10-bit video black 64, +2 % 80, −2 % 48, higher level 940.
  // Geometry: Table 4 (horizontal) and Table 5 progressive (vertical) at 1920 × 1080, inclusive sample / line numbers
  // with line 42 as row 0; other sizes scale from it, both axes on their own. Left: 10-line stripes interleaved with
  // black, +2 % in the top half, −2 % in the bottom; centre: higher-level square; right: coarse +2 % above −2 %.
  const PLUGE = Object.freeze({ BLACK: 64, LIGHTER: 80, DARKER: 48, HIGHER: 940,
    HD: Object.freeze({ sb: 312, sc: 599, sd: 888, se: 1031, sf: 1320, sg: 1607, lb: 324, lc: 345, ld: 467, le: 468, lf: 611, lg: 612, lh: 734, li: 755, stripe: 10 }) });
  function refPluge(W, H) {
    const g = PLUGE.HD, sx = v => Math.floor((v * (W - 1) + 959) / 1919), sy = v => Math.floor((v * (H - 1) + 539) / 1079);
    const stripe = Math.max(1, Math.floor((g.stripe * H + 540) / 1080)), box = (x0, x1, y0, y1, code) => ({ x0: sx(x0), x1: sx(x1) + 1, y0: sy(y0), y1: sy(y1) + 1, code });
    const out = [{ x0: 0, x1: W, y0: 0, y1: H, code: PLUGE.BLACK }];
    const lc = sy(g.lc), lh = sy(g.lh), half = Math.floor((lh - lc + 1) / 2);
    for (let y = lc; y <= lh; y += stripe) {
      if (((y - lc) / stripe) % 2) continue;
      out.push({ x0: sx(g.sb), x1: sx(g.sc) + 1, y0: y, y1: Math.min(lh + 1, y + stripe), code: y - lc < half ? PLUGE.LIGHTER : PLUGE.DARKER });
    }
    out.push(box(g.sd, g.se, g.le, g.lf, PLUGE.HIGHER), box(g.sf, g.sg, g.lb, g.ld, PLUGE.LIGHTER), box(g.sf, g.sg, g.lg, g.li, PLUGE.DARKER));
    return out;
  }
  // Nine equal full-height bars across a width, as iTPG Bars with pickWidth 0: [{ x0, x1, code }].
  function refBars(codes, width) {
    const w = Math.floor(width / codes.length);
    return codes.map((code, i) => ({ x0: i * w, x1: i === codes.length - 1 ? width : (i + 1) * w, code }));
  }

  root.LGLUT = {
    LUT_SIZE, SDR_MODES, HDR_MODES, ROW_SCALE,
    base64ToBytes, bytesToBase64, decode1DLUT, encode1DLUT, validate1DRows,
    upload1DBody, calStartBody, calEndBody, calPictureMode, PICTURE_MODES, OTHER_PICTURE_MODES, pictureModeName, unity1DRows, parseCube1D, cube1DText,
    rowOf, codeOf, valueAtRow,
    shadow: {
      DEFAULTS: SHADOW_DEFAULTS, settings: shadowSettings, characterizationCodes, verifyCodes,
      valueAtU, table: shadowTable, straightTable, isotonic, invert, solve: solveShadows, missRatio,
      spliceShadowPreset, presetRows,
    },
    targets: { bt1886, blendedShadowTarget },
    edit: {
      WORDS, CODE_WORDS, FLAG, MAPPINGS,
      identityWord, unityWords, wordsFromRows, rowsFromWords, wordsFromBase64, wordsToBase64, checkWords,
      wordsEqual, wordsHash, wordAt, driveAt, editWeights, settle, nudge, paint, line, revert,
      analyze, diffSummary, rowMapping, levelSteps, diffRuns, applyRuns,
    },
    wb: {
      UNIT: WB_UNIT, MAX: WB_MAX, WORD: WB_WORD, LEVELS: WB_LEVELS, LOW_ROWS: WB_LOW, GAMMA: WB_GAMMA,
      levelRow: wbLevelRow, colourGains, lgTable, lgSource, ref: wbRef, create: wbNew, copy: wbCopy, check: wbCheck,
      isZero: wbZero, isStandard: wbStandard, isLG: wbIsLG, pointWords: wbPointWords, raw: wbRaw, compose: wbCompose, under: wbUnder, influence: wbInfluence,
      addPoint: wbAddPoint, movePoint: wbMovePoint, removePoint: wbRemovePoint, placePoints: wbPlacePoints, room: wbRoom,
      FINE: WB_FINE, fineRow: wbFineRow, fineValue: wbFineValue, fineWeights: wbFineWeights, setFine: wbFineSet, clearFine: wbFineClear, fineInfluence: wbFineInfluence,
      GRIDS: WB_GRIDS, grid: wbGrid, gridRow: wbGridRow, setFineKept: wbFineSetKept, finePush: wbFinePush, gridRepairs: wbGridRepairs,
    },
    History,
    ref: { N: REF_N, BAYER: REF_BAYER, LB: REF_LB, GAMMAS: REF_GAMMAS, DECODES: REF_DECODES, level: refLevel, light: refLight, shown: refShown, mix: refMix, paint: refPaint, paintRects: refPaintRects, PLUGE, pluge: refPluge, bars: refBars },
    itpg: {
      LIMITS: ITPG, COMMANDS: PTN, TYPES: PTN_TYPES, map: itpgMap, codeForRow, codeLabel: itpgCodeLabel,
      window: itpgWindow, gradation: itpgGradation, show: itpgShow, off: itpgOff, check: itpgCheck, checkPattern: itpgCheckPattern,
      windowRect, fullField, patch, ladder, rampBodies, ramp,
    },
  };
})(globalThis);
