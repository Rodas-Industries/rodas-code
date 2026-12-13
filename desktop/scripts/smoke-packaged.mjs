import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { daemon } from '../electron/engine.mjs';
import { answer } from '../../cli/test/helpers.mjs';
import { listenLoopback } from '../../cli/src/loopback.mjs';

if (process.platform !== 'win32') throw new Error('The packaged preview test currently targets Windows.');
let executable = resolve('release/win-unpacked/Rodas Desktop.exe');
try {
  const latest = JSON.parse(await readFile(resolve('../.artifacts/desktop-dist-latest.json'), 'utf8'));
  const staged = join(latest.output, 'win-unpacked/Rodas Desktop.exe');
  await access(staged);
  executable = staged;
} catch {}
await access(executable);
const root = await mkdtemp(join(tmpdir(), 'rodas-packaged-')), previousHome = process.env.RODAS_HOME;
const home = join(root, 'home'), desktopHome = join(root, 'desktop'), project = join(root, 'project');
await Promise.all([mkdir(join(home, 'sessions'), { recursive: true }), mkdir(desktopHome), mkdir(project)]);
process.env.RODAS_HOME = home;
let child, socket, requests = 0, sequence = 0;
const pending = new Map();
const server = createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const payload = JSON.parse(raw);
  assert.equal(payload.reasoning.effort, 'high');
  assert.equal(payload.parallel_tool_calls, true);
  assert.ok(payload.tools.some(tool => tool.name === 'web_search'));
  assert.match(payload.instructions, /Batching is an optimization, not a quota/);
  requests++;
  const tool = requests === 1 ? { name: 'ask_user', arguments: { question: 'Continue the packaged task?', options: ['Continue'] } } : requests === 2 ? { name: 'write_file', arguments: { path: 'packaged.txt', content: 'The packaged daemon works.\n' } } : null;
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer('responses', tool ? { tool } : { text: 'Packaged task complete.' })));
});
await listenLoopback(server);
const id = randomUUID();
await writeFile(join(home, 'config.json'), JSON.stringify({ version: 1, activeProfile: 'fixture', profiles: { fixture: { label: 'Packaged fixture', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', protocol: 'responses', model: 'fixture', authMode: 'none' } } }));
await writeFile(join(home, 'sessions', id + '.json'), JSON.stringify({ version: 1, id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), cwd: project, profile: 'fixture', protocol: 'responses', model: 'fixture', history: [], usage: { input: 0, output: 0 } }));
await writeFile(join(desktopHome, 'desktop.json'), JSON.stringify({ projects: [project], project, sessionId: id }));
const waitFor = async check => {
  const end = Date.now() + 30000;
  while (Date.now() < end) { try { const value = await check(); if (value) return value; } catch {} await new Promise(done => setTimeout(done, 100)); }
  throw new Error('Packaged application condition timed out.');
};
async function connect() {
  const reservation = createServer(); await listenLoopback(reservation);
  const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  const env = { ...process.env, RODAS_HOME: home, RODAS_DESKTOP_HOME: desktopHome };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const name of Object.keys(env)) if (/(API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET)/i.test(name)) delete env[name];
  child = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port, '--disable-gpu'], { env, stdio: 'ignore', windowsHide: true });
  child.on('error', error => console.error(error.message));
  const target = await waitFor(async () => (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(item => item.type === 'page'));
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => { const message = JSON.parse(event.data); const waiter = pending.get(message.id); if (waiter) { pending.delete(message.id); message.error ? waiter.reject(new Error(message.error.message)) : waiter.resolve(message.result); } });
  socket.addEventListener('close', () => { for (const waiter of pending.values()) waiter.reject(new Error('Debugger disconnected.')); pending.clear(); });
  await waitFor(() => evaluate('!!window.rodas && !!document.querySelector(".composer")'));
}
function cdp(method, params = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP request timed out: ' + method)); }, 15000); pending.set(id, { resolve: result => { clearTimeout(timer); resolve(result); }, reject: error => { clearTimeout(timer); reject(error); } }); socket.send(JSON.stringify({ id, method, params })); });
}
async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ': ' + result.result?.description);
  return result.result?.value;
}
const invoke = (action, args = {}) => evaluate('window.rodas.invoke(' + JSON.stringify(action) + ',' + JSON.stringify(args) + ')');
async function disconnect() {
  socket?.close(); socket = null;
  if (child?.exitCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
  child = null;
}
try {
  await connect();
  const preferences = await invoke('saveDesktopSettings', { settings: { theme: 'dim', chatFontSize: 17, updateIntervalMinutes: 5, sendShortcut: 'ctrl-enter' } });
  assert.equal(preferences.desktopSettings.theme, 'dim');
  await waitFor(() => evaluate('document.documentElement.dataset.theme === "dim" && getComputedStyle(document.querySelector(".composer textarea")).fontSize === "17px"'));
  await invoke('saveAgentSettings', { provider: 'fixture', maxSteps: 7, maxRetries: 2 });
  const library = await invoke('skills'); assert.ok(library.entries.length >= 50);
  for (const name of ['html', 'css', 'javascript']) assert.ok(library.entries.some(skill => skill.name === name));
  const settings = await invoke('setReasoning', { effort: 'high' }); assert.equal(settings.reasoning.effort, 'high');
  await invoke('send', { text: 'Check the packaged daemon, ask me, then write packaged.txt.' });
  await waitFor(async () => (await invoke('bootstrap')).requests.length === 1);
  await disconnect();
  const alive = await daemon.findActiveTask(id, project); assert.equal(alive.status, 'waiting'); assert.equal(requests, 1);
  await connect();
  const resumed = await invoke('bootstrap'); assert.equal(resumed.session.id, id); assert.equal(resumed.requests.length, 1);
  assert.equal(resumed.reasoning.effort, 'high');
  assert.equal(resumed.desktopSettings.theme, 'dim');
  assert.equal(resumed.desktopSettings.sendShortcut, 'ctrl-enter');
  assert.equal(resumed.desktopSettings.updateIntervalMinutes, 5);
  assert.equal(resumed.agentSettings.maxSteps, 7);
  assert.equal(resumed.providers.find(provider => provider.name === 'fixture').maxRetries, 2);
  await invoke('reply', { id: resumed.requests[0].id, value: 'Continue' });
  const approval = await waitFor(async () => { const state = await invoke('bootstrap'); return state.requests[0]?.kind === 'approve' && state.requests[0]; });
  await invoke('reply', { id: approval.id, value: true });
  await waitFor(async () => (await invoke('bootstrap')).status === 'complete');
  assert.equal(requests, 3); assert.equal(await readFile(join(project, 'packaged.txt'), 'utf8'), 'The packaged daemon works.\n');
  const state = await invoke('bootstrap'); assert.equal(state.session.history.at(-1).text, 'Packaged task complete.');
  const output = resolve('../.artifacts'); await mkdir(output, { recursive: true });
  const capture = await cdp('Page.captureScreenshot', { format: 'png' }); await writeFile(join(output, 'desktop-smoke-packaged.png'), Buffer.from(capture.data, 'base64'));
  console.log('Packaged desktop smoke passed: installer app, persistent Desktop and agent settings, unpacked shared engine, detached Electron daemon, process termination, reconnect, question, tool approval and saved file.');
} finally {
  await disconnect(); await daemon.manageDaemon('stop').catch(() => {});
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  if (previousHome === undefined) delete process.env.RODAS_HOME; else process.env.RODAS_HOME = previousHome;
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
