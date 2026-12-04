import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runAgent } from '../src/agent.mjs';
import { newSession, loadSession, saveSession, switchSessionProfile } from '../src/session.mjs';
import { SubagentHub, SUBAGENT_TOOLS } from '../src/subagents.mjs';
import { workspace, answer } from './helpers.mjs';
const profile = protocol => ({ name: 'fixture', protocol, model: 'test-model', baseUrl: 'http://fixture/v1' });
const persist = async () => {};
function fixtureHub(session, extra = {}) { return new SubagentHub({ session, profile: profile('responses'), cwd: session.cwd, getMode: () => 'full-access', run: async () => ({ text: 'Child report' }), persist, ...extra }); }

test('delegation defaults to disabled and the model cannot self-authorize it', async t => {
  const cwd = await workspace(t), session = newSession(profile('responses'), cwd), hub = fixtureHub(session); let requests = 0;
  assert.equal((await hub.execute('spawn_agent', { name: 'Review', task: 'Review files' })).isError, true);
  await runAgent({ profile: profile('responses'), cwd, session, hooks: [], persist, fetcher: async (_, options) => {
    const body = JSON.parse(options.body); assert.ok(!body.tools.some(tool => SUBAGENT_TOOLS.some(native => native.name === tool.name)));
    return Response.json(answer('responses', ++requests === 1 ? { tool: { name: 'spawn_agent', arguments: { name: 'Unauthorized', task: 'Do work' } } } : { text: 'Delegation disabled.' }));
  } });
  assert.equal(session.subagents, undefined); assert.match(session.history.find(turn => turn.role === 'tool').text, /disabled/);
});
for (const protocol of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) test(protocol + ': real native parent/child loops collect reports and retain usage', async t => {
  const cwd = await workspace(t), p = profile(protocol), session = newSession(p, cwd); session.subagentPermission = 'read-only'; let parentRequests = 0, childRequests = 0;
  const events = [];
  await runAgent({ profile: p, cwd, session, hooks: [], persist, onSubagent: event => events.push(event), fetcher: async (_, options) => {
    const body = JSON.parse(options.body), source = JSON.stringify(body); const child = source.includes('Subagent task from the parent agent');
    if (child) { childRequests++; assert.ok(!source.includes('"name":"spawn_agent"')); assert.ok(!source.includes('"name":"run_command"')); return Response.json(answer(protocol, { text: 'Verified child finding.' })); }
    parentRequests++;
    if (parentRequests === 1) return Response.json(answer(protocol, { tool: { name: 'spawn_agent', arguments: { name: 'Review', task: 'Inspect the implementation' } } }));
    if (parentRequests === 2) return Response.json(answer(protocol, { tool: { name: 'wait_agent', arguments: { id: session.subagents[0].id } } }));
    assert.match(source, /Verified child finding/); return Response.json(answer(protocol, { text: 'Integrated child finding.' }));
  } });
  assert.equal(parentRequests, 3); assert.equal(childRequests, 1); assert.equal(session.subagents[0].status, 'complete'); assert.ok(session.subagents[0].history.length);
  assert.equal(session.usage.input, 48); assert.equal(session.usage.output, 24); assert.ok(events.some(event => event.status === 'complete'));
});
test('uncollected child reports are integrated before a parent final answer', async t => {
  const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd); session.subagentPermission = 'read-only'; let parent = 0;
  await runAgent({ profile: p, cwd, session, hooks: [], persist, fetcher: async (_, options) => {
    const source = options.body;
    if (source.includes('Subagent task from the parent agent')) return Response.json(answer('responses', { text: 'Unique child report.' }));
    parent++;
    return Response.json(answer('responses', parent === 1 ? { tool: { name: 'spawn_agent', arguments: { name: 'Reviewer', task: 'Inspect' } } } : { text: 'Parent response ' + parent }));
  } });
  assert.equal(parent, 3); assert.ok(session.history.some(turn => turn.text?.includes('Subagent reports (tool output'))); assert.equal(session.subagents[0].delivered, true);
});
test('children cannot spawn grandchildren or use shell even if a model fabricates a call', async t => {
  const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd); session.isSubagent = true; session.subagentPermission = 'auto-edit';
  let requests = 0;
  await runAgent({ cwd, profile: p, session, mode: 'auto-edit', hooks: [], persist, fetcher: async () => Response.json(answer('responses', ++requests === 1 ? { tool: { name: 'spawn_agent', arguments: { name: 'Nested', task: 'Delegate' } } } : requests === 2 ? { tool: { name: 'run_command', arguments: { command: 'echo bad', timeout_ms: 1000 } } } : { text: 'No bypass.' })) });
  assert.ok(session.history.filter(turn => turn.role === 'tool').every(turn => turn.isError)); assert.equal(session.subagents, undefined);
});
test('read-only children cannot edit and auto-edit children remain bounded by parent access', async t => {
  const cwd = await workspace(t), p = profile('responses'); await writeFile(join(cwd, 'file.txt'), 'original');
  for (const [permission, parentMode, allowed] of [['read-only', 'full-access', false], ['auto-edit', 'read-only', false], ['auto-edit', 'ask', false], ['auto-edit', 'auto-edit', true]]) {
    const session = newSession(p, cwd); session.subagentPermission = permission;
    let childRequests = 0; const hub = fixtureHub(session, { getMode: () => parentMode, run: options => runAgent({ ...options, fetcher: async () => Response.json(answer('responses', ++childRequests === 1 ? { tool: { name: 'write_file', arguments: { path: 'file.txt', content: 'updated' } } } : { text: 'Report' })) }) });
    const spawned = await hub.execute('spawn_agent', { name: 'Writer', task: 'Update file' }); assert.ok(!spawned.isError); await hub.close();
    assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), allowed ? 'updated' : 'original');
  }
});
test('subagent concurrency, per-task limits, cancellation, and permission revocation', async t => {
  const cwd = await workspace(t), session = newSession(profile('responses'), cwd); session.subagentPermission = 'read-only';
  const hub = fixtureHub(session, { run: ({ signal }) => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); if (signal.aborted) reject(signal.reason); }) });
  for (let index = 0; index < 3; index++) assert.ok(!(await hub.execute('spawn_agent', { name: 'Child ' + index, task: 'Wait' })).isError);
  assert.match((await hub.execute('spawn_agent', { name: 'Fourth', task: 'Wait' })).text, /limit/);
  hub.cancel(session.subagents[0].id); await hub.execute('wait_agent', { id: session.subagents[0].id }); assert.equal(session.subagents[0].status, 'cancelled');
  session.subagentPermission = 'disabled'; assert.equal((await hub.execute('spawn_agent', { name: 'Denied', task: 'Wait' })).isError, true);
  await hub.close({ cancel: true }); assert.ok(session.subagents.every(child => child.status === 'cancelled'));
  const quick = fixtureHub({ ...session, subagents: [], subagentPermission: 'read-only' });
  for (let index = 0; index < 12; index++) { await quick.execute('spawn_agent', { name: 'Task', task: 'Work' }); await quick.close(); }
  assert.match((await quick.execute('spawn_agent', { name: 'Over limit', task: 'Work' })).text, /limit/);
});
test('parent cancellation stops background agents and persists their outcome', async t => {
  const cwd = await workspace(t), session = newSession(profile('responses'), cwd); session.subagentPermission = 'read-only'; const controller = new AbortController();
  const hub = fixtureHub(session, { signal: controller.signal, run: ({ signal }) => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); }) });
  await hub.execute('spawn_agent', { name: 'Background', task: 'Wait' }); controller.abort(new Error('Parent cancelled')); await hub.close(); assert.equal(session.subagents[0].status, 'cancelled');
});
test('subagent permission and results survive saving and model switching', async t => {
  const cwd = await workspace(t), previous = process.env.RODAS_HOME; process.env.RODAS_HOME = await workspace(t); t.after(() => previous === undefined ? delete process.env.RODAS_HOME : process.env.RODAS_HOME = previous);
  const p = profile('responses'), session = newSession(p, cwd); session.subagentPermission = 'read-only'; const hub = fixtureHub(session); await hub.execute('spawn_agent', { name: 'Saved', task: 'Work' }); await hub.close();
  const next = switchSessionProfile(session, profile('messages')); await saveSession(next); const loaded = await loadSession(session.id, profile('messages'), cwd);
  assert.equal(loaded.subagentPermission, 'read-only'); assert.equal(loaded.subagents[0].report, 'Child report');
});
