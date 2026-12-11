// node --test test/
// LG's internal test pattern generator (LGLUT.itpg): bodies as bscpylgtv sends them, our checks, the pattern helpers.
const test = require('node:test'), assert = require('node:assert');
const L = require('./load.js');
const T = L.itpg;
const json = bodies => bodies.map(b => JSON.stringify(b));

test('a 10 % window at a code on black, as bscpylgtv\'s script sends it', () => {
  const p = T.patch({ code: 502, background: 64, area: 0.1 });
  assert.deepStrictEqual(json(p.bodies), [
    '{"command":"PTN_SINGLE_WINBOX_ATTR","fillR":502,"fillG":502,"fillB":502,"winId":1,"width":1214,"height":683,"startX":1313,"startY":738,"programID":1}',
    '{"command":"PTN_SINGLE_WINBOX_ATTR","fillR":64,"fillG":64,"fillB":64,"winId":0,"width":3840,"height":2160,"startX":0,"startY":0,"programID":1}',
    '{"command":"PTN_CTRL","enable":"true","numOfBox":2,"ptnType":0,"programID":1}',
  ]);
});

test('window sizes by area match the script\'s maths', () => {
  assert.deepStrictEqual(T.windowRect(0.01), { w: 384, h: 216, x: 1728, y: 972 });
  assert.deepStrictEqual(T.windowRect(0.05), { w: 859, h: 483, x: 1490, y: 838 });
  assert.deepStrictEqual(T.windowRect(0.18), { w: 1628, h: 916, x: 1106, y: 622 });
  assert.deepStrictEqual(T.windowRect(1), { w: 3840, h: 2160, x: 0, y: 0 });
  assert.throws(() => T.windowRect(0)); assert.throws(() => T.windowRect(1.5));
});

test('full field at a code', () => {
  const p = T.fullField(72);
  assert.deepStrictEqual(json(p.bodies), [
    '{"command":"PTN_SINGLE_WINBOX_ATTR","fillR":72,"fillG":72,"fillB":72,"winId":0,"width":3840,"height":2160,"startX":0,"startY":0,"programID":1}',
    '{"command":"PTN_CTRL","enable":"true","numOfBox":1,"ptnType":0,"programID":1}',
  ]);
  assert.deepStrictEqual([p.codes, p.pick], [[72], 0]);
});

test('near-black step ramp 64… one code per step, 150 px steps', () => {
  const p = T.rampBodies({ start: 64, step: 1, stride: 150 });
  assert.deepStrictEqual(json(p.bodies), [
    '{"command":"PTN_SINGLE_GRADATION_ATTR","barId":0,"strideSize":150,"startR":64,"startG":64,"startB":64,"stepR":1,"stepG":1,"stepB":1,"programID":1}',
    '{"command":"PTN_CTRL","enable":"true","numOfBox":1,"ptnType":1,"programID":1}',
  ]);
  assert.strictEqual(p.codes.length, 26);   // 25.6 steps: the last one fills the rest
  assert.deepStrictEqual([p.codes[0], p.codes[25]], [64, 89]);
});

test('nine patches side by side on black, codes 66…82 step 2', () => {
  const p = T.ladder({ code: 74, step: 2 });
  const expect = ['{"command":"PTN_SINGLE_WINBOX_ATTR","fillR":64,"fillG":64,"fillB":64,"winId":0,"width":3840,"height":2160,"startX":0,"startY":0,"programID":1}'];
  for (let k = 1; k <= 9; k++) {
    const c = 64 + 2 * k;
    expect.push(`{"command":"PTN_SINGLE_WINBOX_ATTR","fillR":${c},"fillG":${c},"fillB":${c},"winId":${k},"width":400,"height":400,"startX":${40 + 420 * (k - 1)},"startY":880,"programID":1}`);
  }
  expect.push('{"command":"PTN_CTRL","enable":"true","numOfBox":10,"ptnType":0,"programID":1}');
  assert.deepStrictEqual(json(p.bodies), expect);
  assert.deepStrictEqual([p.codes, p.pick], [[66, 68, 70, 72, 74, 76, 78, 80, 82], 4]);
});

test('off, and the bool fallback for older firmware', () => {
  assert.strictEqual(JSON.stringify(T.off()), '{"command":"PTN_CTRL","enable":"false","numOfBox":0,"ptnType":0,"programID":1}');
  assert.strictEqual(T.off({ bool: true }).enable, false);
  assert.strictEqual(T.show({ boxes: 2, bool: true }).enable, true);
  assert.strictEqual(T.fullField(64, { bool: true }).bodies[1].enable, true);
  assert.strictEqual(T.show({ boxes: 2, type: 'horizontal' }).ptnType, 2);
});

