import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, mkdir, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopBackend, publicSession } from '../electron/backend.mjs';
import { KeyVault } from '../electron/vault.mjs';
import { config, sessions, daemon, locks, mcp } from '../electron/engine.mjs';
import { server, answer, event } from '../../cli/test/helpers.mjs';
const { toolName } = mcp;

for (const chatOnly of [true, false]) for (const background of [false, true]) test('desktop calls configured HTTP MCP tools with projectless chat ' + chatOnly + ', background ' + background, async t => {
  let calls = 0, requests = 0;
  const mcpUrl = await server(t, (req, res, message) => {
    if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
    if (!Object.hasOwn(message, 'id')) { res.writeHead(202); res.end(); return; }
    const result = message.method === 'initialize' ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } : message.method === 'tools/list' ? { tools: [{ name: 'echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] } : (calls++, { content: [{ type: 'text', text: 'MCP result' }] });
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  const baseUrl = await server(t, (_req, res, body) => {
    assert.ok(body.tools.some(tool => tool.name === toolName('fixture', 'echo')));
    assert.equal(body.tools.some(tool => tool.name === 'read_file'), !chatOnly);
    const tool = background ? { name: 'start_background', arguments: { tool: toolName('fixture', 'echo'), arguments_json: JSON.stringify({ text: 'Hello' }) } } : { name: toolName('fixture', 'echo'), arguments: { text: 'Hello' } };
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer('responses', ++requests === 1 ? { tool } : { text: 'MCP worked' })));
  });
  const { backend } = await fixture(t, { baseUrl, confirm: async () => true });
  if (chatOnly) await backend.dispatch('useChatWorkspace');
  await backend.dispatch('newSession'); await backend.dispatch('setPermission', { permission: 'full-access' });
  await backend.dispatch('mcp', { action: 'save', name: 'fixture', server: { url: mcpUrl + '/mcp' } });
  await backend.dispatch('send', { text: 'Use MCP' });
  await waitFor(() => backend.status === 'complete' || backend.status === 'error');
  assert.equal(backend.error || '', ''); assert.equal(calls, 1);
  if (background) {
    assert.ok(requests >= 2);
    assert.ok(publicSession(backend.session).history.some(turn => turn.backgroundReports?.[0]?.result.text === 'MCP result'));
  } else {
    assert.equal(requests, 2);
    assert.ok(backend.session.history.some(turn => turn.role === 'tool' && turn.text === 'MCP result'));
  }
});

const waitFor = async predicate => {
  const end = Date.now() + 20000;
  while (Date.now() < end) { const result = await predicate(); if (result) return result; await new Promise(done => setTimeout(done, 25)); }
  throw new Error('Timed out waiting for desktop state.');
};
const encryption = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(value).map(byte => byte ^ 173),
  decryptString: value => Buffer.from(value).map(byte => byte ^ 173).toString(),
};
test('manual compaction uses the daemon and preserves the visible transcript without continuing the task', async t => {
  let requests = 0;
  const baseUrl = await server(t, (_req, res) => {
    requests++;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(answer('responses', { text: 'User requested cats. Work remains in progress.' })));
  });
  const { backend } = await fixture(t, { baseUrl });
  await assert.rejects(backend.dispatch('compact'), /No conversation/);
  await backend.dispatch('newSession');
  backend.session.history = [{ role: 'user', text: 'Add cats. '.repeat(500) }, { role: 'assistant', text: 'Reviewing the files. '.repeat(300) }];
  const original = publicSession(backend.session).history.map(turn => turn.text);
  await sessions.saveSession(backend.session);
  backend.status = 'running';
  await assert.rejects(backend.dispatch('compact'), /current turn/);
  backend.status = 'idle';
  await backend.dispatch('compact');
  await waitFor(() => backend.status === 'complete' || backend.status === 'error');
  assert.equal(backend.error || '', '');
  assert.equal(requests, 1);
  assert.equal(backend.session.compactions.length, 1);
  assert.deepEqual(publicSession(backend.session).history.map(turn => turn.text), original);
});
async function fixture(t, { baseUrl = 'http://127.0.0.1:1/v1', protocol = 'responses', confirm = async () => false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'rodas-desktop-')), previous = process.env.RODAS_HOME;
  process.env.RODAS_HOME = join(root, 'home');
  const project = join(root, 'project'); await mkdir(project);
  await config.saveConfig({ version: 1, activeProfile: 'fixture', profiles: { fixture: { label: 'Test provider', baseUrl, protocol, model: 'test-model', authMode: 'none' } }, maxSteps: 5 });
  const vault = new KeyVault(join(root, 'keys.enc'), encryption);
  const backend = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault, confirm });
  await backend.initialize(); await backend.addProject(project);
  t.after(async () => {
    await backend.close(); await daemon.manageDaemon('stop').catch(() => {});
    if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous;
    await rm(root, { recursive: true, force: true });
  });
  return { root, project, backend, vault };
}

test('Desktop preferences persist, apply safe new-conversation defaults, and reset independently', async t => {
  const { backend, root, vault } = await fixture(t, { confirm: async () => true });
  await backend.dispatch('newSession');
  await backend.dispatch('setPermission', { permission: 'full-access' });
  const id = backend.session.id;
  await backend.dispatch('saveDesktopSettings', { settings: { theme: 'light', chatFontSize: 18, sendShortcut: 'ctrl-enter', defaultMode: 'plan', defaultPermission: 'read-only', updateIntervalMinutes: 5 } });
  assert.equal(backend.session.permission, 'full-access');
  assert.equal(backend.session.id, id);
  const persisted = await readFile(join(root, 'desktop.json'), 'utf8');
  await assert.rejects(backend.dispatch('saveDesktopSettings', { settings: { theme: 'dim', defaultPermission: 'full-access' } }), /defaultPermission/);
  assert.equal(await readFile(join(root, 'desktop.json'), 'utf8'), persisted);
  await backend.close();
  const reopened = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault }); t.after(() => reopened.close());
  await reopened.initialize();
  assert.equal(reopened.session.id, id);
  assert.equal(reopened.session.permission, 'full-access');
  assert.equal(reopened.view().desktopSettings.theme, 'light');
  assert.equal(reopened.view().desktopSettings.sendShortcut, 'ctrl-enter');
  await reopened.dispatch('newSession');
  assert.equal(reopened.session.taskMode, 'plan');
  assert.equal(reopened.session.permission, 'read-only');
  assert.equal(reopened.session.subagentPermission, 'disabled');
  const current = reopened.session.id, profile = structuredClone(reopened.config.profiles);
  await reopened.dispatch('saveDesktopSettings', { reset: true });
  assert.equal(reopened.settings().theme, 'dark');
  assert.equal(reopened.session.id, current);
  assert.equal(reopened.session.permission, 'read-only');
  assert.deepEqual(reopened.config.profiles, profile);
});

