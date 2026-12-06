import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { McpHub, toolName, manageMcp, loadMcpConfig, validateServer, splitCommand } from '../src/mcp.mjs';
import { runAgent } from '../src/agent.mjs';
import { WorkspaceTools, TOOL_DEFINITIONS } from '../src/tools.mjs';
import { newSession } from '../src/session.mjs';
import { workspace, server, answer } from './helpers.mjs';

const schema = { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] };
const fixture = String.raw`
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
if (process.env.PID_FILE) writeFileSync(process.env.PID_FILE, String(process.pid));
const input = createInterface({ input: process.stdin });
input.on('line', line => {
  const message = JSON.parse(line), { id, method, params } = message;
  const send = result => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  if (method === 'initialize' && process.env.FIXTURE_MODE === 'hang-init') return;
  if (method === 'initialize') send({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'rodas-test-mcp', version: '1' } });
  if (method === 'tools/list') send({ tools: [{ name: params?.cursor ? 'second' : 'echo', description: 'Echo test input', inputSchema: ${JSON.stringify(schema)} }], ...(params?.cursor ? {} : { nextCursor: 'page-2' }) });
  if (method === 'tools/call') {
    if (params.arguments.text === 'disconnect') { process.exit(0); return; }
    if (params.arguments.text === 'wait') return;
    if (params.arguments.text === 'secret-error') { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: process.env.FIXTURE_TOKEN } }) + '\n'); return; }
    send({ content: [{ type: 'text', text: 'MCP echo: ' + params.arguments.text }], isError: params.arguments.text === 'error' });
  }
});
`;
async function localHub(t, extra = {}) {
  let hub; t.after(async () => { await hub?.close(); });
  const cwd = await workspace(t), file = join(cwd, 'fixture.mjs'); await writeFile(file, fixture);
  hub = new McpHub({ cwd, config: { mcpServers: { fixture: { command: process.execPath, args: [file], ...extra } } }, secrets: { servers: { fixture: { env: { FIXTURE_TOKEN: 'not-for-disclosure' } } } } });
  return { hub, cwd };
}
const allow = async () => {};

test('chat without a project keeps MCP and questions but refuses project tools', async t => {
  const { hub, cwd } = await localHub(t);
  const profile = { name: 'test', protocol: 'responses', model: 'fixture', baseUrl: 'https://fixture.invalid/v1' };
  const session = { ...newSession(profile, cwd), chatOnly: true };
  let requests = 0;
  await runAgent({ profile, session, prompt: 'Use MCP', cwd, mode: 'full-access', mcp: hub, hooks: [], persist: async () => {}, fetcher: async (_, init) => {
    const body = JSON.parse(init.body);
    assert.ok(!body.tools.some(tool => tool.name === 'read_file' || tool.name === 'run_command'));
    assert.ok(body.tools.some(tool => tool.name === 'ask_user'));
    assert.ok(body.tools.some(tool => tool.name === toolName('fixture', 'echo')));
    requests++;
    return Response.json(answer('responses', requests === 1 ? { tool: { name: 'write_file', arguments: { path: 'blocked.txt', content: 'blocked' } } } : requests === 2 ? { tool: { name: toolName('fixture', 'echo'), arguments: { text: 'chat' } } } : { text: 'Done' }));
  } });
  assert.equal(requests, 3);
  assert.ok(session.history.some(turn => turn.role === 'tool' && turn.isError && turn.text.includes('Open a project')));
  assert.ok(session.history.some(turn => turn.role === 'tool' && turn.text === 'MCP echo: chat'));
});

