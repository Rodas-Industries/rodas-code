import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HOOK_CATALOG, canonicalHookEvent, hookSummary, manageHooks, loadHooks, hooksPath, HookRunner } from '../src/hooks.mjs';
import { runAgent } from '../src/agent.mjs';
import { newSession } from '../src/session.mjs';
import { commandCompletions } from '../src/commands.mjs';
import { workspace, answer } from './helpers.mjs';

const persist = async () => {};
const hook = (event, command = 'node hook.cjs') => ({ event, command, enabled: true, timeoutMs: 10000 });
async function fixture(t, protocol = 'responses') {
  const cwd = await workspace(t), profile = { name: 'fixture', model: 'fixture-model', protocol, baseUrl: 'https://fixture.invalid/v1' };
  await writeFile(join(cwd, 'hook.cjs'), 'process.stdin.setEncoding("utf8");let data="";process.stdin.on("data",chunk=>data+=chunk);process.stdin.on("end",()=>process.stdout.write(data));');
  await writeFile(join(cwd, 'fail.cjs'), 'process.exit(7);');
  const events = [];
  return { cwd, profile, session: newSession(profile, cwd), mode: 'full-access', hooks: [], persist, events, onHook: event => { if (event.output) events.push(JSON.parse(event.output)); } };
}
async function isolatedHome(t) {
  const previous = process.env.RODAS_HOME; process.env.RODAS_HOME = await workspace(t);
  t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; });
}

test('hook dashboard includes every built-in lifecycle event and counts aliases once', () => {
  const required = ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'PostToolUse', 'PreModelRequest', 'PostModelRequest', 'PreCompact', 'PostCompact', 'SubagentStart', 'SubagentStop', 'Stop', 'Interrupt'];
  for (const name of required) assert.ok(HOOK_CATALOG.some(item => item.name === name));
  const summary = hookSummary([hook('task.end'), { ...hook('Stop'), enabled: false }, hook('PreToolUse')]);
  assert.match(summary, /Event\s+Installed\s+Active\s+Description/);
  assert.match(summary, /^Stop\s+2\s+1\s/m); assert.match(summary, /^PreToolUse\s+1\s+1\s/m);
  assert.match(summary, /^Interrupt\s+0\s+0\s/m);
  assert.equal(canonicalHookEvent('task.end'), 'Stop'); assert.equal(canonicalHookEvent('unknown'), undefined);
  assert.ok(commandCompletions('/hooks add PreM').some(item => item.value === '/hooks add PreModelRequest '));
  assert.deepEqual(commandCompletions('/hooks e', { running: true }).map(item => item.value), ['/hooks events']);
});

test('hook setup offers an event picker, persists canonical names and supports cancellation', async t => {
  await isolatedHome(t);
  const ui = { select: async (title, choices) => { assert.equal(title, 'Hook event'); assert.ok(choices.some(item => item.value === 'Stop')); return 'Stop'; }, question: async () => 'node scripts/notify.cjs' };
  await manageHooks('add', { ui });
  assert.equal((await loadHooks()).hooks[0].event, 'Stop');
  assert.match(await manageHooks(), /^Stop\s+1\s+1/m);
  await manageHooks('disable 1'); assert.match(await manageHooks('events'), /^Stop\s+1\s+0/m);
  const before = await readFile(hooksPath(), 'utf8');
  await manageHooks('add', { ui: { select: async () => null } });
  await manageHooks('add', { ui: { select: async () => 'Interrupt', question: async () => null } });
  assert.equal(await readFile(hooksPath(), 'utf8'), before);
  await assert.rejects(manageHooks('add Unknown echo bad'), /Use \/hooks add/);
  await writeFile(hooksPath(), JSON.stringify({ version: 1, hooks: [null] }));
  await assert.rejects(loadHooks(), /Invalid hooks configuration/);
});

test('canonical events dispatch existing dotted hook names without duplicate execution', async t => {
  const options = await fixture(t);
  const runner = new HookRunner({ cwd: options.cwd, hooks: [hook('tool.before'), hook('PreToolUse'), { ...hook('PreToolUse'), enabled: false }], permit: async () => {}, onHook: options.onHook });
  await runner.emit('PreToolUse', { sessionId: 'test' });
  assert.deepEqual(options.events.map(event => event.event), ['tool.before', 'PreToolUse']);
  assert.ok(options.events.every(event => event.hookEventName === 'PreToolUse'));
  await assert.rejects(runner.emit('typo', {}), /Unknown hook event/);
});

