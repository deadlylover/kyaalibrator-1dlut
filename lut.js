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
//   ROW_SCALE / rowOf / codeOf / valueAtRow   LG 1D row = 940/1023 · code (code 1023 → row ≈ 940)
//   shadow.*           shadow solve (straight table, isotonic, invert, solve, missRatio) + preset splice
//   targets.*          bt1886, blendedShadowTarget (soft-2's BT.1886 → power blend)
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

  // ---- LG row mapping (hardware-confirmed on a C4, full-range RGB input) ----
  // The TV scales full → video range before the 1D: code c reads row c · 940/1023 (black row 0, no 64 offset).
  // Code 1023 lands on row ≈ 940; rows 941…1023 are headroom.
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

  // ---- Shadow presets (harness lg_shadow_presets JSON: absolute rows 0…top, optional blendRows, default 12) ----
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

  root.LGLUT = {
    LUT_SIZE, SDR_MODES, HDR_MODES, ROW_SCALE,
    base64ToBytes, bytesToBase64, decode1DLUT, encode1DLUT, validate1DRows,
    upload1DBody, calStartBody, calEndBody, calPictureMode, unity1DRows, parseCube1D, cube1DText,
    rowOf, codeOf, valueAtRow,
    shadow: {
      DEFAULTS: SHADOW_DEFAULTS, settings: shadowSettings, characterizationCodes, verifyCodes,
      valueAtU, table: shadowTable, straightTable, isotonic, invert, solve: solveShadows, missRatio,
      spliceShadowPreset, presetRows,
    },
    targets: { bt1886, blendedShadowTarget },
  };
})(globalThis);
