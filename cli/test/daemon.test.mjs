import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { ensureDaemon, discoverDaemon, daemonRequest, manageDaemon, DaemonTask, findActiveTask, stopTask, daemonPath, DAEMON_CAPABILITIES } from '../src/daemon-client.mjs';
import { newSession } from '../src/session.mjs';
import { SessionLeases } from '../src/session-lock.mjs';
import { defaults, PRESETS, resolveProfile, upsertKey, atomicJson } from '../src/config.mjs';
import { server, answer, event } from './helpers.mjs';

const waitFor = async predicate => {
  const end = Date.now() + 10000;
  while (Date.now() < end) { const result = await predicate(); if (result) return result; await new Promise(done => setTimeout(done, 25)); }
  throw new Error('Timed out waiting for fixture state');
};
async function environment(t) {
  const home = await mkdtemp(join(tmpdir(), 'rodas-daemon-')), previous = process.env.RODAS_HOME; process.env.RODAS_HOME = home;
  t.after(async () => { try { await manageDaemon('stop'); } finally { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; await rm(home, { recursive: true, force: true }); } });
  return home;
}
test('daemon startup is authenticated, discoverable and restartable', async t => {
  await environment(t); const info = await ensureDaemon();
  assert.equal((await discoverDaemon()).pid, info.pid);
  assert.equal((await fetch('http://127.0.0.1:' + info.port + '/health')).status, 401);
  assert.match(await manageDaemon('status'), /0 active/);
  await manageDaemon('restart'); assert.notEqual((await discoverDaemon()).token, info.token);
});

for (const [protocol, identity, agent] of [['responses', 'codex', /^codex_cli_rs\//], ['messages', 'claude-code', /^claude-cli\//]]) test('daemon sends the selected ' + identity + ' identity without changing the native protocol', async t => {
  const cwd = await environment(t); let seen = 0;
  const baseUrl = await server(t, (req, res) => {
    seen++; assert.match(req.headers['user-agent'], agent); assert.ok(req.url.endsWith('/' + protocol));
    if (identity === 'codex') assert.equal(req.headers.originator, 'codex_cli_rs');
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer(protocol)));
  });
  const profile = { name: 'fixture', model: 'fixture', protocol, clientIdentity: identity, baseUrl, authMode: 'none' }, session = newSession(profile, cwd);
  await new DaemonTask({ profile, session, cwd, prompt: 'Hello', maxSteps: 3, noTools: true }).run();
  assert.equal(seen, 1); assert.equal(session.history.at(-1).text, 'Done ✓');
});