for (const protocol of ['responses', 'messages', 'chat-completions', 'gemini', 'gemini-interactions']) test(protocol + ': native hook lifecycle surrounds each request and tool batch', async t => {
  const options = await fixture(t, protocol); let requests = 0;
  options.hooks = ['UserPromptSubmit', 'TaskStart', 'PreModelRequest', 'PostModelRequest', 'PreToolUse', 'PostToolUse', 'Stop', 'TaskError'].map(event => hook(event));
  await runAgent({ ...options, prompt: 'Inspect this workspace', fetcher: async () => Response.json(answer(protocol, ++requests === 1 ? { tool: { name: 'list_files', arguments: { path: '.', recursive: false } } } : { text: 'Reviewed' })) });
  assert.deepEqual(options.events.map(event => event.event), ['UserPromptSubmit', 'TaskStart', 'PreModelRequest', 'PostModelRequest', 'PreToolUse', 'PostToolUse', 'PreModelRequest', 'PostModelRequest', 'Stop']);
  assert.ok(options.events.every(event => event.sessionId === options.session.id && event.provider === 'fixture'));
  const post = options.events.filter(event => event.event === 'PostModelRequest');
  assert.ok(post.every(event => event.status === 'success' && event.purpose === 'task'));
  assert.equal(post[1].response.text, 'Reviewed'); assert.equal(options.events.find(event => event.event === 'PostToolUse').result.isError, false);
});

test('failed requests emit PostModelRequest once and preserve the original error if its hook fails', async t => {
  const options = await fixture(t); let requests = 0; const failures = [];
  options.profile.maxRetries = 0;
  options.hooks = [hook('PreModelRequest'), hook('PostModelRequest'), hook('PostModelRequest', 'node fail.cjs'), hook('TaskError')];
  await assert.rejects(runAgent({ ...options, onHook: event => { options.onHook(event); if (event.error) failures.push(event.error); }, fetcher: async () => { requests++; return Response.json({ error: { message: 'Fixture unauthorized' } }, { status: 401 }); } }), /Fixture unauthorized/);
  assert.equal(requests, 1); assert.equal(failures.length, 1);
  assert.deepEqual(options.events.map(event => event.event), ['PreModelRequest', 'PostModelRequest', 'TaskError']);
  assert.equal(options.events[1].status, 'error'); assert.match(options.events[1].error, /Fixture unauthorized/);
});

test('a failed pre-request hook prevents inference and a failed post-request hook prevents tool execution', async t => {
  for (const event of ['PreModelRequest', 'PostModelRequest']) {
    const options = await fixture(t); let requests = 0;
    await assert.rejects(runAgent({ ...options, hooks: [hook(event, 'node fail.cjs')], fetcher: async () => { requests++; return Response.json(answer('responses', { tool: { name: 'write_file', arguments: { path: 'blocked.txt', content: 'must not write' } } })); } }), /Hook exited 7/);
    assert.equal(requests, event === 'PreModelRequest' ? 0 : 1);
    await assert.rejects(readFile(join(options.cwd, 'blocked.txt')), { code: 'ENOENT' });
    if (event === 'PostModelRequest') {
      assert.equal(options.session.history.filter(turn => turn.role === 'assistant').length, 1);
      const result = options.session.history.at(-1); assert.equal(result.role, 'tool'); assert.equal(result.isError, true);
      assert.match(result.text, /Hook exited 7/); assert.ok(options.session.usage.input > 0);
    }
  }
});

test('permission hooks precede approval without recursively invoking themselves or granting access', async t => {
  const options = await fixture(t); let requests = 0; const approvals = [];
  await runAgent({ ...options, mode: 'ask', hooks: [hook('PermissionRequest')], approve: async kind => { approvals.push(kind); return kind === 'shell'; }, fetcher: async () => Response.json(answer('responses', ++requests === 1 ? { tool: { name: 'write_file', arguments: { path: 'denied.txt', content: 'denied' } } } : { text: 'Permission denied' })) });
  assert.deepEqual(approvals, ['shell', 'write']);
  assert.equal(options.events.length, 1); assert.equal(options.events[0].kind, 'write');
  assert.equal(options.session.history.find(turn => turn.role === 'tool').isError, true);
  await assert.rejects(readFile(join(options.cwd, 'denied.txt')), { code: 'ENOENT' });
});

