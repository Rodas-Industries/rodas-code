import { HOOK_CATALOG } from './hooks.mjs';
import { PROTOCOLS } from './config.mjs';

export const MODES = [
  { value: 'ask', label: 'Ask before changes', description: 'Approve file edits and shell commands' },
  { value: 'read-only', label: 'Read only', description: 'Inspect files; no edits or shell commands' },
  { value: 'auto-edit', label: 'Allow file edits', description: 'Edit workspace files; ask before shell commands' },
  { value: 'full-access', label: 'Full access', description: 'Unsandboxed shell and file edits without approval' },
];
export const COMMANDS = [
  { name: '/model', args: '[provider/model|refresh]', description: 'Search and switch models across providers', group: 'Configure', aliases: [] },
  { name: '/provider', args: '[name|remove <name>]', description: 'Choose or remove a saved provider', group: 'Configure', aliases: ['/profile', '/providers'] },
  { name: '/permissions', args: '[mode]', description: 'Choose when Rodas asks for approval', group: 'Configure', aliases: ['/mode'] },
  { name: '/task-mode', args: '[plan|edit]', description: 'Switch Plan / Edit mode (Shift+Tab)', group: 'Configure', aliases: [] },
  { name: '/key', args: '[name]', description: 'Choose a saved API key for this provider', group: 'Configure', aliases: [] },
  { name: '/keys', args: '[list|add|use|remove]', description: 'Manage this provider’s API keys', group: 'Configure', aliases: [] },
  { name: '/setup', args: '', description: 'Add a provider, endpoint, model, or API key', group: 'Configure', aliases: [] },
  { name: '/hooks', args: '[list|events|add|enable|disable|remove]', description: 'Browse lifecycle events and configure shell hooks', group: 'Configure', aliases: [] },
  { name: '/subagents', args: '[allow [read-only|auto-edit]|deny|show <id>|cancel <id>]', description: 'Authorize delegation and inspect background agents', group: 'Configure', aliases: ['/agents'] },
  { name: '/skills', args: '[list|show|use|off|add] [name/path]', description: 'Browse, activate, or import SKILL.md workflows', group: 'Configure', aliases: [] },
  { name: '/config', args: '[set <key> [value]]', description: 'Inspect or update harness and provider settings', group: 'Configure', aliases: [] },
  { name: '/reasoning', args: '[level|status|models|configure|reset]', description: 'Choose model-specific reasoning, including xhigh and max where supported', group: 'Configure', aliases: [] },
  { name: '/protocol', args: '[format|default|status]', description: 'Set the API protocol for the selected model and provider', group: 'Configure', aliases: [] },
  { name: '/tools', args: '[on|off]', description: 'Toggle workspace tools for this session', group: 'Configure', aliases: [] },
  { name: '/mcp', args: '[add|list|test|auth|env|enable|disable|remove]', description: 'Set up MCP servers and inspect their tools', group: 'Configure', aliases: [] },
  { name: '/new', args: '', description: 'Start fresh and keep the previous session saved', group: 'Session', aliases: [] },
  { name: '/compact', args: '', description: 'Summarize older context and retain recent tool calls', group: 'Session', aliases: [] },
  { name: '/queue', args: '[send|clear|remove <number>]', description: 'Inspect or manage queued follow-up messages', group: 'Conversation', aliases: [] },
  { name: '/resume', args: '[id|latest]', description: 'Browse and resume a saved conversation', group: 'Session', aliases: [] },
  { name: '/sessions', args: '', description: 'Browse conversations in this workspace', group: 'Session', aliases: [] },
  { name: '/rename', args: '<title>', description: 'Give this session a memorable name', group: 'Session', aliases: [] },
  { name: '/fork', args: '[title]', description: 'Branch this conversation into a new session', group: 'Session', aliases: [] },
  { name: '/save', args: '', description: 'Save the current conversation', group: 'Session', aliases: [] },
  { name: '/export', args: '[path.md]', description: 'Choose an export folder and filename for this conversation', group: 'Session', aliases: [] },
  { name: '/backup', args: '<path.json>', description: 'Save a verified conversation backup including archives and checkpoints', group: 'Session', aliases: [] },
  { name: '/diagnostics', args: '', description: 'Show the latest model request, attempt, timing and request ID', group: 'Inspect', aliases: [] },
  { name: '/import', args: '<path.json>', description: 'Restore a verified backup as a new conversation with approvals enabled', group: 'Session', aliases: [] },
  { name: '/history', args: '', description: 'Show recent conversation turns', group: 'Inspect', aliases: [] },
  { name: '/plan', args: '[show|clear|step; step]', description: 'Inspect or edit the saved task plan', group: 'Inspect', aliases: [] },
  { name: '/checkpoints', args: '', description: 'List automatic file checkpoints', group: 'Inspect', aliases: [] },
  { name: '/undo', args: '[checkpoint-id]', description: 'Restore a built-in edit while protecting newer changes', group: 'Session', aliases: [] },
  { name: '/status', args: '', description: 'Show provider, model, workspace, and session', group: 'Inspect', aliases: [] },
  { name: '/usage', args: '', description: 'Show session token usage', group: 'Inspect', aliases: [] },
  { name: '/context', args: '', description: 'Show context size and instruction files', group: 'Inspect', aliases: [] },
  { name: '/diff', args: '', description: 'Show tracked changes in this Git workspace', group: 'Inspect', aliases: [] },
  { name: '/doctor', args: '', description: 'Check endpoint connectivity and model access', group: 'Inspect', aliases: [] },
  { name: '/update', args: '[check|on|off|status]', description: 'Manage automatic GitHub updates', group: 'Configure', aliases: [] },
  { name: '/models', args: '[refresh|manage [provider]]', description: 'List, refresh, or choose visible provider models', group: 'Inspect', aliases: [] },
  { name: '/retry', args: '', description: 'Continue from saved context after an error', group: 'Conversation', aliases: [] },
  { name: '/continue', args: '', description: 'Let the agent continue its current task', group: 'Conversation', aliases: [] },
  { name: '/goal', args: '[objective|status|pause|resume|clear]', description: 'Run a persistent goal with bounded automatic continuation', group: 'Conversation', aliases: [] },
  { name: '/recap', args: '', description: 'Summarize conversation, changes, and remaining plan', group: 'Conversation', aliases: [] },
  { name: '/help', args: '', description: 'Browse available commands and keyboard shortcuts', group: 'Interface', aliases: [] },
  { name: '/clear', args: '', description: 'Clear the terminal display', group: 'Interface', aliases: [] },
  { name: '/theme', args: '[aurora|slate|ember|plain]', description: 'Choose and save terminal appearance', group: 'Interface', aliases: [] },
  { name: '/thinking', args: '[on|off|status]', description: 'Toggle provider thinking previews, including while running', group: 'Interface', aliases: [] },
  { name: '/transcript', args: '', description: 'Toggle the full transcript (Ctrl+T)', group: 'Interface', aliases: [] },
  { name: '/stop', args: '', description: 'Stop the running task (Esc)', group: 'Interface', aliases: [] },
  { name: '/exit', args: '', description: 'Save and disconnect; daemon tasks keep running', group: 'Interface', aliases: ['/quit'] },
];
export const canonicalCommand = name => COMMANDS.find(command => command.name === name || command.aliases.includes(name))?.name || name;
export function suggestCommands(input, { running = false } = {}) {
  if (typeof input !== 'string' || input.length > 64 || !/^[/][a-z-]+$/i.test(input)) return [];
  const query = input.toLowerCase();
  const distance = value => {
    let row = Array.from({ length: value.length + 1 }, (_, index) => index);
    let previous;
    for (let i = 1; i <= query.length; i++) {
      const next = [i];
      for (let j = 1; j <= value.length; j++) {
        next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (query[i - 1] === value[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && query[i - 1] === value[j - 2] && query[i - 2] === value[j - 1]) next[j] = Math.min(next[j], previous[j - 2] + 1);
      }
      previous = row;
      row = next;
    }
    return row[value.length];
  };
  return COMMANDS.filter(command => !running || RUNNING_COMMANDS.has(command.name))
    .map(command => ({ name: command.name, score: Math.min(distance(command.name), ...command.aliases.map(alias => distance(alias) + 0.25)) }))
    .filter(item => item.score <= (query.length > 7 ? 3 : 2))
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name)).slice(0, 3).map(item => item.name);
}
export function unknownCommandMessage(name, options) {
  const suggestions = suggestCommands(name, options);
  return 'Unknown command ' + name + '.' + (suggestions.length ? ' Did you mean ' + suggestions.join(', ') + '?' : ' Use /help.');
}
export const RUNNING_COMMANDS = new Set(['/recap', '/status', '/usage', '/context', '/queue', '/help', '/skills', '/transcript', '/thinking', '/stop', '/exit', '/goal', '/hooks', '/permissions', '/subagents', '/plan', '/checkpoints', '/task-mode']);
export function commandCompletions(line, { providers = [], models = [], reasoningLevels = ['low', 'medium', 'high'], keys = [], sessions = [], mcpServers = [], skills = [], running = false } = {}) {
  if (!line.startsWith('/') || line.includes('\n')) return [];
  const split = line.indexOf(' ');
  if (split < 0) {
    const query = line.toLowerCase();
    return COMMANDS.filter(command => (!running || RUNNING_COMMANDS.has(command.name)) && (command.name.startsWith(query) || command.aliases.some(alias => alias.startsWith(query))))
      .map(command => ({ value: command.name, label: command.name, description: command.description }));
  }
  const original = line.slice(0, split), name = canonicalCommand(original), query = line.slice(split + 1);
  if (running && !RUNNING_COMMANDS.has(name)) return [];
  let values = [];
  if (name === '/update') values = ['check', 'on', 'off', 'status'].map(value => ({ value }));
  if (name === '/models') values = [{ value: 'refresh', description: 'Refresh the 10-minute model cache now' }, { value: 'manage', description: 'Choose visible models for a provider' }, ...providers.map(provider => ({ value: 'manage ' + (provider.value || provider) }))];
  if (name === '/task-mode') values = ['plan', 'edit'].map(value => ({ value }));
  if (name === '/theme') values = ['aurora', 'slate', 'ember', 'plain'].map(value => ({ value }));
  if (name === '/thinking') values = ['on', 'off', 'status'].map(value => ({ value }));
  if (name === '/subagents') values = ['allow', 'allow read-only', 'allow auto-edit', 'deny', 'show', 'cancel'].map(value => ({ value }));
  if (name === '/plan') values = (running ? ['show'] : ['show', 'clear']).map(value => ({ value }));
  if (name === '/goal') values = ['status', 'pause', 'resume', 'clear'].map(value => ({ value }));
  if (name === '/hooks') values = (running ? ['list', 'events'] : ['list', 'events', 'add', 'enable', 'disable', 'remove']).map(value => ({ value }));
  if (name === '/hooks' && !running && query.startsWith('add ')) values = [{ value: 'add', description: 'Choose a hook event and shell command' }, ...HOOK_CATALOG.map(item => ({ value: 'add ' + item.name + ' ', description: item.description }))];
  if (name === '/model') values = models.map(model => ({ value: `${model.provider}/${model.id}`, label: model.id, description: model.provider }));
  if (name === '/provider') values = providers.map(provider => typeof provider === 'string' ? { value: provider } : provider);
  if (name === '/model') values.push({ value: 'refresh', description: 'Refresh the 10-minute model cache and open the picker' });
  if (name === '/provider') values.push({ value: 'remove', description: 'Remove a provider and its saved keys after confirmation' });
  if (name === '/provider' && query.startsWith('remove ')) values = providers.map(provider => ({ value: 'remove ' + (provider.value || provider), description: 'Remove saved provider and keys' }));
  if (name === '/permissions') values = MODES.map(mode => ({ value: mode.value, description: mode.description }));
  if (name === '/key') values = keys.map(value => ({ value }));
  if (name === '/resume') values = [{ value: 'latest', description: 'Most recent compatible session' }, ...sessions.map(session => ({ value: session.id.slice(0, 8), description: session.title }))];
  if (name === '/reasoning') values = ['default', ...reasoningLevels, 'status', 'models', 'configure', 'reset'].map(value => ({ value }));
  if (name === '/protocol') values = ['default', ...PROTOCOLS, 'status'].map(value => ({ value }));
  if (name === '/tools') values = ['on', 'off'].map(value => ({ value }));
  if (name === '/queue') values = ['send', 'clear', 'remove'].map(value => ({ value }));
  if (name === '/skills') values = (running ? ['list', 'show'] : ['list', 'show', 'use', 'off', 'add']).map(value => ({ value }));
  if (name === '/skills' && /^(show|use|off) /.test(query)) values = skills.map(item => ({ value: `${query.split(' ')[0]} ${item.name}`, description: item.description }));
  if (name === '/mcp') values = ['add', 'list', 'test', 'auth', 'env', 'enable', 'disable', 'remove'].map(value => ({ value }));
  if (name === '/mcp' && /^(test|auth|env|enable|disable|remove) /.test(query)) {
    const action = query.split(' ')[0]; values = mcpServers.map(server => ({ value: `${action} ${server}` }));
  }
  if (name === '/keys') values = ['list', 'add', 'use', 'remove'].map(value => ({ value }));
  if (name === '/keys' && /^(use|remove) /.test(query)) {
    const action = query.split(' ')[0]; values = keys.map(key => ({ value: `${action} ${key}` }));
  }
  if (name === '/config') {
    values = ['maxRetries', 'maxSteps', 'model', 'baseUrl', 'protocol', 'apiKeyEnv', 'maxTokens', 'contextWindow', 'reasoning', 'thinkingBudget', 'responsesInclude', 'routerAccount', 'clientIdentity', 'userAgent'].map(key => ({ value: `set ${key} ` }));
    if (query.startsWith('set maxSteps ')) values = [{ value: 'set maxSteps', description: 'Open the step-limit picker' }, ...['default', '30', '60', '100', '200', '500', '1000'].map(value => ({ value: 'set maxSteps ' + value }))];
    if (query.startsWith('set maxRetries ')) values = ['default', '0', '3', '5', '8', '10', '20'].map(value => ({ value: 'set maxRetries ' + value }));
    if (query.startsWith('set routerAccount ')) values = ['auto', 'true', 'false'].map(value => ({ value: 'set routerAccount ' + value }));
    if (query.startsWith('set clientIdentity ')) values = ['auto', 'rodas', 'codex', 'claude-code'].map(value => ({ value: 'set clientIdentity ' + value }));
    if (query.startsWith('set userAgent ')) values = [{ value: 'set userAgent default', description: 'Restore the identity preset user agent' }];
  }
  const needle = query.trim().toLowerCase();
  return values.filter(item => `${item.value} ${item.label || ''} ${item.description || ''}`.toLowerCase().includes(needle))
    .map(item => ({ ...item, value: `${original} ${item.value}`, label: item.label || item.value }));
}
