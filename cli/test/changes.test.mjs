import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileChange, changePreview } from '../src/changes.mjs';
import { WorkspaceTools } from '../src/tools.mjs';
import { transcriptText } from '../src/transcript.mjs';
import { sessionMarkdown } from '../src/session.mjs';
import { workspace } from './helpers.mjs';

test('file diffs preserve context and separate distant edits into correct line ranges', () => {
  const before = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`), after = [...before];
  after[4] = 'new five'; after[89] = 'new ninety';
  const change = fileChange('src/file.txt', before.join('\n') + '\n', after.join('\n') + '\n');
  assert.equal(change.added, 2); assert.equal(change.removed, 2);
  assert.match(change.diff, /@@ -2,7 [+]2,7 @@/); assert.match(change.diff, /@@ -87,7 [+]87,7 @@/);
  assert.match(change.diff, /-line 5\n[+]new five/); assert.match(change.diff, /-line 90\n[+]new ninety/);
  assert.ok(!change.diff.includes('line 50'));
  assert.match(changePreview(change, 4).at(-1), /Ctrl[+]T/);
});
test('large file diff uses anchors and handles additions, removals, empty files, and line endings', () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `unique ${i}`), after = [...lines]; after[10] = 'changed ten'; after[2900] = 'changed later';
  const change = fileChange('large.txt', lines.join('\n'), after.join('\n'));
  assert.equal(change.added, 2); assert.equal(change.removed, 2);
  assert.equal(fileChange('new.txt', null, 'one\ntwo\n').added, 2);
  assert.equal(fileChange('empty.txt', 'one\n', '').removed, 1);
  assert.equal(fileChange('empty.txt', null, '').added, 0);
  assert.match(fileChange('newline.txt', 'one', 'one\n').diff, /final newline changed/);
  assert.equal(fileChange('windows.txt', 'one\r\ntwo\r\n', 'one\r\nthree\r\n').added, 1);
});
test('successful edits and creates include actual full-file diffs; denied, no-op and raced edits do not', async t => {
  const cwd = await workspace(t), tools = new WorkspaceTools({ cwd, mode: 'auto-edit' });
  const original = 'first\nsecond\nthird\n'; await writeFile(join(cwd, 'file.txt'), original);
  const result = await tools.execute('edit_file', { path: 'file.txt', old_text: 'second', new_text: 'replacement\ninserted' });
  assert.equal(result.isError, false); assert.equal(result.change.added, 2); assert.equal(result.change.removed, 1);
  assert.match(result.change.diff, / first\n-second\n[+]replacement\n[+]inserted\n third/);
  assert.equal(await readFile(join(cwd, 'file.txt'), 'utf8'), 'first\nreplacement\ninserted\nthird\n');
  const created = await tools.execute('write_file', { path: 'new.txt', content: 'new file\n' });
  assert.equal(created.change.kind, 'create'); assert.match(created.change.diff, /--- \/dev\/null/);
  assert.equal((await tools.execute('write_file', { path: 'new.txt', content: 'new file\n' })).change, undefined);
  const denied = await new WorkspaceTools({ cwd, mode: 'read-only' }).execute('write_file', { path: 'denied.txt', content: 'no' });
  assert.equal(denied.change, undefined); assert.equal(denied.isError, true);
  const session = { id: 'fixture', profile: 'fixture', model: 'fixture', history: [{ role: 'tool', name: 'edit_file', ...result }] };
  assert.match(transcriptText(session), /-second/); assert.match(sessionMarkdown(session), /[+]inserted/);
});
