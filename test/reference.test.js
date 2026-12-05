// Replays a hardware-verified shadow solve run and checks the preset splice against the original implementation.
// That data is not part of this repo. Skipped unless these are set:
//   LG_SHADOW_RUN   run folder: events.jsonl, tv-backup-runj.1d.cube, cubes/soft-1.cube, cubes/soft-2.cube
//   LG_SHADOW_PRESET  a shadow preset .json        LG_SPLICE_PY  folder holding greyscale.py (splice_shadow)
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const L = require('./load.js');
const S = L.shadow;

const run = process.env.LG_SHADOW_RUN, presetPath = process.env.LG_SHADOW_PRESET, splicePy = process.env.LG_SPLICE_PY;
const skip = !(run && fs.existsSync(path.join(run, 'events.jsonl'))) && 'LG_SHADOW_RUN not set';
const skipSplice = skip || (!(presetPath && splicePy) && 'LG_SHADOW_PRESET / LG_SPLICE_PY not set');
const cube = p => L.parseCube1D(fs.readFileSync(p, 'utf8'));
const maxDiff = (a, b) => Math.max(...a.flatMap((r, i) => r.map((v, c) => Math.abs(v - b[i][c]))));

test('soft-2: target, both solves and the uploaded table reproduce', { skip }, () => {
  const ev = fs.readFileSync(path.join(run, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const curveEv = ev.find(e => e.event === 'curve');
  const [solve1, solve2] = ev.filter(e => e.event === 'solve');
  const verify1 = ev.find(e => e.event === 'verify' && e.phase === 'verify-1');
  const black = curveEv.black;
  const settings = { ...S.DEFAULTS, knee: 150, top: 205, easeRows: 8, resolveNits: 0.0012 };
  const target = L.targets.blendedShadowTarget({ white: 59.28, black });

  for (const r of verify1.rows) assert.ok(Math.abs(target(r.code) / r.target - 1) < 1e-12, `target at code ${r.code}`);

  // The run's fit was logged after isotonic; refitting it must be a no-op.
  const fit = S.isotonic(curveEv.curve.map(([u, y]) => ({ u, y })));
  assert.strictEqual(fit.length, curveEv.curve.length);

  const u1 = S.solve({ fit, black, settings, target });
  assert.ok(maxDiff(u1.map(v => [v]), solve1.u.map(v => [v])) < 1e-9, 'pass 1 u');

  const miss = S.missRatio({ verify: verify1.rows.map(r => ({ code: r.code, y: r.Y })), black, settings, target });
  const u2 = S.solve({ fit, black, settings, target, scale: miss });
  assert.ok(maxDiff(u2.map(v => [v]), solve2.u.map(v => [v])) < 1e-9, 'pass 2 u');

  const runj = cube(path.join(run, 'tv-backup-runj.1d.cube'));
  const soft1 = cube(path.join(run, 'cubes', 'soft-1.cube')), soft2 = cube(path.join(run, 'cubes', 'soft-2.cube'));
  // The cubes were written with %.7f.
  assert.ok(maxDiff(S.table(u1, runj, settings.knee), soft1) <= 5.0001e-8, 'soft-1.cube');
  assert.ok(maxDiff(S.table(u2, runj, settings.knee), soft2) <= 5.0001e-8, 'soft-2.cube');
});

test('splice matches the original splice_shadow on a real preset', { skip: skipSplice }, () => {
  const runjPath = path.join(run, 'tv-backup-runj.1d.cube');
  const py = `import json,sys; sys.path.insert(0, sys.argv[1]); import greyscale
p = json.load(open(sys.argv[2]))
v = [[float(x) for x in l.split()] for l in open(sys.argv[3]) if l.strip() and l[0] in '0123456789.']
print(json.dumps(greyscale.splice_shadow(v, p)))`;
  const expected = JSON.parse(execFileSync('python3', ['-c', py, splicePy, presetPath, runjPath], { maxBuffer: 1 << 24 }));
  const got = S.spliceShadowPreset(JSON.parse(fs.readFileSync(presetPath, 'utf8')), cube(runjPath));
  assert.strictEqual(maxDiff(got, expected), 0);
});
