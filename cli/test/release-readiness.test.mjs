import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { complete } from '../src/providers.mjs';
import { newSession, sessionMarkdown } from '../src/session.mjs';
import { conversationBackup, importBackup, validateBackup, readBackup, BACKUP_LIMIT } from '../src/backups.mjs';
import { migrateDocument } from '../src/migrations.mjs';
import { validateSession } from '../src/session-validation.mjs';
import { recoverSession } from '../src/recovery.mjs';
import { StreamCheckpoint } from '../src/stream-checkpoint.mjs';
import { transcriptText } from '../src/transcript.mjs';
import { redact } from '../src/diagnostics.mjs';
import { workspace, answer, event } from './helpers.mjs';
import { compactSession } from '../src/context.mjs';
import { interruptedTurn } from '../src/interrupted.mjs';
import { validateServer } from '../src/mcp.mjs';
import { runAgent } from '../src/agent.mjs';
import { CheckpointStore } from '../src/checkpoints.mjs';
import { WorkspaceTools } from '../src/tools.mjs';

const profile = { name: 'fixture', model: 'fixture', protocol: 'responses', baseUrl: 'http://fixture', maxRetries: 1 };

test('retry sends the interrupted draft exactly once and does not resend partial thinking as a user instruction', async () => {
  const history = [{ role: 'user', text: 'Finish the task' }];
  const saved = [], bodies = [];
  await complete({ profile, history, system: '', waitForRetry: async () => {}, onInterrupted: turn => { saved.push(turn); history.push(turn); }, fetcher: async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return bodies.length === 1 ? new Response(event('response.reasoning_summary_text.delta', { delta: 'PRIVATE DRAFT REASONING' }) + event('response.output_text.delta', { delta: 'Work before disconnect' }), { headers: { 'content-type': 'text/event-stream' } }) : Response.json(answer('responses'));
  } });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].interruptedResponse.thinking, 'PRIVATE DRAFT REASONING');
  assert.equal(bodies[1].input.filter(turn => turn.content.includes('Work before disconnect')).length, 1);
  assert.equal(JSON.stringify(bodies[1]).includes('PRIVATE DRAFT REASONING'), false);
  assert.match(transcriptText({ history }), /Interrupted response saved/);
  assert.match(sessionMarkdown({ ...newSession(profile, '.'), history }), /Partial thinking/);
});

test('exhausted retries preserve each draft, including final failure', async () => {
  const saved = [];
  await assert.rejects(complete({ profile, history: [], system: '', waitForRetry: async () => {}, onInterrupted: turn => saved.push(turn), fetcher: async () => new Response(event('response.output_text.delta', { delta: 'Saved draft' }), { headers: { 'content-type': 'text/event-stream' } }) }), /before completion/);
  assert.equal(saved.length, 2);
  assert.equal(saved[1].interruptedResponse.attempt, 2);
});

test('stream checkpoints coalesce writes and crash recovery preserves text and thinking without replaying tools', async t => {
  const session = newSession(profile, await workspace(t));
  let saved, writes = 0;
  const checkpoint = new StreamCheckpoint({ session, profile, intervalMs: 5, persist: async value => { writes++; saved = structuredClone(value); } });
  for (let i = 0; i < 100; i++) checkpoint.append('text', 'abc');
  checkpoint.append('thinking', 'Thinking draft');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(writes, 1);
  assert.equal(saved.streamDraft.text.length, 300);
  assert.equal(recoverSession(saved), 1);
  assert.equal(saved.history[0].interruptedResponse.thinking, 'Thinking draft');
  assert.equal(recoverSession(saved), 0);
  await checkpoint.reset();
  assert.equal(session.streamDraft, undefined);
});

test('backup round trip preserves archives, thinking and attachments while imports do not run saved work', async t => {
  const home = await workspace(t), previous = process.env.RODAS_HOME;
  process.env.RODAS_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; });
  const session = newSession(profile, home);
  session.permission = 'full-access';
  session.history = [{ role: 'user', text: 'Review src/file.mjs', attachments: ['src/file.mjs'] }];
  session.compactions = [{ history: [{ role: 'assistant', text: 'Earlier response', native: answer('responses').output }], summary: 'Earlier summary' }];
  session.pendingMessages = [{ text: 'Never replay automatically', timing: 'after' }];
  const backup = await conversationBackup(session);
  const imported = await importBackup(backup, home);
  assert.notEqual(imported.id, session.id);
  assert.deepEqual(imported.history, session.history);
  assert.deepEqual(imported.compactions, session.compactions);
  assert.equal(imported.importedPermission, 'full-access');
  assert.equal(imported.permission, 'ask');
  assert.deepEqual(imported.pendingMessages, []);
  backup.payload.session.history[0].text = 'Tampered';
  assert.throws(() => validateBackup(backup), /checksum/);
});

