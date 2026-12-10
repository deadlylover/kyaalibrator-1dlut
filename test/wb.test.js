// node --test test/
// The white balance layer. LG's rules were measured on one C4 (Filmmaker, SDR, Contrast 85 / Black Level 50). With
// LG_WB_RUNS set to a folder of slider runs (each with log.jsonl and one .cube per state; not part of this repo) every
// table the TV made is rebuilt; with LG_WB_PY set to the folder holding lgwb.py, random settings are compared with it.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const L = require('./load.js');
const W = L.wb, E = L.edit, N = 1024, U = W.UNIT;
const at = (w, c, r) => w[c * N + r];
const pointAt = (wb, level) => wb.points.find(p => p.level === level);
const words = (base, wb, o) => W.compose(base, wb, o).words;
const unity = () => E.unityWords();
const falls = w => { let n = 0; for (let c = 0; c < 3; c++) for (let r = 1; r < N; r++) if (at(w, c, r) < at(w, c, r - 1)) n++; return n; };

// LG's menu through the layer: whole clicks over the table the TV makes with white balance at zero.
function menu({ gamma = 'high2', temperature = -50, high = [0, 0, 0], low = [0, 0, 0], points = {}, luminance = null }) {
  const base = W.lgTable(gamma, temperature), wb = W.create(base);
  wb.ref = { gamma, n: W.colourGains(temperature) };
  wb.high = high.map(x => x * U); wb.low = low.map(x => x * U);
  wb.points.forEach((p, i) => { p.v = [...['R', 'G', 'B'].map(c => (points[c] ? points[c][i] : 0) * U), (luminance ? luminance[i] : 0) * U]; });
  return Uint16Array.from(W.raw(base, wb), v => Math.min(Math.max(v, 0), 32767));
}

test('LG points sit at round(942 · level)', () => {
  assert.deepStrictEqual(W.LEVELS.length, 22);
  assert.deepStrictEqual([2.5, 5, 7.5, 10, 50, 100].map(W.levelRow), [24, 47, 71, 94, 471, 942]);
});

test('LG click sizes: a raise rounds, a cut drops the fraction, steps shrink past 30', () => {
  const w = n => W.pointWords(n * U);
  assert.deepStrictEqual([1, -1, 17, -17, 30, -30, 31, 50, -50, 51, 100].map(w), [37, -37, 635, -634, 1120, -1120, 1144, 1600, -1600, 1632, 3200]);
  assert.strictEqual(W.pointWords(W.WORD.point), 1);
  assert.strictEqual(W.pointWords(50 * U, 'smooth'), 50 * 112 / 3);   // our own shape keeps even steps
});

test('LG table: gains by Colour Temperature, and it is recognised', () => {
  assert.deepStrictEqual(W.colourGains(-50), [192, 180, 154]);
  for (const [gamma, k] of [['high2', -50], ['medium', 0], ['low', 37], ['high1', -12]]) {
    const ref = W.ref(W.lgTable(gamma, k));
    assert.deepStrictEqual(ref, { gamma, n: W.colourGains(k) });
  }
  assert.strictEqual(W.ref(E.paint(W.lgTable(), { lo: 100, hi: 300, value: r => r * 20 }).words).gamma, 'high2');   // edited rows are fine
  // High1 and BT.1886 differ only in rows 1–12, so with those edited either answer gives the same table.
  assert.ok(['high1', 'high2'].includes(W.ref(E.paint(W.lgTable(), { lo: 0, hi: 200, value: r => r * 20 }).words).gamma));
  const other = E.wordsFromRows(Array.from({ length: N }, (_, i) => Array(3).fill((i / 1023) ** 1.3)));
  assert.deepStrictEqual(W.ref(other), { gamma: null, n: [192, 192, 192] });
  assert.throws(() => W.colourGains(51));
});

test('zero settings and bypass are the base; every slider comes back to the same words', () => {
  const tv = W.lgTable(), cal = E.nudge(unity(), { lo: 20, hi: 60, amount: 333, feather: 12 }).words;
  for (const base of [tv, cal, unity()]) for (const shape of ['lg', 'smooth']) {
    const zero = W.create(base, shape);
    assert.ok(E.wordsEqual(words(base, zero), base));
    const wb = W.copy(zero);
    const steps = [[wb.high, 0], [wb.high, 2], [wb.low, 1], [wb.points[3].v, 1], [wb.points[0].v, 3], [wb.points[21].v, 2]];
    for (const [a, i] of steps) for (let k = 0; k < 13; k++) a[i] += k % 2 ? 112 : 30;
    const there = words(base, wb);
    assert.ok(!E.wordsEqual(there, base));
    assert.ok(E.wordsEqual(words(base, { ...wb, on: false }), base));
    assert.ok(E.wordsEqual(words(base, wb), there));
    for (const [a, i] of steps) for (let k = 12; k >= 0; k--) a[i] -= k % 2 ? 112 : 30;
    assert.ok(W.isZero(wb) && E.wordsEqual(words(base, wb), base), shape);
  }
});

