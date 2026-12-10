// node --test test/
const test = require('node:test'), assert = require('node:assert');
const L = require('./load.js');
const E = L.edit, N = 1024;
const at = (w, c, r) => w[c * N + r];
const unity = () => E.unityWords();
const changed = (a, b) => { const out = []; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) out.push(i); return out; };
const monotone = w => { for (let c = 0; c < 3; c++) for (let r = 1; r < N; r++) if (at(w, c, r) < at(w, c, r - 1)) return false; return true; };

// ---- words ----

test('words, rows and base64 agree with the upload encoder', () => {
  const rows = Array.from({ length: N }, (_, i) => [i / 1023, (i / 1023) ** 2.2, Math.min(1, i / 900)]);
  const w = E.wordsFromRows(rows);
  assert.strictEqual(E.wordsToBase64(w), L.encode1DLUT(rows));
  assert.ok(E.wordsEqual(E.wordsFromBase64(L.encode1DLUT(rows)), w));
  assert.strictEqual(L.encode1DLUT(E.rowsFromWords(w)), E.wordsToBase64(w));
  assert.throws(() => E.wordsFromBase64(Buffer.alloc(100).toString('base64')));
  const big = Buffer.alloc(6144); big.writeUInt16LE(40000, 10);
  assert.throws(() => E.wordsFromBase64(big.toString('base64')));
  assert.throws(() => E.wordsFromRows(rows.slice(1)));
});

test('identity words match unity1DRows', () => {
  assert.deepStrictEqual(Array.from(E.wordsFromRows(L.unity1DRows())), Array.from(unity()));
  assert.deepStrictEqual([E.identityWord(0), E.identityWord(1), E.identityWord(1023)], [0, 32, 32767]);
  assert.notStrictEqual(E.wordsHash(unity()), E.wordsHash(E.nudge(unity(), { lo: 5, amount: 1 }).words));
});

// ---- edits ----

test('a words nudge moves exactly the selected rows and channels', () => {
  const base = unity();
  const { words, moved, stuck } = E.nudge(base, { lo: 10, hi: 12, channels: [0, 1, 0], amount: 5 });
  assert.deepStrictEqual(changed(base, words), [N + 10, N + 11, N + 12]);
  assert.strictEqual(at(words, 1, 11), at(base, 1, 11) + 5);
  assert.deepStrictEqual([moved, stuck], [0, 0]);
  // From the same base, a total of 0 is the base: runs of nudges never drift.
  assert.ok(E.wordsEqual(E.nudge(base, { lo: 10, hi: 12, amount: 0 }).words, base));
});

test('feathered nudges fade with the raised cosine and mirror for ±', () => {
  const base = unity();
  const up = E.nudge(base, { lo: 100, hi: 100, feather: 3, amount: 20 }).words;
  const down = E.nudge(base, { lo: 100, hi: 100, feather: 3, amount: -20 }).words;
  const w = d => 0.5 * (1 + Math.cos(Math.PI * d / 4));
  for (let d = 0; d <= 3; d++) {
    assert.strictEqual(at(up, 0, 100 + d) - at(base, 0, 100 + d), Math.round(20 * w(d)));
    assert.strictEqual(at(up, 0, 100 - d) - at(base, 0, 100 - d), Math.round(20 * w(d)));
    assert.strictEqual(at(down, 2, 100 + d) - at(base, 2, 100 + d), -Math.round(20 * w(d)));
  }
  assert.strictEqual(at(up, 0, 104), at(base, 0, 104));
});

test('a percent nudge scales each row by its own value; a crushed row still lifts', () => {
  const base = E.paint(unity(), { lo: 0, hi: 20, value: () => 0 }).words;   // rows 0–20 crushed to black
  const { words } = E.nudge(base, { lo: 10, hi: 200, mode: 'percent', amount: 10, channels: [1, 0, 0] });
  assert.strictEqual(at(words, 0, 150), Math.round(at(base, 0, 150) * 1.1));
  assert.strictEqual(at(words, 0, 15), Math.round(E.CODE_WORDS * 0.1));
  assert.strictEqual(at(words, 0, 9), 0);
});

