import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createSkill, SkillLibrary } from '../src/skills.mjs';
import { workspace } from './helpers.mjs';
import { answer } from './helpers.mjs';
import { runAgent } from '../src/agent.mjs';
import { newSession } from '../src/session.mjs';

test('skill creation requires approval, validates metadata and refuses overwrites', async t => {
  const cwd = await workspace(t);
  const args = { name: 'fixture-created', description: 'A fixture workflow.', instructions: 'Validate fixture behavior.' };
  assert.equal((await createSkill(args, { cwd })).isError, true);
  assert.equal((await createSkill({ ...args, name: '../escape' }, { cwd, authorize: () => true })).isError, true);
  assert.equal((await createSkill(args, { cwd, authorize: () => true })).isError, false);
  assert.match(await readFile(join(cwd, '.rodas/skills/fixture-created/SKILL.md'), 'utf8'), /Validate fixture behavior/);
  assert.equal((await createSkill(args, { cwd, authorize: () => true })).isError, true);
  const library = new SkillLibrary({ cwd });
  await library.discover();
  const session = {};
  await library.activate(args.name, session);
  assert.deepEqual(session.skills, [args.name]);
});

for (const [mode, consent, expected] of [['ask', false, false], ['ask', true, true], ['auto-edit', false, false], ['full-access', false, true], ['read-only', true, false]]) test('agent skill creation respects ' + mode + ' with consent ' + consent, async t => {
  const cwd = await workspace(t);
  const profile = { name: 'fixture', protocol: 'responses', model: 'fixture', baseUrl: 'http://fixture/v1' };
  const session = newSession(profile, cwd);
  let requests = 0, approvals = 0;
  const args = { name: 'agent-created', description: 'Fixture creation.', instructions: 'Check fixture outputs.' };
  const fetcher = async () => new Response(JSON.stringify(answer('responses', ++requests === 1 ? { tool: { name: 'create_skill', arguments: args } } : { text: 'Done' })), { headers: { 'content-type': 'application/json' } });
  await runAgent({ profile, session, cwd, prompt: 'Create a reusable skill.', mode, fetcher, persist: async () => {}, hooks: [], approve: async () => { approvals++; return consent; } });
  const library = new SkillLibrary({ cwd });
  await library.discover();
  assert.equal(library.entries.has(args.name), expected);
  assert.equal(approvals, ['ask', 'auto-edit'].includes(mode) ? 1 : 0);
});
