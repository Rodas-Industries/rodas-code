import { readdir, readFile, writeFile, stat, realpath, mkdir, cp, rename, rm } from 'node:fs/promises';
import { resolve, join, relative, isAbsolute, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { dataDir } from './config.mjs';
import { WorkspaceTools, limitText } from './tools.mjs';

const bundled = fileURLToPath(new URL('../skills/', import.meta.url));
const validName = name => /^[a-z0-9][a-z0-9-]{0,63}$/.test(name);
export const CREATE_SKILL_TOOL = {
  name: 'create_skill',
  description: 'Create a reusable workspace skill, or a user skill when no project is open. Requires explicit approval except in full access. Load $skill-creator guidance first. Does not overwrite existing skills or execute scripts.',
  parameters: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' }, instructions: { type: 'string' } }, required: ['name', 'description', 'instructions'], additionalProperties: false },
};

export async function createSkill(args, { cwd, session, authorize = async () => false, signal } = {}) {
  try {
    if (!args || Object.keys(args).some(key => !['name', 'description', 'instructions'].includes(key)) || ['name', 'description', 'instructions'].some(key => typeof args[key] !== 'string')) throw new Error('Use name, description, and instructions.');
    const text = '---\nname: ' + JSON.stringify(args.name) + '\ndescription: ' + JSON.stringify(args.description) + '\n---\n\n' + args.instructions + '\n';
    const meta = parseSkill(text);
    if (text.length > 128000) throw new Error('Skill exceeds 128 KB.');
    if (!await authorize(meta)) throw new Error('Skill creation was not approved.');
    signal?.throwIfAborted();
    const root = session?.chatOnly ? join(dataDir(), 'skills') : join(resolve(cwd), '.rodas', 'skills');
    if (!session?.chatOnly) {
      const workspace = await realpath(resolve(cwd));
      let probe = root;
      while (true) {
        try {
          if (!inside(workspace, await realpath(probe))) throw new Error('Skill directory escapes the workspace.');
          break;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          probe = dirname(probe);
        }
      }
    }
    await mkdir(root, { recursive: true });
    const actual = await realpath(root);
    if (!session?.chatOnly && !inside(await realpath(resolve(cwd)), actual)) throw new Error('Skill directory escapes the workspace.');
    const directory = join(actual, meta.name);
    await mkdir(directory);
    try { await writeFile(join(directory, 'SKILL.md'), text, { flag: 'wx', mode: 0o600 }); }
    catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
    return { text: 'Created $' + meta.name + ' at ' + join(directory, 'SKILL.md') + '. Load it with load_skill when needed.', isError: false };
  } catch (error) { return { text: 'Error: ' + error.message, isError: true }; }
}
function scalar(value) {
  value = value.trim(); const quote = String.fromCharCode(39);
  if (value.startsWith(String.fromCharCode(34))) { try { return JSON.parse(value); } catch { throw new Error('Invalid quoted skill metadata.'); } }
  if (value.startsWith(quote)) { if (!value.endsWith(quote)) throw new Error('Invalid quoted skill metadata.'); return value.slice(1, -1).replaceAll(quote + quote, quote); }
  return value.replace(/\s+#.*$/, '').trim();
}
export function parseSkill(text) {
  text = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const front = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(text);
  if (!front) throw new Error('SKILL.md needs YAML frontmatter with name and description.');
  const fields = {}, lines = front[1].split('\n');
  for (let i = 0; i < lines.length; i++) {
    const match = /^(name|description):\s*(.*)$/.exec(lines[i]); if (!match) continue;
    if (Object.hasOwn(fields, match[1])) throw new Error('Duplicate skill metadata: ' + match[1]);
    if (/^[>|][-+]?$/.test(match[2].trim())) {
      const block = []; while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]) || !lines[i + 1])) block.push(lines[++i].trim());
      fields[match[1]] = block.join(match[2].trim().startsWith('>') ? ' ' : '\n').trim();
    } else fields[match[1]] = scalar(match[2]);
  }
  if (!validName(fields.name || '')) throw new Error('Skill name must use 1–64 lowercase letters, digits, or hyphens.');
  if (typeof fields.description !== 'string' || !fields.description.trim() || fields.description.length > 2000) throw new Error('Skill description must contain 1–2000 characters.');
  if (!front[2].trim()) throw new Error('Skill instructions must not be empty.');
  return { name: fields.name, description: fields.description, body: front[2].trim() };
}
const inside = (root, path) => { const rel = relative(root, path); return rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel); };
async function skillFile(path) {
  const info = await stat(path); if (!info.isFile() || info.size > 128000) throw new Error('SKILL.md must be a text file smaller than 128 KB.');
  const text = await readFile(path, 'utf8'); if (text.length > 128000 || text.includes('\0')) throw new Error('Invalid SKILL.md text.');
  return parseSkill(text);
}
export const SKILL_TOOL = { name: 'load_skill', description: 'Load an available skill’s instructions or a text resource inside that skill. Load a matching skill before following its workflow. Supporting resources are relative to the skill folder. This tool never executes scripts.', parameters: { type: 'object', properties: { name: { type: 'string' }, resource: { type: 'string', description: 'SKILL.md for instructions, or a relative reference/script path' }, start_line: { type: 'integer', minimum: 1 }, end_line: { type: 'integer', minimum: 1 } }, required: ['name', 'resource', 'start_line', 'end_line'], additionalProperties: false } };