test('an old fall may not get deeper', () => {
  const base = unity();
  base[200] = 0;   // R row 200 dropped to 0: an old fall into 200
  const { words } = E.nudge(base, { lo: 150, hi: 199, mode: 'percent', amount: 10, channels: [1, 0, 0] });
  assert.strictEqual(at(words, 0, 200) - at(words, 0, 199), at(base, 0, 200) - at(base, 0, 199));
});

// Reference feathered point edit in doubles (global running max / min), for the code-centred nudge.
function refFeathered(curveWords, center, deltaWords, halfWidth) {
  const width = Math.max(halfWidth, 1), out = [];
  for (let c = 0; c < 3; c++) {
    const v = Array.from({ length: N }, (_, r) => at(curveWords, c, r) / 32767);
    const low = Math.max(Math.ceil(center - width), 0), high = Math.min(Math.floor(center + width), N - 1);
    for (let i = low; i <= high; i++) {
      const weight = 0.5 * (1 + Math.cos(Math.PI * (i - center) / (width + 1)));
      v[i] = Math.min(1, Math.max(0, v[i] + deltaWords[c] / 32767 * weight));
    }
    if (deltaWords[c] < 0) for (let i = N - 2; i >= 0; i--) v[i] = Math.min(v[i], v[i + 1]);
    else for (let i = 1; i < N; i++) v[i] = Math.max(v[i], v[i - 1]);
    out.push(v.map(x => Math.round(x * 32767)));
  }
  return out;
}

test('a code-centred nudge matches the reference feathered edit', () => {
  const base = unity();
  for (const [code, amount, W] of [[40, 300, 1], [40, -300, 1], [17, 900, 4], [233, -2000, 6], [3, 50, 2]]) {
    const center = code * 940 / 1023;
    const mine = E.nudge(base, { center, feather: W, amount }).words;
    const ref = refFeathered(base, center, [amount, amount, amount], W);
    for (let c = 0; c < 3; c++) for (let r = 0; r < N; r++) {
      assert.ok(Math.abs(at(mine, c, r) - ref[c][r]) <= 1, `code ${code} ${amount}: row ${r} ${at(mine, c, r)} vs ref ${ref[c][r]}`);
    }
  }
});

test('full range: one whole row per code, the nearest; no code or level is listed on two rows', () => {
  const m = E.rowMapping(E.MAPPINGS.full);
  assert.deepStrictEqual([16, 40, 1023].map(m.rowOfCode), [15, 37, 941]);   // 16 · 941/1023 = 14.72
  assert.deepStrictEqual([m.codesForRow(15), m.levelsForRow(15), m.levelsForRow(14)], [[16], [4], []]);
  for (const of of [m.codesForRow, m.levelsForRow]) { const all = Array.from({ length: N }, (_, r) => of(r)).flat(); assert.strictEqual(new Set(all).size, all.length); }
  assert.ok(m.approx && !E.rowMapping(E.MAPPINGS.video).approx && !E.rowMapping(E.MAPPINGS.direct).approx);
});

test('a nudge centred between two rows splits by distance', () => {
  const center = 40 * 941 / 1023;
  const { words } = E.nudge(unity(), { center, feather: 1, amount: 30 });
  assert.deepStrictEqual(changed(unity(), words).filter(i => i < N), [36, 37]);
  assert.ok(at(words, 0, 37) - at(unity(), 0, 37) > at(words, 0, 36) - at(unity(), 0, 36));
});

