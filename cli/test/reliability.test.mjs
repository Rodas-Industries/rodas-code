import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { runAgent, systemPrompt } from '../src/agent.mjs';
import { newSession, switchSessionProfile, saveSession, loadSession } from '../src/session.mjs';
import { manageGoal, updateGoal, validateGoal } from '../src/goals.mjs';
import { HookRunner, runHook, manageHooks, loadHooks } from '../src/hooks.mjs';
import { compactSession } from '../src/context.mjs';
import { workspace, answer } from './helpers.mjs';
const profile = protocol => ({ name: 'fixture', model: 'fixture', protocol, baseUrl: 'http://fixture' });
const persist = async () => {};
async function home(t) { const previous = process.env.RODAS_HOME; process.env.RODAS_HOME = await workspace(t); t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; }); }
const hook = (event, command) => ({ event, command, enabled: true, timeoutMs: 15000 });

for (const protocol of ['messages', 'responses', 'chat-completions']) {
  test(protocol + ': goal continues and completes through a native tool', async t => {
    const cwd = await workspace(t), p = profile(protocol), session = newSession(p, cwd); manageGoal(session, 'Verify the project'); let requests = 0;
    await runAgent({ cwd, profile: p, session, hooks: [], persist, fetcher: async (_, options) => {
      if (requests < 2) assert.match(options.body, /Active user goal/); assert.match(options.body, /update_goal/);
      requests++;
      return Response.json(answer(protocol, requests === 2 ? { tool: { name: 'update_goal', arguments: { status: 'complete', progress: 'Verified tests passed.' } } } : { text: 'Progress ' + requests }));
    } });
    assert.equal(requests, 3); assert.equal(session.goal.status, 'complete'); assert.equal(session.goal.turns, 1);
    assert.equal(session.history.filter(turn => turn.role === 'tool').length, 1);
  });
  test(protocol + ': failing pre-tool hook blocks writes and pairs the whole batch', async t => {
    const cwd = await workspace(t), p = profile(protocol), session = newSession(p, cwd);
    const data = answer(protocol, { tool: { name: 'write_file', arguments: { path: 'blocked.txt', content: 'bad' } } });
    if (protocol === 'responses') data.output.push({ ...data.output[0], call_id: 'tool_2' });
    else if (protocol === 'messages') data.content.push({ ...data.content[0], id: 'tool_2' });
    else data.choices[0].message.tool_calls.push({ ...data.choices[0].message.tool_calls[0], id: 'tool_2' });
    let saved;
    await assert.rejects(runAgent({ cwd, profile: p, session, mode: 'full-access', hooks: [hook('tool.before', 'node -e "process.exit(7)"')], persist: async s => { saved = structuredClone(s); }, fetcher: async () => Response.json(data) }), /Hook exited 7/);
    await assert.rejects(readFile(join(cwd, 'blocked.txt')), { code: 'ENOENT' });
    assert.equal(saved.history.filter(turn => turn.role === 'tool').length, 2);
    assert.ok(saved.history.filter(turn => turn.role === 'tool').every(turn => turn.isError));
  });
  test(protocol + ': unexpected external tool exceptions remain resumable', async t => {
    const cwd = await workspace(t), p = profile(protocol), session = newSession(p, cwd);
    const mcp = { definitions: [], connect: async () => {}, has: () => true, execute: async () => { throw new Error('External tool disconnected'); } };
    await assert.rejects(runAgent({ cwd, profile: p, session, mcp, hooks: [], persist, fetcher: async () => Response.json(answer(protocol, { tool: { name: 'external', arguments: {} } })) }), /External tool disconnected/);
    assert.equal(session.history.at(-1).role, 'tool'); assert.equal(session.history.at(-1).isError, true);
    await runAgent({ cwd, profile: p, session, hooks: [], persist, fetcher: async () => Response.json(answer(protocol)) });
  });
}
test('goal lifecycle validates state and preserves it across provider changes and disk resume', async t => {
  await home(t); const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd);
  manageGoal(session, 'A long objective'); updateGoal(session, { status: 'active', progress: 'First step done' });
  manageGoal(session, 'pause', { running: true }); assert.equal(session.goal.status, 'paused');
  manageGoal(session, 'resume'); session.permission = 'auto-edit';
  const switched = switchSessionProfile(session, profile('messages')); await saveSession(switched);
  const loaded = await loadSession(session.id, profile('messages'), cwd);
  assert.deepEqual(loaded.goal, session.goal); assert.equal(loaded.permission, 'auto-edit');
  assert.throws(() => manageGoal(session, 'Replace it', { running: true }), /idle/);
  assert.equal(updateGoal(session, { status: 'complete', progress: '' }).isError, true);
  assert.throws(() => validateGoal({ ...session.goal, maxTurns: Infinity }), /Invalid/);
  manageGoal(session, 'clear'); assert.equal(session.goal, undefined);
});
test('goal text-only loops are bounded and pause with a saved reason', async t => {
  const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd); manageGoal(session, 'Long task'); session.goal.maxTurns = 2; let requests = 0;
  await runAgent({ cwd, profile: p, session, hooks: [], persist, fetcher: async () => { requests++; return Response.json(answer('responses')); } });
  assert.equal(requests, 3); assert.equal(session.goal.status, 'paused'); assert.match(session.goal.progress, /limit reached/);
});
test('pausing a goal during generation prevents automatic continuation', async t => {
  const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd); manageGoal(session, 'Long task'); let requests = 0;
  await runAgent({ cwd, profile: p, session, hooks: [], persist, fetcher: async () => { requests++; manageGoal(session, 'pause', { running: true }); return Response.json(answer('responses')); } });
  assert.equal(requests, 1); assert.equal(session.goal.status, 'paused');
});
test('hooks deliver JSON stdin and run lifecycle events in order', async t => {
  const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd), events = [];
  await writeFile(join(cwd, 'hook.cjs'), 'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>console.log(JSON.parse(s).event));');
  let requests = 0;
  await runAgent({ cwd, profile: p, session, mode: 'full-access', persist, hooks: ['task.start', 'tool.before', 'tool.after', 'task.end'].map(event => hook(event, 'node hook.cjs')), onHook: event => events.push([event.event, event.output.trim()]), fetcher: async () => Response.json(answer('responses', ++requests === 1 ? { tool: { name: 'list_files', arguments: { path: '.', recursive: false } } } : {})) });
  assert.deepEqual(events, ['task.start', 'tool.before', 'tool.after', 'task.end'].map(event => [event, event]));
});
for (const mode of ['ask', 'read-only', 'auto-edit']) test('hooks respect ' + mode + ' shell permissions', async t => {
  const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd); let requests = 0;
  await assert.rejects(runAgent({ cwd, profile: p, session, mode, approve: async () => false, hooks: [hook('task.start', 'node -e "process.exit(0)"')], persist, fetcher: async () => { requests++; return Response.json(answer('responses')); } }), /denied/);
  assert.equal(requests, 0);
});
test('hooks timeout and cancellation terminate long commands', async t => {
  const cwd = await workspace(t);
  await assert.rejects(runHook('node -e "setInterval(()=>{},1000)"', {}, { cwd, timeoutMs: 200 }), /timed out/);
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(new Error('Stopped fixture')), 200);
  try { await assert.rejects(runHook('node -e "setInterval(()=>{},1000)"', {}, { cwd, signal: controller.signal }), /Stopped fixture/); } finally { clearTimeout(timer); }
});
test('hook output is bounded and nonzero exits fail visibly', async t => {
  const cwd = await workspace(t);
  await assert.rejects(runHook('node -e "console.log(\'x\'.repeat(70000))"', {}, { cwd }), /64 KB/);
  await assert.rejects(runHook('node -e "process.exit(4)"', {}, { cwd }), /exited 4/);
});
test('disabled hooks are skipped and task errors retain the original failure', async t => {
  const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd), events = [];
  const runner = new HookRunner({ cwd, hooks: [{ ...hook('task.start', 'bad command'), enabled: false }], permit: async () => assert.fail('Disabled hook requested permission') });
  await runner.emit('task.start', {});
  await assert.rejects(runAgent({ cwd, profile: p, session, mode: 'full-access', hooks: [hook('task.error', 'node -e "process.exit(9)"')], onHook: event => events.push(event), persist, fetcher: async () => Response.json(answer('responses', { truncated: true })) }), /token limit/);
  assert.ok(events.some(event => /exited 9/.test(event.error)));
});
test('hook management preserves quoted whitespace and validates persisted settings', async t => {
  await home(t);
  await manageHooks('add task.end node -e "console.log(\'a  b\')"');
  assert.match((await loadHooks()).hooks[0].command, /a  b/);
  await manageHooks('disable 1'); assert.equal((await loadHooks()).hooks[0].enabled, false);
  await manageHooks('enable 1'); assert.equal((await loadHooks()).hooks[0].enabled, true);
  await assert.rejects(manageHooks('remove 0'), /number/);
  await manageHooks('remove 1'); assert.equal((await loadHooks()).hooks.length, 0);
});
for (const mode of ['ask', 'read-only', 'auto-edit', 'full-access']) test('system instructions match ' + mode, async t => {
  const prompt = await systemPrompt(await workspace(t), { mode }); assert.match(prompt, new RegExp('Permission mode: ' + mode));
  if (mode === 'full-access') { assert.match(prompt, /permitted without approval/); assert.doesNotMatch(prompt, /Shell execution requires approval/); }
});
test('workspace instruction status follows root creation, edits and deletion without speculative reads', async t => {
  const cwd = await workspace(t), file = join(cwd, 'AGENTS.md');
  const missing = await systemPrompt(cwd);
  assert.match(missing, /No root AGENTS\.md exists.*Do not attempt to read it/);
  assert.match(missing, /Before reading a nested AGENTS\.md, discover that it exists by listing the relevant directory/);
  assert.doesNotMatch(missing, /Workspace instructions \(AGENTS\.md\):/);
  await writeFile(file, 'Use the fixture validation command.');
  const loaded = await systemPrompt(cwd);
  assert.match(loaded, /Root AGENTS\.md is already loaded.*Do not read it again/);
  assert.match(loaded, /Workspace instructions \(AGENTS\.md\):\nUse the fixture validation command[.]/);
  assert.doesNotMatch(loaded, /No root AGENTS\.md exists/);
  await writeFile(file, 'Use the updated validation command.');
  const updated = await systemPrompt(cwd);
  assert.match(updated, /Use the updated validation command/);
  assert.doesNotMatch(updated, /Use the fixture validation command/);
  await rm(file);
  const removed = await systemPrompt(cwd);
  assert.match(removed, /No root AGENTS\.md exists/);
  assert.doesNotMatch(removed, /Use the updated validation command/);
});

