import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactSession, contextInfo, recordContext, tokenUsage } from '../src/context.mjs';
import { newSession, sessionMarkdown, saveSession, loadSession, switchSessionProfile } from '../src/session.mjs';
import { runAgent } from '../src/agent.mjs';
import { buildRequest, normalize } from '../src/providers.mjs';
import { validateProfile } from '../src/config.mjs';
import { answerForTurn } from '../src/recovery.mjs';
import { answer, workspace } from './helpers.mjs';
const profileFor = protocol => ({ name: 'fixture', protocol, model: 'custom-alias', baseUrl: 'http://fixture/v1', contextWindow: 16384, maxTokens: 1024 });
const persist = async () => {};
function longHistory(protocol) {
  const call = normalize(protocol, answer(protocol, { tool: { name: 'read_file', arguments: { path: 'file.txt' } } }));
  return [
    { role: 'user', text: 'Original task: ' + 'earlier work '.repeat(10000) },
    { role: 'assistant', text: 'Earlier progress', native: normalize(protocol, answer(protocol, { text: 'Earlier progress' })).native },
    { role: 'user', text: 'Continue editing file.txt and verify it.' },
    { role: 'assistant', text: call.text, native: call.native },
    { role: 'tool', name: 'read_file', callId: 'tool_1', text: 'File contents' },
  ];
}
test('context meter separates current context from cumulative usage and reserves output', () => {
  const profile = profileFor('messages'), session = newSession(profile, '.');
  session.history = [{ role: 'user', text: 'hello' }]; session.usage.input = 900000;
  const before = contextInfo({ profile, session });
  assert.equal(before.budget, 15360); assert.ok(before.used < 1000); assert.equal(before.fallback, false);
  recordContext(session, profile, before, { input_tokens: 100, cache_read_input_tokens: 200, cache_creation_input_tokens: 50, output_tokens: 20 });
  assert.equal(contextInfo({ profile, session }).used, 350);
  session.history.push({ role: 'user', text: 'more context '.repeat(30) });
  assert.ok(contextInfo({ profile, session }).used > 350);
  assert.notEqual(contextInfo({ profile: { ...profile, model: 'other' }, session }).used, 350);
  assert.equal(contextInfo({ profile: { ...profile, contextWindow: undefined }, session }).fallback, true);
  assert.deepEqual(tokenUsage({ input_tokens: 10, cache_read_input_tokens: 20 }, 'responses'), { input: 10, output: 0 });
});
test('missing API usage leaves the meter estimated and invalid windows are rejected', () => {
  const profile = profileFor('responses'), session = newSession(profile, '.');
  const before = contextInfo({ profile, session }); recordContext(session, profile, before);
  assert.equal(contextInfo({ profile, session }).used, before.used);
  assert.throws(() => validateProfile({ ...profile, contextWindow: 1000 }), /contextWindow/);
  assert.throws(() => validateProfile({ ...profile, maxTokens: 16384 }), /smaller/);
});
for (const protocol of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) {
  test(`${protocol}: auto compaction bounds summary requests, archives originals, and preserves native tool pairs`, async t => {
    const cwd = await workspace(t), profile = profileFor(protocol), session = newSession(profile, cwd);
    session.history = longHistory(protocol); const original = structuredClone(session.history);
    const requests = [], events = []; let displayed = '';
    await runAgent({ profile, session, cwd, noTools: true, persist, onText: text => { displayed += text; }, onCompact: event => events.push(event), fetcher: async (_, options) => {
      const body = JSON.parse(options.body); requests.push(body);
      const summary = JSON.stringify(body.system || body.instructions || body.system_instruction || body.systemInstruction || body.messages?.[0]).includes('Summarize conversation data');
      if (summary) {
        assert.ok(!body.tools); assert.ok(Math.ceil(Buffer.byteLength(JSON.stringify(body)) / 3) <= profile.contextWindow - 1024);
      }
      return Response.json(answer(protocol, { text: summary ? 'User wants file.txt edited and verified. Earlier work completed; inspect current contents and continue.' : 'Continuing the task.' }));
    } });
    assert.equal(displayed, 'Continuing the task.'); assert.ok(requests.length > 2);
    assert.deepEqual(events.map(event => event.state), ['started', 'completed']);
    assert.ok(events[1].after.used < events[0].before.used);
    assert.equal(session.compactions.length, 1);
    const archived = session.compactions[0].history;
    assert.ok(archived.length >= 1 && archived.length <= 2);
    assert.deepEqual(archived, original.slice(0, archived.length));
    assert.deepEqual(session.history.slice(1, -1), original.slice(archived.length));
    const final = JSON.stringify(requests.at(-1));
    assert.ok(final.includes('tool_1')); assert.ok(final.includes('File contents')); assert.ok(!final.includes('earlier work '.repeat(20)));
    assert.ok(!session.history.some(turn => turn.role === 'tool' && !session.history.some(item => item.role === 'assistant' && JSON.stringify(item.native).includes(turn.callId))));
  });
}
test('failed, truncated, and cancelled compactions preserve active history', async () => {
  for (const failure of ['empty', 'truncated', 'abort', 'persist']) {
    const profile = profileFor('responses'), session = newSession(profile, '.'); session.history = longHistory(profile.protocol);
    const original = structuredClone(session.history), controller = new AbortController();
    await assert.rejects(compactSession({ profile, session, signal: controller.signal, force: true,
      persist: async next => { if (failure === 'persist' && next !== session) throw new Error('disk full'); },
      fetcher: async () => {
        if (failure === 'abort') { controller.abort(new Error('Cancelled')); throw controller.signal.reason; }
        return Response.json(answer('responses', { text: failure === 'empty' ? '' : 'Summary', truncated: failure === 'truncated' }));
      },
    }));
    assert.deepEqual(session.history, original); assert.equal(session.compactions, undefined);
  }
});
test('small sessions skip automatic compaction; manual compaction can be saved, resumed, and exported', async t => {
  const cwd = await workspace(t), previous = process.env.RODAS_HOME; process.env.RODAS_HOME = cwd;
  t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; });
  const profile = profileFor('responses'), session = newSession(profile, cwd);
  session.history = [{ role: 'user', text: 'Please keep this original task. '.repeat(50) }, { role: 'assistant', text: 'A detailed response. '.repeat(50), native: normalize('responses', answer('responses', { text: 'A detailed response. '.repeat(50) })).native }, { role: 'user', text: 'Next step' }];
  assert.equal(await compactSession({ profile, session, persist }), false);
  await compactSession({ profile, session, force: true, persist: saveSession, fetcher: async () => Response.json(answer('responses', { text: 'Continue the original task.' })) });
  const loaded = await loadSession(session.id, profile, cwd);
  assert.equal(loaded.compactions.length, 1); assert.deepEqual(loaded.history, session.history);
  assert.match(sessionMarkdown(loaded), /Please keep this original task/);
  assert.doesNotThrow(() => buildRequest(profile, loaded.history, [], 'instructions'));
});
test('huge tool results are summarized with their native calls; repeated compactions keep a complete export', async () => {
  const profile = profileFor('responses'), session = newSession(profile, '.');
  session.history = longHistory('responses').slice(2);
  session.history[2].text = 'large tool result '.repeat(10000);
  session.history.push({ role: 'user', text: 'Latest user request' });
  const fetcher = async () => Response.json(answer('responses', { text: 'Task summary: inspect file.txt and finish verification.' }));
  await compactSession({ profile, session, force: true, persist, fetcher });
  const archived = session.compactions[0].history;
  assert.equal(archived.at(-1).role, 'tool');
  assert.ok(archived.some(turn => turn.role === 'assistant' && JSON.stringify(turn.native).includes('tool_1')));
  session.history.push({ role: 'user', text: 'Second round of work. '.repeat(6000) });
  await compactSession({ profile, session, force: true, persist, fetcher });
  assert.equal(session.compactions.length, 2);
  const exported = sessionMarkdown(session);
  assert.match(exported, /large tool result/); assert.match(exported, /Latest user request/); assert.match(exported, /Second round of work/);
  assert.ok(!exported.includes('Earlier conversation summary'));
});
test('a message queued during compaction persistence is retained', async () => {
  const profile = profileFor('responses'), session = newSession(profile, '.'); session.history = longHistory('responses');
  await compactSession({ profile, session, force: true, fetcher: async () => Response.json(answer('responses', { text: 'Task handoff summary.' })), persist: async next => {
    if (next !== session) session.pendingMessages = [{ id: 'during-persist', timing: 'after', text: 'Do not lose this' }];
  } });
  assert.equal(session.pendingMessages[0].text, 'Do not lose this');
});
for (const source of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) {
  for (const target of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) {
    test(`model switching translates ${source} to ${target} without losing text or tool pairs`, () => {
      const profile = profileFor(source), session = newSession(profile, '.'); session.history = longHistory(source);
      const original = structuredClone(session);
      const next = switchSessionProfile(session, { ...profile, name: 'other-provider', protocol: target, model: 'other-model' });
      assert.deepEqual(session, original); assert.equal(next.id, session.id); assert.equal(next.history.length, session.history.length);
      assert.deepEqual(next.history.map(turn => turn.text), session.history.map(turn => turn.text));
      const assistant = next.history.at(-2);
      const parsed = answerForTurn(target, assistant);
      assert.equal(parsed.calls[0].id, next.history.at(-1).callId); assert.equal(parsed.calls[0].name, 'read_file');
      assert.doesNotThrow(() => buildRequest({ ...profile, protocol: target }, next.history, [], 'system'));
    });
  }
}