test('22-point, LG shape: straight to the neighbouring points, channel gain applied, flat past the last', () => {
  const base = W.lgTable(), wb = W.create(base);
  pointAt(wb, 50).v = [0, 10 * U, 0, 0];
  const w = words(base, wb), d = (c, r) => at(w, c, r) - at(base, c, r);
  assert.strictEqual(d(1, 471), Math.round(373 * 180 / 192));
  assert.deepStrictEqual([d(0, 471), d(1, 424), d(1, 518)], [0, 0, 0]);   // 45 % and 55 % are rows 424 and 518
  assert.ok(d(1, 425) > 0 && d(1, 517) > 0);
  pointAt(wb, 50).v = [0, 0, 0, 0]; pointAt(wb, 100).v = [0, 0, -5 * U, 0];
  const top = words(base, wb);
  for (const r of [942, 1000, 1023]) assert.strictEqual(at(top, 2, r) - at(base, 2, r), -Math.round(186 * 154 / 192));
});

test('one word of a point moves its row by one word', () => {
  const base = unity();
  for (const shape of ['lg', 'smooth']) {
    const wb = W.create(base, shape);
    for (let k = 1; k <= 5; k++) { pointAt(wb, 5).v[0] += W.WORD.point; assert.strictEqual(at(words(base, wb), 0, 47) - at(base, 0, 47), k); }
    for (let k = 4; k >= -5; k--) { pointAt(wb, 5).v[0] -= W.WORD.point; assert.strictEqual(at(words(base, wb), 0, 47) - at(base, 0, 47), k); }
  }
});

test('smooth shape: through every point, never past one, no wider than LG\'s', () => {
  const base = unity(), wb = W.create(base, 'smooth');
  pointAt(wb, 40).v = [6 * U, 0, 0, 0]; pointAt(wb, 45).v = [9 * U, 0, 0, 0]; pointAt(wb, 50).v = [-3 * U, 0, 0, 0];
  const raw = W.raw(base, wb), d = r => raw[r] - base[r];
  assert.deepStrictEqual([330, 377, 424, 471, 518].map(d), [0, 224, 336, -112, 0]);
  for (let r = 330; r <= 518; r++) assert.ok(d(r) <= 336 && d(r) >= -112);
  for (let r = 331; r <= 424; r++) assert.ok(d(r) >= d(r - 1));
  assert.deepStrictEqual([d(329), d(519)], [0, 0]);
});

test('influence: 1 at the point, 0 at its neighbours; moved and added points follow', () => {
  const wb = W.create(unity());
  for (const shape of ['lg', 'smooth']) {
    wb.shape = shape;
    const w = W.influence(wb, 11);   // 50 %
    assert.deepStrictEqual([w[424], w[471], w[518]], [0, 1, 0]);
    assert.ok(w[450] > 0 && w[450] < 1 && w[500] > 0 && w[500] < 1);
    assert.strictEqual(W.influence(wb, 21)[1023], 1);
  }
  wb.points.splice(1, 0, { row: 35, level: null, v: [0, 0, 0, 0] });
  assert.ok(!W.isStandard(wb));
  assert.deepStrictEqual([W.influence(wb, 0)[35], W.influence(wb, 1)[35]], [0, 1]);
});

test('limits: clipping and the non-decreasing rule are reported; locked rows win', () => {
  const base = unity(), wb = W.create(base);
  wb.high = [50 * U, 0, 0];
  const a = W.compose(base, wb, { lastRow: 941 });
  assert.ok(a.clipped && a.clipped.channels[0] && !a.clipped.channels[1] && a.clipped.last === 941);
  wb.high = [0, 0, 0]; pointAt(wb, 5).v = [-50 * U, 0, 0, 0];
  const b = W.compose(base, wb);
  assert.ok(b.floored || b.moved);
  assert.strictEqual(falls(b.words), 0);
  const locks = new Uint8Array(N), wb2 = W.create(base);
  locks[471] = 1; pointAt(wb2, 50).v = [0, 0, 0, 10 * U];
  const c = W.compose(base, wb2, { locks });
  assert.strictEqual(at(c.words, 1, 471), at(base, 1, 471));
  assert.ok(falls(c.words) === 0 && at(c.words, 1, 480) > at(base, 1, 480));
});