test('the ladder stays within black…white and marks the pick', () => {
  const lo = T.ladder({ code: 66, step: 4 });
  assert.deepStrictEqual([lo.codes[0], lo.pick, lo.codes[8]], [66, 0, 98]);
  const lo2 = T.ladder({ code: 72, step: 4 });
  assert.deepStrictEqual([lo2.codes[0], lo2.pick], [64, 2]);
  const hi = T.ladder({ code: 938, step: 4 });
  assert.deepStrictEqual([hi.codes[8], hi.pick, hi.codes[0]], [938, 8, 906]);
  const mid = T.ladder({ code: 500, step: 1, count: 5 });
  assert.deepStrictEqual([mid.codes, mid.pick], [[498, 499, 500, 501, 502], 2]);
  assert.strictEqual(mid.bodies.length, 7);   // background, 5 patches, PTN_CTRL
  assert.strictEqual(mid.bodies[1].startX, Math.floor((3840 - (5 * 400 + 4 * 20)) / 2));
  const tall = T.ladder({ code: 74, step: 2, pickExtra: 120 });
  assert.deepStrictEqual(tall.bodies.slice(1, -1).map(b => b.height), [400, 400, 400, 400, 520, 400, 400, 400, 400]);
  assert.deepStrictEqual([tall.bodies[5].startY, tall.bodies[4].startY], [820, 880]);   // half above, half below
  const bars = T.ladder({ code: 72, step: 4, height: 900, pickExtra: 400 });
  assert.deepStrictEqual(bars.bodies.slice(1, -1).map(b => [b.startY, b.height]).slice(1, 4), [[630, 900], [430, 1300], [630, 900]]);
  assert.strictEqual(T.ladder({ code: 72, height: 2000, pickExtra: 900 }).bodies[3].height, 2160);   // never past the panel
  assert.throws(() => T.ladder({ code: 74, count: 10 }), /count/);
  assert.throws(() => T.ladder({ code: 74, size: 500 }), /fit/);
});

test('the filled ladder covers the screen with full-height bars, the pick wider', () => {
  const f = T.ladder({ code: 72, step: 4, fill: true, pickWidth: 640 });
  const w = f.bodies.slice(1, -1);
  assert.deepStrictEqual([f.codes[0], f.pick, f.fill], [64, 2, true]);
  assert.deepStrictEqual(w.map(b => b.width), [400, 400, 640, 400, 400, 400, 400, 400, 400]);
  assert.ok(w.every(b => b.startY === 0 && b.height === 2160));
  w.forEach((b, i) => assert.strictEqual(b.startX, i ? w[i - 1].startX + w[i - 1].width : 0));   // no gaps
  assert.strictEqual(w[8].startX + w[8].width, 3840);
  const top = T.ladder({ code: 940, step: 4, fill: true, pickWidth: 700 });   // pick is the last bar: it reaches the edge
  const tw = top.bodies.slice(1, -1);
  assert.deepStrictEqual([top.pick, tw[8].startX + tw[8].width], [8, 3840]);
  assert.strictEqual(T.checkPattern(f.bodies).ok !== false, true);
  assert.throws(() => T.ladder({ code: 72, fill: true, pickWidth: 3500 }), /pickWidth/);
});

test('the ramp holds the pick and moves a page at a time', () => {
  const a = T.ramp({ code: 100, step: 4 });
  assert.deepStrictEqual([a.codes[0], a.bodies[0].strideSize, a.codes[a.pick]], [64, 153, 100]);
  assert.strictEqual(T.ramp({ code: 156, step: 4 }).codes[0], 64);
  assert.strictEqual(T.ramp({ code: 160, step: 4 }).codes[0], 160);   // pages share a step: it opens the next page
  const b = T.ramp({ code: 164, step: 4 });
  assert.deepStrictEqual([b.codes[0], b.pick], [160, 1]);
  const c = T.ramp({ code: 70, step: 1 });
  assert.deepStrictEqual([c.codes[0], c.pick], [64, 6]);
  assert.ok(T.ramp({ code: 1000, step: 4 }).codes.every(x => x <= 1023));
});

test('every helper makes a pattern that passes its own check', () => {
  for (const p of [T.fullField(64), T.fullField(940), T.patch({ code: 940 }), T.ladder({ code: 64 }), T.ladder({ code: 940, step: 1 }),
    T.ramp({ code: 64 }), T.ramp({ code: 940, step: 1 }), T.rampBodies({ start: 0, step: 1, stride: 3 })]) {
    const s = T.checkPattern(p.bodies);
    assert.ok(s.on);
  }
  const off = T.checkPattern([T.off()]);
  assert.deepStrictEqual([off.on, off.windows.length], [false, 0]);
  const s = T.checkPattern(T.ladder({ code: 74, step: 2 }).bodies);
  assert.deepStrictEqual([s.type, s.windows.length, s.windows[5].fillR], [0, 10, 74]);
});

