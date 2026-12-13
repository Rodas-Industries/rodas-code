import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { atomicJson, readJson, dataDir, VERSION } from './config.mjs';
import { limitText } from './tools.mjs';

export const mcpPath = () => join(dataDir(), 'mcp.json');
const secretsPath = () => join(dataDir(), 'mcp-secrets.json');
const object = value => !!value && typeof value === 'object' && !Array.isArray(value);
export function validateServer(name, server) {
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) throw new Error('Server names must use 1–40 letters, numbers, dashes, or underscores.');
  if (!object(server)) throw new Error(`Invalid MCP server: ${name}`);
  if (server.url) {
    const url = new URL(server.url);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error('MCP URL must be HTTP(S), without embedded credentials or fragments.');
    if (server.command) throw new Error('Choose a command or URL, not both.');
  } else if (typeof server.command !== 'string' || !server.command.trim()) throw new Error('A server needs an executable command or HTTP URL.');
  if (server.args !== undefined && (!Array.isArray(server.args) || server.args.some(arg => typeof arg !== 'string'))) throw new Error('MCP args must be an array of strings.');
  if (server.env !== undefined && (!object(server.env) || Object.entries(server.env).some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string'))) throw new Error('MCP env must map variable names to strings.');
  if (server.bearerEnv !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(server.bearerEnv)) throw new Error('bearerEnv must name an environment variable.');
  if (server.cwd !== undefined && typeof server.cwd !== 'string') throw new Error('MCP cwd must be a path.');
  if (server.enabled !== undefined && typeof server.enabled !== 'boolean') throw new Error('MCP enabled must be true or false.');
  if (server.timeoutMs !== undefined && (!Number.isInteger(server.timeoutMs) || server.timeoutMs < 1000 || server.timeoutMs > 300000)) throw new Error('MCP timeoutMs must be 1000–300000.');
  for (const value of [server.command, server.url, server.cwd, ...(server.args || []), ...Object.values(server.env || {})]) {
    if (typeof value === 'string' && value.includes('\0')) throw new Error('MCP settings cannot contain NUL characters.');
  }
  if (Object.keys(server.env || {}).some(key => ['__proto__', 'constructor', 'prototype'].includes(key))) throw new Error('Invalid MCP environment variable.');
  return server;
}
export async function loadMcpConfig() {
  const config = await readJson(mcpPath(), { mcpServers: {} });
  if (!object(config.mcpServers)) throw new Error(`Invalid MCP config in ${mcpPath()}`);
  for (const [name, server] of Object.entries(config.mcpServers)) validateServer(name, server);
  return config;
}
export const saveMcpConfig = config => atomicJson(mcpPath(), config);
export function toolName(server, name) {
  const hash = createHash('sha256').update(server + '\0' + name).digest('hex').slice(0, 12);
  return `mcp_${server.slice(0, 18)}_${name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 27)}_${hash}`;
}
const expand = value => value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
  if (process.env[name] === undefined) throw new Error(`Missing environment variable ${name}. Set it before starting Rodas, or use rodas mcp env.`);
  return process.env[name];
});
function safeError(error, secrets = []) {
  let text = String(error?.message || error);
  for (const value of secrets.filter(value => typeof value === 'string' && value.length >= 3).sort((a, b) => b.length - a.length)) text = text.split(value).join('[redacted]');
  return limitText(text, 1000);
}
class ManagedStdioTransport extends StdioClientTransport {
  close() {
    return this.closing ||= (async () => {
      const pid = this.pid;
      if (process.platform === 'win32' && pid) await new Promise(resolvePromise => {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        killer.once('error', resolvePromise); killer.once('close', resolvePromise);
      });
      await super.close();
    })();
  }
}
async function closeConnection(connection) {
  if (connection.transport instanceof StreamableHTTPClientTransport && connection.transport.sessionId) {
    let timer;
    try { await Promise.race([connection.transport.terminateSession().catch(() => {}), new Promise(resolvePromise => { timer = setTimeout(resolvePromise, 1500); })]); }
    finally { clearTimeout(timer); }
  }
  await connection.client.close().catch(() => {});

  await connection.transport.close().catch(() => {});
}

