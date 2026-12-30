#!/usr/bin/env bun
// True names, who waits, other computers, a taken port and the door: a real server process on a made-up fleet.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-fleet-smoke-')));
const file = name => join(home, name), entry = resolve(process.env.MAW_FLEET_ENTRY || 'index.mjs');
const token = 'fixture-fleet-operator-secret', calls = file('calls'), state = file('state.json'), screens = file('screens.json'), more = file('more.json');
writeFileSync(file('token'), token, { mode: 0o600 });
writeFileSync(file('herdr'), `#!${process.execPath}
const fs = require('node:fs'), a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(a) + '\\n');
if (a[0] === 'session') console.log(JSON.stringify({ sessions: [{ name: 'home', running: true }] }));
else if (a[2] === 'api') console.log(fs.readFileSync(${JSON.stringify(state)}, 'utf8'));
else if (a[2] === 'pane' && a[3] === 'read') process.stdout.write(JSON.parse(fs.readFileSync(${JSON.stringify(screens)}, 'utf8'))[a[4]] ?? 'plain screen\\n');
else if (a[2] === 'pane' || a[2] === 'agent') {
  if (a[5] === 'sail out') { const s = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, 'utf8')); s.result.snapshot.panes.find(p => p.pane_id === a[4]).agent_status = 'blocked'; fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(s)); }
  console.log('{}');
}
else process.exit(9);
`, { mode: 0o700 });
writeFileSync(file('list'), `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(['MORE', ...process.argv.slice(2)]) + '\\n');
process.stdout.write(fs.readFileSync(${JSON.stringify(more)}, 'utf8'));
`, { mode: 0o700 });

const code = '/home/you/Code/github.com/you/';
const pane = (n, status, extra = {}) => ({ pane_id: `w1:p${n}`, workspace_id: 'w1', agent: 'claude', focused: false, agent_status: status, cwd: code + 'tide-oracle', agent_session: { value: `talk-${n}` }, ...extra });
let panes, seq = {};
const save = () => writeFileSync(state, JSON.stringify({ result: { snapshot: { protocol: 22, workspaces: [{ workspace_id: 'w1', label: 'sea' }], panes,
  agents: panes.filter(p => p.agent).map(p => ({ pane_id: p.pane_id, state_change_seq: seq[p.pane_id] ?? 1, ...(p.pane_id === 'w1:p1' ? { name: 'harbor' } : {}) })) } } }));
const become = (n, status) => { const p = panes.find(p => p.pane_id === `w1:p${n}`); p.agent_status = status; seq[p.pane_id] = (seq[p.pane_id] ?? 1) + 1; save(); };
panes = [pane(1, 'working', { terminal_title_stripped: 'Counting boats' }), pane(2, 'idle', { label: 'lantern', terminal_title_stripped: 'Claude Code' }),
  pane(3, 'idle', { terminal_title_stripped: 'Water level' }), pane(4, 'done', { terminal_title_stripped: 'แผนที่เดินป่า' }), pane(5, 'blocked', { cwd: code + 'tide-oracle.wt-2-photos' }),
  { ...pane(6, 'unknown', { cwd: home }), agent: null, agent_session: null }];
save();
const BOXES = ' Which fruit?\n ❯ 1. [ ] Mango\n   2. [✔] Durian\n      Submit\n\n ↑/↓ to navigate · space to toggle · ctrl+g to edit · esc to\n cancel\n';
writeFileSync(screens, '{}');
writeFileSync(more, JSON.stringify({ computers: [
  { name: 'studio', here: true, answers: true, teams: [{ account: 'you', name: 'home', sessions: [{ id: 'talk-1', oracle: 'Harbor', state: 'working' }] }] },
  { name: 'attic', here: false, answers: true, teams: [{ account: 'you', name: 'default', sessions: [{ id: 'far-1', oracle: 'Harbor', state: 'waiting', about: 'Two\u202epumps' }, { id: 'talk-2', oracle: 'Lantern', state: 'working' }, { id: 'far-2', oracle: 'Quill', state: 'working', about: '' }] }] },
  { name: 'shed', here: false, answers: false, teams: [{ account: 'you', name: 'default', sessions: [{ id: 'far-3', oracle: 'Ember', state: 'working' }] }] }] }));