test('backup parser rejects malformed and oversized files before import', async t => {
  const home = await workspace(t), path = join(home, 'backup.json');
  await writeFile(path, '{bad');
  await assert.rejects(readBackup(path));
  await writeFile(path, '{"__proto__":{}}');
  await assert.rejects(readBackup(path), /Unsafe/);
  await truncate(path, BACKUP_LIMIT + 1);
  await assert.rejects(readBackup(path), /size limit/);
});

test('legacy migration validates before mutation, backs up once and rejects newer formats', async t => {
  const home = await workspace(t), path = join(home, 'session.json');
  const session = newSession(profile, home);
  delete session.version;
  await writeFile(path, JSON.stringify(session));
  const original = await readFile(path, 'utf8');
  const migrated = await migrateDocument(path, session, validateSession);
  assert.equal(migrated.version, 1);
  assert.equal(await readFile(path + '.pre-migration.bak', 'utf8'), original);
  await migrateDocument(path, migrated, validateSession);
  const before = await readFile(path, 'utf8');
  await assert.rejects(migrateDocument(path, { ...session, version: 99 }, validateSession), /format/);
  assert.equal(await readFile(path, 'utf8'), before);
});

test('diagnostics redact known secrets, bearer headers and sensitive properties', () => {
  const result = redact({ text: 'Bearer xyz; api_key=abc secret-value', token: 'private' }, ['secret-value']);
  assert.equal(JSON.stringify(result).includes('secret-value'), false);
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.equal(JSON.stringify(result).includes('xyz'), false);
});

test('compaction archives interrupted drafts without losing them in transcript or export', async () => {
  const session = newSession(profile, '.');
  const draft = interruptedTurn({ text: 'Interrupted material', thinking: 'Saved thought', at: new Date().toISOString() }, 'Network failure');
  session.history = [{ role: 'user', text: 'Original task ' + 'history '.repeat(15000) }, draft, { role: 'user', text: 'Later work ' + 'recent '.repeat(3000) }, { role: 'user', text: 'Continue' }];
  await compactSession({ profile: { ...profile, contextWindow: 16384, maxTokens: 1024 }, session, force: true, persist: async () => {}, request: async () => ({ text: 'Continue the original task and verify the interrupted draft.', calls: [], usage: {} }) });
  assert.ok(session.compactions.some(archive => archive.history.some(turn => turn.interruptedResponse)));
  assert.match(transcriptText(session), /Interrupted material/);
  assert.match(sessionMarkdown(session), /Saved thought/);
});

test('incomplete streamed tool calls never execute during retry', async t => {
  const cwd = await workspace(t), session = newSession(profile, cwd);
  let calls = 0;
  await runAgent({ profile, session, cwd, prompt: 'Do work', mode: 'full-access', hooks: [], persist: async () => {}, fetcher: async () => {
    calls++;
    if (calls === 1) return new Response(event('response.output_text.delta', { delta: 'Preparing an edit' }) + event('response.output_item.added', { item: { type: 'function_call', name: 'write_file', call_id: 'partial', arguments: '{"path":"bad.txt"' } }), { headers: { 'content-type': 'text/event-stream' } });
    return Response.json(answer('responses', { text: 'Recovered without executing the draft' }));
  } });
  await assert.rejects(readFile(join(cwd, 'bad.txt')), { code: 'ENOENT' });
  assert.equal(session.history.filter(turn => turn.role === 'tool').length, 0);
});

test('MCP command, argument, environment and cwd reject invalid process inputs', () => {
  for (const server of [{ command: 'node\0evil' }, { command: 'node', args: ['bad\0arg'] }, { command: 'node', env: { OK: 'bad\0value' } }, { command: 'node', cwd: 'bad\0path' }]) assert.throws(() => validateServer('fixture', server), /NUL/);
});

test('checkpoint backups restore in the imported workspace and protect later changes', async t => {
  const home = await workspace(t), cwd = await workspace(t), target = await workspace(t);
  const previous = process.env.RODAS_HOME;
  process.env.RODAS_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; });
  const session = newSession(profile, cwd);
  const store = new CheckpointStore({ session, cwd, persist: async () => {} });
  const id = await store.capture('file.txt', 'Before', 'After');
  await store.committed(id);
  const backup = await conversationBackup(session);
  assert.equal(backup.payload.checkpoints.length, 1);
  const restored = await importBackup(backup, target);
  await writeFile(join(target, 'file.txt'), 'After');
  const importedStore = new CheckpointStore({ session: restored, cwd: target, persist: async () => {} });
  const tools = new WorkspaceTools({ cwd: target, mode: 'ask', approve: async () => true });
  await importedStore.undo(tools, id);
  assert.equal(await readFile(join(target, 'file.txt'), 'utf8'), 'Before');
});