test('manual compaction has its own hooks and model events without task-start or stop events', async t => {
  const options = await fixture(t);
  options.session.history = [{ role: 'user', text: 'Historical details. '.repeat(1000) }, { role: 'assistant', text: 'Previous response' }, { role: 'user', text: 'Latest request' }];
  options.hooks = ['PreCompact', 'PostCompact', 'PreModelRequest', 'PostModelRequest', 'TaskStart', 'Stop'].map(event => hook(event));
  await runAgent({ ...options, compactOnly: true, fetcher: async () => Response.json(answer('responses', { text: 'Retain the latest request and prior decisions.' })) });
  assert.equal(options.events[0].event, 'PreCompact'); assert.equal(options.events.at(-1).event, 'PostCompact');
  assert.ok(options.events.filter(event => event.event === 'PreModelRequest').every(event => event.purpose === 'compaction'));
  assert.ok(!options.events.some(event => ['TaskStart', 'Stop'].includes(event.event)));
  assert.equal(options.session.compactions.length, 1); assert.equal(options.events.at(-1).trigger, 'manual');
  assert.ok(options.events.at(-1).after.used < options.events[0].before.used);
  options.events.length = 0; options.session.history = [];
  await runAgent({ ...options, compactOnly: true, fetcher: async () => assert.fail('Empty compaction made a model request') });
  assert.equal(options.events.length, 0);
});

test('steering messages run UserPromptSubmit before being used by the next request', async t => {
  const options = await fixture(t), steering = []; let requests = 0;
  await runAgent({ ...options, prompt: 'Initial message', hooks: [hook('UserPromptSubmit')], takeSteering: () => steering.splice(0), fetcher: async (_, request) => {
    if (++requests === 1) steering.push({ text: 'Updated instructions' });
    else { assert.equal(options.events.length, 2); assert.match(request.body, /Updated instructions/); }
    return Response.json(answer('responses', { text: 'Response' }));
  } });
  assert.deepEqual(options.events.map(event => [event.prompt, event.source]), [['Initial message', 'message'], ['Updated instructions', 'steering']]);
});

test('cancellation runs PostModelRequest and Interrupt with fresh signals and retains cancelled state', async t => {
  const options = await fixture(t), controller = new AbortController();
  await assert.rejects(runAgent({ ...options, signal: controller.signal, hooks: ['PostModelRequest', 'Interrupt', 'TaskError', 'Stop'].map(event => hook(event)), fetcher: async () => { controller.abort(new Error('Cancelled fixture')); throw controller.signal.reason; } }), /Cancelled fixture/);
  assert.deepEqual(options.events.map(event => event.event), ['PostModelRequest', 'Interrupt']);
  assert.equal(options.events[0].status, 'cancelled'); assert.equal(options.session.run.status, 'cancelled');
});

test('interrupt hooks cannot request new approvals after cancellation or bypass current permissions', async t => {
  const options = await fixture(t), controller = new AbortController(); let approvals = 0;
  await assert.rejects(runAgent({ ...options, mode: 'ask', approve: async () => { approvals++; return true; }, signal: controller.signal, hooks: [hook('Interrupt')], fetcher: async () => { controller.abort(new Error('Stopped')); throw controller.signal.reason; } }), /Stopped/);
  assert.equal(approvals, 0); assert.equal(options.events.length, 0);
});

test('subagent lifecycle hooks run in the parent without enabling child shell access or delegation', async t => {
  const options = await fixture(t); options.session.subagentPermission = 'read-only'; let parent = 0, child = 0;
  await runAgent({ ...options, hooks: ['SubagentStart', 'SubagentStop'].map(event => hook(event)), fetcher: async (_, request) => {
    if (request.body.includes('Subagent task from the parent agent')) { child++; assert.ok(!request.body.includes('"name":"spawn_agent"')); return Response.json(answer('responses', { text: 'Verified a finding' })); }
    parent++;
    return Response.json(answer('responses', parent === 1 ? { tool: { name: 'spawn_agent', arguments: { name: 'Reviewer', task: 'Inspect the files' } } } : parent === 2 ? { tool: { name: 'wait_agent', arguments: { id: options.session.subagents[0].id } } } : { text: 'Integrated the findings' }));
  } });
  assert.equal(child, 1); assert.deepEqual(options.events.map(event => event.event), ['SubagentStart', 'SubagentStop']);
  assert.equal(options.events[1].subagent.status, 'complete'); assert.equal(options.events[0].subagent.id, options.session.subagents[0].id);
});

test('Plan mode suppresses configured shell hooks even with full access', async t => {
  const options = await fixture(t); options.session.taskMode = 'plan';
  await runAgent({ ...options, prompt: 'Plan the work', hooks: HOOK_CATALOG.map(item => hook(item.name)), fetcher: async () => Response.json(answer('responses', { text: 'A plan' })) });
  assert.equal(options.events.length, 0);
});

