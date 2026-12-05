// LUT decode helpers (no DOM, no network). Classic script: defines globalThis.LGLUT so it loads in the
// sandboxed (opaque-origin) app frame without a CORS module fetch; node tests read it the same way.
//   decode1DLUT   base64 GET_1D_DPG_DATA → rows [[r,g,b]…], channel-major LE uint16 / 32767
//   cube1DText    TITLE, LUT_1D_SIZE, %.10f rows
(function (root) {
  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function decode1DLUT(b64, expectedCount = 3072) {
    const bytes = base64ToBytes(b64);
    if (bytes.length !== expectedCount * 2) {
      throw new Error(`1D LUT is ${bytes.length} bytes, expected ${expectedCount * 2} (${expectedCount} values)`);
    }
    const view = new DataView(bytes.buffer);
    const n = expectedCount / 3;
    const rows = [];
    for (let i = 0; i < n; i++) {
      rows.push([0, 1, 2].map(c => view.getUint16((i + c * n) * 2, true) / 32767));
    }
    return rows;
  }

  function cube1DText(rows, title) {
    const lines = [`TITLE "${title}"`, `LUT_1D_SIZE ${rows.length}`];
    for (const r of rows) lines.push(r.map(v => v.toFixed(10)).join(' '));
    return lines.join('\n') + '\n';
  }

  root.LGLUT = { base64ToBytes, decode1DLUT, cube1DText };
})(globalThis);
