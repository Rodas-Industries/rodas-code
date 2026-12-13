import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Workspace } from '../electron/workspace.mjs';
import { DesktopTerminal } from '../electron/terminal.mjs';

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'rodas-workspace-'));
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return cwd;
}

test('workspace browsing and exact attachments preserve protected file boundaries', async t => {
  const cwd = await fixture(t);
  await mkdir(join(cwd, 'src'));
  await writeFile(join(cwd, 'src', 'hello.js'), 'export const hello = 1;');
  await writeFile(join(cwd, '.env'), 'SECRET=fixture');
  await writeFile(join(cwd, '.env.example'), 'SECRET=');
  const workspace = new Workspace(cwd);
  const list = await workspace.list();
  assert.equal(list[0].name, 'src');
  assert.ok(!list.some(item => item.name === '.env'));
  assert.ok(list.some(item => item.name === '.env.example'));
  assert.equal((await workspace.preview('src/hello.js')).text, 'export const hello = 1;');
  assert.equal((await workspace.attachment('src/hello.js')).absolutePath, join(cwd, 'src', 'hello.js'));
  await assert.rejects(workspace.attachment('.env'), /protected/);
  await assert.rejects(workspace.attachment('../outside'), /outside/);
  await assert.rejects(workspace.attachment('src'), /directory/);
});

test('Git review returns separate staged and unstaged diffs including untracked status', async t => {
  const workspace = new Workspace(await fixture(t));
  await workspace.git(['init']);
  await writeFile(join(workspace.cwd, 'a.txt'), 'before\n');
  await workspace.git(['add', 'a.txt']);
  const staged = await workspace.review();
  assert.match(staged.staged, /\+before/);
  await writeFile(join(workspace.cwd, 'a.txt'), 'after\n');
  await writeFile(join(workspace.cwd, 'untracked.txt'), 'new');
  const changes = await workspace.review();
  assert.match(changes.unstaged, /\+after/);
  assert.match(changes.status, /untracked.txt/);
});

test('project shell accepts commands and rejects stale terminal handles', async t => {
  const terminal = new DesktopTerminal(() => {});
  t.after(() => terminal.stop());
  const state = terminal.open(await fixture(t));
  assert.throws(() => terminal.input('stale', 'echo hello'), /no longer/);
  terminal.input(state.id, 'echo RODAS_TERMINAL_FIXTURE');
  const end = Date.now() + 10000;
  while (!terminal.state.output.includes('RODAS_TERMINAL_FIXTURE') && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 30));
  assert.match(terminal.state.output, /RODAS_TERMINAL_FIXTURE/);
  await terminal.stop();
  assert.equal(terminal.state.running, false);
});
