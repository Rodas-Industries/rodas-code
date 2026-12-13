import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BackgroundTasks } from '../src/background.mjs';
import { runCommand } from '../src/tools.mjs';
import { runAgent } from '../src/agent.mjs';
import { newSession } from '../src/session.mjs';
import { workspace, answer } from './helpers.mjs';

test('background starts immediately, preserves results, and reports each completion once', async () => {
  const tasks = new BackgroundTasks();
  let finish;
  const result = tasks.start('search_files', () => new Promise(resolve => { finish = resolve; }));
  const { id, status } = JSON.parse(result.text);
  assert.equal(status, 'running');
  await Promise.resolve();
  assert.equal(tasks.pending.length, 1);
  assert.deepEqual(tasks.takeReports(), []);
  finish({ text: 'found', isError: false });
  const completed = await tasks.execute('background_status', { task_id: id, wait_ms: 1000 });
  assert.equal(JSON.parse(completed.text).result.text, 'found');
  assert.equal(tasks.takeReports().length, 1);
  assert.deepEqual(tasks.takeReports(), []);
  assert.equal(tasks.pending.length, 0);
  await tasks.close();
});

test('background failures, bounded output, validation and task isolation', async () => {
  const tasks = new BackgroundTasks();
  const failed = JSON.parse(tasks.start('web_search', async () => { throw new Error('search failed'); }).text);
  const large = JSON.parse(tasks.start('read_file', async () => ({ text: 'a'.repeat(40000), isError: false })).text);
  await tasks.execute('background_status', { task_id: failed.id, wait_ms: 1000 });
  await tasks.execute('background_status', { task_id: large.id, wait_ms: 1000 });
  assert.equal(tasks.tasks.get(failed.id).status, 'failed');
  assert.equal(tasks.tasks.get(large.id).result.text.length, 24000);
  const other = new BackgroundTasks();
  await assert.rejects(other.execute('background_status', { task_id: failed.id, wait_ms: 0 }), /Unknown/);
  await assert.rejects(tasks.execute('background_status', { task_id: '', wait_ms: -1 }), /wait_ms/);
  await assert.rejects(tasks.execute('cancel_background', { task_id: '' }), /Select/);
  await tasks.close();
  await other.close();
});

test('cancellation and turn cleanup abort jobs without unhandled rejections', async () => {
  const tasks = new BackgroundTasks({ limit: 1 });
  const run = signal => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  const task = JSON.parse(tasks.start('run_command', run).text);
  assert.throws(() => tasks.start('read_file', run), /limit/);
  await Promise.resolve();
  await tasks.execute('cancel_background', { task_id: task.id });
  assert.equal(tasks.tasks.get(task.id).status, 'cancelled');
  const next = JSON.parse(tasks.start('run_command', run).text);
  await Promise.resolve();
  await tasks.close();
  assert.equal(tasks.tasks.get(next.id).status, 'cancelled');
  assert.throws(() => tasks.start('read_file', run), /closed/);
});

test('parent cancellation interrupts status waiting and cancels jobs', async () => {
  const controller = new AbortController();
  const tasks = new BackgroundTasks({ signal: controller.signal });
  const task = JSON.parse(tasks.start('search_files', signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))).text);
  await Promise.resolve();
  const waiting = tasks.execute('background_status', { task_id: task.id, wait_ms: 10000 });
  controller.abort(new Error('Stopped'));
  await assert.rejects(waiting, /Stopped/);
  await tasks.close();
  assert.equal(tasks.tasks.get(task.id).status, 'cancelled');
});