test('MCP stdio initializes a real subprocess, paginates tools and calls namespaced tools', async t => {
  const { hub } = await localHub(t); let approvals = 0;
  await hub.connect({ permit: async kind => { assert.equal(kind, 'mcp'); approvals++; } });
  assert.equal(hub.definitions.length, 2, JSON.stringify([...hub.status])); assert.equal(hub.status.get('fixture').state, 'connected');
  const pid = hub.connections.get('fixture').transport.pid; assert.ok(pid);
  const result = await hub.execute(toolName('fixture', 'echo'), { text: 'hello' }, { permit: async () => { approvals++; } });
  assert.deepEqual(result, { text: 'MCP echo: hello', isError: false }); assert.equal(approvals, 2);
  await hub.connect({ permit: () => assert.fail('Connected server must not restart') });
  assert.equal(hub.connections.get('fixture').transport.pid, pid);
  await hub.close(); assert.equal(hub.definitions.length, 0);
  assert.throws(() => process.kill(pid, 0));
});
test('MCP connection and call permissions cannot bypass read-only or an explicit denial', async t => {
  const { hub, cwd } = await localHub(t); const tools = new WorkspaceTools({ cwd, mode: 'read-only' });
  await hub.connect({ permit: (...args) => tools.permit(...args) }); assert.equal(hub.connections.size, 0); assert.match(hub.status.get('fixture').message, /read-only/);
  await hub.connect({ permit: allow });
  const result = await hub.execute(toolName('fixture', 'echo'), { text: 'blocked' }, { permit: (...args) => tools.permit(...args) });
  assert.equal(result.isError, true); assert.match(result.text, /read-only/);
  const denied = await hub.execute(toolName('fixture', 'echo'), { text: 'blocked' }, { permit: async () => { throw new Error('Permission denied'); } });
  assert.match(denied.text, /Permission denied/);
});
test('MCP tool errors, cancellation and disconnection produce errors without losing native tools', async t => {
  const { hub } = await localHub(t); await hub.connect();
  const name = toolName('fixture', 'echo');
  assert.equal((await hub.execute(name, { text: 'error' }, { permit: allow })).isError, true);
  const secretError = await hub.execute(name, { text: 'secret-error' }, { permit: allow });
  assert.ok(secretError.text.includes('[redacted]')); assert.ok(!secretError.text.includes('not-for-disclosure'));
  const controller = new AbortController();
  const pending = hub.execute(name, { text: 'wait' }, { permit: allow, signal: controller.signal });
  setTimeout(() => controller.abort(new Error('Stopped test')), 30);
  assert.equal((await pending).isError, true);
  assert.equal((await hub.execute(name, { text: 'disconnect' }, { permit: allow })).isError, true);
  assert.equal(hub.has(name), false); assert.equal(TOOL_DEFINITIONS.some(tool => tool.name === 'read_file'), true);
});
test('one broken MCP server does not prevent a healthy server from connecting', async t => {
  const { hub } = await localHub(t);
  hub.config.mcpServers = { broken: { command: 'rodas-fixture-no-such-executable-4598' }, ...hub.config.mcpServers };
  await hub.connect(); assert.equal(hub.status.get('broken').state, 'error'); assert.equal(hub.definitions.length, 2);
});
test('MCP Streamable HTTP supports authenticated initialization, discovery and calls', async t => {
  const methods = [];
  const url = await server(t, (req, res, message) => {
    assert.equal(req.headers.authorization, 'Bearer fixture-private-token');
    if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
    methods.push(message.method);
    if (!Object.hasOwn(message, 'id')) { res.writeHead(202); res.end(); return; }
    const result = message.method === 'initialize' ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'http-fixture', version: '1' } }
      : message.method === 'tools/list' ? { tools: [{ name: 'echo', inputSchema: schema }] }
      : { content: [{ type: 'text', text: 'HTTP echo: ' + message.params.arguments.text }] };
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  const hub = new McpHub({ config: { mcpServers: { http: { url: url + '/mcp' } } }, secrets: { servers: { http: { bearerToken: 'fixture-private-token' } } } }); t.after(() => hub.close());
  await hub.connect(); assert.equal(hub.definitions.length, 1, JSON.stringify([...hub.status]));
  assert.equal((await hub.execute(toolName('http', 'echo'), { text: 'hello' }, { permit: allow })).text, 'HTTP echo: hello');
  assert.deepEqual(methods.slice(0, 4), ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
});
for (const protocol of ['messages', 'responses', 'chat-completions', 'gemini', 'gemini-interactions']) {
  test(`${protocol}: native built-ins and MCP tools share a complete agent tool loop`, async t => {
    const { hub, cwd } = await localHub(t);
    let requests = 0; const payloads = [];
    const profile = { name: 'test', protocol, model: 'fixture', baseUrl: 'https://fixture.invalid/v1' }, session = newSession(profile, cwd);
    await runAgent({ profile, session, prompt: 'Use the MCP echo tool', cwd, mode: 'full-access', mcp: hub, persist: async () => {}, fetcher: async (_, init) => {
      payloads.push(JSON.parse(init.body)); requests++;
      return Response.json(answer(protocol, requests === 1 ? { tool: { name: toolName('fixture', 'echo'), arguments: { text: 'through agent' } } } : { text: 'Done with MCP' }));
    } });
    assert.equal(requests, 2); assert.equal(session.history[2].text, 'MCP echo: through agent');
    assert.ok(JSON.stringify(payloads[0]).includes('read_file')); assert.ok(JSON.stringify(payloads[0]).includes(toolName('fixture', 'echo')));
    assert.ok(JSON.stringify(payloads[1]).includes('MCP echo: through agent'));
  });
}
test('disabled tools do not start MCP processes or advertise tools', async t => {
  const { hub, cwd } = await localHub(t), profile = { name: 'test', protocol: 'responses', model: 'fixture', baseUrl: 'https://fixture.invalid/v1' };
  await runAgent({ profile, session: newSession(profile, cwd), cwd, prompt: 'Text only', noTools: true, mcp: hub, persist: async () => {}, fetcher: async (_, init) => { assert.equal(JSON.parse(init.body).tools, undefined); return Response.json(answer('responses')); } });
  assert.equal(hub.connections.size, 0);
});
test('MCP initialization timeout terminates the local process rather than leaving it running', async t => {
  const { hub, cwd } = await localHub(t), file = join(cwd, 'pid.txt');
  hub.config.mcpServers.fixture.env = { FIXTURE_MODE: 'hang-init', PID_FILE: file };
  hub.config.mcpServers.fixture.timeoutMs = 1000;
  await hub.connect();
  assert.equal(hub.connections.size, 0); assert.equal(hub.status.get('fixture').state, 'error');
  const pid = Number(await readFile(file, 'utf8')); assert.ok(pid); assert.throws(() => process.kill(pid, 0));
});
test('MCP configuration changes close old connections and remove stale tool definitions', async t => {
  const { hub } = await localHub(t); await hub.connect();
  const pid = hub.connections.get('fixture').transport.pid;
  hub.config.mcpServers.fixture.enabled = false; await hub.connect();
  assert.equal(hub.definitions.length, 0); assert.equal(hub.connections.size, 0); assert.throws(() => process.kill(pid, 0));
  hub.config.mcpServers.fixture.enabled = true; await hub.connect(); assert.equal(hub.definitions.length, 2);
});
test('saved MCP secrets cannot be read with built-in workspace file tools', async t => {
  const cwd = await workspace(t); await writeFile(join(cwd, 'mcp-secrets.json'), '{"private":true}');
  const tools = new WorkspaceTools({ cwd, mode: 'read-only' });
  const result = await tools.execute('read_file', { path: 'mcp-secrets.json', start_line: 1, end_line: 10 });
  assert.equal(result.isError, true); assert.match(result.text, /protected/);
});
test('MCP names are stable, collision safe, and fit API tool-name limits', () => {
  const name = toolName('a'.repeat(40), 'x!'.repeat(100)); assert.ok(name.length <= 64); assert.match(name, /^[a-zA-Z0-9_-]+$/);
  assert.notEqual(toolName('server', 'a/b'), toolName('server', 'a_b')); assert.notEqual(toolName('one', 'echo'), toolName('two', 'echo'));
  assert.deepEqual(splitCommand('npx -y server "C:\My Files"'), ['npx', '-y', 'server', 'C:\My Files']);
  assert.throws(() => validateServer('__proto__', { command: 'node' }));
  assert.throws(() => validateServer('x', { url: 'file:///secret' }));
});
test('MCP guided setup, CLI options, masked secrets and removal persist without disclosing keys', async t => {
  const home = await workspace(t), previous = process.env.RODAS_HOME; process.env.RODAS_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previous; });
  const logs = [], answers = ['local', 'node "C:\My Files\server.mjs"'], choices = ['stdio'];
  const ui = { input: { isTTY: true }, info: text => logs.push(text), line: text => logs.push(text), question: async () => answers.shift(), select: async () => choices.shift(), secret: async () => 'never-echo-this-value' };
  await manageMcp(['add'], ui); assert.equal((await loadMcpConfig()).mcpServers.local.command, 'node');
  assert.deepEqual((await loadMcpConfig()).mcpServers.local.args, ['C:\My Files\server.mjs']);
  await manageMcp(['add', 'remote', '--url', 'https://example.invalid/mcp', '--bearer-env', 'MY_TOKEN'], ui);
  await manageMcp(['env', 'local', 'TOKEN'], ui); await manageMcp(['auth', 'remote'], ui);
  await manageMcp(['list'], ui); assert.ok(!logs.join('').includes('never-echo-this-value'));
  const secrets = JSON.parse(await readFile(join(home, 'mcp-secrets.json'), 'utf8')); assert.equal(secrets.servers.local.env.TOKEN, 'never-echo-this-value');
  assert.ok(!(await readFile(join(home, 'mcp.json'), 'utf8')).includes('never-echo-this-value'));
  await manageMcp(['disable', 'local'], ui); assert.equal((await loadMcpConfig()).mcpServers.local.enabled, false);
  await manageMcp(['enable', 'local'], ui); assert.equal((await loadMcpConfig()).mcpServers.local.enabled, true);
  await manageMcp(['remove', 'local'], ui); assert.equal(Object.hasOwn((await loadMcpConfig()).mcpServers, 'local'), false);
  assert.equal(JSON.parse(await readFile(join(home, 'mcp-secrets.json'), 'utf8')).servers.local, undefined);
});