test('invalid workspace instruction files fail visibly instead of being treated as missing', async t => {
  const directory = await workspace(t), oversized = await workspace(t);
  await mkdir(join(directory, 'AGENTS.md'));
  await assert.rejects(systemPrompt(directory), /Expected a text file/);
  await writeFile(join(oversized, 'AGENTS.md'), 'x'.repeat(64001));
  await assert.rejects(systemPrompt(oversized), /AGENTS\.md exceeds 64 KB/);
});

test('overlapping session saves commit in order without losing newer permissions or goals', async t => {
  await home(t); const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd), saves = [];
  for (let index = 0; index < 30; index++) {
    session.title = 'Revision ' + index; session.permission = index % 2 ? 'auto-edit' : 'ask';
    manageGoal(session, 'Objective ' + index); saves.push(saveSession(session));
  }
  await Promise.all(saves); const restored = await loadSession(session.id, p, cwd);
  assert.equal(restored.title, 'Revision 29'); assert.equal(restored.permission, 'auto-edit'); assert.equal(restored.goal.objective, 'Objective 29');
});
test('compaction retains the goal and its progress separately from archived context', async t => {
  const cwd = await workspace(t), p = { ...profile('responses'), contextWindow: 16384, maxTokens: 1024 }, session = newSession(p, cwd);
  manageGoal(session, 'Finish and verify'); updateGoal(session, { status: 'active', progress: 'Implementation done; tests pending.' }); const goal = structuredClone(session.goal);
  session.history = [{ role: 'user', text: 'Original task ' + 'context '.repeat(3000) }, { role: 'assistant', text: 'Progress.' }, { role: 'user', text: 'Verify it now.' }];
  await compactSession({ profile: p, session, force: true, persist, fetcher: async () => Response.json(answer('responses', { text: 'Implementation is done; verify tests.' })) });
  assert.deepEqual(session.goal, goal); assert.equal(session.compactions.length, 1);
});
test('cancellation pauses a goal and saves completed tool work before resuming', async t => {
  const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd), controller = new AbortController(); manageGoal(session, 'Long task'); let saved;
  await assert.rejects(runAgent({ cwd, profile: p, session, hooks: [], signal: controller.signal, persist: async s => { saved = structuredClone(s); }, onResult: () => controller.abort(new Error('Cancelled')), fetcher: async () => Response.json(answer('responses', { tool: { name: 'list_files', arguments: { path: '.', recursive: false } } })) }), /Cancelled/);
  assert.equal(saved.goal.status, 'paused'); assert.equal(saved.history.at(-1).role, 'tool');
});
test('post-tool hook failures preserve an actual successful edit and skip remaining calls', async t => {
  const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd);
  const data = answer('responses', { tool: { name: 'write_file', arguments: { path: 'created.txt', content: 'saved' } } });
  data.output.push({ ...data.output[0], call_id: 'tool_2', arguments: JSON.stringify({ path: 'skipped.txt', content: 'bad' }) });
  await assert.rejects(runAgent({ cwd, profile: p, session, mode: 'full-access', hooks: [hook('tool.after', 'node -e "process.exit(3)"')], persist, fetcher: async () => Response.json(data) }), /exited 3/);
  assert.equal(await readFile(join(cwd, 'created.txt'), 'utf8'), 'saved'); await assert.rejects(readFile(join(cwd, 'skipped.txt')), { code: 'ENOENT' });
  const results = session.history.filter(turn => turn.role === 'tool'); assert.ok(results[0].change); assert.equal(results[1].isError, true);
});
