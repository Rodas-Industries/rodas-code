import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { WorkspaceTools, runCommand } from '../src/tools.mjs';
import { workspace } from './helpers.mjs';
test('read, list, literal search, write and unique edit operate on workspace files', async t => {
  const cwd = await workspace(t); const tools = new WorkspaceTools({ cwd, mode: 'auto-edit' });
  assert.equal((await tools.execute('write_file', { path: 'src/file.txt', content: 'first\nhello\nlast' })).isError, false);
  assert.match((await tools.execute('read_file', { path: 'src/file.txt', start_line: 2, end_line: 2 })).text, /2: hello/);
  assert.match((await tools.execute('search_files', { path: '.', query: 'HELLO', case_sensitive: false })).text, /file.txt:2: hello/);
  assert.match((await tools.execute('list_files', { path: '.', recursive: true })).text, /file.txt/);
  assert.equal((await tools.execute('edit_file', { path: 'src/file.txt', old_text: 'hello', new_text: 'updated' })).isError, false);
  assert.equal(await readFile(join(cwd, 'src/file.txt'), 'utf8'), 'first\nupdated\nlast');
  assert.equal((await tools.execute('edit_file', { path: 'src/file.txt', old_text: 'missing', new_text: 'bad' })).isError, true);
});
test('paths cannot escape the workspace, access secrets, or modify .git', async t => {
  const cwd = await workspace(t); const tools = new WorkspaceTools({ cwd, mode: 'full-access' });
  for (const path of ['../outside.txt', '.env', '.env.local', '.git/config', '.rodas/config.json', 'private.key']) {
    const result = await tools.execute('write_file', { path, content: 'bad' }); assert.equal(result.isError, true, path);
  }
  const result = await tools.execute('read_file', { path: '../outside', start_line: 1, end_line: 10 }); assert.match(result.text, /outside the workspace/);
});
test('environment templates support create, read, edit, list and search while real env files stay protected', async t => {
  const cwd = await workspace(t), tools = new WorkspaceTools({ cwd, mode: 'auto-edit' });
  for (const path of ['.env.example', '.env.sample', '.env.template', 'nested/.env.production.example']) {
    assert.equal((await tools.execute('write_file', { path, content: 'API_KEY=your-key-here\n' })).isError, false, path);
    assert.equal((await tools.execute('edit_file', { path, old_text: 'your-key-here', new_text: 'replace-me' })).isError, false);
    assert.match((await tools.execute('read_file', { path, start_line: 1, end_line: 5 })).text, /replace-me/);
  }
  for (const path of ['.env', '.env.local', '.env.production', '.env.example.local', '.env.example.key']) {
    await writeFile(join(cwd, path), 'API_KEY=private-fixture');
    assert.equal((await tools.execute('read_file', { path, start_line: 1, end_line: 5 })).isError, true);
    assert.equal((await tools.execute('write_file', { path, content: 'no' })).isError, true);
  }
  const listed = (await tools.execute('list_files', { path: '.', recursive: true })).text;
  assert.match(listed, /[.]env[.]example/); assert.ok(!listed.includes('.env.local'));
  const results = (await tools.execute('search_files', { path: '.', query: 'API_KEY=', case_sensitive: true })).text;
  assert.match(results, /replace-me/); assert.ok(!results.includes('private-fixture'));
  const denied = new WorkspaceTools({ cwd, mode: 'read-only' });
  assert.equal((await denied.execute('write_file', { path: '.env.example', content: 'no' })).isError, true);
});

