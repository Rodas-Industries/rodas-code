import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { UI, clean } from '../src/ui.mjs';
import { main } from '../src/cli.mjs';
import { defaults, saveConfig, saveCredentials, loadConfig, upsertKey, savedKeys, PRESETS } from '../src/config.mjs';
import { newSession, saveSession, loadSession, listSessions, sessionMarkdown, exportSession } from '../src/session.mjs';
import { workspaceDiff } from '../src/workspace.mjs';
import { workspace, server, answer } from './helpers.mjs';
import { manageDaemon, findActiveTask } from '../src/daemon-client.mjs';
import { manageHooks } from '../src/hooks.mjs';

async function environment(t) {
  const cwd = await workspace(t), home = await workspace(t);
  const names = ['RODAS_HOME', 'RODAS_MODEL', 'RODAS_BASE_URL', 'RODAS_API_KEY'];
  const previous = names.map(name => [name, process.env[name]]);
  names.forEach(name => delete process.env[name]); process.env.RODAS_HOME = home;
  const descriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  t.after(() => { previous.forEach(([name, value]) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; }); if (descriptor) Object.defineProperty(process.stdin, 'isTTY', descriptor); else delete process.stdin.isTTY; });
  const config = defaults(); config.activeProfile = 'alpha';
  config.profiles = {
    alpha: { protocol: 'responses', baseUrl: 'https://alpha.invalid/v1', model: 'shared', authMode: 'none' },
    beta: { protocol: 'messages', baseUrl: 'https://beta.invalid/v1', model: 'other', authMode: 'none' },
  };
  await saveConfig(config);
  return { cwd, home, config };
}
function script(prompts, choices = [], answers = []) {
  const logs = [], selections = [];
  return { logs, selections, c: (_, text) => text, muted: text => text, info: text => logs.push(text), line: (text = '') => logs.push(text), error: text => logs.push('ERROR ' + text), banner() {}, startSpinner() {}, stopSpinner() {}, watchCancel: () => () => {},
    prompt: async () => prompts.shift() ?? null,
    question: async () => answers.shift() ?? null,
    approve: async () => true,
    async select(title, items, options) { selections.push({ title, items, options }); assert.ok(choices.length, 'Unexpected menu: ' + title); const value = choices.shift(); assert.ok(value === null || items.some(item => item.value === value), 'Invalid selection: ' + value); return value; },
  };
}

test('per-model protocol command changes native requests and retains the conversation', async t => {
  const { cwd, config } = await environment(t), requests = [];
  config.profiles.alpha.baseUrl = await server(t, (req, res, body) => {
    requests.push({ url: req.url, body });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(answer(req.url.endsWith('/messages') ? 'messages' : 'responses')));
  });
  await saveConfig(config);
  const ui = script(['First question', '/protocol messages', 'Second question', '/protocol status', '/model alpha/other', 'Third question', '/model alpha/shared', '/protocol default', '/exit']);
  const result = await main(['--cwd', cwd], { ui });
  assert.deepEqual(requests.map(item => item.url), ['/v1/responses', '/v1/messages', '/v1/responses']);
  assert.ok(JSON.stringify(requests[1].body.messages).includes('First question'));
  assert.ok(JSON.stringify(requests[2].body.input).includes('Second question'));
  const saved = await loadSession(result.sessionId, { ...config.profiles.alpha, name: 'alpha' }, cwd);
  assert.equal(saved.history.filter(turn => turn.role === 'user').length, 3);
  assert.equal(saved.protocol, 'responses');
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join(String.fromCharCode(10)));
  assert.equal(Object.hasOwn((await loadConfig()).profiles.alpha.modelProtocols, 'shared'), false);
});

test('retry preferences validate, persist per provider, and apply to the next task', async t => {
  const { cwd, config } = await environment(t); let requests = 0;
  config.profiles.alpha.baseUrl = await server(t, (_req, res) => {
    requests++;
    if (requests < 4) { res.writeHead(503, { 'retry-after': '0' }); res.end('busy'); }
    else { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { text: 'Recovered' }))); }
  }); await saveConfig(config);
  const ui = script(['/config set maxRetries 3', '/config set maxRetries -1', '/config set maxRetries 21', '/config set maxRetries 2.5', '/config', 'Do the task', '/exit']);
  await main(['--cwd', cwd], { ui });
  assert.equal(requests, 4); assert.equal((await loadConfig()).profiles.alpha.maxRetries, 3);
  assert.ok(ui.logs.some(line => /maxRetries: 3/.test(line)));
  assert.equal(ui.logs.filter(line => /ERROR.*maxRetries/.test(line)).length, 3);
  assert.ok(ui.logs.some(line => /Retry 3\/3/.test(line)));
  await main(['--cwd', cwd], { ui: script(['/config set maxRetries default', '/exit']) });
  assert.equal((await loadConfig()).profiles.alpha.maxRetries, undefined);
});
test('router HUD follows provider and key selection and exposes account details through status', async t => {
  const { cwd, config } = await environment(t);
  const requests = [];
  const baseUrl = await server(t, (req, res) => {
    requests.push({ url: req.url, key: req.headers.authorization });
    assert.equal(req.url, '/v1/account');
    const backup = req.headers.authorization === 'Bearer fixture-backup-secret';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'account', creditsEnabled: true, balance: backup ? 7 : 2, availableBalance: backup ? 7 : 2, reservedCredits: 0, key: { creditLimit: null, creditsRemaining: null }, quota: { account: { rpm: { limit: 100, used: 12, remaining: 88, retryAfter: 0 }, rph: { limit: 1000, used: 80, remaining: 920, retryAfter: 0 } } } }));
  });
  config.profiles.alpha = { ...config.profiles.alpha, baseUrl, routerAccount: true };
  upsertKey(config, 'alpha', 'primary', 'fixture-primary-secret'); upsertKey(config, 'alpha', 'backup', 'fixture-backup-secret');
  await saveConfig(config); await saveCredentials(config);
  const output = script([]); let step = 0;
  const ready = async value => { for (let i = 0; i < 100 && !output.accountHud(200).join(' ').includes(value); i++) await new Promise(resolve => setTimeout(resolve, 10)); assert.ok(output.accountHud(200).join(' ').includes(value)); };
  output.prompt = async () => {
    switch (step++) {
      case 0: await ready('Balance 2 cr'); assert.ok(output.screenHeader().some(line => line.includes('RPM 88/100 left'))); return '/status';
      case 1: return '/key backup';
      case 2: await ready('Balance 7 cr'); return '/provider beta';
      case 3: assert.deepEqual(output.accountHud(200), []); assert.ok(!output.screenHeader().some(line => line.includes('Balance'))); return '/provider alpha';
      case 4: await ready('Balance 7 cr'); return '/config set routerAccount false';
      case 5: assert.deepEqual(output.accountHud(200), []); return '/config set routerAccount true';
      case 6: await ready('Balance 7 cr'); return '/exit';
      default: throw new Error('Unexpected prompt');
    }
  };
  await main(['--cwd', cwd], { ui: output });
  assert.ok(requests.some(item => item.key === 'Bearer fixture-primary-secret'));
  assert.ok(requests.some(item => item.key === 'Bearer fixture-backup-secret'));
  assert.ok(output.logs.some(line => line.includes('account RPM: 12 used')));
  assert.ok(!output.logs.some(line => line.startsWith('ERROR')), output.logs.join('\n'));
  assert.ok(!output.logs.join(' ').includes('fixture-primary-secret'));
});

