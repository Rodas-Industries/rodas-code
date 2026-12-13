export const commands = [
  ['/compact', 'Compact conversation context now', 'compact'],
  ['/recap', 'Summarize conversation and changes', 'recap'],
  ['/backup', 'Save a verified conversation backup', 'backup'],
  ['/diagnostics', 'Latest request diagnostics', 'status'],
  ['/import', 'Restore a conversation backup', 'importBackup'],
  ['/mcp', 'Configure MCP servers', 'mcp'],
  ['/protocol', 'Set this model’s API protocol', 'protocol'],
  ['/model', 'Choose a model', 'model'], ['/reasoning', 'Set reasoning effort', 'reasoning'], ['/settings', 'Providers and API keys', 'settings'],
  ['/permissions', 'Conversation permissions', 'permissions'], ['/plan', 'Switch to Plan mode', 'plan'],
  ['/edit', 'Switch to Edit mode', 'edit'], ['/new', 'Start a conversation', 'new'],
  ['/export', 'Save conversation as Markdown', 'export'], ['/subagents', 'Delegation permissions', 'permissions'],
  ['/clearqueue', 'Clear queued messages', 'clearqueue'], ['/help', 'Keyboard shortcuts', 'help'],
  ['/skills', 'Browse and activate skills', 'skills'], ['/continue', 'Continue from saved context', 'continue'],
  ['/retry', 'Resume after an error', 'continue'], ['/stop', 'Stop the current turn', 'stop'], ['/thinking', 'Show or hide thinking', 'thinking'],
  ['/config', 'Configure provider retries', 'config'], ['/status', 'Conversation status', 'status'],
  ['/usage', 'Token usage', 'status'], ['/context', 'Context and compaction details', 'status'],
  ['/queue', 'View queued messages', 'status'], ['/resume', 'Resume a saved conversation', 'resume'],
];
export function parseCommand(text) {
  const [name, ...parts] = text.trim().split(/\s+/);
  const match = commands.find(item => item[0] === name);
  if (!match) return null;
  if (parts.length && !['/skills', '/config', '/protocol'].includes(name)) return { error: 'This command does not accept arguments.' };
  return { action: match[2], argument: parts.join(' ') };
}