test('big edits stay monotone: raises push up, lowers pull down, old falls elsewhere stay', () => {
  const base = unity();
  base[700] = base[699] - 5;  // an old fall in R, far away
  const up = E.nudge(base, { lo: 30, hi: 40, amount: 200, channels: [1, 0, 0] });
  for (let r = 41; r <= 46; r++) assert.strictEqual(at(up.words, 0, r), at(up.words, 0, 40), `row ${r} pushed up`);
  assert.strictEqual(at(up.words, 0, 47), at(base, 0, 47));
  assert.strictEqual(up.moved, 6);
  assert.strictEqual(at(up.words, 0, 700), at(base, 0, 700));
  const down = E.nudge(base, { lo: 30, hi: 40, amount: -200, channels: [1, 0, 0] });
  assert.strictEqual(at(down.words, 0, 30), at(base, 0, 30) - 200);
  for (let r = 24; r <= 29; r++) assert.strictEqual(at(down.words, 0, r), at(down.words, 0, 30), `row ${r} pulled down`);
  assert.strictEqual(at(down.words, 0, 23), at(base, 0, 23));
  const clean = unity();
  assert.ok(monotone(E.nudge(clean, { lo: 0, hi: 1023, mode: 'percent', amount: -37, feather: 9 }).words));
  assert.ok(monotone(E.nudge(clean, { center: 500.3, feather: 12, amount: 4000 }).words));
});

test('locks win: an edit that would cross a locked row is capped', () => {
  const base = unity(), locks = new Uint8Array(N);
  locks[42] = 1;
  const { words, stuck } = E.nudge(base, { lo: 30, hi: 40, amount: 200, locks });
  assert.strictEqual(stuck, 0);
  assert.strictEqual(at(words, 1, 42), at(base, 1, 42));
  assert.ok(at(words, 1, 41) <= at(words, 1, 42) && at(words, 1, 40) <= at(words, 1, 41));
  assert.ok(monotone(words));
  locks[35] = 1;
  const kept = E.nudge(base, { lo: 30, hi: 40, amount: -50, locks }).words;
  assert.strictEqual(at(kept, 2, 35), at(base, 2, 35));
  assert.ok(monotone(kept));
});

test('paint holds what was set and the neighbours give way', () => {
  const base = unity();
  const { words } = E.paint(base, { lo: 50, hi: 50, channels: [0, 0, 1], value: () => at(base, 2, 50) + 500 });
  assert.strictEqual(at(words, 2, 50), at(base, 2, 50) + 500);
  assert.ok(monotone(words));
  const low = E.paint(base, { lo: 50, hi: 50, value: (r, c) => at(base, c, 50) - 500 }).words;
  assert.strictEqual(at(low, 0, 50), at(base, 0, 50) - 500);
  assert.ok(at(low, 0, 49) <= at(low, 0, 50) && monotone(low));
});

test('revert with the same feather undoes a nudge exactly', () => {
  const base = unity();
  const edited = E.nudge(base, { lo: 60, hi: 70, feather: 5, amount: 37 }).words;
  const back = E.revert(edited, base, { lo: 60, hi: 70, feather: 5 }).words;
  assert.ok(E.wordsEqual(back, base));
});

test('line between ends, and line from black keeps the top row\'s R:G:B', () => {
  const base = E.nudge(unity(), { lo: 20, hi: 30, amount: 90, feather: 4 }).words;
  const { words } = E.line(base, { lo: 10, hi: 40 });
  for (const r of [10, 25, 40]) assert.strictEqual(at(words, 0, r), Math.round(at(base, 0, 10) + (at(base, 0, 40) - at(base, 0, 10)) * (r - 10) / 30));
  const tinted = unity();
  tinted[N + 150] += 400; tinted[2 * N + 150] -= 300;
  for (let r = 151; r < 160; r++) { tinted[N + r] = Math.max(tinted[N + r], tinted[N + 150]); }
  const straight = E.line(tinted, { hi: 150, fromBlack: true }).words;
  for (const r of [0, 1, 75, 149]) for (let c = 0; c < 3; c++) assert.strictEqual(at(straight, c, r), Math.round(at(tinted, c, 150) * r / 150));
  // Same rows as the shadow solve's straight table, rounded.
  const s = L.shadow.straightTable(E.rowsFromWords(tinted), { knee: 150, top: 151 });
  for (let r = 0; r <= 150; r++) for (let c = 0; c < 3; c++) assert.ok(Math.abs(at(straight, c, r) - s[r][c] * 32767) <= 0.5 + 1e-9);
});

