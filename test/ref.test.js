// node --test test/
const test = require('node:test'), assert = require('node:assert');
const L = require('./load.js');
const R = L.ref;

const avg = (img, x0, x1, decode = 'srgb') => {
  let s = 0, n = 0;
  for (let y = 0; y < R.N; y++) for (let x = x0; x < x0 + R.N && x < x1; x++) { s += R.shown(img.data[(y * img.width + x) * 4], decode); n++; }
  return s / n;
};
const canvas = (width, height = R.N) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });

test('levels: 64 is black, 940 white, below and above clip', () => {
  assert.strictEqual(R.light(64), 0); assert.strictEqual(R.light(0), 0);
  assert.strictEqual(R.light(940), 1); assert.strictEqual(R.light(1023), 1);
  assert.ok(Math.abs(R.light(502) - 0.5 ** 2.4) < 1e-12);
  assert.ok(Math.abs(R.light(502, { gamma: '2.2' }) - 0.5 ** 2.2) < 1e-12);
});

test('mix: the two codes around the light, the share in between', () => {
  for (const decode of R.DECODES) for (const L0 of [1e-7, 2.4e-6, 6.7e-5, 3.1e-4, 0.01, 0.19, 0.999]) {
    const { c, f } = R.mix(L0, decode);
    assert.ok(f >= 0 && f < 1, `${decode} ${L0} f ${f}`);
    const got = (1 - f) * R.shown(c, decode) + f * R.shown(c + 1, decode);
    assert.ok(Math.abs(got - L0) < 1e-12 * Math.max(1, 1 / L0), `${decode} ${L0}`);
  }
  assert.deepStrictEqual(R.mix(0), { c: 0, f: 0, hi: 1 });
  assert.deepStrictEqual(R.mix(1), { c: 255, f: 0, hi: 255 });
});

test('paint: each 64 × 64 tile averages to the light, near black included', () => {
  const codes = [64, 68, 72, 76, 80, 84, 88, 92, 96, 502, 940];
  for (const decode of R.DECODES) {
    const img = canvas(R.N * codes.length);
    R.paint(img, codes.map((code, i) => ({ x0: i * R.N, x1: (i + 1) * R.N, code })), { decode });
    codes.forEach((code, i) => {
      const want = R.light(code), got = avg(img, i * R.N, (i + 1) * R.N, decode);
      if (!want) return assert.strictEqual(got, 0);
      // Within half of 1/4096 of the screen's step at that light (the dither's resolution).
      const { c } = R.mix(want, decode), step = R.shown(c + 1, decode) - R.shown(c, decode);
      assert.ok(Math.abs(got - want) <= step / 8192 + 1e-15, `${decode} code ${code}: ${got} vs ${want}`);
    });
  }
});

test('bars: equal widths, the last takes the rest', () => {
  const b = R.bars([64, 68, 72, 76, 80, 84, 88, 92, 96], 1000);
  assert.strictEqual(b.length, 9); assert.strictEqual(b[0].x0, 0); assert.strictEqual(b[8].x1, 1000);
  for (let i = 1; i < 9; i++) assert.strictEqual(b[i].x0, b[i - 1].x1);
  assert.ok(b.slice(0, 8).every(r => r.x1 - r.x0 === 111));
});

test('bt1886 with a black: black at lb, white at 1, 2.4 power of (V + b)', () => {
  const o = { gamma: 'bt1886', lb: 5e-5 };
  assert.ok(Math.abs(R.light(64, o) - 5e-5) < 1e-15);
  assert.ok(Math.abs(R.light(940, o) - 1) < 1e-12);
  // 0.005 nit black at 100 nit: 8-bit 17 is about 0.009 nit, 24 about 0.083 nit.
  assert.ok(Math.abs(R.light(68, o) * 100 - 0.0090) < 0.0005, String(R.light(68, o) * 100));
  assert.ok(Math.abs(R.light(96, o) * 100 - 0.083) < 0.003, String(R.light(96, o) * 100));
  assert.ok(Math.abs(R.light(502, { gamma: 'bt1886', lb: 0 }) - 0.5 ** 2.4) < 1e-12);
});

test('floor: light below the floor code mixes black with it, and still averages right', () => {
  const codes = [68, 72, 80, 96, 120, 502];
  for (const floor of [2, 3, 5]) {
    const img = canvas(R.N * codes.length);
    R.paint(img, codes.map((code, i) => ({ x0: i * R.N, x1: (i + 1) * R.N, code })), { floor });
    codes.forEach((code, i) => {
      const want = R.light(code), seen = new Set();
      for (let y = 0; y < R.N; y++) for (let x = i * R.N; x < (i + 1) * R.N; x++) seen.add(img.data[(y * img.width + x) * 4]);
      for (const v of seen) assert.ok(v === 0 || v >= floor, `floor ${floor} code ${code} uses ${v}`);
      const got = avg(img, i * R.N, (i + 1) * R.N);
      const { c, hi } = R.mix(want, 'srgb', floor), step = R.shown(hi) - R.shown(c);
      assert.ok(Math.abs(got - want) <= step / 8192 + 1e-15, `floor ${floor} code ${code}: ${got} vs ${want}`);
    });
  }
  const img = canvas(R.N);
  R.paint(img, [{ x0: 0, x1: R.N, raw: 3 }]);
  assert.ok(img.data.every((v, i) => (i % 4 === 3 ? v === 255 : v === 3)));
});

test('PLUGE: BT.814-4 geometry at 1080p, codes, stripes', () => {
  const r = R.pluge(1920, 1080), at = (x, y) => { let c = null; for (const b of r) if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) c = b.code; return c; };
  assert.strictEqual(at(0, 0), 64); assert.strictEqual(at(1919, 1079), 64);
  assert.strictEqual(at(888, 468), 940); assert.strictEqual(at(1031, 611), 940); assert.strictEqual(at(887, 468), 64); assert.strictEqual(at(1032, 611), 64);
  assert.strictEqual(at(1320, 324), 80); assert.strictEqual(at(1607, 467), 80); assert.strictEqual(at(1320, 612), 48); assert.strictEqual(at(1607, 755), 48);
  assert.strictEqual(at(1320, 468), 64); assert.strictEqual(at(1608, 400), 64);
  // left column: 10-line stripes from line 345, +2 % then black then +2 % …, −2 % in the bottom half
  assert.strictEqual(at(312, 345), 80); assert.strictEqual(at(599, 354), 80); assert.strictEqual(at(400, 355), 64); assert.strictEqual(at(400, 365), 80);
  assert.strictEqual(at(311, 345), 64); assert.strictEqual(at(600, 345), 64);
  assert.strictEqual(at(400, 734 - 5), [48, 64][Math.floor((729 - 345) / 10) % 2]);
  assert.strictEqual(at(400, 735), 64);
  const top = new Set(), bottom = new Set();
  for (let y = 345; y <= 734; y++) (y - 345 < 195 ? top : bottom).add(at(400, y));
  assert.deepStrictEqual([...top].sort(), [64, 80]); assert.deepStrictEqual([...bottom].sort(), [48, 64]);
  // On a correct screen −2 % is black, +2 % is just above it.
  assert.strictEqual(R.light(48), R.light(64)); assert.ok(R.light(80) > R.light(64));
  const img = canvas(192, 108); R.paintRects(img, R.pluge(192, 108));
  assert.strictEqual(img.data[(54 * 192 + 96) * 4], 255);   // the square is white
});