test('router account HUD follows inference key fallback and refreshes the settled balance', async t => {
  const { cwd, config } = await environment(t); let spent = false, step = 0; const keys = [];
  config.profiles.alpha = { ...config.profiles.alpha, routerAccount: true, baseUrl: await server(t, (req, res) => {
    if (req.url === '/v1/account') {
      keys.push(req.headers.authorization); res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'account', creditsEnabled: true, balance: spent ? 4 : 5, availableBalance: spent ? 4 : 5, quota: {} }));
    } else if (req.headers.authorization === 'Bearer fixture-primary-secret') { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Expired primary' } })); }
    else { spent = true; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { text: 'Task complete' }))); }
  }) };
  upsertKey(config, 'alpha', 'primary', 'fixture-primary-secret'); upsertKey(config, 'alpha', 'backup', 'fixture-backup-secret');
  await saveConfig(config); await saveCredentials(config);
  const output = script([]); output.tool = () => {}; output.result = () => {};
  output.prompt = async () => {
    if (step++ === 0) return 'Say hello';
    for (let i = 0; i < 100 && !output.accountHud(200).join(' ').includes('Balance 4 cr'); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(output.accountHud(200).join(' '), /Balance 4 cr/);
    return step === 2 ? '/status' : '/exit';
  };
  await main(['--cwd', cwd], { ui: output, backgroundTasks: false });
  assert.ok(keys.includes('Bearer fixture-backup-secret'));
  assert.ok(output.logs.some(line => line.includes('Router account (backup)')));
  assert.ok(!output.logs.some(line => line.startsWith('ERROR')), output.logs.join('\n'));
});

test('startup update consent uses the real CLI path once and slash controls persist without model requests', async t => {
  const { cwd, home } = await environment(t);
  const previousFetch = globalThis.fetch; let updateChecks = 0;
  globalThis.fetch = async url => { assert.equal(String(url), 'https://api.github.com/repos/Rodas-Industries/rodas-code/releases?per_page=100&page=1'); updateChecks++; return new Response('', { status: 404 }); };
  t.after(() => { globalThis.fetch = previousFetch; });
  const first = script(['/update status', '/update on', '/update off', '/exit'], ['no']);
  await main(['--cwd', cwd], { ui: first, updates: true });
  assert.equal(first.selections.length, 1);
  assert.match(first.selections[0].title, /automatic updates/);
  assert.equal(first.selections[0].options.initial, 'no');
  assert.ok(first.logs.some(line => line.includes('updates: disabled')));
  assert.equal(JSON.parse(await readFile(join(home, 'updates.json'))).enabled, false);
  const second = script(['/exit']);
  await main(['--cwd', cwd], { ui: second, updates: true });
  assert.equal(second.selections.length, 0);
  assert.equal(updateChecks, 2);
});
test('removing the current provider from the CLI retains history and switches to another provider', async t => {
  const { cwd, config } = await environment(t);
  upsertKey(config, 'alpha', 'primary', 'fixture-alpha-secret'); upsertKey(config, 'beta', 'primary', 'fixture-beta-secret');
  await saveCredentials(config);
  const original = newSession({ ...config.profiles.alpha, name: 'alpha' }, cwd);
  original.history.push({ role: 'user', text: 'Keep my conversation when removing this provider.' });
  await saveSession(original);
  const output = script(['/provider remove alpha', '/status', '/exit'], ['yes']);
  await main(['--cwd', cwd, '--resume', original.id], { ui: output });
  const stored = await loadConfig(); assert.equal(stored.activeProfile, 'beta'); assert.equal(stored.profiles.alpha, undefined);
  assert.equal(savedKeys(stored, 'alpha').length, 0); assert.equal(savedKeys(stored, 'beta').length, 1);
  const continued = await loadSession(original.id, { ...stored.profiles.beta, name: 'beta' }, cwd);
  assert.equal(continued.id, original.id); assert.equal(continued.profile, 'beta');
  assert.ok(continued.history.some(turn => turn.text.includes('Keep my conversation')));
  assert.ok(!output.logs.some(line => line.startsWith('ERROR')));
});
test('live /exit detaches and launch resume restores the running conversation without another request', async t => {
  const { cwd, config } = await environment(t); let response, submit, requests = 0;
  config.profiles.alpha.baseUrl = await server(t, (req, res) => { requests++; response = res; assert.equal(submit('/exit', 'steer'), true); }); await saveConfig(config);
  const ui = script(['Continue in background']); ui.startTaskInput = options => { submit = options.onSubmit; return ui.taskInput = { resume() {}, pause() {}, close() { ui.taskInput = undefined; } }; };
  try {
    const result = await main(['--cwd', cwd], { ui, backgroundTasks: true });
    assert.equal(result.detached, true); assert.ok(ui.logs.some(line => line.includes('task continues in the daemon')));
    assert.ok(ui.logs.some(line => line.includes('rodas --resume ' + result.sessionId)));
    const active = await findActiveTask(result.sessionId, cwd); assert.equal(active.status, 'running');
    const resumed = script(['/exit']); const restored = []; resumed.restoreConversation = session => restored.push(structuredClone(session));
    setTimeout(() => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(answer('responses', { text: 'Completed in daemon' }))); }, 100);
    const finished = await main(['--cwd', cwd, '--resume', result.sessionId], { ui: resumed, backgroundTasks: true });
    assert.equal(finished.detached, false); assert.equal(requests, 1); assert.equal(restored[0].history[0].text, 'Continue in background');
    const saved = await loadSession(result.sessionId, { ...config.profiles.alpha, name: 'alpha' }, cwd); assert.equal(saved.history.at(-1).text, 'Completed in daemon');
    assert.ok(![...ui.logs, ...resumed.logs].some(line => line.startsWith('ERROR')), [...ui.logs, ...resumed.logs].join('\n'));
  } finally { await manageDaemon('stop'); }
});

test('session hooks follow new, fork and resume transitions, including an immediate exit', async t => {
  const { cwd, config } = await environment(t);
  await writeFile(join(cwd, 'session-hook.cjs'), 'let raw="";process.stdin.on("data",c=>raw+=c);process.stdin.on("end",()=>require("node:fs").appendFileSync("hook-events.jsonl",raw));');
  for (const event of ['SessionStart', 'SessionEnd']) await manageHooks('add ' + event + ' node session-hook.cjs');
  const saved = newSession({ ...config.profiles.alpha, name: 'alpha' }, cwd); saved.title = 'Existing conversation'; await saveSession(saved);
  const ui = script(['/new', '/fork Branch', '/resume ' + saved.id, '/exit']);
  await main(['--cwd', cwd, '--permission', 'full-access'], { ui });
  const events = (await readFile(join(cwd, 'hook-events.jsonl'), 'utf8')).trim().split(String.fromCharCode(10)).map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => [event.event, event.reason]), [['SessionStart', 'startup'], ['SessionEnd', 'new'], ['SessionStart', 'new'], ['SessionEnd', 'fork'], ['SessionStart', 'fork'], ['SessionEnd', 'switch'], ['SessionStart', 'resume'], ['SessionEnd', 'exit']]);
  for (let index = 0; index < events.length; index += 2) assert.equal(events[index].sessionId, events[index + 1].sessionId);
  assert.equal(events.at(-1).sessionId, saved.id);
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join(String.fromCharCode(10)));
});