export class McpHub {
  constructor({ cwd = process.cwd(), config, secrets } = {}) { this.cwd = cwd; this.config = config; this.secrets = secrets; this.connections = new Map(); this.tools = new Map(); this.status = new Map(); }
  get definitions() { return [...this.tools.values()].map(item => item.definition); }
  has(name) { return this.tools.has(name); }
  async connect({ signal, permit = async () => {}, onStatus = () => {} } = {}) {
    const config = this.config || await loadMcpConfig();
    const secrets = this.secrets || await readJson(secretsPath(), { servers: {} });
    const signature = name => JSON.stringify([config.mcpServers[name], secrets.servers?.[name]]);
    for (const [name, connection] of this.connections) {
      if (!config.mcpServers[name] || config.mcpServers[name].enabled === false || signature(name) !== connection.signature) {
        this.connections.delete(name);
        for (const [key, tool] of this.tools) if (tool.server === name) this.tools.delete(key);
        await closeConnection(connection); this.status.delete(name);
      }
    }
    for (const [name, server] of Object.entries(config.mcpServers)) {
      signal?.throwIfAborted();
      if (server.enabled === false || this.connections.has(name)) continue;
      let connection;
      const privateValues = Object.values(secrets.servers?.[name]?.env || {});
      try {
        validateServer(name, server);

        await permit('mcp', `  Connect MCP server: ${name} (${server.url ? 'HTTP' : 'local process: ' + server.command})\n  External servers and their tools may access the host or network.`);
        onStatus(name, { state: 'connecting' });
        const env = Object.fromEntries(Object.entries(server.env || {}).map(([key, value]) => [key, expand(value)]));
        Object.assign(env, secrets.servers?.[name]?.env || {}); privateValues.push(...Object.values(env));
        const token = secrets.servers?.[name]?.bearerToken || (server.bearerEnv ? expand('${' + server.bearerEnv + '}') : '');
        if (token) privateValues.push(token);
        const timeout = server.timeoutMs || 30000;
        const boundedSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
        const transport = server.url
          ? new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: token ? { Authorization: `Bearer ${token}` } : {} }, fetch: (url, init) => fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout) }) })
          : new ManagedStdioTransport({ command: server.command, args: server.args || [], cwd: server.cwd ? resolve(this.cwd, server.cwd) : this.cwd, env, stderr: 'pipe', maxBufferSize: 4 * 1024 * 1024 });

        transport.stderr?.on('data', () => {});
        const client = new Client({ name: 'rodas-cli', version: VERSION }, { capabilities: {} });
        connection = { client, transport, server, privateValues, signature: signature(name) };
        client.onerror = error => { this.status.set(name, { state: 'error', message: safeError(error, privateValues) }); };
        client.onclose = () => {
          if (this.connections.get(name) !== connection) return;
          this.connections.delete(name);
          for (const [key, tool] of this.tools) if (tool.server === name) this.tools.delete(key);
          this.status.set(name, { state: 'disconnected' });
        };
        await client.connect(transport, { signal: boundedSignal, timeout });
        const discovered = []; let cursor; const cursors = new Set();
        do {
          const page = await client.listTools(cursor ? { cursor } : {}, { signal: boundedSignal, timeout });
          discovered.push(...page.tools);
          if (discovered.length > 256) throw new Error('MCP server exceeds the 256-tool limit.');
          cursor = page.nextCursor;
          if (cursor && cursors.has(cursor)) throw new Error('MCP server repeated a pagination cursor.');
          if (cursor) cursors.add(cursor);
        } while (cursor);
        const names = new Set();
        for (const tool of discovered) {
          if (!tool.name || names.has(tool.name)) throw new Error('MCP server returned missing or duplicate tool names.');
          names.add(tool.name);
        }
        this.connections.set(name, connection);
        for (const tool of discovered) {
          const key = toolName(name, tool.name);
          this.tools.set(key, { server: name, original: tool.name, definition: { name: key, description: limitText(`[MCP ${name} / ${tool.name}] ${tool.description || tool.title || 'External tool'}`, 4000), parameters: tool.inputSchema } });
        }
        this.status.set(name, { state: 'connected', tools: discovered.length });
        onStatus(name, this.status.get(name));
      } catch (error) {
        if (connection) await closeConnection(connection);
        this.status.set(name, { state: 'error', message: safeError(error, privateValues) });
        onStatus(name, this.status.get(name));
        signal?.throwIfAborted();
      }
    }
    return this.definitions;
  }
  async execute(name, args, { signal, permit } = {}) {
    const tool = this.tools.get(name), connection = tool && this.connections.get(tool.server);
    try {
      if (!connection) throw new Error('MCP tool is unavailable. Reconnect with /mcp test.');
      signal?.throwIfAborted();
      if (!object(args)) throw new Error('MCP tool arguments must be an object.');
      await permit('mcp', `  MCP ${tool.server} / ${tool.original}\n${limitText(JSON.stringify(args, null, 2), 4000)}\n  External tools may access the host or network.`);
      const result = await connection.client.callTool({ name: tool.original, arguments: args }, undefined, { signal, timeout: connection.server.timeoutMs || 60000 });
      const text = (result.content || []).map(item => {
        if (item.type === 'text') return item.text;
        if (item.type === 'resource' && typeof item.resource?.text === 'string') return item.resource.text;
        if (item.type === 'resource_link') return `${item.name || 'Resource'}: ${item.uri}`;
        return `[${item.type} content omitted: the terminal tool bridge supports text]`;
      }).join('\n');
      return { text: limitText(text || (result.structuredContent ? JSON.stringify(result.structuredContent) : '(no text output)')), isError: !!result.isError };
    } catch (error) { return { text: `MCP error: ${safeError(error, connection?.privateValues)}`, isError: true }; }
  }
  async close() {
    const connections = [...this.connections.values()];
    this.connections.clear(); this.tools.clear(); this.status.clear();
    await Promise.allSettled(connections.map(closeConnection));
  }
}