test('analyze flags flat, compressed and stretched steps; headroom only on a fall', () => {
  const w = unity();
  w[100] = w[99];                 // flat
  w[N + 200] = w[N + 199] + 10;   // compressed
  for (let c = 0; c < 3; c++) w[c * N + 300] += 40;   // stretched into 300, falling out of it
  w[1000] = w[1000];              // headroom untouched
  w[2 * N + 990] = w[2 * N + 989]; // flat in the headroom: the clip, not flagged
  const a = E.analyze(w, { lastRow: 941 });
  assert.strictEqual(a.flags[100], E.FLAG.FLAT);
  assert.strictEqual(a.flags[200], E.FLAG.COMPRESSED);
  assert.strictEqual(a.flags[300], E.FLAG.STRETCHED);
  assert.strictEqual(a.flags[301], E.FLAG.FLAT);
  assert.strictEqual(a.flags[990], E.FLAG.NONE);
  w[2 * N + 991] = w[2 * N + 990] - 1;
  assert.strictEqual(E.analyze(w, { lastRow: 941 }).flags[991], E.FLAG.FLAT);
  assert.strictEqual(a.counts.edited, 4);
});

test('level steps show merged 8-bit levels', () => {
  const m = E.rowMapping(E.MAPPINGS.full);
  const ok = E.levelSteps(unity(), m, { from: 1, to: 16 });
  assert.ok(ok.every(s => s.step > 90 && s.step < 130));
  const crushed = E.paint(unity(), { lo: 0, hi: 12, value: () => 0 }).words;
  const steps = E.levelSteps(crushed, m, { from: 1, to: 16 });
  assert.ok(steps.filter(s => s.level <= 3).every(s => s.step <= 0));
  assert.ok(steps.find(s => s.level === 5).step > 0);
});

test('video: one whole row per code, from the measured integer formula', () => {
  const m = E.rowMapping(E.MAPPINGS.video);
  assert.ok(m.exact);
  const table = [[64, 0], [65, 1], [68, 4], [70, 6], [71, 8], [72, 9], [80, 17], [502, 470], [503, 471], [504, 473], [939, 940], [940, 941]];
  for (const [code, row] of table) {
    assert.strictEqual(m.rowOfCode(code), row, `code ${code}`);
    assert.deepStrictEqual(m.codesForRow(row), [code]);
  }
  // Below black and above white clip; they are not listed as readers of the end rows.
  assert.deepStrictEqual([0, 63, 941, 1023].map(m.rowOfCode), [0, 0, 941, 941]);
  assert.deepStrictEqual([m.lastRow, m.levelRange(8), m.levelRange(10)], [941, [16, 235], [64, 940]]);
  assert.deepStrictEqual(m.levelsForRow(17), [20]);
  assert.deepStrictEqual(m.levelsForRow(941), [235]);
  // The rounded factor 1.074 is not the formula.
  let off = 0;
  for (let c = 64; c <= 940; c++) if (Math.round(1.074 * (c - 64)) !== m.rowOfCode(c)) off++;
  assert.strictEqual(off, 11);
});