test('canonical hook events run once in daemon tasks and the hook dashboard stays local', async t => {
  const { cwd, config } = await environment(t);
  await writeFile(join(cwd, 'lifecycle.cjs'), 'let raw="";process.stdin.on("data",c=>raw+=c);process.stdin.on("end",()=>require("node:fs").appendFileSync("hook-events.jsonl",raw));');
  for (const event of ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'TaskStart', 'PreModelRequest', 'PostModelRequest', 'Stop']) await manageHooks('add ' + event + ' node lifecycle.cjs');
  let requests = 0, submit;
  config.profiles.alpha.baseUrl = await server(t, (req, res, payload) => {
    requests++; assert.equal(submit('/hooks events', 'steer'), true);
    assert.ok(!JSON.stringify(payload).includes('/hooks'));
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { text: 'Completed once' })));
  });
  await saveConfig(config);
  const ui = script(['Do the task', '/exit']);
  ui.startTaskInput = options => { submit = options.onSubmit; return { resume() {}, pause() {}, close() {} }; };
  try { await main(['--cwd', cwd, '--permission', 'full-access', '--no-tools'], { ui, backgroundTasks: true }); }
  finally { await manageDaemon('stop'); }
  const events = (await readFile(join(cwd, 'hook-events.jsonl'), 'utf8')).trim().split(String.fromCharCode(10)).map(line => JSON.parse(line));
  assert.equal(requests, 1);
  assert.deepEqual(events.map(event => event.event), ['SessionStart', 'UserPromptSubmit', 'TaskStart', 'PreModelRequest', 'PostModelRequest', 'Stop', 'SessionEnd']);
  assert.ok(ui.logs.some(line => line.includes('Installed') && line.includes('PostCompact')));
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join(String.fromCharCode(10)));
});

test('detach runs SessionEnd without stopping the task or repeating request hooks on reconnect', async t => {
  const { cwd, config } = await environment(t); let submit, response, requests = 0;
  await writeFile(join(cwd, 'lifecycle.cjs'), 'let raw="";process.stdin.on("data",c=>raw+=c);process.stdin.on("end",()=>require("node:fs").appendFileSync("hook-events.jsonl",raw));');
  for (const event of ['SessionStart', 'SessionEnd', 'PreModelRequest', 'PostModelRequest', 'Stop', 'Interrupt']) await manageHooks('add ' + event + ' node lifecycle.cjs');
  config.profiles.alpha.baseUrl = await server(t, (req, res) => { requests++; response = res; submit('/exit', 'steer'); });
  await saveConfig(config);
  const first = script(['Keep working']);
  first.startTaskInput = options => { submit = options.onSubmit; return { resume() {}, pause() {}, close() {} }; };
  try {
    const detached = await main(['--cwd', cwd, '--permission', 'full-access'], { ui: first, backgroundTasks: true });
    assert.equal(detached.detached, true);
    assert.equal((await findActiveTask(detached.sessionId, cwd)).status, 'running');
    const timer = setTimeout(() => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(answer('responses', { text: 'Finished in background' }))); }, 500);
    t.after(() => clearTimeout(timer));
    const resumed = script(['/exit']);
    await main(['--cwd', cwd, '--resume', detached.sessionId], { ui: resumed, backgroundTasks: true });
    const events = (await readFile(join(cwd, 'hook-events.jsonl'), 'utf8')).trim().split(String.fromCharCode(10)).map(line => JSON.parse(line));
    assert.equal(requests, 1);
    for (const event of ['PreModelRequest', 'PostModelRequest', 'Stop']) assert.equal(events.filter(item => item.event === event).length, 1);
    assert.equal(events.filter(item => item.event === 'SessionStart').length, 2); assert.equal(events.filter(item => item.event === 'SessionEnd').length, 2);
    assert.ok(events.some(item => item.event === 'SessionEnd' && item.reason === 'disconnect' && item.detached));
    assert.ok(!events.some(item => item.event === 'Interrupt'));
    assert.ok(![...first.logs, ...resumed.logs].some(line => line.startsWith('ERROR')));
  } finally { await manageDaemon('stop'); }
});

test('failed SessionStart hooks prevent work and failed SessionEnd hooks do not block exit', async t => {
  const { cwd } = await environment(t);
  await manageHooks('add SessionStart node -e "process.exit(7)"');
  const first = script(['/exit']);
  await assert.rejects(main(['--cwd', cwd, '--permission', 'full-access'], { ui: first }), /Hook exited 7/);
  await manageHooks('remove 1'); await manageHooks('add SessionEnd node -e "process.exit(9)"');
  const second = script(['/exit']);
  const result = await main(['--cwd', cwd, '--permission', 'full-access'], { ui: second });
  assert.ok(result.sessionId); assert.ok(second.logs.some(line => line.startsWith('ERROR SessionEnd hook failed:')));
  assert.ok(second.logs.some(line => line.includes('rodas --resume ' + result.sessionId)));
});

test('new configurations use the hosted Rodas Router endpoint', () => {
  assert.equal(PRESETS.rodas.baseUrl, 'https://rodasrouter.xyz/v1');
  assert.equal(defaults().profiles.rodas.baseUrl, 'https://rodasrouter.xyz/v1');
});

test('/thinking toggles persist independently from provider reasoning settings', async t => {
  const { cwd } = await environment(t), first = script(['/thinking status', '/thinking off', '/exit']);
  await main(['--cwd', cwd], { ui: first });
  assert.ok(first.logs.some(line => line.startsWith('Thinking preview: on')));
  assert.equal((await loadConfig()).showThinking, false);
  const second = script(['/thinking status', '/thinking', '/thinking invalid', '/exit']);
  await main(['--cwd', cwd], { ui: second });
  assert.ok(second.logs.some(line => line.startsWith('Thinking preview: off')));
  assert.ok(second.logs.some(line => line.startsWith('Thinking preview: on')));
  assert.ok(second.logs.some(line => line.startsWith('ERROR Use /thinking')));
  const config = await loadConfig(); assert.equal(config.showThinking, true); assert.equal(config.profiles.alpha.reasoning, undefined);
});

