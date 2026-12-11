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

test('220-point: one point per 8-bit video level, on the row that level reads', () => {
  const m = E.rowMapping(E.MAPPINGS.video), levels = Array.from({ length: 220 }, (_, i) => 16 + i);
  assert.deepStrictEqual(W.FINE, [16, 235]);
  assert.deepStrictEqual([16, 17, 18, 19, 20, 235].map(W.fineRow), [0, 4, 9, 13, 17, 941]);
  assert.ok(levels.every(l => W.fineRow(l) === m.rowOfCode(4 * l) && W.fineRow(l) === (4399 * (4 * l - 64) + 2048) >> 12));
  assert.ok(levels.slice(1).every(l => [4, 5].includes(W.fineRow(l) - W.fineRow(l - 1))));
  assert.deepStrictEqual(m.levelsForRow(W.fineRow(100)), [100]);
});

test('220-point: a level moves alone, in a smooth S to the next ones, both shapes; white stays flat above its row', () => {
  const ease = t => t * t * (3 - 2 * t);   // the monotone cubic between a peak and two zeros: flat at all three
  for (const shape of ['lg', 'smooth']) {
    const base = unity(), zero = W.create(base, shape);
    for (const l of [17, 60, 128, 234]) {
      const w = words(base, W.setFine(zero, { lo: l, k: 1, value: 2 * U })), d = r => at(w, 1, r) - at(base, 1, r);
      const [a, p, b] = [l - 1, l, l + 1].map(W.fineRow);
      assert.deepStrictEqual([d(a), d(p), d(b)], [0, 75, 0]);   // 2 · 112/3 = 74.67
      for (let r = 0; r < N; r++) {
        const want = r <= a || r >= b ? 0 : r <= p ? 224 / 3 * ease((r - a) / (p - a)) : 224 / 3 * ease((b - r) / (b - p));
        assert.ok(Math.abs(d(r) - want) <= 0.5 + 1e-9, `level ${l} row ${r}`);
        assert.ok(at(w, 0, r) === at(base, 0, r) && at(w, 2, r) === at(base, 2, r));
      }
      assert.strictEqual(falls(w), 0);
    }
    const white = words(base, W.setFine(zero, { lo: 235, k: 3, value: -3 * U }));
    for (const c of [0, 1, 2]) for (const r of [941, 942, 1000, 1023]) assert.strictEqual(at(white, c, r) - at(base, c, r), -112);
  }
  // On LG's own table a click is worth less in the colours it holds back, as in the 22-point menu.
  const lg = W.lgTable('high2', -50), blue = words(lg, W.setFine(W.create(lg), { lo: 150, k: 3, value: 3 * U }));
  assert.deepStrictEqual([0, 1, 2].map(c => at(blue, c, W.fineRow(150)) - at(lg, c, W.fineRow(150))), [112, 105, 90]);
});

test('220-point: adds to the other two, and is gone without a trace at zero', () => {
  const base = W.lgTable('high2', -50), wb = W.create(base);
  wb.high[0] = -2 * U; wb.low[2] = 3 * U; pointAt(wb, 50).v = [0, U, 0, 2 * U];
  const before = words(base, wb), one = W.setFine(wb, { lo: 100, k: 1, value: U });
  assert.ok(W.isLG(wb) && !W.isLG(one) && !W.isZero(W.setFine(W.create(base), { lo: 100, k: 1, value: 1 })));
  assert.strictEqual(at(words(base, one), 1, W.fineRow(100)) - at(before, 1, W.fineRow(100)), 35);   // 37.33 · 180/192
  assert.ok(E.wordsEqual(words(base, W.setFine(one, { lo: 100, k: 1, value: 0 })), before));
  assert.ok(E.wordsEqual(words(base, W.clearFine(one)), before));
  assert.deepStrictEqual(wb.fine, []);   // the settings handed in are never changed
});

