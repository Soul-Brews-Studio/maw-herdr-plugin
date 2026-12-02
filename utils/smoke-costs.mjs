#!/usr/bin/env node
// Actual Bun servers; fake HOMEs with invented session fixtures and a fake herdr that must never run.
// Every case is named and reported; the run fails at the end listing every failed case.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync, symlinkSync, truncateSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const entry = resolve(process.env.MAW_COSTS_ENTRY || 'index.mjs');
const token = 'fixture-costs-operator-secret', day = 86_400_000, now = Date.now();
const iso = ago => new Date(now - ago).toISOString();
const turn = (id, ago, input, output, read, write, extra = {}) => JSON.stringify({ type: 'assistant', timestamp: iso(ago), requestId: 'req-' + id,
  message: { id: 'msg-' + id, role: 'assistant', content: [{ type: 'text', text: 'SECRET-BODY-TEXT' }], usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write } }, ...extra });
const homes = [], children = [];
const makeHome = () => { const home = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-costs-smoke-'))); homes.push(home);
  writeFileSync(join(home, 'token'), token, { mode: 0o600 });
  writeFileSync(join(home, 'herdr'), `#!${process.execPath}\nprocess.exit(3);\n`, { mode: 0o700 });
  return home; };
const put = (home, dir, file, lines) => { const p = join(home, '.claude', 'projects', dir); mkdirSync(p, { recursive: true }); writeFileSync(join(p, file), lines.join('\n') + '\n'); return join(p, file); };

async function start(home, extra) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('MAW_') || key.startsWith('HERDR_') || key === 'PEERS_FILE' || key === 'CLAUDE_CONFIG_DIR') delete env[key];
  Object.assign(env, { HOME: home, XDG_CONFIG_HOME: join(home, 'config'), MAW_CONFIG_DIR: join(home, 'config'), MAW_TEST_MODE: '1' });
  const args = ['--listen', '127.0.0.1:0', '--herdr', join(home, 'herdr'), '--data-dir', join(home, 'ui-' + children.length), ...extra.map(x => x === 'TOKEN' ? ['--token-file', join(home, 'token')] : [x]).flat()];
  const child = spawn('bun', [entry, 'serve', ...args], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise(done => { child.once('exit', (code, signal) => done({ code, signal })); child.once('error', error => done({ error })); });
  child.stdout.resume(); children.push({ child, exited });
  const url = await Promise.race([new Promise((done, fail) => {
    let output = '';
    child.stderr.on('data', data => { output += data; const match = output.match(/http:\/\/[^\s]+/); if (match) done(match[0]); });
    child.once('exit', () => fail(Error('startup exited: ' + output)));
  }), new Promise((_, fail) => setTimeout(() => fail(Error('startup timeout')), 10000))]);
  const get = (path, auth = true) => fetch(url + path, { headers: { Origin: url, ...(auth ? { Authorization: 'Bearer ' + token } : {}) }, signal: AbortSignal.timeout(30000) });
  return { url, get, pid: child.pid };
}

const failures = [];
async function check(name, fn) {
  try { await fn(); console.log('ok   ' + name); } catch (error) { failures.push(name); console.log('FAIL ' + name + ': ' + String(error.message).split('\n').slice(0, 4).join(' | ')); }
}