test('video: 65 rows no code reads; an edit to one alone changes no level', () => {
  const m = E.rowMapping(E.MAPPINGS.video);
  assert.strictEqual(m.unread.length, 65);
  assert.deepStrictEqual([...m.unread.slice(0, 3), m.unread[64]], [7, 22, 36, 936]);
  assert.ok(m.isUnread(472) && !m.isUnread(471) && !m.isUnread(941) && !m.isUnread(942));
  const all = w => E.levelSteps(w, m, { bits: 10, from: 64, to: 940 }).map(s => s.drive);
  const only472 = E.nudge(unity(), { lo: 472, amount: 20 }).words;
  assert.ok(!E.wordsEqual(only472, unity()));
  assert.deepStrictEqual(all(only472), all(unity()));
  const white = E.nudge(unity(), { lo: 941, amount: 20 }).words;
  assert.strictEqual(all(white)[876][0] - all(unity())[876][0], 20);
  // The other mappings can't say which rows are skipped.
  assert.deepStrictEqual([E.rowMapping(E.MAPPINGS.full).unread.length, E.rowMapping(E.MAPPINGS.direct).unread.length], [0, 0]);
});

test('mappings: white is row 941 at Contrast 85 for both signals; direct is row = code', () => {
  const full = E.rowMapping(E.MAPPINGS.full), video = E.rowMapping(E.MAPPINGS.video), direct = E.rowMapping(E.MAPPINGS.direct);
  assert.deepStrictEqual([full.rowOfCode(1023), full.lastRow, full.code8(255), full.code8(16), full.exact], [941, 941, 1023, 64, false]);
  assert.deepStrictEqual([video.rowOfCode(940), video.code8(235)], [941, 940]);
  assert.deepStrictEqual([direct.rowOfCode(500), direct.lastRow], [500, 1023]);
  assert.deepStrictEqual(full.levelsForRow(37), [10]);
  assert.deepStrictEqual([full.levelRange(8), full.levelRange(10)], [[0, 255], [0, 1023]]);
  // A typed-in line still works, with 8-bit levels below its black left out of the range.
  const line = E.rowMapping({ blackCode: 64, whiteCode: 940, whiteRow: 900 });
  assert.deepStrictEqual([line.exact, line.rowOfCode(502), line.levelRange(8)], [false, 450, [16, 255]]);
  assert.throws(() => E.rowMapping({ blackCode: 100, whiteCode: 50, whiteRow: 940 }));
});

test('diff summary', () => {
  const a = unity(), b = E.nudge(a, { lo: 5, hi: 9, amount: -7, channels: [0, 0, 1] }).words;
  const d = E.diffSummary(a, b);
  assert.deepStrictEqual([d.rows, d.first, d.last, d.peak[0], d.peak[2].delta], [5, 5, 9, null, -7]);
});

// ---- history ----

test('history: undo, redo, branches, jump', () => {
  const h = new L.History(), base = unity();
  const root = h.add(base, { kind: 'load', label: 'TV read' });
  const a = h.add(E.nudge(base, { lo: 1, amount: 3 }).words, { label: 'a' });
  const b = h.add(E.nudge(h.words(), { lo: 2, amount: 3 }).words, { label: 'b' });
  assert.ok(h.undo() && h.current === a.id && h.undo() && h.current === root.id && !h.undo());
  assert.ok(h.redo() && h.current === a.id);
  const c = h.add(E.nudge(h.words(), { lo: 3, amount: 3 }).words, { label: 'c' });   // a branch: b is kept
  assert.ok(h.get(b.id) && h.undo() && h.current === a.id && h.redo() && h.current === c.id);
  assert.ok(h.jump(b.id) && h.current === b.id);
  assert.ok(h.undo() && h.redo() && h.current === b.id);
  assert.strictEqual(h.find(base), root.id);
  assert.deepStrictEqual([...h.ancestors(c.id)], [c.id, a.id, root.id]);
});