test('/thinking works while a provider is running and never becomes a queued model message', async t => {
  const { cwd, config } = await environment(t); let submit; const visible = [], phases = [], payloads = [];
  const ui = script(['Answer a question', '/exit']);
  ui.startTaskInput = options => { submit = options.onSubmit; return ui.taskInput = { resume() {}, pause() {}, activity: label => phases.push(label), close() { ui.taskInput = undefined; } }; };
  ui.thinkingText = text => { visible.push([ui.showThinking, text]); submit('/thinking on', 'steer'); };
  config.profiles.alpha.baseUrl = await server(t, (req, res, body) => {
    payloads.push(body); assert.equal(submit('/thinking off', 'steer'), true);
    const final = answer('responses', { text: 'Finished' }); final.output.unshift({ type: 'reasoning', summary: [{ type: 'summary_text', text: 'Check facts' }] });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ type: 'response.reasoning_summary_text.delta', delta: 'Check facts' }) + '\n\n' + 'data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: 'Finished' }) + '\n\n' + 'data: ' + JSON.stringify({ type: 'response.completed', response: final }) + '\n\n');
  }); await saveConfig(config);
  await main(['--cwd', cwd, '--no-tools'], { ui });
  assert.deepEqual(visible, [[false, 'Check facts']]); assert.ok(phases.includes('Thinking')); assert.ok(phases.includes('Writing response'));
  assert.equal((await loadConfig()).showThinking, true); assert.equal(payloads.length, 1); assert.ok(!JSON.stringify(payloads).includes('/thinking'));
  const saved = await loadSession((await listSessions())[0].id, { ...config.profiles.alpha, name: 'alpha' }, cwd);
  assert.equal(saved.pendingMessages?.length || 0, 0); assert.deepEqual(saved.history.filter(turn => turn.role === 'user').map(turn => turn.text), ['Answer a question']);
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
});
test('reasoning follows each provider and model through switches while conversation history remains intact', async t => {
  const { cwd, config } = await environment(t), payloads = [];
  const baseUrl = await server(t, (req, res, body) => {
    payloads.push(body); res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer(req.url.endsWith('/messages') ? 'messages' : 'responses', { text: 'Finished ' + payloads.length })));
  });
  config.profiles.alpha = { ...config.profiles.alpha, baseUrl, model: 'claude-fable-5-2' };
  config.profiles.beta = { ...config.profiles.beta, baseUrl, model: 'claude-fable-5-2' };
  await saveConfig(config);
  const ui = script(['/reasoning max', 'First request', '/model alpha/gpt-5.2', '/reasoning high', 'Second request', '/model beta/claude-fable-5-2', 'Third request', '/model alpha/claude-fable-5-2', '/reasoning status', 'Fourth request', '/exit']);
  await main(['--cwd', cwd, '--no-tools'], { ui });
  assert.equal(payloads.length, 4);
  assert.equal(payloads[0].reasoning.effort, 'max'); assert.equal(payloads[1].reasoning.effort, 'high');
  assert.equal(payloads[2].thinking, undefined); assert.equal(payloads[2].output_config, undefined);
  assert.equal(payloads[3].reasoning.effort, 'max');
  const savedConfig = await loadConfig();
  assert.equal(savedConfig.profiles.alpha.modelReasoning['claude-fable-5-2'].effort, 'max');
  assert.equal(savedConfig.profiles.alpha.modelReasoning['gpt-5.2'].effort, 'high');
  assert.equal(savedConfig.profiles.beta.modelReasoning, undefined);
  const saved = await loadSession((await listSessions())[0].id, { ...savedConfig.profiles.alpha, name: 'alpha' }, cwd);
  assert.deepEqual(saved.history.filter(turn => turn.role === 'user').map(turn => turn.text), ['First request', 'Second request', 'Third request', 'Fourth request']);
  assert.equal(saved.history.filter(turn => turn.role === 'assistant').length, 4);
  assert.ok(ui.logs.some(line => line.includes('alpha / claude-fable-5-2') && line.includes('reasoning max')));
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
});