test('thinking and activity survive detach and reconnect without replaying the provider request', async t => {
  const cwd = await environment(t); let response, requests = 0; const firstThoughts = [], phases = [];
  const baseUrl = await server(t, (req, res) => {
    requests++; response = res; res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(event('response.output_item.added', { item: { type: 'reasoning' } }));
    res.write(event('response.reasoning_summary_text.delta', { delta: 'Inspect the files.' }));
  });
  const profile = { name: 'fixture', model: 'fixture', protocol: 'responses', baseUrl, authMode: 'none' }, session = newSession(profile, cwd);
  const first = new DaemonTask({ profile, session, cwd, prompt: 'Inspect', maxSteps: 5, noTools: true, onThinking: text => firstThoughts.push(text), onActivity: phase => phases.push(phase) });
  const run = first.run(); await waitFor(() => firstThoughts.length);
  assert.deepEqual(firstThoughts, ['Inspect the files.']); assert.ok(phases.includes('Thinking'));
  first.detach(); assert.equal((await run).detached, true);
  const existing = await findActiveTask(session.id, cwd); assert.equal(existing.liveThinking, 'Inspect the files.'); assert.equal(existing.liveActivity, 'Thinking');
  const restored = [], output = [], restoredPhases = [];
  const second = new DaemonTask({ profile, session, cwd, maxSteps: 5, onThinking: text => restored.push(text), onText: text => output.push(text), onActivity: phase => restoredPhases.push(phase) }, { existing });
  const resumed = second.run(); await waitFor(() => restored.length);
  response.write(event('response.reasoning_summary_text.delta', { delta: ' Run tests.' }));
  response.write(event('response.output_text.delta', { delta: 'Finished.' }));
  const final = answer('responses', { text: 'Finished.' }); final.output.unshift({ type: 'reasoning', summary: [{ type: 'summary_text', text: 'Inspect the files. Run tests.' }], encrypted_content: 'opaque' });
  response.end(event('response.completed', { response: final })); await resumed;
  assert.equal(restored.join(''), 'Inspect the files. Run tests.'); assert.equal(output.join(''), 'Finished.'); assert.equal(requests, 1);
  assert.ok(restoredPhases.includes('Writing response')); assert.equal(session.history.at(-1).native[0].encrypted_content, 'opaque');
});
test('upgrading an old daemon preserves active tasks and replaces it automatically once idle', async t => {
  await environment(t); let active = 1, stopped = false, shutdowns = 0;
  const baseUrl = await server(t, (req, res) => {
    if (req.url === '/shutdown') { shutdowns++; stopped = true; res.end('{}'); return; }
    res.writeHead(stopped ? 404 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ protocol: 1, version: '0.9.9.3', capabilities: DAEMON_CAPABILITIES.filter(item => !['background-tools', 'model-context-defaults'].includes(item)), pid: process.pid, active }));
  });
  await atomicJson(daemonPath(), { port: Number(new URL(baseUrl).port), token: 'fixture-token-000000000000000000000000000', pid: process.pid });
  await assert.rejects(ensureDaemon(), /Existing tasks are still running/); assert.equal(shutdowns, 0);
  active = 0; const updated = await ensureDaemon();
  assert.ok(updated.capabilities.includes('gemini')); assert.equal(shutdowns, 1);
  assert.ok(updated.capabilities.includes('background-tools'));
  assert.ok(updated.capabilities.includes('model-context-defaults'));
  assert.notEqual(updated.pid, process.pid);
});

