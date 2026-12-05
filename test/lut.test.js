// node --test test/
const test = require('node:test'), assert = require('node:assert');
const L = require('./load.js');
const S = L.shadow;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (±${tol})`);
const identity = Array.from({ length: 1024 }, (_, i) => [i / 1023, i / 1023, i / 1023]);

// ---- encoder / upload ----

test('encode1DLUT packs channel-major LE uint16 / 32767', () => {
  const rows = Array.from({ length: 1024 }, (_, i) => [i / 1023, 0.5, 1 - i / 1023]);
  const b = Buffer.from(L.encode1DLUT(rows), 'base64');
  assert.strictEqual(b.length, 6144);
  const u = i => b.readUInt16LE(i * 2);
  assert.deepStrictEqual([u(0), u(1023), u(1024), u(2048), u(3071)], [0, 32767, 16384, 32767, 0]);
});

test('read → upload round-trips byte for byte', () => {
  const raw = Buffer.alloc(6144);
  for (let i = 0; i < 3072; i++) raw.writeUInt16LE((i * 7919) % 32768, i * 2);
  assert.strictEqual(L.encode1DLUT(L.decode1DLUT(raw.toString('base64'))), raw.toString('base64'));
});

test('upload bodies match the app', () => {
  const body = L.upload1DBody(identity);
  assert.deepStrictEqual([body.command, body.dataCount, body.dataOpt, body.dataType, body.profileNo, body.programID],
    ['1D_DPG_DATA', 3072, 1, 'unsigned integer16', 0, 1]);
  assert.deepStrictEqual(L.calStartBody('expert1'), { command: 'CAL_START', profileNo: 0, programID: 1, picMode: 'expert1' });
  assert.deepStrictEqual(L.calEndBody(), { command: 'CAL_END', profileNo: 0, programID: 1 });
});

test('placeholders and bad rows are refused', () => {
  for (const bad of [[], null, identity.slice(1), identity.map((r, i) => i === 5 ? [NaN, 0, 0] : r),
    identity.map((r, i) => i === 9 ? [1.2, 0, 0] : r)]) assert.throws(() => L.encode1DLUT(bad));
});

test('picture modes map to CAL_START names', () => {
  assert.strictEqual(L.calPictureMode('expert1'), 'expert1');
  assert.strictEqual(L.calPictureMode('hdrCinema'), 'hdr_cinema');
  assert.strictEqual(L.calPictureMode('hdrTechnicolorExpert'), 'hdr_technicolorExpert');
  assert.strictEqual(L.calPictureMode('vivid'), null);
  assert.strictEqual(L.calPictureMode('hdrCinemaBright'), null);
});

test('.cube round trip and 3D rejection', () => {
  L.parseCube1D(L.cube1DText(identity, 't')).forEach((r, i) => r.forEach((v, c) => near(v, identity[i][c], 1e-9)));
  assert.throws(() => L.parseCube1D('LUT_3D_SIZE 17\n0 0 0\n'));
});

// ---- row mapping and shadow solve ----

test('row mapping interpolates fractional rows', () => {
  near(L.rowOf(1023), 940, 1e-9);
  near(L.valueAtRow(identity, 10.5)[1], 10.5 / 1023, 1e-12);
  near(L.valueAtRow(identity, L.rowOf(100))[1], 100 * L.ROW_SCALE / 1023, 1e-12);
  assert.deepStrictEqual(L.valueAtRow(identity, 5000), identity[1023]);
});

test('isotonic pools violators; invert interpolates', () => {
  const fit = S.isotonic([{ u: 0, y: 1 }, { u: 1, y: 3 }, { u: 2, y: 2 }, { u: 3, y: 4 }]);
  assert.deepStrictEqual(fit.map(p => p.y), [1, 2.5, 4]);
  near(S.invert(fit, 3.25), 2.25, 1e-12);
  assert.strictEqual(S.invert(fit, 5), null);
});

test('straight table keeps the knee chroma and the rows above', () => {
  const original = identity.map(r => r.slice());
  original[150] = [0.16, 0.15, 0.14];
  for (let r = 151; r < 1024; r++) original[r] = original[r].map((v, c) => Math.max(v, original[150][c]));
  const straight = S.straightTable(original);
  straight[75].forEach((v, c) => near(v, original[150][c] * 0.5, 1e-15));
  assert.deepStrictEqual(straight.slice(150), original.slice(150));
});

// Simulated WOLED panel (same as the Swift test): nothing below a gate, then power 2.4 to white at value 940/1023.
const black = 0.0024, white = 59.28, gate = 0.012, topV = 940 / 1023;
const panel = (v, gain = 1) => black + gain * white * (Math.max(v - gate, 0) / (topV - gate)) ** 2.4;
const bt = L.targets.bt1886({ white, black });

test('solve hits BT.1886 and a second pass corrects drift', () => {
  const s = S.DEFAULTS;
  const original = Array.from({ length: 1024 }, (_, r) => {
    const rel = Math.max(bt(r / L.ROW_SCALE) - black, 0) / white;
    const v = Math.min(gate + (topV - gate) * rel ** (1 / 2.4), 1);
    return [0, 0, 0].map(() => r < 120 ? v * 0.7 : v);
  });
  const straight = S.straightTable(original, s);
  const points = S.characterizationCodes(s).map(code => {
    const u = L.rowOf(code);
    return { u, y: panel(L.valueAtRow(straight, u)[1]) };
  });
  const fit = S.isotonic([{ u: 0, y: black }, ...points]);
  const verify = table => S.verifyCodes(s).map(code => ({ code, y: panel(L.valueAtRow(table, L.rowOf(code))[1], 1.06) }));
  const worst = rows => Math.max(...rows.filter(r => r.code >= 24 && r.code <= 200).map(r => Math.abs(r.y / bt(r.code) - 1)));

  assert.ok(worst(verify(original)) > 0.3, 'crushed shadows start far off');
  const u1 = S.solve({ fit, black, settings: s, target: bt });
  const v1 = verify(S.table(u1, original, s.knee));
  near(worst(v1), 0.06, 0.03, 'pass 1 is off by the drift');
  const miss = S.missRatio({ verify: v1, black, settings: s, target: bt });
  const u2 = S.solve({ fit, black, settings: s, target: bt, scale: miss });
  const pass2 = S.table(u2, original, s.knee);
  assert.ok(worst(verify(pass2)) < 0.02, 'the correction divides the drift out');
  assert.deepStrictEqual(pass2.slice(s.top + 1), original.slice(s.top + 1), 'rows above top untouched');
  assert.deepStrictEqual(pass2[0], [0, 0, 0]);
  for (let r = 1; r < 1024; r++) for (let c = 0; c < 3; c++) assert.ok(pass2[r][c] >= pass2[r - 1][c], 'non-decreasing');
  near(u2[s.top], s.top, 1e-9, 'eases back onto the curve');
});

test('splice: preset rows, smoothstep carried blend, untouched past the blend', () => {
  const preset = { top: 3, blendRows: 4, rows: [[0, 0, 0], [0.0005, 0.0005, 0.0005], [0.001, 0.001, 0.001], [0.0015, 0.0015, 0.0015]] };
  const out = S.spliceShadowPreset(preset, identity);
  assert.deepStrictEqual(out[3], [0.0015, 0.0015, 0.0015]);
  assert.deepStrictEqual(out[8], identity[8]);
  const w = 0.25 * 0.25 * (3 - 2 * 0.25);
  near(out[4][1], (1 - w) * 0.0015 * 4 / 3 + w * 4 / 1023, 1e-12);
  assert.throws(() => S.spliceShadowPreset({ top: 5, rows: [[0, 0, 0]] }, identity));
});