test('rejecting a submitted prompt prevents model requests and MCP startup', async t => {
  const options = await fixture(t); let connections = 0;
  await assert.rejects(runAgent({ ...options, prompt: 'Do work', hooks: [hook('UserPromptSubmit', 'node fail.cjs')], mcp: { definitions: [], has: () => false, connect: async () => { connections++; } }, fetcher: async () => assert.fail('Blocked prompt reached the provider') }), /Hook exited 7/);
  assert.equal(connections, 0); assert.equal(options.session.history[0].text, 'Do work'); assert.equal(options.session.run.status, 'error');
});

test('parent cancellation emits SubagentStop with cancelled state and preserves delegation boundaries', async t => {
  const options = await fixture(t), controller = new AbortController(); options.session.subagentPermission = 'read-only'; let parent = 0;
  await assert.rejects(runAgent({ ...options, signal: controller.signal, hooks: ['SubagentStart', 'SubagentStop', 'Interrupt'].map(event => hook(event)), fetcher: async (_, request) => {
    if (request.body.includes('Subagent task from the parent agent')) { controller.abort(new Error('Parent cancelled')); throw controller.signal.reason; }
    return Response.json(answer('responses', ++parent === 1 ? { tool: { name: 'spawn_agent', arguments: { name: 'Reviewer', task: 'Inspect the files' } } } : { tool: { name: 'wait_agent', arguments: { id: options.session.subagents[0].id } } }));
  } }), /Parent cancelled/);
  const stopped = options.events.find(event => event.event === 'SubagentStop');
  assert.equal(stopped.subagent.status, 'cancelled'); assert.equal(options.session.subagents[0].status, 'cancelled');
  assert.equal(options.session.run.status, 'cancelled');
});

test('automatic compaction emits events only when context is actually summarized', async t => {
  const options = await fixture(t); options.profile.contextWindow = 12000; options.profile.maxTokens = 1000;
  options.session.history = [{ role: 'user', text: 'Historical context. '.repeat(2200) }, { role: 'assistant', text: 'Prior response' }, { role: 'user', text: 'Finish the task' }];
  let requests = 0;
  await runAgent({ ...options, hooks: ['PreCompact', 'PostCompact', 'PreModelRequest', 'PostModelRequest'].map(event => hook(event)), fetcher: async () => Response.json(answer('responses', { text: ++requests === 1 ? 'A concise summary of prior work.' : 'Task complete' })) });
  const before = options.events.find(event => event.event === 'PreCompact'), after = options.events.find(event => event.event === 'PostCompact');
  assert.equal(before.trigger, 'automatic'); assert.equal(after.trigger, 'automatic');
  assert.equal(options.session.compactions.length, 1);
  assert.ok(options.events.some(event => event.event === 'PreModelRequest' && event.purpose === 'compaction'));
  assert.ok(options.events.some(event => event.event === 'PreModelRequest' && event.purpose === 'task'));
});

test('compaction hook failures preserve history before summarizing and preserve committed summaries afterward', async t => {
  for (const event of ['PreCompact', 'PostCompact']) {
    const options = await fixture(t); let requests = 0;
    options.session.history = [{ role: 'user', text: 'History. '.repeat(2000) }, { role: 'assistant', text: 'Latest response' }];
    const original = structuredClone(options.session.history);
    await assert.rejects(runAgent({ ...options, compactOnly: true, hooks: [hook(event, 'node fail.cjs')], fetcher: async () => { requests++; return Response.json(answer('responses', { text: 'Preserved handoff summary' })); } }), /Hook exited 7/);
    assert.equal(requests > 0, event === 'PostCompact');
    if (event === 'PreCompact') assert.deepEqual(options.session.history, original);
    else { assert.equal(options.session.compactions.length, 1); assert.deepEqual(options.session.compactions[0].history, original.slice(0, options.session.compactions[0].history.length)); }
  }
});

test('subagent hook errors are recorded and a failed start hook prevents child inference', async t => {
  const options = await fixture(t); options.session.subagentPermission = 'read-only'; let parent = 0, child = 0;
  await runAgent({ ...options, hooks: [hook('SubagentStart', 'node fail.cjs'), hook('SubagentStop')], fetcher: async (_, request) => {
    if (request.body.includes('Subagent task from the parent agent')) { child++; return Response.json(answer('responses')); }
    return Response.json(answer('responses', ++parent === 1 ? { tool: { name: 'spawn_agent', arguments: { name: 'Blocked', task: 'Inspect the files' } } } : { text: 'Stopped child' }));
  } });
  assert.equal(child, 0); assert.equal(options.session.subagents[0].status, 'error');
  assert.match(options.session.subagents[0].error, /Hook exited 7/);
  assert.deepEqual(options.events.map(event => event.event), ['SubagentStop']);
  assert.equal(options.events[0].subagent.status, 'error');
});
