import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { SkillLibrary, parseSkill, installSkill } from '../src/skills.mjs';
import { runAgent } from '../src/agent.mjs';
import { newSession } from '../src/session.mjs';
import { workspace, answer } from './helpers.mjs';
import { fileURLToPath } from 'node:url';

const content = (name, body = 'Follow the project-specific workflow.') => `---\nname: ${name}\ndescription: Use this workflow for fixture work.\n---\n${body}`;
async function create(root, name, body) { const directory = join(root, name); await mkdir(directory, { recursive: true }); await writeFile(join(directory, 'SKILL.md'), content(name, body)); return directory; }
test('skill frontmatter validates required fields and reads folded descriptions', () => {
  assert.equal(parseSkill('---\nname: example\ndescription: >\n  First line\n  second line\n---\nInstructions').description, 'First line second line');
  assert.throws(() => parseSkill('No frontmatter'), /frontmatter/);
  assert.throws(() => parseSkill(content('../escape')), /name/);
  assert.throws(() => parseSkill('---\nname: example\ndescription: x\nname: other\n---\nx'), /Duplicate/);
});
test('skill discovery honors precedence, contains resource paths, and isolates broken entries', async t => {
  const cwd = await workspace(t), local = join(cwd, 'local'), user = join(cwd, 'user');
  await create(local, 'example', 'workspace workflow'); await create(user, 'example', 'user workflow');
  await mkdir(join(local, 'broken')); await writeFile(join(local, 'broken', 'SKILL.md'), 'invalid');
  await mkdir(join(local, 'example', 'references')); await writeFile(join(local, 'example', 'references', 'details.md'), 'Specific reference');
  await writeFile(join(local, 'outside.txt'), 'Outside secret');
  const skills = new SkillLibrary({ cwd, roots: [{ path: local, source: 'workspace' }, { path: user, source: 'user' }] });
  await skills.discover(); assert.equal(skills.entries.size, 1); assert.equal(skills.entries.get('example').source, 'workspace'); assert.equal(skills.errors.length, 1);
  const session = {}; await skills.mentions('Please use $example.', session);
  assert.deepEqual(session.skills, ['example']); assert.match(skills.prompt(session), /workspace workflow/); assert.ok(!skills.prompt(session).includes('user workflow'));
  const result = await skills.execute({ name: 'example', resource: 'references/details.md', start_line: 1, end_line: 10 }, session);
  assert.match(result.text, /Specific reference/);
  const escape = await skills.execute({ name: 'example', resource: '../outside.txt', start_line: 1, end_line: 10 }, session);
  assert.equal(escape.isError, true); assert.ok(!escape.text.includes('Outside secret'));
  session.disabledSkills = ['example']; session.skills = [];
  assert.equal((await skills.execute({ name: 'example', resource: 'SKILL.md', start_line: 1, end_line: 10 }, session)).isError, true);
  assert.ok(!skills.prompt(session).includes('- $example:'));
  await skills.mentions('$example', session); assert.deepEqual(session.disabledSkills, []);
});
test('local skill import copies references, refuses overwrites, and runs no scripts', async t => {
  const cwd = await workspace(t), sources = await workspace(t), source = await create(sources, 'imported');
  await mkdir(join(source, 'scripts')); await writeFile(join(source, 'scripts', 'helper.mjs'), 'throw new Error("Do not execute during import");');
  const installed = await installSkill(source, { cwd });
  assert.equal(installed.directory, join(cwd, '.rodas', 'skills', 'imported'));
  assert.match(await readFile(join(installed.directory, 'scripts', 'helper.mjs'), 'utf8'), /Do not execute/);
  await assert.rejects(installSkill(source, { cwd }), /already exists/);
  const skills = new SkillLibrary({ cwd }); await skills.discover(); assert.ok(skills.entries.has('imported')); assert.ok(skills.entries.has('code-review'));
});
test('skill resource symlinks cannot escape the skill directory', async t => {
  const cwd = await workspace(t), root = join(cwd, 'skills'), source = await create(root, 'example');
  const outside = join(cwd, 'outside'); await mkdir(outside); await writeFile(join(outside, 'secret.txt'), 'Do not read');
  try { await symlink(outside, join(source, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); } catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Symlinks unavailable'); throw error; }
  const skills = new SkillLibrary({ cwd, roots: [{ path: root, source: 'fixture' }] }); await skills.discover();
  const result = await skills.execute({ name: 'example', resource: 'linked/secret.txt', start_line: 1, end_line: 10 }, {});
  assert.equal(result.isError, true); assert.ok(!result.text.includes('Do not read'));
  await assert.rejects(installSkill(source, { cwd: join(cwd, 'target') }), /symlinks/);
});
for (const protocol of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) {
  test(`${protocol}: model loads skills with native tool calls and retains instructions on following steps`, async t => {
    const cwd = await workspace(t); await create(join(cwd, '.rodas', 'skills'), 'fixture', 'Run fixture-specific validation.');
    const profile = { name: 'fixture', model: 'fixture', protocol, baseUrl: 'http://fixture/v1' }, session = newSession(profile, cwd);
    let requests = 0; const loaded = [];
    await runAgent({ profile, session, cwd, mode: 'full-access', prompt: 'Complete fixture work', persist: async () => {}, onSkill: name => loaded.push(name), fetcher: async (_, options) => {
      const body = JSON.parse(options.body);
      if (++requests === 1) { assert.ok(JSON.stringify(body).includes('load_skill')); return Response.json(answer(protocol, { tool: { name: 'load_skill', arguments: { name: 'fixture', resource: 'SKILL.md', start_line: 1, end_line: 100 } } })); }
      const system = body.instructions || body.system || body.system_instruction || body.systemInstruction?.parts[0]?.text || body.messages[0].content; assert.match(system, /Run fixture-specific validation/);
      return Response.json(answer(protocol, { text: 'Completed with skill.' }));
    } });
    assert.equal(requests, 2); assert.deepEqual(loaded, ['fixture']); assert.deepEqual(session.skills, ['fixture']);
  });
}
test('explicit skill mention works with tools disabled and unknown mentions fail before the API call', async t => {
  const cwd = await workspace(t); await create(join(cwd, '.rodas', 'skills'), 'fixture', 'Explicit workflow instructions.');
  const profile = { name: 'fixture', model: 'fixture', protocol: 'responses', baseUrl: 'http://fixture/v1' }, session = newSession(profile, cwd);
  await runAgent({ profile, session, cwd, prompt: 'Use $fixture', noTools: true, persist: async () => {}, fetcher: async (_, options) => { const body = JSON.parse(options.body); assert.match(body.instructions, /Explicit workflow instructions/); assert.equal(body.tools, undefined); return Response.json(answer('responses')); } });
  await assert.rejects(runAgent({ profile, session, cwd, prompt: '$missing', persist: async () => {}, fetcher: async () => { throw new Error('Should not call API'); } }), /Unknown skill/);
});

test('all bundled skills can be discovered, activated, and restored without executing code', async t => {
  const cwd = await workspace(t), root = fileURLToPath(new URL('../skills/', import.meta.url));
  const library = new SkillLibrary({ cwd, roots: [{ path: root, source: 'bundled' }] });
  const entries = await library.discover();
  assert.equal(library.errors.length, 0); assert.ok(entries.length >= 50);
  for (const name of ['html', 'css', 'javascript', 'typescript', 'forms', 'terminal-ui']) assert.ok(library.entries.has(name));
  for (const entry of entries) {
    const session = {};
    const result = await library.execute({ name: entry.name, resource: 'SKILL.md', start_line: 1, end_line: 100 }, session, undefined, { authorize: async () => true });
    assert.equal(result.isError, false, entry.name + ': ' + result.text);
    assert.deepEqual(session.skills, [entry.name]);
    assert.ok(library.prompt(session).includes((await library.inspect(entry.name)).body));
  }
});

for (const mode of ['ask', 'read-only', 'auto-edit', 'full-access']) {
  for (const consent of [true, false]) {
    test('agent skill activation respects ' + mode + ' with consent ' + consent, async t => {
      const cwd = await workspace(t); await create(join(cwd, '.rodas', 'skills'), 'fixture', 'Unique activation instructions.');
      const profile = { name: 'fixture', model: 'fixture', protocol: 'responses', baseUrl: 'http://fixture/v1' }, session = newSession(profile, cwd);
      const expected = mode === 'full-access' || consent;
      let requests = 0, approvals = 0; const loaded = [], saved = [];
      await runAgent({ profile, session, cwd, mode, hooks: [], prompt: 'Complete fixture', persist: async state => saved.push(structuredClone(state)), approve: async (kind, summary) => { approvals++; assert.equal(kind, 'skill'); assert.match(summary, /fixture/); return consent; }, onSkill: name => loaded.push(name), fetcher: async (_, options) => {
        const body = JSON.parse(options.body); requests++;
        if (requests < 3) return Response.json(answer('responses', { tool: { name: 'load_skill', arguments: { name: 'fixture', resource: 'SKILL.md', start_line: 1, end_line: 100 } } }));
        assert.equal(body.instructions.includes('Unique activation instructions.'), expected);
        return Response.json(answer('responses', { text: 'Finished' }));
      } });
      assert.equal(approvals, mode === 'full-access' ? 0 : 1);
      assert.deepEqual(session.skills || [], expected ? ['fixture'] : []);
      assert.equal(loaded.length, expected ? 2 : 0);
      assert.deepEqual(saved.at(-1).skills || [], expected ? ['fixture'] : []);
      assert.equal(session.history.filter(turn => turn.role === 'tool').every(turn => turn.isError === !expected), true);
    });
  }
}

test('invalid resource requests cannot activate a skill or request approval', async t => {
  const cwd = await workspace(t); await create(join(cwd, 'skills'), 'fixture');
  const library = new SkillLibrary({ cwd, roots: [{ path: join(cwd, 'skills'), source: 'fixture' }] }); await library.discover();
  const session = {};
  const result = await library.execute({ name: 'fixture', resource: '../outside.txt', start_line: 1, end_line: 100 }, session, undefined, { authorize: async () => assert.fail('Invalid resource must not request activation') });
  assert.equal(result.isError, true); assert.deepEqual(session.skills || [], []);
});

test('cancellation while awaiting skill approval leaves the skill inactive', async t => {
  const cwd = await workspace(t); await create(join(cwd, 'skills'), 'fixture');
  const library = new SkillLibrary({ cwd, roots: [{ path: join(cwd, 'skills'), source: 'fixture' }] }); await library.discover();
  const controller = new AbortController(), session = {};
  const result = await library.execute({ name: 'fixture', resource: 'SKILL.md', start_line: 1, end_line: 100 }, session, undefined, { signal: controller.signal, authorize: async () => { controller.abort(new Error('Cancelled')); return true; } });
  assert.equal(result.isError, true); assert.deepEqual(session.skills || [], []);
});