test('which settings LG\'s menu could copy', () => {
  const wb = W.create(W.lgTable());
  wb.high[1] = -3 * U; pointAt(wb, 20).v[2] = 7 * U;
  assert.ok(W.isLG(wb));
  pointAt(wb, 20).v[2] += 112; assert.ok(!W.isLG(wb));
  assert.ok(!W.isLG(W.create(W.lgTable(), 'smooth')) && !W.isLG(W.create(unity())) === (W.ref(unity()).gamma === null));
  const moved = W.create(W.lgTable()); moved.points[4].row++; assert.ok(!W.isLG(moved));
});

test('points: add on the curve, move between the neighbours, remove, put back', () => {
  const base = unity();
  for (const shape of ['lg', 'smooth']) {
    const wb = W.create(base, shape);
    pointAt(wb, 5).v = [5 * U, 0, -2 * U, 0]; pointAt(wb, 7.5).v = [9 * U, 0, 0, U];
    const more = W.addPoint(wb, 60);
    assert.deepStrictEqual([more.points.length, more.points[2].row, more.points[2].level], [23, 60, null]);
    const a = words(base, wb), b = words(base, more);
    assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= (shape === 'lg' ? 2 : 40)), shape);
    assert.ok(E.wordsEqual(words(base, W.removePoint(more, 2)), a));
    assert.strictEqual(wb.points.length, 22);   // the original is untouched
  }
  const wb = W.create(base);
  assert.strictEqual(W.addPoint(wb, 47), null);
  assert.strictEqual(W.addPoint(wb, 0), null);
  assert.deepStrictEqual(W.room(wb, 1), [25, 70]);
  assert.deepStrictEqual([W.movePoint(wb, 1, 5).points[1], W.movePoint(wb, 1, 500).points[1].row, W.movePoint(wb, 1, 47).points[1].level], [{ row: 25, level: null, v: [0, 0, 0, 0] }, 70, 5]);
  pointAt(wb, 50).v = [1, 2, 3, 4];
  const other = W.placePoints(W.addPoint(wb, 60), l => Math.round(l * 10.23));   // another input signal
  assert.deepStrictEqual([other.points.length, pointAt(other, 50)], [22, { row: 512, level: 50, v: [1, 2, 3, 4] }]);
  assert.ok(!W.isStandard(other) && W.isStandard(W.placePoints(other)));
  assert.strictEqual(W.placePoints(wb, () => 9), null);
  W.check(other);
});

test('a value set through the layer lands within a word', () => {
  const base = W.lgTable(), wb = W.create(base);
  wb.high = [-20 * U, 4 * U, 0]; wb.low = [0, 3 * U, 0]; pointAt(wb, 50).v = [0, 7 * U, 0, -3 * U];
  const under = W.under(base, wb), now = words(base, wb);
  for (const r of [60, 300, 471, 700]) for (let c = 0; c < 3; c++) {
    const want = at(now, c, r) + 11, b2 = base.slice();
    b2[c * N + r] = Math.round(under(r, c, want));
    assert.ok(Math.abs(W.raw(b2, wb)[c * N + r] - want) <= 1, `${c} ${r}`);
  }
  assert.strictEqual(W.under(base, { ...wb, on: false })(5, 0, 77), 77);
});

test('LG\'s own tables are named; anything else is not', () => {
  assert.deepStrictEqual(W.lgSource(W.lgTable('high2', -50)), { gamma: 'high2', temperatures: [-50] });
  for (let k = -50; k <= 50; k += 7) assert.ok(W.lgSource(W.lgTable('medium', k)).temperatures.includes(k));
  assert.strictEqual(W.lgSource(E.nudge(W.lgTable(), { lo: 40, amount: 1 }).words), null);
  assert.strictEqual(W.lgSource(unity()), null);
});

test('bypass also leaves locked rows alone', () => {
  const base = unity(), wb = W.create(base), locks = new Uint8Array(N);
  pointAt(wb, 50).v = [0, 0, 0, 2 * U];
  const on = words(base, wb);
  locks[471] = 1;
  const off = W.compose(base, { ...wb, on: false }, { locks, hold: on }).words;
  assert.strictEqual(at(off, 0, 471), at(on, 0, 471));
  assert.ok(falls(off) === 0 && at(off, 0, 440) === at(base, 0, 440));
  assert.ok(E.wordsEqual(W.compose(base, wb, { locks, hold: off }).words, on));
});

