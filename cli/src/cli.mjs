import { resolve, extname } from 'node:path';
import { manageUpdates, startupUpdates } from './updates.mjs';
import { stat } from 'node:fs/promises';
import { loadConfig, saveConfig, configPath, resolveProfile, PRESETS, validateProfile, endpoint, credentialCandidates, needsSetup, withCredentials, savedKeys, VERSION, clientIdentity, DEFAULT_MAX_STEPS, validateMaxSteps, resolveMaxSteps, modelProtocol } from './config.mjs';
import { discoverModels, checkedFetch } from './providers.mjs';
import { UI, clean } from './ui.mjs';
import { RouterAccount, routerAccountHud, routerAccountDetails } from './router-account.mjs';
import { newSession, saveSession, listSessions, loadSession, forkSession, exportSession, switchSessionProfile } from './session.mjs';
import { runAgent, systemPrompt } from './agent.mjs';
import { contextInfo, contextLabel } from './context.mjs';
import { setup, manageKeys, removeProvider } from './setup.mjs';
import { showModels, modelTarget, collectModels, manageModels } from './models.mjs';
import { COMMANDS as SLASH_COMMANDS, MODES, RUNNING_COMMANDS, commandCompletions, canonicalCommand, unknownCommandMessage } from './commands.mjs';
import { WorkspaceTools, TOOL_DEFINITIONS } from './tools.mjs';
import { BACKGROUND_TOOLS, BACKGROUND_PROMPT } from './background.mjs';
import { generateRecap } from './recap.mjs';
import { conversationBackup, readBackup, importBackup } from './backups.mjs';
import { diagnosticSummary } from './diagnostics.mjs';
import { writeFile } from 'node:fs/promises';
import { workspaceDiff } from './workspace.mjs';
import { McpHub, manageMcp, splitCommand, loadMcpConfig } from './mcp.mjs';
import { MessageQueue } from './queue.mjs';
import { SkillLibrary, SKILL_TOOL, installSkill } from './skills.mjs';
import { GOAL_TOOL, manageGoal } from './goals.mjs';
import { manageHooks, loadHooks, HookRunner, HOOK_CLEANUP_TIMEOUT_MS } from './hooks.mjs';
import { choosePermission } from './permissions.mjs';
import { managePlan, PLAN_TOOL, planPrompt } from './plan.mjs';
import { subagentSummary, SUBAGENT_TOOLS, subagentPrompt } from './subagents.mjs';
import { CheckpointStore } from './checkpoints.mjs';
import { THEMES, workSummary } from './presentation.mjs';
import { SessionLeases } from './session-lock.mjs';
import { QUESTION_TOOL } from './questions.mjs';
import { taskMode, effectivePermission, validateTaskMode } from './task-mode.mjs';
import { reasoningCapabilities } from './reasoning-config.mjs';
import { manageReasoning } from './reasoning-ui.mjs';
import { manageProtocol } from './protocol-ui.mjs';
import { DaemonTask, manageDaemon, activeTasks, findActiveTask, stopTask } from './daemon-client.mjs';