test('history: a run amends the head; a run back to zero drops it; uploads pin a state', () => {
  const h = new L.History(), base = unity();
  h.add(base, { kind: 'load' });
  const n = h.add(E.nudge(base, { lo: 9, amount: 1 }).words, { label: '+1' });
  h.amend(E.nudge(base, { lo: 9, amount: 2 }).words, '+2');
  assert.strictEqual(h.head.label, '+2');
  assert.ok(h.drop() && h.current === 1 && !h.get(n.id) && h.events.length === 1);
  const m = h.add(E.nudge(base, { lo: 9, amount: 1 }).words);
  h.record('upload', { id: m.id, ok: true, verified: true });
  assert.ok(!h.canAmend() && !h.drop());
  assert.throws(() => h.amend(base));
});

test('history: continuous writes keep a run amendable and share one record until something else is written', () => {
  const h = new L.History(), base = unity();
  h.add(base, { kind: 'load' });
  const n = h.add(E.nudge(base, { lo: 9, amount: 1 }).words, { label: '+1' });
  h.recordLive({ id: n.id, backup: 1, mode: 'expert2', ok: true, verified: true });
  assert.ok(h.canAmend());
  h.amend(E.nudge(base, { lo: 9, amount: 2 }).words, '+2');
  const e = h.recordLive({ id: n.id, backup: 1, mode: 'expert2', ok: true, verified: true });
  assert.strictEqual(h.events.filter(x => x.type === 'upload').length, 1);
  assert.strictEqual(e.writes, 2);
  const m = h.add(E.nudge(h.words(), { lo: 20, amount: 1 }).words);   // another run: its own record
  h.recordLive({ id: m.id, backup: 1, mode: 'expert2', ok: true, verified: true });
  assert.strictEqual(h.events.filter(x => x.type === 'upload').length, 2);
  assert.ok(h.jump(n.id) && !h.canAmend());   // n has a child now, and m was written after it
  h.jump(m.id);
  h.record('upload', { id: m.id, ok: true, verified: true });   // a normal upload pins it
  assert.ok(!h.canAmend());
  const f = h.add(E.nudge(h.words(), { lo: 30, amount: 1 }).words);
  h.recordLive({ id: f.id, backup: 1, mode: 'expert2', ok: false, error: 'x' });   // a failed write pins it too
  assert.ok(!h.canAmend());
});

test('history: serialize round trip with whole and diff states; compact keeps what matters', () => {
  const h = new L.History();
  let w = unity();
  h.add(w, { kind: 'load', label: 'base', meta: { mode: 'expert2' } });
  for (let i = 0; i < 80; i++) { w = E.nudge(w, { lo: i % 50, amount: 3, feather: 2 }).words; h.add(w, { label: `n${i}` }); }
  h.undo(); h.undo();
  const side = h.add(E.nudge(h.words(), { lo: 700, amount: -9 }).words, { label: 'side' });
  h.name(40, 'keep me');
  h.record('upload', { id: 60, backup: 1, ok: true, verified: true, mode: 'expert2' });
  const json = JSON.parse(JSON.stringify(h.serialize()));
  assert.ok(json.nodes.filter(n => n.w).length >= 3 && json.nodes.some(n => n.d));
  const back = L.History.deserialize(json);
  assert.strictEqual(back.size, h.size);
  for (const [id, n] of h.nodes) assert.ok(E.wordsEqual(back.words(id), n.words), `state ${id}`);
  assert.deepStrictEqual([back.current, back.get(40).name, back.get(1).meta.mode, back.events.length], [side.id, 'keep me', 'expert2', h.events.length]);
  assert.ok(back.undo() && back.redo() && back.current === side.id);
  const dropped = back.compact();
  assert.ok(dropped > 0);
  for (const id of [1, 40, 60, side.id]) assert.ok(back.get(id), `kept ${id}`);
  assert.ok(!back.get(81));
  assert.throws(() => L.History.deserialize({ format: 'nope' }));
  const bad = JSON.parse(JSON.stringify(json)); bad.nodes[1].d = [[0, -4]];
  assert.throws(() => L.History.deserialize(bad));
});