test('disabling conversation restoration leaves saved history available to open manually', async t => {
  const { backend, root, vault } = await fixture(t);
  await backend.dispatch('newSession');
  const id = backend.session.id;
  await backend.dispatch('saveDesktopSettings', { settings: { restoreConversation: false } });
  await backend.close();
  const reopened = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault }); t.after(() => reopened.close());
  await reopened.initialize();
  assert.equal(reopened.session, undefined);
  assert.ok(reopened.index.some(item => item.id === id));
  await reopened.dispatch('openSession', { id });
  assert.equal(reopened.session.id, id);
});

test('agent settings validate atomically and persist shared provider limits without changing history', async t => {
  const { backend } = await fixture(t);
  await backend.dispatch('newSession');
  const history = structuredClone(backend.session.history), id = backend.session.id;
  const before = await config.loadConfig();
  for (const patch of [{ maxSteps: 0 }, { maxRetries: 21 }, { requestTimeoutMs: 999 }, { maxTokens: 10000, contextWindow: 9000 }, { contextWindow: 4096 }, { unexpected: true }, { provider: 'missing' }]) {
    await assert.rejects(backend.dispatch('saveAgentSettings', { provider: 'fixture', ...patch }));
    assert.deepEqual(await config.loadConfig(), before);
  }
  await backend.dispatch('saveAgentSettings', { provider: 'fixture', maxSteps: 42, maxRetries: 8, maxTokens: 16384, contextWindow: 131072, requestTimeoutMs: 120000 });
  assert.equal(backend.view().agentSettings.maxSteps, 42);
  const provider = backend.view().providers.find(item => item.name === 'fixture');
  for (const [key, value] of Object.entries({ maxRetries: 8, maxTokens: 16384, contextWindow: 131072, requestTimeoutMs: 120000 })) assert.equal(provider[key], value);
  assert.equal((await config.loadConfig()).profiles.fixture.maxTokens, 16384);
  assert.equal(backend.session.id, id);
  assert.deepEqual(backend.session.history, history);
  await backend.dispatch('saveAgentSettings', { maxSteps: null, maxRetries: null, maxTokens: null, contextWindow: null, requestTimeoutMs: null });
  assert.equal(backend.view().agentSettings.maxSteps, 30);
  assert.equal(backend.config.profiles.fixture.maxRetries, undefined);
});

test('desktop recap handles an empty conversation without contacting its offline provider', async t => {
  const { backend } = await fixture(t);
  await backend.dispatch('newSession');
  const before = structuredClone(backend.session.history);
  const result = await backend.dispatch('recap');
  assert.equal(result.text, 'Nothing to recap yet. Send a message first.');
  assert.deepEqual(backend.session.history, before);
});

test('desktop attachments reach the provider as exact file references without embedding contents', async t => {
  let prompt;
  const baseUrl = await server(t, (_req, res, body) => {
    prompt = JSON.stringify(body.input);
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer('responses', { text: 'Reviewed.' })));
  });
  const { backend, project } = await fixture(t, { baseUrl });
  await writeFile(join(project, 'review.js'), 'ATTACHMENT_CONTENT_NOT_EMBEDDED');
  await backend.dispatch('send', { text: 'Review this file.', attachments: ['review.js'] });
  await waitFor(() => backend.status === 'complete');
  assert.match(prompt, /review\.js/);
  assert.match(prompt, /absolutePath/);
  assert.doesNotMatch(prompt, /ATTACHMENT_CONTENT_NOT_EMBEDDED/);
  await assert.rejects(backend.dispatch('send', { text: 'Review', attachments: ['../outside'] }), /outside/);
});

test('desktop checkpoint restore requires confirmation and preserves newer file edits', async t => {
  const { backend, project } = await fixture(t, { confirm: async () => true });
  await backend.dispatch('newSession');
  const { checkpoints } = await import('../electron/engine.mjs');
  const store = new checkpoints.CheckpointStore({ session: backend.session, cwd: project, persist: value => sessions.saveSession(value) });
  await writeFile(join(project, 'undo.txt'), 'before');
  const id = await store.capture('undo.txt', 'before', 'after');
  await writeFile(join(project, 'undo.txt'), 'after'); await store.committed(id);
  await backend.dispatch('restoreCheckpoint', { id });
  assert.equal(await readFile(join(project, 'undo.txt'), 'utf8'), 'before');
  const second = await store.capture('undo.txt', 'before', 'after');
  await writeFile(join(project, 'undo.txt'), 'newer'); await store.committed(second);
  await assert.rejects(backend.dispatch('restoreCheckpoint', { id: second }), /changed/);
  assert.equal(await readFile(join(project, 'undo.txt'), 'utf8'), 'newer');
});
test('chat without a project sends, resumes, and persists alongside project conversations', async t => {
  const baseUrl = await server(t, (_req, res, body) => {
    assert.ok(!body.tools.some(tool => tool.name === 'read_file'));
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer('responses', { text: 'Hello without a project' })));
  });
  const { backend, root, vault, project } = await fixture(t, { baseUrl });
  await backend.dispatch('useChatWorkspace');
  assert.equal(backend.project, null);
  await backend.dispatch('send', { text: 'Hello' });
  await waitFor(() => backend.status === 'complete');
  const id = backend.session.id;
  assert.equal(backend.session.chatOnly, true);
  assert.ok(backend.view().sessions.some(item => item.id === id && item.chatOnly));
  await backend.close();
  const reopened = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault }); t.after(() => reopened.close());
  await reopened.initialize();
  assert.equal(reopened.error || '', '');
  assert.equal(reopened.project, null); assert.equal(reopened.session.id, id);
  assert.equal(reopened.view().session.history.at(-1).text, 'Hello without a project');
  await reopened.addProject(project); await reopened.dispatch('newSession');
  assert.equal(reopened.session.chatOnly, undefined);
  await reopened.dispatch('openSession', { id }); assert.equal(reopened.project, null);
});