test('220-point: range and spread come back exactly, whatever the steps', () => {
  let wb = W.create(unity());
  wb = W.setFine(wb, { lo: 40, k: 0, value: 777 });
  wb = W.setFine(wb, { lo: 43, k: 0, value: -1234 });
  const start = JSON.stringify(wb);
  let seed = 7; const rnd = n => (seed = (seed * 48271) % 2147483647) % n;
  for (const sel of [{ lo: 41, hi: 45, at: 43 }, { lo: 42, at: 42, spread: 5 }, { lo: 38, hi: 41, at: 40, spread: 3 }, { lo: 17, spread: 4 }, { lo: 16, spread: 2, black: true }]) {
    const at0 = sel.at ?? sel.lo, v0 = W.fineValue(wb, at0)[0];
    let w = wb;
    for (let i = 0; i < 40; i++) w = W.setFine(w, { ...sel, k: 0, value: rnd(20001) - 10000 });
    assert.notStrictEqual(JSON.stringify(w), start);
    assert.strictEqual(JSON.stringify(W.setFine(w, { ...sel, k: 0, value: v0 })), start);
  }
  // Spread: half way down a raised cosine; the range itself moves as one.
  const s = W.setFine(W.create(unity()), { lo: 100, hi: 102, at: 101, k: 2, value: 1000, spread: 1 });
  assert.deepStrictEqual(s.fine.map(f => [f[0], f[3]]), [[99, 500], [100, 1000], [101, 1000], [102, 1000], [103, 500]]);
});

test('220-point: black only moves when asked, and no level passes the end of its range', () => {
  const zero = W.create(unity());
  assert.strictEqual(W.setFine(zero, { lo: 16, k: 3, value: U }), null);
  assert.deepStrictEqual(W.setFine(zero, { lo: 16, hi: 18, at: 17, k: 3, value: U, spread: 4 }).fine.map(f => f[0]), [17, 18, 19, 20, 21, 22]);
  const w = words(unity(), W.setFine(zero, { lo: 17, k: 3, value: 3 * U, spread: 6 }));
  assert.strictEqual(at(w, 0, 0), 0);
  assert.strictEqual(at(words(unity(), W.setFine(zero, { lo: 16, k: 3, value: U, black: true })), 0, 0), 37);
  const near = W.setFine(zero, { lo: 90, k: 0, value: W.MAX });
  assert.strictEqual(W.setFine(near, { lo: 91, k: 0, value: U, spread: 2 }), null);
  assert.ok(W.setFine(near, { lo: 91, k: 0, value: U }));
});

test('220-point: influence matches what a change does; the non-decreasing rule is reported', () => {
  const base = unity(), zero = W.create(base), sel = { lo: 120, hi: 123, at: 121, spread: 4 };
  const inf = W.fineInfluence(sel), raw = W.raw(base, W.setFine(zero, { ...sel, k: 0, value: 30 * 100 }));
  for (let r = 0; r < N; r++) assert.ok(Math.abs(raw[r] - base[r] - 100 * inf[r]) < 0.6);
  // On a straight table a level can move about 2½ clicks on its own before the rows next to it have to follow (the S
  // is steeper in the middle than a straight line would be).
  const moved = c => W.compose(base, W.setFine(zero, { lo: 120, k: 0, value: c * U })).moved;
  assert.ok(!moved(2.4) && !moved(-2.4) && moved(3) && moved(-3));
  assert.strictEqual(falls(words(base, W.setFine(zero, { lo: 120, k: 0, value: 20 * U }))), 0);
});

