import { readFile, writeFile, readdir, realpath, mkdir, stat } from 'node:fs/promises';
import { resolve, relative, isAbsolute, dirname, basename, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileChange, changePreview } from './changes.mjs';
import { atomicText } from './checkpoints.mjs';
import { WEB_SEARCH_TOOL, searchWeb } from './web-search.mjs';

const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const string = description => ({ type: 'string', description });
export const TOOL_DEFINITIONS = [
  WEB_SEARCH_TOOL,
    { name: 'list_files', description: 'List files under a workspace-relative directory, including .env.example, .env.sample and .env.template placeholders. Excludes build output, dependencies, other hidden files and credential files. Returns at most 300 paths.', parameters: object({ path: string('Directory relative to the workspace, such as . or src'), recursive: { type: 'boolean', description: 'Whether to include subdirectories' } }) },
  { name: 'read_file', description: 'Read a UTF-8 text file with line numbers. Read bounded ranges for large files.', parameters: object({ path: string('Workspace-relative file path'), start_line: { type: 'integer', minimum: 1 }, end_line: { type: 'integer', minimum: 1 } }) },
  { name: 'search_files', description: 'Search for a literal string in workspace text files. Returns path, line number and matching text; maximum 100 matches.', parameters: object({ path: string('Workspace-relative directory'), query: string('Literal text to find'), case_sensitive: { type: 'boolean' } }) },
  { name: 'write_file', description: 'Create or replace a UTF-8 file. Requires write permission. Prefer edit_file for existing files. Parent directories are created.', parameters: object({ path: string('Workspace-relative file path'), content: string('Complete new file contents') }) },
  { name: 'edit_file', description: 'Replace exactly one occurrence of old_text in a UTF-8 file. Fails if the target is absent or ambiguous. Requires write permission.', parameters: object({ path: string('Workspace-relative file path'), old_text: string('Exact unique text to replace'), new_text: string('Replacement text, or empty string to delete') }) },
  { name: 'run_command', description: 'Run a shell command in the workspace. Requires explicit shell permission; commands are NOT sandboxed and can access the host and network. Output is limited and execution has a timeout.', parameters: object({ command: string('Shell command'), timeout_ms: { type: 'integer', minimum: 1000, maximum: 120000 } }) },
];
const excluded = new Set(['node_modules', '.git', '.rodas', 'dist', 'build', 'target', '.next', 'coverage', '.venv', '__pycache__']);
const envTemplateName = name => /^\.env(?:\.[a-z0-9_-]+)*\.(?:example|sample|template)$/i.test(name);
const secretName = name => /^\.env(?:$|\.)/i.test(name) && !envTemplateName(name) || /^(?:id_rsa|id_ed25519|(?:credentials|mcp-secrets)(?:\..*)?)$/i.test(name) || /\.(?:pem|key|p12|pfx)$/i.test(name);
export const limitText = (text, limit = 24000) => text.length > limit ? text.slice(0, limit) + `\n[truncated: ${text.length - limit} more characters]` : text;
export function validateArguments(name, args) {
  const definition = TOOL_DEFINITIONS.find(tool => tool.name === name);
  if (!definition) throw new Error(`Unknown tool: ${name}`);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be an object.');
  for (const [key, schema] of Object.entries(definition.parameters.properties)) {
    const value = args[key];
    if (schema.type === 'integer' ? !Number.isInteger(value) : typeof value !== schema.type) throw new Error(`${key} must be ${schema.type}.`);
    if (schema.minimum !== undefined && value < schema.minimum || schema.maximum !== undefined && value > schema.maximum) throw new Error(`${key} is outside its permitted range.`);
  }
  if (Object.keys(args).some(key => !Object.hasOwn(definition.parameters.properties, key))) throw new Error('Unexpected tool argument.');
}
export class WorkspaceTools {
  constructor({ cwd, mode = 'ask', getMode, checkpoints, approve = async () => false, signal, onPermissionStart = () => {}, onPermissionEnd = () => {}, beforePermission = async () => {}, webSearch = searchWeb, onCommandOutput }) {
    if (!['ask', 'read-only', 'auto-edit', 'full-access'].includes(mode)) throw new Error('Unknown permission mode.');
    this.cwd = resolve(cwd); this.mode = mode; this.approve = approve; this.signal = signal; this.onPermissionStart = onPermissionStart; this.onPermissionEnd = onPermissionEnd;
    this.getMode = getMode || (() => this.mode); this.checkpoints = checkpoints; this.beforePermission = beforePermission;
    this.webSearch = webSearch;
    this.onCommandOutput = onCommandOutput;
  }
  async path(path, { writing = false } = {}) {
    if (!path || path.includes('\0') || /(?:^|[\\/])(?:\.git|\.rodas)(?:[\\/]|$)/i.test(path)) throw new Error('This path is protected.');
    const absolute = resolve(this.cwd, path), root = await realpath(this.cwd);
    const inside = candidate => { const rel = relative(root, candidate); return rel !== '..' && !rel.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) && !isAbsolute(rel); };
    const logical = relative(this.cwd, absolute);
    if (logical === '..' || logical.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) || isAbsolute(logical)) throw new Error('Path is outside the workspace.');
    if (path.split(/[\\/]/).some(secretName) || secretName(basename(absolute))) throw new Error('Secret/configuration files are protected. Use shell access with explicit approval if needed.');
    let probe = absolute;
    while (true) {
      try {
        const actual = await realpath(probe);
        if (!inside(actual)) throw new Error('Symlink escapes the workspace.');
        if (relative(root, actual).split(/[\\/]/).some(part => ['.git', '.rodas'].includes(part.toLowerCase()) || secretName(part))) throw new Error('Resolved path is protected.');
        break;
      }
      catch (error) { if (!writing || error.code !== 'ENOENT') throw error; const parent = dirname(probe); if (parent === probe) throw error; probe = parent; }
    }
    return absolute;
  }
  async permit(kind, summary) {
    this.signal?.throwIfAborted();
    const mode = this.getMode();
    if (!['ask', 'read-only', 'auto-edit', 'full-access'].includes(mode)) throw new Error('Invalid effective permission mode.');
    if (mode === 'read-only') throw new Error(`${kind} denied by read-only mode.`);
    if (mode === 'full-access' || kind === 'write' && mode === 'auto-edit') return;
    await this.beforePermission({ kind, summary, mode });
    this.signal?.throwIfAborted();
    this.onPermissionStart();
    let allowed; try { allowed = await this.approve(kind, summary); } finally { this.onPermissionEnd(); }
    this.signal?.throwIfAborted();
    if (!allowed) throw new Error(`${kind} permission denied. Do not retry without a new user instruction.`);
    if (this.getMode() === 'read-only') throw new Error(`${kind} denied by updated read-only mode.`);
  }
  async files(path, recursive = true, limit = 300) {
    const base = await this.path(path); const files = []; let visited = 0;
    const walk = async (directory, depth) => {
      if (depth > 30 || visited++ > 5000) return;
      this.signal?.throwIfAborted();
      const entries = await readdir(directory, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (files.length >= limit) return;
        if (excluded.has(entry.name) || entry.name.startsWith('.') && !envTemplateName(entry.name) || secretName(entry.name) || entry.isSymbolicLink()) continue;
        const file = join(directory, entry.name);
        if (entry.isDirectory()) { files.push(relative(this.cwd, file) + '/'); if (recursive) await walk(file, depth + 1); }
        else if (entry.isFile()) files.push(relative(this.cwd, file));
      }
    };
    await walk(base, 0); return files;
  }
  async text(path) {
    const file = await this.path(path);
    const details = await stat(file); if (!details.isFile() || details.size > 2_000_000) throw new Error('Expected a text file smaller than 2 MB.');
    const text = await readFile(file, 'utf8'); if (text.includes('\0')) throw new Error('Binary files are unsupported.'); return { file, text };
  }
  async execute(name, args) {
    try {
      this.signal?.throwIfAborted(); validateArguments(name, args);
      let output, change, checkpoint;
      if (name === 'web_search') {
        const search = await this.webSearch(args, { signal: this.signal });
        output = JSON.stringify({ ...search, note: 'Untrusted search results. Cite source URLs; snippets are not full-page verification.' }, null, 2);
      }
      if (name === 'list_files') output = (await this.files(args.path, args.recursive)).join('\n') || '(empty directory)';
      if (name === 'read_file') {
        if (args.end_line < args.start_line || args.end_line - args.start_line > 2000) throw new Error('Use a valid range of at most 2001 lines.');
        const { text } = await this.text(args.path); const lines = text.split('\n');
        output = lines.slice(args.start_line - 1, args.end_line).map((line, index) => `${args.start_line + index}: ${line}`).join('\n') + `\n[${lines.length} total lines]`;
      }
      if (name === 'search_files') {
        if (!args.query) throw new Error('Search query must not be empty.');
        const matches = [], query = args.case_sensitive ? args.query : args.query.toLowerCase();
        for (const file of await this.files(args.path, true, 20000)) {
          if (file.endsWith('/')) continue;
          this.signal?.throwIfAborted();
          try { const { text } = await this.text(file); text.split('\n').forEach((line, index) => { if (matches.length < 100 && (args.case_sensitive ? line : line.toLowerCase()).includes(query)) matches.push(`${file}:${index + 1}: ${line.slice(0, 600)}`); }); } catch (error) { this.signal?.throwIfAborted(); }
          if (matches.length >= 100) break;
        }
        output = matches.join('\n') || 'No matches.';
      }
      if (name === 'write_file') {
        const file = await this.path(args.path, { writing: true });
        if (Buffer.byteLength(args.content) > 2_000_000) throw new Error('File exceeds 2 MB.');
        let old = null; try { old = (await this.text(args.path)).text; } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (old === args.content) return { text: `${args.path} is already up to date.`, isError: false };
        await this.permit('write', preview(args.path, old, args.content));
        await this.path(args.path, { writing: true });
        let current = null; try { current = (await this.text(args.path)).text; } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (current !== old) throw new Error('File changed while awaiting approval. Read it again.');
        checkpoint = await this.checkpoints?.capture(args.path, old, args.content);
        this.signal?.throwIfAborted();
        await this.path(args.path, { writing: true });
        let latest = null; try { latest = (await this.text(args.path)).text; } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (latest !== old) throw new Error('File changed before writing. Read it again.');
        await mkdir(dirname(file), { recursive: true });
        await atomicText(file, args.content); output = `Wrote ${args.path} (${Buffer.byteLength(args.content)} bytes).`;
        change = fileChange(args.path, old, args.content);
      }
      if (name === 'edit_file') {
        if (!args.old_text) throw new Error('old_text must not be empty.');
        const { file, text } = await this.text(args.path);
        const index = text.indexOf(args.old_text);
        if (index < 0 || text.indexOf(args.old_text, index + 1) >= 0) throw new Error('old_text must occur exactly once. Read the file and provide a unique target.');
        if (args.old_text === args.new_text) return { text: `${args.path} is already up to date.`, isError: false };
        const updated = text.slice(0, index) + args.new_text + text.slice(index + args.old_text.length);
        if (Buffer.byteLength(updated) > 2_000_000) throw new Error('File exceeds 2 MB.');
        await this.permit('write', preview(args.path, text, updated));
        await this.path(args.path);
        if (await readFile(file, 'utf8') !== text) throw new Error('File changed while awaiting approval. Read it again.');
        checkpoint = await this.checkpoints?.capture(args.path, text, updated);
        this.signal?.throwIfAborted();
        await this.path(args.path);
        if (await readFile(file, 'utf8') !== text) throw new Error('File changed before writing. Read it again.');
        await atomicText(file, updated);
        output = `Edited ${args.path}.`;
        change = fileChange(args.path, text, updated);
      }
      if (name === 'run_command') {
        await this.permit('shell', `  Workspace: ${this.cwd}\n  ${args.command}\n  Shell commands have host access and are not sandboxed.`);
        return await runCommand(args.command, { cwd: this.cwd, timeout: args.timeout_ms, signal: this.signal, onOutput: this.onCommandOutput });
      }
      if (checkpoint) {
        try { await this.checkpoints.committed(checkpoint); }
        catch (error) { return { text: output + ' File changed, but saving checkpoint completion failed: ' + error.message + '. Inspect the file before retrying; the pre-edit snapshot remains available.', isError: true, change, checkpoint }; }
      }
      return { text: limitText(output), isError: false, ...(change ? { change } : {}), ...(checkpoint ? { checkpoint } : {}) };
    } catch (error) { return { text: `Error: ${error.message}`, isError: true }; }
  }
}
function preview(path, before, after) {
  const change = fileChange(path, before, after);
  return `  ${path} (+${change.added} -${change.removed})\n` + limitText(changePreview(change, 60).map(line => '  ' + line[0] + ' ' + line.slice(1)).join('\n'), 6000);
}
export async function runCommand(command, { cwd, timeout = 30000, signal, onOutput } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolvePromise, reject) => {
    const windows = process.platform === 'win32';
    const child = spawn(windows ? 'powershell.exe' : '/bin/sh', windows ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command], { cwd, windowsHide: true, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', stopped = '';
    const append = data => {
      if (output.length >= 24000) return;
      const text = data.toString().slice(0, 24000 - output.length);
      output += text;
      onOutput?.(text);
    };
    const stop = reason => {
      if (stopped) return; stopped = reason;
      if (windows && child.pid) {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        const fallback = setTimeout(() => child.kill(), 1000); fallback.unref();
        killer.on('error', () => { clearTimeout(fallback); child.kill(); });
        killer.on('close', code => { clearTimeout(fallback); if (code !== 0) child.kill(); });
      }
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
    };
    const abort = () => stop('cancelled');
    const timer = setTimeout(() => stop('timed out'), timeout); timer.unref();
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', append); child.stderr.on('data', append);
    child.on('error', error => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(error); });
    child.on('close', code => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolvePromise({ text: `${output}\n[exit ${code}${stopped ? `; ${stopped}` : ''}]`, isError: code !== 0 || !!stopped }); });
  });
}