test('desktop deferred questions survive reconnect, allow independent work, and deliver answers after the current step', async t => {
  let requests = 0, stream, receivedAnswer = false;
  const baseUrl = await server(t, (_req, res, body) => {
    requests++;
    if (requests === 1) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer('responses', { tool: { name: 'ask_user', arguments: { question: 'Accent?', options: ['Mint'], wait: false } } }))); }
    else if (requests === 2) { stream = res; res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(event('response.output_text.delta', { delta: 'Working independently' })); }
    else { receivedAnswer = JSON.stringify(body).includes('Mint'); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer('responses', { text: 'Used your answer' }))); }
  });
  const { backend } = await fixture(t, { baseUrl });
  await backend.dispatch('send', { text: 'Build while asking my preference' });
  await waitFor(() => stream && backend.requests.length && backend.liveText);
  assert.equal(backend.status, 'running');
  const id = backend.session.id;
  await backend.detach(); await backend.dispatch('openSession', { id });
  await waitFor(() => backend.requests.length === 1);
  assert.equal(backend.requests[0].blocking, false);
  await backend.dispatch('reply', { id: backend.requests[0].id, value: 'Mint' });
  assert.equal(requests, 2); assert.equal(backend.requests.length, 0);
  stream.end(event('response.completed', { response: answer('responses', { text: 'Working independently' }) }));
  await waitFor(() => backend.status === 'complete' || backend.status === 'error');
  assert.equal(backend.error, ''); assert.equal(receivedAnswer, true); assert.equal(requests, 3);
  assert.match(backend.session.history.find(turn => turn.role === 'user' && turn.text.includes('Answer to question')).text, /Mint/);
});

test('providers can be deleted with confirmation, their desktop and CLI keys are removed, and another model remains available', async t => {
  let accepted = false;
  const { backend, root, vault } = await fixture(t, { confirm: async () => accepted });
  await backend.dispatch('saveProvider', { name: 'second', label: 'Second', baseUrl: 'https://second.test/v1', protocol: 'responses', model: 'second-model', apiKey: 'second-secret', makeDefault: true });
  assert.equal((await vault.entries()).second.default, 'second-secret');
  await backend.dispatch('deleteProvider', { name: 'second' });
  assert.ok(backend.config.profiles.second);
  accepted = true;
  await backend.dispatch('deleteProvider', { name: 'second' });
  assert.equal(Object.hasOwn(backend.config.profiles, 'second'), false);
  assert.equal((await vault.entries()).second, undefined);
  assert.equal(backend.config.activeProfile, 'fixture');
  assert.equal((await config.loadConfig()).credentials.profiles.second, undefined);
  assert.ok(backend.config.profiles.fixture.model === 'test-model');
  assert.ok(!JSON.stringify(await readFile(join(root, 'home', 'config.json'), 'utf8')).includes('second-secret'));
});

test('desktop MCP settings validate, persist, toggle and remove shared servers without exposing environment secrets', async t => {
  const { backend } = await fixture(t);
  await backend.dispatch('mcp', { action: 'save', name: 'fixture', server: { command: process.execPath, args: ['fixture.mjs'], env: { TOKEN: 'private-fixture' } } });
  assert.ok(!JSON.stringify(await backend.dispatch('mcp')).includes('private-fixture'));
  await backend.dispatch('mcp', { action: 'save', name: 'fixture', server: { command: process.execPath, args: ['next.mjs'] } });
  const saved = JSON.parse(await readFile(join(config.dataDir(), 'mcp.json'), 'utf8'));
  assert.equal(saved.mcpServers.fixture.env.TOKEN, 'private-fixture');
  await assert.rejects(backend.dispatch('mcp', { action: 'save', name: '__proto__', server: { command: 'node' } }));
  assert.equal((await backend.dispatch('mcp', { action: 'disable', name: 'fixture' })).servers[0].enabled, false);
  assert.equal((await backend.dispatch('mcp', { action: 'enable', name: 'fixture' })).servers[0].enabled, true);
  assert.equal((await backend.dispatch('mcp', { action: 'remove', name: 'fixture' })).servers.length, 0);
});

test('state excludes native payloads and reconstructs uncompacted full history', () => {
  const session = { id: 'test', history: [{ role: 'user', text: 'summary', compacted: true }, { role: 'assistant', text: 'answer', native: { private: 'opaque' } }], compactions: [{ history: [{ role: 'user', text: 'original' }] }] };
  const view = publicSession(session);
  assert.deepEqual(view.history.map(item => item.text), ['original', 'answer']);
  assert.equal(view.history[1].native, undefined); assert.equal(view.compactions, 1);
  assert.equal(view.permission, 'ask'); assert.equal(view.subagentPermission, 'disabled');
});

test('saved thinking is readable after completion and compaction without exposing opaque payloads', () => {
  const native = [{ type: 'reasoning', summary: [{ text: '**First**' }, { text: '**Second**' }], encrypted_content: 'private-secret' }];
  const view = publicSession({ history: [{ role: 'assistant', text: 'Done', native }], compactions: [{ history: [{ role: 'assistant', text: 'Earlier', native: [{ type: 'thinking', thinking: 'Earlier thought', signature: 'secret-signature' }] }] }] });
  assert.equal(view.history[0].thinking, 'Earlier thought');
  assert.equal(view.history[1].thinking, '**First**\n\n**Second**');
  assert.ok(!JSON.stringify(view).includes('private-secret'));
  assert.ok(!JSON.stringify(view).includes('secret-signature'));
});

test('reply attribution survives compaction archives and does not guess for older sessions', () => {
  const view = publicSession({ id: 'test', model: 'current-model', profile: 'current-provider', history: [{ role: 'assistant', text: 'Legacy answer' }, { role: 'assistant', text: 'Second answer', model: 'second-model', provider: 'second-provider', protocol: 'messages' }], compactions: [{ history: [{ role: 'assistant', text: 'First answer', model: 'first-model', provider: 'first-provider', protocol: 'responses' }] }] });
  assert.equal(view.history[0].model, 'first-model'); assert.equal(view.history[0].provider, 'first-provider');
  assert.equal(view.history[1].model, undefined); assert.equal(view.history[1].provider, undefined);
  assert.equal(view.history[2].model, 'second-model'); assert.equal(view.history[2].provider, 'second-provider');
});
test('per-model API protocols persist, route native requests, and preserve conversation history', async t => {
  const requests = [];
  const baseUrl = await server(t, (req, res, body) => {
    requests.push({ url: req.url, body });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(answer(req.url.endsWith('/messages') ? 'messages' : 'responses')));
  });
  const { backend, root, vault } = await fixture(t, { baseUrl });
  await backend.dispatch('newSession');
  backend.session.history.push({ role: 'user', text: 'Keep the original conversation.' });
  await sessions.saveSession(backend.session);
  const id = backend.session.id;
  const selected = await backend.dispatch('setProtocol', { protocol: 'messages' });
  assert.equal(selected.session.id, id);
  assert.equal(selected.session.protocol, 'messages');
  assert.equal(selected.providers[0].protocol, 'responses');
  assert.equal(selected.providers[0].modelProtocols['test-model'], 'messages');
  assert.equal(selected.session.history[0].text, 'Keep the original conversation.');
  await backend.dispatch('switchModel', { provider: 'fixture', model: 'another-model' });
  assert.equal(backend.session.protocol, 'responses');
  await backend.dispatch('switchModel', { provider: 'fixture', model: 'test-model' });
  assert.equal(backend.session.protocol, 'messages');
  await backend.dispatch('send', { text: 'Reply using the selected API.' });
  await waitFor(() => backend.status === 'complete' && backend.session.history.at(-1)?.role === 'assistant');
  assert.equal(requests.length, 1);
  assert.ok(requests[0].url.endsWith('/messages'));
  assert.equal(requests[0].body.model, 'test-model');
  assert.ok(requests[0].body.messages.some(item => JSON.stringify(item).includes('Keep the original conversation.')));
  const before = JSON.stringify((await config.loadConfig()).profiles);
  await assert.rejects(backend.dispatch('setProtocol', { protocol: 'invalid' }), /Protocol must/);
  assert.equal(JSON.stringify((await config.loadConfig()).profiles), before);
  backend.status = 'running';
  await assert.rejects(backend.dispatch('setProtocol', { protocol: 'responses' }), /current turn finishes/);
  backend.status = 'complete';
  await backend.close();
  const reopened = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault });
  t.after(() => reopened.close());
  await reopened.initialize();
  assert.equal(reopened.session.id, id);
  assert.equal(reopened.session.protocol, 'messages');
  assert.equal(reopened.session.history[0].text, 'Keep the original conversation.');
  const reset = await reopened.dispatch('setProtocol', { protocol: 'default' });
  assert.equal(reset.session.protocol, 'responses');
  assert.equal(reset.session.id, id);
  assert.ok(reset.session.history.length >= 3);
  assert.equal(Object.hasOwn((await config.loadConfig()).profiles.fixture.modelProtocols, 'test-model'), false);
});