test('bodies out of range are refused', () => {
  const win = { command: 'PTN_SINGLE_WINBOX_ATTR', fillR: 64, fillG: 64, fillB: 64, winId: 0, width: 3840, height: 2160, startX: 0, startY: 0, programID: 1 };
  assert.ok(T.check({ ...win }));
  for (const [bad, why] of [
    [{ fillR: 1024 }, /fillR/], [{ fillG: -1 }, /fillG/], [{ fillB: 64.5 }, /fillB/], [{ winId: 10 }, /winId/],
    [{ width: 99 }, /width/], [{ height: 55 }, /height/], [{ width: 200, startX: 3641 }, /startX/], [{ height: 100, startY: 2061 }, /startY/],
    [{ width: 3841 }, /width/], [{ programID: 2 }, /programID/], [{ data: 'x' }, /exactly/], [{ command: 'PTN_OTHER' }, /not an iTPG/],
  ]) assert.throws(() => T.check({ ...win, ...bad }), why);
  const bar = T.gradation({ start: 64, step: 1, stride: 150 });
  for (const [bad, why] of [[{ barId: 4 }, /barId/], [{ stepR: 513 }, /stepR/], [{ strideSize: 0 }, /strideSize/], [{ startB: 1024 }, /startB/]])
    assert.throws(() => T.check({ ...bar, ...bad }), why);
  const ctrl = T.show({ boxes: 1 });
  for (const [bad, why] of [[{ enable: 'yes' }, /enable/], [{ numOfBox: 11 }, /numOfBox/], [{ numOfBox: 0 }, /numOfBox/],
    [{ ptnType: 3 }, /ptnType/], [{ ptnType: 1, numOfBox: 5 }, /bars/], [{ enable: 'false', numOfBox: 2 }, /off/]])
    assert.throws(() => T.check({ ...ctrl, ...bad }), why);
  assert.throws(() => T.window({ fill: 2000 }), /fillR/);
  assert.throws(() => T.gradation({ start: 64, step: 600, stride: 10 }), /stepR/);
});

test('patterns that don\'t add up are refused', () => {
  const w = id => T.window({ id, fill: 64 });
  assert.throws(() => T.checkPattern([]), /list/);
  assert.throws(() => T.checkPattern([w(0)]), /ends with PTN_CTRL/);
  assert.throws(() => T.checkPattern([w(0), T.show({ boxes: 2 })]), /numOfBox 2/);
  assert.throws(() => T.checkPattern([w(0), w(0), T.show({ boxes: 2 })]), /twice/);
  assert.throws(() => T.checkPattern([w(1), T.show({ boxes: 1 })]), /numOfBox 1/);
  assert.throws(() => T.checkPattern([T.show({ boxes: 1 }), w(0), T.show({ boxes: 1 })]), /only one/);
  assert.throws(() => T.checkPattern([w(0), T.show({ boxes: 1, type: 'vertical' })]), /bars only/);
  assert.throws(() => T.checkPattern([w(0), T.off()]), /nothing to define/);
});

test('the code assumed to read a row: the video-range formula, nearest code for unread rows', () => {
  const m = L.edit.rowMapping(L.edit.MAPPINGS.video);
  for (let c = 64; c <= 940; c++) assert.deepStrictEqual(T.codeForRow(m.rowOfCode(c)), { code: c, row: m.rowOfCode(c), exact: true });
  assert.deepStrictEqual(T.codeForRow(0), { code: 64, row: 0, exact: true });
  assert.deepStrictEqual(T.codeForRow(941), { code: 940, row: 941, exact: true });
  assert.deepStrictEqual(T.codeForRow(1000), { code: 940, row: 941, exact: false });
  assert.ok(m.unread.length > 0);
  for (const r of m.unread) {
    const got = T.codeForRow(r);
    assert.strictEqual(got.exact, false);
    assert.strictEqual(Math.abs(got.row - r), 1);
    assert.ok(got.row === r - 1 || !m.codesForRow(r - 1).length, `row ${r}: lower neighbour first`);
  }
  assert.strictEqual(T.codeForRow(4).code, 68);   // 8-bit level 17
});

test('even bars keep their layout while the pick moves among them', () => {
  const a = T.ladder({ code: 80, step: 4, fill: true, pickWidth: 0 });
  const b = T.ladder({ code: 84, step: 4, fill: true, pickWidth: 0, first: a.codes[0] });
  assert.deepStrictEqual(b.codes, a.codes);
  assert.deepStrictEqual(b.bodies, a.bodies);   // nothing to send: the TV would tint a frame for no reason
  assert.strictEqual(b.pick, a.pick + 1);
  const wins = a.bodies.filter(x => x.winId > 0);
  assert.strictEqual(wins.reduce((s, x) => s + x.width, 0), T.LIMITS.PANEL_W);
  const marked = T.ladder({ code: 84, step: 4, fill: true, pickWidth: 640, first: a.codes[0] });
  assert.deepStrictEqual(marked.codes, a.codes);
  assert.strictEqual(marked.bodies[marked.pick + 1].width, 640);
  assert.throws(() => T.ladder({ code: 85, step: 4, fill: true, pickWidth: 0, first: a.codes[0] }), /not one of the bars/);
});
