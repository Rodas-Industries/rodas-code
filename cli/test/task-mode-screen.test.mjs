import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UI, clean } from '../src/ui.mjs';
import { runAgent, systemPrompt } from '../src/agent.mjs';
import { newSession } from '../src/session.mjs';
import { workspace, answer } from './helpers.mjs';

for (const protocol of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) {
  test(protocol + ': Plan mode omits mutating tools and blocks fabricated edits despite full access', async t => {
    const cwd = await workspace(t), profile = { name: 'fixture', model: 'fixture', baseUrl: 'http://fixture', protocol }, session = newSession(profile, cwd);
    session.taskMode = 'plan'; let requests = 0, connected = false;
    await runAgent({ profile, session, cwd, mode: 'full-access', prompt: 'Inspect the task', persist: async () => {},
      mcp: { connect: async () => { connected = true; }, definitions: [], has: () => false },
      fetcher: async (_, options) => {
        const payload = JSON.parse(options.body), tools = payload.tools.flatMap(tool => tool.functionDeclarations ? tool.functionDeclarations.map(declaration => declaration.name) : [tool.name || tool.function?.name]);
        assert.ok(!tools.includes('write_file')); assert.ok(!tools.includes('run_command')); assert.ok(tools.includes('update_plan')); assert.ok(tools.includes('ask_user'));
        return Response.json(answer(protocol, ++requests === 1 ? { tool: { name: 'write_file', arguments: { path: 'denied.txt', content: 'must not write' } } } : { text: 'Inspection complete' }));
      },
    });
    assert.equal(connected, false); await assert.rejects(readFile(join(cwd, 'denied.txt')), { code: 'ENOENT' });
    assert.equal(session.history.find(turn => turn.role === 'tool').isError, true);
    assert.match(await systemPrompt(cwd, { session, mode: 'full-access' }), /PLAN/);
  });
}
test('switching into Plan during generation blocks an already generated edit', async t => {
  const cwd = await workspace(t), profile = { name: 'fixture', model: 'fixture', baseUrl: 'http://fixture', protocol: 'responses' }, session = newSession(profile, cwd); let requests = 0;
  await runAgent({ profile, session, cwd, mode: 'full-access', prompt: 'Work', persist: async () => {}, fetcher: async () => {
    session.taskMode = 'plan'; return Response.json(answer('responses', ++requests === 1 ? { tool: { name: 'write_file', arguments: { path: 'denied.txt', content: 'must not write' } } } : { text: 'Plan instead' }));
  } });
  await assert.rejects(readFile(join(cwd, 'denied.txt')), { code: 'ENOENT' }); assert.equal(session.history[2].isError, true);
});
test('full screen pins its header, retains all output, scrolls and clamps resize cursors', () => {
  const output = new PassThrough(); output.isTTY = true; output.rows = 15; output.columns = 40;
  let bytes = ''; output.on('data', chunk => { bytes += chunk; });
  const ui = new UI({ input: new PassThrough(), output, color: false }); ui.screenHeader = () => ['RODAS / 0.9.0', 'PLAN MODE', 'workspace']; ui.startScreen();
  ui.write(Array.from({ length: 200 }, (_, index) => 'Complete line ' + index).join('\n'));
  ui.screen.setPrompt({ lines: ['Your draft'], cursor: { row: 0, column: 7 } }); ui.screen.draw();
  assert.ok(bytes.includes('RODAS / 0.9.0')); assert.ok(ui.screen.text.includes('Complete line 0')); assert.ok(ui.screen.text.includes('Complete line 199'));
  ui.screen.scrollBy(100); ui.screen.draw(); assert.ok(ui.screen.offset > 0);
  ui.screen.scrollBy(Infinity); ui.screen.draw(); assert.equal(clean(JSON.parse(ui.screen.frame)[1][3]), 'Complete line 0');
  ui.screen.scrollBy(-Infinity); assert.equal(ui.screen.offset, 0);
  output.rows = 2; output.columns = 2; ui.screen.draw(); assert.ok(!bytes.includes('[0;'));
  ui.closeScreen(); assert.equal(output.listenerCount('resize'), 0); assert.ok(bytes.endsWith('\x1b[0m\x1b[?25h\x1b[?1049l'));
});
test('full screen removes terminal control payloads from displayed output', () => {
  const output = new PassThrough(); output.isTTY = true; const ui = new UI({ input: new PassThrough(), output, color: false }); ui.startScreen();
  ui.write('safe\x1b]52;c;secret\x07\x1b[2Jtext\x1b[31mred\x1b[0m');
  assert.equal(clean(ui.screen.text), 'safetextred'); assert.ok(!ui.screen.text.includes('secret')); ui.closeScreen();
});
test('raw Shift+Tab switches task mode and preserves the draft; checklist uses Space and Enter', async () => {
  const input = new PassThrough(), output = new PassThrough(); input.isTTY = true; output.isTTY = true; output.columns = 80; output.rows = 24; input.setRawMode = () => {};
  const ui = new UI({ input, output, color: false }); let toggles = 0; ui.toggleTaskMode = () => toggles++;
  const draft = ui.prompt(); input.write('draft'); input.write('\x1b[Z'); input.write('\r'); assert.equal(await draft, 'draft'); assert.equal(toggles, 1);
  const checked = ui.multiselect('Visible models', [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], { checked: ['a'] });
  input.write(' '); input.write('\x1b[B'); input.write(' '); input.write('\r'); assert.deepEqual(await checked, ['b']);
});