test('failed unanswered desktop messages can be removed after errors and remain removed after reopening', async t => {
  let requests = 0;
  const baseUrl = await server(t, (_req, res) => {
    requests++;
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Fixture provider rejected the request.' } }));
  });
  const { backend, root, vault } = await fixture(t, { baseUrl });
  await backend.dispatch('configure', { key: 'maxRetries', value: 0 });
  await backend.dispatch('newSession');
  const id = backend.session.id;
  backend.session.history.push({ role: 'user', text: 'Earlier question' }, { role: 'assistant', text: 'Earlier answer' });
  await sessions.saveSession(backend.session);
  await backend.dispatch('send', { text: 'Failed request one' });
  await waitFor(() => backend.status === 'error');
  await backend.dispatch('send', { text: 'Failed request two' });
  await waitFor(() => backend.status === 'error');
  assert.equal(requests, 2);
  let view = backend.view();
  assert.deepEqual(view.session.history.filter(turn => Number.isInteger(turn.deleteIndex)).map(turn => turn.text), ['Failed request one', 'Failed request two']);
  await assert.rejects(backend.dispatch('deleteFailedMessage', { sessionId: id, index: 0, text: 'Earlier question' }), /already has a response/);
  await assert.rejects(backend.dispatch('deleteFailedMessage', { sessionId: id, index: 2, text: 'stale text' }), /changed/);
  await assert.rejects(backend.dispatch('deleteFailedMessage', { sessionId: 'another-session', index: 2, text: 'Failed request one' }), /no longer selected/);
  backend.status = 'running';
  await assert.rejects(backend.dispatch('deleteFailedMessage', { sessionId: id, index: 2, text: 'Failed request one' }), /Stop the current turn/);
  backend.status = 'error';
  view = await backend.dispatch('deleteFailedMessage', { sessionId: id, index: 2, text: 'Failed request one' });
  assert.equal(view.session.id, id);
  assert.deepEqual(view.session.history.map(turn => turn.text), ['Earlier question', 'Earlier answer', 'Failed request two']);
  await backend.close();
  const reopened = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault });
  t.after(() => reopened.close());
  await reopened.initialize();
  view = reopened.view();
  assert.equal(view.session.history.at(-1).deleteIndex, 2);
  view = await reopened.dispatch('deleteFailedMessage', { sessionId: id, index: 2, text: 'Failed request two' });
  assert.deepEqual(view.session.history.map(turn => turn.text), ['Earlier question', 'Earlier answer']);
  assert.equal(view.error, '');
  assert.equal(view.status, 'idle');
  assert.equal(requests, 2);
  const saved = await sessions.loadSession(id, reopened.profile('fixture'), reopened.project);
  assert.equal(saved.history.length, 2);
  assert.equal(saved.run, undefined);
});

test('failed-message deletion preserves completed tool calls and compaction archives', () => {
  const view = publicSession({ run: { status: 'error' }, compactions: [{ history: [{ role: 'user', text: 'Archived' }] }], history: [
    { role: 'user', text: 'Edit a file' }, { role: 'assistant', text: '', native: [] }, { role: 'tool', text: 'File changed' },
    { role: 'user', text: 'Failed follow-up' },
  ] });
  assert.deepEqual(view.history.filter(turn => Number.isInteger(turn.deleteIndex)).map(turn => turn.text), ['Failed follow-up']);
  assert.equal(publicSession({ run: { status: 'complete' }, history: [{ role: 'user', text: 'Successful request' }] }).history[0].deleteIndex, undefined);
});

test('project selection and safe defaults persist across desktop restarts', async t => {
  const { backend, root, vault, project } = await fixture(t);
  const canonicalProject = await realpath(project);
  assert.equal(backend.project, canonicalProject);
  await backend.dispatch('newSession'); const id = backend.session.id;
  assert.equal(backend.view().session.permission, 'ask');
  await backend.close();
  const second = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault }); t.after(() => second.close());
  await second.initialize();
  assert.equal(second.project, canonicalProject); assert.equal(second.session.id, id); assert.equal(second.view().session.taskMode, 'edit');
});

test('desktop skill browsing, activation, deactivation, imports, and resume persist without model requests', async t => {
  const { backend, root, vault } = await fixture(t);
  const catalog = await backend.dispatch('skills');
  assert.ok(catalog.entries.length >= 50); assert.equal(backend.session, null);
  const preview = await backend.dispatch('skills', { action: 'show', name: 'javascript' });
  assert.ok(preview.detail.body); assert.equal(backend.session, null);
  await backend.dispatch('skills', { action: 'use', name: 'javascript' }); const id = backend.session.id;
  assert.deepEqual(backend.view().session.skills, ['javascript']);
  await backend.dispatch('skills', { action: 'off', name: 'javascript' });
  assert.deepEqual(backend.view().session.skills, []); assert.deepEqual(backend.view().session.disabledSkills, ['javascript']);
  await backend.dispatch('skills', { action: 'use', name: 'javascript' });
  const source = join(root, 'custom'); await mkdir(source); await writeFile(join(source, 'SKILL.md'), '---\nname: local-workflow\ndescription: Local fixture work.\n---\nLocal instructions.');
  const imported = await backend.dispatch('skills', { action: 'add', source });
  assert.ok(imported.entries.some(item => item.name === 'local-workflow' && item.source === 'workspace'));
  await assert.rejects(backend.dispatch('skills', { action: 'use', name: 'missing' }), /Unknown skill/);
  assert.deepEqual(backend.session.skills, ['javascript']);
  await backend.close();
  const restored = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault }); t.after(() => restored.close());
  await restored.initialize(); assert.equal(restored.session.id, id);
  assert.deepEqual(restored.view().session.skills, ['javascript']); assert.deepEqual(restored.view().session.disabledSkills, []);
});