test('220-point and 877-point: between two points the change never goes past either, and never turns back', () => {
  let seed = 11; const rnd = n => (seed = (seed * 48271) % 2147483647) % n;
  const base = unity();
  for (const [grid, g] of Object.entries(W.GRIDS)) {
    let wb = W.create(base);
    for (let i = 0; i < 30; i++) wb = W.setFine(wb, { grid, lo: g.first + 1 + rnd(g.last - g.first), k: rnd(4), value: rnd(4001) - 2000, spread: rnd(3) * 2 }) || wb;
    const raw = W.raw(base, wb);
    for (let c = 0; c < 3; c++) {
      const d = r => raw[c * N + r] - base[c * N + r];
      for (let i = 1; i < g.rows.length; i++) {
        const a = g.rows[i - 1], b = g.rows[i], lo = Math.min(d(a), d(b)), hi = Math.max(d(a), d(b));
        for (let r = a; r <= b; r++) {
          assert.ok(d(r) >= lo - 1 && d(r) <= hi + 1, `${grid} row ${r} goes past its points`);   // ±1: rounding
          if (r > a) assert.ok(Math.sign(d(r) - d(r - 1)) * Math.sign(d(b) - d(a)) >= 0 || Math.abs(d(r) - d(r - 1)) <= 1, `${grid} row ${r} turns back`);
        }
      }
    }
  }
});

test('877-point: one point per 10-bit video code, on the row it reads; the rows no code reads are filled in', () => {
  const m = E.rowMapping(E.MAPPINGS.video), g = W.GRIDS.codes;
  assert.deepStrictEqual([g.first, g.last, g.rows.length], [64, 940, 877]);
  assert.ok(g.rows.every((r, i) => r === m.rowOfCode(64 + i) && (!i || [1, 2].includes(r - g.rows[i - 1]))));
  assert.deepStrictEqual([W.gridRow('codes', 64), W.gridRow('codes', 940), W.gridRow('codes', 400)], [0, 941, m.rowOfCode(400)]);
  assert.ok(Array.from({ length: 220 }, (_, i) => 16 + i).every(l => W.gridRow('codes', 4 * l) === W.fineRow(l)));
  // Codes 300 and 301 a click up: the row between them (no code reads it) goes up with them, the rows around stay.
  const base = unity(), zero = W.create(base), a = W.gridRow('codes', 300), b = W.gridRow('codes', 301);
  assert.strictEqual(b - a, 2);
  const w = W.raw(base, W.setFine(zero, { grid: 'codes', lo: 300, hi: 301, k: 1, value: U })), d = r => at(w, 1, r) - at(base, 1, r);
  assert.deepStrictEqual([a - 1, a, a + 1, b, b + 1].map(d), [0, 37, 37, 37, 0]);   // raw: a full click is more than one
  // row's rise here, so the finished table also lifts code 302's row by the non-decreasing rule
  assert.ok(m.isUnread(a + 1));
});

test('877-point: adds to 220-point and the rest, comes back exactly, and keeps black locked', () => {
  const base = W.lgTable('high2', -50), wb = W.create(base);
  wb.high[2] = 3 * U; pointAt(wb, 30).v = [U, 0, 0, 0];
  const fine = W.setFine(wb, { lo: 100, k: 3, value: 2 * U, spread: 4 });
  const both = W.setFine(fine, { grid: 'codes', lo: 380, hi: 420, at: 400, k: 0, value: -2 * U, spread: 16 });
  const codesOnly = W.setFine(wb, { grid: 'codes', lo: 380, hi: 420, at: 400, k: 0, value: -2 * U, spread: 16 });
  const [r0, r1, r2, r3] = [wb, fine, codesOnly, both].map(x => W.raw(base, x));
  for (let i = 0; i < 3 * N; i++) assert.ok(Math.abs((r3[i] - r0[i]) - (r1[i] - r0[i]) - (r2[i] - r0[i])) <= 1, `word ${i}`);
  assert.ok(!W.isZero(codesOnly) && !W.isLG(codesOnly) && W.isLG(wb));
  assert.deepStrictEqual(both.fine, fine.fine);   // each grid keeps to its own points
  assert.ok(E.wordsEqual(words(base, W.setFine(both, { grid: 'codes', lo: 380, hi: 420, at: 400, k: 0, value: 0, spread: 16 })), words(base, fine)));
  assert.ok(E.wordsEqual(words(base, W.clearFine(both, null, null, 'codes')), words(base, fine)));
  assert.deepStrictEqual(W.clearFine(both).codes, both.codes);   // the default clears 220-point only
  // Black: code 64 stays put unless asked; a spread from 65 doesn't reach it.
  const zero = W.create(unity());
  assert.strictEqual(W.setFine(zero, { grid: 'codes', lo: 64, k: 3, value: U }), null);
  assert.deepStrictEqual(W.setFine(zero, { grid: 'codes', lo: 64, hi: 66, at: 65, k: 3, value: U, spread: 2 }).codes.map(f => f[0]), [65, 66, 67, 68]);
  assert.strictEqual(at(words(unity(), W.setFine(zero, { grid: 'codes', lo: 65, k: 3, value: U, spread: 8 })), 0, 0), 0);
  assert.strictEqual(at(words(unity(), W.setFine(zero, { grid: 'codes', lo: 64, k: 3, value: U, black: true })), 0, 0), 37);
});