try {
  // ---- main fixture (invented names only) ----
  const home = makeHome();
  const projects = join(home, '.claude', 'projects');
  const alpha = '-tmp-fixtureuser-work-alpha', beta = '-tmp-fixtureuser-work-beta', gamma = '-tmp-fixtureuser-work-gamma', hostile = '-tmp-fixtureuser-work-hostile', big = '-tmp-fixtureuser-work-big';
  put(home, alpha, 'one.jsonl', [JSON.stringify({ type: 'user', message: { content: 'SECRET-PROMPT' } }), turn('a1', 1 * day, 10, 20, 30, 40), turn('a2', 2 * day, 1, 2, 3, 4), turn('a2', 2 * day, 1, 2, 3, 4)]);
  put(home, alpha, 'two.jsonl', [turn('a3', 60 * day, 100, 200, 300, 400), 'not json "usage"']);
  put(home, beta, 'one.jsonl', [turn('b1', 3600_000, 5, 6, 7, 8)]);
  // A resumed session: the same turn appears again in a second file (older mtime) and must count once.
  const copy = put(home, gamma, 'resumed.jsonl', [turn('a1', 1 * day, 10, 20, 30, 40), turn('b1', 3600_000, 5, 6, 7, 8)]);
  utimesSync(copy, new Date(now - 5 * day), new Date(now - 5 * day));
  put(home, hostile, 'bad.jsonl', [
    turn('h1', 600_000, 1e308, 1, 1, 1).replace('"output_tokens":1', '"output_tokens":1e999').replace('"cache_read_input_tokens":1', '"cache_read_input_tokens":-5').replace('"cache_creation_input_tokens":1', '"cache_creation_input_tokens":"9"'),
    turn('h2', 600_000, 7, 0, 0, 0),
    turn('h3', 0, 1000, 1000, 1000, 1000).replace(/"timestamp":"[^"]*"/, '"timestamp":"garbage"'),
    turn('h4', 0, 1000, 1000, 1000, 1000).replace(/"timestamp":"[^"]*"/, '"timestamp":"1970-01-01T00:00:00.000Z"'),
    turn('h5', 0, 1000, 1000, 1000, 1000).replace(/"timestamp":"[^"]*"/, '"timestamp":"+275760-09-13T00:00:00.000Z"'),
    '"usage"' + 'x'.repeat(1_200_000),
    '['.repeat(300_000) + ' "usage"',
  ]);
  put(home, big, 'huge.jsonl', ['x']); truncateSync(join(projects, big, 'huge.jsonl'), 51 << 20);
  const outside = join(home, 'outside'); mkdirSync(outside);
  writeFileSync(join(outside, 'linked.jsonl'), turn('l1', 1000, 999999, 999999, 999999, 999999) + '\n');
  symlinkSync(join(outside, 'linked.jsonl'), join(projects, beta, 'link.jsonl'));
  symlinkSync(outside, join(projects, 'linked-dir'));

  const main = await start(home, ['TOKEN']);
  const insecure = await start(home, ['--insecure-no-token']);
  const demo = await start(home, ['--insecure-no-token', '--rw']);

  // finding 1
  await check('token-required-in-every-mode', async () => {
    assert.equal((await main.get('/api/costs', false)).status, 401, 'token mode without token');
    for (const [label, server] of [['--insecure-no-token', insecure], ['--insecure-no-token --rw', demo]]) {
      const open = await server.get('/api/costs', false);
      assert.equal(open.status, 401, label + ' without a token must be 401, got ' + open.status);
      assert.equal((await open.json()).error, 'operator_token_required');
      assert.equal((await server.get('/api/costs?days=1', false)).status, 401, label + ' with days');
    }
    assert.equal((await insecure.get('/api/costs', true)).status, 401, 'no token configured: even a bearer value is refused');
    assert.equal((await demo.get('/api/costs', true)).status, 401, 'demo write window is not a token');
    assert.equal((await main.get('/api/costs', true)).status, 200);
  });

  const raw = await (await main.get('/api/costs')).text();
  const report = JSON.parse(raw);
  const find = prefix => report.agents.find(a => a.name.startsWith(prefix + '-'));

  // finding 2
  await check('name-is-a-label-not-the-cwd', () => {
    assert.ok(!/fixtureuser|-tmp-|\/tmp|work/.test(raw.replace(/"name":"[a-z0-9]+-[0-9a-f]{8}"/g, '')), 'no path pieces outside labels');
    for (const agent of report.agents) assert.match(agent.name, /^[a-z0-9]+-[0-9a-f]{8}$/, agent.name);
    assert.ok(report.agents.every(a => !a.name.includes('fixtureuser') && !a.name.startsWith('-')), 'no username or encoded cwd');
    assert.deepEqual(['alpha', 'beta', 'hostile'].map(p => !!find(p)), [true, true, true]);
    assert.equal(new Set(report.agents.map(a => a.name)).size, report.agents.length);
  });
  await check('no-content-or-symlink-data', () => assert.ok(!/SECRET|outside|linked|999999/.test(raw)));

  // finding 4
  await check('over-limit-file-reported-and-incomplete', async () => {
    assert.equal(report.skipped.tooLarge, 1); assert.equal(report.complete, false);
    assert.equal((await (await main.get('/api/costs?days=7')).json()).skipped.tooLarge, 1);
  });
  await check('duplicate-turns-across-files-count-once', () => {
    assert.ok(!report.agents.some(a => a.name.startsWith('gamma-')), 'resumed copy contributes nothing');
    assert.deepEqual([find('alpha').sessions, find('alpha').turns, find('alpha').inputTokens, find('alpha').outputTokens, find('alpha').cacheReadTokens, find('alpha').cacheWriteTokens], [2, 3, 111, 222, 333, 444]);
    assert.deepEqual([find('beta').sessions, find('beta').turns, find('beta').inputTokens], [1, 1, 5]);
  });
  await check('no-overflow-bad-values-counted', () => {
    const h = find('hostile');
    assert.ok(Number.isSafeInteger(h.inputTokens) && Number.isSafeInteger(h.outputTokens) && Number.isSafeInteger(h.cacheReadTokens) && Number.isSafeInteger(h.cacheWriteTokens), JSON.stringify(h));
    assert.deepEqual([h.turns, h.inputTokens, h.outputTokens, h.cacheReadTokens, h.cacheWriteTokens], [2, 7, 0, 0, 0]);
    assert.equal(report.skipped.badValues, 1);
    assert.ok(!raw.includes('null') && !raw.includes('e+'), 'no null or exponent numbers');
  });
  await check('invalid-timestamps-ignored-and-counted', () => {
    assert.equal(report.skipped.badTimestamp, 3);
    assert.equal(find('hostile').lastActive, iso(600_000));
    assert.ok(report.agents.every(a => a.lastActive && a.lastActive <= new Date(now + 60_000).toISOString() && a.lastActive > '2020'));
  });
  await check('overlong-and-deeply-nested-lines-skipped', () => assert.equal(report.skipped.longLines, 1));
  await check('days-window-and-validation', async () => {
    const week = await (await main.get('/api/costs?days=7')).json();
    assert.deepEqual(['alpha', 'beta'].map(p => { const a = week.agents.find(x => x.name.startsWith(p + '-')); return [a.sessions, a.turns, a.inputTokens]; }), [[1, 2, 11], [1, 1, 5]]);
    for (const bad of ['days=0', 'days=366', 'days=abc', 'days=-1', 'days=1&days=2', 'days=', 'other=1']) {
      const result = await main.get('/api/costs?' + bad);
      assert.equal(result.status, 400, bad); assert.equal((await result.json()).error, 'invalid_days');
    }
    assert.equal((await fetch(main.url + '/api/costs', { method: 'POST', headers: { Origin: main.url, Authorization: 'Bearer ' + token } })).status, 405);
  });
  await check('exact-order-and-timestamps', () => {
    assert.deepEqual(report.agents.map(a => a.name.split('-')[0]), ['hostile', 'beta', 'alpha']);
    assert.equal(find('alpha').lastActive, iso(1 * day)); assert.equal(find('beta').lastActive, iso(3600_000));
    assert.equal(report.schemaVersion, 1); assert.ok(Math.abs(Date.parse(report.generatedAt) - now) < 60_000);
  });
  // finding 5
  await check('old-stub-fields-kept', () => {
    assert.equal(report.supported, true);
    const sum = report.agents.reduce((n, a) => n + a.inputTokens + a.outputTokens + a.cacheReadTokens + a.cacheWriteTokens, 0);
    assert.deepEqual(report.total, { tokens: sum, cost: 0, sessions: report.agents.reduce((n, a) => n + a.sessions, 0), agents: report.agents.length });
    assert.equal(report.total.agents, 3);
  });
  await check('repeat-request-is-cached', async () => {
    const again = await (await main.get('/api/costs')).json();
    assert.equal(again.generatedAt, report.generatedAt, 'second request within the cache window reuses the scan');
  });

  // ---- load server: many real lines, the event loop must stay free, concurrent requests share one scan ----
  const loadHome = makeHome();
  const lineText = i => JSON.stringify({ timestamp: iso(1000), requestId: 'r' + i, message: { id: 'm' + i, content: 'y'.repeat(120), usage: { input_tokens: 1, output_tokens: 1 } } }) + '\n';
  let chunk = ''; for (let i = 0; chunk.length < 12 << 20; i++) chunk += lineText(i);
  const loadFiles = [];
  for (let n = 0; n < 12; n++) loadFiles.push(put(loadHome, '-tmp-fixtureuser-load-' + n, 's.jsonl', [chunk.replace(/"id":"m/g, `"id":"m${n}-`)]));
  let bigChunk = ''; for (let i = 0; bigChunk.length < 45 << 20; i++) bigChunk += lineText(i);
  loadFiles.push(put(loadHome, '-tmp-fixtureuser-load-big', 's.jsonl', [bigChunk.replace(/"id":"m/g, '"id":"mb-')]));
  const load = await start(loadHome, ['TOKEN']);
  const rss = () => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(load.pid)]).toString().trim()) / 1024;
  const before = rss();
  const started = performance.now();
  const calls = [1, 2, 3, 4].map(() => load.get('/api/costs').then(r => r.json()));
  let worst = 0, peak = before;
  for (let i = 0; i < 40; i++) { peak = Math.max(peak, rss()); const t = performance.now(); await load.get('/api/health', true).then(r => r.text()); worst = Math.max(worst, performance.now() - t); await new Promise(r => setTimeout(r, 25)); }
  const results = await Promise.all(calls);
  const elapsed = performance.now() - started, grew = Math.max(peak, rss()) - before;
  await check('scan-does-not-stall-other-routes', () => assert.ok(worst < 500, `slowest /api/health during the scan took ${Math.round(worst)} ms`));
  await check('concurrent-requests-share-one-scan', () => {
    assert.equal(new Set(results.map(r => r.generatedAt)).size, 1, 'four concurrent requests, one scan');
    assert.equal(results[0].total.agents, 13); assert.equal(results[0].skipped.overCap, 0);
  });
  await check('memory-stays-bounded', () => assert.ok(grew < 220, `server peak RSS grew ${Math.round(grew)} MB scanning ${loadFiles.length} files (${Math.round(elapsed)} ms)`));
  for (const file of loadFiles) truncateSync(file, 0); // leave no large fixture behind
  console.log(`# load: worst health ${Math.round(worst)} ms, rss growth ${Math.round(grew)} MB, wall ${Math.round(elapsed)} ms`);
} finally {
  for (const { child, exited } of children) {
    if (child.exitCode === null) child.kill('SIGTERM');
    await Promise.race([exited, new Promise(done => setTimeout(done, 2000))]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  for (const home of homes) rmSync(home, { recursive: true });
}
if (failures.length) { console.log('FAILED: ' + failures.join(', ')); process.exit(1); }
console.log('PASS: costs token required in every mode, labels not paths, bounded streamed shared scan, dedupe across files, no overflow, bad timestamps counted, stub fields kept');
