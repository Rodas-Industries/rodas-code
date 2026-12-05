import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { listenLoopback } from '../src/loopback.mjs';

test('daemon listener uses fetch-compatible high ports bound only to loopback', async t => {
  const server = createServer((_req, res) => res.end('ready')); t.after(() => new Promise(resolve => server.close(resolve)));
  await listenLoopback(server);
  const address = server.address(); assert.equal(address.address, '127.0.0.1'); assert.ok(address.port >= 49152);
  assert.equal(await (await fetch('http://127.0.0.1:' + address.port)).text(), 'ready');
});

test('busy and reserved ports retry without retaining error listeners', async () => {
  const server = new EventEmitter(); let calls = 0;
  server.listen = () => { calls++; queueMicrotask(() => calls === 1 ? server.emit('error', Object.assign(new Error('busy'), { code: 'EADDRINUSE' })) : calls === 2 ? server.emit('error', Object.assign(new Error('reserved'), { code: 'EACCES' })) : server.emit('listening')); };
  await listenLoopback(server, { choosePort: () => 50000 + calls });
  assert.equal(calls, 3); assert.equal(server.listenerCount('error'), 0); assert.equal(server.listenerCount('listening'), 0);
});

test('unsafe ports and repeated binding failures stop with a useful error', async () => {
  const server = new EventEmitter(); let calls = 0;
  server.listen = () => { calls++; queueMicrotask(() => server.emit('error', Object.assign(new Error('busy'), { code: 'EADDRINUSE' }))); };
  await assert.rejects(listenLoopback(server, { choosePort: () => 6000 }), /safe high/); assert.equal(calls, 0);
  await assert.rejects(listenLoopback(server, { choosePort: () => 50000, attempts: 3 }), /after 3 attempts/); assert.equal(calls, 3);
  assert.equal(server.listenerCount('error'), 0); assert.equal(server.listenerCount('listening'), 0);
});