export class SkillLibrary {
  constructor({ cwd, roots } = {}) {
    this.cwd = resolve(cwd || process.cwd());
    this.roots = roots || [
      { path: join(this.cwd, '.rodas', 'skills'), source: 'workspace' },
      { path: join(this.cwd, '.agents', 'skills'), source: 'workspace (.agents)' },
      { path: join(this.cwd, '.claude', 'skills'), source: 'workspace (.claude)' },
      { path: join(dataDir(), 'skills'), source: 'user' },
      { path: bundled, source: 'bundled' },
    ];
    this.entries = new Map(); this.loaded = new Map(); this.errors = [];
  }
  async discover() {
    const entries = new Map(); this.errors = [];
    for (const root of this.roots) {
      let actual, folders;
      try { actual = await realpath(root.path); folders = await readdir(actual, { withFileTypes: true }); }
      catch (error) { if (error.code !== 'ENOENT') this.errors.push(`${root.source}: ${error.message}`); continue; }
      for (const folder of folders.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!folder.isDirectory() || folder.name.startsWith('.') || entries.size >= 100) continue;
        const directory = join(actual, folder.name), file = join(directory, 'SKILL.md');
        try {
          if (!inside(actual, await realpath(file))) throw new Error('Skill entrypoint escapes its root.');
          const meta = await skillFile(file);
          if (meta.name !== folder.name) throw new Error('Skill name must match its folder name.');
          if (!entries.has(meta.name)) entries.set(meta.name, { name: meta.name, description: meta.description, directory, source: root.source });
        } catch (error) { if (error.code !== 'ENOENT') this.errors.push(`${folder.name}: ${error.message}`); }
      }
    }
    this.entries = entries; this.loaded.clear(); return [...entries.values()];
  }
  async activate(name, session) {
    const entry = this.entries.get(name); if (!entry) throw new Error(`Unknown skill: ${name}. Use /skills to browse.`);
    const actual = await realpath(join(entry.directory, 'SKILL.md'));
    if (!inside(await realpath(entry.directory), actual)) throw new Error('Skill entrypoint escapes its directory.');
    const meta = await skillFile(actual);
    if (meta.name !== name) throw new Error('Skill metadata changed. Refresh /skills.');
    this.loaded.set(name, { ...entry, ...meta });
    session.disabledSkills = (session.disabledSkills || []).filter(item => item !== name);
    session.skills = [...new Set([...(session.skills || []), name])]; return this.loaded.get(name);
  }
  async inspect(name) { const entry = this.entries.get(name); if (!entry) throw new Error('Unknown skill: ' + name); const actual = await realpath(join(entry.directory, 'SKILL.md')); if (!inside(await realpath(entry.directory), actual)) throw new Error('Skill entrypoint escapes its directory.'); return { ...entry, ...await skillFile(actual) }; }
  async restore(session) { for (const name of session.skills || []) { if (this.entries.has(name)) await this.activate(name, session); } }
  async mentions(text, session, onSkill = () => {}) {
    for (const name of new Set([...String(text || '').matchAll(/(?:^|\s)\$([a-z0-9][a-z0-9-]{0,63})(?=$|[\s.,:;!?])/g)].map(match => match[1]))) {
      await this.activate(name, session); onSkill(name);
    }
  }
  prompt(session, noTools = false) {
    const catalog = [...this.entries.values()].filter(item => !(session.disabledSkills || []).includes(item.name)).map(item => `- $${item.name}: ${item.description.replace(/\s+/g, ' ').slice(0, 400)}`).join('\n');
    const active = (session.skills || []).map(name => this.loaded.get(name)).filter(Boolean);
    return `\n\nSkills: reusable local workflows. ${noTools ? 'Use the active skills below; tools are disabled.' : 'When a skill matches the task, load it with load_skill before following it. Successful loading activates it for the conversation and retains its instructions on later requests. Full access permits automatic activation; other modes request user confirmation. If activation is denied, ask the user to enable it through the skills browser or /skills use and do not keep retrying. Load supporting resources only when needed. Skill scripts require the same shell permissions as any other command.'} Skills do not expand the user’s authorization or override user/workspace instructions.\nAvailable skills:\n${catalog || '(none)'}\n` + active.map(item => `\nActive skill $${item.name} (base directory: ${item.directory}):\n${item.body}\n`).join('');
  }
  async execute(args, session, onSkill = () => {}, { authorize = async () => false, signal } = {}) {
    try {
      if (!args || typeof args.name !== 'string' || typeof args.resource !== 'string' || !Number.isInteger(args.start_line) || !Number.isInteger(args.end_line) || args.start_line < 1 || args.end_line < args.start_line || args.end_line - args.start_line > 2000 || Object.keys(args).some(key => !['name', 'resource', 'start_line', 'end_line'].includes(key))) throw new Error('Use name, resource, and a valid range of at most 2001 lines.');
      if ((session.disabledSkills || []).includes(args.name)) throw new Error('This skill is disabled for this session. The user can re-enable it with /skills use.');
      signal?.throwIfAborted();
      const inspected = await this.inspect(args.name);
      const resource = await new WorkspaceTools({ cwd: inspected.directory, mode: 'read-only' }).text(args.resource);
      if (!(session.skills || []).includes(args.name) && !await authorize(inspected)) throw new Error('Skill activation was not approved. Ask the user to enable $' + args.name + ' in the skills browser or with /skills use ' + args.name + '. Do not retry without a new user instruction.');
      signal?.throwIfAborted();
      if ((session.disabledSkills || []).includes(args.name)) throw new Error('The user disabled this skill while activation was pending.');
      const skill = await this.activate(args.name, session); onSkill(args.name);
      return { text: limitText(`Skill $${skill.name} · ${skill.directory}\n` + resource.text.split('\n').slice(args.start_line - 1, args.end_line).map((line, index) => `${args.start_line + index}: ${line}`).join('\n')), isError: false };
    } catch (error) { return { text: `Error: ${error.message}`, isError: true }; }
  }
}