test('desktop retry preferences validate before mutation and reach the daemon request', async t => {
  let requests = 0;
  const baseUrl = await server(t, (_req, res) => { requests++; res.writeHead(503, { 'retry-after': '0' }); res.end('busy'); });
  const { backend } = await fixture(t, { baseUrl });
  await backend.dispatch('configure', { key: 'maxRetries', value: 3 });
  for (const value of [-1, 21, 2.5, '3', null]) await assert.rejects(backend.dispatch('configure', { key: 'maxRetries', value }), /maxRetries/);
  assert.equal((await config.loadConfig()).profiles.fixture.maxRetries, 3);
  await backend.dispatch('send', { text: 'Try provider' }); await waitFor(() => backend.status === 'error');
  assert.equal(requests, 4); assert.match(backend.view().error, /503/);
  await backend.dispatch('configure', { key: 'maxRetries', value: 'default' });
  assert.equal((await config.loadConfig()).profiles.fixture.maxRetries, undefined);
  assert.equal(backend.view().providers[0].maxRetries, 5);
});

test('desktop continue and retry keep saved context without adding a user message or repeating an edit', async t => {
  let requests = 0, release;
  const baseUrl = await server(t, async (_req, res, body) => {
    requests++;
    if (requests === 1) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { tool: { name: 'write_file', arguments: { path: 'once.txt', content: 'Write once' } } }))); }
    else if (requests === 2) { res.writeHead(400); res.end('Fixture request failure'); }
    else {
      assert.equal(body.input.filter(item => item.role === 'user').length, 1);
      assert.ok(body.input.some(item => item.type === 'function_call_output' && item.output.includes('Wrote once.txt')));
      await new Promise(done => { release = done; });
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { text: 'Recovered with context.' })));
    }
  });
  const { backend, project } = await fixture(t, { baseUrl, confirm: async () => true });
  await backend.dispatch('configure', { key: 'maxRetries', value: 0 });
  await assert.rejects(backend.dispatch('continueTask'), /No conversation/);
  await backend.dispatch('newSession'); await backend.dispatch('setPermission', { permission: 'full-access' });
  await backend.dispatch('send', { text: 'Write once.txt' }); await waitFor(() => backend.status === 'error');
  const id = backend.session.id;
  await backend.dispatch('continueTask'); await waitFor(() => release);
  await assert.rejects(backend.dispatch('continueTask'), /already running/);
  release(); await waitFor(() => backend.status === 'complete');
  assert.equal(requests, 3); assert.equal(backend.session.id, id);
  assert.equal(backend.session.history.filter(item => item.role === 'tool').length, 1);
  assert.equal(await readFile(join(project, 'once.txt'), 'utf8'), 'Write once');
  assert.equal(backend.view().session.history.at(-1).text, 'Recovered with context.');
});

for (const consent of [true, false]) {
  test('agent-requested desktop skill activation asks once and persists consent ' + consent, async t => {
    let requests = 0;
    const baseUrl = await server(t, (_req, res, body) => {
      requests++;
      res.writeHead(200, { 'content-type': 'application/json' });
      if (requests === 1) res.end(JSON.stringify(answer('responses', { tool: { name: 'load_skill', arguments: { name: 'html', resource: 'SKILL.md', start_line: 1, end_line: 100 } } })));
      else { assert.equal(body.instructions.includes('Active skill $html'), consent); res.end(JSON.stringify(answer('responses', { text: 'Finished skill request' }))); }
    });
    const { backend } = await fixture(t, { baseUrl });
    await backend.dispatch('send', { text: 'Build a page' });
    await waitFor(() => backend.requests.length);
    assert.equal(backend.requests[0].kind, 'approve'); assert.equal(backend.requests[0].args[0], 'skill');
    assert.deepEqual(backend.view().session.skills, []);
    await backend.dispatch('reply', { id: backend.requests[0].id, value: consent });
    await waitFor(() => backend.status === 'complete');
    assert.deepEqual(backend.view().session.skills, consent ? ['html'] : []);
    assert.deepEqual((await sessions.loadSession(backend.session.id, backend.profile('fixture'), backend.project)).skills || [], consent ? ['html'] : []);
    assert.equal(requests, 2);
  });
}

test('desktop skill choices during a turn reach the following model request without queueing commands', async t => {
  let requests = 0, release, received;
  const baseUrl = await server(t, async (_req, res, body) => {
    requests++;
    if (requests === 1) {
      await new Promise(done => { release = done; });
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { tool: { name: 'list_files', arguments: { path: '.', recursive: false } } })));
    } else { received = body; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { text: 'Used selected workflow' }))); }
  });
  const { backend } = await fixture(t, { baseUrl });
  await backend.dispatch('send', { text: 'Explore' }); await waitFor(() => release);
  await backend.dispatch('skills', { action: 'use', name: 'javascript' });
  release(); await waitFor(() => backend.status === 'complete');
  assert.match(received.instructions, /Active skill \$javascript/);
  assert.deepEqual(backend.view().session.skills, ['javascript']);
  assert.equal(backend.session.pendingMessages?.length || 0, 0); assert.equal(requests, 2);
});

test('project path aliases resolve to one canonical project across restarts', async t => {
  const { backend, root, vault, project } = await fixture(t);
  const canonicalProject = await realpath(project), alias = join(root, 'project-alias');
  await symlink(canonicalProject, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.notEqual(alias, canonicalProject);
  await backend.addProject(alias);
  assert.equal(backend.project, canonicalProject);
  assert.deepEqual(backend.preferences.projects, [canonicalProject]);
  await backend.dispatch('newSession'); const id = backend.session.id;
  await backend.close();
  const restored = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault }); t.after(() => restored.close());
  await restored.initialize();
  assert.equal(restored.project, canonicalProject);
  assert.equal(restored.session.cwd, canonicalProject);
  assert.equal(restored.session.id, id);
  assert.deepEqual(restored.preferences.projects, [canonicalProject]);
});