test('history keeps the layer through amend, save and load; older sessions have none', () => {
  const h = new L.History(), base = W.lgTable(), wb = W.create(base);
  h.add(base, { kind: 'load' });
  pointAt(wb, 50).v[1] = 336; h.add(words(base, wb), { label: 'wb', layer: { base, wb } });
  wb.high[0] = -2240; h.amend(words(base, wb), 'wb 2', { base, wb });
  const base2 = E.nudge(base, { lo: 30, amount: 9 }).words;
  h.add(words(base2, wb), { label: 'row edit under it', layer: { base: base2, wb } });
  h.add(base2, { label: 'bypass', layer: { base: base2, wb: { ...wb, on: false } } });
  h.add(words(base2, wb), { label: 'applied' });
  wb.high[0] = 0;   // the history holds its own copy
  const json = JSON.parse(JSON.stringify(h.serialize())), back = L.History.deserialize(json);
  for (const [id, n] of h.nodes) {
    assert.ok(E.wordsEqual(back.words(id), n.words));
    if (!n.layer) { assert.strictEqual(back.get(id).layer, null); continue; }
    assert.deepStrictEqual(back.get(id).layer.wb, n.layer.wb);
    assert.ok(E.wordsEqual(back.get(id).layer.base, n.layer.base));
    assert.ok(E.wordsEqual(words(n.layer.base, back.get(id).layer.wb), n.words));
  }
  assert.strictEqual(json.version, 1);
  const old = JSON.parse(JSON.stringify(json)); old.nodes.forEach(n => { delete n.wb; delete n.base; });
  assert.ok([...L.History.deserialize(old).nodes.values()].every(n => n.layer === null));
  const bad = JSON.parse(JSON.stringify(json)); bad.nodes[1].wb.points[0].row = -4;   // unusable settings: the table stays
  assert.ok(L.History.deserialize(bad).get(2).layer === null && E.wordsEqual(L.History.deserialize(bad).words(2), h.words(2)));
});

const runs = process.env.LG_WB_RUNS, py = process.env.LG_WB_PY;
test('every table in the slider runs is rebuilt word for word', { skip: !runs && 'LG_WB_RUNS not set' }, () => {
  const misses = [];
  let states = 0;
  for (const dir of fs.readdirSync(runs).map(d => path.join(runs, d)).filter(d => /filmmaker-(b|c|f|h|ct)$/.test(d))) {
    for (const s of fs.readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x)).filter(x => x.event === 'state')) {
      const k = s.sliders, p = s.picture || {}, names = ['Red', 'Green', 'Blue'], points = {};
      names.forEach((n, i) => { if (k[`whiteBalance${n}`]) points['RGB'[i]] = k[`whiteBalance${n}`].map(Number); });
      const got = menu({
        gamma: p.gamma || 'high2', temperature: Number(p.colorTemperature ?? -50), points, luminance: k.adjustingLuminance ? k.adjustingLuminance.map(Number) : null,
        high: names.map(n => Number(k[`whiteBalance${n}Gain`] || 0)), low: names.map(n => Number(k[`whiteBalance${n}Offset`] || 0)),
      });
      const want = E.wordsFromRows(L.parseCube1D(fs.readFileSync(path.join(dir, `${s.name}.cube`), 'utf8')));
      states++;
      if (!E.wordsEqual(got, want)) misses.push(s.name);
    }
  }
  // Red High past full scale: the TV bends the top instead of clipping.
  assert.deepStrictEqual([states, misses.sort()], [198, ['high-r+20', 'n3-high-r+5', 'n3-high-r+50']]);
});

test('LG shape equals the reference model on random settings', { skip: !py && 'LG_WB_PY not set' }, () => {
  let seed = 7;
  const rnd = (a, b) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return a + Math.floor(seed / 0x80000000 * (b - a + 1)); };
  const cases = Array.from({ length: 60 }, () => ({
    gamma: ['low', 'medium', 'high1', 'high2'][rnd(0, 3)], temperature: rnd(-50, 50),
    high: [rnd(-50, 50), rnd(-50, 50), rnd(-50, 50)], low: [rnd(-50, 50), rnd(-50, 50), rnd(-50, 50)],
    points: Object.fromEntries(['R', 'G', 'B'].map(c => [c, W.LEVELS.map(() => rnd(-50, 50))])), luminance: W.LEVELS.map(() => rnd(-50, 50)),
  }));
  const code = 'import json,sys; sys.path.insert(0, sys.argv[1]); sys.dont_write_bytecode = True; import lgwb\nprint(json.dumps([lgwb.apply_menu(**c) for c in json.load(sys.stdin)]))';
  const want = JSON.parse(execFileSync('python3', ['-c', code, py], { input: JSON.stringify(cases), maxBuffer: 1 << 26 }));
  cases.forEach((c, i) => assert.deepStrictEqual(Array.from(menu(c)), want[i].flat(), JSON.stringify(c)));
});