export function splitCommand(line) {
  const args = []; let value = '', quote = '', started = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) { if (char === quote) quote = ''; else value += char; started = true; }
    else if (char === '"' || char === "'") { quote = char; started = true; }
    else if (/\s/.test(char)) { if (started) { args.push(value); value = ''; started = false; } }
    else { value += char; started = true; }
  }
  if (quote) throw new Error('Unclosed quote in command.');
  if (started) args.push(value);
  return args;
}

const HELP = `MCP servers:
  rodas mcp                         Open setup and management menu
  rodas mcp add                      Guided setup (local command or hosted HTTP)
  rodas mcp add files -- npx -y @modelcontextprotocol/server-filesystem .
  rodas mcp add docs --url https://example.com/mcp [--bearer-env TOKEN_ENV]
  rodas mcp add name --env TOKEN=MY_TOKEN -- command args
  rodas mcp auth name                Paste a hosted server bearer token (masked)
  rodas mcp env name VARIABLE        Paste a local server environment secret (masked)
  rodas mcp list|test [name]         Inspect config or connect and list real tools
  rodas mcp enable|disable|remove name
Local servers run with host access. Use trusted servers. Calls follow /permissions.
MCP config: mcp.json; secrets: mcp-secrets.json in your Rodas home.
`;
export async function manageMcp(args, ui, { cwd = process.cwd() } = {}) {
  const config = await loadMcpConfig();
  let [action, name, ...rest] = args;
  if (action === '--help' || action === 'help') { ui.line(HELP); return; }
  if (!action) {
    if (!ui.input?.isTTY) action = 'list';
    else action = await ui.select('MCP servers', [
      { value: 'add', label: 'Add a server', description: 'Guided local command or HTTP setup' },
      { value: 'test', label: 'Connect and inspect tools' }, { value: 'list', label: 'List saved servers' },
      ...['auth', 'env', 'enable', 'disable', 'remove'].map(value => ({ value, label: value === 'auth' ? 'Set HTTP bearer token' : value === 'env' ? 'Set server environment secret' : value[0].toUpperCase() + value.slice(1) + ' server' })),
    ]);
    if (!action) return;
  }
  if (action === 'list') {
    for (const [key, server] of Object.entries(config.mcpServers)) ui.info(`${key} · ${server.enabled === false ? 'disabled' : 'enabled'} · ${server.url ? 'HTTP' : 'stdio: ' + server.command}`);
    if (!Object.keys(config.mcpServers).length) ui.info('No MCP servers yet. Use /mcp add or rodas mcp add.');
    ui.info(`Config: ${mcpPath()}`); return;
  }
  if (!['add', 'test', 'auth', 'env', 'remove', 'enable', 'disable'].includes(action)) throw new Error('Unknown MCP command. Use rodas mcp --help.');
  if (!name && action === 'add') name = (await ui.question('Server name: '))?.trim();
  else if (!name && (action !== 'test' || ui.input?.isTTY)) {
    const choices = Object.keys(config.mcpServers).map(value => ({ value }));
    if (!choices.length) throw new Error('No servers configured. Use /mcp add.');
    name = await ui.select('Choose MCP server', choices);
  }
  if (name === null || name === '') return;
  if (action === 'add') {
    if (!name) throw new Error('A server name is required.');
    if (Object.hasOwn(config.mcpServers, name)) throw new Error(`Server ${name} already exists. Remove it first to replace it.`);
    const server = {}; let command;
    if (!rest.length) {
      const type = await ui.select('Connection type', [{ value: 'stdio', label: 'Local command', description: 'For example npx -y @modelcontextprotocol/server-filesystem .' }, { value: 'http', label: 'Hosted HTTP', description: 'A Streamable HTTP MCP endpoint' }]);
      if (!type) return;
      if (type === 'http') { const url = await ui.question('MCP URL (https://.../mcp): '); if (!url) return; server.url = url.trim(); }
      else { const line = await ui.question('Server command (for example npx -y @modelcontextprotocol/server-filesystem .): '); if (!line) return; command = splitCommand(line); }
    } else {
      for (let i = 0; i < rest.length; i++) {
        const flag = rest[i];
        if (flag === '--') { command = rest.slice(i + 1); break; }
        const value = rest[++i]; if (!value) throw new Error(`${flag} needs a value.`);
        if (flag === '--url') server.url = value;
        else if (flag === '--bearer-env') server.bearerEnv = value;
        else if (flag === '--cwd') server.cwd = resolve(cwd, value);
        else if (flag === '--env') { const match = /^([A-Za-z_][A-Za-z0-9_]*)=([A-Za-z_][A-Za-z0-9_]*)$/.exec(value); if (!match) throw new Error('--env expects SERVER_VAR=LOCAL_ENV_VAR. For a saved secret use rodas mcp env.'); (server.env ||= {})[match[1]] = '${' + match[2] + '}'; }
        else throw new Error('Use --url URL or -- command args. See rodas mcp --help.');
      }
    }
    if (command) { server.command = command[0]; server.args = command.slice(1); }
    validateServer(name, server);
    config.mcpServers[name] = server; await saveMcpConfig(config);
    ui.info(`Added ${name}. It connects when agent tools are enabled, subject to permissions. Use /mcp test ${name} to check it.`);
    if (server.url && !server.bearerEnv) ui.info(`If authentication is required: /mcp auth ${name}`);
    return;
  }
  if (name && !Object.hasOwn(config.mcpServers, name)) throw new Error('Unknown MCP server. Use /mcp list.');
  if (action === 'test') {
    const selected = name ? { [name]: config.mcpServers[name] } : config.mcpServers;
    if (!Object.keys(selected).length) { ui.info('No MCP servers configured. Use /mcp add.'); return; }
    const hub = new McpHub({ cwd, config: { mcpServers: Object.fromEntries(Object.entries(selected).map(([key, server]) => [key, { ...server, enabled: true }])) } });
    const controller = new AbortController();
    const stopCancel = ui.watchCancel?.(controller) || (() => {});
    const interrupt = () => controller.abort(new Error('Cancelled'));
    process.once('SIGINT', interrupt);
    try {
      await hub.connect({ signal: controller.signal, onStatus: (key, status) => ui.info(`${key} · ${status.state}${status.message ? ': ' + status.message : ' · ' + status.tools + ' tools'}`) });
      for (const tool of hub.tools.values()) ui.info(`${tool.server} / ${tool.original}`);
      if ([...hub.status.values()].some(status => status.state === 'error')) throw new Error('Some MCP connections failed. Check the server command, environment, URL, and authentication.');
    } finally { stopCancel(); process.removeListener('SIGINT', interrupt); await hub.close(); }
    return;
  }
  if (action === 'auth' || action === 'env') {
    if (action === 'auth' && !config.mcpServers[name].url) throw new Error('Bearer tokens apply to HTTP servers. Use /mcp env for local server secrets.');
    const variable = rest[0] || (action === 'env' ? (await ui.question('Server environment variable name: '))?.trim() : undefined);
    if (action === 'env' && (!variable || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable))) throw new Error('Use a valid environment variable name.');
    const value = await ui.secret(action === 'auth' ? 'Bearer token: ' : `${variable}: `);
    if (!value) return;
    const secrets = await readJson(secretsPath(), { servers: {} });
    const entry = (secrets.servers[name] ||= {});
    if (action === 'auth') entry.bearerToken = value; else entry.env = { ...entry.env, [variable]: value };
    await atomicJson(secretsPath(), secrets); ui.info(`Saved ${name} secret locally. It will not be displayed in server listings.`); return;
  }
  if (action === 'remove') {
    delete config.mcpServers[name];
    const secrets = await readJson(secretsPath(), { servers: {} }); delete secrets.servers[name]; await atomicJson(secretsPath(), secrets);
  } else config.mcpServers[name].enabled = action === 'enable';
  await saveMcpConfig(config); ui.info(`${name}: ${action === 'remove' ? 'removed' : config.mcpServers[name].enabled ? 'enabled' : 'disabled'}`);
}