test('deleting the selected conversation requires confirmation and persists after restart', async t => {
  let consent = false, confirmations = 0;
  const { backend, root, vault, project } = await fixture(t, { confirm: async (title, text) => { confirmations++; assert.equal(title, 'Delete conversation'); assert.match(text, /Project files will be kept/); return consent; } });
  await backend.dispatch('newSession'); const id = backend.session.id;
  await writeFile(join(project, 'keep.txt'), 'Keep this project file');
  await mkdir(join(config.dataDir(), 'checkpoints', id), { recursive: true });
  await writeFile(join(config.dataDir(), 'checkpoints', id, 'snapshot.json'), '{}');
  await backend.dispatch('deleteSession', { id });
  assert.equal(backend.session.id, id); assert.equal(backend.view().sessions.length, 1);
  consent = true; await backend.dispatch('deleteSession', { id });
  assert.equal(confirmations, 2); assert.equal(backend.session, null); assert.equal(backend.view().sessions.length, 0);
  await assert.rejects(readFile(join(config.dataDir(), 'sessions', id + '.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(config.dataDir(), 'checkpoints', id, 'snapshot.json')), { code: 'ENOENT' });
  assert.equal(await readFile(join(project, 'keep.txt'), 'utf8'), 'Keep this project file');
  await backend.close();
  const restored = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault }); t.after(() => restored.close());
  await restored.initialize(); assert.equal(restored.session, undefined); assert.equal(restored.view().sessions.length, 0);
});

test('deleting another conversation preserves the selected one and refuses invalid or locked IDs', async t => {
  const { backend } = await fixture(t, { confirm: async () => true });
  await backend.dispatch('newSession'); const first = backend.session.id;
  await backend.dispatch('newSession'); const second = backend.session.id;
  const other = new locks.SessionLeases(); await other.acquire(first); t.after(() => other.close());
  await assert.rejects(backend.dispatch('deleteSession', { id: first }), /already open/);
  assert.equal(backend.session.id, second); assert.equal(backend.view().sessions.length, 2);
  await other.close(); await backend.dispatch('deleteSession', { id: first });
  assert.equal(backend.session.id, second); assert.deepEqual(backend.view().sessions.map(item => item.id), [second]);
  await assert.rejects(backend.dispatch('deleteSession', { id: '../anything' }), /Invalid/);
  await assert.rejects(backend.dispatch('deleteSession', { id: first }), /not found/);
});

test('deletion refuses active daemon tasks before asking for confirmation', async t => {
  const { backend } = await fixture(t, { confirm: async () => assert.fail('Must stop first') });
  await backend.dispatch('newSession'); const id = backend.session.id;
  backend.api.daemon = { ...backend.api.daemon, findActiveTask: async () => ({ status: 'running' }) };
  await assert.rejects(backend.dispatch('deleteSession', { id }), /Stop this conversation/);
  assert.equal(backend.session.id, id); assert.equal(backend.view().sessions.length, 1);
});

test('reasoning is saved per provider and model without changing conversation history', async t => {
  const { backend, root, vault } = await fixture(t);
  await backend.dispatch('setReasoning', { effort: 'high' });
  assert.equal(backend.view().reasoning.effort, 'high');
  await backend.dispatch('newSession'); const id = backend.session.id;
  backend.session.history.push({ role: 'user', text: 'Keep this conversation.' });
  await sessions.saveSession(backend.session);
  await backend.dispatch('switchModel', { provider: 'fixture', model: 'other-model' });
  assert.equal(backend.view().reasoning.effort, 'default');
  await backend.dispatch('setReasoning', { effort: 'low' });
  await backend.dispatch('switchModel', { provider: 'fixture', model: 'test-model' });
  assert.equal(backend.view().reasoning.effort, 'high');
  assert.equal(backend.session.id, id); assert.equal(backend.session.history[0].text, 'Keep this conversation.');
  await backend.dispatch('saveProvider', { name: 'second', baseUrl: 'https://example.com/v1', protocol: 'responses', model: 'test-model' });
  await backend.dispatch('switchModel', { provider: 'second', model: 'test-model' });
  assert.equal(backend.view().reasoning.effort, 'default');
  await backend.dispatch('switchModel', { provider: 'fixture', model: 'test-model' });
  await backend.close();
  const restored = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault }); t.after(() => restored.close());
  await restored.initialize();
  assert.equal(restored.view().reasoning.effort, 'high');
  assert.equal(restored.session.id, id); assert.equal(restored.session.history[0].text, 'Keep this conversation.');
});

test('discovered reasoning levels are enforced and sent through the native Responses request', async t => {
  let payload;
  const baseUrl = await server(t, (req, res, body) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: 'test-model', supported_reasoning_efforts: ['low', 'max'] }] }));
    else { payload = body; res.end(JSON.stringify(answer('responses', { text: 'Reasoned answer.' }))); }
  });
  const { backend } = await fixture(t, { baseUrl });
  await backend.dispatch('models');
  assert.deepEqual(backend.view().reasoning.levels, ['low', 'max']);
  const before = await readFile(config.configPath(), 'utf8');
  await assert.rejects(backend.dispatch('setReasoning', { effort: 'high' }), /Unsupported/);
  assert.equal(await readFile(config.configPath(), 'utf8'), before);
  await backend.dispatch('setReasoning', { effort: 'max' });
  await backend.dispatch('send', { text: 'Think carefully.' });
  await waitFor(() => backend.status === 'complete');
  assert.equal(payload.reasoning.effort, 'max');
  assert.equal(backend.view().reasoning.effort, 'max');
  backend.status = 'running';
  await assert.rejects(backend.dispatch('setReasoning', { effort: 'default' }), /current turn/);
  backend.status = 'complete';
});

