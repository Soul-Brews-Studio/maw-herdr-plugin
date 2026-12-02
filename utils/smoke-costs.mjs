#!/usr/bin/env node
// Actual Bun server; a fake HOME with tiny invented session fixtures and a fake herdr that must never run.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync, symlinkSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-costs-smoke-')));
const token = 'fixture-costs-operator-secret', tokenFile = join(home, 'token'), fake = join(home, 'herdr');
writeFileSync(tokenFile, token, { mode: 0o600 });
writeFileSync(fake, `#!${process.execPath}\nprocess.exit(3);\n`, { mode: 0o700 });
const projects = join(home, '.claude', 'projects');
const day = 86_400_000, now = Date.now();
const iso = ago => new Date(now - ago).toISOString();
const turn = (id, ago, input, output, read, write) => JSON.stringify({ type: 'assistant', timestamp: iso(ago), requestId: 'req-' + id,
  message: { id: 'msg-' + id, role: 'assistant', content: [{ type: 'text', text: 'SECRET-BODY-TEXT' }], usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write } } });
const put = (dir, file, lines) => { mkdirSync(join(projects, dir), { recursive: true }); writeFileSync(join(projects, dir, file), lines.join('\n') + '\n'); };
put('alpha-agent', 'one.jsonl', [JSON.stringify({ type: 'user', message: { content: 'SECRET-PROMPT' } }), turn('a1', 1 * day, 10, 20, 30, 40), turn('a2', 2 * day, 1, 2, 3, 4), turn('a2', 2 * day, 1, 2, 3, 4)]);
put('alpha-agent', 'two.jsonl', [turn('a3', 60 * day, 100, 200, 300, 400), 'not json "usage"']);
put('beta-agent', 'one.jsonl', [turn('b1', 3600_000, 5, 6, 7, 8)]);
put('big-agent', 'huge.jsonl', ['x']);
truncateSync(join(projects, 'big-agent', 'huge.jsonl'), 51 << 20);
const outside = join(home, 'outside'); mkdirSync(outside);
writeFileSync(join(outside, 'linked.jsonl'), turn('l1', 1000, 999999, 999999, 999999, 999999) + '\n');
symlinkSync(join(outside, 'linked.jsonl'), join(projects, 'beta-agent', 'link.jsonl'));
symlinkSync(outside, join(projects, 'linked-dir'));

const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('MAW_') || key.startsWith('HERDR_') || key === 'PEERS_FILE' || key === 'CLAUDE_CONFIG_DIR') delete env[key];
Object.assign(env, { HOME: home, XDG_CONFIG_HOME: join(home, 'config'), MAW_CONFIG_DIR: join(home, 'config'), MAW_TEST_MODE: '1' });
const args = ['--token-file', tokenFile, '--listen', '127.0.0.1:0', '--herdr', fake, '--data-dir', join(home, 'ui')];
const child = spawn('bun', [resolve(process.env.MAW_COSTS_ENTRY || 'index.mjs'), 'serve', ...args], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'] });
const exited = new Promise(done => { child.once('exit', (code, signal) => done({ code, signal })); child.once('error', error => done({ error })); });
child.stdout.resume();
let url;
try {
  url = await Promise.race([new Promise((done, fail) => {
    let output = '';
    child.stderr.on('data', data => { output += data; const match = output.match(/http:\/\/[^\s]+/); if (match) done(match[0]); });
    child.once('exit', () => fail(Error('startup exited: ' + output)));
  }), new Promise((_, fail) => setTimeout(() => fail(Error('startup timeout')), 10000))]);
  const get = (path, auth = true) => fetch(url + path, { headers: { Origin: url, ...(auth ? { Authorization: 'Bearer ' + token } : {}) }, signal: AbortSignal.timeout(5000) });
  assert.equal((await get('/api/costs', false)).status, 401);
  const response = await get('/api/costs');
  assert.equal(response.status, 200);
  const raw = await response.text();
  assert.ok(!/SECRET|outside|linked|999999/.test(raw), 'no content, paths or symlinked data in the report');
  const report = JSON.parse(raw);
  assert.equal(report.schemaVersion, 1);
  assert.ok(Math.abs(Date.parse(report.generatedAt) - now) < 60_000);
  assert.deepEqual(report.skipped, { tooLarge: 1, unreadable: 0, overCap: 0 });
  assert.deepEqual(report.agents, [
    { name: 'beta-agent', sessions: 1, turns: 1, inputTokens: 5, outputTokens: 6, cacheReadTokens: 7, cacheWriteTokens: 8, lastActive: iso(3600_000) },
    { name: 'alpha-agent', sessions: 2, turns: 3, inputTokens: 111, outputTokens: 222, cacheReadTokens: 333, cacheWriteTokens: 444, lastActive: iso(1 * day) },
  ]);
  const week = await (await get('/api/costs?days=7')).json();
  assert.deepEqual(week.agents.map(a => [a.name, a.sessions, a.turns, a.inputTokens]), [['beta-agent', 1, 1, 5], ['alpha-agent', 1, 2, 11]]);
  for (const bad of ['days=0', 'days=366', 'days=abc', 'days=-1', 'days=1&days=2', 'days=', 'other=1']) {
    const result = await get('/api/costs?' + bad);
    assert.equal(result.status, 400, bad);
    assert.equal((await result.json()).error, 'invalid_days');
  }
  assert.equal((await fetch(url + '/api/costs', { method: 'POST', headers: { Origin: url, Authorization: 'Bearer ' + token } })).status, 405);
  console.log('PASS: costs 401 without token, exact totals, de-duplicated turns, days window and validation, oversize file counted, symlinks not followed, no content leaked');
} finally {
  if (child.exitCode === null) child.kill('SIGTERM');
  await Promise.race([exited, new Promise(done => setTimeout(done, 2000))]);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  rmSync(home, { recursive: true, force: true });
}