test('client identity changes apply to the next request without changing protocol or conversation history', async t => {
  const { cwd, config } = await environment(t), seen = [];
  config.profiles.alpha.baseUrl = await server(t, (req, res, body) => {
    seen.push({ agent: req.headers['user-agent'], originator: req.headers.originator, body, path: req.url });
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses')));
  }); await saveConfig(config);
  const ui = script(['/config set clientIdentity codex', '/status', 'First', '/config set clientIdentity rodas', 'Second', '/exit']);
  await main(['--cwd', cwd, '--no-tools'], { ui });
  assert.equal(seen.length, 2, ui.logs.join('\n')); assert.match(seen[0].agent, /^codex_cli_rs\//); assert.equal(seen[0].originator, 'codex_cli_rs');
  assert.match(seen[1].agent, /^rodas-cli\//); assert.equal(seen[1].originator, undefined);
  assert.ok(seen.every(item => item.path.endsWith('/responses')));
  assert.ok(JSON.stringify(seen[1].body).includes('First')); assert.ok(JSON.stringify(seen[1].body).includes('Second'));
  assert.ok(!JSON.stringify(seen.map(item => item.body)).includes('clientIdentity'));
  assert.equal((await loadConfig()).profiles.alpha.clientIdentity, 'rodas');
  assert.ok(ui.logs.some(line => line.includes('Client identity: codex')));
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
});

test('instant /exit saves an empty resumable conversation and prints its reconnect command', async t => {
  const { cwd, config } = await environment(t), ui = script(['/exit']); let clears = 0; ui.clearScreen = () => clears++;
  const result = await main(['--cwd', cwd], { ui });
  assert.equal(result.detached, false); assert.ok(clears >= 2);
  assert.ok(ui.logs.some(line => line.includes('rodas --resume ' + result.sessionId)));
  assert.ok(!ui.logs.some(line => line.includes('continues')));
  const saved = await loadSession(result.sessionId, { ...config.profiles.alpha, name: 'alpha' }, cwd); assert.deepEqual(saved.history, []);
});
for (const scenario of ['accept', 'reject', 'downgrade']) test('live /permissions ' + scenario + ' controls the next write without queuing a command', async t => {
  const { cwd, config } = await environment(t); let submit, requests = 0, approvals = 0; const payloads = [];
  config.profiles.alpha.baseUrl = await server(t, (req, res, body) => {
    payloads.push(body);
    if (++requests === 1) {
      assert.equal(submit('/permissions ' + (scenario === 'downgrade' ? 'read-only' : 'full-access'), 'steer'), true);
      assert.equal(submit('/plan', 'steer'), true);
      assert.equal(submit('/subagents', 'steer'), true);
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer('responses', requests === 1 ? { tool: { name: 'write_file', arguments: { path: 'live.txt', content: 'approved edit' } } } : { text: 'Finished.' })));
  }); await saveConfig(config);
  const ui = script(['Make an edit', '/exit']); ui.tool = () => {}; ui.result = () => {};
  ui.approve = async kind => { approvals++; assert.equal(kind, 'full-access'); return scenario === 'accept'; };
  ui.startTaskInput = options => { submit = options.onSubmit; return ui.taskInput = { resume() {}, pause() {}, close() { ui.taskInput = undefined; } }; };
  await main(['--cwd', cwd, '--permission', scenario === 'downgrade' ? 'full-access' : 'read-only'], { ui });
  assert.equal(approvals, scenario === 'downgrade' ? 0 : 1);
  const saved = await loadSession((await listSessions())[0].id, { ...config.profiles.alpha, name: 'alpha' }, cwd);
  assert.equal(saved.permission, scenario === 'accept' ? 'full-access' : 'read-only');
  assert.equal(saved.pendingMessages?.length || 0, 0);
  assert.deepEqual(saved.history.filter(turn => turn.role === 'user').map(turn => turn.text), ['Make an edit']);
  assert.equal(saved.history.find(turn => turn.role === 'tool').isError || false, scenario !== 'accept');
  if (scenario === 'accept') assert.equal(await readFile(join(cwd, 'live.txt'), 'utf8'), 'approved edit');
  else await assert.rejects(readFile(join(cwd, 'live.txt')), { code: 'ENOENT' });
  assert.ok(!JSON.stringify(payloads).includes('/permissions'));
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
});
test('subagent opt-in, plans, themes and completions persist through the CLI', async t => {
  const { cwd, config } = await environment(t);
  const ui = script(['/subagents allow', '/plan Inspect; Verify', '/theme ember', '/subagents', '/exit']);
  await main(['--cwd', cwd], { ui });
  const saved = await loadSession((await listSessions())[0].id, { ...config.profiles.alpha, name: 'alpha' }, cwd);
  assert.equal(saved.subagentPermission, 'read-only'); assert.equal(saved.plan.length, 2);
  assert.equal((await loadConfig()).uiTheme, 'ember');
  assert.ok(ui.runningComplete('/perm').some(item => item.value === '/permissions'));
  assert.ok(ui.runningComplete('/sub').some(item => item.value === '/subagents'));
  const resumed = script(['/subagents deny', '/exit']);
  await main(['--cwd', cwd, '--resume', saved.id], { ui: resumed });
  assert.equal((await loadSession(saved.id, { ...config.profiles.alpha, name: 'alpha' }, cwd)).subagentPermission, 'disabled');
  assert.ok(![...ui.logs, ...resumed.logs].some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
});
test('goal and hook commands persist, resume, and run through the interactive CLI', async t => {
  const { cwd, config } = await environment(t); let requests = 0;
  config.profiles.alpha.baseUrl = await server(t, (req, res, payload) => {
    requests++; res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer('responses', requests === 1 ? { tool: { name: 'update_goal', arguments: { status: 'complete', progress: 'Verified fixture work.' } } } : { text: 'Goal finished.' })));
  }); await saveConfig(config);
  const ui = script(['/hooks add task.end node -e "console.log(\'hook  done\')"', '/hooks list', '/permissions full-access', '/goal Verify fixture work', '/goal status', '/exit']);
  ui.tool = () => {}; ui.result = () => {};
  await main(['--cwd', cwd], { ui });
  assert.equal(requests, 2); assert.ok(ui.logs.some(line => line.includes('hook  done'))); assert.ok(ui.logs.some(line => line.includes('complete · Verify fixture work')));
  const saved = (await listSessions())[0]; const resumed = script(['/goal status', '/hooks disable 1', '/hooks remove 1', '/exit']);
  await main(['--cwd', cwd, '--resume', saved.id], { ui: resumed });
  assert.ok(resumed.logs.some(line => line.includes('Verified fixture work.')));
  assert.ok(![...ui.logs, ...resumed.logs].some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
});
test('permission changes save immediately and each resumed conversation restores its own mode', async t => {
  const { cwd, config } = await environment(t); let firstId;
  const firstUI = script(['/permissions full-access', '/exit']);

  let step = 0; firstUI.prompt = async () => {
    if (step++ === 0) return '/permissions full-access';
    firstId = (await listSessions())[0].id;
    assert.equal((await loadSession(firstId, { ...config.profiles.alpha, name: 'alpha' }, cwd)).permission, 'full-access');
    return '/exit';
  };
  await main(['--cwd', cwd], { ui: firstUI });
  const legacy = newSession({ ...config.profiles.alpha, name: 'alpha' }, cwd); legacy.title = 'Old conversation'; await saveSession(legacy);
  const ui = script(['/status', '/resume ' + legacy.id, '/status', '/resume ' + firstId, '/status', '/exit']);
  await main(['--cwd', cwd, '--resume', firstId], { ui });
  const statuses = ui.logs.filter(line => line.startsWith(cwd + ' · '));
  assert.match(statuses[0], /full-access/); assert.match(statuses[1], /ask/); assert.match(statuses[2], /full-access/);
  assert.equal((await loadSession(legacy.id, { ...config.profiles.alpha, name: 'alpha' }, cwd)).permission, 'ask');
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
});

test('explicit permission overrides are saved; forks, new context and model switches retain the selected mode', async t => {
  const { cwd, config } = await environment(t);
  const session = newSession({ ...config.profiles.alpha, name: 'alpha' }, cwd); session.permission = 'full-access'; session.title = 'Original'; await saveSession(session);
  const ui = script(['/status', '/fork Permission branch', '/model alpha/new-model', '/status', '/new', '/rename Fresh', '/status', '/exit']);
  await main(['--cwd', cwd, '--resume', session.id, '--permission', 'read-only'], { ui });
  assert.ok(ui.logs.filter(line => line.startsWith(cwd + ' · ')).every(line => line.includes('read-only')));
  const sessions = await listSessions(); assert.equal(sessions.length, 3);
  for (const saved of sessions) {
    const restored = await loadSession(saved.id, { name: saved.profile, model: saved.model, protocol: saved.protocol }, cwd);
    assert.equal(restored.permission, 'read-only');
  }
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
});

test('resumed permissions actually control file writes', async t => {
  const { cwd, config } = await environment(t); let request = 0;
  config.profiles.alpha.baseUrl = await server(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer('responses', ++request % 2 ? { tool: { name: 'write_file', arguments: { path: 'remembered.txt', content: 'saved permission works' } } } : { text: 'Done' })));
  }); await saveConfig(config);
  const session = newSession({ ...config.profiles.alpha, name: 'alpha' }, cwd); session.permission = 'auto-edit'; session.title = 'Edit'; await saveSession(session);
  const ui = script(['Write the file', '/exit']); ui.tool = () => {}; ui.result = () => {};
  await main(['--cwd', cwd, '--resume', session.id], { ui });
  assert.equal(await readFile(join(cwd, 'remembered.txt'), 'utf8'), 'saved permission works');
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
});
test('interactive final answers and resume preserve the complete provider text in the main display', async t => {
  const { cwd, config } = await environment(t);
  const response = 'Final answer\n' + 'long-line-'.repeat(100) + '\n' + Array.from({ length: 80 }, (_, i) => 'Paragraph ' + i).join('\n');
  let requests = 0;
  config.profiles.alpha.baseUrl = await server(t, (req, res) => {
    requests++; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { text: response })));
  }); await saveConfig(config);
  const input = new PassThrough(), output = new PassThrough(); input.isTTY = true; input.isRaw = false; input.setRawMode = raw => { input.isRaw = raw; }; input.pause();
  output.isTTY = true; output.columns = 24; output.rows = 8;
  let printed = ''; output.on('data', data => { printed += data; });
  const ui = new UI({ input, output, color: false }); let prompts = ['Explain', '/exit']; ui.prompt = async () => prompts.shift() ?? null;
  await main(['--cwd', cwd, '--no-tools'], { ui });
  assert.ok(clean(ui.screen.text).includes(response)); assert.ok(clean(printed).includes('To reconnect, run:')); assert.equal(requests, 1); assert.equal(input.isRaw, false);
  const footer = clean(ui.screen.text).split('\n').filter(line => line.includes('Worked for'));
  assert.equal(footer.length, 1); assert.match(footer[0], /Worked for [0-9]+s · .+/);
  const sessionId = (await listSessions())[0].id; printed = ''; prompts = ['/exit'];
  await main(['--cwd', cwd, '--resume', sessionId, '--no-tools'], { ui });
  assert.ok(clean(ui.screen.text).includes(response)); assert.ok(clean(ui.screen.text).includes('Explain')); assert.equal(requests, 1);
  assert.deepEqual(clean(ui.screen.text).split('\n').filter(line => line.includes('Worked for')), footer);
  assert.equal(input.listenerCount('data'), 0); assert.equal(output.listenerCount('resize'), 0);
});
test('rodas resume opens the same workspace picker and restores the selected provider and history without inference', async t => {
  const { cwd, config } = await environment(t);
  const saved = newSession({ ...config.profiles.beta, name: 'beta' }, cwd);
  saved.permission = 'full-access'; saved.taskMode = 'plan';
  saved.history = [{ role: 'user', text: 'Saved question' }, { role: 'assistant', text: 'Saved answer' }];
  await saveSession(saved);
  const elsewhere = newSession({ ...config.profiles.alpha, name: 'alpha' }, await workspace(t)); await saveSession(elsewhere);
  const ui = script(['/exit'], [saved.id]), restored = [];
  ui.restoreConversation = session => restored.push(structuredClone(session));
  const prompt = ui.prompt; ui.prompt = async () => { assert.equal(restored.length, 1); return prompt(); };
  const result = await main(['resume', '--cwd', cwd], { ui });
  assert.equal(ui.selections[0].title, 'Resume a conversation');
  assert.deepEqual(ui.selections[0].items.map(item => item.value), [saved.id]);
  assert.deepEqual(restored[0].history, saved.history); assert.equal(restored[0].profile, 'beta');
  assert.equal(restored[0].permission, 'full-access'); assert.equal(restored[0].taskMode, 'plan');
  assert.equal(result.sessionId, saved.id); assert.equal((await listSessions()).length, 2);
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
});