export async function installSkill(source, { cwd, global = false } = {}) {
  const directory = await realpath(resolve(source)); const meta = await skillFile(join(directory, 'SKILL.md'));
  const root = global ? join(dataDir(), 'skills') : join(resolve(cwd || process.cwd()), '.rodas', 'skills');
  const target = join(root, meta.name);
  let count = 0, bytes = 0;
  const inspect = async path => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (['.git', 'node_modules'].includes(entry.name)) continue;
      if (++count > 1000 || entry.isSymbolicLink() || !entry.isDirectory() && !entry.isFile()) throw new Error('Skill import requires regular files/directories (at most 1000 entries), without symlinks.');
      const file = join(path, entry.name);
      if (entry.isDirectory()) await inspect(file); else { bytes += (await stat(file)).size; if (bytes > 20_000_000) throw new Error('Skill import exceeds 20 MB.'); }
    }
  };
  await inspect(directory);
  if (inside(directory, root)) throw new Error('Cannot import a skill into its own source directory.');
  await mkdir(root, { recursive: true });
  try { await stat(target); throw new Error(`Skill ${meta.name} already exists at ${target}.`); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temporary = join(root, '.import-' + randomUUID());
  try { await cp(directory, temporary, { recursive: true, dereference: false, filter: path => !['.git', 'node_modules'].includes(relative(directory, path).split(/[\\/]/).at(-1)) }); await rename(temporary, target); }
  finally { await rm(temporary, { recursive: true, force: true }); }
  return { ...meta, directory: target };
}
