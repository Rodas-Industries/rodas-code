import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { runAgent } from '../src/agent.mjs';
import { discoverModels } from '../src/providers.mjs';
import { newSession } from '../src/session.mjs';
import { headers } from '../src/config.mjs';
import { answer, wire } from '../test/helpers.mjs';

if (!process.argv[2]) throw new Error('Usage: node scripts/verify-router.mjs <path-to-RodasRouter> (Node 24+)');
const source = resolve(process.argv[2]);
const { createGateway } = await import(pathToFileURL(join(source, 'src/gateway.mjs')));
const { nodeStore } = await import(pathToFileURL(join(source, 'src/node-store.mjs')));
const { loadSecrets } = await import(pathToFileURL(join(source, 'src/config.mjs')));
const key = 'rodas-cli-integration-test-key-000001';
const adminKey = 'rodas-cli-integration-admin-0000001';

for (const [protocol, upstreamProtocol] of [['responses', 'responses'], ['messages', 'messages'], ['chat-completions', 'chat-completions'], ['responses', 'chat-completions'], ['responses', 'messages']]) {
  test(`real RodasRouter: ${protocol} client → ${upstreamProtocol} upstream, discovery and complete tool loop`, async t => {
    const database = new DatabaseSync(':memory:'); t.after(() => database.close());
    const cwd = await mkdtemp(join(tmpdir(), 'rodas-router-check-')); t.after(() => rm(cwd, { recursive: true, force: true }));
    const store = nodeStore(database); let upstreamCalls = 0;
    const gateway = createGateway({ store, secrets: await loadSecrets({ ROUTER_API_KEY: key, ROUTER_ADMIN_KEY: adminKey, ROUTER_ENCRYPTION_KEY: Buffer.alloc(32, 31).toString('base64') }), fetcher: async (url, init) => {
      assert.equal(init.headers.get('authorization') || init.headers.get('x-api-key'), upstreamProtocol === 'messages' ? 'fake-upstream-key' : 'Bearer fake-upstream-key');
      const body = JSON.parse(init.body); assert.equal(body.model, 'upstream-model');
      upstreamCalls++;
      const data = answer(upstreamProtocol, upstreamCalls === 1 ? { tool: { name: 'write_file', arguments: { path: 'verified.txt', content: 'Rodas Router native integration works' } } } : { text: 'Router integration verified.' });
      return new Response(wire(upstreamProtocol, data), { headers: { 'content-type': 'text/event-stream' } });
    } });
    const created = await gateway(new Request('http://router.local/admin/providers', { method: 'POST', headers: { authorization: `Bearer ${adminKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'fixture', name: 'Fixture', baseUrl: 'https://upstream.example/v1', protocol: upstreamProtocol === 'chat-completions' ? 'chat' : upstreamProtocol, authType: upstreamProtocol === 'messages' ? 'x-api-key' : 'bearer', apiKey: 'fake-upstream-key', models: [{ id: 'upstream-model', alias: 'rodas-alias' }] }) }));
    assert.equal(created.status, 201, await created.text());
    const profile = { name: 'rodas', label: 'Rodas Router', protocol, baseUrl: 'http://router.local/v1', model: 'rodas-alias', headers: { Authorization: `Bearer ${key}` } };
    let includeRejected = 0;
    const fetcher = async (url, init) => {
      const response = await gateway(new Request(url, init));
      if (response.status === 422 && (await response.clone().text()).includes('Responses field include requires a native Responses provider')) includeRejected++;
      return response;
    };
    const models = await discoverModels(profile, { fetcher }); assert.ok(models.some(model => model.id === 'rodas-alias'));
    const session = newSession(profile, cwd); let output = '', requestId;
    await runAgent({ profile, session, prompt: 'Create verified.txt', cwd, mode: 'auto-edit', persist: async () => {}, fetcher, onText: text => { output += text; }, onDiagnostics: data => { if (data.requestId) requestId = data.requestId; } });
    assert.equal(upstreamCalls, 2); assert.equal(output, 'Router integration verified.'); assert.ok(requestId);

    if (protocol === 'responses' && upstreamProtocol !== 'responses') assert.ok(includeRejected <= 1);
    else assert.equal(includeRejected, 0);
    assert.equal(await readFile(join(cwd, 'verified.txt'), 'utf8'), 'Rodas Router native integration works');
  });
}

for (const [protocol, identity, agent] of [['responses', 'codex', /^codex_cli_rs\//], ['messages', 'claude-code', /^claude-cli\//]]) {
  test(`real RodasRouter: automatic ${identity} identity selects a client-specific model route`, async t => {
    const database = new DatabaseSync(':memory:'); t.after(() => database.close());
    const store = nodeStore(database); let calls = 0;
    const gateway = createGateway({ store, secrets: await loadSecrets({ ROUTER_API_KEY: key, ROUTER_ADMIN_KEY: adminKey, ROUTER_ENCRYPTION_KEY: Buffer.alloc(32, 31).toString('base64') }), fetcher: async (url, init) => {
      calls++; assert.match(init.headers.get('user-agent'), agent);
      if (identity === 'codex') assert.equal(init.headers.get('originator'), 'codex_cli_rs');
      assert.equal(JSON.parse(init.body).model, 'underlying-model');
      assert.equal(init.headers.get('authorization') || init.headers.get('x-api-key'), protocol === 'messages' ? 'fixture-upstream-key' : 'Bearer fixture-upstream-key');
      return Response.json(answer(protocol));
    } });
    const admin = (path, body) => gateway(new Request('https://rodasrouter.xyz/admin' + path, { method: 'POST', headers: { authorization: 'Bearer ' + adminKey, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    const created = await admin('/providers', { id: 'identity-fixture', name: 'Identity fixture', baseUrl: 'https://upstream.invalid/v1', protocol, authType: protocol === 'messages' ? 'x-api-key' : 'bearer', apiKey: 'fixture-upstream-key', models: [{ id: 'underlying-model', alias: 'ordinary-alias' }] });
    assert.equal(created.status, 201, await created.text());
    const rule = await admin('/rules', { id: 'agent-only', name: 'Agent only', match: 'agent-only', protocol, client: identity, targets: [{ provider: 'identity-fixture', model: 'underlying-model' }] });
    assert.equal(rule.status, 201, await rule.text());
    const profile = { name: 'rodas', model: 'agent-only', protocol, baseUrl: 'https://rodasrouter.xyz/v1', authMode: 'none' };
    const body = protocol === 'responses' ? { model: profile.model, input: 'Hello', store: false } : { model: profile.model, max_tokens: 32, messages: [{ role: 'user', content: 'Hello' }] };
    const send = requestHeaders => gateway(new Request(profile.baseUrl + '/' + protocol, { method: 'POST', headers: requestHeaders, body: JSON.stringify(body) }));
    const ordinary = await send(headers({ ...profile, clientIdentity: 'rodas' }, key));
    assert.equal(ordinary.ok, false); assert.equal(calls, 0);
    const identified = await send(headers(profile, key));
    assert.equal(identified.status, 200, await identified.clone().text()); assert.equal(calls, 1);
    assert.equal(store.request(identified.headers.get('x-rodas-request-id')).trace.client, identity);
  });
}