test('the panel\'s move never shifts another point of its grid; it stops where the next one would have to move', () => {
  const base = unity(), zero = W.create(base);
  const others = (grid, wb, mine) => {   // points (not in `mine`) whose words differ from the base
    const g = W.grid(grid), w = words(base, wb);
    return g.rows.filter((r, i) => !mine.includes(g.first + i) && [0, 1, 2].some(c => at(w, c, r) !== at(base, c, r)));
  };
  for (const [grid, x, ask] of [['fine', 120, 10], ['fine', 120, -10], ['fine', 17, 10], ['fine', 235, -20], ['codes', 300, 5], ['codes', 301, -5], ['codes', 65, 3]]) {
    const sel = { grid, lo: x, k: 0, value: ask * U }, r = W.setFineKept(base, zero, sel);
    assert.ok(r && Math.abs(r.value) < Math.abs(ask * U) && Math.sign(r.value) === Math.sign(ask), `${grid} ${x} stops`);
    assert.deepStrictEqual(others(grid, r.wb, [x]), [], `${grid} ${x}: no other point moves`);
    assert.ok(others(grid, W.setFine(zero, { ...sel, value: r.value + Math.sign(ask) }), [x]).length > 0, `${grid} ${x}: one unit more would move one`);
  }
  // 220-point: the rows between levels may still be evened out; 877-point has only the rows no code reads.
  const lv = W.setFineKept(base, zero, { lo: 120, k: 0, value: 10 * U });
  assert.ok(W.compose(base, lv.wb).moved && W.compose(base, lv.wb).moved.first > W.fineRow(120));
  // Nothing in the way: exactly what was asked, and with a spread the neighbours move as asked.
  assert.deepStrictEqual(W.setFineKept(base, zero, { lo: 120, k: 0, value: U }), { wb: W.setFine(zero, { lo: 120, k: 0, value: U }), value: U });
  const wide = W.setFineKept(base, zero, { grid: 'codes', lo: 300, k: 1, value: 4 * U, spread: 32 });
  assert.strictEqual(wide.value, 4 * U);
  // Against a neighbour already at its limit: no move at all that way, but the other way is fine.
  const top = W.setFineKept(base, zero, { lo: 120, k: 2, value: 10 * U }).wb;
  assert.strictEqual(W.setFineKept(base, top, { lo: 120, k: 2, value: 11 * U }), null);
  assert.ok(W.setFineKept(base, top, { lo: 120, k: 2, value: 0 }));
  // A point that is already off its place (a locked row next to it, an edit from before) doesn't block other moves.
  const locks = new Uint8Array(N); locks[W.fineRow(121)] = 1;
  const held = W.compose(base, zero, { locks }).words.slice(); held[W.fineRow(121)] -= 40;
  assert.ok(W.setFineKept(base, zero, { lo: 60, k: 0, value: U }, { locks, hold: held }));
});