const HELP = `
  rodas / agent harness

  Usage
    rodas                          Start an interactive session
    rodas "task"                   Start a session with a task
    rodas exec "task"              Run a task and exit
    echo "task" | rodas exec       Read a task from stdin
    rodas setup                    Configure a provider profile
    rodas keys [add|use|remove]     Manage named API keys for a provider
    rodas mcp [add|list|test]       Set up local or hosted MCP tool servers
    rodas skills [list|show|add]   Discover or import SKILL.md workflows
    rodas hooks [list|events|add]   Browse or configure lifecycle hooks
    rodas models                   Show models across all saved providers
    rodas doctor                   Check configuration and connectivity
    rodas update [check|on|off|status] Manage GitHub updates
    rodas profiles [name]          List profiles or select a default
    rodas providers remove <name>  Remove a provider and its saved keys
    rodas config set <key> <value>  Edit harness or provider settings
    rodas sessions                 List saved conversations
    rodas resume [session-id]      Browse conversations or resume one directly
    rodas tasks                    List daemon tasks
    rodas stop <task-id>            Stop a running daemon task
    rodas daemon [status|start|stop|restart]

  Options
    --profile <name>               Use a saved provider profile
    --key <name>                   Pin one saved API key for this run
    --protocol <format>            responses | messages | chat-completions | gemini-interactions | gemini
    --base-url <url>               Override the API base URL
    --model <id>                   Override the model ID or router alias
    --cwd <directory>              Set the agent workspace
    --permission <mode>            ask (default) | read-only | auto-edit | full-access
    --task-mode <mode>             edit (default) | plan (inspect and plan only)
    --max-steps <number>           Override saved iteration limit (default: 30)
    --resume [session-id]          Resume a session (default: latest in workspace)
    --no-tools                     Disable tools; text-only mode
    --json                         Emit JSONL events on stdout
    --help, -h                     Show this help
    --version, -v                  Show version

  Aliases: rodas-cli and rodas-code have the same commands. Node.js 22+ required.
  New non-interactive sessions default to read-only. Resume restores saved permissions.
  --permission overrides and saves the mode. File reads are sent to the API.
  full-access permits unsandboxed shell commands without approval.
`;
const COMMANDS = new Set(['setup', 'skills', 'hooks', 'keys', 'models', 'doctor', 'profiles', 'providers', 'config', 'sessions', 'resume', 'tasks', 'stop', 'daemon', 'update', 'exec', 'help']);
export function parseArgs(argv) {
  if (argv[0] === 'mcp') return { command: 'mcp', flags: {}, args: argv.slice(1) };
  const flags = {}, positionals = [];
  const values = new Set(['profile', 'key', 'protocol', 'base-url', 'model', 'cwd', 'permission', 'task-mode', 'max-steps']);
  const bools = new Set(['help', 'version', 'json', 'no-tools', 'global']);
  let literal = false;
  for (let i = 0; i < argv.length; i++) {
    const argument = argv[i];
    if (literal) { positionals.push(argument); continue; }
    if (argument === '--') { literal = true; continue; }
    if (argument === '-h') { flags.help = true; continue; }
    if (argument === '-v') { flags.version = true; continue; }
    if (!argument.startsWith('-')) { positionals.push(argument); continue; }
    const [key, ...rest] = argument.replace(/^--/, '').split('=');
    const inline = rest.length ? rest.join('=') : undefined;
    if (bools.has(key)) { if (inline !== undefined) throw new Error(`--${key} takes no value.`); flags[key] = true; }
    else if (key === 'resume') flags.resume = inline ?? (argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[++i] : 'latest');
    else if (values.has(key)) { const value = inline ?? argv[++i]; if (!value || value.startsWith('--')) throw new Error(`--${key} requires a value.`); flags[key] = value; }
    else throw new Error(`Unknown option: ${argument}. Use --help.`);
  }
  const command = COMMANDS.has(positionals[0]) ? positionals.shift() : 'chat';
  return { flags, command, args: positionals };
}
async function selectConversation(sessions, ui) {
  if (!sessions.length) { ui.info('No saved sessions in this workspace.'); return null; }
  if (typeof ui.select !== 'function') { sessions.slice(0, 15).forEach(item => ui.info(item.id.slice(0, 8) + ' · ' + item.title)); return null; }
  return ui.select('Resume a conversation', sessions.map(item => ({ value: item.id, label: item.title, description: item.profile + ' / ' + item.model + ' · ' + item.updatedAt.slice(0, 16) + ' · ' + item.id.slice(0, 8) })), { initial: sessions[0]?.id });
}
async function exportConversation(session, cwd, ui, value, profile) {
  const unquote = text => {
    text = text.trim();
    return text.length >= 2 && ['"', "'"].includes(text[0]) && text.at(-1) === text[0] ? text.slice(1, -1) : text;
  };
  let destination;
  if (value) destination = resolve(cwd, unquote(value));
  else {
    const folder = await ui.question('  Export folder [' + cwd + ']: ');
    if (folder === null) { ui.info('Export cancelled.'); return; }
    const fallback = 'rodas-' + session.id.slice(0, 8) + '.md';
    const answer = await ui.question('  File name [' + fallback + ']: ');
    if (answer === null) { ui.info('Export cancelled.'); return; }
    const filename = unquote(answer) || fallback;
    if (filename === '.' || filename === '..' || /[\\/]/.test(filename)) throw new Error('Enter a file name; choose its directory in Export folder.');
    destination = resolve(cwd, unquote(folder) || cwd, filename);
  }
  if (!extname(destination)) destination += '.md';
  const path = await exportSession(session, cwd, destination, { allowOutsideWorkspace: true, secrets: profile ? credentialCandidates(profile).map(item => item.key) : [] });
  ui.info('Exported conversation to ' + path);
}
async function doctor(profile, cwd, ui) {
  ui.line();
  ui.info(`Node ${process.version} · ${process.platform} · ${cwd}`);
  ui.info(`Configuration: ${configPath()}`);
  ui.info(`Profile: ${profile.name} · ${profile.protocol} · ${profile.baseUrl}`);
  const keys = credentialCandidates(profile);
  ui.info(`API keys: ${keys.filter(entry => entry.key).length} available · ${keys[0].name}`);
  if (profile.label === PRESETS.rodas.label || profile.name === 'rodas') {
    const url = new URL(endpoint(profile.baseUrl, 'models')); url.pathname = url.pathname.replace(/\/v1\/models$/, '/healthz');
    const health = await checkedFetch(url, { signal: AbortSignal.timeout(10000) });
    const data = await health.json(); if (data.status !== 'ok') throw new Error('Rodas Router did not report healthy status.');
    ui.info('✓ Rodas Router is healthy');
  }
  const models = await discoverModels(profile);
  ui.info(`✓ Model discovery succeeded (${models.length} models)`);
  if (!profile.model) { ui.info('Choose a model with rodas config set model <id>.'); process.exitCode = 1; }
  else if (models.some(model => model.id === profile.model)) ui.info(`✓ Model ${profile.model} is visible`);
  else ui.info(`Model ${profile.model} is not in the catalog. Explicit aliases may still work.`);
  ui.info('Connectivity checks do not generate tokens or validate upstream tool support.'); ui.line();
}
function editConfig(config, args, name = config.activeProfile) {
  if (!Object.hasOwn(config.profiles, name)) throw new Error(`Unknown provider: ${name}`);
  const [action, key, ...rest] = args;
  if (action !== 'set' || !key || !rest.length) throw new Error('Usage: rodas config set <maxRetries|maxSteps|model|baseUrl|protocol|apiKeyEnv|maxTokens|contextWindow|reasoning|thinkingBudget|responsesInclude|routerAccount|clientIdentity|userAgent> <value>');
  if (key === 'maxSteps') {
    const value = rest.join(' ');
    if (value === 'default') delete config.maxSteps;
    else config.maxSteps = validateMaxSteps(Number(value));
    return;
  }
  if (key === 'maxRetries' && rest.join(' ') === 'default') { delete config.profiles[name].maxRetries; return; }
  if (!['maxRetries', 'model', 'baseUrl', 'protocol', 'apiKeyEnv', 'maxTokens', 'contextWindow', 'reasoning', 'thinkingBudget', 'responsesInclude', 'routerAccount', 'clientIdentity', 'userAgent'].includes(key)) throw new Error(`Unsupported config key: ${key}`);
  const value = rest.join(' ');
  if (['responsesInclude', 'routerAccount'].includes(key) && !['auto', 'true', 'false'].includes(value)) throw new Error(key + ' must be auto, true, or false.');
  const profile = { ...config.profiles[name], [key]: ['maxRetries', 'maxTokens', 'contextWindow', 'thinkingBudget'].includes(key) ? Number(value) : ['responsesInclude', 'routerAccount'].includes(key) ? value === 'auto' ? undefined : value === 'true' : value };
  if (key === 'reasoning' && value === 'off') delete profile.reasoning;
  if (key === 'userAgent' && value === 'default') delete profile.userAgent;
  validateProfile(profile); config.profiles[name] = profile;
}
async function manageSkills(args, { skills, session, ui, cwd, global = false, picker = false }) {
  await skills.discover(); if (session) await skills.restore(session);
  let [action = 'list', name] = args;
  if (!args.length && picker && ui.select) {
    name = await ui.select('Skills', [...skills.entries.values()].map(item => ({ value: item.name, label: '$' + item.name, description: `${session?.skills?.includes(item.name) ? 'active · ' : ''}${item.source} · ${item.description}` })));
    if (!name) return; action = 'use';
  }
  if (action === 'add') {
    const source = args.slice(1).join(' ') || await ui.question('Skill folder path: '); if (!source) return;
    const installed = await installSkill(source, { cwd, global }); await skills.discover(); if (session) await skills.restore(session);
    ui.info(`Installed $${installed.name} · ${installed.directory}`);
  } else if (action === 'show') { const skill = await skills.inspect(name); ui.detail ? ui.detail('$' + skill.name, `${skill.description}\n${skill.directory}\n\n${skill.body}`) : ui.line(skill.body); }
  else if (action === 'use') { if (!session) throw new Error('Activate skills inside a conversation with /skills use <name> or $skill-name in your message.'); await skills.activate(name, session); ui.info(`Active skill: $${name}`); }
  else if (action === 'off') { if (!session || !skills.entries.has(name)) throw new Error('Choose a skill from /skills list.'); session.skills = (session.skills || []).filter(item => item !== name); session.disabledSkills = [...new Set([...(session.disabledSkills || []), name])]; ui.info(`Disabled skill: $${name}`); }
  else if (action === 'list') {
    for (const skill of skills.entries.values()) ui.info(`$${skill.name} · ${skill.source}${session?.skills?.includes(skill.name) ? ' · active' : ''}${session?.disabledSkills?.includes(skill.name) ? ' · disabled' : ''} · ${skill.description}`);
    for (const error of skills.errors) ui.info('Skipped skill: ' + error);
    ui.info('Use $skill-name in a task, /skills use <name>, or /skills add <folder>.');
  } else throw new Error('Use /skills [list|show|use|off|add] [name/path].');
}
export async function main(argv = process.argv.slice(2), { ui: suppliedUI, backgroundTasks = !suppliedUI, updates = !suppliedUI } = {}) {
  const { flags, command } = parseArgs(argv);
  const ui = suppliedUI || new UI();
  const mcp = new McpHub({ cwd: resolve(flags.cwd || process.cwd()) });
  const leases = new SessionLeases();
  const lifecycle = {};
  let interrupting = false;
  const onInterrupt = async () => {
    if (interrupting) return; interrupting = true;
    await lifecycle.close?.('interrupt');
    await mcp.close(); await leases.close(); ui.closeScreen?.(); restore(); ui.line(); process.exit(130);
  };
  const restore = process.stdin.isTTY && command !== 'exec' && !flags.json && !flags.help && !flags.version ? ui.enterTerminal?.({ onInterrupt }) || (() => {}) : () => {};
  let result;
  try { result = await start(argv, { ui, mcp, leases, backgroundTasks, updates, lifecycle }); return result; }
  finally {
    await lifecycle.close?.();
    try { await mcp.close(); await leases.close(); }
    finally {
      ui.closeScreen?.(); restore();
      if (result?.sessionId) {
        ui.clearScreen?.();
        ui.line(result.detached ? 'Disconnected from Rodas. Your task continues in the daemon.' : 'Rodas session saved.'); ui.line('To reconnect, run:');
        ui.line('  rodas --resume ' + result.sessionId + (result.cwd !== process.cwd() ? " --cwd '" + result.cwd.replaceAll("'", "''") + "'" : ''));
        if (result.detached) ui.line('To stop this task: rodas stop ' + result.sessionId);
      }
    }
  }
}
async function start(argv, { ui, mcp, leases, backgroundTasks, updates, lifecycle }) {
  const { flags, command, args } = parseArgs(argv);
  if (flags.help || command === 'help') { process.stdout.write(HELP); return; }
  if (flags.version) { process.stdout.write(`rodas-cli ${VERSION}\n`); return; }
  if (command === 'update') {
    const update = await manageUpdates(args[0], ui);
    if (update?.restart) ui.info('Run rodas to start the updated CLI.');
    return;
  }
  if (command === 'mcp') return manageMcp(args, ui);
  if (command === 'hooks') { ui.info(await manageHooks(args.join(' '), { ui: process.stdin.isTTY ? ui : undefined })); return; }
  if (command === 'daemon') { ui.line(await manageDaemon(args[0])); return; }
  if (command === 'tasks') { const tasks = await activeTasks(); if (flags.json) process.stdout.write(JSON.stringify(tasks) + '\n'); else if (!tasks.length) ui.info('No daemon tasks.'); else for (const task of tasks) ui.line(task.id + ' · ' + task.status + ' · ' + task.title + '\n  ' + task.cwd); return; }
  if (command === 'stop') { const task = await stopTask(args[0]); ui.info('Cancellation requested for ' + task.id); return; }
  let activeRemote, exitRequested = false, detached = false;
  const persistSession = state => activeRemote ? activeRemote.updateState(state) : leases.held.has(state.id) ? saveSession(state) : Promise.reject(new Error('Conversation is still owned by the daemon. Reconnect before saving changes.'));
  const config = await loadConfig();
  ui.theme = Object.hasOwn(THEMES, config.uiTheme || '') ? config.uiTheme : 'aurora';
  ui.showThinking = config.showThinking !== false;
  if (command === 'setup') return setup(config, ui, { flags });
  if (command === 'keys') return manageKeys(config, flags.profile || config.activeProfile, args, ui);
  if (command === 'config') { const name = flags.profile || config.activeProfile; editConfig(config, args, name); await saveConfig(config); ui.info(args[1] === 'maxSteps' ? `Saved harness.maxSteps: ${resolveMaxSteps(config)}` : `Updated ${name}.${args[1]}`); return; }
  if (command === 'profiles' || command === 'providers') {
    if (args[0] === 'remove') {
      if (args.length !== 2) throw new Error('Use rodas providers remove <name>.');
      await removeProvider(config, args[1], ui); return;
    }
    if (args[0]) { if (!Object.hasOwn(config.profiles, args[0])) throw new Error(`Unknown profile: ${args[0]}`); config.activeProfile = args[0]; await saveConfig(config); }
    for (const [name, profile] of Object.entries(config.profiles)) ui.line(`  ${name === config.activeProfile ? ui.c('36', '●') : '○'} ${clean(name)} ${ui.muted(`${profile.protocol} · ${profile.model || 'no model'} · ${profile.baseUrl}`)}`);
    return;
  }
  const cwd = resolve(flags.cwd || process.cwd());
  if (!(await stat(cwd)).isDirectory()) throw new Error('Workspace must be a directory.');
  const skills = new SkillLibrary({ cwd }); await skills.discover();
  if (command === 'skills') return manageSkills(args, { skills, ui, cwd, global: !!flags.global });
  let profile = resolveProfile(config, flags);
  if (command === 'models') return args[0] === 'manage' ? manageModels(config, ui, { current: profile, only: args[1] || flags.profile }) : showModels(config, ui, { current: profile, only: flags.profile, json: flags.json, refresh: args[0] === 'refresh' });
  if (command === 'doctor') return doctor(profile, cwd, ui);
  if (command === 'sessions') {
    const sessions = await listSessions();
    if (flags.json) process.stdout.write(JSON.stringify(sessions) + '\n');
    else { for (const session of sessions.slice(0, 30)) ui.line(`  ${ui.c('36', session.id.slice(0, 8))} ${ui.muted(session.updatedAt.slice(0, 16))} ${clean(session.title)}\n           ${ui.muted(clean(session.cwd + ' · ' + session.model))}`); if (!sessions.length) ui.info('No saved sessions yet.'); }
    return;
  }
  const interactive = command !== 'exec' && !!process.stdin.isTTY;
  if (command === 'resume' && (args.length > 1 || flags.resume !== undefined)) throw new Error('Use rodas resume [session-id], or --resume [session-id].');
  if (command === 'resume' && (!interactive || flags.json)) throw new Error('rodas resume requires an interactive terminal. Use rodas sessions --json to list conversations or rodas exec --resume <session-id> to continue a task.');
  if (interactive && !flags.json) { ui.clearScreen?.(); ui.startScreen?.(); }
  if (interactive && !flags.json && updates && !process.env.RODAS_UPDATE_RESTARTED) {
    const update = await startupUpdates(ui);
    if (update?.restart) return update;
  }

  const textOutput = interactive && ui.output ? { write: text => ui.write(text) } : process.stdout;
  let mode = flags.permission || (interactive ? 'ask' : 'read-only');
  if (!['ask', 'read-only', 'auto-edit', 'full-access'].includes(mode)) throw new Error('Permission must be ask, read-only, auto-edit, or full-access.');
  const stepLimit = () => resolveMaxSteps(config, flags['max-steps']);
  stepLimit();
  if (command === 'resume') {
    const sessions = (await listSessions()).filter(item => item.cwd === cwd);
    const selected = args[0] || await selectConversation(sessions, ui);
    if (!selected) return;
    const matches = selected === 'latest' ? sessions.slice(0, 1) : sessions.filter(item => item.id.startsWith(selected));
    if (matches.length !== 1) throw new Error('Session ID is missing or ambiguous for this workspace. Use rodas resume to browse.');
    const saved = matches[0]; flags.resume = saved.id;
    profile = resolveProfile(config, { ...flags, profile: saved.profile, model: saved.model, protocol: saved.protocol });
  }
  if (interactive && needsSetup(profile)) {
    const name = await setup(config, ui, { flags }); profile = resolveProfile(config, { ...flags, profile: name });
  }
  if (!profile.model) {
    throw new Error('No model configured. Run rodas setup or pass --model <id>.');
  }
  let activeTask = flags.resume && interactive && backgroundTasks ? await findActiveTask(flags.resume, cwd) : null;
  let session = activeTask ? structuredClone(activeTask.session) : flags.resume ? await loadSession(flags.resume, profile, cwd, { leases }) : newSession(profile, cwd);
  if (!activeTask) await leases.acquire(session.id);
  else profile = resolveProfile(config, { ...flags, profile: session.profile, model: session.model, protocol: session.protocol });
  mode = flags.permission || session.permission || (interactive ? 'ask' : 'read-only');
  session.permission = mode;
  validateTaskMode(flags['task-mode']);
  session.taskMode = flags['task-mode'] || taskMode(session);
  if (flags.resume && !activeTask) await persistSession(session);
  await skills.restore(session); ui.setTranscript?.(() => session);
  const queue = new MessageQueue(() => session);
  let activeHub, permissionsJob = Promise.resolve(), modalJob = Promise.resolve(), taskModeJob = Promise.resolve(), pendingModals = 0;
  const getPermission = () => effectivePermission(session, mode);
  const account = new RouterAccount({ onChange: () => { ui.inputControls?.schedule(); ui.taskInput?.controls?.schedule(); ui.screen?.schedule(); } });
  ui.accountHud = columns => routerAccountHud(account.state, columns);
  const changeTaskMode = value => {
    validateTaskMode(value);
    session.taskMode = value || (taskMode(session) === 'plan' ? 'edit' : 'plan');
    ui.screen?.schedule(); ui.taskInput?.controls?.schedule();
    const pending = persistSession(session); taskModeJob = pending.catch(() => {});
    return pending;
  };
  ui.taskMode = () => taskMode(session);
  ui.toggleTaskMode = () => { changeTaskMode().catch(error => ui.error('Unable to save task mode: ' + error.message)); };
  ui.screenHeader = () => [
    '  ' + ui.c('1;36', '◆ RODAS / ' + VERSION) + '   ' + ui.c(taskMode(session) === 'plan' ? '1;33' : '36', taskMode(session) === 'plan' ? '▣ PLAN MODE · inspect only' : '◆ EDIT MODE') + ui.muted('   Shift+Tab switch'),
    ui.muted('  ' + profile.name + ' / ' + profile.model + ' · ' + mode + ' · ' + (meter ? contextLabel(meter) : 'context estimating')),
    ...ui.accountHud(Math.max(1, (ui.output?.columns || 80) - 3)).map(line => ui.muted('  ' + line)),
    ui.muted('  ' + cwd),
  ].map((line, index) => index === 0 && (ui.output?.columns || 80) < 60 ? ui.c(taskMode(session) === 'plan' ? '1;33' : '1;36', ' RODAS / ' + VERSION + '  ' + taskMode(session).toUpperCase()) : line);
  const withModal = action => {
    pendingModals++;
    const pending = modalJob.then(async () => {
      ui.taskInput?.pause(); ui.stopSpinner();
      try { return await action(); } finally { if (--pendingModals === 0) ui.taskInput?.resume(); }
    });
    modalJob = pending.catch(() => {});
    return pending;
  };
  let hookSessionId;
  const sessionHook = async (event, reason, cleanup = false) => {
    if (taskMode(session) === 'plan') return;
    const signal = cleanup ? AbortSignal.timeout(HOOK_CLEANUP_TIMEOUT_MS) : undefined;
    const permission = new WorkspaceTools({ cwd, getMode: getPermission, signal, approve: cleanup ? undefined : async (kind, summary) => interactive && !!(await withModal(() => ui.approve(kind, summary))) });
    const runner = new HookRunner({ cwd, hooks: (await loadHooks()).hooks, signal, permit: (kind, summary) => permission.permit(kind, summary), onHook: event => {
      if (flags.json) process.stdout.write(JSON.stringify({ type: 'hook.completed', ...event }) + '\n');
      else if (event.error || event.output) ui.detail ? ui.detail('Hook ' + event.event, event.error || event.output) : ui.info('Hook ' + event.event + ': ' + (event.error || event.output));
    } });
    await runner.emit(event, { sessionId: session.id, model: profile.model, provider: profile.name, reason, detached });
  };
  const openSessionHooks = async reason => { hookSessionId = session.id; await sessionHook('SessionStart', reason); };
  const closeSessionHooks = async reason => { if (!hookSessionId) return; hookSessionId = undefined; await sessionHook('SessionEnd', reason, true); };
  lifecycle.close = async reason => { account.close(); try { await closeSessionHooks(reason || (detached ? 'disconnect' : 'exit')); } catch (error) { ui.error('SessionEnd hook failed: ' + error.message); } };
  const checkpointStore = () => new CheckpointStore({ session, cwd, persist: saveSession });
  const manageSubagents = async value => {
    const [action, argument] = value.trim().split(/\s+/);
    if (!action || action === 'list') return subagentSummary(session);
    if (action === 'allow') { if (argument && !['read-only', 'auto-edit'].includes(argument)) throw new Error('Use /subagents allow [read-only|auto-edit].'); session.subagentPermission = argument || 'read-only'; }
    else if (action === 'deny') { session.subagentPermission = 'disabled'; await activeHub?.close({ cancel: true }); }
    else if (action === 'show' || action === 'cancel') {
      const matches = (session.subagents || []).filter(child => argument?.length >= 4 && child.id.startsWith(argument));
      if (matches.length !== 1) throw new Error('Choose a unique subagent ID from /subagents.');
      const child = matches[0]; if (action === 'cancel') { activeHub?.cancel(child.id); return 'Cancellation requested.'; }
      return child.name + ' · ' + child.status + '\n' + child.task + '\n\n' + (child.report || child.error || child.activity || 'Working…');
    } else throw new Error('Use /subagents [allow|deny|show <id>|cancel <id>].');
    await persistSession(session); return subagentSummary(session) + '\nChanges apply at the next model/tool boundary.';
  };
  let toolsEnabled = !flags['no-tools'];
  let modelCatalog = Object.entries(config.profiles).flatMap(([provider, value]) => (value.enabledModels || (value.model ? [value.model] : [])).map(id => ({ provider, id })));
  let sessionCatalog = [];
  let mcpServers = [];
  const refreshMcpCatalog = async () => { try { mcpServers = Object.keys((await loadMcpConfig()).mcpServers); } catch { mcpServers = []; } };
  if (interactive) await refreshMcpCatalog();
  const refreshSessions = async () => { sessionCatalog = (await listSessions()).filter(item => item.cwd === cwd); return sessionCatalog; };
  if (interactive) await refreshSessions();
  ui.complete = line => commandCompletions(line, {
    providers: Object.entries(config.profiles).map(([value, data]) => ({ value, description: data.protocol + ' · ' + (data.model || 'no model') })),
    models: modelCatalog, reasoningLevels: reasoningCapabilities(profile, modelCatalog.find(model => model.provider === profile.name && model.id === profile.model)).levels, keys: savedKeys(config, profile.name).map(key => key.name),
    mcpServers, skills: [...skills.entries.values()],
    sessions: sessionCatalog.filter(item => item.profile === profile.name && item.model === profile.model && item.protocol === profile.protocol),
  });
  ui.runningComplete = line => commandCompletions(line, { running: true, skills: [...skills.entries.values()] });
  let meter;
  const refreshContext = async () => { meter = contextInfo({ profile, session, system: await systemPrompt(cwd, { skills, session, mode: getPermission(), noTools: !toolsEnabled }) + planPrompt(session) + subagentPrompt(session) + (toolsEnabled ? BACKGROUND_PROMPT : ''), tools: toolsEnabled ? [...BACKGROUND_TOOLS, ...TOOL_DEFINITIONS.filter(tool => taskMode(session) !== 'plan' || !['write_file', 'edit_file', 'run_command'].includes(tool.name)), SKILL_TOOL, PLAN_TOOL, QUESTION_TOOL, ...(session.goal ? [GOAL_TOOL] : []), ...(session.subagentPermission && session.subagentPermission !== 'disabled' ? SUBAGENT_TOOLS : []), ...(taskMode(session) === 'plan' ? [] : mcp.definitions)] : [] }); return meter; };
  ui.status = () => `${profile.name} / ${profile.model} · ${meter ? contextLabel(meter) : 'context estimating'} · ${mode}${session.goal ? ' · goal ' + session.goal.status : ''}${queue.items.length ? ' · ' + queue.items.length + ' queued (/queue)' : ''} · / commands`;
  const cacheModels = catalog => { modelCatalog = catalog.models; };
  const keepSession = async () => { if (session.history.length || session.title || queue.items.length || session.goal || session.skills?.length || session.plan || session.subagentPermission || session.taskMode === 'plan') await persistSession(session); };
  const chooseProfile = async (next, { persist = true, retain = true } = {}) => {
    if (next.model !== profile.model || next.name !== profile.name || next.protocol !== profile.protocol || next.baseUrl !== profile.baseUrl) {
      await keepSession();
      if (retain) {
        const continued = switchSessionProfile(session, next);
        await persistSession(continued); session = continued;
      }
      profile = next; meter = undefined;
      if (retain) ui.info(`Using ${profile.name} / ${profile.model} · ${profile.protocol}. Conversation retained (${session.history.length} items).`);
    } else profile = next;
    if (interactive) account.setProfile(profile);
    if (persist) { config.activeProfile = next.name; config.profiles[next.name].model = next.model; await saveConfig(config); }
    if ((!Array.isArray(config.profiles[next.name].enabledModels) || config.profiles[next.name].enabledModels.includes(next.model)) && !modelCatalog.some(item => item.provider === next.name && item.id === next.model)) modelCatalog.push({ provider: next.name, id: next.model });
  };
  const pickSession = async value => {
    let selected = value;
    if (!selected) {
      selected = await selectConversation(await refreshSessions(), ui);
    }
    if (!selected) return;
    const available = await refreshSessions();
    const matches = selected === 'latest' ? available.slice(0, 1) : available.filter(item => item.id.startsWith(selected));
    if (matches.length !== 1) throw new Error('Session ID is missing or ambiguous. Use /resume to browse.');
    const saved = matches[0];
    const remote = backgroundTasks ? await findActiveTask(saved.id, cwd) : null;
    if (!remote) await leases.acquire(saved.id);
    const target = profile.name === saved.profile && profile.model === saved.model && profile.protocol === saved.protocol ? profile : resolveProfile(config, { profile: saved.profile, model: saved.model, protocol: saved.protocol });
    await keepSession();
    const next = remote ? structuredClone(remote.session) : await loadSession(saved.id, target, cwd, { leases });
    await closeSessionHooks('switch');
    await chooseProfile(target, { retain: false }); session = next;
    mode = flags.permission || session.permission || (interactive ? 'ask' : 'read-only');
    session.permission = mode;
    session.taskMode = flags['task-mode'] || taskMode(session);
    if (!remote) await persistSession(session);
    await skills.restore(session);
    await openSessionHooks('resume');
    ui.info(`Resumed ${session.title || session.id.slice(0, 8)} · ${session.history.length} conversation items · ${mode} permissions`);
    if (session.recovery) ui.info('Recovered an interrupted task. Inspect uncertain operations before retrying.');
    ui.restoreConversation?.(session);
    if (remote) { activeTask = remote; await execute(undefined); }
  };
  const emit = event => { if (flags.json) process.stdout.write(JSON.stringify(event) + '\n'); };
  const toggleThinking = async value => {
    if (value && !['on', 'off', 'status'].includes(value)) throw new Error('Use /thinking, /thinking on, /thinking off, or /thinking status.');
    if (value !== 'status') {
      ui.showThinking = value === 'on' || !value && ui.showThinking === false;
      config.showThinking = ui.showThinking; await saveConfig(config);
      ui.taskInput?.controls?.schedule(); ui.screen?.schedule();
    }
    return 'Thinking preview: ' + (ui.showThinking ? 'on' : 'off') + '. Shown when the provider supplies it; cleared when answer text starts. /reasoning controls model effort.';
  };
  const liveCommand = async (name, parts, controller) => {
    const value = parts.join(' '); let text;
    if (name === '/exit') { if (!activeRemote) throw new Error('Background tasks are unavailable in this embedded UI. Use Esc to stop.'); await activeRemote.updateState(session); exitRequested = true; activeRemote.detach(); return; }
    if (name === '/stop') { controller.abort(new Error('Cancelled')); return; }
    if (name === '/thinking') { const text = await toggleThinking(value); if (ui.detail) ui.detail(name, text); else ui.info(text); return; }
    if (name === '/subagents') text = await manageSubagents(value);
    else if (name === '/task-mode') { await changeTaskMode(value || undefined); text = 'Task mode: ' + taskMode(session).toUpperCase() + ' · saved · applies at the next tool boundary.'; }
    else if (name === '/plan') text = managePlan(session, value, { running: true });
    else if (name === '/checkpoints') text = checkpointStore().list();
    else if (name === '/permissions') {
      const change = async () => {
        await withModal(async () => { const chosen = await choosePermission(ui, mode, value); if (chosen) { mode = chosen; session.permission = mode; await persistSession(session); text = 'Permissions: ' + mode + ' · saved · applies at the next tool boundary. Running commands keep their original grant.'; } });
      };
      const pending = permissionsJob.then(change); permissionsJob = pending.catch(() => {}); await pending;
    }
    if (name === '/goal') { const result = manageGoal(session, value, { running: true }); await persistSession(session); text = result.text; }
    else if (name === '/hooks') { if (value && !['list', 'events'].includes(value)) throw new Error('While running, use /hooks list or /hooks events.'); text = await manageHooks(value || 'list'); }
    if (name === '/transcript') { if (ui.transcript) ui.transcript.toggle(); ui.taskInput?.controls?.schedule(); return; }
    if (name === '/status') { await account.refresh(); text = `${profile.name} / ${profile.model} · ${profile.protocol}\n${session.id} · ${mode}\n${cwd}` + (routerAccountDetails(account.state) ? '\n' + routerAccountDetails(account.state) : ''); }
    else if (name === '/usage') text = `${session.usage.input.toLocaleString()} input · ${session.usage.output.toLocaleString()} output tokens (session)`;
    else if (name === '/recap') text = await generateRecap({ session, profile, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]) });
    else if (name === '/context') { const info = await refreshContext(); text = `${contextLabel(info)} · ~${info.used.toLocaleString()} input tokens\n${info.window.toLocaleString()} token window${info.fallback ? ' (fallback)' : ''} · ${info.compactions} compactions`; }
    else if (name === '/help') text = [...RUNNING_COMMANDS].join(' · ') + '\nEnter steers · Tab queues · Esc stops · Ctrl+T expands transcript';
    else if (name === '/queue') {
      if (value === 'clear') { queue.clear(); text = 'Queue cleared.'; }
      else if (/^remove \d+$/.test(value)) { queue.remove(Number(parts[1])); text = 'Queued message removed.'; }
      else if (value && value !== 'send') throw new Error('Use /queue, /queue clear, or /queue remove <number>.');
      else text = (queue.items.map((item, index) => `${index + 1}. ${item.timing === 'steer' ? 'Next tool boundary' : 'After task'} · ${item.text}`).join('\n') || 'No queued messages.') + (value === 'send' ? '\nFollow-ups run after the current task. Enter a message to steer now.' : '');
    } else if (name === '/skills') {
      if (!value || value === 'list') text = [...skills.entries.values()].map(item => `$${item.name}${session.skills?.includes(item.name) ? ' · active' : ''} · ${item.description}`).join('\n');
      else if (parts[0] === 'show' && parts[1]) { const skill = await skills.inspect(parts[1]); text = `$${skill.name} · ${skill.directory}\n${skill.body}`; }
      else throw new Error('While running, use /skills list or /skills show <name>. Activate a skill with $skill-name in an Enter message.');
    }
    if (name === '/queue') await persistSession(session);
    if (text !== undefined) { if (ui.detail) ui.detail(name, text); else ui.info(text); }
  };
  let running = false;
  let runScheduled = false;
  const execute = async (prompt, { compactOnly = false } = {}) => {
    if (interactive) account.setProfile(profile);
    const controller = new AbortController(), liveJobs = new Set(); let stopCancel = () => {}, wrote = false, taskInput;
    const started = Date.now();
    running = true;
    const cancel = () => controller.abort(new Error('Cancelled'));
    process.on('SIGINT', cancel);
    const finishLine = () => { if (wrote && !flags.json) { textOutput.write('\n'); wrote = false; } };
    const resetCancel = () => { stopCancel(); if (pendingModals) return; if (taskInput) taskInput.resume(); else stopCancel = ui.watchCancel(controller); };
    const stopPermission = () => { ui.stopSpinner(); stopCancel(); taskInput?.pause(); };
    try {
      ui.transcript?.resetResponse();
      if (interactive && !flags.json && ui.startTaskInput) taskInput = ui.startTaskInput({ controller, messages: () => queue.items, onSubmit: (text, timing) => {
        if (text.trim().startsWith('/')) {
          const [entered, ...parts] = text.trim().split(/\s+/), name = canonicalCommand(entered);
          if (!RUNNING_COMMANDS.has(name)) {
            const message = SLASH_COMMANDS.some(command => command.name === name) ? `${entered} is unavailable while running. Use /help for live commands, or Esc to stop first.` : unknownCommandMessage(entered, { running: true });
            if (ui.detail) ui.detail('Command unavailable', message); else ui.info(message); return false;
          }
          let job; job = liveCommand(name, parts, controller).catch(error => { if (ui.detail) ui.detail('Command error', error.message); else ui.error(error.message); }).finally(() => liveJobs.delete(job));
          liveJobs.add(job); return true;
        }
        try { const item = queue.enqueue(text, timing); if (activeRemote) activeRemote.updateState(session).catch(error => ui.error('Unable to queue message: ' + error.message)); emit({ type: 'message.queued', ...item }); }
        catch (error) { ui.error(error.message); throw error; }
      } });
      resetCancel();
      if (!flags.json) { ui.line(); ui.line(`  ${ui.c('36', '◆')} ${ui.c('1', 'Rodas')}`); }
      if (!flags.json) ui.markResponse?.();
      emit({ type: 'turn.started', sessionId: session.id, model: profile.model });
      const options = {
        profile, session, prompt, cwd, mode, getMode: () => mode, waitPermissions: async () => { await permissionsJob; await taskModeJob; }, maxSteps: stepLimit(), noTools: !toolsEnabled, signal: controller.signal, mcp, skills,
        onSubagentHub: hub => { activeHub = hub; },
        onSession: () => { mode = session.permission || mode; ui.screen?.schedule(); ui.taskInput?.controls?.schedule(); },
        onConnection: message => { emit({ type: 'daemon.connection', message }); ui.detail ? ui.detail('Daemon connection', message) : ui.info(message); },
        onResync: () => { ui.restoreConversation?.(session); },
        onSubagent: event => { emit({ type: 'subagent.updated', ...event }); if (!flags.json) { ui.taskInput?.controls?.schedule(); if (['complete', 'error', 'cancelled'].includes(event.status)) ui.detail ? ui.detail('Agent ' + event.name + ' · ' + event.status, event.report || event.error || '') : ui.info(event.name + ' · ' + event.status); } },
        onPlan: steps => { emit({ type: 'plan.updated', steps }); ui.taskInput?.controls?.schedule(); },
        onAsk: interactive ? async ({ question, options, wait }) => {
          await permissionsJob; stopPermission();
          try { return await withModal(async () => {
            if (wait === false) ui.info('Rodas can keep working while you answer this question.');
            if (!options.length) return await ui.question(question);
            const selected = await ui.select(clean(question), [...options.map((value, index) => ({ value: String(index), label: clean(value) })), { value: 'custom', label: 'Type a different answer' }]);
            return selected === 'custom' ? await ui.question(question) : selected === null || selected === undefined ? null : options[Number(selected)];
          }); } finally { resetCancel(); }
        } : undefined,
        onHook: event => { emit({ type: 'hook.completed', ...event }); if (!flags.json && (event.error || event.output)) ui.detail ? ui.detail('Hook ' + event.event, event.error || event.output) : ui.info('Hook ' + event.event + ': ' + (event.error || event.output)); },
        onGoal: goal => { emit({ type: 'goal.updated', ...goal }); if (!flags.json) ui.info('Goal ' + goal.status + ' · continuation ' + goal.turns + '/' + goal.maxTurns); },
        onSkill: name => { emit({ type: 'skill.loaded', name }); if (!flags.json) { if (ui.detail) ui.detail('Skill loaded', '$' + name); else ui.info('Skill loaded: $' + name); } },
        compactOnly,
        takeSteering: () => queue.take('steer'),
        hasSteering: () => queue.items.some(item => item.timing === 'steer'),
        onSteering: item => {
          ui.stopSpinner(); finishLine(); emit({ type: 'message.sent', ...item });
          if (!flags.json) { ui.info('Message sent at tool boundary'); ui.line('  ' + ui.c('1;36', '›') + ' ' + clean(item.text)); ui.line(); }
        },
        onContext: info => { meter = info; emit({ type: 'context.updated', ...info }); },
        onCompact: event => {
          ui.stopSpinner(); finishLine(); emit({ type: 'context.compaction', ...event });
          if (!flags.json) {
            if (event.state === 'started') { ui.info('Compacting older context…'); ui.startSpinner('Summarizing'); }
            else ui.info(`Context compacted: ~${event.before.used.toLocaleString()} → ~${event.after.used.toLocaleString()} tokens · ${contextLabel(event.after)}. Original messages saved in the session archive.`);
          }
        },
        onMcpStatus: (name, status) => {
          emit({ type: 'mcp.status', name, ...status });
          if (!flags.json) {
            ui.stopSpinner(); ui.info(`MCP ${name}: ${status.state}${status.message ? ' · ' + status.message : status.tools !== undefined ? ' · ' + status.tools + ' tools' : ''}`);
            if (status.state === 'connecting') ui.startSpinner('Connecting MCP');
          }
        },
        approve: async (kind, summary) => {
          if (!process.stdin.isTTY) return false;
          const result = await withModal(() => ui.approve(kind, summary));
          if (result === null) controller.abort(new Error('Cancelled'));
          return !!result;
        },
        onPermissionStart: stopPermission, onPermissionEnd: resetCancel,
        onStep: () => { if (!flags.json) { ui.beginResponse?.(); ui.startSpinner('Waiting for provider'); } },
        onActivity: label => { emit({ type: 'response.activity', phase: label }); if (!flags.json) { if (ui.taskInput) ui.taskInput.activity?.(label); else if (label !== 'Writing response') { ui.stopSpinner(); ui.startSpinner(label); } } },
        onThinking: text => { emit({ type: 'thinking.delta', text }); if (!flags.json) ui.thinkingText?.(text); },
        onText: text => {
          ui.stopSpinner(); emit({ type: 'text.delta', text });
          if (!flags.json) { if (interactive && ui.modelText) ui.modelText(text); else { textOutput.write(clean(text)); wrote = true; } }
        },
        onTool: (call, batch) => {
          ui.stopSpinner(); ui.finishResponse?.(); finishLine(); emit({ type: 'tool.started', name: call.name, id: call.id, arguments: call.arguments });
          if (!flags.json) {
            const external = mcp.tools.get(call.name);
            ui.taskInput?.activity?.('Running ' + call.name);
            ui.toolBatch?.(batch);
            ui.tool(external ? `${external.server} / ${external.original}` : call.name, call.arguments.path || call.arguments.command || call.arguments.tool || call.arguments.task_id || '');
          }
        },
        onResult: (call, result, batch) => {
          emit({ type: 'tool.completed', name: call.name, id: call.id, ...result });
          if (!flags.json) ui.result(!result.isError, result.text.split('\n')[0]);
          if (!flags.json && result.change) ui.fileChange?.(result.change);
          if (!flags.json) ui.toolBatchResult?.(call, result, batch);
        },
        onDiagnostics: diagnostics => {
          if (diagnostics.interruptedResponse && !flags.json) {
            ui.finishResponse?.();
            ui.info('Interrupted response saved in conversation history. Retrying keeps this context.');
          }
          if (diagnostics.resetOutput && !flags.json) ui.beginResponse?.();
          emit({ type: 'api.diagnostics', ...diagnostics });
          if (diagnostics.keyFallback) { if (interactive) account.setProfile(profile, { keyName: diagnostics.keyFallback.to }); ui.stopSpinner(); ui.info(`Key ${diagnostics.keyFallback.from} returned HTTP ${diagnostics.keyFallback.status}; trying ${diagnostics.keyFallback.to}.`); }
          if (diagnostics.retry) { ui.stopSpinner(); ui.info(`Retry ${diagnostics.retry.attempt}/${diagnostics.retry.maxRetries}${diagnostics.retry.status ? ` after HTTP ${diagnostics.retry.status}` : ''} in ${(diagnostics.retry.delayMs / 1000).toFixed(1)}s`); }
          if (diagnostics.omitted) { ui.stopSpinner(); ui.info(diagnostics.compatibility ? 'Responses compatibility: this model uses a translated route; continuing without the optional encrypted-reasoning include.' : `Router used upstream defaults for: ${diagnostics.omitted}`); }
        },
      };
      let outcome;
      if (backgroundTasks && interactive) {
        activeRemote = new DaemonTask(options, { existing: activeTask, leases }); activeTask = null;
        try { outcome = await activeRemote.run(); } finally { if (!activeRemote.detached) activeRemote = undefined; }
      } else outcome = await runAgent(options);
      if (outcome?.detached) { detached = true; return; }
      ui.stopSpinner(); finishLine();
      await Promise.allSettled([...liveJobs]);
      taskInput?.flushSummary?.(); taskInput?.close(); taskInput = undefined;
      runScheduled = !compactOnly;
      const runStarted = !compactOnly ? Date.parse(session.run?.startedAt) : NaN;
      const runFinished = !compactOnly ? Date.parse(session.run?.finishedAt) : NaN;
      const finished = Number.isFinite(runFinished) ? runFinished : Date.now();
      const elapsedMs = Math.max(0, finished - (Number.isFinite(runStarted) ? runStarted : started));
      emit({ type: 'turn.completed', sessionId: session.id, usage: session.usage, elapsedMs });
      if (!flags.json) { ui.line(); ui.info(`${session.usage.input.toLocaleString()} input / ${session.usage.output.toLocaleString()} output tokens (session) · ${session.id.slice(0, 8)}`); ui.info(workSummary(elapsedMs, finished)); ui.line(); }
    } catch (error) {
      runScheduled = false;
      ui.stopSpinner(); finishLine();
      const message = controller.signal.aborted ? 'Cancelled. Completed tool results are saved.' : error.message;
      emit({ type: 'turn.error', message, sessionId: session.id });
      ui.error(message);
      if (interactive) ui.info('Use /retry to continue from saved context, or /new for a fresh session.');
      if (interactive && queue.items.length) ui.info(`${queue.items.length} queued messages held. /queue send resumes them; /queue clear discards them.`);
      if (!interactive) process.exitCode = controller.signal.aborted ? 130 : 1;
    } finally {
      await Promise.allSettled([...liveJobs]);
      ui.stopSpinner(); stopCancel(); taskInput?.flushSummary?.(); taskInput?.close(); if (taskInput) ui.taskInput = undefined;
      process.removeListener('SIGINT', cancel); running = false; if (!detached) await keepSession();
      if (interactive && !detached) void account.refresh({ force: true });
    }
  };
  if (interactive) {
    account.setProfile(profile);
    ui.banner(profile, cwd, mode);
    if (session.recovery) ui.info('Recovered interrupted work. Uncertain tool calls were not replayed; inspect their results before continuing.');
    if (flags.resume) { ui.info(`Resumed ${session.id.slice(0, 8)} · ${session.history.length} conversation items · ${mode} permissions`); ui.restoreConversation?.(session); }
  }
  await openSessionHooks(flags.resume ? 'resume' : 'startup');
  let initial = command === 'resume' ? '' : args.join(' ');
  if (!process.stdin.isTTY) {
    let piped = '';
    for await (const chunk of process.stdin) { piped += chunk; if (piped.length > 1_000_000) throw new Error('stdin is larger than 1 MB.'); }
    initial = [initial, piped.trim()].filter(Boolean).join('\n\n');
  }
  if (initial || activeTask) await execute(initial || undefined);
  if (!interactive) {
    if (!initial && flags.resume) await execute(undefined);
    else if (!initial) throw new Error('Provide a task: rodas exec "your task", or pipe text through stdin.');
    return;
  }
  while (!running && !exitRequested) {
    if (runScheduled && queue.items.length) {
      const item = queue.shift();
      ui.info(`Sending queued message · ${queue.items.length} remaining`);
      ui.line('  ' + ui.c('1;36', '›') + ' ' + clean(item.text));
      emit({ type: 'message.sent', ...item });
      await execute(item.text); continue;
    }
    runScheduled = false;
    await refreshContext();
    const input = await ui.prompt();
    if (input === null) { await keepSession(); ui.line(); break; }
    const text = input.trim(); if (!text) continue;
    if (!text.startsWith('/')) { await execute(text); continue; }
    const [enteredName, ...parts] = text.split(/\s+/); const name = canonicalCommand(enteredName), value = parts.join(' ');
    try {
      if (name === '/exit') { await keepSession(); break; }
      else if (name === '/thinking') ui.info(await toggleThinking(value));
      else if (name === '/recap') {
        ui.startSpinner('Generating recap');
        try { const text = await generateRecap({ session, profile, signal: AbortSignal.timeout(120000) }); ui.stopSpinner(); ui.detail ? ui.detail('Conversation recap', text) : ui.info(text); }
        finally { ui.stopSpinner(); }
      }
      else if (name === '/goal') { if (!toolsEnabled && value && !['status', 'pause', 'clear'].includes(value)) throw new Error('Goals require tools. Use /tools on first.'); const result = manageGoal(session, text.slice(enteredName.length).trim()); await persistSession(session); ui.info(result.text); if (result.run) await execute(result.prompt); }
      else if (name === '/hooks') ui.info(await manageHooks(text.slice(enteredName.length).trim(), { ui }));
      else if (name === '/theme') {
        const theme = value || await ui.select('Appearance', Object.keys(THEMES).map(value => ({ value, label: value, description: value === 'plain' ? 'No ANSI colors' : 'Terminal color palette' })), { initial: ui.theme });
        if (!theme) continue; if (!Object.hasOwn(THEMES, theme)) throw new Error('Use /theme aurora, slate, ember, or plain.');
        ui.theme = theme; config.uiTheme = theme; await saveConfig(config); ui.banner(profile, cwd, mode);
      }
      else if (name === '/subagents') ui.info(await manageSubagents(value));
      else if (name === '/task-mode') { await changeTaskMode(value || undefined); ui.info('Task mode: ' + taskMode(session).toUpperCase()); }
      else if (name === '/plan') { ui.info(managePlan(session, text.slice(enteredName.length).trim())); await persistSession(session); }
      else if (name === '/checkpoints') ui.info(checkpointStore().list());
      else if (name === '/undo') {
        const message = await checkpointStore().undo(new WorkspaceTools({ cwd, mode, getMode: getPermission, approve: (kind, summary) => ui.approve(kind, summary) }), value || undefined);
        session.history.push({ role: 'user', text: '[User restored a file checkpoint] ' + message }); await persistSession(session); ui.info(message);
      }
      else if (name === '/help') {
        ui.line();
        let group;
        for (const command of SLASH_COMMANDS.filter(item => !value || `${item.name} ${item.description}`.toLowerCase().includes(value.toLowerCase()))) {
          if (command.group !== group) { group = command.group; ui.line(`  ${ui.c('1', group)}`); }
          ui.line(`  ${ui.c('36', (command.name + (command.args ? ' ' + command.args : '')).padEnd(33))}${ui.muted(command.description)}`);
        }
        ui.line(); ui.info('Type / to open the command menu. ↑↓ navigate · Tab complete · Enter run · Esc dismiss');
        ui.info('↑↓ prompt history · Ctrl+A/E line start/end · Ctrl+Backspace or Ctrl+W delete word · Ctrl+U clear before cursor');
        ui.info('Alt+Enter (or a trailing backslash + Enter) adds a line. Paste multiple lines safely.');
        ui.info('While running: Enter sends at the next tool boundary · Tab queues after task · Esc stops.');
        ui.info('Ctrl+T expands the full transcript. Live commands: ' + [...RUNNING_COMMANDS].join(' '));
        ui.info('Ctrl+C clears the draft; on an empty idle prompt it exits. /queue manages held messages.');
        ui.line();
      } else if (name === '/new') { await keepSession(); await closeSessionHooks('new'); const selectedTaskMode = taskMode(session); session = newSession(profile, cwd); await leases.acquire(session.id); session.permission = mode; session.taskMode = selectedTaskMode; await refreshSessions(); await openSessionHooks('new'); ui.info('Fresh context. Previous sessions remain saved.'); }
      else if (name === '/clear') { ui.clearScreen?.(); ui.banner(profile, cwd, mode); }
      else if (name === '/setup') {
        const selected = await setup(config, ui); await chooseProfile(resolveProfile(config, { profile: selected }));
      }
      else if (name === '/skills') { await manageSkills(parts, { skills, session, ui, cwd, picker: !parts.length }); await keepSession(); }
      else if (name === '/transcript') { if (ui.transcript) ui.transcript.toggle(); else ui.info('Use Ctrl+T in an interactive terminal to view the transcript.'); }
      else if (name === '/stop') ui.info('No task is running.');
      else if (name === '/keys' || name === '/key') {
        let key = value;
        if (name === '/key' && !key && typeof ui.select === 'function') {
          const entries = savedKeys(config, profile.name);
          if (!entries.length) { ui.info('No saved keys. Use /keys add to paste an API key.'); continue; }
          key = await ui.select(`API key for ${profile.name}`, entries.map(entry => ({ value: entry.name, label: entry.name, description: entry.name === config.profiles[profile.name].activeKey ? 'Preferred key' : 'Fallback key' })), { initial: profile.keyOverride || profile.activeKey });
          if (key === null) continue;
        }
        const actions = name === '/key' ? ['use', key] : parts;
        await manageKeys(config, profile.name, actions, ui);
        const clearPin = actions[0] === 'use' || actions[0] === 'remove' && actions[1] === profile.keyOverride;
        profile = withCredentials(config, profile.name, { ...profile, activeKey: config.profiles[profile.name].activeKey, keyOverride: clearPin ? undefined : profile.keyOverride });
        account.setProfile(profile);
      }
      else if (name === '/models') { if (parts[0] === 'manage') { await manageModels(config, ui, { current: profile, only: parts[1] }); modelCatalog = (await collectModels(config, { current: profile })).models; } else await showModels(config, ui, { current: profile, json: flags.json, onCatalog: cacheModels, refresh: value === 'refresh' }); }
      else if (name === '/model') {
        let next;
        if (!value || value === 'refresh') next = await showModels(config, ui, { current: profile, select: true, onCatalog: cacheModels, refresh: value === 'refresh' });
        else if (Object.hasOwn(config.profiles, value.split('/')[0])) next = modelTarget(config, value, profile);
        else { const catalog = await collectModels(config, { current: profile }); cacheModels(catalog); next = modelTarget(config, value, profile, catalog.models); }
        if (next) await chooseProfile(next);
      }
      else if (name === '/provider') {
        if (parts[0] === 'remove') {
          if (parts.length !== 2) throw new Error('Use /provider remove <name>.');
          const removed = parts[1];
          if (await removeProvider(config, removed, ui, { current: profile.name })) {
            modelCatalog = modelCatalog.filter(model => model.provider !== removed);
            if (profile.name === removed) await chooseProfile(resolveProfile(config));
          }
          continue;
        }
        const chosen = value || (typeof ui.select === 'function' ? await ui.select('Choose a provider', Object.entries(config.profiles).map(([value, data]) => ({ value, label: value, description: `${data.model || 'No model'} · ${data.protocol} · ${data.baseUrl}` })), { initial: profile.name }) : null);
        if (chosen) { const next = resolveProfile(config, { profile: chosen }); if (!next.model) throw new Error('This provider has no model. Use /setup.'); await chooseProfile(next); }
      } else if (name === '/permissions') {
        const chosen = await choosePermission(ui, mode, value);
        if (!chosen) continue;
        if (!MODES.some(item => item.value === chosen)) throw new Error('Unknown permission mode.');
        mode = chosen; session.permission = mode; await persistSession(session);
        ui.info(`Permissions: ${mode} · saved for this conversation${mode === 'full-access' ? ' · shell commands run without approval and are not sandboxed' : ''}`);
      } else if (name === '/status') { ui.info(`${session.id} · ${profile.model} · ${profile.protocol}`); ui.info(`${session.history.length} items · ${session.usage.input} input / ${session.usage.output} output tokens`); ui.info(`${cwd} · ${mode} · ${profile.baseUrl}`); ui.info('Client identity: ' + clientIdentity(profile) + ' (' + (profile.clientIdentity || 'auto') + ')'); await account.refresh(); const details = routerAccountDetails(account.state); if (details) ui.info(details); }
      else if (name === '/save') { await persistSession(session); ui.info(`Saved ${session.id}`); }
      else if (name === '/sessions' || name === '/resume') await pickSession(value);
      else if (name === '/rename') {
        const title = value || await ui.question('  Session title: ');
        if (!title?.trim()) continue;
        if (title.length > 120) throw new Error('Use a title of 120 characters or fewer.');
        session.title = clean(title).trim(); await persistSession(session); await refreshSessions(); ui.info(`Renamed session: ${session.title}`);
      }
      else if (name === '/fork') { if (value.length > 120) throw new Error('Use a title of 120 characters or fewer.'); await keepSession(); const branch = await forkSession(session, value); await closeSessionHooks('fork'); session = branch; await leases.acquire(session.id); await refreshSessions(); await openSessionHooks('fork'); ui.info(`Branched into ${session.id.slice(0, 8)} · ${session.title}`); }
      else if (name === '/diagnostics') ui.info(diagnosticSummary(session));
      else if (name === '/export') await exportConversation(session, cwd, ui, value, profile);
      else if (name === '/backup') {
        if (!value.trim()) throw new Error('Use /backup <path.json>.');
        const path = resolve(cwd, value.trim().replace(/^"|"$/g, ''));
        const secrets = credentialCandidates(profile).map(item => item.key);
        const backup = await conversationBackup(session, { secrets });
        await writeFile(path, JSON.stringify(backup, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        ui.info('Verified backup saved to ' + path);
      }
      else if (name === '/import') {
        if (!value.trim()) throw new Error('Use /import <path.json>.');
        const backup = await readBackup(resolve(cwd, value.trim().replace(/^"|"$/g, '')));
        const restored = await importBackup(backup, cwd);
        await pickSession(restored.id);
        ui.info('Restored as a new conversation. Approvals are enabled and queued work is cleared.');
      }
      else if (name === '/history') {
        if (!session.history.length) ui.info('This conversation is empty.');
        for (const turn of session.history.slice(-30)) { if (!turn.text) continue; ui.line(`  ${ui.c('1;36', turn.role === 'user' ? 'You' : turn.role === 'assistant' ? 'Rodas' : 'Tool: ' + turn.name)}`); ui.line(clean(turn.text).slice(0, 6000)); ui.line(); }
      }
      else if (name === '/usage') { ui.info(`${session.usage.input.toLocaleString()} input · ${session.usage.output.toLocaleString()} output · ${(session.usage.input + session.usage.output).toLocaleString()} total tokens (session)`); }
      else if (name === '/queue') {
        if (value === 'send') { if (queue.items.length) runScheduled = true; else ui.info('No queued messages.'); }
        else if (value === 'clear') { queue.clear(); await keepSession(); ui.info('Queue cleared.'); }
        else if (/^remove \d+$/.test(value)) { queue.remove(Number(parts[1])); await keepSession(); ui.info('Queued message removed.'); }
        else if (value) throw new Error('Use /queue, /queue send, /queue clear, or /queue remove <number>.');
        else {
          if (!queue.items.length) ui.info('No queued messages. During a task: Enter sends at the next tool boundary; Tab queues after completion.');
          queue.items.forEach((item, index) => ui.info(`${index + 1}. ${item.timing === 'steer' ? 'Next tool boundary' : 'After task'} · ${item.text}`));
        }
      }
      else if (name === '/compact') { if (!session.history.length) ui.info('No conversation to compact yet.'); else await execute(undefined, { compactOnly: true }); }
      else if (name === '/context') {
        const info = await refreshContext();
        ui.info(`${contextLabel(info)} · ~${info.used.toLocaleString()} input tokens · ~${info.left.toLocaleString()} available`);
        ui.info(`${info.window.toLocaleString()} token window (${info.source}) · ${info.reserved.toLocaleString()} reserved for output · ${info.compactions} compactions`);
        ui.info('Context size is estimated, calibrated with provider input usage when available. Automatic compaction starts at 80% of the input budget.');
        const chars = session.history.reduce((size, item) => size + JSON.stringify(item).length, 0);
        ui.info(`${session.history.length} conversation items · ${chars.toLocaleString()} serialized characters`);
        ui.info(`${toolsEnabled ? TOOL_DEFINITIONS.length : 0} workspace tools enabled · ${profile.protocol} native history`);
        try { const instructions = await new WorkspaceTools({ cwd }).text('AGENTS.md'); ui.info(`Workspace instructions: AGENTS.md (${instructions.text.length.toLocaleString()} characters)`); } catch (error) { if (error.code !== 'ENOENT') throw error; ui.info('No root AGENTS.md in this workspace.'); }
      }
      else if (name === '/diff') ui.line(clean(await workspaceDiff(cwd)));
      else if (name === '/update') {
        if (!value || value === 'install') ui.info('Use rodas update outside the session to install, or /update check|on|off|status here.');
        else await manageUpdates(value, ui);
      }
      else if (name === '/doctor') await doctor(profile, cwd, ui);
      else if (name === '/tools') {
        if (value && !['on', 'off'].includes(value)) throw new Error('Use /tools on or /tools off.');
        if (value) toolsEnabled = value === 'on';
        if (!toolsEnabled) await mcp.close();
        ui.info(`Built-in tools: ${toolsEnabled ? 'on' : 'off'}${toolsEnabled ? ' · ' + [...TOOL_DEFINITIONS, ...BACKGROUND_TOOLS].map(tool => tool.name).join(', ') : ''}`);
        for (const tool of mcp.tools.values()) ui.info(`MCP: ${tool.server} / ${tool.original}`);
        ui.info('Use /mcp to add servers or inspect available external tools. /tools off disables both built-in and MCP tools.');
      }
      else if (name === '/mcp') { await mcp.close(); try { await manageMcp(splitCommand(value), ui, { cwd }); } finally { await refreshMcpCatalog(); } }
      else if (name === '/protocol') {
        const next = await manageProtocol(config, profile, ui, value);
        await chooseProfile(next, { persist: false });
        for (const model of modelCatalog) if (model.provider === next.name && model.id === next.model) model.protocol = next.protocol;
      }
      else if (name === '/reasoning') {
        profile = await manageReasoning(config, profile, ui, value, modelCatalog.find(model => model.provider === profile.name && model.id === profile.model));
      }
      else if (name === '/config') {
        if (parts.join(' ') === 'set maxSteps') {
          const selected = await ui.select('Steps per task', [
            { value: 'default', label: `Default (${DEFAULT_MAX_STEPS} steps)` },
            ...[60, 100, 200, 500, 1000].map(limit => ({ value: String(limit), label: `${limit} steps` })),
            { value: 'custom', label: `Custom limit (1 to 1000)${config.maxSteps !== undefined ? ' · saved: ' + config.maxSteps : ''}` },
          ], { initial: config.maxSteps === undefined || config.maxSteps === DEFAULT_MAX_STEPS ? 'default' : [60, 100, 200, 500, 1000].includes(config.maxSteps) ? String(config.maxSteps) : 'custom' });
          if (selected == null) continue;
          const answer = selected === 'custom' ? await ui.question('Steps per task (1 to 1000): ') : selected;
          if (answer == null || !answer.trim()) continue;
          parts.push(answer.trim());
        }
        if (!value) { ui.info(`Provider: ${profile.name} · ${configPath()}`); ui.info(`maxSteps: ${stepLimit()} effective · ${resolveMaxSteps(config)} saved${flags['max-steps'] !== undefined ? ' · --max-steps override active' : ''}`); ui.info('Use /config set maxSteps to choose a saved limit, /config set maxSteps 200 to enter one, or /config set maxSteps default to reset. Applies across providers to subsequent tasks.'); for (const key of ['maxRetries', 'baseUrl', 'model', 'protocol', 'apiKeyEnv', 'maxTokens', 'contextWindow', 'reasoning', 'thinkingBudget', 'responsesInclude', 'routerAccount', 'clientIdentity', 'userAgent']) ui.info(`${key}: ${profile[key] ?? (key === 'clientIdentity' ? 'auto (' + clientIdentity(profile) + ')' : 'default')}`); }
        else {
          editConfig(config, parts, profile.name); await saveConfig(config);
          if (parts[1] === 'maxSteps') { ui.info(`Saved harness.maxSteps: ${resolveMaxSteps(config)}. Next task: ${stepLimit()} steps${flags['max-steps'] !== undefined ? ' (--max-steps override active)' : ''}.`); continue; }
          const key = parts[1]; const next = withCredentials(config, profile.name, { ...profile, [key]: config.profiles[profile.name][key] });
          if (['model', 'protocol'].includes(key)) next.protocol = modelProtocol(config.profiles[profile.name], next.model);
          await chooseProfile(next, { persist: false }); profile = next; ui.info(`Updated ${profile.name}.${key}`);
        }
      }
      else if (name === '/retry' || name === '/continue') { if (!session.history.length) throw new Error('No conversation to continue.'); await execute(undefined); }
      else ui.error(unknownCommandMessage(name));
    } catch (error) { ui.error(error.message); }
  }
  if (!detached) await persistSession(session);
  return { sessionId: session.id, cwd, detached };
}