test('rodas resume accepts an ID prefix or latest without opening a picker or adding a message', async t => {
  const { cwd, config } = await environment(t);
  const saved = newSession({ ...config.profiles.beta, name: 'beta' }, cwd);
  saved.history = [{ role: 'user', text: 'Keep this message' }]; await saveSession(saved);
  for (const target of [saved.id.slice(0, 8), 'latest']) {
    const ui = script(['/exit']);
    const result = await main(['resume', target, '--cwd', cwd], { ui });
    assert.equal(result.sessionId, saved.id); assert.equal(ui.selections.length, 0);
    const stored = await loadSession(saved.id, { ...config.profiles.beta, name: 'beta' }, cwd);
    assert.deepEqual(stored.history, saved.history);
  }
});

test('rodas resume exits cleanly for an empty workspace or cancelled picker and rejects invalid arguments', async t => {
  const { cwd, config } = await environment(t), empty = script([]);
  assert.equal(await main(['resume', '--cwd', cwd], { ui: empty }), undefined);
  assert.ok(empty.logs.includes('No saved sessions in this workspace.')); assert.equal((await listSessions()).length, 0);
  const saved = newSession({ ...config.profiles.alpha, name: 'alpha' }, cwd); await saveSession(saved);
  const cancelled = script([], [null]);
  assert.equal(await main(['resume', '--cwd', cwd], { ui: cancelled }), undefined);
  assert.equal((await listSessions()).length, 1);
  for (const args of [['resume', 'missing'], ['resume', saved.id, 'extra'], ['resume', '--resume', saved.id]]) {
    await assert.rejects(main([...args, '--cwd', cwd], { ui: script([]) }), /missing or ambiguous|Use rodas resume/);
  }
});

