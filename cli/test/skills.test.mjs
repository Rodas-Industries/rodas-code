import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { SkillLibrary, parseSkill, installSkill } from '../src/skills.mjs';
import { runAgent } from '../src/agent.mjs';
import { newSession } from '../src/session.mjs';
import { workspace, answer } from './helpers.mjs';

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
    await runAgent({ profile, session, cwd, prompt: 'Complete fixture work', persist: async () => {}, onSkill: name => loaded.push(name), fetcher: async (_, options) => {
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