test('environment template paths cannot bypass secret protection through a directory symlink', async t => {
  const cwd = await workspace(t); await mkdir(join(cwd, '.env.local'));
  try { await symlink(join(cwd, '.env.local'), join(cwd, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); } catch (error) { if (error.code === 'EPERM') { t.skip('Symlink permissions unavailable'); return; } throw error; }
  const tools = new WorkspaceTools({ cwd, mode: 'full-access' });
  assert.match((await tools.execute('write_file', { path: 'linked/.env.example', content: 'no' })).text, /protected/);
});

test('directory symlinks cannot escape the workspace', async t => {
  const cwd = await workspace(t), outside = await workspace(t);
  try { await symlink(outside, join(cwd, 'link'), process.platform === 'win32' ? 'junction' : 'dir'); } catch (error) { if (error.code === 'EPERM') { t.skip('Symlink permissions unavailable'); return; } throw error; }
  const tools = new WorkspaceTools({ cwd, mode: 'full-access' });
  assert.match((await tools.execute('write_file', { path: 'link/test.txt', content: 'no' })).text, /Symlink escapes/);
});
test('read-only denies writes and shell; ask requires a grant; auto-edit still asks for shell', async t => {
  const cwd = await workspace(t);
  for (const mode of ['read-only', 'ask']) {
    const tools = new WorkspaceTools({ cwd, mode, approve: async () => false });
    assert.equal((await tools.execute('write_file', { path: 'a.txt', content: 'no' })).isError, true);
    assert.equal((await tools.execute('run_command', { command: 'echo not-run', timeout_ms: 1000 })).isError, true);
  }
  let approvals = 0; const tools = new WorkspaceTools({ cwd, mode: 'auto-edit', approve: async () => { approvals++; return false; } });
  await tools.execute('write_file', { path: 'a.txt', content: 'yes' }); await tools.execute('run_command', { command: 'echo no', timeout_ms: 1000 }); assert.equal(approvals, 1);
});
test('approval previews show edits and concurrent file changes are protected', async t => {
  const cwd = await workspace(t); await writeFile(join(cwd, 'file.txt'), 'before');
  let preview; const tools = new WorkspaceTools({ cwd, mode: 'ask', approve: async (_, summary) => { preview = summary; await writeFile(join(cwd, 'file.txt'), 'external change'); return true; } });
  const result = await tools.execute('edit_file', { path: 'file.txt', old_text: 'before', new_text: 'after' });
  assert.match(preview, /- before/); assert.match(preview, /[+] after/); assert.match(result.text, /changed while awaiting approval/); assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), 'external change');
});
test('malformed tool input and ambiguous edits fail without writes', async t => {
  const cwd = await workspace(t); await writeFile(join(cwd, 'file.txt'), 'same same'); const tools = new WorkspaceTools({ cwd, mode: 'auto-edit' });
  assert.equal((await tools.execute('read_file', { path: 'file.txt', start_line: '1', end_line: 5 })).isError, true);
  assert.equal((await tools.execute('edit_file', { path: 'file.txt', old_text: 'same', new_text: 'bad' })).isError, true);
  assert.equal((await tools.execute('invented_tool', {})).isError, true);
  assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), 'same same');
});
test('shell reports output and nonzero exit status', async t => {
  const cwd = await workspace(t);
  const result = await runCommand('echo hello', { cwd, timeout: 30000 }); assert.equal(result.isError, false); assert.match(result.text, /hello/);
  const failed = await runCommand('exit 7', { cwd, timeout: 30000 }); assert.equal(failed.isError, true); assert.match(failed.text, /exit 7/);
});
test('shell processes are terminated on timeout', async t => {
  const cwd = await workspace(t);
  const command = process.platform === 'win32' ? 'Start-Sleep -Seconds 15' : 'sleep 15';
  const start = Date.now(); const result = await runCommand(command, { cwd, timeout: 1000 }); assert.equal(result.isError, true); assert.match(result.text, /timed out/); assert.ok(Date.now() - start < 10000);
});
test('cancelled tool batches fail without changing files', async t => {
  const cwd = await workspace(t); const controller = new AbortController(); controller.abort(new Error('Cancelled'));
  const result = await new WorkspaceTools({ cwd, mode: 'full-access', signal: controller.signal }).execute('write_file', { path: 'a', content: 'no' }); assert.equal(result.isError, true); assert.match(result.text, /Cancelled/);
});
test('identical writes are skipped without asking for approval', async t => {
  const cwd = await workspace(t); await writeFile(join(cwd, 'same.txt'), 'same');
  const tools = new WorkspaceTools({ cwd, mode: 'ask', approve: async () => { throw new Error('Should not ask'); } });
  const result = await tools.execute('write_file', { path: 'same.txt', content: 'same' });
  assert.equal(result.isError, false); assert.match(result.text, /already up to date/);
});