test('launch and picker resume redraw the selected conversation before accepting input', async t => {
  const { cwd, config } = await environment(t);
  const first = newSession({ ...config.profiles.alpha, name: 'alpha' }, cwd);
  first.compactions = [{ history: [{ role: 'user', text: 'Archived first task' }] }];
  first.history = [{ role: 'assistant', text: 'First response' }]; await saveSession(first);
  const second = newSession({ ...config.profiles.beta, name: 'beta' }, cwd);
  second.history = [{ role: 'user', text: 'Second task' }, { role: 'assistant', text: 'Second response' }]; await saveSession(second);
  const ui = script(['/resume', '/exit'], [second.id]), restored = [];
  ui.restoreConversation = session => restored.push(structuredClone(session));
  await main(['--cwd', cwd, '--resume', first.id], { ui });
  assert.deepEqual(restored.map(session => session.id), [first.id, second.id]);
  assert.deepEqual(restored[0].compactions, first.compactions); assert.deepEqual(restored[1].history, second.history);
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
  const saved = await loadSession(second.id, { ...config.profiles.beta, name: 'beta' }, cwd);
  assert.deepEqual(saved.history, second.history);
});
test('model and provider switches retain conversation, tool pairs, and session identity across protocols', async t => {
  const { cwd, config } = await environment(t);
  const session = newSession({ ...config.profiles.alpha, name: 'alpha' }, cwd);
  session.history = [
    { role: 'user', text: 'Keep my original task and constraints.' },
    { role: 'assistant', text: 'Inspecting file.txt', native: [{ type: 'function_call', call_id: 'call_preserved', name: 'read_file', arguments: '{"path":"file.txt"}' }] },
    { role: 'tool', callId: 'call_preserved', name: 'read_file', text: 'Saved file contents' },
  ];
  session.usage.input = 500; await saveSession(session);
  const ui = script(['/model alpha/new-model', '/provider beta', '/status', '/exit']);
  await main(['--cwd', cwd, '--resume', session.id], { ui });
  const saved = await loadSession(session.id, { ...config.profiles.beta, name: 'beta' }, cwd);
  assert.equal(saved.id, session.id); assert.equal(saved.history.length, 3); assert.equal(saved.usage.input, 500);
  assert.equal(saved.history[0].text, session.history[0].text);
  assert.equal(saved.history[1].native.find(block => block.type === 'tool_use').id, 'call_preserved');
  assert.deepEqual(saved.history[2], session.history[2]);
  assert.ok(ui.logs.some(line => line.includes('Conversation retained')));
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
  assert.equal((await listSessions()).length, 1);
});
test('manual /compact displays the context meter and persists a resumable summary without continuing the task', async t => {
  const { cwd, config } = await environment(t); let requests = 0;
  config.profiles.alpha.baseUrl = await server(t, (req, res, body) => {
    requests++; assert.match(body.instructions, /Summarize conversation data/);
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { text: 'Original task preserved. Continue with verification.' })));
  });
  await saveConfig(config);
  const session = newSession({ ...config.profiles.alpha, name: 'alpha' }, cwd);
  session.history = [{ role: 'user', text: 'Original task. '.repeat(400) }, { role: 'assistant', text: 'Progress made. '.repeat(100), native: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Progress made. '.repeat(100) }] }] }, { role: 'user', text: 'Please verify.' }];
  await saveSession(session);
  const ui = script(['/config set contextWindow 32000', '/compact', '/context', '/exit']);
  await main(['--cwd', cwd, '--resume', session.id, '--no-tools'], { ui });
  const saved = await loadSession(session.id, { ...config.profiles.alpha, name: 'alpha' }, cwd);
  assert.equal(requests, 1); assert.equal(saved.compactions.length, 1);
  assert.match(ui.status(), /context left/);
  assert.ok(ui.logs.some(line => line.includes('Context compacted:')));
  assert.ok(ui.logs.some(line => line.includes('32,000 token window')));
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
});
test('Tab follow-ups run in FIFO order and slash commands never enter the message queue', async t => {
  const { cwd, config } = await environment(t); let submit, requests = 0; const payloads = [];
  config.profiles.alpha.baseUrl = await server(t, (req, res, body) => {
    payloads.push(body);
    if (++requests === 1) { submit('Second task', 'after'); submit('Third task', 'after'); assert.equal(submit('/new', 'after'), false); }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { text: 'Task complete ' + requests })));
  });
  await saveConfig(config);
  const ui = script(['First task', '/exit']);
  ui.startTaskInput = options => { submit = options.onSubmit; return { resume() {}, pause() {}, close() {} }; };
  await main(['--cwd', cwd, '--no-tools'], { ui });
  assert.equal(requests, 3);
  assert.equal(payloads[1].input.at(-1).content, 'Second task'); assert.equal(payloads[2].input.at(-1).content, 'Third task');
  const sessions = await listSessions(); assert.equal(sessions.length, 1);
  const saved = await loadSession(sessions[0].id, { ...config.profiles.alpha, name: 'alpha' }, cwd);
  assert.deepEqual(saved.history.filter(turn => turn.role === 'user').map(turn => turn.text), ['First task', 'Second task', 'Third task']);
  assert.equal(saved.pendingMessages.length, 0);
});
test('live commands inspect state and manage the queue without becoming model messages', async t => {
  const { cwd, config } = await environment(t); let submit, requests = 0;
  config.profiles.alpha.baseUrl = await server(t, (req, res) => {
    requests++;
    submit('discard queued message', 'after');
    for (const command of ['/status', '/usage', '/context', '/help', '/skills list', '/skills show code-review', '/queue remove 1', '/queue clear']) assert.equal(submit(command, 'steer'), true);
    assert.equal(submit('/model beta/other', 'steer'), false);
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { text: 'Done' })));
  });
  await saveConfig(config); const ui = script(['First task', '/exit']);
  ui.startTaskInput = options => { submit = options.onSubmit; return { resume() {}, pause() {}, close() {} }; };
  await main(['--cwd', cwd, '--no-tools'], { ui });
  assert.equal(requests, 1);
  const saved = await loadSession((await listSessions())[0].id, { ...config.profiles.alpha, name: 'alpha' }, cwd);
  assert.deepEqual(saved.history.filter(turn => turn.role === 'user').map(turn => turn.text), ['First task']);
  assert.equal(saved.pendingMessages.length, 0); assert.equal(saved.profile, 'alpha');
  assert.ok(ui.logs.some(line => line.includes('unavailable while running')));
  assert.ok(ui.logs.some(line => line.includes('code-review')));
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join('\n'));
});
test('live goal controls and hook inspection stay out of provider messages and queues', async t => {
  const { cwd, config } = await environment(t); let submit, requests = 0;
  config.profiles.alpha.baseUrl = await server(t, (req, res) => {
    requests++; for (const command of ['/goal status', '/goal pause', '/hooks list']) assert.equal(submit(command, 'steer'), true);
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { text: 'Paused as requested.' })));
  }); await saveConfig(config);
  const ui = script(['/goal Work until verified', '/exit']);
  ui.startTaskInput = options => { submit = options.onSubmit; return { resume() {}, pause() {}, close() {} }; };
  await main(['--cwd', cwd], { ui }); assert.equal(requests, 1);
  const saved = await loadSession((await listSessions())[0].id, { ...config.profiles.alpha, name: 'alpha' }, cwd);
  assert.equal(saved.goal.status, 'paused'); assert.equal(saved.pendingMessages?.length || 0, 0);
  assert.deepEqual(saved.history.filter(turn => turn.role === 'user').map(turn => turn.text), ['Work until verified']);
  assert.ok(!ui.logs.some(line => line.startsWith('ERROR')), ui.logs.join(String.fromCharCode(10)));
});
test('Esc holds the queue until /queue send; queue removal and clear persist without running those messages', async t => {
  const { cwd, config } = await environment(t); let submit, activeController, requests = 0; const payloads = [];
  config.profiles.alpha.baseUrl = await server(t, (req, res, body) => {
    payloads.push(body);
    if (++requests === 1) {
      submit('Retained follow-up', 'after'); submit('Remove this', 'after');
      activeController.abort(new Error('Cancelled'));
    }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', { text: 'Done' })));
  });
  await saveConfig(config);
  const ui = script(['First task', '/queue', '/queue remove 2', '/queue send', '/queue clear', '/exit']);
  ui.startTaskInput = options => { submit = options.onSubmit; activeController = options.controller; return { resume() {}, pause() {}, close() {} }; };
  await main(['--cwd', cwd, '--no-tools'], { ui });
  assert.equal(requests, 2); assert.equal(payloads[1].input.at(-1).content, 'Retained follow-up');
  assert.ok(ui.logs.some(line => line.includes('queued messages held')));
  assert.ok(ui.logs.some(line => line.includes('Remove this')));
  assert.ok(!JSON.stringify(payloads[1]).includes('Remove this'));
});
test('interactive provider, permission and key menus switch the correct settings without exposing secrets', async t => {
  const { cwd, config } = await environment(t);
  upsertKey(config, 'alpha', 'primary', 'secret-primary'); upsertKey(config, 'alpha', 'backup', 'secret-backup'); await saveCredentials(config); await saveConfig(config);
  const ui = script(['/key', '/permissions', '/provider', '/provider alpha', '/config set maxTokens 4096', '/reasoning high', '/tools off', '/tools', '/config', '/usage', '/context', '/status', '/help', '/exit'], ['backup', 'read-only', 'beta']);
  await main(['--cwd', cwd], { ui });
  assert.equal(ui.selections.length, 3); assert.equal(ui.selections[0].options.initial, 'primary');
  const saved = await loadConfig(); assert.equal(saved.profiles.alpha.activeKey, 'backup'); assert.equal(saved.profiles.alpha.maxTokens, 4096); assert.equal(saved.profiles.alpha.modelReasoning.shared.effort, 'high');
  assert.equal(saved.profiles.beta.maxTokens, undefined); assert.equal(ui.logs.some(line => line.startsWith('ERROR')), false, ui.logs.join('\n'));
  assert.ok(!JSON.stringify(ui.logs).includes('secret-primary')); assert.ok(!JSON.stringify(ui.selections).includes('secret-backup'));
  assert.deepEqual(ui.complete('/key ba').map(item => item.value), ['/key backup']);
});
test('in-CLI step preferences persist globally, validate without mutation and support picker reset and cancellation', async t => {
  const { cwd, config } = await environment(t);
  const ui = script(['/config set maxSteps', '/provider beta', '/config', '/config set maxSteps invalid', '/config set maxSteps 0', '/config set maxSteps 1001', '/config set maxSteps', '/exit'], ['200', null]);
  await main(['--cwd', cwd], { ui });
  const saved = await loadConfig(); assert.equal(saved.maxSteps, 200);
  assert.deepEqual(saved.profiles, config.profiles);
  assert.ok(ui.logs.includes('maxSteps: 200 effective · 200 saved'));
  assert.equal(ui.logs.filter(line => line.startsWith('ERROR')).length, 3);
  const next = script(['/config', '/config set maxSteps', '/config', '/exit'], ['custom'], ['125']);
  await main(['--cwd', cwd, '--max-steps', '2'], { ui: next });
  assert.equal((await loadConfig()).maxSteps, 125);
  assert.ok(next.logs.includes('maxSteps: 2 effective · 125 saved · --max-steps override active'));
  const reset = script(['/config set maxSteps', '/config', '/exit'], ['default']);
  await main(['--cwd', cwd], { ui: reset });
  assert.equal((await loadConfig()).maxSteps, undefined);
  assert.ok(reset.logs.includes('maxSteps: 30 effective · 30 saved'));
});