test('877-point settings: checked, and older ones without it load', () => {
  const ok = W.setFine(W.create(unity()), { grid: 'codes', lo: 130, hi: 133, k: 1, value: 5 });
  assert.deepStrictEqual(W.check(JSON.parse(JSON.stringify(ok))), ok);
  const old = W.copy(ok); delete old.codes;
  assert.deepStrictEqual(W.check(old).codes, []);
  for (const codes of [{}, null, [[63, 1, 0, 0, 0]], [[941, 1, 0, 0, 0]], [[200, 1, 0, 0]], [[200, 0.5, 0, 0, 0]], [[201, 1, 0, 0, 0], [200, 1, 0, 0, 0]]]) {
    assert.throws(() => W.check({ ...ok, codes }), /877-point/);
  }
  assert.throws(() => W.setFine(ok, { grid: 'nope', lo: 100, k: 0, value: 1 }), /no white balance grid/);
});

test('220-point settings: checked, and older ones without it load', () => {
  const ok = W.setFine(W.create(unity()), { lo: 30, hi: 33, k: 1, value: 5 });
  assert.deepStrictEqual(W.check(JSON.parse(JSON.stringify(ok))), ok);
  const old = W.copy(ok); delete old.fine;
  assert.deepStrictEqual(W.check(old).fine, []);
  for (const fine of [{}, null, [[15, 1, 0, 0, 0]], [[236, 1, 0, 0, 0]], [[20, 1, 0, 0]], [[20, 0.5, 0, 0, 0]], [[21, 1, 0, 0, 0], [20, 1, 0, 0, 0]], [[20, W.MAX + 1, 0, 0, 0]]]) {
    assert.throws(() => W.check({ ...ok, fine }), /220-point/);
  }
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

test('push: a blocked point takes the side it moves toward along, as little as it needs, and only that side', () => {
  const base = unity(), zero = W.create(base), g = W.grid('fine');
  const gw = (wb, c, x) => at(words(base, wb), c, W.fineRow(x));
  for (const [lv, ask] of [[39, -10], [120, -30], [120, 15], [200, 20]]) {
    const sel = { lo: lv, k: 3, value: ask * U }, kept = W.setFineKept(base, zero, sel), p = W.finePush(base, zero, sel);
    assert.ok(Math.abs(kept.value) < Math.abs(ask * U), `${lv}: plain stops`);
    assert.strictEqual(p.value, ask * U, `${lv}: push goes all the way`);
    assert.strictEqual(p.side, ask < 0 ? 'below' : 'above');
    assert.deepStrictEqual(p.wb, W.setFine(zero, { ...sel, [p.side]: p.pushed }));
    assert.strictEqual(falls(words(base, p.wb)), 0);
    // the other side and the points past the push don't move
    const far = ask < 0 ? [lv - p.pushed - 1, lv + 1] : [lv + p.pushed + 1, lv - 1];
    for (const x of far) if (x >= g.first && x <= g.last) for (let c = 0; c < 3; c++) assert.strictEqual(gw(p.wb, c, x), gw(zero, c, x), `${lv}: ${x} stays`);
  }
  // Nothing in the way: no push, same as setFineKept.
  const small = W.finePush(base, zero, { lo: 120, k: 0, value: U });
  assert.deepStrictEqual([small.pushed, small.wb], [0, W.setFineKept(base, zero, { lo: 120, k: 0, value: U }).wb]);
  // Black stays locked: near black the push stops on level 17 and goes only as far as that allows.
  const deep = W.finePush(base, zero, { lo: 24, k: 3, value: -40 * U });
  assert.ok(deep.value > -40 * U && deep.pushed === 24 - 17 && !deep.wb.fine.some(f => f[0] === 16));
  // Up and back from the same start comes back exactly: a push is worked out from where the run began.
  assert.strictEqual(W.finePush(base, zero, { lo: 120, k: 3, value: 0 }).wb.fine.length, 0);
});