const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('MAW_') || key.startsWith('HERDR_') || key === 'PEERS_FILE') delete env[key];
Object.assign(env, { HOME: home, XDG_CONFIG_HOME: file('config'), MAW_CONFIG_DIR: file('config'), MAW_TEST_MODE: '1', PEERS_FILE: file('peers.json') });
const children = new Set(), sockets = new Set(), sleep = ms => new Promise(done => setTimeout(done, ms));
const deadline = (promise, label, ms = 15000) => { let timer; return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(Error(label + ' timed out')), ms); })]).finally(() => clearTimeout(timer)); };
function launch(...args) {
  const child = spawn(process.execPath, [entry, 'serve', ...args], { cwd: home, env, stdio: ['ignore', 'ignore', 'pipe'] });
  const server = { child, log: '' }; children.add(child);
  server.exited = new Promise(done => child.once('exit', (exit, signal) => done({ exit, signal })));
  server.url = new Promise((done, fail) => { child.stderr.on('data', data => { server.log += data; const m = server.log.match(/serve: (http:\/\/[^\s]+) \(/); if (m) done(m[1]); }); child.once('exit', () => fail(Error(server.log))); });
  server.url.catch(() => {});
  return server;
}
const base = ['--token-file', file('token'), '--herdr', file('herdr'), '--data-dir', file('data')];
async function refused(args, ...patterns) {
  const server = launch(...args), { exit } = await deadline(server.exited, 'refusal');
  assert.equal(exit, 1, server.log); for (const pattern of patterns) assert.match(server.log, pattern);
}
function http(url, path, { method = 'GET', body, headers = {}, auth = token, status = 200 } = {}) {
  return deadline(new Promise((done, fail) => {
    const req = request(new URL(path, url), { method, headers: { ...(auth ? { Authorization: 'Bearer ' + auth } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } }, res => {
      let raw = ''; res.on('data', c => raw += c); res.on('end', () => { try { assert.equal(res.statusCode, status, `${path}: ${raw}`); done(JSON.parse(raw)); } catch (error) { fail(error); } });
    });
    req.on('error', fail); req.end(body && JSON.stringify(body));
  }), path);
}
async function open(url) {
  const { ticket } = await http(url, '/api/auth/ws-ticket', { method: 'POST', headers: { Origin: url }, body: { path: '/ws' } });
  const ws = new WebSocket(url.replace('http', 'ws') + '/ws', { protocols: ['maw.ws.v1', ticket], headers: { Origin: url } }), frames = [];
  sockets.add(ws); ws.onmessage = event => frames.push(JSON.parse(event.data));
  await deadline(new Promise((done, fail) => { ws.onopen = done; ws.onerror = () => fail(Error('no socket')); }), 'socket');
  return { frames, send: value => ws.send(JSON.stringify(value)), close: () => ws.close(),
    until: (test, label) => deadline((async () => { for (;;) { const hit = frames.find(test); if (hit) return hit; await sleep(20); } })(), label) };
}
const read = () => existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
const typed = () => read().filter(a => (a[2] === 'pane' && a[3].startsWith('send')) || (a[2] === 'agent' && a[3] === 'prompt'));
const here = 'aG9tZQ/dzE', windows = sessions => Object.fromEntries(sessions.flatMap(s => s.windows.map(w => [`${s.name}:${w.index}`, w])));

try {
  // The door does not open half way.
  await Promise.all([
    refused([...base, '--listen', '127.0.0.1:0', '--allow-host', 'studio.example.ts.net'], /needs --allow-login/, /\n {2}tailscale status/),
    refused([...base, '--listen', '127.0.0.1:0', '--allow-login', 'you@example.com'], /only works together with --allow-host/, /\n {2}tailscale serve status/),
    refused(['--demo', '--listen', '127.0.0.1:0', '--allow-host', 'studio.example.ts.net', '--allow-login', 'you@example.com'], /needs --token-file/),
    refused([...base, '--listen', '127.0.0.1:0', '--allow-host', 'https://studio.example.ts.net/', '--allow-login', 'you@example.com'], /bare name/),
  ]);
  const name = 'studio.example.ts.net:8443', village = 'https://village.example.com', bridge = 'https://bridge.example.com';
  const server = launch(...base, '--listen', '127.0.0.1:0', '--more', file('list') + ' list', '--allow-host', name, '--allow-login', 'You@example.com', '--allow-origin', village, '--allow-origin', bridge);
  const url = await deadline(server.url, 'startup');
  await sleep(1200); assert.deepEqual(read(), [], 'nothing runs while no page is open');

  // 5. A second server on the same port says so and stops; the first one goes on.
  await refused([...base, '--listen', new URL(url).host], /is taken: another server answers there/, new RegExp(`\\n {2}lsof -nP -iTCP:${new URL(url).port} `));

  assert.throws(() => Bun.serve({ hostname: '127.0.0.1', port: +new URL(url).port, development: false, reusePort: true, fetch: () => new Response() }), 'nobody shares the port and gets the key');

  // 1. Names; 2. who waits, in the HTTP answers.
  let list = windows(await http(url, '/api/sessions'));
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => list[`${here}:${n}`].name), ['harbor', 'lantern', 'tide-oracle', 'tide-oracle · แผนที่เดินป่า', 'tide-oracle photos', 'w1:p6']);
  assert.deepEqual(list[`${here}:1`], { index: 1, name: 'harbor', active: false, cwd: code + 'tide-oracle', status: 'working', agent: 'claude', id: 'talk-1', topic: 'Counting boats' });
  assert.equal(list[`${here}:2`].topic, undefined, '"Claude Code" is no topic');
  // 6. The other computers come with the next answer, under names of their own, and stay out of everything else.
  await deadline((async () => { while (!read().some(a => a[0] === 'MORE')) await sleep(20); })(), 'list command');
  await sleep(300);
  const sessions = await http(url, '/api/sessions'), attic = sessions.find(s => s.host === 'attic'), shed = sessions.find(s => s.host === 'shed');
  assert.ok(attic.readOnly && attic.name === 'attic~you/default' && attic.source === 'http://attic' && attic.windows.every(w => w.readOnly)); assert.ok(!sessions.some(s => s.host === 'studio'));
  assert.deepEqual(attic.windows.map(w => [w.name, w.status]), [['Harbor · Two pumps', 'blocked'], ['Quill', 'working']]); assert.equal(shed.windows[0].status, 'unknown', 'a silent computer claims nothing');
  assert.equal(sessions.find(s => s.name === here).host, undefined);
  const agents = (await http(url, '/api/agents')).agents, row = window => agents.find(a => a.session === here && a.window === window);
  assert.deepEqual([row('5').state, row('5').status, row('1').state, row('1').topic, row('6').agent], ['idle', 'blocked', 'active', 'Counting boats', null]);
  assert.equal(agents.find(a => a.oracle === 'Quill').host, 'attic');
  assert.equal(agents.find(a => a.oracle === 'Quill').node, 'attic'); assert.notEqual(row('1').node, 'attic');
  const far = `${attic.name}:${attic.windows[0].index}`;
  assert.deepEqual(Object.keys((await http(url, '/api/captures')).captures).length, 6);
  await http(url, '/api/capture?target=' + encodeURIComponent(far), { status: 400 });
  await http(url, '/api/send', { method: 'POST', body: { target: far, text: 'hello' }, status: 404 });
  await http(url, '/api/wake', { method: 'POST', body: { target: far }, status: 404 });

  // 2. A page that opens later still hears of the one who waits, as news.
  const page = await open(url), ask = await page.until(f => f.type === 'feed' && f.event.target === `${here}:5`, 'a waiting agent');
  assert.equal(ask.event.event, 'Notification'); assert.match(ask.event.message, /waiting for your input$/);
  assert.equal((await page.until(f => f.type === 'feed' && f.event.target === far, 'one waiting elsewhere')).event.host, 'attic');
  // 8 and 6: 30 rows here, words instead of a screen for another computer, and one does not spoil the other.
  page.send({ type: 'subscribe-previews', targets: [`${here}:1`, far] });
  const previews = await page.until(f => f.type === 'previews', 'previews');
  assert.match(previews.data[far], /is on attic: only to look at here\.\nTwo pumps/); assert.equal(previews.data[`${here}:1`], 'plain screen\n');
  assert.ok(read().some(a => a[4] === 'w1:p1' && a[8] === '30'));

  // 3. Working, then a question with boxes that herdr calls done. It is drawn a moment late: the second look finds it.
  become(1, 'done');
  await page.until(f => f.type === 'sessions' && windows(f.sessions)[`${here}:1`].status === 'done', 'it stopped');
  writeFileSync(screens, JSON.stringify({ 'w1:p1': BOXES }));
  const asked = await page.until(f => f.type === 'sessions' && windows(f.sessions)[`${here}:1`].status === 'blocked', 'the boxes');
  const since = windows(asked.sessions)[`${here}:1`].since; assert.ok(Math.abs(Date.now() / 1000 - since) < 20, 'since when: ' + since);
  await page.until(f => f.type === 'feed' && f.event.oracle === 'harbor' && f.event.event === 'Notification' && f.event.message.startsWith('Counting boats: '), 'the question as news');

  // 4. Words never reach a question, neither over the socket nor over HTTP, nor does the Enter that follows them.
  const before = typed().length;
  for (const n of [1, 5]) {
    const count = page.frames.filter(f => f.error === 'target_blocked').length;
    page.send({ type: 'send', target: `${here}:${n}`, text: '1 more thing' }); page.send({ type: 'send', target: `${here}:${n}`, text: '\r' });
    await deadline((async () => { while (page.frames.filter(f => f.error === 'target_blocked').length < count + 2) await sleep(20); })(), 'refusals');
    assert.equal((await http(url, '/api/send', { method: 'POST', body: { target: `${here}:${n}`, text: 'hello' }, status: 409 })).error, 'target_blocked');
  }
  const refusals = () => page.frames.filter(f => f.error === 'target_blocked').length;
  const refuses = async (target, text, options) => { const count = refusals(); page.send({ type: 'send', target, text, ...options }); await deadline((async () => { while (refusals() === count) await sleep(20); })(), 'refusal of ' + JSON.stringify(text)); };
  // God's card sends a slash command letter by letter, and its Terminal page sends words with force.
  for (const text of ['/', 'g', 'o', 'a', 'l', ' ', '2', '\r']) await refuses(`${here}:5`, text);
  await refuses(`${here}:5`, 'yes please', { force: true });
  assert.equal(typed().length, before, 'nothing was typed');
  // God's Terminal page sends every key with force, that is with Enter: the key goes in, the Enter stays out.
  await sleep(2100); // after refused letters, digits rest for two seconds
  for (const text of ['1', '\x1b', '\x1b[A']) { page.send({ type: 'send', target: `${here}:5`, text, force: true }); await page.until(f => f.type === 'sent' && f.text === text, 'a key with force'); }
  assert.deepEqual(typed().slice(before).map(a => a.slice(3)), ['1', '\x1b', '\x1b[A'].map(text => ['send-text', 'w1:p5', text]));
  for (const text of ['2', '\x1b[B']) { page.send({ type: 'send', target: `${here}:5`, text }); await page.until(f => f.type === 'sent' && f.text === text, 'a single key'); }
  page.send({ type: 'send', target: `${here}:3`, text: 'hello there' }); await page.until(f => f.type === 'sent' && f.text === 'hello there', 'words to one at rest');
  // The Enter a page sends by itself behind an answer of one letter, or behind words when the question came in between.
  const enters = () => typed().filter(a => a[5] === '\r').length, none = enters();
  page.send({ type: 'send', target: `${here}:5`, text: 'n' }); await refuses(`${here}:5`, '\r'); await page.until(f => f.type === 'sent' && f.text === 'n', 'an answer of one letter');
  page.send({ type: 'send', target: `${here}:3`, text: 'sail out' }); await refuses(`${here}:3`, '\r'); await page.until(f => f.type === 'sent' && f.text === 'sail out', 'words before the question');
  assert.equal(enters(), none, 'no Enter reached a question');
  await sleep(2100); page.send({ type: 'send', target: `${here}:3`, text: '\r' }); await page.until(f => f.type === 'sent' && f.text === '\r', 'an Enter of its own'); assert.equal(enters(), none + 1);
  // A name that was given stays while the topic moves on: pages file questions by name.
  panes[3].terminal_title_stripped = 'Harbour lights'; save();
  const moved = windows((await page.until(f => f.type === 'sessions' && windows(f.sessions)[`${here}:4`].topic === 'Harbour lights', 'a new topic')).sessions)[`${here}:4`];
  assert.equal(moved.name, 'tide-oracle · แผนที่เดินป่า');
  // A question that was cancelled is over, though herdr's state never moved.
  writeFileSync(screens, '{}'); const mark = page.frames.length;
  await deadline((async () => { while (!page.frames.slice(mark).some(f => f.type === 'sessions' && windows(f.sessions)[`${here}:1`].status === 'done')) await sleep(50); })(), 'the end of the question');

  // Once every screen has been looked at, a steady fleet costs the roster and nothing else.
  page.send({ type: 'subscribe-previews', targets: [] }); await sleep(1500);
  const quiet = read().length; await sleep(2500);
  assert.ok(read().slice(quiet).every(a => a[0] === 'session' || a[2] === 'api' || a[0] === 'MORE'), 'no screen is read again');
  assert.ok(read().filter(a => a[0] === 'MORE').length <= 6, 'the list command keeps its distance');
  page.close(); await sleep(1500); const rest = read().length; await sleep(2000); assert.equal(read().length, rest, 'the last page is closed: silence');

  // 7. The door: this name and this person, and still the key or a pass.
  const mine = { Host: name, 'Tailscale-User-Login': 'you@example.com' };
  await http(url, '/api/identity', { headers: mine });
  await http(url, '/api/identity', { headers: mine, auth: '', status: 401 });
  for (const [headers, error] of [[{ Host: name }, 'login_not_allowed'], [{ ...mine, 'Tailscale-User-Login': 'other@example.com' }, 'login_not_allowed'], [{ ...mine, Host: 'other.example.ts.net:8443' }, 'host_not_allowed'], [{ ...mine, Host: 'studio.example.ts.net' }, 'host_not_allowed'],
    // The proxy hands on the Host a client wrote; what it adds itself gives it away.
    ...['127.0.0.1', 'localhost', '[::1]'].flatMap(Host => ['X-Forwarded-For', 'X-Forwarded-Host'].map(by => [{ Host, [by]: '100.64.0.9' }, 'host_not_allowed']))]) {
    assert.equal((await http(url, '/api/identity', { headers, status: 403 })).error, error);
  }
  await http(url, '/api/identity', { headers: { ...mine, Origin: 'https://stranger.example' }, status: 403 });
  const make = (to, options = {}) => http(url, '/api/auth/pass', { method: 'POST', headers: mine, body: { to }, ...options });
  const use = (pass, Origin, status = 200) => http(url, '/api/auth/pass/use', { method: 'POST', headers: { ...mine, Origin }, body: { pass }, auth: '', status });
  await make(village, { auth: '', status: 401 }); await make('https://stranger.example', { status: 403 });
  const made = await make(village); assert.equal(made.expiresIn, 300);
  assert.equal(made.link, `${village}/#host=${encodeURIComponent('https://' + name)}&pass=${made.pass}`); assert.ok(!made.link.includes(token));
  await use(made.pass, bridge, 401); const session = await use(made.pass, village); await use(made.pass, village, 401); await use('mpa1_' + '0'.repeat(64), village, 401);
  await http(url, '/api/sessions', { headers: mine, auth: session.token });
  await http(url, '/api/auth/passkey/register/options', { method: 'POST', headers: { ...mine, Origin: village }, auth: session.token, status: 401 });
  const onward = await use((await make(bridge, { auth: session.token })).pass, bridge); assert.ok(onward.expiresIn <= session.expiresIn, 'a session cannot prolong itself');

  // A mistake in --more is said once.
  const wrong = launch(...base, '--listen', '127.0.0.1:0', '--more', 'no-such-command list'); await http(await deadline(wrong.url, 'startup'), '/api/sessions');
  await deadline((async () => { while (!/--more "no-such-command" gave no list/.test(wrong.log)) await sleep(20); })(), 'a word about --more'); wrong.child.kill('SIGTERM');

  // 9. Told to stop with a page open and the list command under way, it stops.
  await open(url); await sleep(300); server.child.kill('SIGTERM');
  assert.deepEqual(await deadline(server.exited, 'shutdown', 5000), { exit: 0, signal: null });
  assert.ok(!server.log.includes(token) && !server.log.includes('mpa1_'));
  console.log(`PASS fleet (${process.env.MAW_FLEET_ENTRY ? 'bundle' : 'source'}): names, who waits and since when, boxes, refused words, taken port, other computers read only, 30 rows, door and passes, silence at rest, clean stop`);
} finally {
  for (const ws of sockets) ws.close();
  for (const child of children) child.kill('SIGKILL');
  rmSync(home, { recursive: true, force: true });
}
