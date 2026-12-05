import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir, stat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { runAgent } from '../src/agent.mjs';
import { WorkspaceTools } from '../src/tools.mjs';
import { newSession, saveSession, loadSession, forkSession, sessionMarkdown } from '../src/session.mjs';
import { CheckpointStore, atomicText } from '../src/checkpoints.mjs';
import { recoverSession } from '../src/recovery.mjs';
import { normalize } from '../src/providers.mjs';
import { choosePermission } from '../src/permissions.mjs';
import { SessionLeases } from '../src/session-lock.mjs';
import { updatePlan, managePlan, planSummary } from '../src/plan.mjs';
import { askUser } from '../src/questions.mjs';
import { workspace, answer } from './helpers.mjs';
const profile = protocol => ({ name: 'fixture', model: 'test', protocol, baseUrl: 'http://fixture/v1' });
const persist = async () => {};
async function home(t) { const before = process.env.RODAS_HOME; process.env.RODAS_HOME = await workspace(t); t.after(() => before === undefined ? delete process.env.RODAS_HOME : process.env.RODAS_HOME = before); }
for (const protocol of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) {
  test(protocol + ': a killed process recovers an uncertain edit and its undo snapshot', { timeout: 20000 }, async t => {
    await home(t); const cwd = await workspace(t), p = profile(protocol);
    await writeFile(join(cwd, 'file.txt'), 'before');
    const code = [
      'import { runAgent } from ' + JSON.stringify(new URL('../src/agent.mjs', import.meta.url).href) + ';',
      'import { newSession, saveSession } from ' + JSON.stringify(new URL('../src/session.mjs', import.meta.url).href) + ';',
      'import { SessionLeases } from ' + JSON.stringify(new URL('../src/session-lock.mjs', import.meta.url).href) + ';',
      'const profile = ' + JSON.stringify(p) + ', cwd = ' + JSON.stringify(cwd) + ';',
      'const session = newSession(profile, cwd); const leases = new SessionLeases(); await leases.acquire(session.id);',
      'setInterval(() => {}, 1000);',
      'await runAgent({ profile, cwd, session, mode: "auto-edit", hooks: [],',
      'fetcher: async () => Response.json(' + JSON.stringify(answer(protocol, { tool: { name: 'write_file', arguments: { path: 'file.txt', content: 'after' } } })) + '),',
      'persist: async state => { if (state.history.at(-1)?.role === "tool") { process.send({ id: state.id }); await new Promise(() => {}); } await saveSession(state); } });',
    ].join('\n');
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env }, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let errors = ''; child.stderr.on('data', data => { errors += data; }); t.after(() => child.kill('SIGKILL'));
    const closed = once(child, 'close');
    const notification = await Promise.race([once(child, 'message'), closed.then(() => { throw new Error('Crash fixture exited early: ' + errors); })]);
    child.kill('SIGKILL'); await closed;
    const leases = new SessionLeases(); t.after(() => leases.close());
    const recovered = await loadSession(notification[0].id, p, cwd, { leases });
    assert.equal(recovered.history.at(-1).recovered, true); assert.equal(recovered.run.status, 'interrupted');
    assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), 'after');
    await new CheckpointStore({ cwd, session: recovered, persist: saveSession }).undo(new WorkspaceTools({ cwd, mode: 'auto-edit' }));
    assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), 'before');
  });
  test(protocol + ': recovery pairs interrupted calls without replaying side effects', async t => {
    await home(t); const cwd = await workspace(t), p = profile(protocol), session = newSession(p, cwd);
    const data = normalize(protocol, answer(protocol, { tool: { name: 'write_file', arguments: { path: 'file.txt', content: 'new' } } }));
    session.history = [{ role: 'user', text: 'Write a file' }, { role: 'assistant', text: data.text, native: data.native }]; session.run = { status: 'running' };
    session.subagents = [{ id: randomUUID(), name: 'Child', task: 'Inspect', status: 'running' }];
    await saveSession(session); const recovered = await loadSession(session.id, p, cwd);
    assert.equal(recovered.history.at(-1).role, 'tool'); assert.equal(recovered.history.at(-1).recovered, true); assert.match(recovered.history.at(-1).text, /may have taken effect/);
    assert.equal(recovered.run.status, 'interrupted'); assert.equal(recovered.subagents[0].status, 'interrupted');
    assert.equal(recoverSession(recovered), 0); await assert.rejects(readFile(join(cwd, 'file.txt')), { code: 'ENOENT' });
  });
  test(protocol + ': accepted calls are durable before execution and results before the next tool', async t => {
    const cwd = await workspace(t), p = profile(protocol), session = newSession(p, cwd), snapshots = [];
    let requests = 0;
    await runAgent({ cwd, profile: p, session, mode: 'auto-edit', hooks: [], persist: async state => snapshots.push(structuredClone(state)), onTool: () => { const last = snapshots.at(-1); assert.equal(last.history.at(-1).role, 'assistant'); }, fetcher: async () => Response.json(answer(protocol, ++requests === 1 ? { tool: { name: 'write_file', arguments: { path: 'file.txt', content: 'created' } } } : { text: 'Created.' })) });
    assert.ok(snapshots.some(snapshot => snapshot.history.at(-1)?.role === 'tool')); assert.equal(session.run.status, 'complete');
    assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), 'created');
  });
  test(protocol + ': native plan and question tools keep state and pass the user answer back', async t => {
    const cwd = await workspace(t), p = profile(protocol), session = newSession(p, cwd); let requests = 0;
    await runAgent({ cwd, profile: p, session, hooks: [], persist, onAsk: async args => { assert.equal(args.question, 'Which target?'); return 'staging'; }, fetcher: async (_, options) => {
      requests++;
      if (requests === 1) return Response.json(answer(protocol, { tool: { name: 'update_plan', arguments: { steps: [{ title: 'Inspect', status: 'in_progress' }, { title: 'Verify', status: 'pending' }] } } }));
      if (requests === 2) { assert.match(options.body, /Current task plan/); return Response.json(answer(protocol, { tool: { name: 'ask_user', arguments: { question: 'Which target?', options: ['staging', 'production'] } } })); }
      assert.match(options.body, /staging/); return Response.json(answer(protocol, { text: 'Proceeding with staging.' }));
    } });
    assert.equal(session.plan[0].status, 'in_progress'); assert.match(planSummary(session), /Verify/);
  });
}
test('checkpoint undo restores edits and creations while preserving newer work', async t => {
  await home(t); const cwd = await workspace(t), session = newSession(profile('responses'), cwd), store = new CheckpointStore({ cwd, session, persist });
  const tools = new WorkspaceTools({ cwd, mode: 'auto-edit', checkpoints: store });
  await writeFile(join(cwd, 'file.txt'), 'before');
  assert.equal((await tools.execute('edit_file', { path: 'file.txt', old_text: 'before', new_text: 'after' })).isError, false);
  assert.equal(session.checkpoints.length, 1); await store.undo(tools); assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), 'before');
  await tools.execute('write_file', { path: 'created.txt', content: 'created' }); await store.undo(tools); await assert.rejects(readFile(join(cwd, 'created.txt')), { code: 'ENOENT' });
  await tools.execute('write_file', { path: 'file.txt', content: 'after' }); await writeFile(join(cwd, 'file.txt'), 'human edit');
  await assert.rejects(store.undo(tools), /newer work/); assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), 'human edit');
});
test('checkpoint failures prevent writes; denied, raced and unchanged edits do not create applied checkpoints', async t => {
  const cwd = await workspace(t); await writeFile(join(cwd, 'file.txt'), 'before');
  const tools = new WorkspaceTools({ cwd, mode: 'auto-edit', checkpoints: { capture: async () => { throw new Error('Disk full'); } } });
  assert.match((await tools.execute('write_file', { path: 'file.txt', content: 'after' })).text, /Disk full/); assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), 'before');
  let captures = 0; const denied = new WorkspaceTools({ cwd, mode: 'read-only', checkpoints: { capture: async () => captures++ } });
  await denied.execute('write_file', { path: 'file.txt', content: 'before' }); await denied.execute('write_file', { path: 'file.txt', content: 'after' }); assert.equal(captures, 0);
});
test('undo rechecks content after approval and respects current permissions', async t => {
  await home(t); const cwd = await workspace(t), session = newSession(profile('responses'), cwd), store = new CheckpointStore({ cwd, session, persist });
  await new WorkspaceTools({ cwd, mode: 'auto-edit', checkpoints: store }).execute('write_file', { path: 'file.txt', content: 'agent' });
  await assert.rejects(store.undo(new WorkspaceTools({ cwd, mode: 'read-only' })), /denied/);
  await assert.rejects(store.undo(new WorkspaceTools({ cwd, mode: 'ask', approve: async () => { await writeFile(join(cwd, 'file.txt'), 'human'); return true; } })), /changed/);
  assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), 'human');
});
test('atomic writes preserve file mode and leave no temporary files', async t => {
  const cwd = await workspace(t), file = join(cwd, 'file.txt'); await writeFile(file, 'original', { mode: 0o644 }); const before = (await stat(file)).mode & 0o777;
  await atomicText(file, 'updated'); assert.equal(await readFile(file, 'utf8'), 'updated'); assert.equal((await stat(file)).mode & 0o777, before); assert.deepEqual(await readdir(cwd), ['file.txt']);
});
test('forked conversations retain independent checkpoint snapshots and export plans and reports', async t => {
  await home(t); const cwd = await workspace(t), session = newSession(profile('responses'), cwd);
  const store = new CheckpointStore({ cwd, session, persist: saveSession });
  await writeFile(join(cwd, 'file.txt'), 'before');
  await new WorkspaceTools({ cwd, mode: 'auto-edit', checkpoints: store }).execute('write_file', { path: 'file.txt', content: 'after' });
  session.plan = [{ title: 'Verify undo', status: 'pending' }]; session.subagents = [{ id: randomUUID(), name: 'Reviewer', task: 'Review changes', status: 'complete', report: 'Review complete.' }];
  const branch = await forkSession(session);
  await new CheckpointStore({ cwd, session: branch, persist: saveSession }).undo(new WorkspaceTools({ cwd, mode: 'auto-edit' }));
  assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), 'before');
  assert.equal(session.checkpoints[0].status, 'applied'); assert.equal(branch.checkpoints[0].status, 'undone');
  assert.match(sessionMarkdown(branch), /Verify undo/); assert.match(sessionMarkdown(branch), /Review complete/);
});
test('a post-edit persistence failure reports the actual edit and retains its diff', async t => {
  const cwd = await workspace(t);
  const tools = new WorkspaceTools({ cwd, mode: 'auto-edit', checkpoints: { capture: async () => 'snapshot', committed: async () => { throw new Error('Disk full'); } } });
  const result = await tools.execute('write_file', { path: 'file.txt', content: 'written' });
  assert.equal(result.isError, true); assert.match(result.text, /File changed/); assert.match(result.change.diff, /written/);
  assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), 'written');
});
test('live permission changes are enforced even for an already generated tool batch', async t => {
  const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd); let mode = 'auto-edit', requests = 0, results = 0;
  const data = answer('responses', { tool: { name: 'write_file', arguments: { path: 'first.txt', content: 'first' } } }); data.output.push({ ...data.output[0], call_id: 'tool_2', arguments: JSON.stringify({ path: 'second.txt', content: 'second' }) });
  await runAgent({ cwd, profile: p, session, mode, getMode: () => mode, hooks: [], persist, onResult: () => { if (++results === 1) mode = 'read-only'; }, fetcher: async () => Response.json(++requests === 1 ? data : answer('responses')) });
  assert.equal(await readFile(join(cwd, 'first.txt'), 'utf8'), 'first'); await assert.rejects(readFile(join(cwd, 'second.txt')), { code: 'ENOENT' });
  assert.match(session.history.filter(turn => turn.role === 'tool')[1].text, /read-only/);
});
test('full-access requires confirmation; rejection retains previous permissions', async () => {
  let approvals = 0;
  const ui = { approve: async (kind, message) => { approvals++; assert.equal(kind, 'full-access'); assert.match(message, /not sandboxed/); return false; } };
  assert.equal(await choosePermission(ui, 'ask', 'full-access'), null); assert.equal(approvals, 1);
  ui.approve = async () => true; assert.equal(await choosePermission(ui, 'ask', 'full-access'), 'full-access');
  assert.equal(await choosePermission({ approve: () => assert.fail() }, 'full-access', 'read-only'), 'read-only');
});
test('pending permission interaction pauses execution at the next boundary', async t => {
  const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd); let mode = 'auto-edit', waits = 0, requests = 0;
  await runAgent({ cwd, profile: p, session, mode, getMode: () => mode, waitPermissions: async () => { if (++waits === 2) mode = 'read-only'; }, hooks: [], persist, fetcher: async () => Response.json(answer('responses', ++requests === 1 ? { tool: { name: 'write_file', arguments: { path: 'denied', content: 'no' } } } : {})) });
  await assert.rejects(readFile(join(cwd, 'denied')), { code: 'ENOENT' });
});
test('session leases prevent simultaneous writers and release cleanly', async t => {
  await home(t); const first = new SessionLeases(), second = new SessionLeases(), id = randomUUID(); t.after(() => Promise.all([first.close(), second.close()]));
  await first.acquire(id); await first.acquire(id); await assert.rejects(second.acquire(id), /already open/); await first.close(); await second.acquire(id);
});
test('a stale process lease can be reclaimed without deleting a live lease', async t => {
  await home(t); const directory = join(process.env.RODAS_HOME, 'locks'), id = randomUUID(); await mkdir(directory); await writeFile(join(directory, id + '.lock'), JSON.stringify({ pid: 2147483647, token: 'stale' }));
  const leases = new SessionLeases(); t.after(() => leases.close()); await leases.acquire(id); assert.equal(JSON.parse(await readFile(join(directory, id + '.lock'), 'utf8')).pid, process.pid);
});
test('search traverses beyond the old first-300-files cutoff', async t => {
  const cwd = await workspace(t); await Promise.all(Array.from({ length: 330 }, (_, index) => writeFile(join(cwd, 'f' + String(index).padStart(3, '0') + '.txt'), index === 329 ? 'needle' : 'other')));
  const result = await new WorkspaceTools({ cwd }).execute('search_files', { path: '.', query: 'needle', case_sensitive: true }); assert.match(result.text, /f329.txt/);
});
test('repeated unchanged tool loops stop with saved paired history', async t => {
  const cwd = await workspace(t), p = profile('responses'), session = newSession(p, cwd); let requests = 0;
  await assert.rejects(runAgent({ cwd, profile: p, session, hooks: [], persist, fetcher: async () => { requests++; return Response.json(answer('responses', { tool: { name: 'read_file', arguments: { path: 'missing', start_line: 1, end_line: 10 } } })); } }), /repeated tool loop/);
  assert.equal(requests, 6); assert.equal(session.history.filter(turn => turn.role === 'tool').length, 6); assert.equal(session.run.status, 'error');
});
test('invalid plans and dismissed questions do not invent user decisions', async () => {
  const session = {}; assert.equal(updatePlan(session, { steps: [{ title: 'One', status: 'in_progress' }, { title: 'Two', status: 'in_progress' }] }).isError, true);
  managePlan(session, 'Inspect; Implement; Verify'); assert.equal(session.plan.length, 3); assert.throws(() => managePlan(session, 'clear', { running: true }), /running/);
  assert.equal((await askUser({ question: 'Which?', options: [] })).isError, true); assert.equal((await askUser({ question: 'Which?', options: [] }, async () => null)).isError, true);
});