for (const [override, backgroundTasks] of [[false, false], [true, false], [false, true]]) test('changed step preference applies to the next task' + (override ? ' with explicit flag taking precedence' : '') + (backgroundTasks ? ' in the daemon' : ''), async t => {
  const { cwd, config } = await environment(t); let requests = 0;
  config.maxSteps = 1;
  config.profiles.alpha.baseUrl = await server(t, (req, res) => {
    requests++; res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer('responses', requests % 2 ? { tool: { name: 'list_files', arguments: { path: '.' } } } : { text: 'Completed within the configured limit' })));
  });
  await saveConfig(config);
  const ui = script(['/config set maxSteps 2', 'Inspect the workspace', '/exit']);
  ui.tool = () => {}; ui.result = () => {};
  try { await main(['--cwd', cwd, ...(override ? ['--max-steps', '1'] : [])], { ui, backgroundTasks }); }
  finally { if (backgroundTasks) await manageDaemon('stop'); }
  assert.equal(requests, override ? 1 : 2, ui.logs.join(String.fromCharCode(10)));
  assert.equal(ui.logs.some(line => line.startsWith('ERROR')), override, ui.logs.join(String.fromCharCode(10)));
  if (override) assert.ok(ui.logs.some(line => line.includes('Reached the 1-step limit')));
  assert.equal((await loadConfig()).maxSteps, 2);
});

test('session rename, fork, export and picker resume preserve native history and restore provider and model', async t => {
  const { cwd, config } = await environment(t);
  const first = newSession({ ...config.profiles.alpha, name: 'alpha' }, cwd);
  first.history = [{ role: 'user', text: 'Please inspect this code' }, { role: 'assistant', text: 'Reviewed.', native: [{ type: 'reasoning', encrypted_content: 'private-native-data', summary: [] }] }];
  first.usage = { input: 30, output: 12 }; await saveSession(first);
  const second = newSession({ ...config.profiles.beta, name: 'beta' }, cwd); second.title = 'Other provider'; await saveSession(second);
  const ui = script(['/rename Focus', '/fork Experiment', '/export review.md', '/new', '/resume', '/status', '/exit'], [second.id]);
  await main(['--cwd', cwd, '--resume', first.id], { ui });
  const sessions = await listSessions(); assert.equal(sessions.length, 3);
  assert.equal(sessions.find(item => item.id === first.id).title, 'Focus');
  const branch = sessions.find(item => item.title === 'Experiment'); assert.ok(branch);
  const savedBranch = await loadSession(branch.id, { name: 'alpha', model: 'shared', protocol: 'responses' }, cwd);
  assert.deepEqual(savedBranch.history, first.history); assert.equal(savedBranch.parentId, first.id);
  const markdown = await readFile(join(cwd, 'review.md'), 'utf8'); assert.match(markdown, /Please inspect this code/); assert.match(markdown, /Reviewed\./); assert.ok(!markdown.includes('private-native-data'));
  assert.equal((await loadConfig()).activeProfile, 'beta'); assert.ok(ui.logs.some(line => line.includes('Other provider')));
  assert.equal(ui.logs.some(line => line.startsWith('ERROR')), false, ui.logs.join('\n'));
});
test('export protects existing files and workspace boundaries and fences tool output safely', async t => {
  const { cwd, config } = await environment(t);
  const session = newSession({ ...config.profiles.alpha, name: 'alpha' }, cwd);
  const tick = String.fromCharCode(96);
  session.history.push({ role: 'tool', name: 'read_file', text: tick.repeat(3) + '\nfile content\n' + tick.repeat(3) });
  assert.ok(sessionMarkdown(session).includes(tick.repeat(4) + 'text'));
  await exportSession(session, cwd, 'out.md');
  await assert.rejects(exportSession(session, cwd, 'out.md'), error => error.code === 'EEXIST');
  await assert.rejects(exportSession(session, cwd, '../escape.md'), /outside/);
  await assert.rejects(exportSession(session, cwd, '.git/config.md'), /protected/);
});
test('/export prompts for a folder and filename, creates directories and preserves existing exports', async t => {
  const { cwd } = await environment(t), outside = await workspace(t), folder = join(outside, 'My exports', 'Nested');
  const ui = script(['/export', '/export', '/exit'], [], [folder, 'My review', folder, 'My review']);
  await main(['--cwd', cwd], { ui });
  const file = join(folder, 'My review.md'), content = await readFile(file, 'utf8');
  assert.match(content, /Rodas conversation/); assert.match(content, /Provider: alpha/);
  assert.ok(ui.logs.includes('Exported conversation to ' + file));
  assert.ok(ui.logs.some(line => line.startsWith('ERROR') && line.includes('EEXIST')));
  assert.equal(await readFile(file, 'utf8'), content);
});
test('/export cancels either prompt without writing files and accepts a quoted destination shortcut', async t => {
  const { cwd } = await environment(t), outside = await workspace(t);
  const cancelled = script(['/export', '/export', '/exit'], [], [null, outside, null]);
  await main(['--cwd', cwd], { ui: cancelled }); assert.deepEqual(await readdir(outside), []);
  assert.equal(cancelled.logs.filter(line => line === 'Export cancelled.').length, 2);
  const file = join(outside, 'Quoted report.md'), direct = script(['/export "' + file + '"', '/exit']);
  await main(['--cwd', cwd], { ui: direct });
  assert.match(await readFile(file, 'utf8'), /Rodas conversation/);
  assert.ok(!direct.logs.some(line => line.startsWith('ERROR')), direct.logs.join('\n'));
});
test('Git diff command shows staged, unstaged and untracked changes without modifying files', async t => {
  const cwd = await workspace(t);
  const git = args => execFileSync('git', args, { cwd, windowsHide: true, stdio: 'pipe' });
  git(['init']); await writeFile(join(cwd, 'tracked.txt'), 'before\n'); git(['add', 'tracked.txt']);
  git(['-c', 'user.name=Rodas Test', '-c', 'user.email=rodas-test@example.invalid', 'commit', '-m', 'fixture']);
  await writeFile(join(cwd, 'tracked.txt'), 'after\n'); await writeFile(join(cwd, 'new.txt'), 'untracked\n');
  const diff = await workspaceDiff(cwd); assert.match(diff, /Unstaged changes/); assert.match(diff, /\+after/); assert.match(diff, /Untracked files[\s\S]*new.txt/);
  assert.equal(await readFile(join(cwd, 'tracked.txt'), 'utf8'), 'after\n');
});