test('running commands expose incremental output and cancellation stops the process', async t => {
  const cwd = await workspace(t);
  const tasks = new BackgroundTasks();
  t.after(() => tasks.close());
  const command = process.platform === 'win32' ? 'Write-Output ready; Start-Sleep -Seconds 60' : 'echo ready; sleep 60';
  const { id } = JSON.parse(tasks.start('run_command', (signal, onOutput) => runCommand(command, { cwd, signal, onOutput, timeout: 120000 })).text);
  const deadline = Date.now() + 10000;
  while (!tasks.tasks.get(id).output?.includes('ready') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  const status = JSON.parse((await tasks.execute('background_status', { task_id: id, wait_ms: 0 })).text);
  assert.equal(status.status, 'running');
  assert.match(status.output, /ready/);
  await tasks.execute('cancel_background', { task_id: id });
  assert.equal(tasks.tasks.get(id).status, 'cancelled');
  assert.match(tasks.tasks.get(id).result.text, /cancelled/);
});

function fixture(t, tool, args, extra = {}) {
  return workspace(t).then(cwd => {
    const profile = { name: 'background', protocol: 'responses', model: 'fixture', baseUrl: 'http://fixture', maxRetries: 0 };
    const session = newSession(profile, cwd);
    session.rtk = { offered: true };
    let requests = 0;
    const payloads = [];
    return { session, payloads, run: () => runAgent({
      profile, session, cwd, prompt: 'Do independent work', mode: 'full-access', persist: async () => {},
      fetcher: async (_, options) => {
        payloads.push(JSON.parse(options.body));
        requests++;
        return Response.json(answer('responses', requests === 1 ? { tool: { name: 'start_background', arguments: { tool, arguments_json: JSON.stringify(args) } } } : { text: 'Finished.' }));
      },
      ...extra,
    }) };
  });
}

test('agent collects background command output before finishing and preserves nonzero exits', async t => {
  const f = await fixture(t, 'run_command', { command: 'echo background-output; exit 7', timeout_ms: 30000 });
  await f.run();
  const report = f.session.history.find(turn => turn.source === 'harness' && turn.text.includes('Background tool results'));
  assert.match(report.text, /background-output/);
  assert.match(report.text, /exit 7/);
  assert.match(report.text, /failed/);
  assert.ok(f.payloads.length >= 3);
});

test('agent denies background edits, shell in Plan and shell permission rejection', async t => {
  for (const options of [
    { tool: 'write_file', args: { path: 'no.txt', content: 'bad' } },
    { tool: 'run_command', args: { command: 'echo bad', timeout_ms: 1000 }, extra: { mode: 'ask', approve: async () => false } },
    { tool: 'run_command', args: { command: 'echo bad', timeout_ms: 1000 }, plan: true },
  ]) {
    const f = await fixture(t, options.tool, options.args, options.extra);
    if (options.plan) f.session.taskMode = 'plan';
    await f.run();
    assert.equal(f.session.history.find(turn => turn.role === 'tool').isError, true);
    assert.ok(!f.session.history.some(turn => turn.text?.includes('Background tool results')));
  }
});

test('MCP permission is resolved before background execution and results return at a boundary', async t => {
  let approvals = 0;
  let started = false;
  let release;
  const mcp = {
    definitions: [{ name: 'mcp_fixture_search', description: 'Search', parameters: { type: 'object', properties: {}, required: [] } }],
    has: name => name === 'mcp_fixture_search',
    connect: async () => {},
    execute: async (_, args, { signal, permit }) => {
      await permit('mcp', 'fixture');
      started = true;
      await new Promise(resolve => { release = resolve; signal.addEventListener('abort', resolve, { once: true }); });
      return { text: 'MCP finished', isError: false };
    },
  };
  const f = await fixture(t, 'mcp_fixture_search', {}, {
    mcp, mode: 'ask', approve: async () => { approvals++; assert.equal(started, false); return true; },
    onResult: async call => { if (call.name === 'start_background') setTimeout(() => release(), 20); },
  });
  await f.run();
  assert.equal(approvals, 1);
  assert.ok(f.session.history.some(turn => turn.source === 'harness' && turn.text.includes('MCP finished')));
});

test('agent executes an independent step before a background MCP call completes', async t => {
  let release;
  let completed = false;
  let requests = 0;
  const mcp = {
    definitions: [{ name: 'mcp_slow', description: 'Slow tool', parameters: { type: 'object', properties: {}, required: [] } }],
    has: name => name === 'mcp_slow',
    connect: async () => {},
    execute: async () => {
      await new Promise(resolve => { release = resolve; });
      completed = true;
      return { text: 'slow-result', isError: false };
    },
  };
  const f = await fixture(t, 'mcp_slow', {}, {
    mcp,
    fetcher: async () => {
      requests++;
      const tool = requests === 1 ? { name: 'start_background', arguments: { tool: 'mcp_slow', arguments_json: '{}' } } : requests === 2 ? { name: 'list_files', arguments: { path: '.', recursive: false } } : null;
      if (requests === 2) assert.equal(completed, false);
      return Response.json(answer('responses', tool ? { tool } : { text: 'Done.' }));
    },
    onResult: call => {
      if (call.name === 'list_files') {
        assert.equal(completed, false);
        release();
      }
    },
  });
  await f.run();
  assert.equal(completed, true);
  assert.ok(f.session.history.some(turn => turn.backgroundReports?.[0]?.result.text === 'slow-result'));
});