test('daemon exposes background tools and returns completed results to the model', async t => {
  const cwd = await environment(t);
  let requests = 0;
  let sawReport = false;
  const baseUrl = await server(t, (req, res, payload) => {
    const names = payload.tools.map(tool => tool.name);
    for (const name of ['start_background', 'background_status', 'cancel_background']) assert.ok(names.includes(name));
    sawReport ||= JSON.stringify(payload).includes('Background tool results');
    requests++;
    const data = answer('responses', requests === 1 ? { tool: { name: 'start_background', arguments: { tool: 'list_files', arguments_json: JSON.stringify({ path: '.', recursive: false }) } } } : { text: 'Done.' });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  });
  const profile = { name: 'fixture', model: 'gemini-4-carbon', protocol: 'responses', baseUrl, authMode: 'none' };
  const session = newSession(profile, cwd);
  await new DaemonTask({ profile, session, cwd, prompt: 'Inspect files independently', maxSteps: 5, mode: 'read-only' }).run();
  assert.equal(sawReport, true);
  assert.ok(session.history.some(turn => turn.backgroundReports?.[0]?.status === 'completed'));
});
test('detaching and reconnecting preserve a surviving generation without another API request', async t => {
  const cwd = await environment(t); let response, requests = 0;
  const baseUrl = await server(t, (req, res) => { requests++; response = res; });
  const profile = { name: 'fixture', model: 'fixture', protocol: 'responses', baseUrl, authMode: 'none' };
  const session = newSession(profile, cwd), leases = new SessionLeases(); await leases.acquire(session.id);
  const task = new DaemonTask({ profile, session, cwd, prompt: 'Keep running', maxSteps: 5, mode: 'read-only' }, { leases });
  const first = task.run(); await waitFor(() => response); task.detach(); assert.deepEqual(await first, { detached: true });
  const existing = await findActiveTask(session.id, cwd); assert.equal(existing.status, 'running');
  await assert.rejects(leases.acquire(session.id), /already open/);
  let text = ''; const resumed = new DaemonTask({ profile, session, cwd, maxSteps: 5, onText: part => { text += part; } }, { existing, leases });
  const second = resumed.run(); response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(answer('responses', { text: 'Survived reconnect' })));
  await second; assert.equal(requests, 1); assert.equal(text, 'Survived reconnect'); assert.equal(session.history[0].text, 'Keep running');
  assert.equal(session.history.at(-1).text, 'Survived reconnect'); await leases.close();
});
test('detached questions wait for reattachment and queued follow-ups use their own prompt', async t => {
  const cwd = await environment(t); let requests = 0;
  const baseUrl = await server(t, (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', ++requests === 1 ? { tool: { name: 'ask_user', arguments: { question: 'Choose a color', options: ['Blue', 'Green'] } } } : { text: 'Finished ' + requests }))); });
  const profile = { name: 'fixture', model: 'fixture', protocol: 'responses', baseUrl, authMode: 'none' }, session = newSession(profile, cwd), info = await ensureDaemon();
  await daemonRequest(info, '/start', { profile, session, cwd, prompt: 'Original prompt', mode: 'read-only', maxSteps: 5 });
  await waitFor(async () => (await findActiveTask(session.id, cwd))?.status === 'waiting'); assert.equal(requests, 1);
  await daemonRequest(info, '/task/' + session.id + '/control', { action: 'patch', fields: { pendingMessages: [{ id: 'followup', timing: 'after', text: 'Follow-up prompt' }] } });
  const existing = await findActiveTask(session.id, cwd); Object.assign(session, structuredClone(existing.session));
  let questions = 0;
  const task = new DaemonTask({ profile, session, cwd, maxSteps: 5, onAsk: async question => { questions++; assert.equal(question.question, 'Choose a color'); return 'Green'; } }, { existing });
  await task.run(); assert.equal(questions, 1); assert.equal(requests, 3);
  assert.deepEqual(session.history.filter(turn => turn.role === 'user').map(turn => turn.text), ['Original prompt', 'Follow-up prompt']);
  assert.equal(session.history.find(turn => turn.role === 'tool').text, 'Green');
  await assert.rejects(daemonRequest(info, '/task/' + session.id + '/control', { action: 'patch', fields: { permission: 'full-access' } }), /finished/);
});

test('CLI deferred questions keep streaming while the user answers and deliver at the next step', async t => {
  const cwd = await environment(t); let requests = 0, stream, answerQuestion, sawText = false, delivered = false;
  const baseUrl = await server(t, (_req, res, body) => {
    requests++;
    if (requests === 1) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer('responses', { tool: { name: 'ask_user', arguments: { question: 'Color?', options: ['Blue'], wait: false } } }))); }
    else if (requests === 2) { stream = res; res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(event('response.output_text.delta', { delta: 'Independent work' })); }
    else { delivered = JSON.stringify(body).includes('Blue'); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer('responses', { text: 'Applied answer' }))); }
  });
  const profile = { name: 'fixture', model: 'fixture', protocol: 'responses', baseUrl, authMode: 'none' }, session = newSession(profile, cwd);
  const task = new DaemonTask({ profile, session, cwd, prompt: 'Work', maxSteps: 5, onAsk: question => { assert.equal(question.wait, false); return new Promise(resolve => { answerQuestion = resolve; }); }, onText: () => { sawText = true; } });
  const running = task.run();
  await waitFor(() => answerQuestion && stream && sawText);
  assert.equal(requests, 2); answerQuestion('Blue');
  await new Promise(resolve => setTimeout(resolve, 50)); assert.equal(requests, 2);
  stream.end(event('response.completed', { response: answer('responses', { text: 'Independent work' }) }));
  await running; assert.equal(requests, 3); assert.equal(delivered, true);
  assert.match(session.history.find(turn => turn.role === 'user' && turn.text.includes('Answer to question')).text, /Blue/);
});
test('explicit stop cancels a detached turn and releases its conversation lease', async t => {
  const cwd = await environment(t); let requested = false;
  const baseUrl = await server(t, () => { requested = true; });
  const profile = { name: 'fixture', model: 'fixture', protocol: 'responses', baseUrl, authMode: 'none' }, session = newSession(profile, cwd), info = await ensureDaemon();
  await daemonRequest(info, '/start', { profile, session, cwd, prompt: 'Wait', maxSteps: 5 }); await waitFor(() => requested);
  await stopTask(session.id);
  await waitFor(async () => (await (await daemonRequest(info, '/task/' + session.id)).json()).status === 'cancelled');
  const leases = new SessionLeases(); await leases.acquire(session.id); await leases.close();
  const saved = JSON.parse(await readFile(join(cwd, 'sessions', session.id + '.json'), 'utf8')); assert.equal(saved.run.status, 'cancelled');
});
test('a task survives termination of its owning CLI process', async t => {
  const cwd = await environment(t); let response, requests = 0;
  const baseUrl = await server(t, (req, res) => { requests++; response = res; });
  const profile = { name: 'fixture', model: 'fixture', protocol: 'responses', baseUrl, authMode: 'none' }, session = newSession(profile, cwd);
  const source = 'import { ensureDaemon, daemonRequest } from ' + JSON.stringify(new URL('../src/daemon-client.mjs', import.meta.url).href) + '; const info = await ensureDaemon(); await daemonRequest(info, "/start", ' + JSON.stringify({ profile, session, cwd, prompt: 'Survive process death', maxSteps: 5 }) + '); process.send({ started: true }); setInterval(() => {}, 1000);';
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  await Promise.race([once(child, 'message'), once(child, 'exit').then(() => { throw new Error('Owner process exited too early'); })]);
  await waitFor(() => response); const ended = once(child, 'exit'); child.kill(); await ended;
  const existing = await findActiveTask(session.id, cwd); assert.equal(existing.status, 'running'); Object.assign(session, existing.session);
  const task = new DaemonTask({ profile, session, cwd, maxSteps: 5 }, { existing }); const result = task.run();
  response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(answer('responses', { text: 'Still running after CLI died' })));
  await result; assert.equal(requests, 1); assert.equal(session.history.at(-1).text, 'Still running after CLI died');
});
test('an interrupted event connection reconnects without cancelling or repeating generation', async t => {
  const cwd = await environment(t); let response, requests = 0, text = ''; const notices = [];
  const baseUrl = await server(t, (req, res) => { requests++; response = res; res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(event('response.output_text.delta', { delta: 'First ' })); });
  const profile = { name: 'fixture', model: 'fixture', protocol: 'responses', baseUrl, authMode: 'none' }, session = newSession(profile, cwd);
  const task = new DaemonTask({ profile, session, cwd, prompt: 'Stream', maxSteps: 5, onText: part => { text += part; }, onConnection: notice => notices.push(notice) });
  const result = task.run(); await waitFor(() => text === 'First '); task.connection.abort();
  await waitFor(() => notices.some(notice => notice.startsWith('Reconnected')));
  response.write(event('response.output_text.delta', { delta: 'second' })); response.end(event('response.completed', { response: answer('responses', { text: 'First second' }) }));
  await result; assert.equal(requests, 1); assert.equal(text, 'First second'); assert.equal(session.history.at(-1).text, 'First second');
});
test('reattaching to a streaming task restores its already generated text', async t => {
  const cwd = await environment(t); let response;
  const baseUrl = await server(t, (req, res) => { response = res; res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(event('response.output_text.delta', { delta: 'Already generated ' })); });
  const profile = { name: 'fixture', model: 'fixture', protocol: 'responses', baseUrl, authMode: 'none' }, session = newSession(profile, cwd), info = await ensureDaemon();
  await daemonRequest(info, '/start', { profile, session, cwd, prompt: 'Stream', maxSteps: 5 });
  const existing = await waitFor(async () => { const task = await findActiveTask(session.id, cwd); return task?.liveText ? task : null; }); Object.assign(session, existing.session);
  let text = ''; const task = new DaemonTask({ profile, session, cwd, onText: part => { text += part; } }, { existing }); const result = task.run(); await task.ready;
  assert.equal(text, 'Already generated '); response.write(event('response.output_text.delta', { delta: 'new text' })); response.end(event('response.completed', { response: answer('responses', { text: 'Already generated new text' }) }));
  await result; assert.equal(text, 'Already generated new text');
});
for (const protocol of ['messages', 'chat-completions', 'gemini', 'gemini-interactions']) test(protocol + ': daemon executes native tool calls and persists their results', async t => {
  const cwd = await environment(t); let requests = 0;
  const baseUrl = await server(t, (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer(protocol, ++requests === 1 ? { tool: { name: 'write_file', arguments: { path: 'native.txt', content: 'Native daemon edit' } } } : { text: 'Native complete' }))); });
  const profile = { name: 'fixture', model: 'fixture', protocol, baseUrl, authMode: 'none' }, session = newSession(profile, cwd); session.permission = 'auto-edit';
  const task = new DaemonTask({ profile, session, cwd, prompt: 'Write a file', mode: 'auto-edit', maxSteps: 5 }); await task.run();
  assert.equal(requests, 2); assert.equal(await readFile(join(cwd, 'native.txt'), 'utf8'), 'Native daemon edit');
  assert.equal(session.history.find(turn => turn.role === 'tool').isError || false, false); assert.equal(session.history.at(-1).text, 'Native complete');
});
test('daemon restart cancels and saves active turns instead of replaying them', async t => {
  const cwd = await environment(t); let requests = 0;
  const baseUrl = await server(t, () => { requests++; });
  const profile = { name: 'fixture', model: 'fixture', protocol: 'responses', baseUrl, authMode: 'none' }, session = newSession(profile, cwd), info = await ensureDaemon();
  await daemonRequest(info, '/start', { profile, session, cwd, prompt: 'Wait', maxSteps: 5 }); await waitFor(() => requests);
  await manageDaemon('restart'); const next = await discoverDaemon(); assert.notEqual(next.token, info.token); assert.equal(next.active, 0); assert.equal(requests, 1);
  const saved = JSON.parse(await readFile(join(cwd, 'sessions', session.id + '.json'), 'utf8')); assert.equal(saved.run.status, 'cancelled'); assert.equal(saved.history[0].text, 'Wait');
});
for (const protocol of ['responses', 'gemini', 'gemini-interactions']) test(protocol + ': daemon receives saved keys, preserves fallback and never journals credentials', async t => {
  const cwd = await environment(t), keys = [];
  const baseUrl = await server(t, (req, res) => {
    keys.push(protocol.startsWith('gemini') ? req.headers['x-goog-api-key'] : req.headers.authorization?.replace(/^Bearer /, ''));
    res.writeHead(keys.at(-1) === 'fixture-expired' ? 401 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(keys.at(-1) === 'fixture-expired' ? { error: { message: 'Expired key' } } : answer(protocol, { text: 'Authenticated' })));
  });
  const config = defaults(); config.profiles.fixture = { ...PRESETS.gemini, baseUrl, protocol, model: 'fixture' }; config.activeProfile = 'fixture';
  upsertKey(config, 'fixture', 'primary', 'fixture-expired'); upsertKey(config, 'fixture', 'backup', 'fixture-valid');
  const profile = resolveProfile(config), session = newSession(profile, cwd);
  await new DaemonTask({ profile, session, cwd, prompt: 'Check authentication', maxSteps: 3, noTools: true }).run();
  assert.deepEqual(keys, ['fixture-expired', 'fixture-valid']);
  const saved = await readFile(join(cwd, 'sessions', session.id + '.json'), 'utf8');
  const info = await discoverDaemon(), events = await (await daemonRequest(info, '/task/' + session.id + '/events')).text();
  for (const secret of ['fixture-expired', 'fixture-valid']) { assert.ok(!saved.includes(secret)); assert.ok(!events.includes(secret)); }
    keys.length = 0; const pinned = { ...resolveProfile(config, { key: 'primary' }), maxRetries: 0 };
  await assert.rejects(new DaemonTask({ profile: pinned, session: newSession(pinned, cwd), cwd, prompt: 'Pinned', maxSteps: 3, noTools: true }).run(), /401/);
  assert.deepEqual(keys, ['fixture-expired']);
});