test('models explicitly without reasoning offer only the provider default', async t => {
  const baseUrl = await server(t, (_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'test-model', reasoning: false }] })); });
  const { backend } = await fixture(t, { baseUrl }); await backend.dispatch('models');
  assert.deepEqual(backend.view().reasoning.levels, []);
  await assert.rejects(backend.dispatch('setReasoning', { effort: 'low' }), /Unsupported/);
  await backend.dispatch('setReasoning', { effort: 'default' });
  assert.equal(backend.view().reasoning.effort, 'default');
});
test('unknown actions and malformed values fail before mutation', async t => {
  const { backend } = await fixture(t); await backend.dispatch('newSession');
  for (const action of ['eval', 'readFile', '__proto__', 'constructor']) await assert.rejects(backend.dispatch(action), /Unknown/);
  await assert.rejects(backend.dispatch('send', { text: '' }), /message/);
  await assert.rejects(backend.dispatch('send', { text: 'hello', timing: 'now' }), /timing/);
  await assert.rejects(backend.dispatch('setPermission', { permission: 'god-mode' }), /permission/);
  await assert.rejects(backend.dispatch('setMode', { mode: 'bypass' }), /mode/);
  assert.equal(backend.session.permission, 'ask');
});
test('full access and subagents need explicit confirmation; Plan remains visible', async t => {
  let allow = false, calls = 0;
  const { backend } = await fixture(t, { confirm: async () => { calls++; return allow; } });
  await backend.dispatch('newSession');
  await backend.dispatch('setPermission', { permission: 'full-access' }); assert.equal(backend.session.permission, 'ask');
  await backend.dispatch('setSubagents', { permission: 'auto-edit' }); assert.equal(backend.session.subagentPermission, 'disabled');
  allow = true;
  await backend.dispatch('setPermission', { permission: 'full-access' });
  await backend.dispatch('setSubagents', { permission: 'read-only' });
  await backend.dispatch('setMode', { mode: 'plan' });
  assert.equal(calls, 4); assert.equal(backend.view().session.taskMode, 'plan');
  const saved = JSON.parse(await readFile(join(config.dataDir(), 'sessions', backend.session.id + '.json'), 'utf8'));
  assert.equal(saved.permission, 'full-access'); assert.equal(saved.subagentPermission, 'read-only'); assert.equal(saved.taskMode, 'plan');
});
test('provider setup saves multiple desktop keys encrypted without leaking them to config or views', async t => {
  const { backend, root, vault } = await fixture(t);
  const provider = { name: 'custom', label: 'My provider', baseUrl: 'https://example.com/v1', protocol: 'messages', model: 'model-a', makeDefault: true };
  await backend.dispatch('saveProvider', { ...provider, keyName: 'work', apiKey: 'desktop-secret-one' });
  await backend.dispatch('saveProvider', { ...provider, keyName: 'personal', apiKey: 'desktop-secret-two' });
  const settings = backend.view(); const p = settings.providers.find(item => item.name === 'custom');
  assert.deepEqual(p.keys, ['work', 'personal']); assert.equal(p.activeKey, 'personal'); assert.equal(settings.activeProfile, 'custom');
  assert.equal(JSON.stringify(settings).includes('desktop-secret'), false);
  assert.equal((await readFile(join(root, 'keys.enc'), 'utf8')).includes('desktop-secret'), false);
  assert.equal((await readFile(config.configPath(), 'utf8')).includes('desktop-secret'), false);
  assert.equal((await vault.entries()).custom.work, 'desktop-secret-one');
  const loaded = await config.loadConfig(); assert.equal(config.savedKeys(loaded, 'custom').length, 0);
});
test('vault refuses unencrypted fallback and invalid key values', async t => {
  const { root } = await fixture(t);
  const disabled = new KeyVault(join(root, 'disabled.enc'), { ...encryption, isEncryptionAvailable: () => false });
  await assert.rejects(disabled.save('fixture', 'name', 'secret'), /unavailable/);
  const insecure = new KeyVault(join(root, 'insecure.enc'), { ...encryption, getSelectedStorageBackend: () => 'basic_text' });
  await assert.rejects(insecure.save('fixture', 'name', 'secret'), /unavailable/);
  const vault = new KeyVault(join(root, 'valid.enc'), encryption);
  await assert.rejects(vault.save('fixture', 'name', 'has spaces'), /without whitespace/);
});
test('invalid provider profiles leave persisted configuration intact', async t => {
  const { backend } = await fixture(t); const before = await readFile(config.configPath(), 'utf8');
  for (const patch of [{ name: '__proto__' }, { baseUrl: 'file:///secret' }, { baseUrl: 'https://user:secret@example.com' }, { protocol: 'unknown' }]) {
    await assert.rejects(backend.dispatch('saveProvider', { name: 'bad', label: 'Bad', baseUrl: 'https://example.com/v1', protocol: 'responses', model: 'test', ...patch }));
  }
  assert.equal(await readFile(config.configPath(), 'utf8'), before);
});
test('model visibility and protocol switching preserve the conversation ID and full history', async t => {
  const { backend } = await fixture(t);
  await backend.dispatch('newSession'); const id = backend.session.id;
  backend.session.history.push({ role: 'user', text: 'Keep this prompt' }, { role: 'assistant', text: 'Keep this answer', native: answer('responses', { text: 'Keep this answer' }).output });
  await sessions.saveSession(backend.session);
  await backend.dispatch('saveProvider', { name: 'other', baseUrl: 'https://example.com/v1', protocol: 'messages', model: 'new-model', enabledModels: ['new-model'], knownModels: ['new-model', 'hidden'] });
  await backend.dispatch('switchModel', { provider: 'other', model: 'new-model' });
  assert.equal(backend.session.id, id); assert.equal(backend.session.protocol, 'messages');
  assert.deepEqual(backend.view().session.history.map(item => item.text), ['Keep this prompt', 'Keep this answer']);
  assert.deepEqual((await config.loadConfig()).profiles.other.enabledModels, ['new-model']);
});
test('session locks prevent concurrent idle edits by CLI and desktop', async t => {
  const { backend } = await fixture(t); await backend.dispatch('newSession');
  const other = new locks.SessionLeases();
  await assert.rejects(other.acquire(backend.session.id), /already open/);
  await backend.detach(); await other.acquire(backend.session.id); await other.close();
});
test('streaming, detachment, pending approval and reconnect preserve exactly one provider request', async t => {
  let requests = 0;
  const baseUrl = await server(t, (req, res) => {
    requests++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer('responses', requests === 1 ? { tool: { name: 'write_file', arguments: { path: 'hello.txt', content: 'Built from desktop\n' } } } : { text: 'Created hello.txt with the requested content.' })));
  });
  const { backend, root, vault, project } = await fixture(t, { baseUrl });
  await backend.dispatch('send', { text: 'Create hello.txt' }); const id = backend.session.id;
  await waitFor(() => backend.requests.length); assert.equal(requests, 1);
  await backend.close();
  const second = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault }); t.after(() => second.close());
  await second.initialize(); assert.equal(second.session.id, id); assert.equal(second.requests.length, 1); assert.equal(requests, 1);
  await second.dispatch('reply', { id: second.requests[0].id, value: true });
  await waitFor(() => second.status === 'complete');
  assert.equal(requests, 2); assert.equal(await readFile(join(project, 'hello.txt'), 'utf8'), 'Built from desktop\n');
  const result = second.view().session.history.find(turn => turn.role === 'tool');
  assert.equal(result.change.path, 'hello.txt'); assert.ok(result.change.added > 0); assert.match(result.change.diff, /Built from desktop/);
  assert.equal(second.view().session.history.at(-1).text, 'Created hello.txt with the requested content.');
});
test('questions can be answered and queued follow-ups run after the current turn', async t => {
  let requests = 0;
  const baseUrl = await server(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer('responses', ++requests === 1 ? { tool: { name: 'ask_user', arguments: { question: 'Choose a color', options: ['Blue', 'Green'] } } } : { text: 'Finished ' + requests })));
  });
  const { backend } = await fixture(t, { baseUrl });
  await backend.dispatch('send', { text: 'Ask me a question' });
  await waitFor(() => backend.requests.length);
  await backend.dispatch('send', { text: 'Then do this follow-up', timing: 'after' });
  assert.equal(backend.session.pendingMessages[0].timing, 'after');
  await backend.dispatch('setPermission', { permission: 'read-only' });
  await backend.dispatch('reply', { id: backend.requests[0].id, value: 'Green' });
  await waitFor(() => backend.status === 'complete');
  assert.equal(requests, 3);
  assert.deepEqual(backend.session.history.filter(item => item.role === 'user').map(item => item.text), ['Ask me a question', 'Then do this follow-up']);
  assert.equal(backend.session.history.find(item => item.role === 'tool').text, 'Green');
});
test('a live stream restores text and thinking after reconnect without response truncation', async t => {
  let response, requests = 0;
  const baseUrl = await server(t, (_req, res) => { requests++; response = res; res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(event('response.reasoning_summary_text.delta', { delta: 'Inspecting the project' })); });
  const { backend } = await fixture(t, { baseUrl });
  await backend.dispatch('send', { text: 'Think then answer' });
  await waitFor(() => backend.liveThinking);
  const id = backend.session.id;
  await backend.detach(); await backend.dispatch('openSession', { id });
  assert.equal(backend.liveThinking, 'Inspecting the project');
  const text = 'A complete response. '.repeat(1500);
  response.write(event('response.output_text.delta', { delta: text }));
  response.end(event('response.completed', { response: answer('responses', { text }) }));
  await waitFor(() => backend.status === 'complete');
  assert.equal(requests, 1); assert.equal(backend.view().session.history.at(-1).text, text); assert.equal(backend.liveThinking, '');
  await backend.dispatch('send', { text: 'Another turn' });
  await waitFor(() => requests === 2); await backend.dispatch('cancel');
  await waitFor(() => !['running', 'waiting'].includes(backend.status));
});
test('event replay is idempotent and public state omits daemon authentication', async t => {
  const { backend } = await fixture(t); await backend.dispatch('newSession');
  backend.info = { token: 'private-daemon-token', port: 1234 };
  backend.event({ seq: 1, name: 'onText', args: ['hello'] }); backend.event({ seq: 1, name: 'onText', args: ['hello'] });
  assert.equal(backend.liveText, 'hello'); assert.equal(JSON.stringify(backend.view()).includes('private-daemon-token'), false);
});
for (const protocol of ['responses', 'messages', 'chat-completions', 'gemini', 'gemini-interactions']) test('desktop uses native ' + protocol + ' requests with runtime vault keys', async t => {
  let requests = 0;
  const baseUrl = await server(t, (req, res, body) => {
    requests++;
    if (protocol === 'responses') { assert.ok(req.url.endsWith('/responses')); assert.ok(Array.isArray(body.input)); }
    else if (protocol === 'messages') { assert.ok(req.url.endsWith('/messages')); assert.ok(Array.isArray(body.messages)); }
    else if (protocol === 'chat-completions') { assert.ok(req.url.endsWith('/chat/completions')); assert.ok(Array.isArray(body.messages)); }
    else if (protocol === 'gemini') { assert.match(req.url, /streamGenerateContent/); assert.ok(Array.isArray(body.contents)); }
    else { assert.ok(req.url.endsWith('/interactions')); assert.ok(body.model); }
    assert.equal(req.headers[protocol === 'messages' ? 'x-api-key' : protocol.startsWith('gemini') ? 'x-goog-api-key' : 'authorization'], protocol === 'messages' || protocol.startsWith('gemini') ? 'desktop-runtime-secret' : 'Bearer desktop-runtime-secret');
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer(protocol, { text: 'Native ' + protocol })));
  });
  const { backend } = await fixture(t, { baseUrl, protocol });
  await backend.dispatch('saveProvider', { name: 'fixture', baseUrl, protocol, model: 'test-model', authMode: 'key', keyName: 'desktop', apiKey: 'desktop-runtime-secret' });
  await backend.dispatch('send', { text: 'Hello natively' });
  await waitFor(() => backend.status === 'complete' || backend.status === 'error');
  assert.equal(backend.status, 'complete', backend.error); assert.equal(requests, 1);
  assert.equal(backend.session.history.at(-1).text, 'Native ' + protocol);
  assert.equal(backend.view().session.history.at(-1).model, 'test-model'); assert.equal(backend.view().session.history.at(-1).provider, 'fixture');
  const saved = await readFile(join(config.dataDir(), 'sessions', backend.session.id + '.json'), 'utf8');
  assert.equal(saved.includes('desktop-runtime-secret'), false);
});
test('Desktop interrupted response survives retry, restart and transcript grouping', async t => {
  let requests = 0;
  const baseUrl = await server(t, (_req, res) => {
    requests++;
    if (requests === 1) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(event('response.reasoning_summary_text.delta', { delta: 'Saved thinking draft' }) + event('response.output_text.delta', { delta: 'Saved response draft' }));
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer('responses', { text: 'Recovered final answer' })));
    }
  });
  const { backend, root, vault } = await fixture(t, { baseUrl });
  await backend.dispatch('configure', { key: 'maxRetries', value: 1 });
  await backend.dispatch('send', { text: 'Keep partial output' });
  await waitFor(() => backend.status === 'complete' || backend.status === 'error');
  assert.equal(backend.status, 'complete', backend.error);
  assert.equal(requests, 2);
  const view = backend.view();
  const draft = view.session.history.find(turn => turn.interruptedResponse);
  assert.equal(draft.interruptedResponse.text, 'Saved response draft');
  assert.equal(draft.interruptedResponse.thinking, 'Saved thinking draft');
  assert.equal(view.session.history.filter(turn => turn.interruptedResponse).length, 1);
  assert.equal(view.session.history.at(-1).text, 'Recovered final answer');
  await backend.close();
  const restored = new DesktopBackend({ statePath: join(root, 'desktop.json'), vault });
  t.after(() => restored.close());
  await restored.initialize();
  assert.equal(restored.view().session.history.find(turn => turn.interruptedResponse).interruptedResponse.text, 'Saved response draft');
});
