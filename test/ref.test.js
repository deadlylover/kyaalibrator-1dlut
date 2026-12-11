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
  assert.deepStrictEqual(R.mix(0), { c: 0, f: 0 });
  assert.deepStrictEqual(R.mix(1), { c: 255, f: 0 });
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
